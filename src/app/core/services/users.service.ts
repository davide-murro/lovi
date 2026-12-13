import { effect, inject, Service, signal } from '@angular/core';
import { environment } from '../../../environments/environment';
import { HttpClient, HttpParams } from '@angular/common/http';
import { finalize, map, Observable, shareReplay, switchMap, tap } from 'rxjs';
import { AuthService } from './auth.service';
import { UserDto } from '../models/dtos/auth/user-dto.model';
import { PagedQuery } from '../models/dtos/pagination/paged-query.model';
import { PagedResult } from '../models/dtos/pagination/paged-result.model';
import { UserProfileDto } from '../models/dtos/user-profile-dto.model';

@Service()
export class UsersService {
  private apiUrl = environment.apiUrl + '/users';
  private http = inject(HttpClient);
  private authService = inject(AuthService);
  
  private getMe$?: Observable<UserProfileDto>;

  private readonly _myUser = signal<UserProfileDto | null>(null);
  public readonly myUser = this._myUser.asReadonly();

  constructor() {
    effect(onCleanup => {
      if (!this.authService.authUser()) return;
      const request = this.getMe().subscribe({ error: () => {} });
      onCleanup(() => {
        request.unsubscribe();
        this.getMe$ = undefined;
        this._myUser.set(null);
      });
    });
  }

  // GET all users
  getAll(): Observable<UserDto[]> {
    return this.http.get<UserDto[]>(this.apiUrl);
  }

  // GET user by id
  getById(id: string): Observable<UserDto> {
    return this.http.get<UserDto>(`${this.apiUrl}/${id}`);
  }

  // POST create user
  create(user: UserDto): Observable<UserDto> {
    return this.http.post<UserDto>(this.apiUrl, user);
  }

  // PUT update user
  update(id: string, user: UserDto): Observable<void> {
    return this.http.put<void>(`${this.apiUrl}/${id}`, user);
  }

  // DELETE user
  delete(id: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/${id}`);
  }

  // GET paged users
  getPaged(query: PagedQuery): Observable<PagedResult<UserDto>> {
    const params = new HttpParams({ fromObject: { ...query } });
    return this.http.get<PagedResult<UserDto>>(`${this.apiUrl}/paged`, { params });
  }

  // ADD user role
  addRole(id: string, roleId: string): Observable<void> {
    return this.http.post<void>(`${this.apiUrl}/${id}/roles/${roleId}`, null);
  }

  // REMOVE user role
  removeRole(id: string, roleId: string): Observable<void> {
    return this.http.delete<void>(`${this.apiUrl}/${id}/roles/${roleId}`);
  }
  
  // GET current user
  getMe(): Observable<UserProfileDto> {
    if (this.getMe$) return this.getMe$;

    const request = this.http.get<UserProfileDto>(`${this.apiUrl}/profiles/me`).pipe(
      tap(user => this._myUser.set(user)),
      finalize(() => {
        if (this.getMe$ === request) this.getMe$ = undefined;
      }),
      shareReplay(1)
    );

    this.getMe$ = request;
    return request;
  }
  
  // PUT update current user
  updateMe(user: UserProfileDto): Observable<void> {
    return this.http.put<void>(`${this.apiUrl}/profiles/me`, user).pipe(
      switchMap(result => this.getMe().pipe(map(() => result)))
    );
  }
}
