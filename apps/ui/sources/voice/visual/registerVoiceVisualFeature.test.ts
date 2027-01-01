import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';

import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { RuntimeActionExecuteArgs } from '@happier-dev/protocol/actions/executor/types';
import type { ImageMarksOperationV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import type { VoiceVisualBrowserCall } from '@happier-dev/protocol/voice/voiceVisualFeatureContract';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import {
    beginVoiceSessionRuntimePreparation,
    getRegisteredVoiceVisualFeature,
    getVoiceSessionAttemptId,
    getVoiceSessionSnapshot,
    retireVoiceSessionAttempt,
    stopVoiceSessionSharedWork,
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

function heldComputerWatchSource(
    feature: Extract<Awaited<ReturnType<typeof registerVoiceVisualFeature>>, { available: true }>,
    signal: AbortSignal,
    release: () => void,
) {
    const marks = feature.createVoicePictureMarks(signal);
    marks.present({ id: 'held', image: { width: 1, height: 1, scale: 1 }, uri: 'data:image/png;base64,AQID' });
    const binding = {
        source: { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'main' } },
        access: 'see', processingDestination: 'Local conversation', sourceId: 'watch-test',
        accountScope: { serverId: 'home', accountId: 'requester' }, signal, marks, release() {},
    } as const;
    const source = feature.createComputerRegionWatchSource(binding, receive => {
        receive({ status: 'frame', width: 1, height: 1, rgba: new Uint8Array([0, 0, 0, 255]) });
        return release;
    });
    if (!source) throw new Error('Expected a held Computer picture');
    return source;
}

it('registers the optional visual feature during Voice preparation', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });

    try {
        expect(getVoiceSessionSnapshot().status).toBe('connecting');
        const registration = await preparation.visualFeature;
        if (!packagePresent) {
            expect(registration).toMatchObject(unavailable);
            // What Voice asks for still waits with the call.
            expect(registration?.waitingRequests.read()).toEqual([]);
            const readImage = vi.fn();
            await expect(prepareMountedVoiceVisualTurn(registration, {
                turnId: 'turn', text: 'Keep talking', accountScope: scope,
                source: { label: 'Picture', signal: new AbortController().signal, readImage },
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
        expect(registration).toMatchObject(unavailable);
        const prepare = vi.fn(() => 'ordinary turn');
        const readImage = vi.fn();
        expect(prepareMountedVoiceVisualTurn).toBeTypeOf('function');
        await expect(prepareMountedVoiceVisualTurn(registration, {
            turnId: 'turn', text: 'Keep talking', accountScope: { serverId: 'home', accountId: 'requester' },
            source: { label: 'Picture', signal: new AbortController().signal, readImage },
        }, { native: null, prepare })).resolves.toEqual({ status: 'sent', result: 'ordinary turn' });
        expect(prepare.mock.calls).toEqual([[]]);
        expect(readImage).not.toHaveBeenCalled();
        expect(invoke).not.toHaveBeenCalled();
    } finally {
        vi.doUnmock('../../../../../packages/voice-visual/src/index.ts');
        vi.unstubAllGlobals();
    }
});

it('withdraws a waiting question on full Stop without the visual module', async () => {
    if (packagePresent) vi.doMock('../../../../../packages/voice-visual/src/index.ts', () => {
        throw new Error('Optional module could not be loaded');
    });
    const scope = { serverId: 'home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    try {
        const registration = await preparation.visualFeature;
        expect(registration).toMatchObject(unavailable);
        if (!registration || registration.available) throw new Error('Expected the non-visual Voice registration');
        preparation.adopt({ ...snapshot, status: 'connected' });
        const decision = createDeferred<string>();
        const asked = await registration.waitingRequests.follow({
            actionId: 'settings.set', input: {}, cardKey: 'question',
            async run({ ask }) {
                ask('speech-question', scope, undefined, { title: 'Choose', body: 'Leave this open?', async decide(answer) {
                    decision.resolve(answer);
                    return { ok: true, result: { status: 'canceled' } };
                } });
                return { ok: true, result: { status: await decision.promise } };
            },
        });
        expect(asked).toMatchObject({ result: { artifactId: 'speech-question' } });

        await stopVoiceSessionSharedWork('stop');
        expect(registration.waitingRequests.read()).toEqual([]);
        await expect(decision.promise).resolves.toBe('cancel');
    } finally {
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
        if (packagePresent) vi.doUnmock('../../../../../packages/voice-visual/src/index.ts');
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
        .toMatchObject({ document: { image: { width: 1000, height: 1000 },
            marks: [{ id: 'question', rect: { x: 100, y: 167, width: 225, height: 233 } }] } });
    expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply',
        input: { ...input, operations: [{ kind: 'mark.add', mark: { ...voiceMark, from: { x: 700, y: 467 }, to: { x: 300, y: 333 } } }] } }))
        .toEqual({ status: 'replaced' });
    expect(admitted.marks.read()).toMatchObject({ person: { marks: [personMark] }, voice: { marks: [voiceMark] } });
    await expect(feature.executeComputerAction('computer.capture', {}, scope, dispatch, undefined, admitted, 'automatic')).resolves.toEqual(result);
    expect(dispatch).toHaveBeenCalledTimes(1);
    admitted.marks.update(picture, 'person', [personMark, {
        id: 'secret', kind: 'blur', rect: { x: 0, y: 0, width: 20, height: 20 }, size: 's',
    }]);
    await expect(feature.executeComputerAction('computer.query', {}, scope, dispatch))
        .resolves.toMatchObject({ ok: false, errorCode: 'access_denied' });
    expect(await feature.executeComputerAction('computer.capture', {}, scope, dispatch)).toEqual(result);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.read', input }))
        .toMatchObject({ status: 'unavailable' });
    const hiddenSource = feature.readHeldComputerObservation('Window');
    if (!hiddenSource) throw new Error('Expected the held observation to settle with a typed result');
    const prepareHiddenTurn = vi.fn();
    await expect(prepareMountedVoiceVisualTurn(feature, {
        turnId: 'hidden-question', text: 'What is visible?', accountScope: scope, source: hiddenSource,
    }, { native: 'Voice', prepare: prepareHiddenTurn })).resolves.toMatchObject({
        status: 'refused', code: 'observation_unavailable',
    });
    expect(prepareHiddenTurn).not.toHaveBeenCalled();
    expect(feature.recordComputerPoint(admitted, picture.id, { x: 8, y: 7 })).toBe(true);
    expect(admitted.marks.read()?.person.marks.at(-1)).toMatchObject({ kind: 'step', at: { x: 8, y: 7 } });
    expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.read', input: { ...input, scope: { ...scope, accountId: 'other' } } }))
        .toMatchObject({ status: 'unavailable' });
    admitted.marks.present({ ...picture, id: 'capture-b' });
    expect(feature.recordComputerPoint(admitted, picture.id, { x: 8, y: 7 })).toBe(false);
    expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: { ...input, reset: true } }))
        .toEqual({ status: 'reverted' });
    const seeOnly = await feature.reviewComputerShare({ ...proposal, access: 'see' },
        { sourceId: 'selected-source', accountLifetime, signal: mount.signal }).share();
    expect(seeOnly).toMatchObject({ access: 'see' });
    mount.abort();
    expect(feature.readComputerShare()).toBeNull();
    expect(admitted.marks.read()).toBeNull();
    expect(updates).toEqual([
        expect.stringMatching(/Computer window.*use.*computer.input/i),
        expect.stringMatching(/Computer window.*see.*computer.capture/i),
        expect.stringMatching(/Nothing is shared.*recording/),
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
            .resolves.toMatchObject({ ok: false, errorCode: 'share_use_required' });
        expect(dispatch).not.toHaveBeenCalled();
        await expect(feature.executeComputerAction('computer.query', {}, scope, dispatch)).resolves.toEqual(boundaryResult);
    } finally {
        attempt.abort();
    }
});

