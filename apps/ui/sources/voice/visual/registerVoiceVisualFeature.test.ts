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
import { prepareMountedVoiceVisualTurn, registerVoiceVisualFeature } from './registerVoiceVisualFeature';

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
            const readImage = vi.fn();
            await expect(prepareMountedVoiceVisualTurn(registration, {
                turnId: 'turn', text: 'Keep talking', accountScope: scope,
                source: { label: 'Picture', signal: new AbortController().signal, readImage },
                confirm: async () => true,
            }, { native: null, prepare: () => 'ordinary turn' })).resolves.toEqual({ status: 'sent', result: 'ordinary turn' });
            expect(readImage).not.toHaveBeenCalled();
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

it.runIf(packagePresent)('refuses late Computer calls on a retired turn share and dispatches a new turn to the new source', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const lifetime = new AbortController();
    try {
        const feature = await registerVoiceVisualFeature({ attemptId: 'attempt', signal: lifetime.signal, readAccountScope: () => scope });
        if (!feature.available) throw new Error('Expected the installed visual feature');
        const share = (sourceId: string) => feature.reviewComputerShare({
            source: { machineId: 'machine', target: { kind: 'display', displayId: sourceId }, provider: 'cua' },
            access: 'see', processingDestination: 'Voice',
        }, { sourceId, signal: lifetime.signal, accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } }).share();
        await share('first');
        const held = feature.readComputerShare();
        const dispatch = vi.fn(async () => ({ ok: false as const, errorCode: 'action_forbidden', error: 'action_forbidden' }));
        await expect(feature.executeComputerAction('computer.query', {}, scope, dispatch, undefined, held))
            .resolves.toMatchObject({ errorCode: 'action_forbidden' });
        expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ sourceId: 'first' }), expect.anything());

        await share('second');
        dispatch.mockClear();
        await expect(feature.executeComputerAction('computer.query', {}, scope, dispatch, undefined, held))
            .resolves.toMatchObject({ errorCode: 'tool_cancelled' });
        expect(dispatch).not.toHaveBeenCalled();
        await feature.executeComputerAction('computer.query', {}, scope, dispatch);
        expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sourceId: 'second' }), expect.anything());
    } finally { lifetime.abort(); }
});

it.runIf(packagePresent)('returns an inert fallback when the optional import rejects', async () => {
    const invoke = vi.fn();
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.doMock('../../../../../packages/voice-visual/src/index.ts', () => {
        throw new Error('Optional module could not be loaded');
    });

    try {
        const registration = await registerVoiceVisualFeature({
            attemptId: 'attempt', signal: new AbortController().signal, readAccountScope: () => null,
        });
        expect(registration).toEqual(unavailable);
        const prepare = vi.fn(() => 'ordinary turn');
        const readImage = vi.fn();
        expect(prepareMountedVoiceVisualTurn).toBeTypeOf('function');
        await expect(prepareMountedVoiceVisualTurn(registration, {
            turnId: 'turn', text: 'Keep talking', accountScope: { serverId: 'home', accountId: 'requester' },
            source: { label: 'Picture', signal: new AbortController().signal, readImage },
            confirm: async () => true,
        }, { native: null, prepare })).resolves.toEqual({ status: 'sent', result: 'ordinary turn' });
        expect(prepare.mock.calls).toEqual([[]]);
        expect(readImage).not.toHaveBeenCalled();
        expect(invoke).not.toHaveBeenCalled();
    } finally {
        vi.doUnmock('../../../../../packages/voice-visual/src/index.ts');
        vi.unstubAllGlobals();
    }
});

