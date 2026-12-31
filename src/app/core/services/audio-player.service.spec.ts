import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthAutoRefreshService } from './auth-auto-refresh.service';
import { AudioPlayerService } from './audio-player.service';
import { OfflineService } from './offline.service';

describe('AudioPlayerService', () => {
  it('keeps credentials across track changes and discards a superseded load', async () => {
    const audio = document.createElement('audio');
    vi.spyOn(audio, 'load').mockImplementation(() => {});
    vi.spyOn(audio, 'pause').mockImplementation(() => {});
    vi.spyOn(audio, 'play').mockResolvedValue(undefined);
    vi.stubGlobal('Audio', class { constructor() { return audio; } });
    const mediaSession = { metadata: null, setActionHandler: vi.fn() };
    vi.stubGlobal('navigator', Object.create(navigator, { mediaSession: { value: mediaSession } }));
    vi.stubGlobal('MediaMetadata', class {
      constructor(data: MediaMetadataInit) { Object.assign(this, data); }
    });
    const cover = new Blob(['cover']);
    const revoke = vi.fn();
    vi.stubGlobal('URL', class extends URL {
      static override createObjectURL = vi.fn(() => 'blob:cover');
      static override revokeObjectURL = revoke;
    });
    const asset = async (url: string) => url === '/cover' ? cover : undefined;
    const release = vi.fn();
    const start = vi.fn(() => release);
    let resolveSecond!: () => void;
    const ensure = vi.fn().mockResolvedValue(undefined);
    try {
      TestBed.configureTestingModule({
        providers: [
          { provide: AuthAutoRefreshService, useValue: { isLoggedIn: () => true, start, ensure } },
          { provide: OfflineService, useValue: { asset } },
        ],
      });
      const player = TestBed.inject(AudioPlayerService);
      const play = (title: string) => player.playTrack({
        title, audioSrc: '/' + title, referenceLink: '', coverImageSrc: '/cover',
      });
      play('first');
      await vi.waitFor(() => expect(mediaSession.metadata).toMatchObject({
        title: 'first', artwork: [{ src: 'blob:cover' }],
      }));
      expect(URL.createObjectURL).toHaveBeenCalledWith(cover);
      TestBed.tick();
      expect(audio.getAttribute('src')).toBe('/first');
      ensure.mockImplementationOnce(() => new Promise<void>(resolve => { resolveSecond = resolve; }));
      play('second');
      await Promise.resolve();
      play('third');
      TestBed.tick();
      await vi.waitFor(() => expect(mediaSession.metadata).toMatchObject({ title: 'third' }));
      resolveSecond();
      await Promise.resolve();
      expect(audio.getAttribute('src')).toBe('/third');
      expect(audio.crossOrigin).toBe('use-credentials');
      const releases = release.mock.calls.length;
      expect(start).toHaveBeenCalledTimes(releases + 1);
      revoke.mockClear();
      player.stop();
      TestBed.tick();
      expect(mediaSession.metadata).toBeNull();
      expect(revoke).toHaveBeenCalledWith('blob:cover');
      expect(release).toHaveBeenCalledTimes(releases + 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
