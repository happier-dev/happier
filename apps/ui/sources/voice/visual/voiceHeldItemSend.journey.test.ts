/// <reference lib="dom" />
// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { COMPUTER_RECORDING_ACTION_IDS_V1 as recordingIds, type ComputerRecordingActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/computer';
import { ApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ComputerRecordingCapturePreparedV1Schema } from '@happier-dev/protocol/computer/recording';
import { DaemonComputerActionExecuteRequestV1Schema } from '@happier-dev/protocol/computer/v1';
import { PreparedTransferRpcRequestV1Schema } from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { decodeVoiceAssistantActions } from '@happier-dev/protocol/voice/actions';

import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';

const upload = vi.hoisted(() => vi.fn());
// The file transfer to the Session's Machine is the network boundary; admission and drafts above it stay real.
vi.mock('@/sync/domains/transfers/ops/uploadSessionAttachment', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/domains/transfers/ops/uploadSessionAttachment')>(),
    sessionAttachmentsUploadFile: upload,
}));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { admitVoiceVisualTurn, createVoiceToolHandlers } = await import('../tools/handlers');
const { beginVoiceSessionRuntimePreparation, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } = await import('../session/voiceSessionStore');
const { createVoiceSpokenDecisionLedger, registerActiveVoiceDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
const { storage } = await import('@/sync/domains/state/storage');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { resolvePortableServerIdentityForRoutingId } = await import('@/sync/domains/server/resolvePortableServerIdentityForRoutingId');
const { writeExistingSessionDraft, getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { readSessionAttachmentDrafts, resolveSessionAttachmentDraftScope } = await import('@/components/sessions/attachments/sessionAttachmentDraftStore');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const rpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const { t } = await import('@/text');
const { Platform } = await import('react-native');
const initial = storage.getState();
const visualPackage = [join(process.cwd(), '../../packages/voice-visual'), join(process.cwd(), 'packages/voice-visual')].some(existsSync);

const OPEN = 'open-session', DRAFTED = 'drafted-session', TARGET = 'target-session';
const SOURCE_MACHINE = 'source-machine', TARGET_MACHINE = 'target-machine';

async function startCall() {
    const { createComputerRecording } = await import('../../../../cli/src/daemon/computer/recording');
    const { createComputerCaptureSource } = await import('../../../../cli/src/daemon/computer/source');
    const { createMachineLiveStreamCaptureRegistry } = await import('../../../../cli/src/daemon/peer/mediation/stream/captureRegistry');
    const { createDirectTransferServerLifecycle } = await import('../../../../cli/src/machines/transfer/directTransferServerLifecycle');
    const { mp4HeaderFixture } = await import('../../../../cli/src/daemon/recording/h264Encoder.testkit');
    const accountId = 'alice';
    const serverId = await home.addHome({ name: 'Held', serverUrl: 'https://voice-held.test', serverIdentityId: 'srv_voice_held', accountId, currentAccount: true });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
    const defaults = createRootLayoutFeaturesResponse();
    const features = createRootLayoutFeaturesResponse({ features: {
        machines: { transfer: { ...defaults.features.machines.transfer, enabled: true } },
        encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: true } },
    } });
    home.answer(serverId, '/v1/features', { body: features });
    home.answer(serverId, '/v1/features/authenticated', { body: features });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    storage.setState({ profileScope: scope });

    const metadata = { path: '/work', host: 'target', machineId: TARGET_MACHINE };
    const sessions = Object.fromEntries([OPEN, DRAFTED, TARGET].map(id => [id, createSessionFixture({ id, serverId, active: true, metadata })]));
    const sourceMachine = createMachineFixture({ id: SOURCE_MACHINE, kind: 'persistent', daemonState: { transfer: {
        supported: { import: true, export: true },
        listenerClasses: { loopback_http: { enabled: true, configured: true, active: false },
            tailscale_serve_https: { enabled: false, configured: false, active: false } },
        lifecycle: { mode: 'lazy_idle_shutdown', version: 1 },
    } } });
    storage.setState(state => ({ ...state, sessions: { ...state.sessions, ...sessions },
        machines: { [SOURCE_MACHINE]: sourceMachine },
        machineListByServerId: { ...state.machineListByServerId, [serverId]: [sourceMachine] } }));
    for (const id of [OPEN, DRAFTED, TARGET]) {
        const session = createPlainSessionCurrentProjectionRecordFixture({ id, active: true, metadata });
        for (const query of ['', '?accessProjectionVersion=1']) home.answer(serverId, `/v2/sessions/${id}${query}`, { body: { session } });
    }

    const directory = await mkdtemp(join(tmpdir(), 'happier-voice-held-'));
    const transfers = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const registry = createMachineLiveStreamCaptureRegistry();
    const source = createComputerCaptureSource({ sourceIdentity: { kind: 'machine-person', personId: accountId },
        target: { kind: 'window', displayId: ':0', pid: 10, windowId: 20 } });
    registry.register({ sourceId: source.sourceId, streamFamily: 'screen', computer: source,
        capabilities: { v: 1, sourceId: source.sourceId, sourceKind: 'screen', supportedCodecs: ['image.frame.v1'],
            inputMode: 'shared', sidebands: [], health: { status: 'available' } },
        adapter: { async start({ streamId, offerFrame, nowMs }) {
            offerFrame({ v: 1, streamId, sequence: 1, timestampMs: nowMs(), payloadKind: 'image_keyframe',
                payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3 });
            return { ok: true, session: { stop() {} } };
        } } });
    let clips = 0;
    const recorder = createComputerRecording({ machineId: SOURCE_MACHINE, registry, options: {
        workingDirectory: directory, readTransferLifecycle: () => transfers,
        encoderFactory: Object.assign(async () => ({
            appendFrame() {},
            async finish() {
                const path = join(directory, `encoded-${++clips}.mp4`);
                await writeFile(path, mp4HeaderFixture);
                return { source: { kind: 'local-file' as const, path, mimeType: 'video/mp4' as const },
                    byteSize: mp4HeaderFixture.length, cleanup: () => rm(path, { force: true }) };
            },
            async discard() {},
        }), { resolveOutputMimeType: async () => 'video/mp4' as const }),
    } });
    let transferId = '';
    const homeId = resolvePortableServerIdentityForRoutingId(serverId)!;
    // The network hop only: the source Machine's real recorder answers, and the caller reads its real prepared transfer.
    const carrier = vi.spyOn(rpc, 'machineRpcWithServerScope').mockImplementation(async request => {
        if (request.method !== RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE) {
            return await transfers.requestPreparedTransfer(PreparedTransferRpcRequestV1Schema.parse(request.payload), { homeId, grantId: transferId, accountId });
        }
        const { actionId, input } = DaemonComputerActionExecuteRequestV1Schema.parse(request.payload);
        const result = await recorder.dispatch(actionId as ComputerRecordingActionIdV1, input, source.sourceIdentity, undefined,
            { surface: 'ui', authority: 'present_user' }, accountId);
        const prepared = ComputerRecordingCapturePreparedV1Schema.safeParse(result);
        if (prepared.success) transferId = prepared.data.prepared.transferId;
        return { protocolVersion: 1, result };
    });

    const machine = { operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { sessionMessageReply: { protocolVersions: [1] } } };
    const shared = { machine, tokenEpoch: 0, requesterInvocation: 'optional' as const };
    await answerExternalActionAccountForHome(home, serverId, { ...shared, machineId: SOURCE_MACHINE,
        additionalMachines: [{ machineId: TARGET_MACHINE }], actionId: recordingIds.start,
        execute: input => recorder.start(COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS[recordingIds.start].parse(input), source, undefined, accountId) });
    await answerExternalActionAccountForHome(home, serverId, { ...shared, machineId: SOURCE_MACHINE,
        additionalMachines: [{ machineId: TARGET_MACHINE }], actionId: 'computer.target.get',
        execute: () => ({ selectedTarget: source.target, sourceId: source.sourceId, consentGranted: true,
            approvalDisplay: { machineDisplayName: 'Laptop', requiresTargetSelection: false } }) });
    const received: Record<string, any>[] = []; // The JSON the Session's Machine receives.
    for (const actionId of ['action.spec.get', 'session.message.send'] as const) {
        await answerExternalActionAccountForHome(home, serverId, { ...shared, machineId: TARGET_MACHINE,
            additionalMachines: [{ machineId: SOURCE_MACHINE }], actionId,
            execute(input, { requestId }) {
                if (actionId === 'action.spec.get') return { actionSpec: actionSpecToActionDefinitionV1(
                    getActionSpec('session.message.send'), { surface: 'agent', includeOutputSchema: true }) };
                const message = input as Record<string, any>;
                received.push(message);
                return { status: 'replied', localId: requestId, outcome: { kind: 'answer', text: 'It is the Save button.',
                    messageRef: { kind: 'session', session: { serverId, sessionId: message.sessionId }, messageId: 'answer-1' } } };
            } });
    }

    const snapshot = { adapterId: 'local_conversation', sessionId: 'held', status: 'connecting', mode: 'idle', canStop: true } as const;
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    const feature = await preparation.visualFeature;
    if (!feature?.available) throw new Error('Expected the installed visual feature');
    preparation.adopt({ ...snapshot, status: 'connected' });
    const viewer = new AbortController();
    const share = await feature.reviewComputerShare({ access: 'see', processingDestination: 'Voice',
        source: { machineId: SOURCE_MACHINE, target: source.target, provider: 'cua' } },
    { sourceId: source.sourceId, signal: viewer.signal,
        accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } }).share();
    if (!('marks' in share)) throw new Error('Expected a Computer share');

    // Recording asks by default; this person allowed it, so only the send is reviewed here.
    await home.setActionPolicy(serverId, recordingIds.start, 'voice', 'allowed');
    writeExistingSessionDraft({ scope, sessionId: DRAFTED, patch: { text: 'Unsent words' } });
    const ledger = createVoiceSpokenDecisionLedger();
    const unregister = registerActiveVoiceDecisionLedger(ledger);
    const spoken: string[] = []; // What the host says aloud, outside the model's reply.
    const handlers = createVoiceToolHandlers({ playHostText: async ({ text }) => { spoken.push(text); return { status: 'completed' }; }, resolveSessionId: () => OPEN, currentServerId: serverId,
        currentSessionAddress: { serverId, sessionId: OPEN }, decisionLedger: ledger });
    let turn = 0, effect = 0;
    /** The model's tool call, decoded and run as the call admits it. */
    const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, any>> => { // Untyped tool-result JSON.
        const decoded = decodeVoiceAssistantActions([{ t: name, args }]);
        const action = decoded.actions[0];
        if (!action) throw new Error(`The tool call was not admitted: ${JSON.stringify(decoded.failure)}`);
        return JSON.parse(await handlers[action.t]!(action.args,
            { serverId, personTurnSeq: turn, turnOrigin: 'person', effectId: `effect-${++effect}` }));
    };
    const personSpeaks = async () => { turn = ledger.beginPersonTurn(); await admitVoiceVisualTurn(ledger, turn, scope); };
    await personSpeaks();
    return {
        scope, serverId, share, received, spoken, clip: new Uint8Array(mp4HeaderFixture), personSpeaks,
        async record(): Promise<string> {
            const started = await call('action_execute', { actionId: recordingIds.start, input: {} });
            const recordingId = (started.recording ?? started.result?.recording)?.recordingId;
            if (!recordingId) throw new Error(`Expected a started recording: ${JSON.stringify(started)}`);
            expect(feature.readComputerRecording()?.recording.recordingId).toBe(recordingId);
            const stopped = await recorder.dispatch(recordingIds.stop, { machineId: SOURCE_MACHINE, sourceId: source.sourceId, recordingId },
                source.sourceIdentity, undefined, { surface: 'ui', authority: 'present_user' }, accountId);
            expect(stopped).toMatchObject({ status: 'finalized' });
            return recordingId;
        },
        send: (heldItem: unknown) => call('sendSessionMessage', { sessionId: TARGET, message: 'What is this?', reply: 'wait', heldItem }),
        drafts: () => ({ text: getSessionDraftSnapshot(scope, { kind: 'session', sessionId: DRAFTED })?.document.composer.text.value,
            files: [OPEN, DRAFTED, TARGET].flatMap(sessionId => readSessionAttachmentDrafts(resolveSessionAttachmentDraftScope({ ...scope, sessionId }))) }),
        async end() {
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false });
            unregister();
            viewer.abort();
            carrier.mockRestore();
            await recorder.service.dispose();
            await transfers.stop();
            await rm(directory, { recursive: true, force: true });
        },
    };
}