it.runIf(packagePresent)('binds Computer marks and automation to the explicitly shared picture and requester', async () => {
    const scope = { serverId: 'home', accountId: 'viewer' };
    const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const mount = new AbortController();
    const feature = await registerVoiceVisualFeature({ attemptId: 'attempt', signal: mount.signal, readAccountScope: () => scope });
    if (!feature.available) throw new Error('Expected the installed visual feature');
    const target = { kind: 'window', displayId: ':73', pid: 7, windowId: 9 } as const;
    const proposal = { source: { machineId: 'remote', provider: 'cua' as const, target }, access: 'use' as const,
        processingDestination: 'Selected Voice provider' };
    const updates: Array<string | null> = [];
    const unsubscribe = feature.subscribeSharedContext(() => updates.push(feature.readSharedContext()));
    const share = feature.reviewComputerShare(proposal, { sourceId: 'selected-source', accountLifetime, signal: mount.signal });
    expect(feature.readComputerShare()).toBeNull();
    expect(share.disclosure).toMatchObject({ source: proposal.source, access: 'use' });
    const admitted = await share.share();
    if (!('marks' in admitted)) throw new Error('Expected a shared Computer source');
    expect(feature.readComputerShare()).toBe(admitted);
    const geometry = { captureWidth: 40, captureHeight: 30, nativeWidth: 80, nativeHeight: 60,
        originX: 10, originY: 20, scaleX: 2, scaleY: 2, crop: { x: 0, y: 0, width: 80, height: 60 } };
    const dispatch = vi.fn(async () => ({ ok: true as const, result: { status: 'captured', sourceId: admitted.sourceId,
        target, provider: 'cua', captureId: 'capture-a', geometry, frame: { mimeType: 'image/png', base64: 'cGljdHVyZQ==' } } }));
    await expect(feature.executeComputerAction('computer.capture', { machineId: 'other-machine', sourceId: 'other-source' },
        { ...scope, accountId: 'other' }, dispatch)).resolves.toMatchObject({ errorCode: 'target_unavailable' });
    expect(dispatch).not.toHaveBeenCalled();
    const result = await feature.executeComputerAction('computer.capture', { machineId: 'other-machine', sourceId: 'other-source' }, scope, dispatch);
    expect(dispatch).toHaveBeenCalledWith({ ...proposal.source, sourceId: 'selected-source' },
        { account: scope, machineId: 'remote', signal: expect.any(AbortSignal) });
    expect(result).toMatchObject({ ok: true, result: { captureId: 'capture-a', target: { kind: 'capture', captureRef: 'capture-a' } } });
    expect(JSON.stringify(result)).not.toContain('cGljdHVyZQ==');
    const picture = admitted.marks.read()?.picture;
    if (!picture) throw new Error('Expected the observed picture to reach the viewer');
    expect(picture.image).toEqual({ width: 40, height: 30, scale: 1 });
    const personMark = { id: 'question', kind: 'ellipse', rect: { x: 4, y: 5, width: 9, height: 7 }, color: 'red', size: 'm' } as const;
    const voiceMark = { id: 'answer', kind: 'arrow', from: { x: 28, y: 14 }, to: { x: 12, y: 10 }, color: 'blue', size: 'm' } as const;
    admitted.marks.update(picture, 'person', [personMark]);
    const input = { scope, target: { kind: 'capture' as const, captureRef: picture.id } };
    expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.read', input }))
        .toMatchObject({ document: { marks: [personMark] } });
    expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply',
        input: { ...input, operations: [{ kind: 'mark.add', mark: voiceMark }] } })).toEqual({ status: 'replaced' });
    expect(admitted.marks.read()).toMatchObject({ person: { marks: [personMark] }, voice: { marks: [voiceMark] } });
    await expect(feature.executeComputerAction('computer.capture', {}, scope, dispatch)).resolves.toEqual(result);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.read', input: { ...input, scope: { ...scope, accountId: 'other' } } }))
        .toMatchObject({ status: 'unavailable' });
    admitted.marks.present({ ...picture, id: 'capture-b' });
    expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: { ...input, reset: true } }))
        .toMatchObject({ status: 'unavailable' });
    const seeOnly = await feature.reviewComputerShare({ ...proposal, access: 'see' },
        { sourceId: 'selected-source', accountLifetime, signal: mount.signal }).share();
    expect(seeOnly).toMatchObject({ access: 'see' });
    mount.abort();
    expect(feature.readComputerShare()).toBeNull();
    expect(admitted.marks.read()).toBeNull();
    expect(updates).toEqual([
        expect.stringMatching(/Computer window.*use.*computer.input/i),
        expect.stringMatching(/Computer window.*see.*computer.capture/i),
        null,
    ]);
    expect(updates[1]).not.toContain('computer.input');
    unsubscribe();
});

