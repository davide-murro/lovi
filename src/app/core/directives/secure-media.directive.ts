import { Directive, ElementRef, OnChanges, OnDestroy, SimpleChanges, inject, Renderer2, HostListener, input, signal } from '@angular/core';
import { AuthAutoRefreshService } from '../services/auth-auto-refresh.service';
import { OfflineService } from '../services/offline.service';

const EMPTY_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

@Directive({
  selector: 'img[secureSrc], audio[secureSrc]'
})
export class SecureMediaDirective implements OnChanges, OnDestroy {
  secureSrc = input<string | null | undefined>();
  secureOffline = input<boolean>(false);
  secureAuth = input<boolean>(false);

  private el = inject(ElementRef);
  private renderer = inject(Renderer2);
  private authAutoRefreshService = inject(AuthAutoRefreshService);
  private offline = inject(OfflineService);
  private objectUrl?: string;

  private tagName = signal(this.el.nativeElement.tagName.toLowerCase());

  private stopAutoRefresh?: () => void;
  private loadTimeout?: ReturnType<typeof setTimeout>;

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
      clearTimeout(this.loadTimeout);
      this.clearMedia();
      this.loadTimeout = setTimeout(() => this.loadMedia());
    }
  }

  ngOnDestroy(): void {
    clearTimeout(this.loadTimeout);
    this.clearMedia();
    this.stopAutoRefresh?.();
  }

  private async loadMedia() {
    // If no src, clear the media and return
    if (!this.secureSrc()) {
      this.clearMedia();
      return;
    }

    let url = this.secureSrc()!;
    let crossorigin = "anonymous";

    // Direct passthrough for blobs and data uris
    if (url.startsWith('blob:') || url.startsWith('data:')) {
      this.renderer.setAttribute(this.el.nativeElement, 'src', url);
      return;
    }

    // set the src attribute based on the secureOffline and secureAuth flags
    if (this.secureOffline()) {
      const blob = await this.offline.asset(url);
      if (blob) {
        this.objectUrl = URL.createObjectURL(blob);
        this.renderer.setAttribute(this.el.nativeElement, 'src', this.objectUrl);
        return;
      }
    }
    if (this.secureAuth()) {
      crossorigin = 'use-credentials';
      if (this.authAutoRefreshService.isLoggedIn()) await this.authAutoRefreshService.ensure();
    }

    this.renderer.setAttribute(this.el.nativeElement, 'crossorigin', crossorigin);
    this.renderer.setAttribute(this.el.nativeElement, 'src', url);
  }

  private clearMedia() {
    if (this.objectUrl) URL.revokeObjectURL(this.objectUrl);
    this.objectUrl = undefined;
    
    if (this.tagName() === 'img') {
      // Transparent 1x1 pixel gif to clear broken image icons
      this.renderer.setAttribute(
        this.el.nativeElement,
        'src',
        EMPTY_IMAGE
      );
    } else if (this.tagName() === 'audio') {
      this.renderer.removeAttribute(this.el.nativeElement, 'src');
    }
  }

  @HostListener('canplay', ['$event'])
  onCanplay(event: Event) {
  }

  @HostListener('error', ['$event'])
  async onError(event: Event) {
    // set the error src
    this.clearMedia();
  }
}