describe.runIf(visualPackage)('Voice sends what the person shares to a Session', () => {
    let held: Awaited<ReturnType<typeof startCall>>;
    beforeEach(async () => {
        await home.reset();
        vi.spyOn(Platform, 'OS', 'get').mockReturnValue('web');
        upload.mockReset();
        upload.mockImplementation(async (request: { sessionId: string; file: { bytes: Uint8Array } }) => ({ success: true,
            path: `.happier/uploads/${request.sessionId}/file`, sizeBytes: request.file.bytes.length, sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1, sessionId: request.sessionId, id: 'uploaded-1' } }));
        held = await startCall();
    });
    afterEach(async () => {
        await held.end();
        resetVoiceSessionStoreForTests();
        storage.setState(initial, true);
        vi.unstubAllGlobals();
        await home.reset();
    });

    function expectOneMessage(file: Record<string, unknown>) {
        expect(upload).toHaveBeenCalledTimes(1);
        expect(upload.mock.calls[0]![0]).toMatchObject({ sessionId: TARGET, file });
        expect(held.received).toHaveLength(1);
        expect(held.received[0]).toMatchObject({ sessionId: TARGET, message: 'What is this?', reply: 'wait',
            structuredInput: { sessionAttachments: [{ sessionId: TARGET, id: 'uploaded-1' }] } });
        expect(held.drafts()).toEqual({ text: 'Unsent words', files: [] });
    }

    it('sends the finished recording with the words and brings the answer back', async () => {
        const recordingId = await held.record();
        const answer = await held.send({ kind: 'recording', recordingId });
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, status: 'replied',
            outcome: { text: 'It is the Save button.', messageRef: { session: { sessionId: TARGET } } } });
        expectOneMessage({ kind: 'memory', bytes: held.clip, name: 'Computer recording.mp4', mimeType: 'video/mp4' });
    });

    it('sends the marked picture with covers and marks drawn in, and brings the answer back', async () => {
        const canvas = installImageAnnotationCanvasBoundary();
        held.share.marks.present({ id: 'still', image: { width: 40, height: 30, scale: 1 }, uri: 'data:image/png;base64,AQID' });
        held.share.marks.update(held.share.marks.read()!.picture, 'person', [
            { id: 'cover', kind: 'blur', rect: { x: 1, y: 1, width: 8, height: 8 }, size: 's' },
            { id: 'box', kind: 'rectangle', rect: { x: 10, y: 10, width: 8, height: 8 }, color: 'red', size: 's' },
        ] as Parameters<typeof held.share.marks.update>[2]);
        const answer = await held.send({ kind: 'picture' });
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, status: 'replied', outcome: { text: 'It is the Save button.' } });
        // The one encoded picture is the file: the frame, then the person's box, then the opaque cover.
        expect(canvas.encodeCount()).toBe(1);
        expect(canvas.events).toEqual(['drawImage', 'vectorStroke', 'opaqueFill']);
        expectOneMessage({ kind: 'memory', bytes: new Uint8Array([9, 8, 7]), mimeType: 'image/png' });
    });

    it.each([{ kind: 'picture' }, { kind: 'recording', recordingId: 'never-recorded' }])('refuses when the call holds no such item: %j', async heldItem => {
        expect(await held.send(heldItem)).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(upload).not.toHaveBeenCalled();
        expect(held.received).toEqual([]);
    });

    it.each([{ replaced: false }, { replaced: true }])('names the recording in the approval and sends only that one, replaced meanwhile: $replaced', async ({ replaced }) => {
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'ask');
        const recordingId = await held.record();
        const sending = held.send({ kind: 'recording', recordingId });
        const artifacts = home.artifacts(held.serverId);
        await vi.waitFor(() => expect(artifacts.list()).toHaveLength(1));
        const artifactId = artifacts.list()[0]!.id;
        const request = ApprovalRequestSchema.parse(JSON.parse(artifacts.readPlainBody(artifactId)!));
        expect(request).toMatchObject({ status: 'open', approval: { flow: 'blocking' }, preview: { summary: 'Computer recording.mp4' } });
        expect(JSON.stringify(request)).toContain(TARGET);
        expect(upload).not.toHaveBeenCalled();
        // The call waits on the card, so the person hears that it needs a tap.
        await vi.waitFor(() => expect(held.spoken).toEqual([t('voiceSurface.approvalTapRequired')]));
        if (replaced) await held.record();
        await createDefaultActionExecutor().execute('approval.request.decide', { artifactId, decision: 'approve' },
            { surface: 'ui', authority: 'present_user', serverId: held.serverId });
        const answer = await sending;
        if (!replaced) {
            expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, status: 'replied', outcome: { text: 'It is the Save button.' } });
            return expectOneMessage({ kind: 'memory', bytes: held.clip, name: 'Computer recording.mp4', mimeType: 'video/mp4' });
        }
        expect(answer).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
        expect(upload).not.toHaveBeenCalled();
        expect(held.received).toEqual([]);
    });
});
