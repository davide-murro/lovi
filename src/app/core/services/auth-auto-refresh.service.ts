import { effect, inject, Service, signal } from '@angular/core';
import { catchError, finalize, firstValueFrom, map, Observable, of, shareReplay } from 'rxjs';
import { AuthService } from './auth.service';

const REFRESH_TOKEN_EVERY_MILLISECONDS = 60_000;  // 60 seconds
const COOKIE_MAX_AGE_SECONDS = 1_800;             // 30 minutes

@Service()
export class AuthAutoRefreshService {
  private authService = inject(AuthService);

  private callers = signal(0);
  private pendingRefresh$?: Observable<void>;
  private refreshing = signal(false);

  readonly isLoggedIn = this.authService.isLoggedIn;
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
  private writeCookie(): void {
    const token = this.authService.getAccessToken();
    if (!token) return;

    try {
      document.cookie = `access_token=${token}; path=/; max-age=${COOKIE_MAX_AGE_SECONDS}; SameSite=None; Secure`;
    } catch { }
  }

  private refresh(): Observable<void> {
    if (this.pendingRefresh$) return this.pendingRefresh$;
    this.refreshing.set(true);
    this.pendingRefresh$ = this.authService.refreshTokens().pipe(
      map(() => {
        this.writeCookie();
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
    if (this.pendingRefresh$ || !this.authService.isAccessTokenValid()) await firstValueFrom(this.refresh());
    if (!this.hasValidCookie()) this.writeCookie();
  }
}
