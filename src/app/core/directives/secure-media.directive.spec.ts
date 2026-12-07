import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthUrlPipe } from '../pipes/auth-url.pipe';
import { OfflineUrlPipe } from '../pipes/offline-url.pipe';
import { AuthAutoRefreshService } from '../services/auth-auto-refresh.service';
import { AuthService } from '../services/auth.service';
import { SecureMediaDirective } from './secure-media.directive';

@Component({
  imports: [SecureMediaDirective],
  template: `
    <img secureSrc="/api/books/1/cover" [secureOffline]="true" [secureAuth]="protectedImage()" />
    <audio secureSrc="" [secureAuth]="true"></audio>
  `,
})
class MediaHost {
  protectedImage = signal(false);
}

describe('SecureMediaDirective', () => {
  it('starts periodic refresh only for audio and ensures the protected image cookie on demand', async () => {
    const ensure = vi.fn().mockResolvedValue(undefined);
    const stopAudio = vi.fn();
    const start = vi.fn().mockReturnValue(stopAudio);
    TestBed.configureTestingModule({
      providers: [
        { provide: AuthAutoRefreshService, useValue: { start, ensure, isLoggedIn: () => true } },
        { provide: AuthService, useValue: {} },
        { provide: AuthUrlPipe, useValue: {} },
        { provide: OfflineUrlPipe, useValue: { transform: (url: string) => url } },
      ],
    });
    const fixture = TestBed.createComponent(MediaHost);
    fixture.detectChanges();
    expect(start).toHaveBeenCalledTimes(1);

    fixture.componentInstance.protectedImage.set(true);
    fixture.detectChanges();
    expect(start).toHaveBeenCalledTimes(1);
    await new Promise(resolve => setTimeout(resolve, 0));
    const image = fixture.nativeElement.querySelector('img');
    expect(ensure).toHaveBeenCalledTimes(1);
    expect(image.crossOrigin).toBe('use-credentials');
    expect(image.getAttribute('src')).toBe('/api/books/1/cover');

    fixture.componentInstance.protectedImage.set(false);
    fixture.detectChanges();
    expect(stopAudio).not.toHaveBeenCalled();

    fixture.destroy();
    expect(stopAudio).toHaveBeenCalledTimes(1);
  });
});
