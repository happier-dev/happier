import { expect, it, vi } from 'vitest';
import type { VoiceVisualComputerBinding, VoiceVisualComputerFrameSubscription, VoiceVisualGuidanceRenderer } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';
import type { ImageMarksDocumentV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { createVoicePictureMarks } from './computerSharing.js';
import { connectDesktopGuidancePresenter, createComputerDesktopGuidanceSource, presentDesktopGuidance } from './desktopGuidancePresentation.js';
import { acknowledgeDesktopGuidancePaint, showDesktopGuidance, type DesktopGuidancePlacement, type DesktopOverlayInvoke } from './desktopGuidance.js';

function fixture() {
    const bounds = [80, 40, 300, 200] as const;
    const placement = { pictureKey: 'same-picture', bounds };
    const controller = new AbortController();
    const invoke = vi.fn<DesktopOverlayInvoke>(async () => {});
    const release = vi.fn();
    const recordPoint = vi.fn();
    let layout!: (placement: DesktopGuidancePlacement | null) => Promise<void>;
    const source = {
        initial: placement, signal: controller.signal, recordPoint,
        subscribe(receive: typeof layout) {
            layout = receive;
            return release;
        },
    };
    const presentation = { route: '/desktop/native-overlay', releaseShortcut: 'Escape' };
    return { bounds, placement, controller, invoke, release, recordPoint, source, presentation, move: (next: DesktopGuidancePlacement | null) => layout(next) };
}

it('opens passively, acknowledges paint in the overlay, follows the picture and closes on invalidation', async () => {
    const { bounds, placement, invoke, release, recordPoint, source, presentation, move } = fixture();
    const shown = await showDesktopGuidance(invoke, source, presentation);
    if (!shown.ok) throw new Error('Expected to open guidance');
    expect(invoke.mock.calls).toEqual([['desktop_native_overlay_open', { ...presentation, bounds }]]);
    const rendererInvoke = vi.fn<DesktopOverlayInvoke>(async () => {});
    await acknowledgeDesktopGuidancePaint(rendererInvoke);
    expect(rendererInvoke.mock.calls).toEqual([['desktop_native_overlay_ready']]);
    await shown.setInput('pointer');
    const moved = [-400, 40, 300, 200] as const;
    await move({ ...placement, bounds: moved });
    const mark = { pictureKey: placement.pictureKey, point: { x: 30, y: 40 } };
    expect(shown.point(mark)).toBe(true);
    await move({ pictureKey: 'changed-picture', bounds: moved });
    expect(shown.point(mark)).toBe(false);
    expect(recordPoint.mock.calls).toEqual([[mark]]);
    await expect(shown.done).resolves.toEqual({ code: 'picture_retired' });
    expect(invoke.mock.calls.slice(1)).toEqual([
        ['desktop_native_overlay_set_input', { input: 'pointer' }],
        ['desktop_native_overlay_set_bounds', { bounds: moved }],
        ['desktop_native_overlay_close'],
    ]);
    expect(release).toHaveBeenCalledOnce();
});

it.each(['ready', 'retired', 'unavailable'] as const)('settles presentation only after the delayed native paint is %s', async outcome => {
    const { source, placement, presentation, controller, invoke } = fixture();
    const document: ImageMarksDocumentV1 = { v: 1, image: { width: 300, height: 200, scale: 1 }, marks: [] };
    let receiveOwner: (payload: unknown) => void = () => {};
    let receiveRenderer: (payload: unknown) => void = () => {};
    let overlay: VoiceVisualGuidanceRenderer | null = null;
    let settlePaint!: () => void;
    const paint = new Promise<void>((resolve, reject) => {
        settlePaint = () => outcome === 'unavailable' ? reject({ code: 'surface_unavailable' }) : resolve();
    });
    const rendererInvoke = vi.fn<DesktopOverlayInvoke>(() => paint);
    const pending = presentDesktopGuidance(
        (picture, options) => showDesktopGuidance(invoke, picture, options),
        { ...source, initial: { ...placement, assistantDocument: document, personDocument: document }, recordDocument() {},
            subscribe: update => source.subscribe(() => update(null)) },
        presentation,
        { route: presentation.route,
            async listen(receive) { receiveOwner = receive; return () => { receiveOwner = () => {}; }; },
            async send(payload) { receiveRenderer(payload); },
            async onFocusReleased() { return () => {}; } },
    );
    try {
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('desktop_native_overlay_open', expect.anything()));
        const disconnect = await connectDesktopGuidancePresenter({
            async listen(receive) { receiveRenderer = receive; return () => { receiveRenderer = () => {}; }; },
            async send(payload) { receiveOwner(payload); },
        }, rendererInvoke, snapshot => { overlay = snapshot; });
        try {
            const painted = overlay as VoiceVisualGuidanceRenderer | null;
            if (!painted) throw new Error('Expected the held picture in the overlay');
            painted.painted();
            expect(rendererInvoke).toHaveBeenCalledWith('desktop_native_overlay_ready');
            const exposed = vi.fn();
            void pending.then(exposed);
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(exposed).not.toHaveBeenCalled();
            if (outcome === 'retired') {
                controller.abort();
                await expect(pending).resolves.toMatchObject({ ok: false, error: { code: 'picture_retired' } });
                settlePaint();
            } else {
                settlePaint();
                const shown = await pending;
                if (outcome === 'unavailable') {
                    expect(shown).toMatchObject({ ok: false, error: { code: 'surface_unavailable' } });
                } else {
                    if (!shown.ok) throw new Error('Expected guidance after native paint');
                    await shown.annotate('point');
                    expect(overlay).toMatchObject({ mode: 'point' });
                    await shown.annotate('draw');
                    expect(overlay).toMatchObject({ mode: 'draw' });
                    await shown.close();
                }
            }
            expect(invoke.mock.calls.filter(([command]) => command === 'desktop_native_overlay_close')).toHaveLength(1);
        } finally { disconnect(); }
    } finally { controller.abort(); }
});

