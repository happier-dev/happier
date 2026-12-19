import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

import type { RuntimeActionExecuteArgs } from '@happier-dev/protocol/actions/executor/types';

import {
    beginVoiceSessionRuntimePreparation,
    getRegisteredVoiceVisualFeature,
    getVoiceSessionAttemptId,
    getVoiceSessionSnapshot,
    retireVoiceSessionAttempt,
} from '../session/voiceSessionStore';
import { registerVoiceVisualFeature } from './registerVoiceVisualFeature';

const packagePresent = existsSync(new URL('../../../../../packages/voice-visual', import.meta.url));
const snapshot = {
    adapterId: 'local_conversation', sessionId: 'voice-home', status: 'connecting', mode: 'idle', canStop: true,
} as const;
const unavailable = {
    available: false,
    reason: 'voice_visual_not_available',
    message: 'Voice visual assistance is not available in this build.',
} as const;

it('registers the optional visual feature during Voice preparation', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });

    try {
        expect(getVoiceSessionSnapshot().status).toBe('connecting');
        const registration = await preparation.visualFeature;
        if (!packagePresent) {
            expect(registration).toEqual(unavailable);
            return;
        }
        if (!registration?.available) throw new Error('Expected the installed visual feature');
        const view = { key: 'tab', title: 'Draft', url: null, browserSessionId: 'browser', viewId: 'draft', navigationGeneration: 1 };
        const picker = registration.readVoiceBrowserPicker({
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            machineId: 'machine', processingDestination: 'Local conversation',
            listViews: () => [view], readView: () => view,
        });
        const attemptId = getVoiceSessionAttemptId();
        expect(attemptId).toMatch(/^voice-attempt:[\da-f-]{36}$/);
        const disclosure = picker?.disclose({ key: view.key, access: 'see' });
        expect(disclosure?.share()).toBe(true);

        preparation.adopt({ ...snapshot, sessionId: 'adapter-control', status: 'connected' });
        expect(getVoiceSessionAttemptId()).toBe(attemptId);
        const adoptedFeature = await getRegisteredVoiceVisualFeature();
        if (!adoptedFeature?.available) throw new Error('Expected the adopted visual feature');
        const selection = adoptedFeature.readVoiceVisualSelection(attemptId);
        const execute = vi.fn(async () => ({ ok: true as const }));
        await expect(adoptedFeature.executeBrowserAction({
            actionId: 'browser.automation.snapshot', actionRequestId: 'read', operands: { timeoutMs: 1000 }, selection,
        }, execute)).resolves.toEqual({ ok: true });

        retireVoiceSessionAttempt(snapshot.adapterId, snapshot.sessionId);
        expect(adoptedFeature.readVoiceVisualSelection(attemptId)).toBe(selection);
        retireVoiceSessionAttempt(snapshot.adapterId, 'adapter-control');
        expect(selection?.signal.aborted).toBe(true);
        expect(adoptedFeature.readVoiceVisualSelection(attemptId)).toBeNull();
        expect(getRegisteredVoiceVisualFeature()).toBeNull();
    } finally {
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('returns an inert fallback when the optional import rejects', async () => {
    vi.doMock('../../../../../packages/voice-visual/src/index.ts', () => {
        throw new Error('Optional module could not be loaded');
    });

    try {
        await expect(registerVoiceVisualFeature({
            attemptId: 'attempt', signal: new AbortController().signal, readAccountScope: () => null,
        })).resolves.toEqual(unavailable);
    } finally {
        vi.doUnmock('../../../../../packages/voice-visual/src/index.ts');
    }
});

it.runIf(packagePresent)('discards a registration that finishes after the mounted attempt retires', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    try {
        const registration = preparation.visualFeature;
        retireVoiceSessionAttempt(snapshot.adapterId, snapshot.sessionId);
        await expect(registration).resolves.toBeNull();
    } finally {
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('uses the native overlay host for opened guidance and readiness', async () => {
    const attempt = new AbortController();
    const invoke = vi.fn(async (_command: string) => undefined);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    try {
        const feature = await registerVoiceVisualFeature({ attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => null });
        if (!feature.available) throw new Error('Expected the installed visual feature');
        const initial = { pictureKey: 'picture', bounds: [20, 40, 100, 200] as const };
        const layout: { move?: (placement: typeof initial | null) => Promise<void> } = {};
        const presentation = { route: '/desktop/voice-guidance', releaseShortcut: 'Escape' };
        const shown = await feature.showDesktopGuidance({
            initial, signal: new AbortController().signal, recordPoint: () => {},
            subscribe(receive) { layout.move = receive; return () => { delete layout.move; }; },
        }, presentation);
        if (!shown.ok) throw new Error(`Guidance did not open: ${String(shown.error)}`);
        await feature.acknowledgeDesktopGuidancePaint();
        await shown.setInput('pointer');
        await layout.move?.(initial);
        attempt.abort();
        await expect(shown.close()).resolves.toMatchObject({ code: 'picture_retired' });
        expect(invoke.mock.calls.map(args => args[0])).toEqual([
            'desktop_native_overlay_open', 'desktop_native_overlay_ready', 'desktop_native_overlay_set_input',
            'desktop_native_overlay_set_bounds', 'desktop_native_overlay_close',
        ]);
    } finally {
        attempt.abort();
        vi.unstubAllGlobals();
    }
});

it('keeps an adopted Voice attempt’s mounted picker and region watch on the same limited share', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    try {
        const feature = await preparation.visualFeature;
        if (!packagePresent) {
            expect(feature).toEqual(unavailable);
            return;
        }
        if (!feature?.available) throw new Error('Expected the installed visual feature');
        const view = { key: 'tab', title: 'Draft', url: null, browserSessionId: 'browser', viewId: 'draft', navigationGeneration: 1 };
        const mount = new AbortController();
        const picker = feature.mountVoiceBrowserPicker({
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            machineId: 'remote', processingDestination: 'Local conversation',
            listViews: () => [view], readView: () => view,
        }, mount.signal);
        expect(picker?.disclose({ key: view.key, access: 'see' })?.share()).toBe(true);
        mount.abort();
        preparation.adopt({ ...snapshot, sessionId: 'mounted-voice', status: 'connected' });

        const { createBrowserRuntimeActionExecutor } = await import('@/sync/domains/browser/actions/runtimeActionExecutor');
        const denial = { ok: false as const, errorCode: 'permission_denied', error: 'permission_denied' };
        // The Machine is an external boundary. The Browser runtime validates the real Action request.
        const executeOnMachine = vi.fn(async (_args: RuntimeActionExecuteArgs) => denial);
        const dispatch = createBrowserRuntimeActionExecutor({ executeOnMachine });
        const call = feature.bindVoiceBrowserActions(async (actionId, input, context) => {
            const result = await dispatch({ actionId, input, context });
            expect(result).toBe(denial);
            return denial;
        });
        await expect(call({ actionId: 'browser.automation.setValue', actionRequestId: 'edit', operands: {} }))
            .resolves.toMatchObject({ errorCode: 'access_denied' });
        expect(executeOnMachine).not.toHaveBeenCalled();
        await expect(call({
            actionId: 'browser.automation.snapshot', actionRequestId: 'observe', operands: { timeoutMs: 1000 },
        })).resolves.toBe(denial);
        expect(executeOnMachine).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            input: expect.objectContaining({ viewId: 'draft', requesterRef: { kind: 'account', id: 'requester' } }),
            context: expect.objectContaining({
                authority: 'account_automation', externalActionTarget: { kind: 'machine', machineId: 'remote' },
                defaultSessionId: null,
            }),
        }));

        const selection = feature.readVoiceVisualSelection(getVoiceSessionAttemptId());
        if (!selection) throw new Error('The adopted Voice attempt lost its share');
        const publish = vi.fn();
        const release = vi.fn();
        const watch = feature.createVoiceWatch(publish, error => { throw error; });
        watch.start(feature.createRegionWatchSource(selection.signal, new Uint8Array([0]), () => release));
        retireVoiceSessionAttempt(snapshot.adapterId, 'mounted-voice');
        expect(publish.mock.calls).toEqual([
            [{ kind: 'region', status: 'watching' }],
            [{ kind: 'region', status: 'unavailable', code: 'target_unavailable' }],
        ]);
        expect(release).toHaveBeenCalledOnce();
        await expect(call({ actionId: 'browser.automation.snapshot', actionRequestId: 'read', operands: {} }))
            .resolves.toMatchObject({ errorCode: 'tool_cancelled' });
    } finally {
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('ends visual participation when Voice retires, without stopping the watched Run', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    const source = new AbortController();
    try {
        const feature = await preparation.visualFeature;
        if (!feature?.available) throw new Error('Expected the installed visual feature');
        preparation.adopt({ ...snapshot, sessionId: 'mounted-voice', status: 'connected' });

        const publish = vi.fn();
        const watch = feature.createVoiceWatch(publish, error => { throw error; });
        let finishRun!: (terminal: { status: 'finished'; runStatus: 'succeeded' }) => void;
        const terminal = new Promise<{ status: 'finished'; runStatus: 'succeeded' }>(resolve => { finishRun = resolve; });
        const beginRunWait = vi.fn((_signal: AbortSignal) => terminal);
        const run = feature.createRunWatchSource(source.signal, beginRunWait);
        watch.start(run);
        expect(publish).toHaveBeenLastCalledWith({ kind: 'run', status: 'watching' });

        const picture = { id: 'frame', image: { width: 40, height: 30, scale: 1 } };
        const marks = feature.createVoicePictureMarks(source.signal);
        marks.present(picture);
        expect(marks.read()?.picture).toBe(picture);
        const admit = vi.fn(async () => ({ ok: true as const }));
        const pending = feature.createComputerShareDisclosure({
            source: { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'primary' } },
            access: 'see', processingDestination: 'Local conversation',
        }, source.signal, admit);

        retireVoiceSessionAttempt(snapshot.adapterId, 'mounted-voice');
        expect(marks.read()).toBeNull();
        await expect(pending.share()).resolves.toMatchObject({ errorCode: 'tool_cancelled' });
        expect(admit).not.toHaveBeenCalled();
        expect(beginRunWait.mock.calls[0]?.[0].aborted).toBe(true);
        expect(source.signal.aborted).toBe(false);
        finishRun({ status: 'finished', runStatus: 'succeeded' });
        await terminal;
        expect(publish.mock.calls).toEqual([
            [{ kind: 'run', status: 'watching' }],
            [{ kind: 'run', status: 'unavailable', code: 'tool_cancelled' }],
        ]);
    } finally {
        source.abort();
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('cancels the mounted Glance hold when Voice ends while the surface stays open', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    const surface = new AbortController();
    const cancelCapture = vi.fn();
    const submitText = vi.fn(async () => ({ ok: true as const }));
    try {
        const feature = await preparation.visualFeature;
        if (!feature?.available) throw new Error('Expected the installed visual feature');
        preparation.adopt({ ...snapshot, sessionId: 'mounted-voice', status: 'connected' });
        const glance = feature.createGlanceController({
            readAttemptId: getVoiceSessionAttemptId,
            async beginHold(_expectedAttemptId, signal) {
                signal.addEventListener('abort', cancelCapture, { once: true });
                return { ok: true, held: { release: () => {} } };
            },
            submitText,
            classifyDirectedSpeech: () => null,
            stopPlayback: () => {},
            endAttempt: () => {},
        }, surface.signal);
        await expect(glance.beginHold()).resolves.toEqual({ ok: true });

        retireVoiceSessionAttempt(snapshot.adapterId, 'mounted-voice');

        expect(cancelCapture).toHaveBeenCalledOnce();
        expect(surface.signal.aborted).toBe(false);
        await expect(glance.submitText('late question', 'quiet')).resolves.toMatchObject({ ok: false, errorCode: 'tool_cancelled' });
        expect(submitText).not.toHaveBeenCalled();
    } finally {
        surface.abort();
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('keeps the visual helper on the admitted Home and carries reviewed media separately from text', async () => {
    const scope = { serverId: 'background-home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    try {
        const feature = await preparation.visualFeature;
        if (!feature?.available) throw new Error('Expected the installed visual feature');
        preparation.adopt({ ...snapshot, sessionId: 'mounted-voice', status: 'connected' });
        const source = new AbortController();
        const image = { kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([9]) } as const;
        const audio = { kind: 'audio', mimeType: 'audio/wav', bytes: new Uint8Array([3]) } as const;
        const readImage = vi.fn(async () => image);
        const describeImage = vi.fn(async () => 'A selected field');
        const send = vi.fn(async () => 'accepted');
        const client = feature.createMultimodalClient({
            readRoute: requestedScope => requestedScope.serverId === scope.serverId
                ? { kind: 'helper', destination: 'Background Home Helper', audio: true, describeImage }
                : { kind: 'text', audio: false },
            send,
        });
        const review = client?.reviewObservation('turn', { label: 'Selected picture', signal: source.signal, readImage });
        expect(review?.disclosure.destination).toBe('Background Home Helper');
        expect(readImage).not.toHaveBeenCalled();
        await expect(client?.send({ turnId: 'turn', text: 'What is this?', audio, observation: review?.attach() }))
            .resolves.toEqual({ status: 'sent', result: 'accepted' });
        expect(describeImage).toHaveBeenCalledWith(image, expect.any(AbortSignal));
        expect(send).toHaveBeenCalledWith({ turnId: 'turn', text: 'What is this?', parts: [
            audio, { kind: 'image_description', text: 'A selected field' },
        ] }, expect.any(AbortSignal));

        retireVoiceSessionAttempt(snapshot.adapterId, 'mounted-voice');
        await expect(client?.send({ turnId: 'later', text: 'Look again' })).resolves.toMatchObject({ code: 'tool_cancelled' });
        expect(send).toHaveBeenCalledOnce();
    } finally {
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('uses the Voice sequence owner and skips a reviewed submit after a refused effect', async () => {
    const attempt = new AbortController();
    const registration = await registerVoiceVisualFeature({
        attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => null,
    });
    if (!registration.available) throw new Error('Expected the installed visual feature');

    const refusal = { ok: false, errorCode: 'permission_denied', error: 'permission_denied' };
    const cancelled = { ok: false, errorCode: 'tool_cancelled', error: 'tool_cancelled' };
    const reviewedClick = vi.fn(async () => ({ result: cancelled, permitsNextEffect: false }));
    await expect(registration.executeOrderedWorkflow([
        { kind: 'action', call: 'edit' },
        { kind: 'submit', proposal: { locator: 'send', field: { locator: 'recipient', value: 'collaborator' } } },
    ], attempt.signal, {
        prepareAction: () => ({ readOnly: false, run: () => ({ result: refusal, permitsNextEffect: false }) }),
        executeReviewedClick: reviewedClick,
        cancelUnstarted: () => cancelled,
    })).resolves.toEqual([refusal, cancelled]);
    expect(reviewedClick).not.toHaveBeenCalled();
});