it.runIf(packagePresent)('takes a new picture once the Machine refused input against the marked one', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const attempt = new AbortController();
    try {
        const feature = await registerVoiceVisualFeature({ attemptId: 'after-hand-back', signal: attempt.signal, readAccountScope: () => scope });
        if (!feature.available) throw new Error('Expected the installed visual feature');
        const target = { kind: 'display', displayId: 'main' } as const;
        const binding = await feature.reviewComputerShare({ source: { machineId: 'remote', provider: 'cua', target }, access: 'use',
            processingDestination: 'Voice' }, { sourceId: 'machine-source', signal: attempt.signal,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } }).share();
        if (!('marks' in binding)) throw new Error('Expected a shared Computer source');
        const geometry = { captureWidth: 40, captureHeight: 30, nativeWidth: 40, nativeHeight: 30,
            originX: 0, originY: 0, scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 40, height: 30 } };
        let shot = 0;
        const capture = (purpose?: 'automatic') => feature.executeComputerAction('computer.capture', {}, scope, async () => ({ ok: true, result: {
            status: 'captured', sourceId: 'machine-source', provider: 'cua', target, geometry, captureId: `picture-${shot += 1}`,
            frame: { mimeType: 'image/png', base64: 'cGljdHVyZQ==' } } }), undefined, binding, purpose);
        await capture();
        binding.marks.update(binding.marks.read()!.picture, 'person', [
            { id: 'circle', kind: 'ellipse', color: 'red', size: 'm', rect: { x: 4, y: 5, width: 9, height: 7 } }]);
        // The picture with the person's marks stays while it still counts.
        expect(await capture('automatic')).toMatchObject({ result: { captureId: 'picture-1' } });
        // Control went to the person and back: the Machine takes no input until it was looked at again.
        await feature.executeComputerAction('computer.input', { captureId: 'picture-1' }, scope,
            async () => ({ ok: false, errorCode: 'observation_required', error: 'observation_required' }));
        expect(await capture()).toMatchObject({ result: { captureId: 'picture-2' } });
        expect(binding.marks.read()?.person.marks).toEqual([]);
    } finally {
        attempt.abort();
    }
});

