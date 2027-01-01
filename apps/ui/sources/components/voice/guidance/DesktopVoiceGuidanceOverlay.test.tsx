/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerVoiceVisualFeature } from '@/voice/visual/registerVoiceVisualFeature';
import { withComputerPngNativeGeometry } from '@happier-dev/protocol/computer/v1';
import type { ImageMarksDocumentV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';

import { ComputerPictureReporter, createComputerGuidancePicture } from '@/components/computer/computerPicture';
import { installVoicePictureCanvas } from '@/dev/testkit/harness/voicePictureCanvas';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

vi.mock('@tauri-apps/api/window', () => ({
    primaryMonitor: async () => ({ size: { height: 900 }, scaleFactor: 1 }),
}));
vi.mock('@/sync/domains/machines/peer/mediation/rpc/productionRoute', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/domains/machines/peer/mediation/rpc/productionRoute')>(),
    readProductionMachineRpcLocalMachineId: () => 'machine',
}));

vi.mock('react-native', async () => await vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());

// Only the native host's IPC is replaced: the bridge, overlay, annotator and marks are real.
const host = vi.hoisted(() => ({
    label: 'main',
    route: '',
    paint: null as Promise<void> | null,
    calls: [] as Array<Readonly<{ command: string; args: unknown }>>,
    listeners: new Map<string, Set<(payload: unknown) => void>>(),
}));
vi.mock('@/utils/platform/desktopHost', async importOriginal => (await import('@/dev/testkit/mocks/desktopHost')).createDesktopHostModuleMock({
    importOriginal,
    overrides: {
        desktopHostKind: () => 'tauri',
        desktopHostPlatform: () => 'macos',
        getDesktopHostWindowLabel: () => host.label,
        invokeDesktopHost: async (command: string, args?: unknown) => {
            host.calls.push({ command, args });
            if (command === 'desktop_native_overlay_open') {
                host.route = (args as { route: string }).route;
            }
            if (command === 'desktop_native_overlay_ready') await host.paint;
            if (command === 'plugin:event|emit_to') {
                const { target, event, payload } = args as { target: { label: string }; event: string; payload: unknown };
                host.listeners.get(`${target.label}:${event}`)?.forEach(handler => handler(payload));
            }
            return undefined as never;
        },
        listenDesktopHostEvent: async <T,>(event: string, handler: (payload: T) => void) => {
            const key = `${host.label}:${event}`;
            const listeners = host.listeners.get(key) ?? new Set();
            host.listeners.set(key, listeners);
            const receive = (payload: unknown) => handler(payload as T);
            listeners.add(receive);
            return () => { listeners.delete(receive); };
        },
    },
}));

const { default: VoiceGuidanceScreen } = await import('@/app/(app)/desktop/voice-guidance');
const { useMachineComputerVoiceShare } = await import('@/components/computer/useMachineComputerVoiceShare');
const { Modal } = await import('@/modal');
const { storage } = await import('@/sync/domains/state/storage');
const { writeVoiceVisualDeviceChoice } = await import('@/sync/domains/settings/voiceSettings');

const doc = (marks: ImageMarksDocumentV1['marks']): ImageMarksDocumentV1 => ({ v: 1, image: { width: 1000, height: 500, scale: 1 }, marks });
const assistantDocument = doc([{ id: 'a1', kind: 'arrow', color: 'blue', size: 'm', from: { x: 100, y: 100 }, to: { x: 300, y: 200 } }]);
const personDocument = doc([{ id: 'p1', kind: 'rectangle', color: 'red', size: 'm', rect: { x: 500, y: 250, width: 100, height: 50 } }]);

let root: Root;
let node: HTMLDivElement;
let attempt: AbortController;
const calls = (command: string) => host.calls.filter(call => call.command === command).map(call => call.args);

async function drawStroke() {
    const svg = node.querySelector<SVGElement>('[data-testid="annotator-canvas"]')!;
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });
    Object.defineProperty(svg, 'setPointerCapture', { value: vi.fn() });
    await act(async () => {
        for (const [type, x, y] of [['pointerdown', 100, 100], ['pointerup', 200, 150]] as const) {
            const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
            Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
            svg.dispatchEvent(event);
        }
    });
}

