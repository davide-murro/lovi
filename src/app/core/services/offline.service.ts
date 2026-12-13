import { computed, effect, inject, Service, signal, WritableSignal } from '@angular/core';
import { firstValueFrom, Observable } from 'rxjs';
import { AuthService } from './auth.service';
import { CreatorDto } from '../models/dtos/creator-dto.model';
import { BookDto } from '../models/dtos/book-dto.model';
import { PodcastDto } from '../models/dtos/podcast-dto.model';
import { PodcastEpisodeDto } from '../models/dtos/podcast-episode-dto.model';
import { CreatorsService } from './creators.service';
import { BooksService } from './books.service';
import { PodcastsService } from './podcasts.service';
import { UsersService } from './users.service';
import { UserProfileDto } from '../models/dtos/user-profile-dto.model';

type Catalog = {
  books: BookDto[];
  podcastEpisodes: PodcastEpisodeDto[];
  podcasts: PodcastDto[];
  creators: CreatorDto[];
  users: UserProfileDto[];
};

type Table = keyof Catalog | 'assets';
type Row = { table: Table; key: string; value: Catalog[keyof Catalog][number] | Blob };

type OfflineSession = {
  account: string;
  connection?: Promise<IDBDatabase>;
  catalog: WritableSignal<Catalog | null>;
  pending: WritableSignal<string[]>;
};

/**
 * Keep an in-memory catalog for the active account and load media blobs on demand.
 * Each account has its own IndexedDB database, connection and pending operations.
 */
@Service()
export class OfflineService {
  private readonly authService = inject(AuthService);
  private readonly creatorsService = inject(CreatorsService);
  private readonly booksService = inject(BooksService);
  private readonly podcastsService = inject(PodcastsService);
  private readonly usersService = inject(UsersService);

  private readonly catalogTables = ['books', 'podcastEpisodes', 'podcasts', 'creators', 'users'] as const;
  private readonly tables: Table[] = [...this.catalogTables, 'assets'];
  // Async operations capture this object and can detect a session change by identity.
  private readonly session = computed<OfflineSession | null>(() => {
    const account = this.authService.authUser();
    if (!account) return null;
    return { account, catalog: signal<Catalog | null>(null), pending: signal<string[]>([]) };
  });
  private readonly catalog = computed(() => this.session()?.catalog() ?? {
    books: [], podcastEpisodes: [], podcasts: [], creators: [], users: []
  });

  public readonly currentUser = computed(() => this.catalog().users.find(user => user.id === this.session()?.account));
  public readonly books = computed(() => this.catalog().books);
  public readonly creators = computed(() => this.catalog().creators);
  public readonly episodes = computed(() => this.catalog().podcastEpisodes);
  // Rebuild each podcast from saved episodes so partial downloads show only playable items.
  public readonly podcasts = computed(() => this.catalog().podcasts.map(p => ({
    ...p, episodes: this.episodes().filter(e => e.podcastId === p.id)
  })));

  constructor() {
    effect(() => {
      const session = this.session();
      if (session) void this.refresh(session).catch(() => { });
    });
    // The interceptor saves fresh getMe responses. Cancel an outstanding request
    // when the session changes and keep the saved profile if the request fails.
    effect(onCleanup => {
      if (!this.session()) return;
      const request = this.usersService.getMe().subscribe({ error: () => {} });
      onCleanup(() => request.unsubscribe());
    });
  }

