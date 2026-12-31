import type { ArtifactReadOnlyViewerV1, ArtifactReviewAnchorV1, ArtifactReviewPinV1 } from '@happier-dev/plugin-sdk/ui';

import { readDesignPreviewPhotoDeliveryV1 } from '@happier-dev/plugin-sdk/resources';

import { decodeDesignWorkContent } from '../artifacts/decodeDesignWorkContent.js';
import { DESIGN_TARGET_ATTRIBUTE } from '../artifacts/designMarkup.js';
import { readDesignUnsplashPhoto } from '../artifacts/designUnsplashPhoto.js';
import { designFrameViewports, designLayerName, designViewports, frameIdsUnder, readDesignReviewAlbum } from '../ui/editor/designWorkProjection.js';
import { designStylesheetDataUri } from './stylesheetDataUri.js';
import { designBrowserMedia } from './designBrowserMedia.js';
import { clampDesignZoom, DESIGN_ZOOM_STEP, designZoomText } from './designCanvasStore.js';
import { attachDesignFrameRenderer, DESIGN_FRAME_PAPER } from './renderDesignFrame.js';
import { resolveDesignFrameModeId, resolveDesignRenderScene } from './resolveDesignRenderScene.js';

const previewCss = `
.design-preview__empty{color:var(--fg)}
.design-preview{position:relative;flex:1 1 auto;min-width:0;min-height:0;display:flex;flex-direction:column;container-type:inline-size;color:var(--fg)}
.design-preview__stage{flex:1 1 30rem;min-height:0;overflow:auto;background-color:var(--fill);background-image:radial-gradient(var(--line) 1px,transparent 1.5px);background-size:16px 16px;cursor:grab}
.design-preview__stage[data-panning]{cursor:grabbing;user-select:none}
.design-preview__stage[data-playing]{cursor:auto}
.design-preview__stage:focus-visible{outline:2px solid var(--focus);outline-offset:-2px}
.design-preview__board{box-sizing:border-box;min-width:100%;min-height:100%;width:max-content;padding:40px 32px 104px;display:grid;justify-items:center;align-content:start}
.design-preview__item{display:grid;gap:8px}
.design-preview__label{margin:0;font-size:.8125rem;line-height:1.25rem;color:var(--fg3);white-space:nowrap}
.design-preview__label b{margin-right:.375rem;color:var(--fg);font-weight:600}
.design-preview__box{position:relative;overflow:hidden;border-radius:4px;background:${DESIGN_FRAME_PAPER};box-shadow:0 0 0 1px var(--line),0 8px 24px rgba(0,0,0,.06)}
.design-preview__frame{position:absolute;inset:0 auto auto 0;transform-origin:top left}
.design-preview__toolbar{position:absolute;left:50%;bottom:20px;transform:translateX(-50%);box-sizing:border-box;width:max-content;max-width:calc(100% - 24px);display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:4px;padding:4px;border-radius:12px;background:var(--bg);box-shadow:0 0 0 1px var(--line),0 8px 28px rgba(0,0,0,.14)}
.design-preview__toolbar button{appearance:none;display:inline-flex;align-items:center;justify-content:center;min-height:2rem;min-width:2rem;gap:.375rem;padding:0 .625rem;border:0;border-radius:8px;background:transparent;color:var(--fg);font:inherit;font-size:.875rem;font-weight:500;cursor:pointer}
.design-preview__toolbar button:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.design-preview__toolbar button:disabled{opacity:.4;cursor:default}
.design-preview__toolbar button[hidden]{display:none}
.design-preview__toolbar button[data-toggle][aria-pressed=true]{background:var(--btn);color:var(--btn-fg)}
.design-preview__toolbar svg{width:1rem;height:1rem;flex:none}
.design-preview__toolbar select{min-height:2rem;max-width:12rem;border:0;border-radius:8px;padding:0 .5rem;background:var(--fill);color:var(--fg);font:inherit;font-size:.875rem}
.design-preview__toolbar select:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.design-preview__seg{display:inline-flex;gap:2px;padding:2px;border-radius:10px;background:var(--fill)}
.design-preview__seg button{min-height:1.75rem}
.design-preview__seg button[aria-pressed=true]{background:var(--bg);box-shadow:0 0 0 1px var(--line),0 1px 2px rgba(0,0,0,.08)}
.design-preview__seg[hidden],.design-preview__dv[hidden]{display:none}
.design-preview__dv{width:1px;height:20px;margin:0 4px;background:var(--line)}
.design-preview__zooms{display:flex;align-items:center;gap:inherit}
.design-preview__zoom{min-width:3.5rem;font-variant-numeric:tabular-nums}
.design-preview__stage[data-commenting]{cursor:crosshair}
.design-preview__pins{position:absolute;inset:0;pointer-events:none}
.design-preview__pin{position:absolute;pointer-events:auto;min-width:1.5rem;height:1.5rem;padding:0 .375rem;margin:-1.5rem 0 0;border:0;border-radius:.75rem .75rem .75rem .1875rem;background:var(--bg);color:var(--fg);box-shadow:0 0 0 1.5px var(--fg),0 3px 10px rgba(0,0,0,.16);font:600 .6875rem/1.5rem system-ui,sans-serif;font-variant-numeric:tabular-nums;cursor:pointer;transition:transform .16s ease-out}
.design-preview__pin[aria-current=true]{background:var(--fg);color:var(--bg);transform:scale(1.12)}
.design-preview__pin:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
@media (prefers-reduced-motion:reduce){.design-preview__pin{transition:none}}
@container (max-width:639px){.design-preview__board{padding:24px 16px 96px}.design-preview__toolbar{left:8px;right:8px;bottom:8px;width:auto;max-width:none;transform:none;gap:2px}.design-preview__toolbar select{max-width:7.5rem}.design-preview__dv,.design-preview__text{display:none}.design-preview__toolbar button{padding:0 .5rem}.design-preview__zoom{min-width:3rem}}
.design-preview[data-mode=compare] .design-preview__board{width:100%;min-height:0;padding:0;justify-items:stretch}
.design-preview[data-mode=compare] .design-preview__stage{flex:none;overflow:visible;background:none;cursor:default}
`;