async function startGuidance(bounds: readonly [number, number, number, number] = [90, 200, 500, 250]) {
    const feature = await registerVoiceVisualFeature({
        attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => null,
    });
    if (!feature.available) throw new Error('Expected the installed visual feature');
    const initial = { pictureKey: 'picture-1', bounds, assistantDocument, personDocument };
    const placement: { update?: (next: typeof initial | null) => Promise<void> } = {};
    const recordPoint = vi.fn();
    const recordDocument = vi.fn();
    const opening = feature.showDesktopGuidance({
        initial, signal: new AbortController().signal, recordPoint, recordDocument,
        subscribe(update) { placement.update = update; return () => { delete placement.update; }; },
    }, { route: '/desktop/voice-guidance', releaseShortcut: 'Escape' });
    await vi.waitFor(() => expect(host.route).not.toBe(''));
    host.label = 'native_overlay';
    history.replaceState(null, '', host.route);
    await act(async () => { root.render(<VoiceGuidanceScreen />); });
    const shown = await opening;
    if (!shown.ok) throw new Error(`Expected native guidance to open: ${JSON.stringify(shown.error)}`);
    return { shown, placement, initial, recordPoint, recordDocument };
}

beforeEach(() => {
    host.label = 'main'; host.route = ''; host.paint = null; host.calls.length = 0; host.listeners.clear();
    attempt = new AbortController();
    node = document.createElement('div');
    document.body.appendChild(node);
    root = createRoot(node);
});
afterEach(async () => {
    await act(async () => { attempt.abort(); root.unmount(); });
    history.replaceState(null, '', '/');
    node.remove();
    vi.unstubAllGlobals();
});

