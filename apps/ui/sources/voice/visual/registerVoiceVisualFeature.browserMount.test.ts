import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { createElement } from 'react';
import { createDeferred, createMachineFixture, renderScreen } from '@/dev/testkit';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';
import { usePrivateEntry } from '@/components/ui/forms/privateEntry';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserContextItemV1Schema } from '@happier-dev/protocol/browser/context/v1';
import { decodeVoiceActionRequest } from '@happier-dev/protocol/voice/actions';
import type { VoiceAgentClient } from '@/voice/agent/types';
import { clearBrowserContextAnnotationRegistryForTests } from '@/sync/domains/browser/context/runtimeAnnotationRegistry';
import { registerVoiceVisualFeature } from './registerVoiceVisualFeature';

const { machineRpc, download } = vi.hoisted(() => ({ machineRpc: vi.fn(), download: vi.fn() }));
vi.mock('@/sync/domains/transfers/runtime/transferRuntime', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/domains/transfers/runtime/transferRuntime')>(),
    downloadDaemonWorkspaceFileToDestination: download,
}));
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc')>(),
    machineRpcWithServerScope: machineRpc,
}));

const machineRefusal = { ok: false, errorCode: 'permission_denied', error: 'permission_denied' } as const;
const scope = { serverId: 'home', accountId: 'requester' };
afterEach(clearBrowserContextAnnotationRegistryForTests);

async function mountedBrowser(access: 'see' | 'use') {
    const attempt = new AbortController();
    const surface = new AbortController();
    const feature = await registerVoiceVisualFeature({
        attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => scope,
    });
    if (!feature.available) throw new Error('Expected the installed visual feature');
    const rows = ['other', 'draft'].map(viewId => ({
        key: viewId, browserSessionId: 'browser', viewId, navigationGeneration: 3, url: null, title: viewId, platform: 'web' as const,
    }));
    const picker = feature.mountVoiceBrowserPicker({
        machineId: 'remote', accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        processingDestination: 'Local conversation', imageDestination: 'Local conversation',
        listViews: () => rows, readView: key => rows.find(row => row.key === key) ?? null,
    }, surface.signal);
    expect(picker?.disclose({ key: 'draft', access })?.share()).toBe(true);
    const selection = feature.readVoiceVisualSelection('attempt')!;
    return { feature, attempt, surface, selection, picker };
}

async function mountBrowserControl(selection: Awaited<ReturnType<typeof mountedBrowser>>['selection']) {
    const { browserSessionId, viewId, navigationGeneration } = selection.target;
    const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
    const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
    const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
    const created = applyBrowserControlEvent(createBrowserControlState(), {
        kind: 'sessionCreated', eventId: 'session-created', browserSessionId, profileId: 'profile', occurredAt: 1,
    });
    let state = applyBrowserControlEvent(created, {
        kind: 'viewOpened', eventId: 'view-opened', browserSessionId, viewId, navigationGeneration, occurredAt: 2,
        target: { kind: 'externalUrl', targetId: 'test-page', url: 'https://example.test/' }, platform: 'web',
        adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
            adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
        }),
    });
    const stopControl = registerBrowserRuntimeControlAdapter({ browserSessionId, managedAutomationMachineId: selection.machineId,
        control: { readState: () => state, applyDispatchResult: () => {},
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } },
    });
    return {
        stopControl,
        readView: () => state.viewsById[viewId],
        navigate() {
            state = applyBrowserControlEvent(state, {
                kind: 'navigationCommitted', browserSessionId, viewId, eventId: 'navigated', occurredAt: 4,
                currentUrl: 'https://example.test/next', navigationGeneration: navigationGeneration + 1,
            });
        },
    };
}

async function mountBrowserDraft(
    selection: Awaited<ReturnType<typeof mountedBrowser>>['selection'],
    readView: Awaited<ReturnType<typeof mountBrowserControl>>['readView'],
    source = { uri: 'data:image/png;base64,CQ==', width: 1, height: 1, scale: 1 },
) {
    const { browserSessionId, viewId, navigationGeneration } = selection.target;
    const { createBrowserContextAnnotationAdapter } = await import('@/sync/domains/browser/context/annotationAdapter');
    const { registerBrowserContextAnnotationAdapter } = await import('@/sync/domains/browser/context/runtimeAnnotationRegistry');
    const { startBrowserAnnotationDraft, updateBrowserAnnotationDocument } = await import('@/sync/domains/browser/context/annotationDraft');
    const { createBrowserContextState } = await import('@/sync/domains/browser/context/state');
    const captured = BrowserContextItemV1Schema.parse({ v: 1, kind: 'browserScreenshot', contextId: 'screenshot',
        sourceViewId: viewId, sourceAdapterKind: 'chromiumSidecar', fidelity: 'cdp', navigationGeneration,
        lifecycleState: 'available', redactionLevel: 'none', capturedAtMs: 3,
        media: { mediaId: 'image', mediaKind: 'image', width: source.width, height: source.height, sizeBytes: 1 },
        viewport: { width: source.width / source.scale, height: source.height / source.scale },
    });
    if (captured.kind !== 'browserScreenshot') throw new Error('Expected screenshot fixture');
    let context = startBrowserAnnotationDraft(createBrowserContextState(), { browserSessionId, viewId, navigationGeneration,
        source, capture: captured.media, nowMs: 3,
    });
    const adapter = createBrowserContextAnnotationAdapter({
        resolveBinding: () => ({ state: context, view: readView(), browserContextEnabled: true,
            contextCapabilities: { enabled: true, available: true, supportedContextKinds: ['browserAnnotation'],
                supportedAdapterKinds: ['chromiumSidecar'], screenshot: { supported: true, requiresAttachmentUploads: true },
                text: { maxSelectionChars: 20, maxSummaryChars: 20 }, disabledReasons: [], policyDeniedReasons: [] } }),
        onStateChange: next => { context = next; },
    });
    const stopAnnotation = registerBrowserContextAnnotationAdapter({ browserSessionId, viewId, scope, adapter });
    return {
        adapter, stopAnnotation,
        onDocumentChange(document: Parameters<typeof updateBrowserAnnotationDocument>[1]['document']) {
            context = updateBrowserAnnotationDocument(context, { viewId, document });
        },
    };
}