it.runIf(packagePresent)('lets a See-only share observe a Machine source while refusing input on the same source', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const attempt = new AbortController();
    const feature = await registerVoiceVisualFeature({
        attemptId: 'read-only', signal: attempt.signal, readAccountScope: () => scope,
    });
    try {
        if (!feature.available) throw new Error('Expected the installed visual feature');
        const result = await feature.reviewComputerShare({
            source: { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'main' } },
            access: 'see', processingDestination: 'Local conversation',
        }, {
            sourceId: 'machine-source', signal: attempt.signal,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        }).share();
        expect(result).toHaveProperty('marks');
        const boundaryResult = { ok: false as const, error: 'OS unavailable', errorCode: 'driver_unavailable' };
        const dispatch = vi.fn(async () => boundaryResult);
        await expect(feature.executeComputerAction('computer.input', {}, scope, dispatch))
            .resolves.toMatchObject({ ok: false, errorCode: 'access_denied' });
        expect(dispatch).not.toHaveBeenCalled();
        await expect(feature.executeComputerAction('computer.query', {}, scope, dispatch)).resolves.toEqual(boundaryResult);
    } finally {
        attempt.abort();
    }
});

it.runIf(packagePresent)('captures the picture for a visual turn only after the person confirms the destination', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const attempt = new AbortController();
    try {
        const feature = await registerVoiceVisualFeature({
            attemptId: 'picture-turn', signal: attempt.signal, readAccountScope: () => scope,
        });
        if (!feature.available) throw new Error('Expected the installed visual feature');
        const binding = await feature.reviewComputerShare({
            source: { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'main' } },
            access: 'see', processingDestination: 'Local conversation',
        }, {
            sourceId: 'picture-source', signal: attempt.signal,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        }).share();
        if (!('marks' in binding)) throw new Error('Expected the Computer selection');
        const dispatch = vi.fn(async () => ({
            ok: true as const, result: {
                status: 'captured', captureId: 'new-picture', sourceId: binding.sourceId,
                provider: binding.source.provider, target: binding.source.target,
                geometry: { captureWidth: 1, captureHeight: 1, nativeWidth: 1, nativeHeight: 1, originX: 0, originY: 0,
                    scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 1, height: 1 } },
                frame: { mimeType: 'image/png', base64: 'Cg==' },
            },
        }));
        const source = feature.readHeldComputerObservation('Window', async (_held, signal) =>
            (await feature.executeComputerAction('computer.capture', {}, scope, dispatch, signal)).ok);
        expect(source).not.toBeNull();
        if (!source) return;
        const turn = { turnId: 'turn', text: 'What is this?', accountScope: scope, source };
        const prepare = vi.fn(() => 'accepted');
        const ports = { native: 'Local conversation', prepare };
        await expect(prepareMountedVoiceVisualTurn(feature, {
            ...turn, confirm: async () => false,
        }, ports)).resolves.toMatchObject({ status: 'refused', code: 'observation_not_approved' });
        expect(dispatch).not.toHaveBeenCalled();
        await expect(prepareMountedVoiceVisualTurn(feature, {
            ...turn, confirm: async disclosure => {
                expect(disclosure.destination).toBe('Local conversation');
                expect(dispatch).not.toHaveBeenCalled();
                return true;
            },
        }, ports)).resolves.toEqual({ status: 'sent', result: 'accepted' });
        expect(prepare.mock.calls).toHaveLength(1);
        expect(prepare).toHaveBeenCalledWith(
            expect.objectContaining({ parts: [{ kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([10]) }] }),
            expect.anything(),
        );
    } finally {
        attempt.abort();
    }
});