function createWindowPicture() {
    const canvas = globalThis.CanvasKit.MakeCanvas(1000, 500);
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#dddddd';
    context.fillRect(0, 0, 1000, 500);
    context.fillStyle = '#304e7f';
    context.fillRect(80, 120, 600, 240);
    const pixels = Buffer.from(canvas.toDataURL().split(',')[1]!, 'base64');
    return (x: number, y: number) => {
        const png = withComputerPngNativeGeometry(pixels, {
            kind: 'window', bounds: { x, y, width: 500, height: 250 }, scaleFactor: 2,
        });
        return `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
    };
}

describe('Desktop Voice guidance overlay', () => {
    it('offers Point and Draw on the shared window only after this device opted in, once native paint is acknowledged', async () => {
        const scope = { serverId: 'home', accountId: 'person' };
        const target = { kind: 'window', displayId: 'display', pid: 1, windowId: 'window' } as const;
        const feature = await registerVoiceVisualFeature({ attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => scope });
        if (!feature.available) throw new Error('Expected the installed visual feature');
        await installVoicePictureCanvas();
        const frame = createWindowPicture()(-600, 70);
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValue(true);
        const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const selection = {
            consentGranted: false, sourceId: 'source', selectedTarget: target, provider: 'cua', access: 'see',
            approvalDisplay: { machineDisplayName: 'Machine', requiresTargetSelection: false, access: 'see' },
        } as const;
        const requests: unknown[] = [];
        const unconfirmed = vi.fn(async () => ({ ok: false as const, error: 'approval_required', errorCode: 'approval_required' }));
        const execute = Object.assign(unconfirmed, {
            confirmed: async (actionId: string, input: unknown) => {
                requests.push({ actionId, input });
                return { ok: true as const, result: { ...selection, consentGranted: true } };
            },
        });
        function ComputerShare() {
            const voice = useMachineComputerVoiceShare({
                feature: feature.available ? feature : null, accountLifetime, selection, execute,
                scope: { serverId: scope.serverId, machineId: 'machine', source: { kind: 'machine-person', personId: scope.accountId } },
            });
            return <>{voice.controls}{voice.onPictureChange && <ComputerPictureReporter
                up width={1000} height={500} onChange={voice.onPictureChange} onFrameChange={voice.onFrameChange}
                frameUrl={frame} />}</>;
        }
        const overlay = createRoot(document.createElement('div'));
        const paint = createDeferred<void>();
        host.paint = paint.promise;
        const otherScope = { ...scope, accountId: 'other-person' };
        expect(writeVoiceVisualDeviceChoice(otherScope, 'pointOnScreenEnabled', true)).toBe(true);
        try {
            await act(async () => root.render(<ComputerShare />));
            async function press(id: string) {
                const button = node.querySelector<HTMLElement>(`[data-testid="${id}"]`);
                expect(button).not.toBeNull();
                await act(async () => button!.click());
            }
            await press('computer-voice-share');
            expect(feature.readComputerShare()).toBeNull();
            expect(unconfirmed).not.toHaveBeenCalled();
            expect(requests).toEqual([]);
            await press('computer-voice-share');
            await vi.waitFor(() => expect(feature.readComputerShare()?.sourceId).toBe('source'));
            expect(unconfirmed).not.toHaveBeenCalled();
            expect(confirm).toHaveBeenCalledTimes(2);
            const binding = feature.readComputerShare();
            // The confirmed share is the person's consent, so the Machine doesn't ask again at Voice's first look.
            expect(requests).toEqual([{ actionId: 'computer.target.select',
                input: { machineId: 'machine', target, provider: 'cua', access: 'see', agentConsent: true } }]);
            await act(async () => {
                const captured = {
                    id: 'guided-picture', image: assistantDocument.image, uri: frame,
                    geometry: { captureWidth: 1000, captureHeight: 500, nativeWidth: 500, nativeHeight: 250,
                        originX: -600, originY: 70, scaleX: 0.5, scaleY: 0.5, crop: { x: 0, y: 0, width: 500, height: 250 } },
                };
                binding!.marks.present(captured);
                binding!.marks.update(captured, 'voice', assistantDocument.marks);
            });
            // Voice's mark stays in the picture inside Happier, and nothing is reported as missing.
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
            expect(calls('desktop_native_overlay_open')).toEqual([]);
            expect(node.querySelector('[data-testid="computer-voice-guidance-fallback"]')).toBeNull();
            await act(async () => { expect(writeVoiceVisualDeviceChoice(scope, 'pointOnScreenEnabled', true)).toBe(true); });
            await vi.waitFor(() => expect(host.route).not.toBe(''));
            host.label = 'native_overlay';
            history.replaceState(null, '', host.route);
            await act(async () => { overlay.render(<VoiceGuidanceScreen />); });
            await vi.waitFor(() => expect(calls('desktop_native_overlay_ready')).toEqual([undefined]));
            expect(node.querySelector('[data-testid="computer-voice-guidance-point"]')).toBeNull();
            expect(node.querySelector('[data-testid="computer-voice-guidance-draw"]')).toBeNull();
            await act(async () => { paint.resolve(); });
            await vi.waitFor(() => expect(node.querySelector('[data-testid="computer-voice-guidance-point"]')).not.toBeNull());
            await press('computer-voice-guidance-point');
            await press('computer-voice-guidance-draw');
            expect(calls('desktop_native_overlay_set_input')).toEqual([{ input: 'pointer' }, { input: 'keyboard' }]);
        } finally {
            paint.resolve();
            await act(async () => {
                overlay.unmount();
                writeVoiceVisualDeviceChoice(scope, 'pointOnScreenEnabled', false);
            });
            confirm.mockRestore();
        }
    });

    it('keeps new viewer marks in Draw as native bounds move and retires when the picture changes', async () => {
        await installVoicePictureCanvas();
        const frameAt = createWindowPicture();
        const held = frameAt(-600, 70);
        const moved = frameAt(90, 120);
        const reporter = createRoot(document.createElement('div'));
        const nativePicture = createComputerGuidancePicture();
        const report = async (frame: string) => {
            await act(async () => reporter.render(<ComputerPictureReporter
                up width={1000} height={500} frameUrl={frame} onChange={nativePicture.report} onFrameChange={nativePicture.reportFrame} />));
            const picture = nativePicture.read();
            if (!picture) throw new Error('Expected the Computer viewer to report its picture');
            return picture;
        };
        try {
            const picture = await report(held);
            expect(picture).toMatchObject({
                nativeGeometry: { kind: 'window', bounds: { x: -600, y: 70, width: 500, height: 250 }, scaleFactor: 2 },
            });
            const scope = { serverId: 'home', accountId: 'person' };
            const feature = await registerVoiceVisualFeature({
                attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => scope,
            });
            if (!feature.available) throw new Error('Expected the installed visual feature');
            const share = await feature.reviewComputerShare({
                source: { machineId: 'machine', target: { kind: 'window', displayId: 'display', pid: 1, windowId: 'window' }, provider: 'cua' },
                access: 'see', processingDestination: 'Voice',
            }, {
                sourceId: 'source', signal: attempt.signal,
                accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            }).share();
            if (!('marks' in share)) throw new Error('Expected an admitted Computer share');
            const captured = { id: 'capture', image: assistantDocument.image, uri: held, geometry: {
                captureWidth: 1000, captureHeight: 500, nativeWidth: 500, nativeHeight: 250,
                originX: -600, originY: 70, scaleX: 0.5, scaleY: 0.5,
                crop: { x: 0, y: 0, width: 500, height: 250 },
            } };
            share.marks.present(captured);
            share.marks.update(captured, 'voice', assistantDocument.marks);
            share.marks.update(captured, 'person', personDocument.marks);
            const opening = feature.showComputerDesktopGuidance(share, {
                primaryDisplayHeight: 900,
                ...nativePicture,
            }, attempt.signal);
            await vi.waitFor(() => expect(calls('desktop_native_overlay_open')).toEqual([expect.objectContaining({ bounds: [-600, 580, 500, 250] })]));
            host.label = 'native_overlay';
            history.replaceState(null, '', host.route);
            await act(async () => { root.render(<VoiceGuidanceScreen />); });
            const shown = await opening;
            if (!shown.ok) throw new Error('Expected native guidance to open');
            expect(node.querySelector('[data-testid="voice-guidance-assistant"] [data-mark-id="a1"]')).not.toBeNull();
            expect(node.querySelector('[data-testid="voice-guidance-person"] [data-mark-id="p1"]')).not.toBeNull();
            expect((await report(moved)).nativeGeometry?.scaleFactor).toBe(2);
            await vi.waitFor(() => expect(calls('desktop_native_overlay_set_bounds')).toEqual([{ bounds: [90, 530, 500, 250] }]));
            await act(async () => { await shown.annotate('draw'); });
            const point = { x: 600, y: 400 };
            await act(async () => { feature.recordComputerPoint(share, captured.id, point); });
            const viewerMark = share.marks.read()?.person.marks.at(-1);
            expect(viewerMark).toMatchObject({ kind: 'step', at: point });
            expect.soft(node.querySelector(`[data-testid="annotator-canvas"] [data-mark-id="${viewerMark!.id}"]`)).not.toBeNull();

            await drawStroke();
            expect(share.marks.read()?.person.marks).toEqual([
                personDocument.marks[0], viewerMark,
                expect.objectContaining({ kind: 'arrow', from: { x: 100, y: 100 }, to: { x: 200, y: 150 } }),
            ]);
            await act(async () => { share.marks.present({ ...captured, id: 'next-picture' }); });
            await expect(shown.done).resolves.toMatchObject({ code: 'picture_retired' });
            expect(node.querySelector('[data-testid="annotator-canvas"]')).toBeNull();
            expect(share.marks.read()).toMatchObject({ picture: { id: 'next-picture' }, person: { marks: [] } });
        } finally {
            await act(async () => reporter.unmount());
        }
    });

    it('draws the two held documents without taking input and clears on picture retirement', async () => {
        const { shown, placement, initial } = await startGuidance();
        expect(node.querySelector('[data-testid="voice-guidance-assistant"] [data-mark-id="a1"]')).not.toBeNull();
        expect(node.querySelector('[data-testid="voice-guidance-person"] [data-mark-id="p1"]')).not.toBeNull();
        expect(calls('desktop_native_overlay_set_input')).toEqual([]);
        await act(async () => { await placement.update?.({ ...initial, bounds: [-600, 700, 500, 250] }); });
        expect(calls('desktop_native_overlay_set_bounds')).toEqual([{ bounds: [-600, 700, 500, 250] }]);
        await act(async () => { await placement.update?.(null); });
        await expect(shown.done).resolves.toMatchObject({ code: 'picture_retired' });
        expect(node.querySelector('[data-mark-id]')).toBeNull();
    });

    it('keeps the existing annotator available in Draw and honors native focus release', async () => {
        const { shown, recordDocument } = await startGuidance();
        await act(async () => { await shown.annotate('draw'); });
        expect(node.querySelector('[data-testid="annotator-canvas"] [data-mark-id="p1"]')).not.toBeNull();
        expect(node.querySelector('[data-testid="annotator-palette"]')).not.toBeNull();
        expect(node.querySelector('[data-testid="voice-guidance-assistant"] [data-mark-id="a1"]')).not.toBeNull();
        expect(calls('desktop_native_overlay_set_input')).toEqual([{ input: 'keyboard' }]);

        await drawStroke();
        expect(recordDocument.mock.calls).toEqual([['picture-1', expect.objectContaining({ marks: [
            personDocument.marks[0], expect.objectContaining({
                kind: 'arrow', from: { x: 100, y: 100 }, to: { x: 200, y: 150 },
            }),
        ] })]]);

        await act(async () => {
            host.listeners.get('main:happier:desktop-native-overlay-focus-released')?.forEach(listener => listener(undefined));
        });
        expect(node.querySelector('[data-testid="annotator-canvas"]')).toBeNull();
        expect(calls('desktop_native_overlay_set_input')).toHaveLength(1);
    });

    it('points in held picture pixels and releases native input after the click', async () => {
        const { shown, recordPoint } = await startGuidance();
        await act(async () => { await shown.annotate('point'); });
        const surface = node.querySelector('[data-testid="voice-guidance-point-surface"]') as HTMLElement;
        surface.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 250, right: 500, bottom: 250, x: 0, y: 0, toJSON: () => ({}) });
        await act(async () => {
            surface.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 250, clientY: 50 }));
            surface.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }));
        });
        expect(recordPoint.mock.calls).toEqual([[{ pictureKey: 'picture-1', point: { x: 500, y: 100 } }]]);
        expect(calls('desktop_native_overlay_set_input')).toEqual([{ input: 'pointer' }, { input: 'pass_through' }]);
        expect(node.querySelector('[data-testid="voice-guidance-point-surface"]')).toBeNull();
    });
});