  private openDatabase(session: OfflineSession) {
    // Share the pending open across concurrent reads and allow a retry after failure.
    if (!session.connection) {
      session.connection = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('lovi-offline-' + session.account, 2);
        // Version 2 adds users while preserving downloads from version 1.
        request.onupgradeneeded = () => {
          for (const table of this.tables) {
            if (!request.result.objectStoreNames.contains(table)) request.result.createObjectStore(table);
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          // Release the connection when another tab requests a schema upgrade.
          db.onversionchange = () => db.close();
          resolve(db);
        };
        request.onerror = () => reject(request.error);
      }).catch(error => {
        console.error('OfflineService.openDatabase: could not open IndexedDB', error);
        session.connection = undefined;
        throw error;
      });
    }
    return session.connection;
  }

  // Read metadata in one transaction and publish the snapshot after all stores resolve.
  private async refresh(session: OfflineSession) {
    const db = await this.openDatabase(session);
    const tx = db.transaction([...this.catalogTables]);
    const catalog: Catalog = { books: [], podcastEpisodes: [], podcasts: [], creators: [], users: [] };
    await Promise.all(this.catalogTables.map(async table => {
      await new Promise<void>((resolve, reject) => {
        const request = tx.objectStore(table).getAll();
        request.onsuccess = () => {
          catalog[table] = request.result;
          resolve();
        };
        request.onerror = () => {
          console.error('OfflineService.refresh: could not read table', table, request.error);
          reject(request.error);
        };
      });
    }));
    session.catalog.set(catalog);
  }

  /**
   * Reject overlapping changes for the same owner in this session. Omitting collect removes
   * the target. Commit metadata, media and cleanup together before refreshing signals.
   */
  private async updateDownload(table: 'books' | 'podcastEpisodes' | 'creators', id: number, owner: string, collect?: () => Promise<Row[]>) {
    const session = this.session();
    if (!session) throw new Error('Offline account unavailable');
    if (session.pending().includes(owner)) throw new Error('Download already in progress');
    session.pending.update(owners => [...owners, owner]);
    try {
      // Ask the browser to protect downloads from eviction. A denial still allows saving.
      if (collect) void navigator.storage?.persist?.().catch(() => { });
      // Finish network requests first. IndexedDB can close an idle transaction between awaits.
      const rows = collect ? await collect() : [];

      const db = await this.openDatabase(session);
      if (session !== this.session()) throw new Error('Session changed'); 

      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(this.tables, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('Offline transaction aborted'));
        try {
          // Capture links before replacing or removing a download. Unrelated standalone creators stay saved.
          const previousCreatorIds = new Set<number>();
          const remember = (creator: CreatorDto) => {
            if (creator.id !== undefined) previousCreatorIds.add(creator.id);
          };
          if (table !== 'creators') {
            const previous = tx.objectStore(table).get(String(id));
            previous.onsuccess = () => {
              if (table === 'books') {
                const book: BookDto | undefined = previous.result;
                book?.readers?.forEach(remember);
                book?.writers?.forEach(remember);
              } else {
                const episode: PodcastEpisodeDto | undefined = previous.result;
                episode?.voicers?.forEach(remember);
                episode?.podcast?.voicers?.forEach(remember);
              }
            };
          }
          for (const row of rows) {
            if (row.table === 'podcasts') {
              const previous = tx.objectStore('podcasts').get(row.key);
              previous.onsuccess = () => (previous.result as PodcastDto | undefined)?.voicers?.forEach(remember);
            }
          }
          if (!collect) tx.objectStore(table).delete(String(id));
          for (const row of rows) tx.objectStore(row.table).put(row.value, row.key);

          // Read the updated catalog in this transaction, then prune unreferenced rows.
          const books = tx.objectStore('books').getAll();
          const episodes = tx.objectStore('podcastEpisodes').getAll();
          const podcasts = tx.objectStore('podcasts').getAll();
          const creators = tx.objectStore('creators').getAll();
          const assets = tx.objectStore('assets').getAllKeys();
          // This request was queued last, so the preceding reads have completed.
          // Queue cleanup here while the same read/write transaction is still active.
          assets.onsuccess = () => {
            const savedBooks: BookDto[] = books.result;
            const savedEpisodes: PodcastEpisodeDto[] = episodes.result;
            const podcastIds = new Set(savedEpisodes.map(e => e.podcastId ?? e.podcast?.id));
            const media = new Set<string>();
            
            const keepMedia = (item: BookDto | PodcastEpisodeDto | PodcastDto | CreatorDto) => {
              if (item.coverImageUrl) media.add(item.coverImageUrl);
              if (item.coverImagePreviewUrl) media.add(item.coverImagePreviewUrl);
              if ('audioUrl' in item && item.audioUrl) media.add(item.audioUrl);
              if ('fileUrl' in item && item.fileUrl) media.add(item.fileUrl);
            };

            const linkedCreatorIds = new Set<number>();
            const keepCreator = (creator: CreatorDto) => {
              if (creator.id !== undefined) linkedCreatorIds.add(creator.id);
              keepMedia(creator);
            };

            for (const book of savedBooks) {
              keepMedia(book);
              book.readers?.forEach(keepCreator);
              book.writers?.forEach(keepCreator);
            }
            for (const episode of savedEpisodes) {
              keepMedia(episode);
              episode.voicers?.forEach(keepCreator);
              if (episode.podcast) {
                keepMedia(episode.podcast);
                episode.podcast.voicers?.forEach(keepCreator);
              }
            }
            for (const podcast of podcasts.result as PodcastDto[]) {
              if (podcastIds.has(podcast.id)) {
                keepMedia(podcast);
                podcast.voicers?.forEach(keepCreator);
              } else {
                podcast.voicers?.forEach(remember);
                tx.objectStore('podcasts').delete(String(podcast.id));
              }
            }
            for (const creator of creators.result as CreatorDto[]) {
              if (creator.id !== undefined && previousCreatorIds.has(creator.id) && !linkedCreatorIds.has(creator.id)) {
                tx.objectStore('creators').delete(String(creator.id));
              } else {
                keepMedia(creator);
              }
            }
            // Several downloads may share a URL. Remove it only after its last reference is gone.
            for (const key of assets.result) {
              if (!media.has(String(key))) tx.objectStore('assets').delete(key);
            }
          };
        } catch (error) {
          tx.abort();
          reject(error);
        }
      });
      await this.refresh(session);
    } finally {
      session.pending.update(owners => owners.filter(key => key !== owner));
    }
  }

  // An HTTP fallback may need the catalog before the initial IndexedDB read finishes.
  public async ensure() {
    const session = this.session();
    if (session && !session.catalog()) await this.refresh(session);
  }

  // A missing blob, failed read or account switch lets the caller try the network.
  public async asset(url: string) {
    const session = this.session();
    if (!session) return;
    try {
      const db = await this.openDatabase(session);
      const assets = db.transaction('assets').objectStore('assets');
      const blob = await new Promise<Blob | undefined>((resolve, reject) => {
        const request = assets.get(url);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      if (session === this.session()) return blob;
      return undefined;
    } catch (error) {
      console.error('OfflineService.asset: could not read saved media', error);
      // The caller can still load the media from its network URL.
      return undefined;
    }
  }

  // Check the response owner and recheck the session after opening the database.
  // Publish the profile only after commit to keep the catalog consistent on failure.
  public async saveCurrentUser(user: UserProfileDto) {
    const session = this.session();
    if (!session || user.id !== session.account) return;
    const db = await this.openDatabase(session);
    if (session !== this.session()) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('users', 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.objectStore('users').put(user, user.id);
    });
    session.catalog.update(catalog => catalog && { ...catalog, users: [user] });
  }

  public isCreatorDownloaded(id: number) {
    return this.creators().some(creator => creator.id === id);
  }
  public isBookDownloaded(id: number) {
    return this.books().some(b => b.id === id);
  }
  public isPodcastEpisodeDownloaded(id: number) { 
    return this.episodes().some(e => e.id === id); 
  }
  public isPodcastDownloaded(id: number) { 
    return this.podcasts().some(p => p.id === id); 
  }

  public isBookPending(id: number) {
    return this.session()?.pending().includes('book/' + id) ?? false;
  }
  public isPodcastPending(id: number) {
    return this.session()?.pending().some(owner => owner.startsWith('podcast/' + id + '/')) ?? false;
  }
  public isEpisodePending(id: number) {
    return this.session()?.pending().some(owner =>
      owner.startsWith('podcast/') && owner.endsWith('/' + id)
    ) ?? false;
  }
  public isCreatorPending(id: number) {
    return this.session()?.pending().includes('creator/' + id) ?? false;
  }

  public async downloadCreator(item: CreatorDto) {
    const id = item.id;
    if (!id) return;
    await this.updateDownload('creators', id, 'creator/' + id, async () => {
      const creator = await firstValueFrom(this.creatorsService.getById(id));
      const rows: Row[] = [{ table: 'creators', key: String(id), value: creator }];
      const assets = new Map<string, Observable<Blob>>();
      if (creator.coverImageUrl) {
        assets.set(creator.coverImageUrl, this.creatorsService.getCover(id));
      }
      if (creator.coverImagePreviewUrl) {
        assets.set(creator.coverImagePreviewUrl, this.creatorsService.getCover(id, true));
      }
      for (const [url, request] of assets) {
        rows.push({ table: 'assets', key: url, value: await firstValueFrom(request) });
      }
      return rows;
    });
  }
  public async downloadBook(item: BookDto) {
    const id = item.id;
    if (!id) return;
    await this.updateDownload('books', id, 'book/' + id, async () => {
      const book = await firstValueFrom(this.booksService.getById(id));
      const people = [...(book.readers ?? []), ...(book.writers ?? [])];
      const creatorIds = new Set(people.map(person => person.id).filter(id => id !== undefined));
      const creators = await Promise.all(
        Array.from(creatorIds, creatorId => firstValueFrom(this.creatorsService.getById(creatorId)))
      );
      const rows: Row[] = [
        { table: 'books', key: String(id), value: book },
        ...creators.map((creator): Row => ({
          table: 'creators',
          key: String(creator.id),
          value: creator
        }))
      ];
      const assets = new Map<string, Observable<Blob>>();
      if (book.audioUrl) {
        assets.set(book.audioUrl, this.booksService.getAudio(id));
      }
      if (book.fileUrl) {
        assets.set(book.fileUrl, this.booksService.getFile(id));
      }
      if (book.coverImageUrl) {
        assets.set(book.coverImageUrl, this.booksService.getCover(id));
      }
      if (book.coverImagePreviewUrl) {
        assets.set(book.coverImagePreviewUrl, this.booksService.getCover(id, true));
      }
      for (const creator of creators) {
        if (creator.coverImageUrl) {
          assets.set(creator.coverImageUrl, this.creatorsService.getCover(creator.id!));
        }
        if (creator.coverImagePreviewUrl) {
          assets.set(creator.coverImagePreviewUrl, this.creatorsService.getCover(creator.id!, true));
        }
      }
      for (const [url, request] of assets) {
        rows.push({ table: 'assets', key: url, value: await firstValueFrom(request) });
      }
      return rows;
    });
  }
  public async downloadPodcastEpisode(item: PodcastEpisodeDto) {
    const podcastId = item.podcastId ?? item.podcast?.id;
    const episodeId = item.id;
    if (!podcastId || !episodeId) return;
    await this.updateDownload('podcastEpisodes', episodeId, 'podcast/' + podcastId + '/' + episodeId, async () => {
      const episode = await firstValueFrom(this.podcastsService.getEpisodeById(podcastId, episodeId));
      const podcast = await firstValueFrom(this.podcastsService.getById(podcastId));
      const summary = { ...podcast, episodes: undefined };
      const people = [...(episode.voicers ?? []), ...(podcast.voicers ?? [])];
      const creatorIds = new Set(people.map(person => person.id).filter(id => id !== undefined));
      const creators = await Promise.all(
        Array.from(creatorIds, creatorId => firstValueFrom(this.creatorsService.getById(creatorId)))
      );
      const rows: Row[] = [
        { table: 'podcastEpisodes', key: String(episodeId), value: { ...episode, podcastId, podcast: summary } },
        { table: 'podcasts', key: String(podcastId), value: summary },
        ...creators.map((creator): Row => ({
          table: 'creators',
          key: String(creator.id),
          value: creator
        }))
      ];
      const assets = new Map<string, Observable<Blob>>();
      if (episode.audioUrl) {
        assets.set(episode.audioUrl, this.podcastsService.getEpisodeAudio(podcastId, episodeId));
      }
      if (episode.coverImageUrl) {
        assets.set(episode.coverImageUrl, this.podcastsService.getEpisodeCover(podcastId, episodeId));
      }
      if (episode.coverImagePreviewUrl) {
        assets.set(episode.coverImagePreviewUrl, this.podcastsService.getEpisodeCover(podcastId, episodeId, true));
      }
      if (podcast.coverImageUrl) {
        assets.set(podcast.coverImageUrl, this.podcastsService.getCover(podcastId));
      }
      if (podcast.coverImagePreviewUrl) {
        assets.set(podcast.coverImagePreviewUrl, this.podcastsService.getCover(podcastId, true));
      }
      for (const creator of creators) {
        if (creator.coverImageUrl) {
          assets.set(creator.coverImageUrl, this.creatorsService.getCover(creator.id!));
        }
        if (creator.coverImagePreviewUrl) {
          assets.set(creator.coverImagePreviewUrl, this.creatorsService.getCover(creator.id!, true));
        }
      }
      for (const [url, request] of assets) {
        rows.push({ table: 'assets', key: url, value: await firstValueFrom(request) });
      }
      return rows;
    });
  }
  // Commit one episode at a time so a retry can skip completed downloads.
  public async downloadPodcast(podcast: PodcastDto) {
    const session = this.session();
    for (const episode of podcast.episodes ?? []) {
      if (session !== this.session()) {
        throw new Error('Session changed');
      }
      if (!this.isPodcastEpisodeDownloaded(episode.id!)) {
        await this.downloadPodcastEpisode({ ...episode, podcastId: podcast.id });
      }
    }
  }

  public removeBook(id: number) {
    return this.updateDownload('books', id, 'book/' + id);
  }
  public async removePodcastEpisode(id: number) {
    const episode = this.episodes().find(e => e.id === id);
    if (episode?.podcastId) await this.updateDownload('podcastEpisodes', id, 'podcast/' + episode.podcastId + '/' + id);
  }
  public async removePodcast(id: number) {
    const session = this.session();
    for (const episode of this.episodes().filter(e => e.podcastId === id)) {
      if (session !== this.session()) {
        throw new Error('Session changed');
      }
      await this.updateDownload('podcastEpisodes', episode.id!, 'podcast/' + id + '/' + episode.id);
    }
  }
  public removeCreator(id: number) {
    return this.updateDownload('creators', id, 'creator/' + id);
  }
}
