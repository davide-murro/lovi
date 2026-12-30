import { Directive, ElementRef, OnChanges, OnDestroy, SimpleChanges, inject, Renderer2, HostListener, input, signal } from '@angular/core';
import { AuthAutoRefreshService } from '../services/auth-auto-refresh.service';
import { OfflineService } from '../services/offline.service';

@Directive({
  selector: 'img[secureSrc], audio[secureSrc]',
  host: {
    '[class]': "tagName()",
    '[class.loading]': 'isLoading()',
    '[class.error]': "isError()",
  },
})
export class SecureMediaDirective implements OnChanges, OnDestroy {
  secureSrc = input<string | null | undefined>();
  secureOffline = input<boolean>(false);
  secureAuth = input<boolean>(false);

  private el = inject(ElementRef);
  private renderer = inject(Renderer2);
  private authAutoRefreshService = inject(AuthAutoRefreshService);
  private offline = inject(OfflineService);

  private readonly tagName = signal(this.el.nativeElement.tagName?.toLowerCase());
  private readonly isLoading = signal(false);
  private readonly isError = signal(false);

  private objectUrl?: string;
  private loadId = 0;
  private stopAutoRefresh?: () => void;

  ngOnChanges(changes: SimpleChanges) {
    if (changes['secureAuth'] && this.tagName() === 'audio') {
      if (this.secureAuth()) {
        this.stopAutoRefresh = this.authAutoRefreshService.start();
      } else {
        this.stopAutoRefresh?.();
        this.stopAutoRefresh = undefined;
      }
    }

    if (changes['secureSrc'] || changes['secureAuth'] || changes['secureOffline']) {
      this.clearMedia();
      this.loadMedia();
    }
  }

  ngOnDestroy(): void {
    this.loadId++;
    this.clearMedia();
    this.stopAutoRefresh?.();
  }

  private async loadMedia() {
    const id = ++this.loadId;
    const url = this.secureSrc();
    if (!url) return;

    let crossorigin = 'anonymous';

    this.isLoading.set(true);
    this.isError.set(false);

    // Direct passthrough for blobs and data uris
    if (url.startsWith('blob:') || url.startsWith('data:')) {
      this.renderer.setAttribute(this.el.nativeElement, 'src', url);
      return;
    }

    // set the src attribute based on the secureOffline and secureAuth flags
    if (this.secureOffline()) {
      const blob = await this.offline.asset(url);
      if (id !== this.loadId) return;
      if (blob) {
        this.objectUrl = URL.createObjectURL(blob);
        this.renderer.setAttribute(this.el.nativeElement, 'src', this.objectUrl);
        return;
      }
    }
    if (this.secureAuth()) {
      crossorigin = 'use-credentials';
      if (this.authAutoRefreshService.isLoggedIn()) await this.authAutoRefreshService.ensure();
      if (id !== this.loadId) return;
    }

    this.renderer.setAttribute(this.el.nativeElement, 'crossorigin', crossorigin);
    this.renderer.setAttribute(this.el.nativeElement, 'src', url);
  }

  private clearMedia() {
    this.isLoading.set(false);
    this.isError.set(false);

    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = undefined;

    this.renderer.removeAttribute(this.el.nativeElement, 'src');
  }

  @HostListener('load')
  @HostListener('canplay')
  onLoad() {
    this.isLoading.set(false);
    this.isError.set(false);
  }

  @HostListener('error')
  onError() {
    this.isLoading.set(false);
    this.isError.set(true);
  }
}