function setOptions(select: HTMLSelectElement, items: readonly Readonly<{ id: string; label: string }>[], selected: string) {
    select.replaceChildren(...items.map(item => {
        const option = select.ownerDocument.createElement('option');
        option.value = item.id;
        option.textContent = item.label;
        return option;
    }));
    select.value = selected;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICONS = {
    play: 'M5 3.5v9l7.5-4.5z',
    sun: 'M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM8 1v2M8 13v2M1 8h2M13 8h2M3 3l1.4 1.4M11.6 11.6 13 13M3 13l1.4-1.4M11.6 4.4 13 3',
    moon: 'M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7Z',
    minus: 'M3.5 8h9',
    plus: 'M8 3.5v9M3.5 8h9',
    comment: 'M2.5 3.5h11v7.5h-6l-3.5 2.5v-2.5h-1.5z',
} as const;

function icon(document: Document, name: keyof typeof ICONS): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', ICONS[name]);
    if (name === 'play') path.setAttribute('fill', 'currentColor');
    else {
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', 'currentColor');
        path.setAttribute('stroke-width', '1.5');
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
    }
    svg.append(path);
    return svg;
}

const designPreviewBrowser: ArtifactReadOnlyViewerV1 = {
    label: 'Design preview',
    mount(root, input) {
        if (input.signal.aborted || !input.body) return null;
        const { body, header } = input;
        const { work, media } = decodeDesignWorkContent({ header, body: body.kind === 'text' ? body.text : body },
            body.kind === 'binary' ? body.bytes : undefined, { admit: 'work-or-preview' });
        // A set of photos is its photos: the empty frame it started with is nothing to look at.
        const photos = readDesignReviewAlbum(work);
        const frameIds = photos?.map(photo => photo.frameId) ?? work.roots.flatMap(id => frameIdsUnder(work, id));
        const document = root.ownerDocument;
        const stylesheet = document.createElement('link');
        stylesheet.rel = 'stylesheet';
        stylesheet.href = designStylesheetDataUri(previewCss);
        if (frameIds.length === 0) {
            const empty = document.createElement('p');
            empty.textContent = 'This preview has no frames.';
            empty.className = 'design-preview__empty';
            root.replaceChildren(stylesheet, empty);
            return () => { stylesheet.remove(); empty.remove(); };
        }

        const viewerAbort = new AbortController();
        const segmentAborts = new Map<HTMLElement, AbortController>();
        let pinsAbort: AbortController | null = null;
        const abortViewerListeners = () => {
            pinsAbort?.abort();
            pinsAbort = null;
            for (const controller of segmentAborts.values()) controller.abort();
            segmentAborts.clear();
            viewerAbort.abort();
        };
        const onInputAbort = () => abortViewerListeners();
        input.signal.addEventListener('abort', onInputAbort, { once: true });

        const preview = document.createElement('div');
        preview.className = 'design-preview';
        if (input.mode === 'compare') preview.dataset.mode = input.mode;
        const stage = document.createElement('div');
        stage.className = 'design-preview__stage';
        stage.setAttribute('role', 'region');
        stage.setAttribute('aria-label', 'Design canvas');
        if (input.mode !== 'compare') stage.tabIndex = 0;
        const board = document.createElement('div');
        board.className = 'design-preview__board';
        const item = document.createElement('div');
        item.className = 'design-preview__item';
        const label = document.createElement('p');
        label.className = 'design-preview__label';
        const labelTitle = document.createElement('b');
        const labelMeta = document.createElement('span');
        label.append(labelTitle, labelMeta);
        const frameBox = document.createElement('div');
        frameBox.className = 'design-preview__box';
        const frameHost = document.createElement('div');
        frameHost.className = 'design-preview__frame';
        const pinLayer = document.createElement('div');
        pinLayer.className = 'design-preview__pins';
        frameBox.append(frameHost, pinLayer);
        item.append(label, frameBox);
        board.append(item);
        stage.append(board);

        // One floating toolbar: which frame, which breakpoint and appearance, Play, and zoom.
        const toolbar = document.createElement('div');
        toolbar.className = 'design-preview__toolbar';
        toolbar.setAttribute('role', 'toolbar');
        toolbar.setAttribute('aria-label', 'Viewer tools');
        function divider() {
            const line = document.createElement('i');
            line.className = 'design-preview__dv';
            toolbar.append(line);
            return line;
        }
        function button(parent: HTMLElement, name: string, content: readonly (string | Node)[], action: () => void, signal: AbortSignal = viewerAbort.signal) {
            const button = document.createElement('button');
            button.type = 'button';
            button.append(...content);
            button.setAttribute('aria-label', name);
            button.title = name;
            button.addEventListener('click', action, { signal });
            parent.append(button);
            return button;
        }
        function segmented(name: string) {
            const group = document.createElement('div');
            group.className = 'design-preview__seg';
            group.setAttribute('role', 'group');
            group.setAttribute('aria-label', name);
            toolbar.append(group);
            return group;
        }
        function setSegments(group: HTMLElement, items: readonly Readonly<{ id: string; name: string; content: readonly (string | Node)[] }>[],
            selected: string | undefined, choose: (id: string) => void) {
            segmentAborts.get(group)?.abort();
            const groupAbort = new AbortController();
            segmentAborts.set(group, groupAbort);
            group.replaceChildren();
            for (const entry of items) {
                const option = button(group, entry.name, entry.content, () => choose(entry.id), groupAbort.signal);
                option.setAttribute('aria-pressed', String(entry.id === selected));
            }
        }

        const viewports = designViewports(work);
        const framePicker = document.createElement('select');
        framePicker.setAttribute('aria-label', 'Frame');
        toolbar.append(framePicker);
        const viewportDivider = divider();
        const viewportPicker = segmented('Breakpoint');
        const themePicker = work.themeModes.length > 1 ? segmented('Appearance') : undefined;
        divider();
        const preferredTheme = document.defaultView?.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        // Open on the breakpoint that fits the guest's screen, so a phone shows the phone design first.
        const screenWidth = document.defaultView?.innerWidth ?? Number.POSITIVE_INFINITY;
        const bySize = [...new Set(frameIds.flatMap(id => designFrameViewports(work, id, viewports)))].sort((left, right) => right.width - left.width);
        // A comparison scales each side to its column, so it opens on the size nearest the window's: a wide page compares
        // whole desktop frames and keeps what changed in view under them.
        const initialViewportId = (input.mode === 'compare'
            ? [...bySize].sort((left, right) => Math.abs(left.width - screenWidth) - Math.abs(right.width - screenWidth))[0]
            : bySize.find(viewport => viewport.width <= screenWidth) ?? bySize.at(-1))?.id;
        let viewportId = initialViewportId;
        // Photos have a size each, so none of them stands for a breakpoint: a set opens on its first.
        let frameId = photos ? frameIds[0]! : frameIds.find(id => { const locked = work.frames[id]!.viewportId; return !locked || locked === viewportId; }) ?? frameIds[0]!;
        const preferredModeId = work.themeModes.find(mode => mode.kind === preferredTheme)?.id ?? work.themeModes[0]?.id;
        // Each frame opens in the mode it was saved with; the guest's own pick then holds for every frame.
        let chosenModeId: string | undefined;
        let playing = false;
        let zoom: number | undefined;
        let dimensions = { width: 0, height: 0 };
        const loadsLinkedPhotos = input.page !== undefined && !input.networkOff && readDesignPreviewPhotoDeliveryV1(header) === 'linked_unsplash' && frameIds.some(id =>
            Object.values(work.frames[id]!.layerTree.nodes).some(layer => layer.kind === 'element' && readDesignUnsplashPhoto(layer) !== undefined));
        if (loadsLinkedPhotos) {
            const notice = document.createElement('span');
            notice.textContent = 'Loads images from Unsplash';
            notice.title = 'This preview shows linked photos from Unsplash. Your browser loads them from images.unsplash.com.';
            input.page!.headerSlot.replaceChildren(notice);
        }
        const frameMedia = media ? designBrowserMedia(media) : undefined;
        const rendererOptions = { resolveAsset: frameMedia?.resolveAsset, useLinkedPhotoHotlinks: loadsLinkedPhotos };
        const renderer = attachDesignFrameRenderer(frameHost, rendererOptions);
        const frameMode = (id: string) => {
            const savedModeId = work.frames[id]!.modeId;
            return resolveDesignFrameModeId(work.themeModes.some(mode => mode.id === savedModeId) ? savedModeId : undefined, chosenModeId, preferredModeId);
        };

        setOptions(framePicker, frameIds.map(id => {
            const locked = viewports.find(viewport => viewport.id === work.frames[id]!.viewportId);
            return { id, label: locked && !photos ? `${work.nodes[id]!.title} · ${locked.name}` : work.nodes[id]!.title };
        }), frameId);
        framePicker.hidden = frameIds.length === 1;
        function drawThemes(modeId: string | undefined) {
            if (!themePicker) return;
            setSegments(themePicker, work.themeModes.map(mode => ({ id: mode.id, name: mode.name,
                content: mode.kind === 'light' || mode.kind === 'dark' ? [icon(document, mode.kind === 'light' ? 'sun' : 'moon')] : [mode.name] })),
            modeId, id => { chosenModeId = id; draw(); });
        }
        // The share's review layer: a comment tool while the person may pin, and the pins of the comments it holds.
        const review = input.review;
        let commenting = false;
        let pins: readonly ArtifactReviewPinV1[] = [];
        let commentTool: HTMLButtonElement | undefined;
        if (review?.pick) {
            const commentText = document.createElement('span');
            commentText.className = 'design-preview__text';
            commentText.textContent = 'Comment';
            const comment = button(toolbar, 'Comment', [icon(document, 'comment'), commentText], () => {
                commenting = !commenting;
                if (commenting && playing) play.click();
                comment.setAttribute('aria-pressed', String(commenting));
                stage.toggleAttribute('data-commenting', commenting);
            });
            comment.setAttribute('data-toggle', '');
            comment.setAttribute('aria-pressed', 'false');
            commentTool = comment;
        }
        const playText = document.createElement('span');
        playText.className = 'design-preview__text';
        playText.textContent = 'Play';
        const play = button(toolbar, 'Play prototype', [icon(document, 'play'), playText], () => {
            playing = !playing;
            if (playing && commenting) toolbar.querySelector<HTMLButtonElement>('button[aria-label=Comment]')?.click();
            play.setAttribute('aria-pressed', String(playing));
            stage.toggleAttribute('data-playing', playing);
            draw();
        });
        play.setAttribute('data-toggle', '');
        play.setAttribute('aria-pressed', 'false');
        divider();
        // Zoom stays together when a narrow viewer wraps the toolbar.
        const zooms = document.createElement('div');
        zooms.className = 'design-preview__zooms';
        toolbar.append(zooms);
        button(zooms, 'Zoom out', [icon(document, 'minus')], () => { zoom = clampDesignZoom(currentZoom() / DESIGN_ZOOM_STEP); layout(); });
        const fit = button(zooms, 'Fit to screen', [], () => { zoom = undefined; layout(); });
        fit.className = 'design-preview__zoom';
        button(zooms, 'Zoom in', [icon(document, 'plus')], () => { zoom = clampDesignZoom(currentZoom() * DESIGN_ZOOM_STEP); layout(); });
        // Somebody looking at one photo of a set needs only the zoom.
        const album = review && photos;
        if (album) toolbar.replaceChildren(zooms);
        preview.append(stylesheet, stage);
        if (input.mode !== 'compare') preview.append(toolbar);
        root.replaceChildren(preview);

        function currentZoom() {
            if (input.mode === 'compare') return stage.clientWidth / dimensions.width;
            if (zoom !== undefined) return zoom;
            const style = document.defaultView?.getComputedStyle(board);
            const inset = (side: 'Left' | 'Right' | 'Top' | 'Bottom') => Number.parseFloat(style?.[`padding${side}`] ?? '') || 0;
            const width = stage.clientWidth - inset('Left') - inset('Right');
            const height = stage.clientHeight - inset('Top') - inset('Bottom') - label.offsetHeight - 8;
            return Math.max(0.05, Math.min(1, width / dimensions.width, height / dimensions.height));
        }
        function layout() {
            const scale = currentZoom();
            frameBox.style.width = `${dimensions.width * scale}px`;
            frameBox.style.height = `${dimensions.height * scale}px`;
            frameHost.style.transform = `scale(${scale})`;
            fit.textContent = designZoomText(scale);
            placePins();
        }
        function anchorElement(anchor: ArtifactReviewAnchorV1) {
            return anchor.frameId === frameId ? renderer.layerElement(anchor.nodeId) : null;
        }
        function placePins() {
            if (!review) return;
            pinsAbort?.abort();
            pinsAbort = new AbortController();
            const pinSignal = pinsAbort.signal;
            const box = frameBox.getBoundingClientRect();
            pinLayer.replaceChildren(...pins.flatMap(pin => {
                const element = anchorElement(pin.anchor);
                if (!element) return [];
                const rect = element.getBoundingClientRect();
                const marker = document.createElement('button');
                marker.type = 'button';
                marker.className = 'design-preview__pin';
                marker.textContent = pin.label;
                marker.setAttribute('aria-label', `Comment ${pin.label}`);
                if (pin.selected) marker.setAttribute('aria-current', 'true');
                marker.style.left = `${rect.left - box.left + pin.anchor.x * rect.width}px`;
                marker.style.top = `${rect.top - box.top + pin.anchor.y * rect.height}px`;
                marker.addEventListener('click', event => { event.stopPropagation(); review.selectPin(pin.id, pin.anchor); }, { signal: pinSignal });
                return [marker];
            }));
        }
        function describeAnchor(anchor: ArtifactReviewAnchorV1): string | null {
            const frame = work.frames[anchor.frameId];
            if (!frame || !Object.hasOwn(frame.layerTree.nodes, anchor.nodeId)) return null;
            const locked = viewports.find(viewport => viewport.id === frame.viewportId);
            return [work.nodes[anchor.frameId]?.title, locked?.name, designLayerName(frame, anchor.nodeId)].filter(Boolean).join(' · ');
        }
        function pick(event: MouseEvent) {
            if (!commenting || !review?.pick) return false;
            const frame = work.frames[frameId]!;
            const nodeId = renderer.layerIdAt(event) ?? frame.layerTree.roots[0];
            const element = nodeId ? renderer.layerElement(nodeId) : null;
            if (!nodeId || !element) return true;
            const rect = element.getBoundingClientRect();
            const unit = (value: number) => Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
            const anchor = { frameId, nodeId, x: unit((event.clientX - rect.left) / rect.width), y: unit((event.clientY - rect.top) / rect.height) };
            review.pick(anchor, describeAnchor(anchor) ?? work.nodes[frameId]!.title);
            return true;
        }
        function draw() {
            const frame = work.frames[frameId]!;
            const available = designFrameViewports(work, frameId, viewports);
            if (!available.some(viewport => viewport.id === viewportId)) viewportId = available[0]?.id;
            if (viewportId === undefined) return;
            setSegments(viewportPicker, available.map(viewport => ({ id: viewport.id, name: viewport.name, content: [viewport.name] })),
                viewportId, id => { viewportId = id; draw(); });
            viewportPicker.hidden = available.length === 1;
            viewportDivider.hidden = viewportPicker.hidden || framePicker.hidden;
            const modeId = frameMode(frameId);
            drawThemes(modeId);
            const scene = resolveDesignRenderScene(work, { frameId, frameRevision: frame.frameRevision, viewportId, modeId });
            if (!scene.ok) return;
            dimensions = scene.viewport;
            const viewport = available.find(entry => entry.id === viewportId);
            labelTitle.textContent = work.nodes[frameId]!.title;
            labelMeta.textContent = `${photos ? '' : `${viewport?.name ?? ''} · `}${dimensions.width} × ${dimensions.height}`;
            frameHost.style.width = `${dimensions.width}px`;
            frameHost.style.height = `${dimensions.height}px`;
            renderer.render({ frame, ...dimensions, tokens: scene.tokens, fonts: frameMedia?.fonts });
            for (const [layerId, layer] of Object.entries(frame.layerTree.nodes)) {
                if (layer.kind !== 'element' || !Object.hasOwn(work.frames, layer.attributes[DESIGN_TARGET_ATTRIBUTE] ?? '')) continue;
                const element = renderer.layerElement(layerId);
                if (element && element.tagName.toLowerCase() !== 'button') {
                    if (playing) element.setAttribute('tabindex', '0');
                    else element.removeAttribute('tabindex');
                }
            }
            layout();
        }

        function selectFrame(id: string) {
            frameId = id;
            framePicker.value = id;
            stage.scrollTo(0, 0);
            draw();
        }
        function follow(event: Event) {
            if (!playing) return;
            const next = renderer.prototypeTargetAt(event, work.frames);
            if (!next) return;
            event.preventDefault();
            selectFrame(next);
            stage.focus();
        }
        framePicker.addEventListener('change', () => selectFrame(framePicker.value), { signal: viewerAbort.signal });
        stage.addEventListener('click', event => { if (!pick(event)) follow(event); }, { signal: viewerAbort.signal });
        stage.addEventListener('keydown', event => {
            if ((event.key === 'Enter' || event.key === ' ') && !event.composedPath().some(node => node instanceof HTMLButtonElement)) follow(event);
        }, { signal: viewerAbort.signal });

        if (input.mode !== 'compare') {
            let pan: { pointerId: number; x: number; y: number; left: number; top: number } | undefined;
            stage.addEventListener('pointerdown', event => {
                if (playing || commenting || event.button !== 0 || event.pointerType !== 'mouse'
                    || (event.target instanceof Node && pinLayer.contains(event.target))) return;
                pan = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, left: stage.scrollLeft, top: stage.scrollTop };
                stage.setPointerCapture(event.pointerId);
                stage.setAttribute('data-panning', '');
            }, { signal: viewerAbort.signal });
            stage.addEventListener('pointermove', event => {
                if (pan?.pointerId === event.pointerId) stage.scrollTo(pan.left + pan.x - event.clientX, pan.top + pan.y - event.clientY);
            }, { signal: viewerAbort.signal });
            stage.addEventListener('lostpointercapture', () => { pan = undefined; stage.removeAttribute('data-panning'); }, { signal: viewerAbort.signal });
        }

        draw();
        const observer = new ResizeObserver(layout);
        observer.observe(stage);
        const unobserve = review?.observePins(next => { pins = next; placePins(); });
        review?.connect({
            ...(album ? { album: album.map(photo => ({
                ...photo,
                mount(root: HTMLElement) {
                    const frame = work.frames[photo.frameId]!;
                    const available = designFrameViewports(work, photo.frameId, viewports);
                    const viewport = available.find(item => item.id === initialViewportId) ?? available[0];
                    if (!viewport) return;
                    const scene = resolveDesignRenderScene(work, {
                        frameId: photo.frameId, frameRevision: frame.frameRevision, viewportId: viewport.id, modeId: frameMode(photo.frameId),
                    });
                    if (!scene.ok) return;
                    const host = document.createElement('div');
                    host.style.cssText = `position:absolute;left:50%;top:50%;width:${scene.viewport.width}px;height:${scene.viewport.height}px`;
                    root.append(host);
                    const thumbnail = attachDesignFrameRenderer(host, rendererOptions);
                    thumbnail.render({ frame, ...scene.viewport, tokens: scene.tokens, fonts: frameMedia?.fonts });
                    // The photo fills its tile from the middle, whatever shape either has.
                    const cover = () => {
                        host.style.transform = `translate(-50%,-50%) scale(${Math.max(root.clientWidth / scene.viewport.width, root.clientHeight / scene.viewport.height)})`;
                    };
                    cover();
                    const resized = new ResizeObserver(cover);
                    resized.observe(root);
                    return () => { resized.disconnect(); thumbnail.dispose(); host.remove(); };
                },
            })) } : {}),
            setPickingEnabled(enabled) {
                if (!commentTool) return;
                commentTool.hidden = !enabled;
                if (!enabled && commenting) {
                    commenting = false;
                    commentTool.setAttribute('aria-pressed', 'false');
                    stage.removeAttribute('data-commenting');
                }
            },
            describe: describeAnchor,
            reveal(anchor) {
                if (!describeAnchor(anchor)) return;
                if (anchor.frameId !== frameId) selectFrame(anchor.frameId);
                anchorElement(anchor)?.scrollIntoView({ block: 'center', inline: 'center' });
            },
        });
        return () => { input.signal.removeEventListener('abort', onInputAbort); abortViewerListeners(); unobserve?.(); observer.disconnect(); renderer.dispose(); preview.remove(); };
    },
};

export default designPreviewBrowser;