it.runIf(packagePresent)('discards a pending Computer capture after Stop sharing', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const attempt = new AbortController();
    try {
        const feature = await registerVoiceVisualFeature({ attemptId: 'stop-capture', signal: attempt.signal, readAccountScope: () => scope });
        if (!feature.available) throw new Error('Expected the installed visual feature');
        const target = { kind: 'display', displayId: 'main' } as const;
        const share = await feature.reviewComputerShare({ source: { machineId: 'remote', provider: 'cua', target },
            access: 'use', processingDestination: 'Voice',
        }, { sourceId: 'source', signal: attempt.signal,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        }).share();
        if (!('marks' in share)) throw new Error('Expected the Computer selection');
        const response = createDeferred<ActionExecuteResult>();
        const dispatch = vi.fn(() => response.promise);
        const source = feature.readHeldComputerObservation('Window', async (binding, signal) =>
            (await feature.executeComputerAction('computer.capture', {}, scope, dispatch, signal, binding)).ok);
        if (!source) throw new Error('Expected the shared observation');
        const capture = source.readImage(attempt.signal);
        expect(dispatch).toHaveBeenCalledOnce();
        share.release();
        response.resolve({ ok: true, result: { status: 'captured', sourceId: share.sourceId, target, provider: 'cua', captureId: 'late',
            geometry: { captureWidth: 1, captureHeight: 1, nativeWidth: 1, nativeHeight: 1, scaleX: 1, scaleY: 1, originX: 0, originY: 0,
                crop: { x: 0, y: 0, width: 1, height: 1 } }, frame: { mimeType: 'image/png', base64: 'CQ==' },
        } });
        await expect(capture).resolves.toBeNull();
        expect(share.marks.read()).toBeNull();
        await expect(feature.executeComputerAction('computer.query', {}, scope, dispatch, undefined, share))
            .resolves.toMatchObject({ ok: false, errorCode: 'tool_cancelled' });
        await expect(feature.executeComputerAction('computer.input', {}, scope, dispatch, undefined, share))
            .resolves.toMatchObject({ ok: false, errorCode: 'tool_cancelled' });
        expect(dispatch).toHaveBeenCalledOnce();
    } finally { attempt.abort(); }
});