describe.runIf(existsSync(new URL('../../../../../packages/voice-visual', import.meta.url)))('mounted Browser Voice', () => {
    it('withdraws the shared Browser tab on private entry until the person shares again', async () => {
        const { feature, attempt, selection, picker } = await mountedBrowser('see');
        function PrivateEntry() {
            usePrivateEntry(true);
            return null;
        }
        try {
            expect(selection.signal.aborted).toBe(false);
            const form = await renderScreen(createElement(PrivateEntry));
            try {
                expect(selection.signal.aborted).toBe(true);
            } finally {
                await form.unmount();
            }
            expect(feature.readVoiceVisualSelection('attempt')).toBeNull();
            expect(picker?.disclose({ key: 'other', access: 'see' })?.share()).toBe(true);
            expect(feature.readVoiceVisualSelection('attempt')?.target.viewId).toBe('other');
        } finally {
            attempt.abort();
        }
    });

    it('retires a prepared picture when the same shared tab changes page', async () => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const { viewId, navigationGeneration } = selection.target;
        const { stopControl, navigate, readView } = await mountBrowserControl(selection);
        const { storage } = await import('@/sync/domains/state/storage');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const previous = storage.getState();
        const machine = createMachineFixture({ id: selection.machineId });
        storage.setState({ machineRecordsByServerId: { ...previous.machineRecordsByServerId,
            [scope.serverId]: { [machine.id]: { ...machine, metadata: { ...machine.metadata!, happyHomeDir: '/machine-home' } } },
        } });
        const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
        machineRpc.mockResolvedValue({ protocolVersion: 1, result: BrowserContextItemV1Schema.parse({
            v: 1, kind: 'browserScreenshot', contextId: 'screenshot', sourceViewId: viewId, sourceAdapterKind: 'chromiumSidecar',
            fidelity: 'cdp', navigationGeneration, lifecycleState: 'available', redactionLevel: 'none', capturedAtMs: 3,
            media: { mediaId: 'image', mediaKind: 'image', width: 1, height: 1, sizeBytes: bytes.length,
                file: { sessionId: 'browser', storage: 'daemon', path: '/captures/page.png', mimeType: 'image/png', sha256: 'a'.repeat(64) } },
            viewport: { width: 1, height: 1 },
        }) });
        download.mockImplementation(async ({ destination }) => {
            await destination.writeBytes(bytes);
            await destination.close();
            return { ok: true };
        });
        try {
            const observation = await feature.prepareSharedSpokenTurn('what-is-on-this-page', 'Local conversation', attempt.signal, true);
            if (observation?.status !== 'sent') throw new Error(`Expected the picture, got ${JSON.stringify(observation)}`);
            expect(observation.result.images).toMatchObject([{ kind: 'image', mimeType: 'image/png', bytes: new Uint8Array(bytes), captureId: expect.any(String) }]);
            const annotation = observation.result.images[0]?.annotation;
            const target = JSON.parse(annotation?.guidance?.match(/Use target (\{[^\n]*?\})/)?.[1] ?? 'null');
            expect(annotation?.guidance).toContain('media_annotation_apply');
            expect(decodeVoiceActionRequest({ t: 'media_annotation_apply', args: { target, reset: true } })).toMatchObject({
                action: { t: 'action_execute' }, actionId: 'media.annotation.apply',
                input: { target: { kind: 'capture', captureRef: annotation?.captureId }, reset: true },
            });
            expect(observation.result.source.isCurrent?.()).toBe(true);
            navigate();
            expect(readView()?.navigationGeneration).toBe(navigationGeneration + 1);
            expect(observation.result.source.isCurrent?.()).toBe(false);
            expect(machineRpc).toHaveBeenCalledOnce();
            expect(download).toHaveBeenCalledOnce();
            // The tab stays shared, and its page stays open on the computer, after the person closes its pane.
            stopControl();
            const closed = await feature.prepareSharedSpokenTurn('and-now', 'Local conversation', attempt.signal, true);
            expect(closed).toMatchObject({ status: 'sent', result: { images: [{ bytes: new Uint8Array(bytes) }] } });
            expect(machineRpc).toHaveBeenCalledTimes(2);
        } finally {
            stopControl();
            attempt.abort();
            storage.setState({ machineRecordsByServerId: previous.machineRecordsByServerId });
            machineRpc.mockReset();
            download.mockReset();
        }
    });

    it('sends the open Browser drawing and retires its geometry when the drawing or source page changes', async () => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const { stopControl, navigate, readView } = await mountBrowserControl(selection);
        const { adapter, stopAnnotation } = await mountBrowserDraft(selection, readView);
        const pngWithMark = Uint8Array.of(1, 2, 3);
        const stroke = vi.fn();
        vi.stubGlobal('Path2D', class {});
        vi.stubGlobal('Image', class {
            onload?: () => void;
            set src(_uri: string) { this.onload?.(); }
        });
        vi.stubGlobal('OffscreenCanvas', class {
            getContext() {
                return { drawImage() {}, translate() {}, save() {}, restore() {}, stroke };
            }
            async convertToBlob() {
                return new Blob([stroke.mock.calls.length ? pngWithMark : Uint8Array.of(9)], { type: 'image/png' });
            }
        });
        try {
            await adapter.applyOperations?.({ operations: [{ kind: 'mark.add', mark: {
                id: 'target', kind: 'ellipse', rect: { x: 0, y: 0, width: 1, height: 1 }, color: 'blue', size: 'm',
            } }] });
            const observation = await feature.prepareSharedSpokenTurn('press-this', 'Happier Voice', attempt.signal);
            expect(observation).toMatchObject({
                status: 'sent', result: { images: [{ kind: 'image', mimeType: 'image/png', bytes: pngWithMark }] },
            });
            if (observation?.status !== 'sent') throw new Error('Expected the marked Browser picture');
            expect(machineRpc).not.toHaveBeenCalled();
            expect(observation.result.source.isCurrent?.()).toBe(true);
            // Preparation alone does not disclose anything. The next words can still carry the picture.
            const submitted = await feature.prepareSharedSpokenTurn('first-sent', 'Happier Voice', attempt.signal);
            expect(submitted).toMatchObject({ status: 'sent', result: { images: [{ bytes: pngWithMark }] } });
            if (submitted?.status !== 'sent') throw new Error('Expected the marked Browser picture');
            submitted.result.source.didSendImage?.();
            stroke.mockClear();

            machineRpc.mockResolvedValue(machineRefusal);
            const next = await feature.prepareSharedSpokenTurn('unchanged', 'Happier Voice', attempt.signal);
            expect(next).toEqual({ status: 'refused', code: 'observation_unavailable' });
            expect(stroke).not.toHaveBeenCalled();

            await adapter.applyOperations?.({ operations: [{ kind: 'mark.add', mark: {
                id: 'target-2', kind: 'ellipse', rect: { x: 0, y: 0, width: 1, height: 1 }, color: 'blue', size: 'm',
            } }] });
            const edited = await feature.prepareSharedSpokenTurn('edited', 'Happier Voice', attempt.signal);
            expect(edited).toMatchObject({ status: 'sent', result: { images: [{ bytes: pngWithMark }] } });
            expect(observation.result.source.isCurrent?.()).toBe(false);
            if (edited?.status !== 'sent') throw new Error('Expected the edited Browser picture');
            navigate();
            expect(edited.result.source.isCurrent?.()).toBe(false);
            stroke.mockClear();
            await expect(feature.prepareSharedSpokenTurn('new-page', 'Happier Voice', attempt.signal))
                .resolves.toEqual({ status: 'refused', code: 'observation_unavailable' });
            expect(stroke).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            stopAnnotation();
            stopControl();
            attempt.abort();
            machineRpc.mockReset();
        }
    });

    it.each([
        ['auto', 'open draft'],
        ['live_watch', 'open draft'],
        ['auto', 'voice-only arrow'],
        ['live_watch', 'voice-only arrow'],
    ] as const)('uses the %s Browser policy for a %s in Hosted Voice', async (observationMode, drawing) => {
        const { EventEmitter, once } = await import('node:events');
        const { openVoiceSession } = await import('../../../../../packages/voice-realtime-bridge/src/session');
        const { createGeminiLlm } = await import('../../../../../packages/voice-realtime-bridge/src/adapters');
        const { defaultVoiceBridgeLimits } = await import('../../../../../packages/voice-realtime-bridge/src/limits');
        const { encodeOpenAiInputImage } = await import('../../../../../packages/plugins/openai/src/ui/voice/protocol');
        const { getStorage } = await import('@/sync/domains/state/storage');
        const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishRegisteredBrowserViews } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
        const { installImageAnnotationCanvasBoundary } = await import('@/dev/testkit/mocks/imageAnnotationCanvas');
        const { feature, selection, attempt } = await mountedBrowser('see');
        const { stopControl, readView, navigate } = await mountBrowserControl(selection);
        const width = 120;
        const height = 80;
        let stopAnnotation: (() => void) | undefined;
        const canvas = installImageAnnotationCanvasBoundary({ width, height, pixels: new Uint8ClampedArray(width * height * 4) });
        const storage = getStorage();
        const previous = storage.getState();
        const personMark = { id: 'my-mark', kind: 'rectangle', rect: { x: 10, y: 10, width: 20, height: 15 },
            color: 'blue', size: 'm' } as const;
        const arrow = { id: 'voice-arrow', kind: 'arrow', from: { x: 600, y: 600 }, to: { x: 900, y: 900 },
            color: 'red', size: 'm' } as const;
        const moved = { ...arrow, to: { x: 800, y: 700 } };
        const { MediaAnnotationApplyInputV1Schema } = await import('@happier-dev/protocol/actions/mediaAnnotationAction');
        const toolName = 'media_annotation_apply';
        const captureLabel = '[captureId of preceding image] ';
        type Edit = { kind: 'mark.add' | 'mark.update'; mark: typeof arrow | typeof moved };
        type ToolInput = { target: { kind: 'capture'; captureRef: string }; operations: Edit[] };
        type ProviderPart = { inlineData?: { data: string }; text?: string;
            functionCall?: { name: string; args: ToolInput };
            functionResponse?: { name: string; response: { output: unknown } } };
        type ProviderRequest = { contents: { parts: ProviderPart[] }[] };
        const requests: ProviderRequest[] = [];
        const readCaptureId = (parts: ProviderPart[]) =>
            parts.find(part => part.text?.startsWith(captureLabel))?.text?.slice(captureLabel.length);
        let fixtureInput: ((request: ProviderRequest) => ToolInput) | undefined;
        vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
            const request: ProviderRequest = JSON.parse(String(init.body));
            requests.push(request);
            const input = fixtureInput?.(request);
            fixtureInput = undefined;
            const parts = input ? [{ functionCall: { id: 'arrow-edit-' + requests.length, name: toolName, args: input } }]
                : [{ text: 'Fixture response.' }];
            return new Response('data: ' + JSON.stringify({
                candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP' }],
                usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 2 },
            }) + '\n\n');
        });
        const socket = new EventEmitter();
        const replies = new EventEmitter();
        const send = (frame: unknown) => socket.emit('message', Buffer.from(JSON.stringify(frame)));
        const stopBridge = openVoiceSession(socket as Parameters<typeof openVoiceSession>[0], 'hosted-arrow', 'conversation', {
            llm: createGeminiLlm({ model: 'gemini-2.5-flash-lite', apiKey: 'fixture' }),
            stt() { throw new Error('Expected text input in the socket probe'); },
            tts: { async *synthesize() {} },
        }, defaultVoiceBridgeLimits, (type, fields) => { replies.emit(type, fields); },
        (code) => { replies.emit('error', new Error(code)); }, undefined, {}, { imageInput: true });
        send({ type: 'session.update', session: { tools: [{ type: 'function', name: toolName, parameters: { type: 'object' } }] } });
        const respond = async () => {
            const done = once(replies, 'response.done', { signal: AbortSignal.timeout(3000) });
            send({ type: 'response.create', response: { output_modalities: ['text'] } });
            const { response } = (await done)[0];
            expect(response.status).toBe('completed');
            return response;
        };
        const ask = async (text: string, ...edits: Array<(request: ProviderRequest) => ToolInput>) => {
            const turn = await feature.prepareSharedSpokenTurn(text, 'Happier Voice', attempt.signal);
            const image = turn?.status === 'sent' ? turn.result.images[0] : undefined;
            const input = image && encodeOpenAiInputImage(image);
            send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [
                { type: 'input_text', text }, ...(input ? [input, { type: 'input_text', text: captureLabel + image.captureId }] : []),
            ] } });
            if (input && turn?.status === 'sent') turn.result.source.didSendImage?.();
            const toolCount = edits.length;
            fixtureInput = edits.shift();
            let response = await respond();
            const parts = requests.at(-1)?.contents.at(-1)?.parts ?? [];
            const results = [];
            for (let toolIndex = 0; toolIndex < toolCount; toolIndex += 1) {
                const call = response.output.find((item: { type: string }) => item.type === 'function_call');
                expect(call?.name).toBe(toolName);
                const result = feature.executeComputerAnnotation({ actionId: 'media.annotation.apply',
                    input: MediaAnnotationApplyInputV1Schema.parse({ ...JSON.parse(call.arguments), scope }) });
                results.push(result);
                send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: call.call_id,
                    output: JSON.stringify(result) } });
                fixtureInput = edits.shift();
                response = await respond();
            }
            return { captureId: readCaptureId(parts), parts, images: parts.flatMap(part => part.inlineData ? [part.inlineData.data] : []), results };
        };
        const apply = (captureId: string, operation: Edit) =>
            feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: {
                scope, target: { kind: 'capture', captureRef: captureId }, operations: [operation],
            } });
        const machine = createMachineFixture({ id: selection.machineId });
        const freshBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
        const offerFreshPicture = (bytes = freshBytes) => {
            const { browserSessionId, viewId } = selection.target;
            machineRpc.mockResolvedValueOnce({ protocolVersion: 1, result: BrowserContextItemV1Schema.parse({
                v: 1, kind: 'browserScreenshot', contextId: 'fresh', sourceViewId: viewId, sourceAdapterKind: 'chromiumSidecar',
                navigationGeneration: readView()!.navigationGeneration, fidelity: 'cdp', lifecycleState: 'available',
                redactionLevel: 'none', capturedAtMs: 5, viewport: { width: 1, height: 1 },
                media: { mediaId: 'fresh', mediaKind: 'image', width: 1, height: 1, sizeBytes: bytes.length,
                    file: { sessionId: browserSessionId, storage: 'daemon', path: '/captures/fresh.png', mimeType: 'image/png', sha256: 'a'.repeat(64) } },
            }) });
            download.mockImplementationOnce(async ({ destination }) => {
                await destination.writeBytes(bytes);
                await destination.close();
                return { ok: true };
            });
        };
        try {
            storage.setState({
                settingsScope: scope, settings: { ...previous.settings, voice: { ...previous.settings.voice,
                    visual: { ...previous.settings.voice.visual, observationMode: drawing === 'open draft' ? observationMode : 'auto' } } },
                machineRecordsByServerId: { ...previous.machineRecordsByServerId,
                    [scope.serverId]: { [machine.id]: { ...machine, metadata: { ...machine.metadata!, happyHomeDir: '/machine-home' } } },
                },
            });
            if (drawing === 'voice-only arrow') {
                const beforeSave = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQ9638DwADWQHl6rx1TwAAAABJRU5ErkJggg==', 'base64');
                const navigationGeneration = readView()!.navigationGeneration;
                offerFreshPicture(beforeSave);
                const first = await ask('Where is Save?');
                expect(first.images).toEqual([beforeSave.toString('base64')]);
                expect(first.captureId).toBeDefined();
                expect(apply(first.captureId!, { kind: 'mark.add', mark: arrow })).toEqual({ status: 'replaced' });

                storage.setState(({ settings }) => ({ settings: { ...settings, voice: { ...settings.voice,
                    visual: { ...settings.voice.visual, observationMode } } } }));
                if (observationMode === 'auto') offerFreshPicture();
                const afterSave = await ask('Did that work?');
                expect(afterSave.images).toEqual(observationMode === 'auto' ? [freshBytes.toString('base64')] : []);
                expect(afterSave.captureId).not.toBe(first.captureId);
                expect(readView()!.navigationGeneration).toBe(navigationGeneration);
                expect(machineRpc).toHaveBeenCalledTimes(observationMode === 'auto' ? 2 : 1);
                return;
            }

            const draft = await mountBrowserDraft(selection, readView, { uri: 'data:image/png;base64,CQ==', width, height, scale: 1 });
            const { adapter } = draft;
            stopAnnotation = draft.stopAnnotation;
            await adapter.applyOperations?.({ operations: [{ kind: 'mark.add', mark: personMark }] });
            const first = await ask('Was ist in meinem Rechteck?', request => ({
                target: { kind: 'capture', captureRef: readCaptureId(request.contents.at(-1)?.parts ?? [])! },
                operations: [{ kind: 'mark.add', mark: arrow }],
            }));
            expect(first.images).toEqual(['CQgH']);
            expect(first.captureId).toBeDefined();
            expect(first.results).toEqual([{ status: 'replaced' }]);
            const rectanglePaths = canvas.draws.splice(0);
            expect(rectanglePaths).toHaveLength(1);
            const followUp = await ask('Verschiebe den Pfeil.');
            expect(followUp.images).toEqual(['CQgH']);
            expect(followUp.parts).toContainEqual({ text: '[captureId of preceding image] ' + first.captureId });
            expect(canvas.outputs.map(pixels => pixels.length)).toEqual([width * height * 4, width * height * 4]);
            expect(canvas.draws.slice(0, rectanglePaths.length)).toEqual(rectanglePaths);
            expect(canvas.draws.length).toBeGreaterThan(rectanglePaths.length);
            expect(apply(followUp.captureId!, { kind: 'mark.update', mark: moved })).toEqual({ status: 'replaced' });
            expect(feature.readBrowserPictures(scope, selection.target)?.readGuidance(adapter.readFrozenDraft?.() ?? null)?.voice.marks)
                .toEqual([{ ...moved, from: { x: 72, y: 48 }, to: { x: 96, y: 56 } }]);
            expect(adapter.readFrozenDraft?.()?.document.marks).toEqual([personMark]);
            if (observationMode === 'auto') offerFreshPicture();
            const unrelated = await ask('How many seconds are in an hour?');
            expect(unrelated.images).toEqual(['CQgH']);
            expect(unrelated.captureId).toBe(first.captureId);
            expect(machineRpc).not.toHaveBeenCalled();
            const wrongPicture = (request: ProviderRequest): ToolInput => {
                const captureRef = readCaptureId(request.contents.at(-1)?.parts ?? []);
                expect(captureRef).toBeDefined();
                expect(captureRef).not.toBe(first.captureId);
                return { target: { kind: 'capture', captureRef: captureRef! }, operations: [{ kind: 'mark.update', mark: arrow }] };
            };
            const heldPictureAfterRefusal = (request: ProviderRequest): ToolInput => {
                const lastParts = request.contents.at(-1)?.parts ?? [];
                expect(lastParts.map(part => part.functionResponse).filter(Boolean)).toMatchObject([{
                    name: toolName, response: { output: { status: 'unavailable', reason: 'annotation.targetUnavailable' } },
                }]);
                const context = request.contents.flatMap(content => content.parts);
                // The current picture is still available within this turn. The prior tool call names the held picture.
                expect(context.flatMap(part => part.inlineData ? [part.inlineData.data] : []))
                    .toEqual([freshBytes.toString('base64')]);
                const captureIds = context.flatMap(part => part.text?.startsWith(captureLabel)
                    ? [part.text.slice(captureLabel.length)] : []);
                expect(captureIds).toHaveLength(1);
                expect(captureIds).not.toContain(first.captureId);
                const previous = context.find(part => part.functionCall?.name === toolName)?.functionCall;
                if (!previous) throw new Error('Expected the prior model tool call in the next Gemini request');
                expect(previous.args.target.captureRef).toBe(first.captureId);
                expect(feature.readBrowserPictures(scope, selection.target)?.readGuidance(adapter.readFrozenDraft?.() ?? null)?.voice.marks)
                    .toEqual([{ ...moved, from: { x: 72, y: 48 }, to: { x: 96, y: 56 } }]);
                expect(adapter.readFrozenDraft?.()?.document.marks).toEqual([personMark]);
                return { target: previous.args.target, operations: [{
                    kind: 'mark.update', mark: { ...previous.args.operations[0]!.mark, to: arrow.to },
                }] };
            };
            const afterUnrelated = observationMode === 'auto'
                ? await ask('And in a day? Move that arrow again.', wrongPicture, heldPictureAfterRefusal)
                : await ask('And in a day?');
            expect(afterUnrelated.images).toEqual(observationMode === 'auto' ? [freshBytes.toString('base64')] : []);
            expect(afterUnrelated.captureId).not.toBe(first.captureId);
            expect(canvas.encodeCount()).toBe(3);

            if (observationMode === 'auto') {
                expect(afterUnrelated.results).toEqual([
                    { status: 'unavailable', reason: 'annotation.targetUnavailable' },
                    { status: 'replaced' },
                ]);
                expect(feature.readBrowserPictures(scope, selection.target)?.readGuidance(adapter.readFrozenDraft?.() ?? null)?.voice.marks)
                    .toEqual([{ ...arrow, from: { x: 72, y: 48 }, to: { x: 108, y: 72 } }]);
                expect(adapter.readFrozenDraft?.()?.document.marks).toEqual([personMark]);

                // A new edit is pending when this tab navigates. Automatic should show the new page instead.
                await adapter.applyOperations?.({ operations: [{ kind: 'mark.add', mark: { ...personMark, id: 'my-other-mark' } }] });
                const beforeNavigation = await ask('What else is here?');
                expect(beforeNavigation.captureId).toBe(first.captureId);
                expect(apply(first.captureId!, { kind: 'mark.update', mark: moved })).toEqual({ status: 'replaced' });
                navigate();
                publishRegisteredBrowserViews();
                offerFreshPicture();
                const afterNavigation = await ask('What is on this page?');
                expect(afterNavigation.images).toEqual([freshBytes.toString('base64')]);
                expect(afterNavigation.captureId).not.toBe(first.captureId);
            } else {
                expect(apply(first.captureId!, { kind: 'mark.update', mark: arrow })).toEqual({ status: 'replaced' });
            }
            feature.stopSharing(selection);
            expect((await ask('Verschiebe den Pfeil noch einmal.')).images).toEqual([]);
        } finally {
            stopBridge();
            storage.setState({ settingsScope: previous.settingsScope, settings: previous.settings,
                machineRecordsByServerId: previous.machineRecordsByServerId });
            machineRpc.mockReset();
            download.mockReset();
            stopAnnotation?.();
            stopControl();
            attempt.abort();
            vi.unstubAllGlobals();
        }
    });

    it.each(['auto', 'live_watch'] as const)('sends only current, new Browser drawings through Local Voice in %s', async (observationMode) => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const { stopControl, readView } = await mountBrowserControl(selection);
        const { VOICE_REALTIME_CONTROL_LIMITS } = await import('@/voice/runtime/connection/VoiceRealtimeConnection');
        const oversizedImage = Buffer.alloc(VOICE_REALTIME_CONTROL_LIMITS.outboundControlBytes);
        const source = { uri: `data:image/png;base64,${oversizedImage.toString('base64')}`, width: 1000, height: 1000, scale: 1 };
        const { adapter, stopAnnotation } = await mountBrowserDraft(selection, readView, source);
        const { getStorage } = await import('@/sync/domains/state/storage');
        const { streamVoiceAgentTurn } = await import('@/voice/agent/streamVoiceAgentTurn');
        const storage = getStorage();
        const previous = storage.getState();
        const machine = createMachineFixture({ id: selection.machineId });
        const personMark = { id: 'my-mark', kind: 'rectangle', rect: { x: 10, y: 10, width: 40, height: 40 },
            color: 'blue', size: 'm' } as const;
        const arrow = { id: 'voice-arrow', kind: 'arrow', from: { x: 0, y: 0 }, to: { x: 100, y: 100 },
            color: 'red', size: 'm' } as const;
        const startTurnStream = vi.fn<VoiceAgentClient['startTurnStream']>(async () => ({ streamId: 'answer' }));
        const unexpected = async () => { throw new Error('Unexpected Voice daemon request'); };
        const client: VoiceAgentClient = {
            startTurnStream,
            readTurnStream: async () => ({ streamId: 'answer', events: [], nextCursor: 0, done: true }),
            start: unexpected, sendTurn: unexpected, welcome: unexpected, cancelTurnStream: unexpected,
            commit: unexpected, stop: unexpected,
        };
        const ask = async (text: string) => {
            const prepared = await feature.prepareSharedSpokenTurn(text, 'Local conversation', attempt.signal, true);
            await streamVoiceAgentTurn({ sessionId: 'voice',
                handle: { client, voiceAgentId: 'run', rpcSessionId: 'voice' }, userText: text, displayUserText: text,
                picture: prepared?.status === 'sent' ? prepared.result : undefined });
            return startTurnStream.mock.lastCall?.[0].images ?? [];
        };
        const bitmap = { width: 1, height: 1, close() {} };
        const decode = vi.fn(async () => bitmap);
        const startedDecode = createDeferred<void>();
        const finishDecode = createDeferred<typeof bitmap>();
        vi.stubGlobal('createImageBitmap', decode);
        vi.stubGlobal('OffscreenCanvas', class {
            getContext() { return { drawImage() {} }; }
            async convertToBlob(options: ImageEncodeOptions) { return new Blob([Uint8Array.of(9)], { type: options.type }); }
        });
        try {
            storage.setState({ settingsScope: scope, settings: { ...previous.settings, voice: { ...previous.settings.voice,
                visual: { ...previous.settings.voice.visual, observationMode } } },
                machineRecordsByServerId: { ...previous.machineRecordsByServerId,
                    [scope.serverId]: { [machine.id]: { ...machine, metadata: { ...machine.metadata!, happyHomeDir: '/machine-home' } } },
                } });
            await adapter.applyOperations?.({ operations: [{ kind: 'mark.add', mark: personMark }] });
            const [first] = await ask('Where is Save?');
            const original = first?.annotation;
            if (!original) throw new Error('Expected an addressable Browser picture');
            expect(original.marks?.marks).toEqual([personMark]);
            expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: {
                scope, target: { kind: 'capture', captureRef: original.captureId }, operations: [{ kind: 'mark.add', mark: arrow }],
            } })).toEqual({ status: 'replaced' });

            const second = await ask('Can you move the arrow?');
            expect(second).toHaveLength(1);
            expect(second[0]?.base64).toBe(first.base64);
            const next = second[0]?.annotation;
            if (!next) throw new Error('Expected an addressable Browser picture');
            expect(next.marks?.marks).toEqual([personMark]);
            expect(next.voiceMarks?.marks).toEqual([arrow]);
            const moved = { ...arrow, to: { x: 150, y: 200 } };
            expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: {
                scope, target: { kind: 'capture', captureRef: next.captureId }, operations: [{ kind: 'mark.update', mark: moved }],
            } })).toEqual({ status: 'replaced' });
            expect(feature.readBrowserPictures(scope, selection.target)?.readGuidance(adapter.readFrozenDraft?.() ?? null)?.voice.marks)
                .toEqual([moved]);
            decode.mockImplementationOnce(async () => {
                startedDecode.resolve();
                return finishDecode.promise;
            });
            const preparing = ask('What are you pointing at?');
            await startedDecode.promise;
            feature.readBrowserPictures(scope, selection.target)?.dismiss();
            finishDecode.resolve(bitmap);
            expect.soft(await preparing).toEqual([]);
            expect(adapter.readFrozenDraft?.()?.document.marks).toEqual([personMark]);

            const freshMark = { ...personMark, id: 'fresh-mark', rect: { ...personMark.rect, x: 50 } };
            await adapter.applyOperations?.({ operations: [{ kind: 'mark.add', mark: freshMark }] });
            const [edited] = await ask('What did I circle?');
            expect(edited?.annotation?.marks?.marks).toEqual([personMark, freshMark]);
            expect(edited?.annotation?.voiceMarks).toBeUndefined();

            const freshBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==', 'base64');
            if (observationMode === 'auto') {
                const { browserSessionId, viewId, navigationGeneration } = selection.target;
                machineRpc.mockResolvedValueOnce({ protocolVersion: 1, result: BrowserContextItemV1Schema.parse({
                    v: 1, kind: 'browserScreenshot', contextId: 'fresh', sourceViewId: viewId, sourceAdapterKind: 'chromiumSidecar',
                    navigationGeneration, fidelity: 'cdp', lifecycleState: 'available', redactionLevel: 'none',
                    capturedAtMs: 5, viewport: { width: 1, height: 1 },
                    media: { mediaId: 'fresh', mediaKind: 'image', width: 1, height: 1, sizeBytes: freshBytes.length,
                        file: { sessionId: browserSessionId, storage: 'daemon', path: '/captures/fresh.png', mimeType: 'image/png', sha256: 'a'.repeat(64) } },
                }) });
                download.mockImplementationOnce(async ({ destination }) => {
                    await destination.writeBytes(freshBytes);
                    await destination.close();
                    return { ok: true };
                });
            }
            const unchanged = await ask('And what else?');
            expect.soft(unchanged.map(image => image.base64)).toEqual(observationMode === 'auto' ? [freshBytes.toString('base64')] : []);
            expect(unchanged[0]?.annotation?.marks).toBeUndefined();

            const canvas = installImageAnnotationCanvasBoundary();
            const attachment = feature.readSharedObservation('Attach drawing to Session', 'session_attachment');
            expect(await attachment?.readImage(attempt.signal)).toEqual({ kind: 'image', mimeType: 'image/png', bytes: Uint8Array.of(9, 8, 7) });
            expect(canvas.draws).toHaveLength(2);
            feature.stopSharing(selection);
            expect(await feature.prepareSharedSpokenTurn('after-stop', 'Local conversation', attempt.signal, true)).toBeNull();
        } finally {
            storage.setState({ settingsScope: previous.settingsScope, settings: previous.settings,
                machineRecordsByServerId: previous.machineRecordsByServerId });
            machineRpc.mockReset();
            download.mockReset();
            stopAnnotation();
            stopControl();
            attempt.abort();
            vi.unstubAllGlobals();
        }
    });

    it.each(['crop', 'element', 'arrow'] as const)('sends one Browser picture in the visible frame from the %s tool', async (tool) => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const { stopControl, readView } = await mountBrowserControl(selection);
        const source = { uri: 'data:image/png;base64,CQ==', width: 1920, height: 1080, scale: 2 };
        const { onDocumentChange, stopAnnotation } = await mountBrowserDraft(selection, readView, source);
        const [{ createImageAnnotator }, { createBrowserAnnotatorElementTool }, { createBrowserAnnotationElementPicker }] = await Promise.all([
            import('@/components/ui/media/annotation/annotatorStore'),
            import('@/components/browser/annotation/browserAnnotatorElementTool'),
            import('@/sync/domains/browser/context/elementPickerAnnotationBridge'),
        ]);
        // The arrow points toward a button beyond its tip, close to the right edge.
        const subject = tool === 'arrow' ? { x: 1880, y: 302, width: 32, height: 18 }
            : { x: 1440, y: 740, width: 64, height: 32 };
        const element = createBrowserAnnotatorElementTool({
            source,
            createPicker: onHover => createBrowserAnnotationElementPicker({
                onHover, scale: source.scale,
                query: async () => ({
                    v: 1, pickerRequestId: 'picked-button', viewId: selection.target.viewId,
                    navigationGeneration: selection.target.navigationGeneration, tier: 'injectedPage', audited: true,
                    status: 'selected', selectorPath: '#save', accessibleName: 'Save',
                    rect: { x: 720, y: 370, width: 32, height: 16 },
                }),
            }),
            recordElement: () => {},
        });
        const annotator = createImageAnnotator({ source, onDocumentChange, tools: { element } });
        const crop = { x: 1400, y: 700, width: 170, height: 120 };
        const outputPng = Uint8Array.of(7, 9);
        const drawImage = vi.fn<(image: unknown, x: number, y: number, width: number, height: number) => void>();
        const fillText = vi.fn();
        const canvases: { width: number; height: number }[] = [];
        vi.stubGlobal('Path2D', class {});
        vi.stubGlobal('Image', class {
            onload?: () => void;
            set src(_uri: string) { this.onload?.(); }
        });
        vi.stubGlobal('OffscreenCanvas', class {
            constructor(width: number, height: number) { canvases.push({ width, height }); }
            getContext() {
                return {
                    drawImage, fillText, measureText: () => ({ width: 30 }),
                    translate() {}, save() {}, restore() {}, stroke() {}, fill() {},
                };
            }
            async convertToBlob() { return new Blob([outputPng], { type: 'image/png' }); }
        });
        machineRpc.mockResolvedValue(machineRefusal);
        try {
            if (tool === 'crop') {
                annotator.setTool('crop');
                annotator.previewCrop(crop);
                annotator.commitCrop();
            } else if (tool === 'element') {
                const deactivate = element.activate(() => {});
                try {
                    await annotator.pickElement({ x: subject.x + 10, y: subject.y + 10 });
                } finally {
                    deactivate();
                }
            } else {
                annotator.apply([{ kind: 'mark.add', mark: tool === 'arrow' ? {
                    id: 'arrow', kind: 'arrow', from: { x: 1650, y: 165 }, to: { x: 1820, y: 260 },
                    color: 'blue', size: 'm',
                } : {
                    id: 'circled', kind: 'ellipse', rect: subject, color: 'blue', size: 'm',
                } }]);
            }
            const result = await feature.prepareSharedSpokenTurn('what-is-this', 'Happier Voice', attempt.signal);
            expect(result).toMatchObject({
                status: 'sent', result: { images: [{ kind: 'image', mimeType: 'image/png', bytes: outputPng }] },
            });
            expect(machineRpc).not.toHaveBeenCalled();
            expect(canvases).toHaveLength(1);
            const [{ width, height }] = canvases;
            const [[, dx, dy]] = drawImage.mock.calls;
            if (tool === 'crop') {
                expect({ x: -dx, y: -dy, width, height }).toEqual(crop);
                if (result?.status !== 'sent') throw new Error('Expected the cropped Browser picture');
                result.result.source.didSendImage?.();
                const repeated = await feature.prepareSharedSpokenTurn('next-words', 'Happier Voice', attempt.signal);
                expect(repeated).toMatchObject({ status: 'sent', result: { images: [{ bytes: outputPng }] } });
                expect(machineRpc).not.toHaveBeenCalled();
            } else {
                expect(dx).toBeCloseTo(0);
                expect(dy).toBeCloseTo(0);
                expect({ width, height }).toEqual({ width: source.width, height: source.height });
                if (tool === 'element') expect(fillText).toHaveBeenCalledWith('Save', expect.any(Number), expect.any(Number));
            }
        } finally {
            vi.unstubAllGlobals();
            stopAnnotation();
            stopControl();
            attempt.abort();
            machineRpc.mockReset();
        }
    });

    it('sends a covered Browser picture to Hosted within the control limit and keeps a full-size Session PNG', async () => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const { stopControl, readView } = await mountBrowserControl(selection);
        const { default: sharp } = await import('sharp');
        const requireSkia = createRequire(import.meta.url);
        const { LoadSkiaWeb }: typeof import('@shopify/react-native-skia/lib/typescript/src/web/LoadSkiaWeb') =
            requireSkia('@shopify/react-native-skia/lib/commonjs/web/LoadSkiaWeb');
        await LoadSkiaWeb({ locateFile: file => requireSkia.resolve(`canvaskit-wasm/bin/full/${file}`) });
        const canvasKit = globalThis.CanvasKit;
        const decoder = canvasKit.MakeCanvas(1, 1);
        // Substitute only the browser's raster interfaces. The drawing and preparation owners run on real pixels.
        vi.stubGlobal('OffscreenCanvas', class {
            constructor(width: number, height: number) {
                const canvas = canvasKit.MakeCanvas(width, height);
                return Object.assign(canvas, {
                    async convertToBlob({ type, quality }: ImageEncodeOptions) {
                        const png = Buffer.from(canvas.toDataURL().split(',')[1]!, 'base64');
                        const bytes = type === 'image/webp'
                            ? await sharp(png).webp({ quality: Math.round((quality ?? 0.8) * 100) }).toBuffer() : png;
                        return new Blob([new Uint8Array(bytes)], { type });
                    },
                });
            }
        });
        vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const { width, height } = await sharp(bytes).metadata();
            return Object.assign(decoder.decodeImage(bytes), { width, height, close() {} });
        });
        const width = 720;
        const height = 540;
        const noise = Buffer.alloc(width * height * 3);
        let seed = 0x4ab781;
        for (let index = 0; index < noise.length; index++) {
            seed ^= seed << 13;
            seed ^= seed >>> 17;
            seed ^= seed << 5;
            noise[index] = seed & 255;
        }
        const png = await sharp(noise, { raw: { width, height, channels: 3 } }).png().toBuffer();
        vi.stubGlobal('Image', class {
            constructor() {
                const image = Object.assign(decoder.decodeImage(png), { onload: null as (() => void) | null });
                Object.defineProperty(image, 'src', { set: () => queueMicrotask(() => image.onload?.()) });
                return image;
            }
        });
        const { adapter, stopAnnotation } = await mountBrowserDraft(selection, readView,
            { uri: `data:image/png;base64,${png.toString('base64')}`, width, height, scale: 1 });
        const { createSdkHandleConnection } = await import('@/voice/runtime/connection/VoiceRealtimeConnection');
        const driver = { open: async () => {}, sendControl: vi.fn(async (_event: unknown) => {}), close: async () => {} };
        const connection = createSdkHandleConnection({ driver });
        try {
            await connection.connect(attempt.signal);
            await adapter.applyOperations?.({ operations: [{ kind: 'mark.add', mark: {
                id: 'hidden', kind: 'blur', rect: { x: 0, y: 0, width: width / 2, height }, size: 's',
            } }] });
            const attachment = await feature.readSharedObservation('Browser', 'session_attachment')?.readImage(attempt.signal);
            if (!attachment || 'status' in attachment) throw new Error('Expected the Session attachment');
            expect(attachment.mimeType).toBe('image/png');
            expect(await sharp(attachment.bytes).metadata()).toMatchObject({ width, height });
            const assertCovered = async (bytes: Uint8Array) => {
                const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
                const sample = (x: number) => {
                    const offset = (Math.floor(info.height / 2) * info.width + Math.floor(info.width * x)) * 4;
                    return [...data.subarray(offset, offset + 4)];
                };
                expect(sample(0.25)).toEqual([0, 0, 0, 255]);
                expect(sample(0.75).slice(0, 3).some(value => value > 20)).toBe(true);
            };
            await assertCovered(attachment.bytes);
            const { encodeOpenAiInputImage, encodeOpenAiRealtimeClientEvent } =
                await import('../../../../../packages/plugins/openai/src/ui/voice/protocol');
            const controlFor = (picture: Parameters<typeof encodeOpenAiInputImage>[0]) => encodeOpenAiRealtimeClientEvent({
                type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [encodeOpenAiInputImage(picture)] },
            });
            await expect(connection.sendControl(controlFor(attachment))).rejects.toMatchObject({
                code: 'voice_connection_outbound_control_oversized',
            });
            const spoken = await feature.prepareSharedSpokenTurn('question', 'Happier Voice', attempt.signal);
            const spokenImage = spoken?.status === 'sent' ? spoken.result.images[0] : undefined;
            const typedImage = await feature.readSharedObservation('Browser')?.readImage(attempt.signal);
            if (!spokenImage || !typedImage || 'status' in typedImage) throw new Error('Expected the covered Browser view for both Voice inputs');
            for (const picture of [spokenImage, typedImage]) {
                await connection.sendControl(controlFor(picture));
                await assertCovered(picture.bytes);
            }
            expect(driver.sendControl).toHaveBeenCalledTimes(2);
        } finally {
            await connection.close({ code: 'aborted' });
            vi.unstubAllGlobals();
            stopAnnotation();
            stopControl();
            attempt.abort();
            decoder.dispose();
        }
    });

    it('takes the covered Browser view for a Session attachment', async () => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const { stopControl, readView } = await mountBrowserControl(selection);
        const { adapter, stopAnnotation } = await mountBrowserDraft(selection, readView);
        const { installImageAnnotationCanvasBoundary } = await import('@/dev/testkit/mocks/imageAnnotationCanvas');
        const canvas = installImageAnnotationCanvasBoundary();
        try {
            await adapter.applyOperations?.({ operations: [
                { kind: 'crop.set', rect: { x: 0, y: 0, width: 1, height: 1 } },
                { kind: 'mark.add', mark: { id: 'hidden', kind: 'blur', rect: { x: 0, y: 0, width: 1, height: 1 }, size: 's' } },
            ] });
            const attachment = feature.readSharedObservation('Browser', 'session_attachment');
            expect(await attachment?.readImage(attempt.signal)).toEqual({
                kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([9, 8, 7]),
            });
            expect(canvas.outputs[0]).toHaveLength(4);
            expect(canvas.events).toContain('opaqueFill');
            expect(machineRpc).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            stopAnnotation();
            stopControl();
            attempt.abort();
            machineRpc.mockReset();
        }
    });

    it('sends a covered Browser drawing with every question and never replaces it with fresh pixels', async () => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const { stopControl, readView } = await mountBrowserControl(selection);
        const { adapter, stopAnnotation } = await mountBrowserDraft(selection, readView);
        const { installImageAnnotationCanvasBoundary } = await import('@/dev/testkit/mocks/imageAnnotationCanvas');
        const canvas = installImageAnnotationCanvasBoundary();
        try {
            await adapter.applyOperations?.({ operations: [{ kind: 'mark.add', mark: {
                id: 'secret', kind: 'blur', rect: { x: 0, y: 0, width: 1, height: 1 }, size: 's',
            } }] });
            const first = await feature.prepareSharedSpokenTurn('first', 'Happier Voice', attempt.signal);
            expect(first).toMatchObject({ status: 'sent', result: { images: [{
                bytes: new Uint8Array([9, 8, 7]),
            }] } });
            if (first?.status !== 'sent') throw new Error('Expected the covered Browser picture');
            expect(first.result.images[0]?.captureId).toBeUndefined();
            expect(canvas.events).toContain('opaqueFill');
            first.result.source.didSendImage?.();
            // Voice keeps no picture of the earlier question, and this is the only view it may have.
            const covered = canvas.events.filter(event => event === 'opaqueFill').length;
            expect(await feature.prepareSharedSpokenTurn('second', 'Happier Voice', attempt.signal))
                .toMatchObject({ status: 'sent', result: { images: [{ bytes: new Uint8Array([9, 8, 7]) }] } });
            expect(canvas.events.filter(event => event === 'opaqueFill')).toHaveLength(covered * 2);
            expect(machineRpc).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
            stopAnnotation();
            stopControl();
            attempt.abort();
            machineRpc.mockReset();
        }
    });

    it('never requests fresh Browser pixels while the shared view has a concealed draft', async () => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const { stopControl, readView } = await mountBrowserControl(selection);
        const { adapter, stopAnnotation } = await mountBrowserDraft(selection, readView);
        machineRpc.mockResolvedValue(machineRefusal);
        try {
            const source = feature.readSharedObservation('Browser');
            if (!source) throw new Error('Expected shared Browser observation');
            // An open draft without marks is the page the person sees: its own pixels go, not a fresh look.
            await expect(source.readImage(attempt.signal)).resolves.toMatchObject({ kind: 'image', bytes: new Uint8Array([9]) });
            await adapter.applyOperations?.({ operations: [{ kind: 'mark.add', mark: {
                id: 'secret', kind: 'blur', rect: { x: 0, y: 0, width: 1, height: 1 }, size: 's',
            } }] });
            const dispatch = vi.fn(async () => machineRefusal);
            const execute = feature.bindMountedBrowserTools(selection, dispatch);
            await expect(execute('browser.automation.snapshot', { timeoutMs: 1000 }, 'locked-read'))
                .resolves.toMatchObject({ ok: false, errorCode: 'access_denied' });
            expect(dispatch).not.toHaveBeenCalled();
            await expect(source.readImage(attempt.signal)).resolves.toBeNull();
            // Closing the pane keeps the person's drawing, so what it covers stays covered.
            stopAnnotation();
            stopControl();
            await expect(execute('browser.automation.snapshot', { timeoutMs: 1000 }, 'closed-read'))
                .resolves.toMatchObject({ ok: false, errorCode: 'access_denied' });
            expect(dispatch).not.toHaveBeenCalled();
            await feature.readSharedObservation('Browser')?.readImage(attempt.signal);
            expect(machineRpc).not.toHaveBeenCalled();
        } finally {
            stopAnnotation();
            stopControl();
            attempt.abort();
            machineRpc.mockReset();
        }
    });
    it('binds view commands to the managed share and keeps sibling tabs out of tool results', async () => {
        const see = await mountedBrowser('see');
        const use = await mountedBrowser('use');
        const views = ['draft', 'other'].map(viewId => ({
            browserSessionId: 'browser', viewId, sourceId: viewId, platform: 'web',
            target: { kind: 'externalUrl', targetId: viewId, url: 'https://example.test/' }, adapterKind: 'streamedBrowserSurface', events: [],
        }));
        const dispatch = vi.fn<Parameters<typeof use.feature.bindMountedBrowserTools>[1]>()
            .mockResolvedValueOnce({ ok: true, result: { protocolVersion: 1, views } })
            .mockResolvedValue(machineRefusal);
        // The tab has gone on to another page since it was shared.
        const { registerBrowserRuntimeControlAdapter } = await import('@/sync/domains/browser/actions/runtimeControlRegistry');
        const { applyBrowserControlEvent, createBrowserControlState } = await import('@/sync/domains/browser/control');
        const { buildBrowserAdapterCapabilities } = await import('@/sync/domains/browser/adapters/capabilities');
        const state = applyBrowserControlEvent(createBrowserControlState(), {
            kind: 'viewOpened', eventId: 'opened', browserSessionId: 'browser', viewId: 'draft', navigationGeneration: 4, occurredAt: 1,
            target: { kind: 'externalUrl', targetId: 'draft', url: 'https://example.test/now' }, currentUrl: 'https://example.test/now', platform: 'web',
            adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', adapterCapabilities: buildBrowserAdapterCapabilities({
                adapterKind: 'chromiumSidecar', supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'],
            }),
        });
        const unmount = registerBrowserRuntimeControlAdapter({ browserSessionId: 'browser', managedAutomationMachineId: 'remote',
            control: { readState: () => state, applyDispatchResult: () => {},
                accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } } });
        const read = see.feature.bindMountedBrowserTools(see.selection, dispatch);
        const control = use.feature.bindMountedBrowserTools(use.selection, dispatch);
        try {
            await expect(read('browser.view.list', {}, 'list')).resolves.toMatchObject({
                ok: true, result: { views: [{ viewId: 'draft', url: 'https://example.test/now', title: null }] },
            });
            await expect(control('browser.view.focus', { viewId: 'other' }, 'inject')).resolves.toMatchObject({ errorCode: 'invalid_parameters' });
            await expect(control('browser.view.focus', {}, 'focus')).resolves.toBe(machineRefusal);
            await expect(control('browser.view.open', { url: 'https://example.test/' }, 'other')).resolves.toBe(machineRefusal);
            const openRequest = dispatch.mock.calls[2]?.[1];
            expect(openRequest).toHaveProperty('viewId', expect.any(String));
            const newViewId = openRequest && 'viewId' in openRequest ? openRequest.viewId : undefined;
            expect(['draft', 'other']).not.toContain(newViewId);
            expect(dispatch.mock.calls.map(([id, input, context]) => [id, input, context.externalActionTarget])).toEqual([
                ['browser.view.list', { browserSessionId: 'browser' }, { kind: 'machine', machineId: 'remote' }],
                ['browser.view.focus', { kind: 'focusView', commandId: 'focus', browserSessionId: 'browser', viewId: 'draft' }, { kind: 'machine', machineId: 'remote' }],
                ['browser.view.open', expect.objectContaining({ kind: 'openView', engineOverride: 'managed',
                    browserSessionId: 'browser', commandId: 'other', openerViewId: 'draft',
                    target: { kind: 'externalUrl', targetId: newViewId, url: 'https://example.test/' } }),
                    { kind: 'machine', machineId: 'remote' }],
            ]);
        } finally {
            unmount();
            see.attempt.abort();
            use.attempt.abort();
        }
    });

    it('sends a See read to the shared tab and refuses an edit before dispatch', async () => {
        const { feature, selection, attempt } = await mountedBrowser('see');
        const dispatch = vi.fn(async () => machineRefusal);
        expect(feature.bindMountedBrowserTools).toBeTypeOf('function');
        const execute = feature.bindMountedBrowserTools(selection, dispatch);
        await expect(execute('browser.automation.setValue', { payload: { locator: '#field', value: 'draft' }, timeoutMs: 1000 }, 'edit'))
            .resolves.toMatchObject({ ok: false, errorCode: 'share_use_required' });
        expect(dispatch).not.toHaveBeenCalled();
        await expect(execute('browser.automation.snapshot', { timeoutMs: 1000 }, 'read')).resolves.toBe(machineRefusal);
        expect(dispatch).toHaveBeenCalledExactlyOnceWith('browser.automation.snapshot', expect.objectContaining({
            viewId: 'draft', requesterRef: { kind: 'account', id: 'requester' },
        }), expect.objectContaining({ authority: 'account_automation', defaultSessionId: null,
            externalActionTarget: { kind: 'machine', machineId: 'remote' } }));
        attempt.abort();
    });

    it('never clicks when the Machine cannot say what the form would send', async () => {
        const { feature, selection, surface } = await mountedBrowser('use');
        const readNothing = { ok: true, result: { v: 1, status: 'succeeded' } } as const;
        const dispatch = vi.fn<Parameters<typeof feature.bindMountedBrowserTools>[1]>()
            .mockResolvedValueOnce(machineRefusal).mockResolvedValueOnce(readNothing);
        const execute = feature.bindMountedBrowserTools(selection, dispatch);
        const input = { payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'draft@example.test' } } }, timeoutMs: 1000 };
        try {
            await expect(execute('browser.automation.click', input, 'refused', surface.signal)).resolves.toBe(machineRefusal);
            await expect(execute('browser.automation.click', input, 'older-machine', surface.signal)).resolves.toMatchObject({ ok: false });
            expect(dispatch.mock.calls.map(([id, request]) => [id, 'payload' in request && request.payload])).toEqual([
                ['browser.automation.queryElements', { locator: '#send', form: true }],
                ['browser.automation.queryElements', { locator: '#send', form: true }],
            ]);
            // No form was read, so the card has no draft to call "not sent".
            expect(feature.browserWork.read()).toMatchObject({ phase: 'working', review: null });
        } finally {
            surface.abort();
        }
    });

    it('retains the Browser Watch across Glance mounts and cancels on Watch Stop, source retirement or End', async () => {
        const { feature, selection, attempt, surface } = await mountedBrowser('see');
        const watch = feature.browserWatch;
        expect(watch).toBeDefined();
        const signalList: AbortSignal[] = [];
        const dispatch = vi.fn<Parameters<typeof feature.bindMountedBrowserTools>[1]>()
            .mockResolvedValueOnce(machineRefusal)
            .mockImplementation(async (_id, _request, context) => {
                signalList.push(context.signal);
                return new Promise<ActionExecuteResult>(() => {});
            });
        const start = () => watch.start(selection, { payload: { locator: '#ready' }, timeoutMs: 1000 }, 'watch', dispatch);

        start();
        await vi.waitFor(() => expect(watch.read(selection)).toEqual({
            kind: 'browser', status: 'unavailable', code: 'permission_denied', cause: machineRefusal,
        }));
        const popover = vi.fn();
        const unsubscribe = watch.subscribe(popover);
        start();
        unsubscribe();
        surface.abort();
        expect(watch.read(selection)).toMatchObject({ status: 'watching' });
        expect(signalList[0]?.aborted).toBe(false);
        feature.stopWatching(selection);
        expect(signalList[0]?.aborted).toBe(true);
        expect(watch.read(selection)).toMatchObject({ status: 'stopped' });

        start();
        feature.clearVoiceVisualTarget(selection);
        expect(signalList[1]?.aborted).toBe(true);
        expect(watch.read(selection)).toMatchObject({ status: 'unavailable', code: 'target_unavailable' });

        const next = await mountedBrowser('see');
        next.feature.browserWatch.start(next.selection, { payload: { locator: '#ready' }, timeoutMs: 1000 }, 'end', dispatch);
        next.attempt.abort();
        expect(signalList[2]?.aborted).toBe(true);
        attempt.abort();
    });
});
