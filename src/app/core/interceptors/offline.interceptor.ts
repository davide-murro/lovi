import { HttpErrorResponse, HttpInterceptorFn, HttpResponse } from '@angular/common/http';
import { inject, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { catchError, from, of, switchMap, throwError, tap } from 'rxjs';
import { UserProfileDto } from '../models/dtos/user-profile-dto.model';
import { environment } from '../../../environments/environment';
import { AuthService } from '../services/auth.service';
import { OfflineService } from '../services/offline.service';

/**
 * Serve downloaded media locally and prefer fresh API data for JSON reads.
 * untracked keeps router and session signals out of the calling effect's dependencies.
 */
export const offlineInterceptor: HttpInterceptorFn = (req, next) => untracked(() => {
  const router = inject(Router);
  const auth = inject(AuthService);

  // During route resolution router.url can still point to the previous screen.
  // Editors need live data even when a downloaded copy exists.
  const path = router.currentNavigation()?.extractedUrl.toString() ?? router.url;
  if (req.method !== 'GET' || path.startsWith('/edit') || !auth.isLoggedIn()) return next(req);

  const account = auth.authUser();

  // Resolve relative URLs before restricting lookups to this API's base path.
  const base = new URL(environment.apiUrl + '/', document.baseURI).href;
  const url = new URL(req.urlWithParams, document.baseURI);
  if (!url.href.toLowerCase().startsWith(base.toLowerCase())) return next(req);

  const route = url.pathname.slice(new URL(base).pathname.length).toLowerCase();
  const isCurrentUser = route === 'users/profiles/me';
  if (!isCurrentUser && (!/^(books|podcasts|creators)(\/|$)/.test(route))) return next(req);

  const offline = inject(OfflineService);
  // Keep query parameters in the asset key so previews and full covers stay distinct.
  if (req.responseType === 'blob') {
    return from(offline.asset(req.urlWithParams)).pipe(
      switchMap(blob => blob ? of(new HttpResponse({ body: blob, url: url.href })) : next(req))
    );
  }

  if (req.responseType !== 'json') return next(req);

  // Route known offline requests through the same fallback as a network failure.
  const response = navigator.onLine === false
    ? throwError(() => new HttpErrorResponse({ status: 0, url: url.href }))
    : next(req);

  // Save successful profile responses before catchError can substitute a local copy.
  // The caller can use the response while IndexedDB finishes writing.
  return response.pipe(tap(event => {
    // check if still the same session
    if (auth.authUser() !== account) throw new Error('Session changed');

    if (isCurrentUser && event instanceof HttpResponse && event.body) {
      void offline.saveCurrentUser(event.body as UserProfileDto).catch(error =>
        console.error('Could not save offline user profile', error)
      );
    }
  }), catchError(async error => {
    // Preserve client errors, including authorization failures and deleted records.
    if (error.status !== 0 && !(error.status >= 500)) throw error;

    // check if still the same session
    if (auth.authUser() !== account) throw new Error('Session changed');

    // Wait for the initial catalog read. A missing record propagates the original error.
    await offline.ensure();

    if (isCurrentUser) {
      const body = offline.currentUser();
      if (!body) throw error;
      return new HttpResponse({ body, url: url.href });
    }
    const episode = /^podcasts\/(\d+)\/episodes\/(\d+)$/.exec(route);
    if (episode) {
      const body = offline.episodes().find(e => e.podcastId === Number(episode[1]) && e.id === Number(episode[2]));
      if (!body) throw error;
      return new HttpResponse({ body, url: url.href });
    }

    const match = /^(books|podcasts|creators)(?:\/(paged|\d+))?$/.exec(route);
    if (!match) throw error;

    const table = match[1] as 'books' | 'podcasts' | 'creators';
    const items = offline[table]();
    if (match[2] && match[2] !== 'paged') {
      const body = items.find(item => item.id === Number(match[2]));
      if (!body) throw error;
      return new HttpResponse({ body, url: url.href });
    }
    if (!match[2]) return new HttpResponse({ body: items, url: url.href });

    // Reproduce the paged API response over the downloaded subset. Filter and sort
    // before slicing so page boundaries and totals reflect all local matches.
    const params = url.searchParams;
    const search = params.get('search') ?? '';
    const sortBy = params.get('sortBy') ?? 'name';
    const sortOrder = params.get('sortOrder') ?? 'asc';
    const pageNumber = Math.max(1, Number(params.get('pageNumber')) || 1);
    const pageSize = Math.max(1, Number(params.get('pageSize')) || 10);
    const filtered = items.filter(item => {
      const fields = 'nickname' in item ? [item.nickname, item.name, item.surname] : [item.name, item.description];
      return fields.some(field => field?.toLowerCase().includes(search.toLowerCase()));
    });
    filtered.sort((a, b) => {
      const key = table === 'creators' && sortBy === 'name' ? 'nickname' : sortBy;
      const left = Reflect.get(a, key);
      const right = Reflect.get(b, key);
      return String(left ?? '').localeCompare(String(right ?? ''), undefined, { numeric: true }) *
        (sortOrder === 'desc' ? -1 : 1);
    });
    const offset = (pageNumber - 1) * pageSize;
    return new HttpResponse({
      url: url.href, body: {
        items: filtered.slice(offset, offset + pageSize),
        totalCount: filtered.length,
        totalPages: Math.ceil(filtered.length / pageSize),
        pagedQuery: { pageNumber, pageSize, sortBy, sortOrder, search }
      }
    });
  }));
});