it.runIf(packagePresent)('leaves the shared viewer available when the desktop host has no native overlay', async () => {
    const invoke = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { userAgent: 'Electron/42.0.0' });
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    try {
        const feature = await registerVoiceVisualFeature({
            attemptId: 'attempt', signal: new AbortController().signal, readAccountScope: () => null,
        });
        if (!feature.available) throw new Error('Expected the installed visual feature');
        await expect(feature.showDesktopGuidance({
            initial: {
                pictureKey: 'picture', bounds: [20, 40, 100, 200],
                personDocument: { v: 1, image: { width: 100, height: 200, scale: 1 }, marks: [] },
                assistantDocument: { v: 1, image: { width: 100, height: 200, scale: 1 }, marks: [] },
            },
            signal: new AbortController().signal, recordPoint() {}, recordDocument() {}, subscribe() { return () => {}; },
        }, { route: '/desktop/voice-guidance', releaseShortcut: 'Escape' })).resolves.toEqual({
            ok: false, error: { code: 'unsupported_platform' },
        });
        expect(invoke).not.toHaveBeenCalled();
    } finally {
        vi.unstubAllGlobals();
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

        await expect(call({
            actionId: 'browser.automation.waitFor', actionRequestId: 'condition',
            operands: { locator: '#review-ready', timeoutMs: 1000 },
        })).resolves.toBe(denial);
        expect(executeOnMachine).toHaveBeenNthCalledWith(2, expect.objectContaining({
            input: expect.objectContaining({
                actionKind: 'waitFor', viewId: 'draft', navigationGeneration: 1,
                payload: { locator: '#review-ready' }, requesterRef: { kind: 'account', id: 'requester' },
            }),
            context: expect.objectContaining({ externalActionTarget: { kind: 'machine', machineId: 'remote' } }),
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
        const describeImage = vi.fn(async () => 'A selected field');
        const prepare = vi.fn(() => 'accepted');
        const describeOtherHome = vi.fn(async () => 'Wrong Home');
        const shared = await feature.reviewComputerShare({
            source: { machineId: 'machine', target: { kind: 'display', displayId: 'display' }, provider: 'cua' },
            access: 'see', processingDestination: 'Voice',
        }, { sourceId: 'screen', signal: source.signal, accountLifetime: {
            scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }),
        } }).share();
        if (!('marks' in shared)) throw new Error('Expected the Computer selection');
        expect(feature.presentComputerCapture(shared, { ok: true, result: {
            status: 'captured', captureId: 'picture', sourceId: shared.sourceId,
            provider: shared.source.provider, target: shared.source.target,
            geometry: { captureWidth: 1, captureHeight: 1, nativeWidth: 1, nativeHeight: 1, originX: 0, originY: 0,
                scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 1, height: 1 } },
            frame: { mimeType: 'image/png', base64: 'CQ==' },
        } }).ok).toBe(true);
        const selected = feature.readHeldComputerObservation('Selected picture');
        if (!selected) throw new Error('Expected the selected picture');
        const input = {
            turnId: 'turn', text: 'What is this?', audio, accountScope: scope,
            source: selected,
            confirm: vi.fn(async () => {
                expect(describeImage).not.toHaveBeenCalled();
                return true;
            }),
        };
        const foregroundHelper = {
            accountScope: { ...scope, serverId: 'foreground-home' }, destination: 'Foreground Helper',
            describeImage: describeOtherHome,
        };
        expect(prepareMountedVoiceVisualTurn).toBeTypeOf('function');
        await expect(prepareMountedVoiceVisualTurn(feature, {
            ...input, helper: foregroundHelper,
        }, { native: null, audio: true, prepare })).resolves.toMatchObject({ status: 'refused' });
        expect(describeOtherHome).not.toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
        const mounted = {
            ...input, helper: { accountScope: scope, destination: 'Background Home Helper', describeImage },
        };
        await expect(prepareMountedVoiceVisualTurn(feature, mounted, { native: null, audio: true, prepare }))
            .resolves.toEqual({ status: 'sent', result: 'accepted' });
        expect(input.confirm).toHaveBeenCalledWith(
            { source: 'Selected picture', destination: 'Background Home Helper' }, expect.any(AbortSignal),
        );
        expect(describeImage).toHaveBeenCalledWith(image, expect.any(AbortSignal));
        expect(prepare).toHaveBeenCalledWith({ turnId: 'turn', text: 'What is this?', parts: [
            audio, { kind: 'image_description', text: 'A selected field' },
        ] }, expect.any(AbortSignal));

        input.confirm.mockResolvedValue(true);
        shared.marks.present(null);
        expect(feature.readHeldComputerObservation('Selected picture')).toBeNull();
        await expect(prepareMountedVoiceVisualTurn(feature, mounted, { native: null, audio: true, prepare }))
            .resolves.toMatchObject({ code: 'observation_unavailable' });
        expect(describeImage).toHaveBeenCalledOnce();
        retireVoiceSessionAttempt(snapshot.adapterId, 'mounted-voice');
        await expect(prepareMountedVoiceVisualTurn(feature, mounted, { native: null, audio: true, prepare }))
            .resolves.toMatchObject({ code: 'tool_cancelled' });
        expect(prepare).toHaveBeenCalledOnce();
    } finally {
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('carries a marked frame as a typed part on the existing mounted turn', async () => {
    const accountScope = { serverId: 'home', accountId: 'requester' };
    const attempt = new AbortController();
    const feature = await registerVoiceVisualFeature({
        attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => accountScope,
    });
    const frame = {
        kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([9]),
        marks: {
            v: 1, image: { width: 100, height: 100, scale: 1 },
            marks: [{ id: 'step', kind: 'step' as const, size: 'm' as const, color: 'red' as const, at: { x: 10, y: 30 } }],
        },
    } satisfies import('@happier-dev/protocol/voice/voiceVisualFeatureContract').VoiceMediaImagePart;
    const readImage = vi.fn(async () => frame);
    const prepare = vi.fn(() => 'prepared');
    const confirm = vi.fn(async () => true);
    const describeImage = vi.fn();
    try {
        expect(prepareMountedVoiceVisualTurn).toBeTypeOf('function');
        await expect(prepareMountedVoiceVisualTurn(feature, {
            accountScope, turnId: 'turn', text: 'Explain what I marked', confirm,
            source: { label: 'Current frame', signal: attempt.signal, readImage },
            helper: { accountScope, destination: 'Unused helper', describeImage },
        }, { native: 'Mounted multimodal provider', prepare })).resolves.toEqual({ status: 'sent', result: 'prepared' });
        expect(confirm).toHaveBeenCalledWith(
            { source: 'Current frame', destination: 'Mounted multimodal provider' }, expect.any(AbortSignal),
        );
        expect(prepare).toHaveBeenCalledWith({ turnId: 'turn', text: 'Explain what I marked', parts: [frame] }, expect.any(AbortSignal));
        expect(describeImage).not.toHaveBeenCalled();
    } finally {
        attempt.abort();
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

it.runIf(packagePresent)('runs the ordered prefix before human review and never submits a declined or retired proposal', async () => {
    const attempt = new AbortController();
    const feature = await registerVoiceVisualFeature({
        attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => null,
    });
    if (!feature.available) throw new Error('Expected the installed visual feature');
    const proposal = { locator: 'send', field: { locator: 'recipient', value: 'collaborator' } };
    const steps = [{ kind: 'action', call: 'edit' }, { kind: 'submit', proposal }] as const;
    const events: string[] = [];
    const cancelled = 'cancelled';
    const { Modal } = await import('@/modal');
    const review = vi.spyOn(Modal, 'confirm');
    const run = (confirm: () => boolean, signal: AbortSignal) => {
        review.mockImplementationOnce(async (_title, _message, options) => {
            expect(options?.facts?.map(fact => fact.value)).toEqual([proposal.locator, proposal.field.locator, proposal.field.value]);
            events.push('review');
            return confirm();
        });
        return feature.executeOrderedWorkflow(steps, signal, {
            prepareAction: () => ({ readOnly: false, run: () => {
                events.push('edit');
                return { result: 'edited', permitsNextEffect: true };
            } }),
            async executeReviewedClick(operands) {
                expect(operands).toEqual({ payload: { reviewedClick: proposal } });
                events.push('click');
                return { result: 'submitted', permitsNextEffect: true };
            },
            cancelUnstarted: () => cancelled,
        });
    };
    try {
        await expect(run(() => false, new AbortController().signal)).resolves.toEqual(['edited', cancelled]);
        await expect(run(() => true, new AbortController().signal)).resolves.toEqual(['edited', 'submitted']);
        const surface = new AbortController();
        await expect(run(() => { surface.abort(); return true; }, surface.signal)).resolves.toEqual(['edited', cancelled]);
        expect(events).toEqual(['edit', 'review', 'edit', 'review', 'click', 'edit', 'review']);
    } finally {
        review.mockRestore();
    }
});

it.runIf(packagePresent)('resumes a dependent two-field sequence after decline, edit and takeover without repeating its prefix', async () => {
    const attempt = new AbortController();
    const feature = await registerVoiceVisualFeature({
        attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => null,
    });
    if (!feature.available) throw new Error('Expected the installed visual feature');
    const sink: string[] = [];
    const reviewed: string[] = [];
    const decisions: boolean[] = [];
    const { Modal } = await import('@/modal');
    const review = vi.spyOn(Modal, 'confirm').mockImplementation(async (_title, _message, options) => {
        reviewed.push(options?.facts?.[2]?.value ?? '');
        return decisions.shift() ?? false;
    });
    let takeover: AbortController | null = null;
    const ports = {
        prepareAction: (call: string) => ({ readOnly: false, run: async () => {
            sink.push(call);
            if (call === 'body' && takeover) {
                takeover.abort();
                return { result: 'interrupted', permitsNextEffect: false };
            }
            return { result: call, permitsNextEffect: true };
        } }),
        async executeReviewedClick(operands: { payload: { reviewedClick: { field: { value: string } } } }) {
            sink.push(`send:${operands.payload.reviewedClick.field.value}`);
            return { result: 'sent', permitsNextEffect: true };
        },
        cancelUnstarted: () => 'cancelled',
    };
    const submit = (value: string) => ({ kind: 'submit', proposal: { locator: 'send', field: { locator: 'recipient', value } } }) as const;
    const steps = [{ kind: 'action', call: 'recipient:alice' }, { kind: 'action', call: 'body' }, submit('alice')] as const;
    try {
        const draft = feature.createOrderedWorkflow<string>(steps);
        decisions.push(false);
        await expect(draft.run(new AbortController().signal, ports)).resolves.toEqual(['recipient:alice', 'body', 'cancelled']);
        expect(draft.pending()).toEqual([submit('alice')]);

        decisions.push(true);
        await expect(draft.run(new AbortController().signal, ports, [{ kind: 'action', call: 'recipient:bob' }, submit('bob')]))
            .resolves.toEqual(['recipient:bob', 'sent']);
        expect(draft.pending()).toEqual([]);
        expect(sink).toEqual(['recipient:alice', 'body', 'recipient:bob', 'send:bob']);
        expect(reviewed).toEqual(['alice', 'bob']);

        sink.length = 0;
        takeover = new AbortController();
        const taken = feature.createOrderedWorkflow<string>(steps);
        await expect(taken.run(takeover.signal, ports)).resolves.toEqual(['recipient:alice', 'interrupted', 'cancelled']);
        expect(taken.pending()).toEqual([submit('alice')]);
        expect(reviewed).toEqual(['alice', 'bob']);

        takeover = null;
        decisions.push(true);
        await expect(taken.run(new AbortController().signal, ports)).resolves.toEqual(['sent']);
        expect(sink).toEqual(['recipient:alice', 'body', 'send:alice']);
        expect(review).toHaveBeenCalledTimes(3);
    } finally {
        review.mockRestore();
        attempt.abort();
    }
});

it.runIf(packagePresent)('releases mounted Run, Browser and region watch demand on unmount or Voice End', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    try {
        const feature = await preparation.visualFeature;
        if (!feature?.available) throw new Error('Expected the installed visual feature');
        preparation.adopt({ ...snapshot, sessionId: 'mounted-voice', status: 'connected' });
        const view = { key: 'tab', title: 'Draft', url: null, browserSessionId: 'browser', viewId: 'draft', navigationGeneration: 1 };
        const lifetime = new AbortController();
        feature.readVoiceBrowserPicker({
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
            machineId: 'remote', processingDestination: 'Local conversation',
            listViews: () => [view], readView: () => view,
        })?.disclose({ key: view.key, access: 'see' })?.share();
        const selection = feature.readVoiceVisualSelection(getVoiceSessionAttemptId());
        if (!selection) throw new Error('Expected a shared Browser tab');

        const publish = vi.fn();
        const release = vi.fn();
        const surface = new AbortController();
        const watch = feature.createVoiceWatch(publish, error => { throw error; }, surface.signal);
        const runWait = vi.fn((_operation: AbortSignal) => new Promise<never>(() => {}));
        watch.start(feature.createRunWatchSource(lifetime.signal, runWait));
        const browserWait = vi.fn((_selection: typeof selection, _operation: AbortSignal) => new Promise<never>(() => {}));
        watch.start(feature.createBrowserWatchSource(selection, browserWait));
        expect(runWait.mock.calls[0]?.[0].aborted).toBe(true);
        surface.abort();
        expect(browserWait.mock.calls[0]?.[1].aborted).toBe(true);
        expect(lifetime.signal.aborted).toBe(false);
        expect(selection.signal.aborted).toBe(false);
        watch.start(feature.createRegionWatchSource(lifetime.signal, new Uint8Array([0]), () => release));
        expect(release).not.toHaveBeenCalled();

        const remounted = feature.createVoiceWatch(publish, error => { throw error; }, new AbortController().signal);
        remounted.start(feature.createRegionWatchSource(lifetime.signal, new Uint8Array([0]), () => release));
        retireVoiceSessionAttempt(snapshot.adapterId, 'mounted-voice');
        expect(release).toHaveBeenCalledOnce();
        expect(lifetime.signal.aborted).toBe(false);
    } finally {
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('retires the admitted Code Mode operation with the mounted Voice attempt', async () => {
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, {
        accountScope: { serverId: 'home', accountId: 'requester' }, conversationScope: null,
    });
    try {
        const feature = await preparation.visualFeature;
        if (!feature?.available) throw new Error('Expected the installed visual feature');
        preparation.adopt({ ...snapshot, sessionId: 'mounted-voice', status: 'connected' });
        const surface = new AbortController();
        const args = { source: 'happier', tool: 'session.list', args: {} };
        let settle!: () => void;
        const broker = vi.fn(async (_operation: string, _input: unknown, signal: AbortSignal) => {
            await new Promise<void>(resolve => { settle = resolve; });
            return { ok: false, errorCode: signal.aborted ? 'tool_cancelled' : 'permission_denied' };
        });
        const result = feature.executeVoiceCodeModeOperation({ operation: 'call', input: args }, broker, surface.signal);
        retireVoiceSessionAttempt(snapshot.adapterId, 'mounted-voice');
        settle();
        expect(surface.signal.aborted).toBe(false);
        await expect(result).resolves.toEqual({ ok: false, errorCode: 'tool_cancelled' });
        await expect(feature.executeVoiceCodeModeOperation({ operation: 'call', input: args }, broker, surface.signal)).rejects.toMatchObject({
            name: 'AbortError',
        });
        expect(broker).toHaveBeenCalledOnce();
    } finally {
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('redirects Watch across mounted surfaces without letting the old surface stop the new one', async () => {
    const attempt = new AbortController();
    const feature = await registerVoiceVisualFeature({ attemptId: 'attempt', signal: attempt.signal, readAccountScope: () => null });
    if (!feature.available) throw new Error('Expected the installed visual feature');
    const runSurface = new AbortController();
    const regionSurface = new AbortController();
    const runStatus = vi.fn();
    const regionStatus = vi.fn();
    const run = feature.createVoiceWatch(runStatus, error => { throw error; }, runSurface.signal);
    const region = feature.createVoiceWatch(regionStatus, error => { throw error; }, regionSurface.signal);
    const wait = vi.fn((_operation: AbortSignal) => new Promise<never>(() => {}));
    const release = vi.fn();
    run.start(feature.createRunWatchSource(runSurface.signal, wait));
    region.start(feature.createRegionWatchSource(regionSurface.signal, new Uint8Array([0]), () => release));
    expect(wait.mock.calls[0]?.[0].aborted).toBe(true);
    expect(runStatus).toHaveBeenLastCalledWith({ kind: 'run', status: 'stopped' });
    run.stop();
    runSurface.abort();
    expect(release).not.toHaveBeenCalled();
    region.stop();
    expect(release).toHaveBeenCalledOnce();
});

it.runIf(packagePresent)('watches the held Computer region from live frames and keeps watching in Live Watch until Stop', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const attempt = new AbortController();
    const { getStorage } = await import('@/sync/domains/state/storage');
    const previous = getStorage().getState();
    try {
        const feature = await registerVoiceVisualFeature({ attemptId: 'region', signal: attempt.signal, readAccountScope: () => scope });
        if (!feature.available) throw new Error('Expected the installed visual feature');
        const binding = await feature.reviewComputerShare({
            source: { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'main' } },
            access: 'see', processingDestination: 'Local conversation',
        }, {
            sourceId: 'region-source', signal: attempt.signal,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        }).share();
        if (!('marks' in binding)) throw new Error('Expected the Computer selection');
        const picture = { id: 'held', image: { width: 2, height: 1, scale: 1 }, uri: 'data:image/png;base64,AQID' };
        binding.marks.present(picture);
        binding.marks.update(picture, 'person', [{ id: 'box', kind: 'rectangle', color: 'red', size: 'm', rect: { x: 0, y: 0, width: 1, height: 1 } }]);
        const pixel = (left: number, right: number) => ({ status: 'frame' as const, width: 2, height: 1, rgba: new Uint8Array([left, 0, 0, 255, right, 0, 0, 255]) });

        let deliver!: (frame: ReturnType<typeof pixel>) => void;
        const release = vi.fn();
        const frames = vi.fn((receive: typeof deliver) => { deliver = receive; return release; });
        const watch = feature.regionWatch;
        watch.start(binding, frames);
        expect(watch.read(binding)).toEqual({ kind: 'region', status: 'watching' });
        deliver(pixel(0, 0));
        deliver(pixel(0, 9));
        expect(watch.read(binding)).toEqual({ kind: 'region', status: 'watching' });
        deliver(pixel(9, 9));
        expect(watch.read(binding)).toEqual({ kind: 'region', status: 'changed' });
        expect(release).toHaveBeenCalledOnce();
        expect(frames).toHaveBeenCalledOnce();

        getStorage().setState({ settingsScope: scope, settings: { ...previous.settings, voice: { ...previous.settings.voice,
            visual: { ...previous.settings.voice.visual, observationMode: 'live_watch' } } } });
        watch.start(binding, frames);
        deliver(pixel(0, 0));
        deliver(pixel(5, 0));
        // Live Watch reports the change and keeps watching against the changed picture.
        expect(watch.read(binding)).toEqual({ kind: 'region', status: 'watching', changes: 1 });
        expect(frames).toHaveBeenCalledTimes(3);
        deliver(pixel(5, 0));
        expect(watch.read(binding)).toEqual({ kind: 'region', status: 'watching', changes: 1 });
        watch.stop(binding);
        expect(watch.read(binding)).toEqual({ kind: 'region', status: 'stopped' });
        expect(release).toHaveBeenCalledTimes(3);

        watch.start(binding, frames);
        binding.release();
        expect(watch.read(binding)).toMatchObject({ kind: 'region', status: 'unavailable' });
        expect(release).toHaveBeenCalledTimes(4);
    } finally {
        getStorage().setState({ settings: previous.settings, settingsScope: previous.settingsScope });
        attempt.abort();
    }
});
