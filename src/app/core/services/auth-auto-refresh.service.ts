import { effect, inject, Service, signal } from '@angular/core';
import { catchError, finalize, firstValueFrom, map, Observable, of, shareReplay } from 'rxjs';
import { AuthService } from './auth.service';
import { jwtDecode } from 'jwt-decode';

const REFRESH_TOKEN_EVERY_MILLISECONDS = 60_000;  // 6 seconds
const COOKIE_MAX_AGE_SECONDS = 1_800;             // 30 minutes

@Service()
export class AuthAutoRefreshService {
  private readonly authService = inject(AuthService);
  readonly isLoggedIn = this.authService.isLoggedIn;

  private readonly callers = signal(0);

  private pendingRefresh$?: Observable<void>;
  private refreshing = signal(false);
  readonly isRefreshing = this.refreshing.asReadonly();

  constructor() {
    effect(onCleanup => {
      if (!this.isLoggedIn()) {
        this.clearCookie();
        return;
      }

      if (this.callers() <= 0) {
        return;
      }

      const interval = setInterval(() => this.refresh().subscribe(), REFRESH_TOKEN_EVERY_MILLISECONDS);
      onCleanup(() => clearInterval(interval));
    });
  }

  private hasValidCookie(): boolean {
    const token = this.authService.getAccessToken();
    if (!token) return false;

    try {
      const { exp } = jwtDecode(token);
      if (typeof exp !== 'number' || !Number.isFinite(exp) || exp <= Date.now() / 1000) {
        return false;
      }

      return document.cookie
        .split(';')
        .some(cookie => cookie.trimStart() === `access_token=${token}`);
    } catch {
      return false;
    }
  }
  private clearCookie(): void {
    try {
      document.cookie = 'access_token=; path=/; max-age=0; SameSite=None; Secure';
    } catch { }
  }
  private writeCookie(token: string): void {
    try {
      document.cookie = `access_token=${token}; path=/; max-age=${COOKIE_MAX_AGE_SECONDS}; SameSite=None; Secure`;
    } catch { }
  }

  private refresh(): Observable<void> {
    if (this.pendingRefresh$) return this.pendingRefresh$;
    this.refreshing.set(true);
    this.pendingRefresh$ = this.authService.refreshTokens().pipe(
      map(({ accessToken }) => {
        this.writeCookie(accessToken);
      }),
      catchError(() => {
        return of(undefined);
      }),
      finalize(() => {
        this.pendingRefresh$ = undefined;
        this.refreshing.set(false);
      }),
      shareReplay(1)
    );
    return this.pendingRefresh$;
  }

  start(): () => void {
    this.callers.update(count => count + 1);
    let active = true;
    return () => {
      if (active) {
        active = false;
        this.callers.update(count => count - 1);
      }
    };
  }

  async ensure(): Promise<void> {
    if (this.pendingRefresh$ || !this.hasValidCookie()) {
      await firstValueFrom(this.refresh());
    }
  }
}
