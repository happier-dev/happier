/// <reference lib="dom" />

import type { ArtifactReviewAnchorsV1, ArtifactReviewLayerV1 } from '@happier-dev/plugin-sdk/ui';

export type PublicShareAlbumView = Readonly<{ setTicking(ticking: boolean): void }>;
type Photos = NonNullable<ArtifactReviewAnchorsV1['album']>;

/**
 * A shared set of photos is one page: the photos with a round tick each, then the one answer (lab agents-at-work,
 * story 11). The review panel keeps its field, names, sending and errors; this only stands the photos over them.
 * The whole photo opens in the page's own viewer: from a small button on it, or with any press where nobody can answer.
 */
export function mountPublicShareAlbum(panel: HTMLElement, photos: Photos, layer: Pick<ArtifactReviewLayerV1, 'toggleAlbumPhoto' | 'observeAlbumSelection' | 'observePins'>,
    reveal: ArtifactReviewAnchorsV1['reveal'], signal: AbortSignal): PublicShareAlbumView {
    const document = panel.ownerDocument;
    let ticking = false;
    const viewer = panel.parentElement?.querySelector<HTMLElement>(':scope>[data-artifact-viewer]');
    const close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('data-album-close', '');
    close.setAttribute('aria-label', 'Close');
    let shown: HTMLElement | null = null;
    const hide = () => {
        if (!viewer || !shown) return;
        close.remove();
        for (const name of ['data-album-open', 'role', 'aria-modal', 'aria-label']) viewer.removeAttribute(name);
        panel.inert = false;
        shown.focus();
        shown = null;
    };
    const show = (opener: HTMLElement, name: string, photo: Photos[number]) => {
        if (!viewer) return;
        shown = opener;
        viewer.setAttribute('data-album-open', '');
        viewer.setAttribute('role', 'dialog');
        viewer.setAttribute('aria-modal', 'true');
        viewer.setAttribute('aria-label', name);
        viewer.append(close);
        panel.inert = true;
        reveal({ frameId: photo.frameId, nodeId: photo.nodeId, x: 0.5, y: 0.5 });
        close.focus();
    };
    close.addEventListener('click', hide, { signal });
    document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); }, { signal });
    const grid = document.createElement('div');
    grid.setAttribute('data-album', '');
    grid.setAttribute('role', 'group');
    grid.setAttribute('aria-label', 'Photos');
    const tiles = photos.map((photo, index) => {
        const name = photo.title || `Photo ${index + 1}`;
        const item = document.createElement('div');
        item.setAttribute('data-album-item', '');
        const tile = document.createElement('button');
        tile.type = 'button';
        tile.setAttribute('data-album-photo', '');
        tile.setAttribute('aria-label', name);
        const picture = document.createElement('span');
        picture.setAttribute('data-album-picture', '');
        picture.setAttribute('aria-hidden', 'true');
        picture.inert = true;
        const tick = document.createElement('span');
        tick.setAttribute('data-album-tick', '');
        tile.append(picture, tick);
        tile.addEventListener('click', () => { if (ticking) layer.toggleAlbumPhoto?.(photo.frameId); else show(tile, name, photo); }, { signal });
        const whole = document.createElement('button');
        whole.type = 'button';
        whole.hidden = true;
        whole.setAttribute('data-album-whole', '');
        whole.setAttribute('aria-label', `Show whole photo: ${name}`);
        whole.title = 'Show whole photo';
        whole.addEventListener('click', () => show(whole, name, photo), { signal });
        item.append(tile, whole);
        grid.append(item);
        return { tile, whole, picture, photo };
    });
    panel.prepend(grid);
    panel.parentElement?.setAttribute('data-public-share-album', '');
    const unmounts = tiles.map(({ picture, photo }) => photo.mount(picture));
    let ticked: ReadonlySet<string> = new Set();
    const showTicks = () => {
        for (const { tile, whole, photo } of tiles) {
            whole.hidden = !ticking;
            if (ticking) tile.setAttribute('aria-pressed', String(ticked.has(photo.frameId))); else tile.removeAttribute('aria-pressed');
        }
    };
    const unobserve = layer.observeAlbumSelection?.(marks => { ticked = new Set(marks.map(mark => mark.frameId)); showTicks(); });
    // The answers below are numbered; each photo carries the numbers of the answers about it.
    const unpin = layer.observePins(pins => {
        for (const { tile, photo } of tiles) {
            const numbers = pins.filter(pin => pin.anchor.frameId === photo.frameId).map(pin => pin.label).join(', ');
            if (numbers) tile.setAttribute('data-album-answers', numbers); else tile.removeAttribute('data-album-answers');
        }
    });
    signal.addEventListener('abort', () => {
        hide();
        unpin();
        unobserve?.();
        for (const unmount of unmounts) unmount?.();
    }, { once: true });
    return { setTicking(next) { ticking = next; showTicks(); } };
}

