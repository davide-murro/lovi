import { TestBed } from '@angular/core/testing';
import { ResolveFn } from '@angular/router';

import { bookResolver } from './book.resolver';
import { BookDto } from '../models/dtos/book-dto.model';

describe('bookResolver', () => {
  const executeResolver: ResolveFn<BookDto | null> = (...resolverParameters) => 
      TestBed.runInInjectionContext(() => bookResolver(...resolverParameters));

  beforeEach(() => {
    TestBed.configureTestingModule({});
  });

  it('should be created', () => {
    expect(executeResolver).toBeTruthy();
  });
});
