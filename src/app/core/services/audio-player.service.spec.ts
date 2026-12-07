import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthAutoRefreshService } from './auth-auto-refresh.service';
import { AudioPlayerService } from './audio-player.service';
import { OfflineUrlPipe } from '../pipes/offline-url.pipe';

describe('AudioPlayerService', () => {
  it('keeps credentials across track changes and discards a superseded load', async () => {
    const audio = document.createElement('audio');
    vi.spyOn(audio, 'load').mockImplementation(() => {});
    vi.spyOn(audio, 'pause').mockImplementation(() => {});
    vi.spyOn(audio, 'play').mockResolvedValue(undefined);
    vi.stubGlobal('Audio', class { constructor() { return audio; } });
    const release = vi.fn();
    const start = vi.fn(() => release);
    let resolveSecond!: () => void;
    const ensure = vi.fn().mockResolvedValue(undefined);
    try {
      TestBed.configureTestingModule({
        providers: [
          { provide: AuthAutoRefreshService, useValue: { isLoggedIn: () => true, start, ensure } },
          { provide: OfflineUrlPipe, useValue: { transform: (url: string) => url } },
        ],
      });
      const player = TestBed.inject(AudioPlayerService);
      const play = (title: string) => player.playTrack({ title, audioSrc: '/' + title, referenceLink: '' });
      play('first');
      await Promise.resolve();
      TestBed.tick();
      expect(audio.getAttribute('src')).toBe('/first');
      ensure.mockImplementationOnce(() => new Promise<void>(resolve => { resolveSecond = resolve; }));
      play('second');
      play('third');
      TestBed.tick();
      await Promise.resolve();
      resolveSecond();
      await Promise.resolve();
      expect(audio.getAttribute('src')).toBe('/third');
      expect(audio.crossOrigin).toBe('use-credentials');
      expect(start).toHaveBeenCalledTimes(1);
      expect(release).not.toHaveBeenCalled();
      player.stop();
      expect(release).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