it.each(['before', 'after'] as const)('retires when same-size content scrolls %s guidance opens', async scroll => {
    const { invoke, controller, presentation } = fixture();
    const marks = createVoicePictureMarks(controller.signal);
    const target = { kind: 'window', displayId: 'main', windowId: 'window', pid: 12 } as const;
    const binding = {
        source: { machineId: 'machine', provider: 'cua', target },
        signal: controller.signal,
        marks,
    } as VoiceVisualComputerBinding;
    const picture = {
        id: 'window-capture',
        uri: 'data:image/png;base64,AQID',
        image: { width: 300, height: 200, scale: 1 },
        geometry: { captureWidth: 300, captureHeight: 200, nativeWidth: 300, nativeHeight: 200,
            originX: 80, originY: 40, scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 300, height: 200 } },
    };
    marks.present(picture);
    marks.update(picture, 'voice', [{ id: 'arrow', kind: 'arrow', color: 'blue', size: 'm', from: { x: 20, y: 30 }, to: { x: 40, y: 50 } }]);
    let emitFrame: ((pixels?: readonly (readonly [number, number])[]) => void) | undefined;
    const subscribeFrames = (...[receive, _signal, selectRegion, heldUri]: [
        ...Parameters<VoiceVisualComputerFrameSubscription>, heldUri?: string,
    ]) => {
        emitFrame = (pixels = []) => {
            const { x, y, width, height } = selectRegion({ width: 300, height: 200 });
            const rgba = new Uint8Array(width * height * 4);
            for (const [px, py] of pixels) {
                if (px >= x && px < x + width && py >= y && py < y + height) rgba[((py - y) * width + px - x) * 4] = 255;
            }
            receive({ status: 'frame', rgba, width, height });
        };
        if (heldUri === picture.uri) emitFrame();
        emitFrame(scroll === 'before' ? [[35, 40]] : []);
        return () => { emitFrame = undefined; };
    };
    let bounds = { x: 80, y: 40, width: 300, height: 200 };
    let onFrame: (() => void) | undefined;
    const picturePort = {
        subscribeFrames,
        readGuidanceBounds: () => ({ x: 15, y: 25, width: 30, height: 30 }),
        primaryDisplayHeight: 900,
        read: () => ({ up: true, nativeGeometry: { kind: 'window' as const, bounds, scaleFactor: 1 } }),
        subscribe(listener: () => void) {
            onFrame = listener;
            return () => { onFrame = undefined; };
        },
    };
    const source = createComputerDesktopGuidanceSource(binding, picturePort, controller.signal, () => 'point');
    if (!source) throw new Error('Expected the held window to be guideable');
    const shown = await showDesktopGuidance(invoke, source, presentation);
    if (!shown.ok) throw new Error('Expected to open guidance');

    try {
        if (scroll === 'before') {
            expect(shown.point({ pictureKey: picture.id, point: { x: 30, y: 40 } })).toBe(false);
            await expect(shown.done).resolves.toEqual({ code: 'picture_retired' });
            return;
        }
        expect(invoke).toHaveBeenCalledWith('desktop_native_overlay_open', { ...presentation, bounds: [80, 660, 300, 200] });
        emitFrame?.([[200, 150]]);
        bounds = { ...bounds, x: -120, y: 110 };
        onFrame?.();
        emitFrame?.([[200, 150]]);
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('desktop_native_overlay_set_bounds', { bounds: [-120, 590, 300, 200] }));
        await shown.setInput('pointer');
        const point = { x: 30, y: 40 };
        expect(shown.point({ pictureKey: picture.id, point })).toBe(true);
        expect(marks.read()?.person.marks).toMatchObject([{ kind: 'step', at: point }]);
        emitFrame?.([[200, 150], [35, 40]]);
        expect(shown.point({ pictureKey: picture.id, point })).toBe(false);
        await expect(shown.done).resolves.toEqual({ code: 'picture_retired' });
        expect(marks.read()?.voice.marks).toMatchObject([{ id: 'arrow' }]);
    } finally {
        controller.abort();
        await shown.done;
    }
    expect(onFrame).toBeUndefined();
    expect(emitFrame).toBeUndefined();
});