/** The viewer's single frame gives way to the photos; the panel becomes the page's one centered column. */
export const publicShareAlbumStyle = `
/* The lab is drawn in pixels; this page's root size is 15px. */
main:has(>[data-public-share-album]){height:auto;min-height:100dvh;overflow:visible}
main:has(>[data-public-share-album]) [data-public-share-head]{flex-direction:column;gap:28px;padding:20px 24px 0;border-bottom:0}
main:has(>[data-public-share-album]) [data-public-share-brand]{align-self:flex-start;border-right:0}
main:has(>[data-public-share-album]) [data-public-share-title]{width:100%;max-width:592px;text-align:center}
[data-public-share-from],[data-public-share-question]{display:none}
main:has(>[data-public-share-album]) [data-public-share-from]{display:flex;align-items:center;justify-content:center;gap:9px;margin:0 0 18px;color:var(--fg);font-size:13px;line-height:18px}
[data-public-share-from]>:last-child{min-width:0;overflow-wrap:anywhere}
[data-public-share-from] strong{font-weight:600}
[data-public-share-from]>[aria-hidden]{flex:none;width:28px;border-radius:50%;background:#7d5c3f;color:#fff;font-size:11px;font-weight:700;line-height:28px}
main:has(>[data-public-share-album]) [data-public-share-title] :is(h1,[data-public-share-question]){display:block;color:var(--fg);font-weight:600;overflow-wrap:anywhere;margin:0 0 28px;font-size:32px;line-height:38px;letter-spacing:-.025em;white-space:normal;text-wrap:balance}
main:has(>[data-public-share-album]) [data-public-share-title] p:not([data-public-share-from],[data-public-share-question]),main:has(>[data-public-share-album]) [data-public-share-title]:has([data-public-share-question]) h1,main:has(>[data-public-share-album]) [data-public-share-encryption],[data-public-share-album]>[data-artifact-viewer]{display:none}
[data-public-share-album]{display:block;flex:none}
html:has([data-album-open]){overflow:hidden}
[data-public-share-album]>[data-artifact-viewer][data-album-open]{display:flex;position:fixed;inset:0;z-index:10;background:var(--bg)}
button[data-album-close]{position:absolute;top:calc(12px + env(safe-area-inset-top,0px));right:12px;z-index:3;width:44px;min-height:44px;padding:0;border-radius:50%;background:var(--bg);color:var(--fg);box-shadow:0 0 0 1px var(--line),0 1px 4px rgba(0,0,0,.18)}
button[data-album-close]::before{content:'';width:18px;height:18px;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.5' stroke-linecap='round'%3E%3Cpath d='M5 5l14 14M19 5L5 19'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.5' stroke-linecap='round'%3E%3Cpath d='M5 5l14 14M19 5L5 19'/%3E%3C/svg%3E") center/contain no-repeat}
[data-public-share-album]>[data-public-share-comments]{width:100%;max-width:640px;max-height:none;margin:0 auto;padding:0 24px 80px;border:0;border-radius:0;box-shadow:none}
[data-public-share-album] [data-comments-head],[data-public-share-album] [data-comments-mode],[data-public-share-album] [data-comments-context],[data-public-share-album]>[data-public-share-comments]::before{display:none}
[data-public-share-album] [data-comments-list]{order:3;flex:none;overflow:visible;margin-top:24px;padding:0}
[data-public-share-album] [data-comments-empty]{display:none}
[data-public-share-album] [data-comments-status]{order:2;padding:12px 0 0;text-align:center}
[data-public-share-album] [data-comments-footer]{order:1;padding:20px 0 0;border-top:0}
[data-public-share-album] [data-comments-composer]>textarea{border:0;border-radius:14px;padding:13px 16px;background:var(--fill);font-size:15px;line-height:22px;resize:none}
[data-public-share-album] [data-comments-meta]{flex-direction:column;gap:12px;margin-top:4px}
[data-public-share-album] [data-comments-meta] button[data-primary]{order:-1;min-height:48px;margin:0;padding:0 28px;border-radius:14px;font-size:15px}
[data-public-share-album] [data-comments-encryption]{order:0;flex-basis:auto}
[data-album]{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
[data-public-share-comments] button[data-album-photo]:not([data-primary]){position:relative;display:block;width:100%;min-height:0;aspect-ratio:1;padding:0;border-radius:10px;background:var(--fill);overflow:hidden;transition:transform 160ms cubic-bezier(.2,0,0,1),box-shadow 160ms ease}
[data-album-item]{position:relative}
[data-public-share-comments] button[data-album-whole]:not([data-primary]){position:absolute;top:0;right:0;width:44px;min-height:44px;padding:0;border-radius:10px;background:none;color:#fff}
[data-public-share-comments] button[data-album-whole][hidden]{display:none}
button[data-album-whole]::before,button[data-album-whole]::after{content:'';position:absolute;top:8px;right:8px;width:26px;height:26px;border-radius:50%}
button[data-album-whole]::before{background:rgba(0,0,0,.38);transition:background 140ms ease}
button[data-album-whole]::after{border-radius:0;background:currentColor;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7'/%3E%3C/svg%3E") center/13px no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7'/%3E%3C/svg%3E") center/13px no-repeat}
button[data-album-whole]:hover::before{background:rgba(0,0,0,.6)}
[data-album-picture]{position:absolute;inset:0;overflow:hidden;pointer-events:none}
[data-album-answers]::after{content:attr(data-album-answers);position:absolute;left:8px;bottom:8px;box-sizing:border-box;min-width:20px;height:20px;padding:0 6px;border-radius:10px 10px 10px 3px;background:#fff;color:#1d1815;box-shadow:0 1px 4px rgba(0,0,0,.4);font-size:11px;font-weight:700;line-height:20px;text-align:center;font-variant-numeric:tabular-nums}
[data-album-tick]{position:absolute;right:8px;bottom:8px;width:26px;height:26px;border-radius:50%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.4);opacity:0;transform:scale(.8);transition:opacity 140ms ease,transform 160ms cubic-bezier(.2,0,0,1)}
[data-album-tick]::before{content:'';position:absolute;inset:6px;background:#1d1815;-webkit-mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 12.5l5.5 5.5L20 6.5'/%3E%3C/svg%3E") center/contain no-repeat;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23000' stroke-width='3' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4 12.5l5.5 5.5L20 6.5'/%3E%3C/svg%3E") center/contain no-repeat}
[data-album-photo][aria-pressed=true]{box-shadow:0 0 0 2px var(--bg),0 0 0 4.5px var(--fg)}
[data-album-photo][aria-pressed=true] [data-album-tick]{opacity:1;transform:none}
@media (max-width:639px){
main:has(>[data-public-share-album]) [data-public-share-head]{padding:16px 16px 0}
main:has(>[data-public-share-album]) [data-public-share-title] :is(h1,[data-public-share-question]){margin-bottom:24px;font-size:27px;line-height:33px}
[data-public-share-album]>[data-public-share-comments]{padding:0 16px 64px}
[data-album]{grid-template-columns:repeat(2,1fr);gap:10px}
[data-public-share-album] [data-comments-meta] button[data-primary]{width:100%}
}
@media (prefers-reduced-motion:reduce){[data-album-photo],[data-album-tick]{transition:none!important}}
`;