it.runIf(packagePresent)('takes a fresh automatic picture after Voice draws on the previous one', async () => {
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
        expect(feature.presentComputerCapture(binding, { ok: true, result: {
            ...(await dispatch()).result, captureId: 'previous-picture', frame: { mimeType: 'image/png', base64: 'CQ==' },
        } })).toMatchObject({ ok: true });
        dispatch.mockClear();
        expect(feature.executeComputerAnnotation({ actionId: 'media.annotation.apply', input: {
            scope, target: { kind: 'capture', captureRef: 'previous-picture' }, operations: [{
                kind: 'mark.add', mark: { id: 'arrow', kind: 'arrow', from: { x: 0, y: 0 },
                    to: { x: 1000, y: 1000 }, color: 'blue', size: 'm' },
            }],
        } })).toMatchObject({ status: 'replaced' });
        const source = feature.readHeldComputerObservation('Window', async (_held, signal) =>
            (await feature.executeComputerAction('computer.capture', {}, scope, dispatch, signal)).ok);
        expect(source).not.toBeNull();
        if (!source) return;
        const turn = { turnId: 'turn', text: 'What is this?', accountScope: scope, source };
        const prepare = vi.fn(() => 'accepted');
        const ports = { native: 'Local conversation', prepare };
        expect(dispatch).not.toHaveBeenCalled();
        await expect(prepareMountedVoiceVisualTurn(feature, turn, ports)).resolves.toEqual({ status: 'sent', result: 'accepted' });
        expect(dispatch).toHaveBeenCalledOnce();
        expect(prepare.mock.calls).toHaveLength(1);
        expect(prepare).toHaveBeenCalledWith(
            expect.objectContaining({ parts: [{ kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([10]), captureId: 'new-picture' }] }),
            expect.anything(),
        );
    } finally {
        attempt.abort();
    }
});

