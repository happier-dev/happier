import { expect, it, vi } from 'vitest';
import type { VoiceVisualComputerBinding, VoiceVisualGuidanceRenderer } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';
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

it('moves the native overlay with the shared window and keeps the mark on the same window point', async () => {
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
    let bounds = { x: 80, y: 40, width: 300, height: 200 };
    let onFrame: (() => void) | undefined;
    const source = createComputerDesktopGuidanceSource(binding, {
        primaryDisplayHeight: 900,
        read: () => ({ up: true, nativeGeometry: { kind: 'window', bounds, scaleFactor: 1 } }),
        subscribe(listener) {
            onFrame = listener;
            return () => { onFrame = undefined; };
        },
    }, controller.signal, () => 'point');
    if (!source) throw new Error('Expected the held window to be guideable');
    const shown = await showDesktopGuidance(invoke, source, presentation);
    if (!shown.ok) throw new Error('Expected to open guidance');

    try {
        expect(invoke).toHaveBeenCalledWith('desktop_native_overlay_open', { ...presentation, bounds: [80, 660, 300, 200] });
        bounds = { ...bounds, x: -120, y: 110 };
        onFrame?.();
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('desktop_native_overlay_set_bounds', { bounds: [-120, 590, 300, 200] }));
        await shown.setInput('pointer');
        const point = { x: 30, y: 40 };
        expect(shown.point({ pictureKey: picture.id, point })).toBe(true);
        expect(marks.read()?.person.marks).toMatchObject([{ kind: 'step', at: point }]);
    } finally {
        controller.abort();
        await shown.done;
    }
    expect(onFrame).toBeUndefined();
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
