import { effect, inject, Service, signal } from '@angular/core';
import { environment } from '../../../environments/environment';
import { HttpClient } from '@angular/common/http';
import { finalize, map, Observable, shareReplay, switchMap, tap } from 'rxjs';
import { LibraryDto } from '../models/dtos/library-dto.model';
import { ManageLibraryDto } from '../models/dtos/manage-library-dto.model';
import { AuthService } from './auth.service';

@Service()
export class LibrariesService {
  private apiUrl = environment.apiUrl + '/libraries';
  private http = inject(HttpClient);
  private authService = inject(AuthService);

  private getMe$?: Observable<LibraryDto[]>;

  // myLibrary
  private readonly _myLibrary = signal<LibraryDto[] | null>(null);
  public readonly myLibrary = this._myLibrary.asReadonly();

  private readonly _isLoading = signal(false);
  public readonly isLoading = this._isLoading.asReadonly();

  constructor() {
    effect(onCleanup => {
      if (!this.authService.authUser()) return;
      const request = this.getMe().subscribe({ error: () => {} });
      onCleanup(() => {
        request.unsubscribe();
        this.getMe$ = undefined;
        this._myLibrary.set(null);
        this._isLoading.set(false);
      });
    });
  }

  // GET my library
  getMe(): Observable<LibraryDto[]> {
    if (this.getMe$) return this.getMe$;

    this._isLoading.set(true);
    const request: Observable<LibraryDto[]> = this.http.get<LibraryDto[]>(`${this.apiUrl}/me`).pipe(
      tap(data => this._myLibrary.set(data)),
      finalize(() => {
        if (this.getMe$ !== request) return;
        this._isLoading.set(false);
        this.getMe$ = undefined;
      }),
      shareReplay(1)
    );

    this.getMe$ = request;
    return request;
  }

  // POST create library
  createMe(dto: ManageLibraryDto): Observable<LibraryDto> {
    this._isLoading.set(true);
    return this.http.post<LibraryDto>(`${this.apiUrl}/me`, dto).pipe(
      switchMap((result) => this.getMe().pipe(map(() => result))),
      finalize(() => this._isLoading.set(false))
    );
  }

  // POST create library list
  createMeList(dtos: ManageLibraryDto[]): Observable<LibraryDto[]> {
    this._isLoading.set(true);
    return this.http.post<LibraryDto[]>(`${this.apiUrl}/me/list`, dtos).pipe(
      switchMap((result) => this.getMe().pipe(map(() => result))),
      finalize(() => this._isLoading.set(false))
    );
  }

  // DELETE library
  deleteMe(id: number): Observable<void> {
    this._isLoading.set(true);
    return this.http.delete<void>(`${this.apiUrl}/me/${id}`).pipe(
      switchMap((result) => this.getMe().pipe(map(() => result))),
      finalize(() => this._isLoading.set(false))
    );
  }

  // DELETE all library
  deleteMeAll(): Observable<void> {
    this._isLoading.set(true);
    return this.http.delete<void>(`${this.apiUrl}/me`).pipe(
      switchMap((result) => this.getMe().pipe(map(() => result))),
      finalize(() => this._isLoading.set(false))
    );
  }

  // DELETE library list
  deleteMeList(ids: number[]): Observable<void> {
    this._isLoading.set(true);
    return this.http.delete<void>(`${this.apiUrl}/me/list`, { body: ids })
      .pipe(
        switchMap((result) => this.getMe().pipe(map(() => result))),
        finalize(() => this._isLoading.set(false))
      );
  }
}