it.runIf(packagePresent).each(['before', 'after'] as const)('handles the next question when Voice draws %s Done', async (when) => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const attempt = new AbortController();
    try {
        const feature = await registerVoiceVisualFeature({ attemptId: 'drawn-question', signal: attempt.signal, readAccountScope: () => scope });
        if (!feature.available) throw new Error('Expected the installed visual feature');
        const binding = await feature.reviewComputerShare({
            source: { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'main' } }, access: 'see', processingDestination: 'Voice',
        }, { sourceId: 'drawn-source', signal: attempt.signal,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        }).share();
        if (!('marks' in binding)) throw new Error('Expected the Computer selection');
        let taken = 0;
        const dispatch = vi.fn(async () => ({ ok: true as const, result: {
            status: 'captured', captureId: `picture-${taken += 1}`, sourceId: binding.sourceId, provider: binding.source.provider, target: binding.source.target,
            geometry: { captureWidth: 40, captureHeight: 30, nativeWidth: 40, nativeHeight: 30, originX: 0, originY: 0,
                scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 40, height: 30 } },
            frame: { mimeType: 'image/png', base64: 'CQ==' },
        } }));
        const ask = async () => {
            const source = feature.readHeldComputerObservation('Window', async (held, signal) =>
                (await feature.executeComputerAction('computer.capture', {}, scope, dispatch, signal, held, 'automatic')).ok,
            false, undefined, undefined, true);
            const image = await source?.readImage(attempt.signal);
            if (!image || !('captureId' in image) || !image.captureId) throw new Error('Expected the observed capture');
            source?.didSendImage?.();
            return image.captureId;
        };
        const arrow = (id: string) => ({ id, kind: 'arrow', from: { x: 0, y: 0 }, to: { x: 20, y: 20 }, color: 'blue', size: 'm' }) as const;

        expect(await ask()).toBe('picture-1');
        const drawn = binding.marks.read()!.picture;
        binding.marks.setPersonDrawing(true);
        binding.marks.update(drawn, 'person', [arrow('person-arrow')]);
        const apply = (captureRef: string, operation: ImageMarksOperationV1) => feature.executeComputerAnnotation({
            actionId: 'media.annotation.apply', input: { scope, target: { kind: 'capture', captureRef }, operations: [operation] },
        });
        const voiceArrow = { ...arrow('voice-arrow'), to: { x: 500, y: 500 } };
        if (when === 'before') {
            const answerPicture = await ask();
            expect(answerPicture).toBe('picture-1');
            expect(await ask()).toBe('picture-1'); // The person is still drawing.
            expect(apply(answerPicture, { kind: 'mark.add', mark: voiceArrow })).toMatchObject({ status: 'replaced' });
            binding.marks.setPersonDrawing(false);
        } else {
            expect(apply(drawn.id, { kind: 'mark.add', mark: arrow('prior-arrow') })).toMatchObject({ status: 'replaced' });
            binding.marks.setPersonDrawing(false);
            const answerPicture = await ask();
            expect(answerPicture).toBe('picture-1');
            expect(apply(answerPicture, { kind: 'mark.add', mark: voiceArrow })).toMatchObject({ status: 'replaced' });
            const movePicture = await ask();
            expect(apply(movePicture, {
                kind: 'mark.update', mark: { ...voiceArrow, to: { x: 750, y: 500 } },
            })).toMatchObject({ status: 'replaced' });
            expect(binding.marks.read()).toMatchObject({
                picture: { id: 'picture-1' }, voice: { marks: [{ id: 'prior-arrow' }, { id: voiceArrow.id, to: { x: 30, y: 15 } }] },
            });
            expect(dispatch).toHaveBeenCalledTimes(1);
            expect(apply(await ask(), { kind: 'mark.remove', id: voiceArrow.id })).toMatchObject({ status: 'replaced' });
            expect(binding.marks.read()?.voice.marks).toMatchObject([{ id: 'prior-arrow' }]);
        }
        expect(await ask()).toBe('picture-2');
        expect(dispatch).toHaveBeenCalledTimes(2);
        expect(binding.marks.read()?.person.marks).toEqual([]);
        // "Send that to Willow" is a later question and still means the drawing.
        expect(binding.marks.readChosen()).toMatchObject({ picture: { id: 'picture-1' }, person: { marks: [{ id: 'person-arrow' }] } });

        // Covered pixels never give way to the live window.
        const live = binding.marks.read()!.picture;
        binding.marks.update(live, 'person', [{ id: 'cover', kind: 'blur', rect: { x: 0, y: 0, width: 10, height: 10 }, size: 's' }]);
        dispatch.mockClear();
        for (const _question of ['first', 'second']) {
            const covered = feature.readHeldComputerObservation('Window', async () => { throw new Error('Took live pixels'); },
                false, undefined, undefined, true);
            expect(covered).not.toBeNull();
            // This environment has no canvas, so the pixels themselves are not drawn here.
            await covered?.readImage(attempt.signal).catch(() => null);
            covered?.didSendImage?.();
        }
        await feature.executeComputerAction('computer.capture', {}, scope, dispatch, undefined, binding, 'automatic');
        expect(dispatch).not.toHaveBeenCalled();
    } finally { attempt.abort(); }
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
            expect(feature).toMatchObject(unavailable);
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
        const shared = feature.readVoiceVisualSelection(getVoiceSessionAttemptId());
        const call = (input: Omit<VoiceVisualBrowserCall, 'selection'>) =>
            feature.executeBrowserAction({ ...input, selection: shared }, async (actionId, request, context) => {
                const result = await dispatch({ actionId, input: request, context });
                expect(result).toBe(denial);
                return denial;
            });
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
        watch.start(heldComputerWatchSource(feature, selection.signal, release));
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


