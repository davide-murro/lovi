import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthAutoRefreshService } from './auth-auto-refresh.service';
import { AuthService } from './auth.service';

describe('AuthAutoRefreshService', () => {
  it.each(['mismatched', 'expired'])('refreshes a %s cookie once and reuses the valid token', async reason => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const authService = TestBed.inject(AuthService);
    const autoRefreshService = TestBed.inject(AuthAutoRefreshService);
    const http = TestBed.inject(HttpTestingController);
    const now = Math.floor(Date.now() / 1000);
    const makeToken = (exp: number) => 'e30.' + btoa(JSON.stringify({ role: 'Editor', exp })) + '.test';
    const token = makeToken(now + 3600);
    const expiredToken = makeToken(now);
    try {
      authService.setAccessToken(reason === 'expired' ? expiredToken : token);
      document.cookie = `access_token=${expiredToken}; path=/; Secure`;
      const requests = [autoRefreshService.ensure(), autoRefreshService.ensure()];
      http.expectOne(req => req.url.endsWith('/auth/refresh')).flush({ accessToken: token });
      await Promise.all(requests);
      expect(document.cookie.split(';').map(part => part.trim())).toContain(`access_token=${token}`);
      await autoRefreshService.ensure();
      http.verify();
    } finally {
      authService.logout();
      document.cookie = 'access_token=; path=/; max-age=0; Secure';
    }
  });

  it('shares one interval across independent callers and stops on logout', async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(), provideHttpClientTesting(),
      ],
    });
    const authService = TestBed.inject(AuthService);
    const authAutoRefreshService = TestBed.inject(AuthAutoRefreshService);
    const http = TestBed.inject(HttpTestingController);
    const refresh = (url: string) => url.endsWith('/auth/refresh');
    const token = 'e30.' + btoa(JSON.stringify({ role: 'Editor', exp: Math.floor(Date.now() / 1000) + 3600 })) + '.test';
    const finishRefresh = () => http.expectOne(req => refresh(req.url)).flush({ accessToken: token });
    vi.useFakeTimers();
    try {
      authService.setAccessToken(token);
      const imageReady = authAutoRefreshService.ensure();
      TestBed.tick();
      finishRefresh();
      await imageReady;
      expect(document.cookie).toContain(`access_token=${token}`);
      await vi.advanceTimersByTimeAsync(60_000);
      await authAutoRefreshService.ensure();
      http.expectNone(req => refresh(req.url));

      document.cookie = 'access_token=; path=/; max-age=0; Secure';
      const firstEnsure = authAutoRefreshService.ensure();
      const secondEnsure = authAutoRefreshService.ensure();
      finishRefresh();
      await Promise.all([firstEnsure, secondEnsure]);
      const stopFirst = authAutoRefreshService.start();
      const stopSecond = authAutoRefreshService.start();
      TestBed.tick();
      stopFirst();
      expect(document.cookie).toContain(`access_token=${token}`);
      stopFirst();
      TestBed.tick();
      http.expectNone(req => refresh(req.url));
      await vi.advanceTimersByTimeAsync(60_000);
      stopSecond();
      expect(document.cookie).not.toContain('access_token=');
      finishRefresh();
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(document.cookie).not.toContain('access_token=');
      http.expectNone(req => refresh(req.url));
      authAutoRefreshService.start();
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(6_000);
      finishRefresh();
      authService.logout();
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(60_000);
      http.verify();
    } finally {
      authService.logout();
      vi.useRealTimers();
    }
  });
});