it('preserves native unsupported status and leaves viewer fallback to the host', async () => {
    const { invoke, source, presentation } = fixture();
    const unsupported = { code: 'unsupported_platform' };
    invoke.mockRejectedValueOnce(unsupported);
    await expect(showDesktopGuidance(invoke, source, presentation)).resolves.toEqual({ ok: false, error: unsupported });
    expect(invoke).toHaveBeenCalledOnce();
});

it('closes an overlay whose opening finishes after the picture retires', async () => {
    const { invoke, source, controller, presentation } = fixture();
    let opened!: () => void;
    const opening = new Promise<void>(started => {
        invoke.mockImplementationOnce(() => new Promise<void>(resolve => {
            opened = resolve;
            started();
        }));
    });
    const pending = showDesktopGuidance(invoke, source, presentation);
    await opening;
    controller.abort();
    opened();
    await expect(pending).resolves.toEqual({ ok: false, error: { code: 'picture_retired' } });
    expect(invoke.mock.calls.map(args => args[0])).toEqual(['desktop_native_overlay_open', 'desktop_native_overlay_close']);
});

it('keeps the placement failure when native cleanup also fails', async () => {
    const { invoke, source, presentation, move, placement } = fixture();
    const shown = await showDesktopGuidance(invoke, source, presentation);
    if (!shown.ok) throw new Error('Expected to open guidance');
    const placementError = { code: 'native_failure', detail: 'position' };
    const cleanupError = { code: 'shortcut_removal_failed' };
    invoke.mockRejectedValueOnce(placementError).mockRejectedValueOnce(cleanupError);
    await move({ ...placement, bounds: [20, 40, 300, 200] });
    await expect(shown.done).resolves.toEqual({ code: 'native_failure', error: placementError, cleanupError });
});

it('keeps a replacement open when an earlier bounds failure reaches cleanup', async () => {
    const first = fixture();
    const second = fixture();
    let active: 'first' | 'second' | undefined;
    let rejectBounds!: (error: unknown) => void;
    let replaced!: () => void;
    let mounted!: () => void;
    let boundsStarted!: () => void;
    const mounting = new Promise<void>(resolve => { mounted = resolve; });
    const settingBounds = new Promise<void>(resolve => { boundsStarted = resolve; });
    const invoke = first.invoke.mockImplementation(async command => {
        if (command === 'desktop_native_overlay_open') {
            if (!rejectBounds) {
                active = 'first';
                return;
            }
            active = 'second';
            await new Promise<void>(resolve => {
                replaced = resolve;
                mounted();
            });
        }
        if (command === 'desktop_native_overlay_close') active = undefined;
        if (command === 'desktop_native_overlay_set_bounds') {
            // AppKit retires the surface before reporting a positioning failure to the caller.
            active = undefined;
            await new Promise<void>((_, reject) => {
                rejectBounds = reject;
                boundsStarted();
            });
        }
    });
    const earlier = await showDesktopGuidance(invoke, first.source, first.presentation);
    if (!earlier.ok) throw new Error('Expected to open the first guidance');
    const moving = first.move({ ...first.placement, bounds: [20, 40, 300, 200] });
    await settingBounds;
    expect(active).toBeUndefined();

    const replacing = showDesktopGuidance(invoke, second.source, second.presentation);
    await mounting;
    expect(active).toBe('second');
    const error = { code: 'native_failure', detail: 'position' };
    rejectBounds(error);
    await moving;
    replaced();

    const replacement = await replacing;
    if (!replacement.ok) throw new Error('Expected to open replacement guidance');
    await expect(earlier.done).resolves.toEqual({ code: 'native_failure', error });
    expect(first.release).toHaveBeenCalledOnce();
    expect(active).toBe('second');
    await expect(replacement.close()).resolves.toEqual({ code: 'stopped' });
    expect(active).toBeUndefined();
});