it.runIf(packagePresent)('keeps the visual helper on the admitted Home and carries media separately from text', async () => {
    const scope = { serverId: 'background-home', accountId: 'requester' };
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    try {
        const feature = await preparation.visualFeature;
        if (!feature?.available) throw new Error('Expected the installed visual feature');
        preparation.adopt({ ...snapshot, sessionId: 'mounted-voice', status: 'connected' });
        const source = new AbortController();
        const image = { kind: 'image', mimeType: 'image/png', bytes: new Uint8Array([9]), captureId: 'picture' } as const;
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
        expect(describeImage).toHaveBeenCalledWith(image, expect.any(AbortSignal));
        expect(prepare).toHaveBeenCalledWith({ turnId: 'turn', text: 'What is this?', parts: [
            audio, { kind: 'image_description', text: 'A selected field' },
        ] }, expect.any(AbortSignal));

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
    const describeImage = vi.fn();
    try {
        expect(prepareMountedVoiceVisualTurn).toBeTypeOf('function');
        await expect(prepareMountedVoiceVisualTurn(feature, {
            accountScope, turnId: 'turn', text: 'Explain what I marked',
            source: { label: 'Current frame', signal: attempt.signal, readImage },
            helper: { accountScope, destination: 'Unused helper', describeImage },
        }, { native: 'Mounted multimodal provider', prepare })).resolves.toEqual({ status: 'sent', result: 'prepared' });
        expect(prepare).toHaveBeenCalledWith({ turnId: 'turn', text: 'Explain what I marked', parts: [frame] }, expect.any(AbortSignal));
        expect(describeImage).not.toHaveBeenCalled();
    } finally {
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
        const regionSource = heldComputerWatchSource(feature, lifetime.signal, release);
        watch.start(regionSource);
        expect(release).not.toHaveBeenCalled();

        const remounted = feature.createVoiceWatch(publish, error => { throw error; }, new AbortController().signal);
        remounted.start(regionSource);
        retireVoiceSessionAttempt(snapshot.adapterId, 'mounted-voice');
        expect(release).toHaveBeenCalledOnce();
        expect(lifetime.signal.aborted).toBe(false);
    } finally {
        preparation.dispose();
        const { resetVoiceSessionStoreForTests } = await import('../session/voiceSessionStore');
        resetVoiceSessionStoreForTests();
    }
});

it.runIf(packagePresent)('keeps a Run and a Computer region watch active independently', async () => {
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
    region.start(heldComputerWatchSource(feature, regionSurface.signal, release));
    expect(wait.mock.calls[0]?.[0].aborted).toBe(false);
    expect(runStatus).toHaveBeenLastCalledWith({ kind: 'run', status: 'watching' });

    run.stop();
    runSurface.abort();
    expect(wait.mock.calls[0]?.[0].aborted).toBe(true);
    expect(runStatus).toHaveBeenLastCalledWith({ kind: 'run', status: 'stopped' });
    expect(regionStatus).toHaveBeenLastCalledWith({ kind: 'region', status: 'watching' });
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
        const frames = vi.fn<Parameters<typeof feature.regionWatch.start>[1]>((receive, _signal, selectRegion) => {
            deliver = frame => {
                const { x, width, height } = selectRegion(frame);
                // These test pictures have one row. The decoder returns only the selected pixels in that row.
                receive({ status: 'frame', width, height, rgba: frame.rgba.subarray(x * 4, (x + width) * 4) });
            };
            return release;
        });
        const watch = feature.regionWatch;
        watch.start(binding, frames);
        expect(watch.read(binding)).toBeNull();
        deliver(pixel(0, 0));
        deliver(pixel(0, 9));
        expect(watch.read(binding)).toEqual({ kind: 'region', area: 'marked_region', status: 'watching' });
        deliver(pixel(9, 9));
        expect(watch.read(binding)).toEqual({ kind: 'region', area: 'marked_region', status: 'changed' });
        expect(release).toHaveBeenCalledOnce();
        expect(frames).toHaveBeenCalledOnce();

        const chooseObservation = (observationMode: typeof previous.settings.voice.visual.observationMode) =>
            getStorage().setState({ settingsScope: scope, settings: { ...previous.settings, voice: { ...previous.settings.voice,
                visual: { ...previous.settings.voice.visual, observationMode } } } });
        binding.marks.present(null);
        binding.marks.present(picture);
        for (const mode of ['auto', 'turn_snapshot'] as const) {
            chooseObservation(mode);
            expect(feature.readSharedObservation('Held picture')).not.toBeNull();
        }
        chooseObservation('live_watch');
        expect(feature.readSharedObservation('Held picture')).toBeNull();
        expect(frames).toHaveBeenCalledOnce();
        binding.marks.update(picture, 'person', [{ id: 'box', kind: 'rectangle', color: 'red', size: 'm', rect: { x: 0, y: 0, width: 1, height: 1 } }]);
        expect(feature.readSharedObservation('Held picture')).not.toBeNull();
        watch.start(binding, frames);
        deliver(pixel(0, 0));
        binding.marks.present(null);
        deliver(pixel(5, 0));
        // Live Watch reports the change and keeps watching against the changed picture.
        expect(watch.read(binding)).toEqual({ kind: 'region', area: 'marked_region', status: 'watching', changes: 1 });
        expect(frames).toHaveBeenCalledTimes(2);
        deliver(pixel(5, 0));
        expect(watch.read(binding)).toEqual({ kind: 'region', area: 'marked_region', status: 'watching', changes: 1 });
        feature.stopWatching(binding);
        expect(watch.read(binding)).toEqual({ kind: 'region', area: 'marked_region', status: 'stopped' });
        expect(release).toHaveBeenCalledTimes(2);

        binding.marks.present(picture);
        // Live Watch sends only what the person marked, for a typed turn as for a spoken one.
        expect(feature.readSharedObservation('Held picture')).toBeNull();
        watch.start(binding, frames);
        binding.release();
        expect(watch.read(binding)).toMatchObject({ kind: 'region', status: 'unavailable' });
        expect(release).toHaveBeenCalledTimes(3);
    } finally {
        getStorage().setState({ settings: previous.settings, settingsScope: previous.settingsScope });
        attempt.abort();
    }
});

it.runIf(packagePresent)('ends the watch on the shared picture with Stop sharing, but keeps watching a Run until Stop watching', async () => {
    const scope = { serverId: 'home', accountId: 'requester' };
    const attempt = new AbortController();
    const feature = await registerVoiceVisualFeature({ attemptId: 'stops', signal: attempt.signal, readAccountScope: () => scope });
    if (!feature.available) throw new Error('Expected the installed visual feature');
    const share = async () => {
        const binding = await feature.reviewComputerShare({
            source: { machineId: 'remote', provider: 'cua', target: { kind: 'display', displayId: 'main' } },
            access: 'see', processingDestination: 'Local conversation',
        }, {
            sourceId: 'stops-source', signal: attempt.signal,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        }).share();
        if (!('marks' in binding)) throw new Error('Expected the Computer selection');
        return binding;
    };
    try {
        const binding = await share();
        binding.marks.present({ id: 'held', image: { width: 2, height: 1, scale: 1 }, uri: 'data:image/png;base64,AQID' });
        const started = feature.regionWatch.start(binding, () => () => {});
        expect(feature.regionWatch.read(binding)).toBeNull();
        feature.stopSharing();
        expect(await started).toBe('tool_cancelled');
        // The person ended it, so there is no result to announce.
        expect(feature.regionWatch.read(binding)).toEqual({ kind: 'region', area: 'whole_picture', status: 'stopped' });

        await share();
        feature.runWatch.start('run', () => new Promise(() => {}));
        feature.stopSharing();
        expect(feature.readComputerShare()).toBeNull();
        expect(feature.runWatch.read('run')).toEqual({ kind: 'run', status: 'watching' });
        feature.stopWatching();
        expect(feature.runWatch.read('run')).toEqual({ kind: 'run', status: 'stopped' });
    } finally {
        attempt.abort();
    }
});
