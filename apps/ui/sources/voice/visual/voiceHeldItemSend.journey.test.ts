/// <reference lib="dom" />
// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { readVoiceHostText } from '@/voice/session/types';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { COMPUTER_CAPTURE_ACTION_ID, COMPUTER_INPUT_ACTION_ID, COMPUTER_RECORDING_ACTION_IDS_V1 as recordingIds, type ComputerRecordingActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/computer';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { ComputerRecordingCapturePreparedV1Schema } from '@happier-dev/protocol/computer/recording';
import { DaemonComputerActionExecuteRequestV1Schema, type ComputerProviderIdV1 } from '@happier-dev/protocol/computer/v1';
import { PreparedTransferRpcRequestV1Schema } from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createRpcCallError, RpcError } from '@happier-dev/protocol/rpcErrors';
import { SessionAttachmentHandleV1Schema } from '@happier-dev/protocol/transfers/sessions/sessionAttachmentHandleV1';
import { DELIVERY_MUTE_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import { HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1 } from '@happier-dev/protocol/runtime/input/structuredInputV1';
import { decodeVoiceAssistantActions } from '@happier-dev/protocol/voice/actions';
import type { VoiceRealtimeJsonValue, VoiceRealtimeToolResultV1 } from '@happier-dev/protocol/voice/realtime/events';
import type { VoiceRealtimeCanonicalEvent } from '@happier-dev/plugin-sdk/voice/client';
import type { RpcHandler } from '../../../../cli/src/api/rpc/types';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { isRunningComputerRecording } from '@/sync/domains/computer/computerRecording';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createSessionPendingHttpBoundary } from '@/dev/testkit/harness/sessionPendingHttpBoundary';
import { configureConnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';

const upload = vi.hoisted(() => vi.fn());
// The file transfer to the Session's Machine is the network boundary; admission and drafts above it stay real.
vi.mock('@/sync/domains/transfers/ops/uploadSessionAttachment', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/domains/transfers/ops/uploadSessionAttachment')>(),
    sessionAttachmentsUploadFile: upload,
}));

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { admitVoiceVisualTurn, createVoiceToolHandlers, finishVoiceVisualTurn } = await import('../tools/handlers');
const { beginVoiceSessionRuntimePreparation, getVoiceSessionSnapshot, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } = await import('../session/voiceSessionStore');
const { createVoiceSpokenDecisionLedger, registerActiveVoiceDecisionLedger } = await import('@/sync/ops/actions/voiceActionApprovalAuthority');
const { storage } = await import('@/sync/domains/state/storage');
const { createVoiceConversationController } = await import('../runtime/controller/VoiceConversationController');
const { createSdkHandleConnection } = await import('../runtime/connection/VoiceRealtimeConnection');
const { createRealtimeToolBarrierForVoiceHandlers } = await import('../tools/defaultRealtimeToolBarrier');
const { voiceHooks } = await import('../context/voiceHooks');
const { useVoiceTargetStore } = await import('../runtime/voiceTargetStore');
const { readVoicePrivacySettings } = await import('@/sync/domains/settings/readVoicePrivacySettings');
const { createOpenAiRealtimeProtocolAdapter } = await import('../../../../../packages/plugins/openai/src/ui/voice/protocol');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { resolvePortableServerIdentityForRoutingId } = await import('@/sync/domains/server/resolvePortableServerIdentityForRoutingId');
const { writeExistingSessionDraft, getSessionDraftSnapshot } = await import('@/sync/ops/sessionDrafts/sessionDraftRepository');
const { readSessionAttachmentDrafts, resolveSessionAttachmentDraftScope } = await import('@/components/sessions/attachments/sessionAttachmentDraftStore');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createApprovalArtifact, writeApprovalRequestArtifact } = await import('@/sync/ops/actions/approvalArtifactWriter');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const rpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const { publishComputerStatusFrame } = await import('@/sync/domains/computer/computerControlClient');
const { encodeBase64 } = await import('@/encryption/base64');
const { t } = await import('@/text');
const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('../session/voiceAdapterRegistry');
const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('../agent/voiceAgentGlobalSessionId');
const { Platform } = await import('react-native');
const initial = storage.getState();
const visualPackage = [join(process.cwd(), '../../packages/voice-visual'), join(process.cwd(), 'packages/voice-visual')].some(existsSync);

const OPEN = 'open-session', DRAFTED = 'drafted-session', TARGET = 'target-session';
const TARGET_TITLE = 'Blue notes';
const SOURCE_MACHINE = 'source-machine', TARGET_MACHINE = 'target-machine';

async function startCall({ recordingAsks = false, captureAsks = false, useComputer = false, answerIsLost = false,
    targetSleeps = false, unnamed = true, secondHome = false, announceAnswers = false, queueSends = false } = {}) {
    const { createComputerRoutes } = await import('../../../../cli/src/daemon/computer/routes');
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
    home.answer(serverId, DELIVERY_MUTE_HTTP_PATHS_V1.account, { body: { scopes: [] } });
    const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    storage.setState({ profileScope: scope });

    const otherAccountId = 'other-account';
    const otherIdentityId = 'srv_voice_held_other';
    const otherServerId = secondHome ? await home.addHome({ name: 'Other', serverUrl: 'https://voice-held-other.test',
        serverIdentityId: otherIdentityId, accountId: otherAccountId, currentAccount: true }) : undefined;
    const otherTitle = queueSends ? TARGET_TITLE : 'Other Home notes';
    const metadataFor = (id: string) => ({ path: '/work', host: 'target', machineId: TARGET_MACHINE,
        summary: { text: id === TARGET ? TARGET_TITLE : id === OPEN ? 'Open notes' : 'Drafted notes', updatedAt: 1 } });
    const targetId = unnamed ? TARGET : OPEN;
    const recipient = { sessionTitle: unnamed ? null : TARGET_TITLE };
    const ids = [OPEN, DRAFTED, TARGET];
    const sessions = Object.fromEntries(ids.map(id => [id, createSessionFixture({ id, serverId, active: true,
        encryptionMode: 'plain', metadata: metadataFor(id) })]));
    const sourceMachine = createMachineFixture({ id: SOURCE_MACHINE, kind: 'persistent', daemonState: { transfer: {
        supported: { import: true, export: true },
        listenerClasses: { loopback_http: { enabled: true, configured: true, active: false },
            tailscale_serve_https: { enabled: false, configured: false, active: false } },
        lifecycle: { mode: 'lazy_idle_shutdown', version: 1 },
    } } });
    const listed = ids.map(id => createPlainSessionCurrentProjectionRecordFixture({
        id, active: !(targetSleeps && id === TARGET),
        metadata: targetSleeps && id === TARGET ? { ...metadataFor(id), flavor: 'claude' } : metadataFor(id),
    }));
    home.answer(serverId, '/v2/sessions', { body: createSessionListSourceFixture({ sessions: listed, hasNext: false }) });
    for (const session of listed) {
        for (const query of ['', '?accessProjectionVersion=1']) home.answer(serverId, `/v2/sessions/${session.id}${query}`, { body: { session } });
    }
    if (otherServerId) {
        home.answer(otherServerId, '/v1/features', { body: features });
        home.answer(otherServerId, '/v1/features/authenticated', { body: features });
        primeServerFeaturesSnapshot({ serverId: otherServerId, snapshot: { status: 'ready', features } });
        const session = createPlainSessionCurrentProjectionRecordFixture({
            id: TARGET, active: true, metadata: { ...metadataFor(TARGET), summary: { text: otherTitle, updatedAt: 1 } },
        });
        home.answer(otherServerId, '/v2/sessions', { body: createSessionListSourceFixture({ sessions: [session], hasNext: false }) });
        for (const query of ['', '?accessProjectionVersion=1']) {
            home.answer(otherServerId, `/v2/sessions/${TARGET}${query}`, { body: { session } });
        }
    }
    const { TokenStorage } = await import('@/auth/storage/tokenStorage');
    const credentials = unnamed ? null : await TokenStorage.getCredentialsForServerUrl('https://voice-held.test', { serverId });
    if (!unnamed && !credentials) throw new Error('Expected the held-item test Home credentials');
    const connection = credentials ? await restoreServerAccountForTest({
        serverUrl: 'https://voice-held.test', serverIdentityId: 'srv_voice_held', accountId,
        credentials, credentialsFromStorage: true,
        request: home.request, configureSocket: configureConnectedServerSocketBoundary,
    }) : null;
    if (connection) {
        const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
        setRuntimeFetch(home.request);
        storage.setState({ socketStatus: 'connected', profileScope: scope });
    }
    storage.setState(state => ({ ...state, sessions: { ...state.sessions, ...sessions },
        machines: { [SOURCE_MACHINE]: sourceMachine },
        machineListByServerId: { ...state.machineListByServerId, [serverId]: [sourceMachine] } }));
    const started: string[] = []; // The Sessions whose Machine was asked to start them.

    const directory = await mkdtemp(join(tmpdir(), 'happier-voice-held-'));
    const transfers = createDirectTransferServerLifecycle({ bindPort: 0, listenerClasses: ['loopback_http'] });
    const registry = createMachineLiveStreamCaptureRegistry();
    let nativeCaptureId = 0;
    let pendingNativeInput: Readonly<{ entered(): void; released: Promise<void> }> | undefined;
    const source = createComputerCaptureSource({ sourceIdentity: { kind: 'machine-person', personId: accountId },
        target: { kind: 'window', displayId: ':0', pid: 10, windowId: 20 }, ...(useComputer ? { access: 'use' } : {}),
        // The native program: a status read asks it for the grants of the desktop.
        createDriver: async () => ({
            checkPermissions: async () => ({ capture: 'granted', input: 'granted' }),
            async prepareCapture() {
                return { binding: {}, capture: { captureId: `still-${++nativeCaptureId}`, png: Buffer.from([1, 2, 3]),
                    geometry: { captureWidth: 40, captureHeight: 30, nativeWidth: 40, nativeHeight: 30,
                        originX: 0, originY: 0, scaleX: 1, scaleY: 1, crop: { x: 0, y: 0, width: 40, height: 30 } },
                    accessibility: { complete: true, nodes: [] } } };
            },
            bindCapture() {},
            async input() {
                pendingNativeInput?.entered();
                await pendingNativeInput?.released;
                return { status: 'dispatched' };
            },
            close: async () => {},
        }) as unknown as
            Awaited<ReturnType<NonNullable<Parameters<typeof createComputerCaptureSource>[0]['createDriver']>>> });
    registry.register({ sourceId: source.sourceId, streamFamily: 'screen', computer: source,
        capabilities: { v: 1, sourceId: source.sourceId, sourceKind: 'screen', supportedCodecs: ['image.frame.v1'],
            inputMode: 'shared', sidebands: [], health: { status: 'available' } },
        adapter: { async start({ streamId, offerFrame, nowMs }) {
            offerFrame({ v: 1, streamId, sequence: 1, timestampMs: nowMs(), payloadKind: 'image_keyframe',
                payloadEncoding: 'binary_base64', payloadBase64: 'AQID', payloadSizeBytes: 3 });
            liveCaptures++;
            return { ok: true, session: { stop() { liveCaptures--; } } };
        } } });
    let provider: ComputerProviderIdV1 = 'cua';
    const routes = createComputerRoutes({ machineId: SOURCE_MACHINE, registry, executablePath: '/managed/provider',
        resolveProviderSettings: () => ({ defaultProvider: provider, enabledProviders: ['cua', 'agent-desktop'] }) });
    const machineAdmission = { actorAccountId: accountId, custodianAccountId: accountId, role: 'manage' as const,
        machineId: SOURCE_MACHINE, installationId: 'fixture-installation', encryptionMode: 'plain' as const };
    const openOtherProvider = () => {
        const other = createComputerCaptureSource({ sourceIdentity: source.sourceIdentity, provider: 'agent-desktop', access: 'use',
            target: { kind: 'window', displayId: ':0', pid: 10, windowId: 21 } });
        registry.register({ sourceId: other.sourceId, streamFamily: 'screen', computer: other, adapter: other.adapter,
            capabilities: { v: 1, sourceId: other.sourceId, sourceKind: 'screen', supportedCodecs: ['image.frame.v1'],
                inputMode: 'shared', sidebands: [], health: { status: 'available' } } });
        return other;
    };
    let clips = 0;
    let liveCaptures = 0;
    let beforeEncoder = Promise.resolve();
    let encoderEntered: (() => void) | undefined;
    const makeRecorder = (machineId: string) => createComputerRecording({ machineId, registry, options: {
        workingDirectory: directory, readTransferLifecycle: () => transfers,
        encoderFactory: Object.assign(async () => {
            encoderEntered?.();
            await beforeEncoder;
            return {
                appendFrame() {},
                async finish() {
                    const path = join(directory, `encoded-${++clips}.mp4`);
                    const bytes = clips === 1 ? mp4HeaderFixture : Buffer.concat([mp4HeaderFixture, Buffer.from([clips])]);
                    await writeFile(path, bytes);
                    return { source: { kind: 'local-file' as const, path, mimeType: 'video/mp4' as const },
                        byteSize: bytes.length, cleanup: () => rm(path, { force: true }) };
                },
                async discard() {},
            };
        }, { resolveOutputMimeType: async () => 'video/mp4' as const }),
    } });
    const recorder = makeRecorder(SOURCE_MACHINE);
    const machineStops: string[] = [];
    const recordingReads: { actionId: string; input: unknown }[] = [];
    let stopFailure: 'request' | 'reply' | 'forbidden' | undefined;
    let transferId = '';
    const homeId = resolvePortableServerIdentityForRoutingId(serverId)!;
    // The network hop only: the source Machine's real recorder answers, and the caller reads its real prepared transfer.
    const carrier = vi.spyOn(rpc, 'machineRpcWithServerScope').mockImplementation(async request => {
        if (request.method === RPC_METHODS.SPAWN_HAPPY_SESSION_PROVIDER_SAFE) {
            expect(request.machineId).toBe(TARGET_MACHINE);
            const { sessionId } = request.payload as { sessionId: string };
            started.push(sessionId);
            const session = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata: metadataFor(sessionId) });
            for (const query of ['', '?accessProjectionVersion=1']) home.answer(serverId, `/v2/sessions/${sessionId}${query}`, { body: { session } });
            return { type: 'success', sessionId };
        }
        if (request.method !== RPC_METHODS.DAEMON_COMPUTER_ACTION_EXECUTE) {
            return await transfers.requestPreparedTransfer(PreparedTransferRpcRequestV1Schema.parse(request.payload), { homeId, grantId: transferId, accountId });
        }
        const { actionId, input } = DaemonComputerActionExecuteRequestV1Schema.parse(request.payload);
        if (actionId === 'computer.target.get') return { protocolVersion: 1, result: selected };
        if (actionId === 'computer.control.interrupt' || actionId === 'computer.control.handBack' || actionId === 'computer.control.status') {
            const result = await routes.dispatch(actionId, input, { surface: 'ui', authority: 'present_user', machineAdmission });
            return { protocolVersion: 1, result };
        }
        const recordingAction = actionId as ComputerRecordingActionIdV1;
        if (recordingAction === recordingIds.list || recordingAction === recordingIds.status) {
            recordingReads.push({ actionId, input });
        }
        if (recordingAction === recordingIds.stop) {
            if (stopFailure === 'forbidden') {
                stopFailure = undefined;
                throw createRpcCallError({ error: 'Stop forbidden', errorCode: RPC_ERROR_CODES.FORBIDDEN, effectAttempted: false });
            }
            if (stopFailure === 'request') {
                stopFailure = undefined;
                throw new RpcError('Machine disconnected before Stop', RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE);
            }
            machineStops.push(COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS[recordingIds.stop].parse(input).recordingId);
        }
        const result = await recorder.dispatch(recordingAction, COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS[recordingAction].parse(input), source.sourceIdentity, undefined,
            { surface: 'ui', authority: 'present_user', signal: undefined, actionRequestId: undefined }, accountId);
        if (recordingAction === recordingIds.stop && stopFailure === 'reply') {
            stopFailure = undefined;
            throw new RpcError('Machine disconnected after Stop', RPC_ERROR_CODES.OUTCOME_UNKNOWN);
        }
        const prepared = ComputerRecordingCapturePreparedV1Schema.safeParse(result);
        if (prepared.success) transferId = prepared.data.prepared.transferId;
        return { protocolVersion: 1, result };
    });

    const machine = { operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: { sessionMessageReply: { protocolVersions: [1] as const } } };
    const shared = { machine, tokenEpoch: 0, requesterInvocation: 'optional' as const };
    const selected = { selectedTarget: source.target, sourceId: source.sourceId, consentGranted: true,
        approvalDisplay: { machineDisplayName: 'Laptop', requiresTargetSelection: false } };
    let beforeStart = Promise.resolve();
    const startRecording = async (input: unknown) => {
        await beforeStart;
        return recorder.start(COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS[recordingIds.start].parse(input), source, undefined, accountId);
    };
    let heldStopAnswer: Readonly<{ received: () => void; released: Promise<void> }> | undefined;
    const stopRecording = async (input: unknown, actionRequestId?: string | null) => {
        const heldAnswer = heldStopAnswer;
        heldStopAnswer = undefined;
        const result = await recorder.dispatch(recordingIds.stop, COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS[recordingIds.stop].parse(input),
            source.sourceIdentity, undefined, { surface: 'voice', authority: 'account_automation', signal: undefined, actionRequestId }, accountId);
        heldAnswer?.received();
        await heldAnswer?.released;
        return result;
    };
    // The Machine runs the real Action executor, which owns the Ask of a recording start and replays it once decided.
    const account = await captureLazyActionAccountContext(serverId);
    const read = (artifactId: string) => account.fetchArtifact(artifactId);
    const changed = (artifactId: string) => publishHomeAccountChange(serverId, [artifactId]);
    let captures = 0;
    const daemon = createActionExecutor(createActionExecutorBoundaryFixture({
        approvalsGet: async ({ artifactId }) => {
            const artifact = await read(artifactId);
            const matched = artifact?.header && typeof artifact.body === 'string'
                ? approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body) : null;
            return matched?.family === 'built_in' ? matched.request : null;
        },
        approvalsCreate: ({ request }) => createApprovalArtifact({ request, accountId, read, create: async (artifactId, header, body, idScope) =>
            (await account.createArtifactDocument({ artifactId, header, body, idScope })).artifact }),
        approvalsUpdate: async ({ artifactId, request }) => {
            const written = await writeApprovalRequestArtifact({ artifactId, request, read,
                write: (basis, header, body) => account.updateArtifact(artifactId, header, body, basis) });
            changed(artifactId);
            return written;
        },
        isApprovalExecutionOriginCurrent: async () => true,
        // An approved message is sent by the Machine that holds its request.
        sessionSendMessage: ({ sessionId, message, reply, localId }) => receive({ sessionId, message, reply }, serverId, localId) as never,
        // A start reads what the person selected before it asks.
        runtimeActionExecute: ({ actionId, input, context }) => actionId === recordingIds.start ? startRecording(input)
            : actionId === recordingIds.stop ? stopRecording(input, context.actionRequestId)
                : actionId === COMPUTER_CAPTURE_ACTION_ID ? (captures++, routes.dispatch(actionId, input, { ...context, machineAdmission }))
                : Promise.resolve(selected),
    }));
    const onDaemon = async (actionId: 'approval.request.decide' | typeof recordingIds.start | typeof recordingIds.stop | typeof COMPUTER_CAPTURE_ACTION_ID,
        input: unknown, requestId?: string) => {
        const execution = await daemon.execute(actionId, input, { serverId, serverIdentityId: 'srv_voice_held', runtimeAccountId: accountId,
            actionCaller: { kind: 'host' }, ...(requestId ? { actionRequestId: requestId } : {}),
            // What the Machine restores from the App's signed Voice call.
            ...(actionId !== 'approval.request.decide' ? { surface: 'voice', authority: 'account_automation', voiceActionTransport: 'mounted_client',
                externalActionTarget: { kind: 'machine', machineId: SOURCE_MACHINE } } as const : { surface: 'ui', authority: 'present_user' } as const),
            actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {
                [recordingIds.start]: { approvalRequiredSurfaces: ['voice'] },
                ...(captureAsks ? { [COMPUTER_CAPTURE_ACTION_ID]: { approvalRequiredSurfaces: ['voice'] } } : {}),
            } }) });
        return execution.ok ? execution.result : execution;
    };
    await answerExternalActionAccountForHome(home, serverId, { ...shared, machineId: SOURCE_MACHINE,
        additionalMachines: [{ machineId: TARGET_MACHINE }], actionId: recordingIds.start,
        execute: (input, { requestId }) => recordingAsks ? onDaemon(recordingIds.start, input, requestId) : startRecording(input) });
    await answerExternalActionAccountForHome(home, serverId, { ...shared, machineId: SOURCE_MACHINE,
        additionalMachines: [{ machineId: TARGET_MACHINE }], actionId: recordingIds.stop,
        execute: (input, { requestId }) => onDaemon(recordingIds.stop, input, requestId) });
    await answerExternalActionAccountForHome(home, serverId, { ...shared, machineId: SOURCE_MACHINE,
        additionalMachines: [{ machineId: TARGET_MACHINE }], actionId: 'approval.request.decide',
        execute: (input, { requestId }) => onDaemon('approval.request.decide', input, requestId) });
    await answerExternalActionAccountForHome(home, serverId, { ...shared, machineId: SOURCE_MACHINE,
        additionalMachines: [{ machineId: TARGET_MACHINE }], actionId: 'computer.target.get',
        execute: () => selected });
    const answerOnSource = (actionId: typeof COMPUTER_INPUT_ACTION_ID | typeof COMPUTER_CAPTURE_ACTION_ID,
        execute: (input: unknown, context: Readonly<{ requestId?: string }>) => unknown) =>
        answerExternalActionAccountForHome(home, serverId, { ...shared, machineId: SOURCE_MACHINE,
            additionalMachines: [{ machineId: TARGET_MACHINE }], actionId, execute });
    await answerOnSource(COMPUTER_CAPTURE_ACTION_ID, (input, { requestId }) => onDaemon(COMPUTER_CAPTURE_ACTION_ID, input, requestId));
    await home.setActionPolicy(serverId, COMPUTER_CAPTURE_ACTION_ID, 'voice', captureAsks ? 'ask' : 'allowed');
    if (captureAsks) {
        // The native input is acknowledged by the Machine. The App must initiate the next capture itself.
        await answerOnSource(COMPUTER_INPUT_ACTION_ID, () => ({ sourceId: source.sourceId, target: source.target, provider: source.provider, status: 'dispatched' }));
        await home.setActionPolicy(serverId, COMPUTER_INPUT_ACTION_ID, 'voice', 'allowed');
    }
    if (useComputer && !captureAsks) {
        await answerOnSource(COMPUTER_INPUT_ACTION_ID, input => routes.dispatch(COMPUTER_INPUT_ACTION_ID, input,
            { surface: 'voice', authority: 'account_automation', bypassApprovals: true, machineAdmission }));
        await home.setActionPolicy(serverId, COMPUTER_INPUT_ACTION_ID, 'voice', 'allowed');
    }
    const received: Record<string, any>[] = []; // The JSON the Session's Machine receives.
    const receivedByHome: string[] = [];
    const pendingByHome = new Map<string, ReturnType<typeof createSessionPendingHttpBoundary>>();
    if (queueSends) for (const id of otherServerId ? [serverId, otherServerId] : [serverId]) {
        pendingByHome.set(id, createSessionPendingHttpBoundary(TARGET));
    }
    let responseAfter: Promise<void> | undefined;
    const timeouts = new Map<string, () => Promise<unknown>>();
    const receive = async (message: Record<string, any>, home: string, requestId?: string) => {
        received.push(message);
        receivedByHome.push(home);
        if (queueSends) {
            const { SessionSendMessageInputSchema } = await import('@happier-dev/protocol/actions/actionSpecs');
            const send = SessionSendMessageInputSchema.parse(message);
            if (typeof send.sessionId !== 'string' || !('message' in send)) {
                throw new Error('Expected the authored input for a fixture Session');
            }
            const pending = pendingByHome.get(home);
            if (!pending) throw new Error('Expected the destination Home Pending boundary');
            const localId = send.localId ?? `action-request:${requestId}`;
            const response = pending.handle(new URL(`/v2/sessions/${send.sessionId}/pending`, 'https://voice-pending.test'), {
                method: 'POST',
                body: JSON.stringify({
                    localId, requestedAction: send.requestedAction ?? { v: 1, kind: 'steer_if_active' },
                    content: { t: 'plain', v: {
                        role: 'user', content: { type: 'text', text: send.message },
                        meta: { ...send.messageMeta, ...(send.structuredInput ? {
                            [HAPPIER_STRUCTURED_INPUT_METADATA_KEY_V1]: send.structuredInput,
                        } : {}) },
                    } },
                }),
            });
            if (!response?.ok) throw new Error('Expected the Home Pending response');
            const receipt: { pending?: { localId?: string } } = await response.json();
            return receipt.pending?.localId === localId ? { status: 'accepted', localId }
                : { status: 'outcomeUnknown', localId, code: 'session_input_pending' };
        }
        const timeout = timeouts.get(message.sessionId);
        if (timeout) return await timeout();
        if (responseAfter) await responseAfter;
        // What the Home answers when it lost the Session's Machine while it waited.
        if (answerIsLost) return { ok: false, errorCode: 'action_outcome_unknown', error: 'daemon_acknowledgement_lost' };
        return { status: 'replied', localId: requestId, outcome: { kind: 'answer', text: 'It is the Save button.',
            messageRef: { kind: 'session', session: { serverId: home, sessionId: message.sessionId }, messageId: 'answer-1' } } };
    };
    const sendingHomes = [{ serverId, identityId: 'srv_voice_held', accountId },
        ...(otherServerId ? [{ serverId: otherServerId, identityId: otherIdentityId, accountId: otherAccountId }] : [])];
    for (const destination of sendingHomes) for (const actionId of ['action.spec.get', 'session.message.send'] as const) {
        await answerExternalActionAccountForHome(home, destination.serverId, { ...shared, machineId: TARGET_MACHINE,
            additionalMachines: [{ machineId: SOURCE_MACHINE }], actionId,
            failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
            async execute(input, { requestId, invocation }) {
                if (actionId === 'action.spec.get') {
                    // The Session's Machine describes Send in the form of the surface the App names.
                    const described = await daemon.execute(actionId, input, { serverId: destination.serverId,
                        serverIdentityId: destination.identityId, runtimeAccountId: destination.accountId,
                        actionCaller: { kind: 'host' }, surface: invocation?.surface ?? 'ui', authority: 'account_automation',
                        actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: {} }) });
                    return described.ok ? described.result : described;
                }
                return await receive(input as Record<string, any>, destination.serverId, requestId);
            } });
    }

    if (otherServerId) {
        const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
        const { isSessionListQueryHomeOnline } = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
        vi.stubEnv('EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT', '1');
        startConcurrentSessionCacheSync();
        onTestFinished(stopConcurrentSessionCacheSync);
        await home.selectHomes([serverId, otherServerId]);
        await vi.waitFor(() => expect(isSessionListQueryHomeOnline(otherServerId)).toBe(true));
    }
    const snapshot = { adapterId: 'local_conversation', sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, status: 'connecting', mode: 'idle', canStop: true } as const;
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    const feature = await preparation.visualFeature;
    if (!feature?.available) throw new Error('Expected the installed visual feature');
    preparation.adopt({ ...snapshot, status: 'connected' });
    const viewer = new AbortController();
    const accountLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const share = await feature.reviewComputerShare({ access: useComputer ? 'use' : 'see', processingDestination: 'Voice',
        source: { machineId: SOURCE_MACHINE, target: source.target, provider: 'cua' } },
    { sourceId: source.sourceId, signal: viewer.signal,
        accountLifetime }).share();
    if (!('marks' in share)) throw new Error('Expected a Computer share');

    // Recording asks by default; this person allowed it, so only the send is reviewed here.
    if (!recordingAsks) await home.setActionPolicy(serverId, recordingIds.start, 'voice', 'allowed');
    writeExistingSessionDraft({ scope, sessionId: DRAFTED, patch: { text: 'Unsent words' } });
    const ledger = createVoiceSpokenDecisionLedger();
    const unregister = registerActiveVoiceDecisionLedger(ledger);
    const told: { text: string; continues: boolean }[] = []; // What the call's model hears later, after its tool call was answered.
    const announced: string[] = [];
    registerVoiceAdapters([{ id: snapshot.adapterId, engineKind: 'local', resolveContextChannel: () => ({ hostAuthoredContext: 'session_context',
        ...(announceAnswers ? { announceAssistantText(text: string) { announced.push(text); } } : {}),
        sendContextualUpdate() {}, sendTextMessage(message: string | (() => Readonly<{ text: string; continuesPersonTurn: boolean }>), _context?: string, admit?: () => boolean) {
            if (admit?.() === false) return;
            const { text, continuesPersonTurn } = readVoiceHostText(message);
            told.push({ text, continues: continuesPersonTurn });
        } }) } as unknown as Parameters<typeof registerVoiceAdapters>[0][number]]);
    const waiting = () => feature.waitingRequests.read().map(({ artifactId }) => artifactId); // The cards beside the call.
    const spoken: string[] = []; // What the host says aloud, outside the model's reply.
    const handlers = createVoiceToolHandlers({ playHostText: async ({ text }) => { spoken.push(text); return { status: 'completed' }; }, resolveSessionId: () => targetId, currentServerId: serverId,
        currentSessionAddress: { serverId, sessionId: targetId }, decisionLedger: ledger });
    let turn = 0, effect = 0;
    /** The model's tool call, decoded and run as the call admits it. */
    const call = async (name: string, args: Record<string, unknown>, turnOrigin: 'person' | 'synthetic' = 'person'): Promise<Record<string, any>> => { // Untyped tool-result JSON.
        const decoded = decodeVoiceAssistantActions([{ t: name, args }]);
        const action = decoded.actions[0];
        if (!action) throw new Error(`The tool call was not admitted: ${JSON.stringify(decoded.failure)}`);
        return JSON.parse(await handlers[action.t]!(action.args,
            { serverId, personTurnSeq: turn, turnOrigin, effectId: `effect-${++effect}` }));
    };
    /** The same tool call inside a running reply: the call's own controller takes the person's words and their Stop. */
    const inReply = async (name: string, args: Record<string, unknown>, afterReply = false) => {
        let deliver: (event: VoiceRealtimeJsonValue) => void = () => {};
        let answer: (results: readonly VoiceRealtimeToolResultV1[]) => void = () => {};
        const answered = new Promise<readonly VoiceRealtimeToolResultV1[]>(resolve => { answer = resolve; });
        const settlement = createDeferred<VoiceRealtimeToolResultV1>();
        const controller = createVoiceConversationController({
            adapter: { ...createOpenAiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) }), id: 'held',
                turnControls: { cancelResponse: 'unsupported', truncatePlayback: 'unsupported', clearInput: false, stopSession: true, resumption: 'none', exactMessage: false },
                decodeControl: event => [event as VoiceRealtimeCanonicalEvent],
                prepare: async () => ({ kind: 'prepared', session: { config: {}, safeMetadata: null } }) },
            machine: { connecting() {}, connected() {}, ending() {}, disconnected() {}, failed() {} },
            createConnection: async () => createSdkHandleConnection({ driver: {
                open: async ({ onControl }) => { deliver = onControl; }, close: async () => {}, sendControl: async () => {} } }),
            isSelectionCurrent: () => true, onCanonicalEvent: async () => {},
            onPersonTurnAdmitted: (ledger, seq) => admitVoiceVisualTurn(ledger, seq, scope),
            createToolBarrier: ({ decisionLedger }) => createRealtimeToolBarrierForVoiceHandlers({
                handlers: createVoiceToolHandlers({ playHostText: async ({ text }) => { spoken.push(text); return { status: 'completed' }; },
                    resolveSessionId: () => targetId, currentServerId: serverId, currentSessionAddress: { serverId, sessionId: targetId }, decisionLedger }),
                readRedactionPrefs: () => readVoicePrivacySettings(storage.getState().settings),
                ...(afterReply ? {
                    queueSessionReply: read => { const result = read(); if (result) answer([result]); },
                } : {}),
                beginSessionReply: address => {
                    const settle = voiceHooks.onSessionReplyAwaited(address);
                    return result => {
                        settle?.(result?.status === 'success' ? result.output : undefined);
                        if (result) settlement.resolve(result);
                    };
                },
                submitResults: async (_id, results) => { answer(results); }, continueResponse: async () => {} }),
        });
        expect(await controller.start({ controlSessionId: 'held' })).toEqual({ status: 'connected' });
        await controller.sendClientControl({}, { turnOrigin: 'person' });
        deliver({ type: 'response_created', responseId: 'reply' });
        deliver({ type: 'tool_calls', responseId: 'reply', calls: [
            { v: 1, responseId: 'reply', callId: `call-${++effect}`, toolName: name, order: 0, arguments: args as VoiceRealtimeJsonValue }] });
        replies.push(() => controller.stop());
        return {
            stop: () => { controller.stopActiveResponse(); void feature.controlSharedWork('stop'); },
            answer: answered.then(([result]) => result!),
            settlement: settlement.promise,
        };
    };
    const replies: (() => Promise<void>)[] = [];
    const personSpeaks = async () => { turn = ledger.beginPersonTurn(); await admitVoiceVisualTurn(ledger, turn, scope); };
    await personSpeaks();
    const startsRecording = (input: Record<string, unknown> = {}) => call('action_execute', { actionId: recordingIds.start, input });
    const presses = (actionId: typeof recordingIds.stop | typeof recordingIds.discard | typeof recordingIds.list, recordingId?: string) => recorder.dispatch(actionId,
        { machineId: SOURCE_MACHINE, sourceId: source.sourceId, ...(recordingId ? { recordingId } : {}) } as Parameters<typeof recorder.dispatch>[1],
        source.sourceIdentity, undefined, { surface: 'ui', authority: 'present_user', signal: undefined, actionRequestId: undefined }, accountId);
    /** Voice works with this Session from now on, as its own "use this Session" leaves the call. */
    const worksWith = (sessionId: string) => setVoiceSessionSnapshot({ ...snapshot, status: 'connected', mode: 'speaking' }, {
        adapterId: snapshot.adapterId, controlSessionId: snapshot.sessionId, conversationSessionId: OPEN, conversationSessionAddress: { serverId: scope.serverId, sessionId: OPEN },
        transcriptMode: 'native_session', targetSessionAddress: { serverId: scope.serverId, sessionId }, updatedAt: 1 });
    const hangUp = () => { setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false }); };
    return {
        inReply, worksWith, startsRecording, saysStop: () => call('action_execute', { actionId: recordingIds.stop, input: {} }), hangUp, stopSharing: () => feature.stopSharing(), shown: () => feature.readComputerRecording(),
        machineStops, recordingReads,
        failNextStop(failure: 'request' | 'reply' | 'forbidden') { stopFailure = failure; },
        async openOtherMachineViewer() {
            const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
            const { useSessionComputerRecording } = await import('@/components/computer/useSessionComputerRecording');
            const other = makeRecorder(TARGET_MACHINE);
            onTestFinished(() => other.service.dispose());
            return renderHook(() => useSessionComputerRecording({
                machineId: TARGET_MACHINE, serverId, sourceId: source.sourceId, enabled: true, capture: true,
                publish: feature.publishComputerRecording,
                async execute(actionId, input) {
                    if (actionId === recordingIds.start) {
                        const result = await other.start(COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS[actionId].parse(input), source, undefined, accountId);
                        return { ok: true, result };
                    }
                    if (actionId === recordingIds.list || actionId === recordingIds.stop) {
                        const result = await other.dispatch(actionId, COMPUTER_RUNTIME_ACTION_INPUT_SCHEMAS[actionId].parse(input),
                            source.sourceIdentity, undefined, { surface: 'ui', authority: 'present_user', signal: undefined, actionRequestId: undefined }, accountId);
                        return { ok: true, result };
                    }
                    throw new Error(`Unexpected viewer action ${actionId}`);
                },
            }));
        },
        defaultToOtherProvider: () => { provider = 'agent-desktop'; },
        openOtherProvider,
        async control(command: 'pause' | 'continue' | 'stop') {
            await feature.controlSharedWork(command);
            return feature.readComputerControlResult(share);
        },
        /** The person uses the same window in the App on another device. */
        onOtherDevice: (actionId: 'computer.control.interrupt' | 'computer.control.handBack') =>
            routes.dispatch(actionId, { machineId: SOURCE_MACHINE }, { surface: 'ui', authority: 'present_user', machineAdmission }),
        controller: () => source.status().controller,
        async holdNativeInput() {
            const entered = createDeferred<void>();
            const release = createDeferred<void>();
            const capture = await source.observe();
            pendingNativeInput = { entered: entered.resolve, released: release.promise };
            const input = source.input(capture.captureId, { kind: 'type', text: 'sample' }, 'agent');
            await Promise.race([entered.promise, input.then(result => {
                if (pendingNativeInput) throw new Error(`Input did not reach the driver: ${JSON.stringify(result)}`);
            })]);
            return async () => {
                pendingNativeInput = undefined;
                release.resolve();
                await input;
            };
        },
        async interactWithPicture() {
            const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
            const { useMachineComputerVoiceShare } = await import('@/components/computer/useMachineComputerVoiceShare');
            const picture = share.marks.read()!.picture;
            expect(share.marks.update(picture, 'voice', [{ id: 'step', kind: 'step', color: 'blue', size: 'm', at: { x: 2, y: 2 } }])).toBe(true);
            const viewer = await renderHook(() => useMachineComputerVoiceShare({
                feature, accountLifetime, scope: { serverId, machineId: SOURCE_MACHINE, source: { kind: 'machine-person', personId: accountId } },
                selection: { sourceId: share.sourceId, selectedTarget: share.source.target, provider: share.source.provider,
                    access: share.access, consentGranted: true, approvalDisplay: { machineDisplayName: 'Machine', requiresTargetSelection: false } },
                execute: createDefaultActionExecutor().execute,
            }));
            try {
                const interact = viewer.getCurrent().heldAnnotation?.onInteract;
                if (!interact) throw new Error('Expected the held picture Interact control');
                await act(async () => interact());
            } finally {
                await viewer.unmount();
            }
        },
        streamsStatus: () => publishComputerStatusFrame({ machineId: SOURCE_MACHINE, serverId: share.accountScope.serverId,
            source: { kind: 'machine-person', personId: share.accountScope.accountId } }, share.sourceId, {
            payloadKind: 'metadata', payloadBase64: encodeBase64(new TextEncoder().encode(JSON.stringify(source.status()))),
        } as Parameters<typeof publishComputerStatusFrame>[2]),
        spokenContinue: () => feature.controlSharedWork('continue', { continueOnlyIfHeld: true }),
        canStop: () => feature.canStopSharedWork(),
        captures: () => captures,
        async automaticPicture() {
            const result = await feature.executeComputerAction(COMPUTER_CAPTURE_ACTION_ID, {}, scope,
                async input => {
                    const captured = await routes.dispatch(COMPUTER_CAPTURE_ACTION_ID, input,
                        { surface: 'ui', authority: 'present_user', machineAdmission });
                    return { ok: true, result: captured };
                }, viewer.signal, share, 'automatic');
            return result;
        },
        hearApprovalQuestion: () => ledger.markReadoutBegun(),
        holdStopAnswer() {
            const received = createDeferred<void>();
            const release = createDeferred<void>();
            heldStopAnswer = { received: () => received.resolve(undefined), released: release.promise };
            return { received: received.promise, release: () => release.resolve(undefined) };
        },
        /** What the Machine holds: the clip, and whether it still records. */
        recorded: () => recorder.service.listRecordingsForView({ sourceId: source.sourceId }),
        liveCaptures: () => liveCaptures,
        takeControlAtPublication() {
            const unsubscribe = recorder.service.subscribeStorageChanges((_failure, id) => {
                if (recorder.service.getRecordingStatus(id)?.status !== 'recording') return;
                unsubscribe();
                void source.inputControl.takeOver();
            });
            onTestFinished(unsubscribe);
        },
        holdEncoderStart() {
            const entered = createDeferred<void>();
            const release = createDeferred<void>();
            encoderEntered = () => entered.resolve(undefined);
            beforeEncoder = release.promise;
            return { entered: entered.promise, release: () => release.resolve(undefined) };
        },
        recordingStopped(recordingId: string) {
            const stopped = createDeferred<NonNullable<ReturnType<typeof feature.readComputerRecording>>>();
            const unsubscribe = feature.subscribeComputerControlResult(() => {
                const recording = feature.readComputerRecording();
                if (recording?.recordingId === recordingId && !isRunningComputerRecording(recording)) stopped.resolve(recording);
            });
            onTestFinished(unsubscribe);
            return stopped.promise.finally(unsubscribe);
        },
        stop: (recordingId: string) => presses(recordingIds.stop, recordingId),
        discard: (recordingId: string) => presses(recordingIds.discard, recordingId),
        /** Holds the Machine's start until released, as a slow capture does. */
        holdStart() { let release = () => {}; beforeStart = new Promise(resolve => { release = resolve; }); return () => release(); },
        scope, serverId, otherServerId, otherTitle, otherIdentityId, otherAccountId, share, started, received, receivedByHome, spoken, told, announced, waiting,
        holdSessionReplyTimeout(sessionId: string, localId = `input-${sessionId}`) {
            const release = createDeferred<void>();
            timeouts.set(sessionId, async () => {
                await release.promise;
                return { ok: false, errorCode: 'session_reply_timeout', error: 'session_reply_timeout',
                    details: { admission: { status: 'accepted', localId } } };
            });
            return { localId, release: () => release.resolve() };
        },
        holdSessionAnswer() {
            const release = createDeferred<void>();
            responseAfter = release.promise;
            return () => release.resolve();
        },
        clip: new Uint8Array(mp4HeaderFixture), personSpeaks,
        replyEnds: () => finishVoiceVisualTurn(ledger, turn),
        /** How the request ended, as the model hears it: once. */
        async ending() {
            await vi.waitFor(() => expect(told).toHaveLength(1));
            expect(waiting()).toEqual([]);
            return told[0]!;
        },
        async record(): Promise<string> {
            const started = await startsRecording();
            const recordingId = (started.recording ?? started.result?.recording)?.recordingId;
            if (!recordingId) throw new Error(`Expected a started recording: ${JSON.stringify(started)}`);
            expect(feature.readComputerRecording()?.recordingId).toBe(recordingId);
            expect(await presses(recordingIds.stop, recordingId)).toMatchObject({ status: 'finalized' });
            return recordingId;
        },
        /** The card that always comes before the send; answers it when asked to. */
        async card(approvalServerId = serverId) {
            const artifacts = home.artifacts(approvalServerId);
            const open = () => artifacts.list().map(({ id }) => ({ artifactId: id, request: ApprovalRequestSchema.parse(JSON.parse(artifacts.readPlainBody(id)!)) }))
                .find(({ request }) => request.status === 'open' && request.actionId === 'session.message.send');
            await vi.waitFor(() => expect(open()).toBeTruthy());
            const card = open()!;
            await vi.waitFor(() => expect(waiting()).toEqual([card.artifactId]));
            const decide = (decision: 'approve' | 'reject') => createDefaultActionExecutor().execute('approval.request.decide', { artifactId: card.artifactId, decision },
                { surface: 'ui', authority: 'present_user', serverId: approvalServerId });
            const read = () => ApprovalRequestSchema.parse(JSON.parse(artifacts.readPlainBody(card.artifactId)!));
            return { ...card, read, status: () => read().status, approve: () => decide('approve'), decline: () => decide('reject') };
        },
        archiveTarget() {
            const session = { ...listed.find(session => session.id === TARGET)!, active: false, archivedAt: 1 };
            for (const query of ['', '?accessProjectionVersion=1']) {
                home.answer(serverId, `/v2/sessions/${TARGET}${query}`, { body: { session } });
            }
        },
        pendingByHome,
        createSendBarrier() {
            const barrier = createRealtimeToolBarrierForVoiceHandlers({
                handlers, decisionLedger: ledger, readRedactionPrefs: () => readVoicePrivacySettings(storage.getState().settings),
                submitResults: async () => {}, continueResponse: async () => {},
            });
            onTestFinished(barrier.dispose);
            return (responseId: string, inputs: readonly VoiceRealtimeJsonValue[]) =>
                barrier.run({ responseId, personTurnSeq: turn, turnOrigin: 'person',
                    calls: inputs.map((args, order) => ({
                        v: 1, responseId, callId: `${responseId}-${order}`, order,
                        toolName: 'sendSessionMessage', arguments: args,
                    })) });
        },
        call, send: (heldItem: unknown) => call('sendSessionMessage', { ...recipient, message: 'What is this?', reply: 'wait', heldItem }),
        drafts() {
            const document = getSessionDraftSnapshot(scope, { kind: 'session', sessionId: DRAFTED })?.document;
            return { text: document && 'composer' in document ? document.composer.text.value : undefined,
                files: [OPEN, DRAFTED, TARGET].flatMap(sessionId => readSessionAttachmentDrafts(resolveSessionAttachmentDraftScope({ ...scope, sessionId }))) };
        },
        async end() {
            await Promise.all(replies.map(stop => stop()));
            // Settle the fixture's recording while its Machine and transport still belong to this test.
            const recording = feature.readComputerRecording(share);
            if (!share.signal.aborted && recording && isRunningComputerRecording(recording)) {
                await feature.stopComputerRecording(share, recording);
            }
            hangUp();
            resetVoiceAdapterRegistryForTests();
            unregister();
            viewer.abort();
            account.dispose();
            carrier.mockRestore();
            await routes.dispose();
            await recorder.service.dispose();
            await transfers.stop();
            await connection?.dispose();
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

    /** The tool call is answered at once, so the person can go on talking while the card waits. */
    async function asks(heldItem: unknown) {
        const answer = await held.send(heldItem);
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, kind: 'approval_request_created', voiceApprovalGuidance: 'tap_required' });
        return held.card();
    }

    function expectOneMessage(file: Record<string, unknown>) {
        expect(upload).toHaveBeenCalledTimes(1);
        expect(upload.mock.calls[0]![0]).toMatchObject({ sessionId: TARGET, file });
        expect(held.received).toHaveLength(1);
        expect(held.received[0]).toMatchObject({ sessionId: TARGET, message: 'What is this?', reply: 'wait',
            structuredInput: { sessionAttachments: [{ sessionId: TARGET, id: 'uploaded-1' }] } });
        expect(held.drafts()).toEqual({ text: 'Unsent words', files: [] });
    }

    it.each(['named', 'unnamed'] as const)('sends the finished recording with the words and brings the answer back (%s)', async route => {
        if (route === 'named') {
            await held.end();
            held = await startCall({ unnamed: false });
        }
        const recordingId = await held.record();
        const card = await asks({ kind: 'recording', recordingId });
        await held.personSpeaks();
        await card.approve();
        expect(await held.ending()).toEqual({ text: expect.stringContaining('It is the Save button.'), continues: true });
        expectOneMessage({ kind: 'memory', bytes: held.clip, name: 'Computer recording.mp4', mimeType: 'video/mp4' });
    });

    it.each([
        { kind: 'recording', destination: 'a stopped Session' },
        { kind: 'recording', destination: 'another Home with the same Session ID' },
        { kind: 'picture', destination: 'another Home with the same Session ID' },
    ] as const)('sends the reviewed $kind to $destination after an interrupted upload is retried', async ({ kind, destination }) => {
        await held.end();
        const targetSleeps = destination === 'a stopped Session';
        held = await startCall({ targetSleeps, unnamed: false, secondHome: !targetSleeps });
        const destinationServerId = targetSleeps ? held.serverId : held.otherServerId!;
        const destinationScope = {
            serverId: resolveServerProfileScopeIdForIdentifier(destinationServerId),
            accountId: targetSleeps ? held.scope.accountId : held.otherAccountId,
        };
        const { registerSessionHandlers } = await import('../../../../cli/src/rpc/handlers/registerSessionHandlers');
        const { sessionAttachmentsUploadFile } = await vi.importActual<typeof import('@/sync/domains/transfers/ops/uploadSessionAttachment')>(
            '@/sync/domains/transfers/ops/uploadSessionAttachment',
        );
        const directory = await mkdtemp(join(tmpdir(), 'happier-voice-held-receiver-'));
        const handlers = new Map<string, RpcHandler>();
        const receiver = registerSessionHandlers({ registerHandler: (method: string, handler: RpcHandler) => { handlers.set(method, handler); } }, directory, {
            sessionId: TARGET,
            readSessionAttachmentNativeRuntime: () => ({ requester: {
                sessionId: TARGET, homeServerIdentityId: targetSleeps ? 'srv_voice_held' : held.otherIdentityId,
                identity: { kind: 'isolated', separationRequired: true, requester: {
                    serverId: destinationServerId, accountId: destinationScope.accountId, machineId: TARGET_MACHINE, installationId: 'target-installation',
                } },
            } }),
        });
        onTestFinished(async () => {
            try { await receiver.dispose(); }
            finally { await rm(directory, { recursive: true, force: true }); }
        });
        const recordingId = kind === 'recording' ? await held.record() : undefined;
        if (kind === 'picture') {
            installImageAnnotationCanvasBoundary();
            expect(await held.call('action_execute', { actionId: COMPUTER_CAPTURE_ACTION_ID, input: {} }))
                .toMatchObject({ ok: true, result: { status: 'captured' } });
        }
        const requestedFile = kind === 'recording'
            ? { bytes: held.clip, name: 'Computer recording.mp4', mimeType: 'video/mp4' }
            : { bytes: new Uint8Array([9, 8, 7]), name: 'Picture.png', mimeType: 'image/png' };
        async function askForSend() {
            const answer = await held.call('sendSessionMessage', {
                sessionTitle: targetSleeps ? TARGET_TITLE : held.otherTitle,
                message: 'What is this?',
                reply: 'wait',
                heldItem: kind === 'recording' ? { kind, recordingId } : { kind },
            });
            expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true, kind: 'approval_request_created', voiceApprovalGuidance: 'tap_required' });
            if (!targetSleeps) expect(home.artifacts(held.serverId).list()).toEqual([]);
            return held.card(destinationServerId);
        }
        const card = await askForSend();
        if (recordingId) expect(await held.record()).not.toBe(recordingId);
        let interrupted = false;
        const finalized: unknown[] = [];
        const transfers: Array<Awaited<ReturnType<typeof sessionAttachmentsUploadFile>>> = [];
        upload.mockImplementation(async (request: Parameters<typeof sessionAttachmentsUploadFile>[0]) => {
            if (targetSleeps && !held.started.includes(TARGET)) throw new Error('The receiving Session has not started');
            const result = await sessionAttachmentsUploadFile({ ...request, transferContext: {
                kind: 'sessionBound', sessionId: request.sessionId,
                async call<T>(method: string, payload: unknown): Promise<T> {
                    const handler = handlers.get(method);
                    if (!handler) throw new Error(`Missing Session RPC handler ${method}`);
                    const response = await handler(payload);
                    if (method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK && !interrupted) {
                        expect(response).toMatchObject({ success: true });
                        interrupted = true;
                        throw new Error('connection_lost');
                    }
                    if (method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE) finalized.push(response);
                    return response as T;
                },
            } });
            transfers.push(result);
            return result;
        });

        expect(upload).not.toHaveBeenCalled();
        await card.approve();
        await held.ending();
        expect(upload).toHaveBeenCalledTimes(1);
        expect(transfers).toEqual([expect.objectContaining({ success: false, error: 'connection_lost' })]);
        expect(interrupted).toBe(true);
        expect(finalized).toEqual([]);
        expect(held.received).toEqual([]);

        await held.personSpeaks();
        const retry = await askForSend();
        expect(retry.artifactId).not.toBe(card.artifactId);
        await retry.approve();
        await vi.waitFor(() => expect(held.told).toHaveLength(2));
        expect(held.told[1]?.text).toContain('It is the Save button.');
        expect(upload).toHaveBeenCalledTimes(2);
        for (const [request] of upload.mock.calls) {
            expect(request).toMatchObject({
                sessionTarget: { ...destinationScope, sessionId: TARGET },
                file: { kind: 'memory', ...requestedFile },
            });
        }
        expect(held.receivedByHome).toEqual([destinationServerId]);
        expect(held.received).toHaveLength(1);
        expect(held.received[0]).toMatchObject({
            sessionId: TARGET, message: 'What is this?', reply: 'wait',
            structuredInput: { v: 1, sessionAttachments: [expect.anything()] },
        });
        const handle = SessionAttachmentHandleV1Schema.parse(held.received[0]?.structuredInput.sessionAttachments[0]);
        expect(finalized).toEqual([expect.objectContaining({ success: true, attachmentHandle: handle })]);
        const issued = receiver.resolveSessionAttachment(handle);
        expect(issued).not.toBeNull();
        expect(await readFile(issued!.filePath)).toEqual(Buffer.from(requestedFile.bytes));
        expect(held.started).toEqual(targetSleeps ? [TARGET] : []);
    });

    it('starts a sleeping Session before it hands over the recording', async () => {
        await held.end();
        held = await startCall({ targetSleeps: true });
        const receive = upload.getMockImplementation()!;
        // Only a running Session takes files.
        upload.mockImplementation(async request => held.started.includes(TARGET) ? receive(request) : { success: false, error: 'target_unavailable' });
        const card = await asks({ kind: 'recording', recordingId: await held.record() });
        await card.approve();
        expect((await held.ending()).text).toContain('It is the Save button.');
        expectOneMessage({ kind: 'memory', bytes: held.clip, name: 'Computer recording.mp4', mimeType: 'video/mp4' });
        expect(held.started).toEqual([TARGET]);
    });

    it('tells Voice that the Session answered, but not what, while recent messages are not shared', async () => {
        storage.setState(state => ({ settings: { ...state.settings, voice: { ...state.settings.voice,
            privacy: { ...state.settings.voice.privacy, shareRecentMessages: false } } } }));
        const card = await asks({ kind: 'recording', recordingId: await held.record() });
        await card.approve();
        const { text } = await held.ending();
        expect(text).toContain('"status":"replied"');
        expect(text).not.toContain('It is the Save button.');
        expect(text).toContain('Settings, Voice, Privacy & data');
    });

    it.each([false, true])('sends the original marked picture and text to the right Home after refusing a swap (reverse: %s)', async reverse => {
        await held.end();
        held = await startCall({ unnamed: false, secondHome: true, queueSends: true });
        installImageAnnotationCanvasBoundary();
        held.share.marks.present({ id: 'still', image: { width: 40, height: 30, scale: 1 }, uri: 'data:image/png;base64,AQID' });
        held.share.marks.update(held.share.marks.read()!.picture, 'person', [
            { id: 'box', kind: 'rectangle', rect: { x: 10, y: 10, width: 8, height: 8 }, color: 'red', size: 's' },
        ]);
        const run = held.createSendBarrier();
        const north = { serverId: held.serverId, sessionTitle: TARGET_TITLE, reply: 'none' };
        const south = { serverId: held.otherServerId!, sessionTitle: TARGET_TITLE, reply: 'none' };
        const picture = { kind: 'picture' };
        const originalNorth = { ...north, message: 'Inspect the picture.', heldItem: picture };
        const originalSouth = { ...south, message: 'Run the tests.' };
        const bad = { sessionTitle: 'Drafted notes', message: 17 };
        const order = (first: VoiceRealtimeJsonValue, second: VoiceRealtimeJsonValue) =>
            reverse ? [second, first] : [first, second];
        const pending = (serverId: string) => [...held.pendingByHome.get(serverId)!.enqueued.values()];
        await run('refused', [...order(originalNorth, originalSouth), bad]);
        const swapped = await run('swapped', order(
            { ...south, message: originalNorth.message, heldItem: picture },
            { ...north, message: originalSouth.message },
        ));
        expect(held.received).toEqual([]);
        expect(held.waiting()).toEqual([]);
        expect(upload).not.toHaveBeenCalled();
        expect(pending(held.serverId)).toEqual([]);
        expect(pending(south.serverId)).toEqual([]);

        const feedback = JSON.stringify(swapped.results.map(result => result.errorDetails));
        expect(feedback).toContain('repeat the first valid message and heldItem you gave for it unchanged');
        expect(feedback).not.toContain(originalNorth.message);

        const retried = run('original', [originalSouth, originalNorth]);
        const card = await held.card();
        held.replyEnds();
        await card.approve();
        await retried;
        expect((await held.ending()).text).toContain('"status":"accepted"');
        expect(pending(held.serverId)).toHaveLength(1);
        expect(pending(south.serverId)).toHaveLength(1);
        expect(pending(held.serverId)).toMatchObject([{ content: { t: 'plain', v: {
            content: { text: originalNorth.message },
            meta: { happierStructuredInputV1: { sessionAttachments: [{ sessionId: TARGET, id: 'uploaded-1' }] } },
        } } }]);
        expect(pending(south.serverId)).toMatchObject([{ content: { t: 'plain', v: { content: { text: originalSouth.message } } } }]);
        expect(pending(south.serverId)[0]?.content).not.toHaveProperty('v.meta.happierStructuredInputV1.sessionAttachments');
        expect(upload).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            sessionTarget: { ...held.scope, sessionId: TARGET },
            file: expect.objectContaining({ bytes: Uint8Array.of(9, 8, 7), mimeType: 'image/png' }),
        }));
    });

    it.each(['named', 'unnamed'] as const)('sends the marked picture with covers and marks drawn in, and brings the answer back (%s)', async route => {
        if (route === 'named') {
            await held.end();
            held = await startCall({ unnamed: false });
        }
        const canvas = installImageAnnotationCanvasBoundary();
        held.share.marks.present({ id: 'still', image: { width: 40, height: 30, scale: 1 }, uri: 'data:image/png;base64,AQID' });
        held.share.marks.update(held.share.marks.read()!.picture, 'person', [
            { id: 'cover', kind: 'blur', rect: { x: 1, y: 1, width: 8, height: 8 }, size: 's' },
            { id: 'box', kind: 'rectangle', rect: { x: 10, y: 10, width: 8, height: 8 }, color: 'red', size: 's' },
        ] as Parameters<typeof held.share.marks.update>[2]);
        const card = await asks({ kind: 'picture' });
        held.replyEnds();
        await card.approve();
        expect((await held.ending()).text).toContain('It is the Save button.');
        // The one encoded picture is the file: the frame, then the person's box, then the opaque cover.
        expect(canvas.encodeCount()).toBe(1);
        expect(canvas.events).toEqual(['drawImage', 'vectorStroke', 'opaqueFill']);
        expectOneMessage({ kind: 'memory', bytes: new Uint8Array([9, 8, 7]), mimeType: 'image/png' });
    });

    it('reviews an explicitly requested unmarked picture and refuses a picture from ordinary conversation', async () => {
        installImageAnnotationCanvasBoundary();
        expect(await held.automaticPicture()).toMatchObject({ ok: true, result: { status: 'captured' } });
        expect(await held.send({ kind: 'picture' })).toMatchObject({
            ok: false, details: { reason: 'held_item_unavailable' },
        });
        expect(upload).not.toHaveBeenCalled();
        expect(await held.call('action_execute', { actionId: COMPUTER_CAPTURE_ACTION_ID, input: {} }))
            .toMatchObject({ ok: true, result: { status: 'captured' } });
        const card = await asks({ kind: 'picture' });
        expect(card.request).toMatchObject({ preview: { summary: t('voicePresence.heldPicture.screen') } });
        expect(upload).not.toHaveBeenCalled();
        await card.approve();
        expect((await held.ending()).text).toContain('It is the Save button.');
        expectOneMessage({ kind: 'memory', bytes: new Uint8Array([9, 8, 7]), name: 'Picture.png', mimeType: 'image/png' });
    });

    it.each<{
        edit: string;
        pictures: readonly ('clear' | 'interact' | 'automatic' | 'chosen')[];
        cover?: boolean;
        undo?: boolean;
        leaveAfter?: boolean;
        uploads: number;
    }>([
        { edit: 'edits the displayed picture', pictures: [], uploads: 0 },
        { edit: 'leaves an edited picture', pictures: [], leaveAfter: true, uploads: 0 },
        { edit: 'undoes an edit before leaving', pictures: [], leaveAfter: true, undo: true, uploads: 1 },
        { edit: 'refreshes the live picture', pictures: ['automatic'], cover: false, uploads: 1 },
        { edit: 'requests another picture', pictures: ['chosen'], cover: false, uploads: 1 },
        { edit: 'edits a refreshed picture', pictures: ['automatic'], uploads: 0 },
        { edit: 'edits after two refreshes', pictures: ['automatic', 'automatic'], uploads: 0 },
        { edit: 'undoes a mark on a refreshed picture', pictures: ['automatic'], cover: false, undo: true, uploads: 1 },
        { edit: 'leaves and edits the next picture', pictures: ['clear', 'automatic'], uploads: 0 },
        { edit: 'interacts and edits the next picture', pictures: ['interact', 'automatic'], uploads: 0 },
        { edit: 'requests, refreshes and edits another picture', pictures: ['chosen', 'automatic'], uploads: 0 },
    ])('settles the waiting picture after the person $edit', async ({ pictures, undo, leaveAfter, cover: shouldCover = true, uploads }) => {
        const canvas = installImageAnnotationCanvasBoundary();
        const takePicture = async (mode: 'chosen' | 'automatic') => {
            const previous = held.share.marks.read()?.picture.id;
            const result = mode === 'chosen' ? await held.call('action_execute', { actionId: COMPUTER_CAPTURE_ACTION_ID, input: {} })
                : await held.automaticPicture();
            expect(result).toMatchObject({ ok: true, result: { status: 'captured' } });
            const picture = held.share.marks.read()!.picture;
            expect(picture.id).not.toBe(previous);
            expect(!!picture.chosen).toBe(mode === 'chosen');
        };
        await takePicture('chosen');
        const card = await asks({ kind: 'picture' });
        const cover = { id: 'cover', kind: 'blur', rect: { x: 1, y: 1, width: 8, height: 8 }, size: 's' } as const;
        const leave = () => {
            held.share.marks.present(null);
            expect(held.share.marks.readChosen()).toBeNull();
        };
        for (const step of pictures) {
            if (step === 'clear') leave();
            else if (step === 'interact') {
                await held.interactWithPicture();
                expect(held.share.marks.readChosen()).toBeNull();
            } else await takePicture(step);
        }
        if (shouldCover || undo) {
            const picture = held.share.marks.read()!.picture;
            const mark = shouldCover ? cover : { ...cover, kind: 'rectangle', color: 'blue' } as const;
            expect(held.share.marks.update(picture, 'person', [mark])).toBe(true);
            if (undo) expect(held.share.marks.update(picture, 'person', [])).toBe(true);
        }
        if (leaveAfter) leave();
        expect(held.share.signal.aborted).toBe(false);
        expect(card.status()).toBe('open');
        expect(held.waiting()).toEqual([card.artifactId]);
        expect(upload).not.toHaveBeenCalled();
        await card.approve();
        const ending = await held.ending();
        expect(upload).toHaveBeenCalledTimes(uploads);
        expect(held.received).toHaveLength(uploads);
        if (!uploads) {
            expect(ending).toEqual({ text: expect.stringContaining('reviewed_picture_changed'), continues: false });
            held.told.splice(0);
            expect(await held.call('action_execute', { actionId: COMPUTER_CAPTURE_ACTION_ID, input: {} }))
                .toMatchObject({ ok: true, result: { status: 'captured' } });
            expect(held.share.marks.update(held.share.marks.read()!.picture, 'person', [cover])).toBe(true);
            const next = await asks({ kind: 'picture' });
            await next.approve();
            await held.ending();
            expect(canvas.events).toContain('opaqueFill');
            expectOneMessage({ kind: 'memory', bytes: new Uint8Array([9, 8, 7]), name: 'Marked picture.png', mimeType: 'image/png' });
        }
    });

    it('settles the waiting recording after the person edits a picture', async () => {
        const card = await asks({ kind: 'recording', recordingId: await held.record() });
        expect(await held.automaticPicture()).toMatchObject({ ok: true, result: { status: 'captured' } });
        const picture = held.share.marks.read()!.picture;
        const mark = { id: 'cover', kind: 'blur', rect: { x: 1, y: 1, width: 8, height: 8 }, size: 's' } as const;
        expect(held.share.marks.update(picture, 'person', [mark])).toBe(true);
        expect(card.status()).toBe('open');
        expect(held.waiting()).toEqual([card.artifactId]);
        expect(upload).not.toHaveBeenCalled();
        await card.approve();
        await held.ending();
        expectOneMessage({ kind: 'memory', bytes: held.clip, name: 'Computer recording.mp4', mimeType: 'video/mp4' });
    });

    it.each(['text', 'picture'] as const)('keeps equal %s sends to the same Session ID on two Homes independently reviewable', async kind => {
        await held.end();
        held = await startCall({ unnamed: false, secondHome: true });
        const otherServerId = held.otherServerId!;
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'ask');
        await home.setActionPolicy(otherServerId, 'session.message.send', 'voice', 'ask');
        const input = { message: 'What is this?', ...(kind === 'picture' ? { heldItem: { kind: 'picture' } } : {}) };
        if (kind === 'picture') {
            installImageAnnotationCanvasBoundary();
            expect(await held.call('action_execute', { actionId: COMPUTER_CAPTURE_ACTION_ID, input: {} }))
                .toMatchObject({ ok: true, result: { status: 'captured' } });
        }
        const source = await held.call('sendSessionMessage', { ...input, sessionTitle: TARGET_TITLE });
        expect(source).toMatchObject({ ok: true, kind: 'approval_request_created', artifactId: expect.any(String) });
        const destination = await held.call('sendSessionMessage', { ...input, sessionTitle: held.otherTitle });
        expect(destination).toMatchObject({ ok: true, kind: 'approval_request_created', artifactId: expect.any(String) });
        expect(destination.artifactId).not.toBe(source.artifactId);
        expect(held.waiting()).toEqual([source.artifactId, destination.artifactId]);
        expect(upload).not.toHaveBeenCalled();
        for (const [serverId, artifactId] of [[held.serverId, source.artifactId], [otherServerId, destination.artifactId]] as const) {
            expect(ApprovalRequestSchema.parse(JSON.parse(home.artifacts(serverId).readPlainBody(artifactId) ?? 'null'))).toMatchObject({ status: 'open' });
            expect(await createDefaultActionExecutor().execute('approval.request.decide', { artifactId, decision: 'reject' },
                { surface: 'ui', authority: 'present_user', serverId })).toMatchObject({ ok: true, result: { status: 'rejected' } });
        }
        expect(held.received).toEqual([]);
    });

    it.each([{ kind: 'picture' }, { kind: 'recording', recordingId: 'never-recorded' }])('refuses when the call holds no such item: %j', async heldItem => {
        // The bare code reads as an unreachable Session to Voice.
        expect(await held.send(heldItem)).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'held_item_unavailable' } });
        expect(upload).not.toHaveBeenCalled();
        expect(held.received).toEqual([]);
    });

    it('says what is missing when a recording was meant and the picture has no marks', async () => {
        await held.record();
        expect(await held.send({ kind: 'picture' })).toMatchObject({ ok: false, details: { reason: 'held_item_unavailable',
            explanation: expect.stringContaining('last recording') } });
    });

    it('offers Voice the held item and no attachment field that every Voice send refuses', async () => {
        const described = JSON.stringify(await held.call('getActionSpec', { id: 'session.message.send' }));
        expect(described).toContain('heldItem');
        for (const field of ['attachments', 'structuredInput', 'forgeEvidence']) expect(described).not.toContain(`"${field}"`);
    });

    it('takes the card back on Stop, so a later tap sends nothing', async () => {
        const recordingId = await held.record();
        const reply = await held.inReply('sendSessionMessage', { sessionTitle: null, message: 'What is this?', reply: 'wait',
            heldItem: { kind: 'recording', recordingId } });
        const card = await held.card();
        // Answered with the words that say nothing was sent yet, while the card waits.
        const answer = await reply.answer;
        expect(answer).toMatchObject({ status: 'success' });
        expect(JSON.stringify(answer)).toContain(t('voiceSurface.approvalTapRequired'));
        reply.stop();
        await vi.waitFor(() => expect(card.status()).toBe('canceled'));
        await card.approve();
        expect(held.waiting()).toEqual([]);
        expect(held.told).toEqual([]);
        expect(card.status()).toBe('canceled');
        expect(upload).not.toHaveBeenCalled();
        expect(held.received).toEqual([]);
    });

    it('finishes a send the person already approved when they stop the reply', async () => {
        const recordingId = await held.record();
        let uploadDone = () => {};
        const uploading = new Promise<void>(resolve => { uploadDone = resolve; });
        const finish = upload.getMockImplementation()!;
        upload.mockImplementation(async request => { await uploading; return finish(request); });
        const reply = await held.inReply('sendSessionMessage', { sessionTitle: null, message: 'What is this?', reply: 'wait',
            heldItem: { kind: 'recording', recordingId } });
        const approving = (await held.card()).approve();
        await vi.waitFor(() => expect(upload).toHaveBeenCalled());
        reply.stop();
        uploadDone();
        await approving;
        expect(await held.ending()).toEqual({ text: expect.stringContaining('It is the Save button.'), continues: false });
        expectOneMessage({ kind: 'memory', bytes: held.clip, name: 'Computer recording.mp4', mimeType: 'video/mp4' });
    });

    /** The Home has the answer that came after the wait for it ended. */
    const holdLateAnswer = (localId: string, answer: string, seq = 1, preceding: readonly string[] = [], respondAfter?: Promise<void>) => {
        const path = `/v2/sessions/${TARGET}/messages/by-local-id/${localId}`;
        const turnId = `late-turn-${seq}`;
        home.answer(held.serverId, path, { respondAfter, body: { message: {
            id: `late-input-${seq}`, seq, localId, createdAt: 1, updatedAt: 1, acceptedTurnId: turnId,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Tell me the result' } } },
            turn: { turnId, status: 'completed', startedAt: 1, updatedAt: 2, terminalAt: 2,
                transcriptAnchors: { startUserMessageSeq: seq, endSeqInclusive: seq + 1, finalAssistantMessageSeq: seq + 1 } },
        } } });
        home.answer(held.serverId, `/v1/sessions/${TARGET}/messages`, { body: {
            hasMore: false, nextAfterSeq: null, messages: [...preceding, answer].map((text, index) => ({
                id: `late-answer-${index + 1}`, seq: 2 * (index + 1), localId: null, sidechainId: null, createdAt: 2, updatedAt: 2,
                content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'text', text } } } },
            })),
        } });
        return path;
    };

    it('reports the completed turn while the next turn still waits', async () => {
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'allowed');
        const address = { serverId: held.serverId, sessionId: TARGET };
        const send = (message: string) => held.inReply('sendSessionMessage', { sessionTitle: null, message, reply: 'wait' }, true);
        const first = held.holdSessionReplyTimeout(TARGET, 'prior-turn-input');
        const firstAnswer = 'The migration finished.';
        const secondAnswer = 'The backup finished.';
        try {
            const firstReply = await send('Check the migration');
            expect(await firstReply.answer).toMatchObject({ status: 'success', output: { status: 'awaiting_reply' } });
            first.release();
            expect(await firstReply.settlement).toMatchObject({ status: 'error', errorCode: 'session_reply_timeout' });
            const next = held.holdSessionReplyTimeout(TARGET, 'next-turn-input');
            try {
                const nextReply = await send('Check the backup next');
                expect(await nextReply.answer).toMatchObject({ status: 'success', output: { status: 'awaiting_reply' } });
                holdLateAnswer(first.localId, firstAnswer);
                await voiceHooks.onReady(address);
                expect(held.told).toEqual([{ text: expect.stringContaining(firstAnswer), continues: false }]);

                holdLateAnswer(next.localId, secondAnswer, 3, [firstAnswer]);
                next.release();
                expect(await nextReply.settlement).toMatchObject({ status: 'error', errorCode: 'session_reply_timeout' });
                await voiceHooks.onReady(address);
                expect(held.told).toEqual([
                    { text: expect.stringContaining(firstAnswer), continues: false },
                    { text: expect.stringContaining(secondAnswer), continues: false },
                ]);
            } finally {
                next.release();
            }
        } finally {
            first.release();
        }
    });

    it.each(['before', 'after'] as const)('delivers a direct Allowed answer when Ready lands %s the timeout', async order => {
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'allowed');
        const address = { serverId: held.serverId, sessionId: TARGET };
        const timeout = held.holdSessionReplyTimeout(TARGET);
        const answer = 'The migration check failed.';
        const path = holdLateAnswer(timeout.localId, answer);
        try {
            const reply = await held.inReply('sendSessionMessage', { sessionTitle: null, message: 'Tell me the result', reply: 'wait' });
            await vi.waitFor(() => expect(held.received).toHaveLength(1));
            if (order === 'before') await voiceHooks.onReady(address);
            timeout.release();
            expect(await reply.answer).toMatchObject({ status: 'error', errorCode: 'session_reply_timeout' });
            if (order === 'after') await voiceHooks.onReady(address);
            await vi.waitFor(() => expect(held.told).toEqual([{ text: expect.stringContaining(answer), continues: false }]));
            expect(home.requestsFor(path)).toHaveLength(1);
        } finally {
            timeout.release();
        }
    });

    it.each(['ready before timeout', 'stop before timeout', 'stop after timeout', 'ready after timeout'] as const)(
        'settles a Hosted wait with %s', async order => {
            await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'allowed');
            const address = { serverId: held.serverId, sessionId: TARGET };
            const timeout = held.holdSessionReplyTimeout(TARGET);
            const answer = 'The migration check failed.';
            const path = holdLateAnswer(timeout.localId, answer);
            const initialReads = home.requestsFor(path).length;
            const reply = await held.inReply('sendSessionMessage', { sessionTitle: null, message: 'Tell me the result', reply: 'wait' }, true);
            expect(await reply.answer).toMatchObject({ status: 'success', output: { status: 'awaiting_reply' } });
            try {
                if (order === 'ready before timeout') await voiceHooks.onReady(address);
                if (order === 'stop before timeout') reply.stop();
                timeout.release();
                expect(await reply.settlement).toMatchObject({ status: 'error', errorCode: 'session_reply_timeout' });
                if (order === 'stop after timeout') reply.stop();
                if (order !== 'ready before timeout') await voiceHooks.onReady(address);
                if (order.startsWith('stop')) {
                    expect(home.requestsFor(path)).toHaveLength(initialReads);
                    expect(held.told).toEqual([]);
                } else {
                    await vi.waitFor(() => expect(held.told).toEqual([{ text: expect.stringContaining(answer), continues: false }]));
                    expect(home.requestsFor(path)).toHaveLength(initialReads + 1);
                }
                expect(held.received).toHaveLength(1);
            } finally {
                timeout.release();
            }
        },
    );

    it.each([
        ['message', 'ready before timeout'],
        ['message', 'ready after timeout'],
        ['held recording', 'ready after timeout'],
        ['message', 'stop after timeout'],
    ] as const)(
        'says where an approved %s went with %s', async (kind, order) => {
            await held.end();
            voiceHooks.onVoiceStopped();
            held = await startCall({ unnamed: false });
            await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'ask');
            const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
            const { settings, applySettingsLocal } = storage.getState();
            applySettingsLocal(normalizeVoiceSettingsLocalDelta({ voice: { ...settings.voice,
                privacy: { ...settings.voice.privacy, shareSessionSummary: true } } }, settings));
            const address = { serverId: held.serverId, sessionId: TARGET };
            const timeout = held.holdSessionReplyTimeout(TARGET);
            onTestFinished(() => { timeout.release(); voiceHooks.onVoiceStopped(); });
            const answer = 'The migration check failed.';
            const path = holdLateAnswer(timeout.localId, answer);
            const reads = home.requestsFor(path).length;
            const heldItem = kind === 'held recording'
                ? { kind: 'recording', recordingId: await held.record() }
                : undefined;
            const reply = await held.inReply('sendSessionMessage', {
                sessionTitle: TARGET_TITLE, message: 'Tell me the result', reply: 'wait', ...(heldItem ? { heldItem } : {}),
            }, true);
            const approving = (await held.card()).approve();
            await vi.waitFor(() => expect(held.received).toHaveLength(1));
            if (order === 'ready before timeout') await voiceHooks.onReady(address);
            expect(held.told).toEqual([]);
            timeout.release();
            await approving;
            await vi.waitFor(() => expect(held.told.length).toBeGreaterThan(0));
            expect(held.told[0]?.text).toContain(t('voiceSurface.sessionSendQueued', { title: TARGET_TITLE }));
            expect(held.told[0]?.text).toContain(t('session.askRecord.noAnswerYet'));
            if (order === 'stop after timeout') {
                reply.stop();
                await voiceHooks.onReady(address);
                expect(home.requestsFor(path)).toHaveLength(reads);
                expect(held.told).toHaveLength(1);
                return;
            }
            if (order === 'ready after timeout') await voiceHooks.onReady(address);
            await vi.waitFor(() => expect(held.told).toHaveLength(2));
            expect(held.told[1]?.text).toContain(answer);
            expect(held.told[1]?.text).toContain(TARGET_TITLE);
            expect(held.received).toHaveLength(1);
        },
    );

    it.each([
        ['one turn', 'text context', false, false, false, false],
        ['one turn', 'announcement', false, false, false, false],
        ['one turn', 'text context', true, false, false, false],
        ['two turns', 'text context', false, false, false, false],
        ['one turn', 'text context', false, true, false, false],
        ['one turn', 'announcement', false, true, false, false],
        ['two turns', 'text context', false, true, false, false],
        ['one turn', 'text context', false, true, true, false],
        ['one turn', 'text context', false, true, false, true],
    ] as const)('delivers late answers from %s through %s (first question stopped: %s, Ready first: %s, first settles first: %s, late steer receipt: %s)',
    async (turns, channel, stopFirst, readyFirst, firstSettlesFirst, lateSteerReceipt) => {
        if (channel === 'announcement') {
            await held.end();
            held = await startCall({ announceAnswers: true });
        }
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'allowed');
        const address = { serverId: held.serverId, sessionId: TARGET };
        const first = held.holdSessionReplyTimeout(TARGET, 'two-waits-first');
        const send = (message: string) => held.inReply('sendSessionMessage', { sessionTitle: null, message, reply: 'wait' }, true);
        const firstReply = await send('First question');
        expect(await firstReply.answer).toMatchObject({ status: 'success', output: { status: 'awaiting_reply' } });
        const second = held.holdSessionReplyTimeout(TARGET, 'two-waits-second');
        try {
            const secondReply = await send('Second question');
            expect(await secondReply.answer).toMatchObject({ status: 'success', output: { status: 'awaiting_reply' } });
            const firstAnswer = 'The first reply.';
            const secondAnswer = 'The second reply.';
            const firstPath = holdLateAnswer(first.localId, firstAnswer);
            const secondPath = holdLateAnswer(second.localId, secondAnswer, 3, [firstAnswer]);
            if (turns === 'one turn') {
                const turnId = 'incumbent-turn';
                const steerSeq = lateSteerReceipt ? 70 : 64;
                const turn = { turnId, status: 'completed', startedAt: 1, updatedAt: 2, terminalAt: 2,
                    transcriptAnchors: { startUserMessageSeq: 62, userMessageSeqs: [62, steerSeq],
                        endSeqInclusive: lateSteerReceipt ? steerSeq : 69, finalAssistantMessageSeq: 68 } };
                for (const [seq, localId, path, acceptedTurnKind] of [
                    [62, first.localId, firstPath, 'start'], [steerSeq, second.localId, secondPath, 'steer'],
                ] as const) {
                    home.answer(held.serverId, path, { body: { message: {
                        id: localId, seq, localId, createdAt: 1, updatedAt: 1, acceptedTurnId: turnId, acceptedTurnKind, turn,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Tell me the result' } } },
                    } } });
                }
                const row = (seq: number, content: Record<string, unknown>, meta?: Record<string, unknown>) => ({
                    id: `row-${seq}`, seq, localId: null, sidechainId: null, createdAt: 2, updatedAt: 2,
                    content: { t: 'plain', v: { role: 'agent', content, ...(meta ? { meta } : {}) } },
                });
                const acp = (data: Record<string, unknown>) => ({ type: 'acp', agentId: 'claude', data });
                home.answer(held.serverId, `/v1/sessions/${TARGET}/messages`, { body: {
                    hasMore: false, nextAfterSeq: null, messages: [
                        row(63, acp({ type: 'text', text: `${firstAnswer} See /private/voice/notes.txt` })),
                        row(65, acp({ type: 'message', message: 'Progress should stay in the Session.', phase: 'commentary' })),
                        row(66, acp({ type: 'thinking', text: 'Thinking should stay in the Session.' })),
                        row(67, acp({ type: 'tool-result', output: 'Tool output should stay in the Session.' })),
                        row(68, acp({ type: 'text', text: secondAnswer })),
                        row(69, { type: 'event', data: { type: 'task_complete' } }),
                        row(71, acp({ type: 'text', text: 'The next turn should stay in the Session.' })),
                    ],
                } });
            }
            if (readyFirst) await voiceHooks.onReady(address);
            const releases = firstSettlesFirst ? [[first, firstReply], [second, secondReply]] as const
                : [[second, secondReply], [first, firstReply]] as const;
            for (const [timeout, reply] of releases) {
                timeout.release();
                expect(await reply.settlement).toMatchObject({ status: 'error', errorCode: 'session_reply_timeout' });
                if (readyFirst) await new Promise<void>(resolve => setImmediate(resolve));
            }
            if (stopFirst) firstReply.stop();
            if (!readyFirst) await voiceHooks.onReady(address);
            expect(home.requestsFor(firstPath)).toHaveLength(stopFirst ? 0 : 1);
            expect(home.requestsFor(secondPath)).toHaveLength(1);
            const reports = channel === 'announcement' ? held.announced : held.told.map(report => report.text);
            if (channel === 'announcement') expect(held.told).toEqual([]);
            const addsEarlierRows = turns === 'one turn' && !firstSettlesFirst && reports.length === 2;
            if (readyFirst && turns === 'one turn') expect(addsEarlierRows).toBe(!firstSettlesFirst);
            expect(reports).toHaveLength(turns === 'two turns' || addsEarlierRows ? 2 : 1);
            const sent = reports.join('\n');
            expect(sent.split(secondAnswer)).toHaveLength(2);
            expect(sent.split(firstAnswer)).toHaveLength(stopFirst ? 1 : 2);
            if (addsEarlierRows) {
                expect(reports[0]).toContain(secondAnswer);
                expect(reports[1]).toContain(firstAnswer);
            }
            if (turns === 'one turn' && !stopFirst) {
                if (!addsEarlierRows) expect(sent).toMatch(/The first reply\.[^]*The second reply\./);
                if (!readyFirst) expect(sent).toContain(TARGET_TITLE);
                expect(sent).not.toContain('/private/voice/notes.txt');
                expect(sent).not.toContain('should stay in the Session');
            }
            expect(held.received).toHaveLength(2);
        } finally {
            first.release();
            second.release();
        }
    });

    it.each([[2, false], [20, false], [2, true]] as const)('delivers a batch of %i Session answers (stop=%s)', async (count, stop) => {
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'allowed');
        const address = { serverId: held.serverId, sessionId: TARGET };
        const firstResponse = createDeferred<void>();
        const middleResponse = createDeferred<void>();
        const waits: { path: string; reply: Awaited<ReturnType<typeof held.inReply>> }[] = [];
        const answers = Array.from({ length: count }, (_, index) => `Check ${index + 1} is complete.`);
        for (const [index, answer] of answers.entries()) {
            const timeout = held.holdSessionReplyTimeout(TARGET, `batch-${index}`);
            try {
                const reply = await held.inReply('sendSessionMessage', { sessionTitle: null, message: answer, reply: 'wait' }, true);
                expect(await reply.answer).toMatchObject({ status: 'success', output: { status: 'awaiting_reply' } });
                timeout.release();
                expect(await reply.settlement).toMatchObject({ status: 'error', errorCode: 'session_reply_timeout' });
                const path = holdLateAnswer(timeout.localId, answer, index * 2 + 1, answers.slice(0, index),
                    index === 0 ? firstResponse.promise : count > 2 && index === 1 ? middleResponse.promise : undefined);
                waits.push({ path, reply });
            } finally {
                timeout.release();
            }
        }

        const reads = () => ({
            originals: waits.reduce((sum, { path }) => sum + home.requestsFor(path).length, 0),
            transcripts: home.requests.filter(({ path }) => path.startsWith(`/v1/sessions/${TARGET}/messages?`)).length,
            sessions: home.requests.filter(({ path }) => path === `/v2/sessions/${TARGET}?accessProjectionVersion=1`).length,
        });
        const before = reads();
        const ready = voiceHooks.onReady(address);
        let beforeFirstReleased: string[] = [];
        try {
            if (count > 2) {
                await vi.waitFor(() => expect(held.told).toHaveLength(count - 2));
                expect(held.told.map(({ text }) => text)).toEqual(expect.arrayContaining(answers.slice(2).map(text => expect.stringContaining(text))));
                middleResponse.resolve();
            }
            await vi.waitFor(() => expect(held.told).toHaveLength(count - 1));
            beforeFirstReleased = held.told.map(({ text }) => text);
            if (stop) waits[0]!.reply.stop();
        } finally {
            middleResponse.resolve();
            firstResponse.resolve();
            await ready;
        }
        const after = reads();
        expect({ originals: after.originals - before.originals, transcripts: after.transcripts - before.transcripts,
            sessions: after.sessions - before.sessions }).toEqual({ originals: count, transcripts: count - Number(stop), sessions: 1 });
        expect(beforeFirstReleased.at(-1)).toContain(answers[1]);
        expect(held.told.map(({ text }) => text)).toEqual(stop
            ? beforeFirstReleased : [...beforeFirstReleased, expect.stringContaining(answers[0])]);
    });

    it.each(['ready', 'stopped'] as const)('settles a Local wait with %s', async order => {
        const { runVoiceAgentTurnWithTools } = await import('../local/runVoiceAgentTurnWithTools');
        const { attachVoiceAgentActionEffectId } = await import('../agent/types');
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'allowed');
        const address = { serverId: held.serverId, sessionId: TARGET };
        const timeout = held.holdSessionReplyTimeout(TARGET, 'local-wait-' + order);
        const answer = 'The migration check failed.';
        const path = holdLateAnswer(timeout.localId, answer);
        const waiting = createDeferred<void>();
        const stop = new AbortController();
        const sendTurn = vi.fn<Parameters<typeof runVoiceAgentTurnWithTools>[0]['voiceAgentSessions']['sendTurn']>();
        sendTurn.mockResolvedValueOnce({ assistantText: '', actions: [attachVoiceAgentActionEffectId({
            t: 'sendSessionMessage', args: { sessionTitle: null, message: 'Tell me the result', reply: 'wait' },
        }, 'local-send-result-' + order)] }).mockResolvedValue({ assistantText: '' });
        const turn = runVoiceAgentTurnWithTools({
            sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, userText: 'Ask for the result.', durableLocalId: 'local-wait-person-' + order,
            currentToolSessionAddress: address, signal: stop.signal, voiceAgentSessions: { sendTurn },
            playHostText: async () => { waiting.resolve(); return { status: 'completed' }; },
        });
        // Stop is allowed to cancel the Local turn while the Machine finishes the admitted send.
        const settled = turn.catch(error => { if (!stop.signal.aborted) throw error; });
        try {
            await Promise.race([waiting.promise, settled]);
            await vi.waitFor(() => expect(held.received).toHaveLength(1));
            let stopped: Promise<void> | undefined;
            if (order === 'stopped') {
                const { stopVoiceSessionSharedWork } = await import('../session/voiceSessionStore');
                stopped = stopVoiceSessionSharedWork('stop');
                stop.abort();
            } else await voiceHooks.onReady(address);
            timeout.release();
            await stopped;
            await settled;
            if (order === 'ready') {
                await vi.waitFor(() => expect(held.told).toEqual([{ text: expect.stringContaining(answer), continues: false }]));
                await voiceHooks.onReady(address);
                expect(home.requestsFor(path)).toHaveLength(1);
            } else {
                await voiceHooks.onReady(address);
                expect(held.told).toEqual([]);
                expect(home.requestsFor(path)).toHaveLength(0);
            }
        } finally {
            timeout.release();
            await settled;
        }
    });

    it('reads three staggered waits when the Home catches up with Ready', async () => {
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'allowed');
        const address = { serverId: held.serverId, sessionId: TARGET };
        const ids = ['lagging-first', 'lagging-second', 'lagging-third'];
        const answer = 'All three checks finished.';
        const waits = [];
        const pathFor = (id: string) => `/v2/sessions/${TARGET}/messages/by-local-id/${id}`;
        const publish = (status: 'in_progress' | 'completed') => {
            const turnId = 'lagging-turn';
            for (const [index, localId] of ids.entries()) {
                const seq = index + 1;
                home.answer(held.serverId, pathFor(localId), { body: { message: {
                    id: localId, seq, localId, createdAt: 1, updatedAt: 1, acceptedTurnId: turnId,
                    acceptedTurnKind: index === 0 ? 'start' : 'steer',
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Run a check' } } },
                    turn: { turnId, status, startedAt: 1, updatedAt: 2,
                        ...(status === 'completed' ? { terminalAt: 2 } : {}),
                        transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1, 2, 3],
                            ...(status === 'completed' ? { endSeqInclusive: 4, finalAssistantMessageSeq: 4 } : {}) } },
                } } });
            }
        };
        try {
            for (const localId of ids) {
                const timeout = held.holdSessionReplyTimeout(TARGET, localId);
                const reply = await held.inReply('sendSessionMessage', { sessionTitle: null, message: localId, reply: 'wait' }, true);
                waits.push({ timeout, reply });
                expect(await reply.answer).toMatchObject({ status: 'success', output: { status: 'awaiting_reply' } });
            }
            const transcriptPath = '/v1/sessions/' + TARGET + '/messages';
            home.answer(held.serverId, transcriptPath, { body: { hasMore: false, nextAfterSeq: null, messages: [{
                id: 'check-answer', seq: 4, localId: null, sidechainId: null, createdAt: 2, updatedAt: 2,
                content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'claude', data: { type: 'text', text: answer } } } },
            }] } });
            publish('in_progress');
            await voiceHooks.onReady(address);
            for (const [index, { timeout, reply }] of waits.entries()) {
                if (index === waits.length - 1) publish('completed');
                timeout.release();
                expect(await reply.settlement).toMatchObject({ status: 'error', errorCode: 'session_reply_timeout' });
                await new Promise<void>(resolve => setImmediate(resolve));
            }
            expect(held.told).toEqual([{ text: expect.stringContaining(answer), continues: false }]);
            expect(ids.map(id => home.requestsFor(pathFor(id)).length)).toEqual([3, 2, 1]);
        } finally {
            for (const { timeout } of waits) timeout.release();
        }
    });

    it('names each destination when two Hosted sends time out in reverse order', async () => {
        await held.end();
        held = await startCall({ unnamed: false });
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'allowed');
        const { normalizeVoiceSettingsLocalDelta } = await import('@/sync/domains/settings/voiceSettingsPersistence');
        const { settings, applySettingsLocal } = storage.getState();
        applySettingsLocal(normalizeVoiceSettingsLocalDelta({ voice: { ...settings.voice,
            privacy: { ...settings.voice.privacy, shareSessionSummary: true } } }, settings));
        const blue = held.holdSessionReplyTimeout(TARGET);
        const open = held.holdSessionReplyTimeout(OPEN);
        try {
            const first = await held.inReply('sendSessionMessage', { sessionTitle: TARGET_TITLE, message: 'First question', reply: 'wait' }, true);
            const firstWaiting = await first.answer;
            expect(firstWaiting, JSON.stringify(firstWaiting)).toMatchObject({ status: 'success', output: { status: 'awaiting_reply' } });
            const second = await held.inReply('sendSessionMessage', { sessionTitle: 'Open notes', message: 'Second question', reply: 'wait' }, true);
            const secondWaiting = await second.answer;
            expect(secondWaiting, JSON.stringify(secondWaiting)).toMatchObject({ status: 'success', output: { status: 'awaiting_reply' } });
            open.release();
            const openResult = await second.settlement;
            blue.release();
            const blueResult = await first.settlement;
            expect(held.received.map(message => message.sessionId)).toEqual([TARGET, OPEN]);
            expect(openResult.summary, JSON.stringify(openResult)).toContain('Open notes');
            expect(openResult.summary).not.toContain(TARGET_TITLE);
            expect(blueResult.summary, JSON.stringify(blueResult)).toContain(TARGET_TITLE);
            expect(blueResult.summary).not.toContain('Open notes');
        } finally {
            blue.release();
            open.release();
        }
    });

    it.each(['stay on the call', 'hang up'] as const)('sends and settles a late approval for the named Session after changing views (%s)', async next => {
        await held.end();
        voiceHooks.onVoiceStopped();
        held = await startCall({ unnamed: false, secondHome: true });
        const address = { serverId: held.serverId, sessionId: TARGET };
        const ready = async (id: string, text: string) => {
            await voiceHooks.onReady(address, [{ kind: 'agent-text', id, localId: null, text, createdAt: Date.now() }]);
        };
        const finishUpload = createDeferred<void>();
        const releaseAnswer = next === 'stay on the call' ? held.holdSessionAnswer() : () => {};
        const finish = upload.getMockImplementation()!;
        upload.mockImplementation(async request => { await finishUpload.promise; return finish(request); });
        try {
            held.worksWith(OPEN);
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress(address);
            if (next === 'stay on the call') {
                await ready('before', 'The previous turn got through.');
                expect(held.told).toEqual([{ text: expect.stringContaining('The previous turn got through.'), continues: false }]);
                held.told.length = 0;
            }
            const recordingId = await held.record();
            const reply = await held.inReply('sendSessionMessage', { sessionTitle: TARGET_TITLE, message: 'What is this?', reply: 'wait',
                heldItem: { kind: 'recording', recordingId } }, true);
            const card = await held.card();
            expect(await reply.answer).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
            expect(held.received).toEqual([]);
            held.worksWith(DRAFTED);
            voiceHooks.onSessionFocus({ serverId: held.serverId, sessionId: DRAFTED });
            const approving = card.approve();
            await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
            if (next === 'hang up') held.hangUp();
            finishUpload.resolve();
            await vi.waitFor(() => expect(held.receivedByHome).toEqual([held.serverId]));
            expectOneMessage({ kind: 'memory', bytes: held.clip, name: 'Computer recording.mp4', mimeType: 'video/mp4' });
            if (next === 'hang up') {
                expect(await approving).toMatchObject({ ok: true });
                await vi.waitFor(() => expect(card.read().execution).toMatchObject({ ok: true, result: { status: 'replied', outcome: {
                    kind: 'answer', text: 'It is the Save button.', messageRef: { session: address },
                } } }));
                expect(held.told).toEqual([]);
                return;
            }
            await ready('answer-1', 'It is the Save button.');
            expect(held.told).toEqual([]);
            releaseAnswer();
            expect(await approving).toMatchObject({ ok: true });
            expect((await held.ending()).text).toContain('It is the Save button.');
            await voiceHooks.onMessages(address, [{ kind: 'user-text', id: 'later-input', localId: null,
                text: 'Do something else.', createdAt: Date.now() }]);
            useVoiceTargetStore.getState().setPrimaryActionSessionAddress(address);
            await ready('later-answer', 'A different turn is finished.');
            expect(held.told).toHaveLength(2);
            expect(held.told[1]?.text).toContain('A different turn is finished.');
        } finally {
            finishUpload.resolve();
            releaseAnswer();
            voiceHooks.onVoiceStopped();
        }
    });

    it.each(['after', 'before'] as const)('tells an approved message\u2019s answer once when its Session says it finished %s the answer', async order => {
        await held.end();
        voiceHooks.onVoiceStopped();
        held = await startCall({ unnamed: false });
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'ask');
        const address = { serverId: held.serverId, sessionId: TARGET };
        const ready = (id: string, text: string) =>
            voiceHooks.onReady(address, [{ kind: 'agent-text', id, localId: null, text, createdAt: Date.now() }]);
        const releaseAnswer = held.holdSessionAnswer();
        onTestFinished(() => { releaseAnswer(); voiceHooks.onVoiceStopped(); });
        useVoiceTargetStore.getState().setPrimaryActionSessionAddress(address);
        const reply = await held.inReply('sendSessionMessage', { sessionTitle: TARGET_TITLE, message: 'What is this?', reply: 'wait' }, true);
        const card = await held.card();
        expect(await reply.answer).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
        const approving = card.approve();
        await vi.waitFor(() => expect(held.received).toHaveLength(1));
        if (order === 'before') await ready('answer-1', 'It is the Save button.');
        expect(held.told).toEqual([]);
        releaseAnswer();
        expect(await approving).toMatchObject({ ok: true });
        expect((await held.ending()).text).toContain('It is the Save button.');
        if (order === 'after') await ready('answer-1', 'It is the Save button.');
        expect(held.told).toHaveLength(1);
        await voiceHooks.onMessages(address, [{ kind: 'user-text', id: 'later-input', localId: null,
            text: 'Do something else.', createdAt: Date.now() }]);
        await ready('later-answer', 'A different turn is finished.');
        expect(held.told).toHaveLength(2);
        expect(held.told[1]?.text).toContain('A different turn is finished.');
    });

    it('refuses to send a recording discarded after the approval card opens', async () => {
        const recordingId = await held.record();
        const card = await asks({ kind: 'recording', recordingId });
        await held.discard(recordingId);
        await card.approve();
        await held.ending();
        expect(upload).not.toHaveBeenCalled();
        expect(held.received).toEqual([]);
        expect(held.recordingReads).toEqual(Array.from({ length: 2 }, () => ({
            actionId: recordingIds.status,
            input: { machineId: SOURCE_MACHINE, sourceId: held.share.sourceId, recordingId },
        })));
    });

    it('names the recording and destination in the approval even when ordinary Voice sends are allowed', async () => {
        // Messages by voice are allowed here. A misheard name must still not carry the screen to someone else's Session.
        await home.setActionPolicy(held.serverId, 'session.message.send', 'voice', 'allowed');
        const recordingId = await held.record();
        const { request, approve } = await asks({ kind: 'recording', recordingId });
        expect(request).toMatchObject({ status: 'open', approval: { flow: 'blocking' },
            preview: { summary: expect.stringMatching(/^Computer recording\.mp4\s·\s0:0\d$/) } });
        expect(JSON.stringify(request)).toContain(TARGET);
        expect(upload).not.toHaveBeenCalled();
        // The model has the words from its tool result; the host doesn't say them a second time.
        expect(held.spoken).toEqual([]);
        await approve();
        const { text } = await held.ending();
        expect(held.recordingReads).toEqual(Array.from({ length: 2 }, () => ({
            actionId: recordingIds.status,
            input: { machineId: SOURCE_MACHINE, sourceId: held.share.sourceId, recordingId },
        })));
        expect(text).toContain('It is the Save button.');
        expectOneMessage({ kind: 'memory', bytes: held.clip, name: 'Computer recording.mp4', mimeType: 'video/mp4' });
    });

    it('shows what goes where beside Mute and End, and sends on the tap', async () => {
        const card = await asks({ kind: 'recording', recordingId: await held.record() });
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const VoiceCard = () => {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            return model ? createElement(VoiceGlance, { model, presentation: 'popover' }) : null;
        };
        const { settings, sessions, applySessions } = storage.getState();
        applySessions([sessions[TARGET]!]); // As the Home's Session list left it on this device.
        storage.setState({ settings: { ...settings, voice: { ...settings.voice, providerId: 'local_conversation' } } });
        const notices = vi.spyOn(console, 'error');
        const screen = await renderScreen(createElement(VoiceCard));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('voice-waiting-approval')).not.toBeNull());
            expect(notices.mock.calls.map(String).filter(notice => notice.includes('"key" prop'))).toEqual([]);
            await vi.waitFor(() => {
                for (const fact of ['Blue notes', 'Computer recording.mp4', '0:00', 'What is this?']) expect(screen.getTextContent()).toContain(fact);
            });
            expect(screen.findByTestId('voice-glance-transport-mute')).not.toBeNull();
            expect(screen.findByTestId('voice-glance-transport-end')).not.toBeNull();
            await screen.pressByTestIdAsync('voice-waiting-approval-approve');
            await act(async () => { await held.ending(); });
            expect(screen.findByTestId('voice-waiting-approval')).toBeNull();
            expect(card.status()).toBe('executed');
            expect(held.received).toHaveLength(1);
        } finally {
            notices.mockRestore();
            await screen.unmount();
        }
    });

    it('shows and tells why the reviewed picture was not sent after the person taps Send', async () => {
        installImageAnnotationCanvasBoundary();
        const direct = await held.send({ kind: 'picture' });
        expect(direct).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'held_item_unavailable' } });
        const noPictureExplanation: unknown = direct.details?.explanation;
        if (typeof noPictureExplanation !== 'string') throw new Error('Expected the direct picture refusal to explain why it could not send');
        const explanation = t('approvals.conflictFailure');

        expect(await held.call('action_execute', { actionId: COMPUTER_CAPTURE_ACTION_ID, input: {} }))
            .toMatchObject({ ok: true, result: { status: 'captured' } });
        const card = await asks({ kind: 'picture' });
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceWaitingApprovals } = await import('@/components/voice/presence/VoiceWaitingApproval');
        const screen = await renderScreen(createElement(VoiceWaitingApprovals));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('voice-waiting-approval-approve')).not.toBeNull());
            expect(held.share.marks.update(held.share.marks.read()!.picture, 'person', [
                { id: 'cover', kind: 'blur', rect: { x: 1, y: 1, width: 8, height: 8 }, size: 's' },
            ])).toBe(true);
            expect(card.status()).toBe('open');
            await screen.pressByTestIdAsync('voice-waiting-approval-approve');
            let ending: Awaited<ReturnType<typeof held.ending>> | undefined;
            await act(async () => { ending = await held.ending(); });

            expect(upload).not.toHaveBeenCalled();
            expect(held.received).toEqual([]);
            expect.soft(screen.getTextContent()).toContain(t('session.askRecord.notSent'));
            expect.soft(screen.getTextContent()).toContain(explanation);
            expect.soft(screen.getTextContent()).not.toContain(noPictureExplanation);
            expect.soft(ending).toEqual({ text: expect.stringContaining(explanation), continues: false });
            expect.soft(ending).not.toEqual({ text: expect.stringContaining(noPictureExplanation), continues: false });
            expect(screen.findByTestId('voice-waiting-approval-approve')).toBeNull();
            await screen.pressByTestIdAsync('voice-waiting-approval-dismiss');
            expect(screen.findByTestId('voice-waiting-approval')).toBeNull();
        } finally {
            await screen.unmount();
        }
    });

    it('shows and tells why the picture was not sent when the destination stops accepting input before Send', async () => {
        installImageAnnotationCanvasBoundary();
        expect(await held.call('action_execute', { actionId: COMPUTER_CAPTURE_ACTION_ID, input: {} }))
            .toMatchObject({ ok: true, result: { status: 'captured' } });
        const card = await asks({ kind: 'picture' });
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceWaitingApprovals } = await import('@/components/voice/presence/VoiceWaitingApproval');
        const screen = await renderScreen(createElement(VoiceWaitingApprovals));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('voice-waiting-approval-approve')).not.toBeNull());
            held.archiveTarget();
            expect(card.status()).toBe('open');
            await screen.pressByTestIdAsync('voice-waiting-approval-approve');
            let ending: Awaited<ReturnType<typeof held.ending>> | undefined;
            await act(async () => { ending = await held.ending(); });

            expect(upload).not.toHaveBeenCalled();
            expect(held.received).toEqual([]);
            expect(ending).toEqual({ text: expect.stringContaining('session_input_archived'), continues: false });
            const { resolveActionExecutionFailureMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
            if (!ending) throw new Error('Expected the ending to reach Voice');
            const line = ending.text.split('\n', 1)[0]!;
            const receipt = JSON.parse(line.slice(line.indexOf('{'))) as { result: unknown; summary: unknown };
            const explanation = t('session.pendingMessages.admissionRejected.archived');
            expect(resolveActionExecutionFailureMessage(receipt.result, '')).toBe(explanation);
            expect.soft(screen.getTextContent()).toContain(t('session.askRecord.notSent'));
            expect.soft(screen.getTextContent()).toContain(explanation);
            expect.soft(receipt.summary).toBe(explanation);
        } finally {
            await screen.unmount();
        }
    });

    it('says on the bar and the card that it is on its way as soon as the person tapped, while the Session starts and takes the file', async () => {
        await held.end();
        held = await startCall({ targetSleeps: true });
        const receive = upload.getMockImplementation()!;
        let takesFile = () => {};
        const slow = new Promise<void>(resolve => { takesFile = resolve; });
        upload.mockImplementation(async request => { await slow; return receive(request); });
        await asks({ kind: 'recording', recordingId: await held.record() });
        const { renderScreen } = await import('@/dev/testkit');
        const { useVoiceAttemptControl, VOICE_ATTEMPT_IDLE_TARGET_GLOBAL } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { VoiceIsland } = await import('@/components/voice/presence/VoiceIsland');
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const anchorRef = { current: null };
        const Bar = () => createElement(VoiceIsland, { voice: useVoiceAttemptControl(VOICE_ATTEMPT_IDLE_TARGET_GLOBAL), phone: true, width: 366,
            anchorRef, sectionOpen: false, onOpenSection: () => {}, shouldSuppressPress: () => false });
        const Card = () => {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            return model ? createElement(VoiceGlance, { model, presentation: 'popover' }) : null;
        };
        const { settings, sessions, applySessions } = storage.getState();
        applySessions([sessions[TARGET]!]);
        storage.setState({ settings: { ...settings, voice: { ...settings.voice, providerId: 'local_conversation' } } });
        const bar = await renderScreen(createElement(Bar));
        const card = await renderScreen(createElement(Card));
        try {
            await vi.waitFor(() => expect(card.findByTestId('voice-waiting-approval-approve')).not.toBeNull());
            for (const screen of [bar, card]) expect(screen.getTextContent()).toContain(t('voicePresence.captions.needsYou'));
            await card.pressByTestIdAsync('voice-waiting-approval-approve');
            await vi.waitFor(() => expect(upload).toHaveBeenCalled());
            await act(async () => {});
            for (const screen of [bar, card]) {
                expect(screen.getTextContent()).not.toContain(t('voicePresence.captions.needsYou'));
                expect(screen.getTextContent()).toContain(t('workStatus.buckets.working'));
            }
            expect(card.getTextContent()).toContain(t('voicePresence.browserWork.sending'));
            expect(held.received).toEqual([]);

            await act(async () => { takesFile(); await held.ending(); });
            expect(held.received).toHaveLength(1);
            expect(card.getTextContent()).not.toContain(t('voicePresence.browserWork.sending'));
            expect(bar.getTextContent()).not.toContain(t('workStatus.buckets.working'));
        } finally {
            takesFile();
            await card.unmount();
            await bar.unmount();
        }
    });

    it('says in the closed bar that a send waits for the tap, also while muted, and names its Session once on the card', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { renderScreen } = await import('@/dev/testkit');
        const { useVoiceAttemptControl, VOICE_ATTEMPT_IDLE_TARGET_GLOBAL } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { VoiceIsland } = await import('@/components/voice/presence/VoiceIsland');
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const anchorRef = { current: null };
        const ClosedBar = () => createElement(VoiceIsland, { voice: useVoiceAttemptControl(VOICE_ATTEMPT_IDLE_TARGET_GLOBAL), phone: true, width: 366,
            anchorRef, sectionOpen: false, onOpenSection: () => {}, shouldSuppressPress: () => false });
        const OpenCard = () => {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            return model ? createElement(VoiceGlance, { model, presentation: 'popover' }) : null;
        };
        const { settings, sessions, applySessions } = storage.getState();
        applySessions([sessions[TARGET]!]);
        storage.setState({ settings: { ...settings, voice: { ...settings.voice, providerId: 'local_conversation' } } });
        setVoiceSessionSnapshot({ ...getVoiceSessionSnapshot(), micMuted: true });
        const bar = await renderScreen(createElement(ClosedBar));
        let open: Awaited<ReturnType<typeof renderScreen>> | null = null;
        try {
            await vi.waitFor(() => expect(bar.getTextContent()).toContain(t('voicePresence.captions.muted')));
            const heldItem = { kind: 'recording', recordingId: await held.record() };
            await act(async () => { await held.call('sendSessionMessage', { sessionTitle: null, message: 'What is this?', reply: 'none', heldItem }); });
            const card = await held.card();
            await vi.waitFor(() => expect(bar.getTextContent()).toContain(t('voicePresence.captions.needsYou')));
            expect(bar.getTextContent()).not.toContain(t('voicePresence.captions.muted'));

            open = await renderScreen(createElement(OpenCard));
            await vi.waitFor(() => expect(open!.getTextContent()).toContain('What is this?'));
            // Voice must always say whether it waits for an answer. "No" is nothing the person has to weigh.
            expect(open.getTextContent()).not.toContain('No reply');
            // A yes can only be tapped here, so nothing offers to say it.
            expect(open.findByTestId('voice-glance-needs-you-hint')).toBeNull();
            expect(errors.mock.calls.filter(([message]) => String(message).includes('"key" prop'))).toEqual([]);

            // Every name is read by now, so a repeated one shows.
            await vi.waitFor(() => expect(open!.getTextContent()).toContain(t('approvals.technicalDetails')));
            expect(open.getTextContent().split('Blue notes')).toHaveLength(2);

            await act(async () => { await card.decline(); await held.ending(); });
            expect(bar.getTextContent()).toContain(t('voicePresence.captions.muted'));
        } finally {
            await open?.unmount();
            await bar.unmount();
            errors.mockRestore();
        }
    });

    it('says once that a declined send did not go, and leaves it to the person to ask again', async () => {
        const card = await asks({ kind: 'recording', recordingId: await held.record() });
        await card.decline();
        const { text, continues } = await held.ending();
        expect(text).toContain(t('voiceSurface.requestDeclined'));
        expect(text).toContain('Do not ask for it again unless they ask.');
        expect(continues).toBe(false);
        expect(card.status()).toBe('rejected');
        expect(held.received).toEqual([]);
    });

    it('asks again on one card when Voice repeats a send that still waits', async () => {
        const recordingId = await held.record();
        const first = await asks({ kind: 'recording', recordingId });
        await held.send({ kind: 'recording', recordingId });
        await vi.waitFor(() => expect(first.status()).toBe('canceled'));
        await (await held.card()).approve();
        expect((await held.ending()).text).toContain('It is the Save button.');
        expect(held.received).toHaveLength(1);
    });

    it('takes back a spoken no, and sends the person to the card for a yes', async () => {
        const card = await asks({ kind: 'recording', recordingId: await held.record() });
        const says = (decision: string) => held.call('approval_request_decide', { artifactId: card.artifactId, decision });
        await held.personSpeaks();
        expect(await says('approve')).toMatchObject({ ok: false, errorCode: 'present_user_required' });
        expect(card.status()).toBe('open');
        expect(await says('reject')).toMatchObject({ ok: true });
        await vi.waitFor(() => expect(card.status()).toBe('canceled'));
        expect(held.waiting()).toEqual([]);
        expect(held.received).toEqual([]);
    });

    it.each(['hangUp', 'stopSharing'] as const)('takes the card back on %s, also when the Home was away then', async ending => {
        const card = await asks({ kind: 'recording', recordingId: await held.record() });
        const path = `/v1/artifacts/${card.artifactId}`;
        let away = true;
        home.answer(held.serverId, path, { select: async (_input, { init }) => {
            const stored = away ? null : await home.artifacts(held.serverId).handle(path, init);
            return stored ? { status: stored.status, body: await stored.json() } : { dispatchThenFail: true };
        } });
        const before = home.requestsFor(path).length;
        held[ending]();
        expect(held.waiting()).toEqual([]);
        await vi.waitFor(() => expect(home.requestsFor(path).length).toBeGreaterThan(before));
        await new Promise(resolve => setTimeout(resolve, 100));
        away = false;
        expect(card.status()).toBe('open');
        publishHomeAccountChange(held.serverId, undefined, { source: 'connected' });
        await vi.waitFor(() => expect(card.status()).toBe('canceled'));
        await card.approve();
        expect(held.received).toEqual([]);
        expect(held.told).toEqual([]);
    });
});

describe.runIf(visualPackage)('A send whose answer was lost', () => {
    it('sends the person to the Session and does not send again', async () => {
        await home.reset();
        vi.spyOn(Platform, 'OS', 'get').mockReturnValue('web');
        upload.mockReset();
        upload.mockImplementation(async (request: { sessionId: string; file: { bytes: Uint8Array } }) => ({ success: true,
            path: `.happier/uploads/${request.sessionId}/file`, sizeBytes: request.file.bytes.length, sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1, sessionId: request.sessionId, id: 'uploaded-1' } }));
        const held = await startCall({ answerIsLost: true });
        try {
            await held.send({ kind: 'recording', recordingId: await held.record() });
            await (await held.card()).approve();
            const { text, continues } = await held.ending();
            expect(text).toContain(`${t('session.askRecord.unsure')}. ${t('session.askRecord.unsureHint')}`);
            expect(text).toContain('Do not do it again unless they ask.');
            expect(continues).toBe(false);
            expect(held.received).toHaveLength(1);
        } finally {
            await held.end();
            resetVoiceSessionStoreForTests();
            storage.setState(initial, true);
            await home.reset();
        }
    });
});

describe.runIf(visualPackage)('A recording Voice starts', () => {
    let held: Awaited<ReturnType<typeof startCall>>;
    const begin = async (options?: Parameters<typeof startCall>[0]) => { held = await startCall(options); };
    const idOf = (answer: Record<string, any>): string | undefined => (answer.recording ?? answer.result?.recording)?.recordingId;
    const askOf = () => {
        const artifacts = home.artifacts(held.serverId);
        const [artifact] = artifacts.list();
        return artifact ? { artifactId: artifact.id, request: ApprovalRequestSchema.parse(JSON.parse(artifacts.readPlainBody(artifact.id)!)) } : null;
    };
    const tap = (artifactId: string) => createDefaultActionExecutor().execute('approval.request.decide', { artifactId, decision: 'approve' },
        { surface: 'ui', authority: 'present_user', serverId: held.serverId });
    const waitForAsk = () => vi.waitFor(() => {
        const ask = askOf();
        expect(ask?.request).toMatchObject({ status: 'open', actionId: recordingIds.start, approval: { flow: 'deferred' } });
        return ask!.artifactId;
    });
    const expectFinishedAndShown = () => vi.waitFor(() => {
        expect(held.recorded()).toEqual([expect.objectContaining({ status: 'finalized' })]);
        // An open Computer viewer reads this state, so it shows the clip without asking the Machine again.
        expect(held.shown()).toEqual(held.recorded()[0]);
    });
    beforeEach(async () => {
        await home.reset();
        vi.spyOn(Platform, 'OS', 'get').mockReturnValue('web');
        upload.mockReset();
        upload.mockImplementation(async (request: { sessionId: string; file: { bytes: Uint8Array } }) => ({ success: true,
            path: `.happier/uploads/${request.sessionId}/file`, sizeBytes: request.file.bytes.length, sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1, sessionId: request.sessionId, id: 'uploaded-1' } }));
    });
    afterEach(async () => {
        await held.end();
        resetVoiceSessionStoreForTests();
        storage.setState(initial, true);
        vi.unstubAllGlobals();
        await home.reset();
    });

    it('controls the shared window even after the default provider changes', async () => {
        await begin({ useComputer: true });
        const { sourceId, source: { target, provider } } = held.share;
        const paused = await held.control('pause');
        expect(paused, JSON.stringify(paused)).toMatchObject({ ok: true, value: { status: 'interrupted', target, provider, sourceId } });
        held.defaultToOtherProvider();
        const resumed = await held.control('continue');
        expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true, value: { status: 'dispatched', target, provider, sourceId } });
        held.openOtherProvider();
        expect(await held.control('stop')).toMatchObject({ ok: true, value: { status: 'interrupted', target, provider, sourceId } });
    });

    it('hands the window back on Continue when the person took it on another device, also after a refused step', async () => {
        await begin({ useComputer: true });
        // Nobody holds the window, so the word is for the conversation.
        expect(await held.spokenContinue()).toBe(false);

        expect(await held.onOtherDevice('computer.control.interrupt')).toMatchObject({ status: 'interrupted' });
        expect(held.controller()).toBe('human');
        expect(await held.spokenContinue()).toBe(true);
        expect(held.controller()).toBe('idle');

        await held.control('pause');
        const refused = await held.call('action_execute', { actionId: COMPUTER_INPUT_ACTION_ID,
            input: { captureId: 'before-the-hold', operation: { kind: 'type', text: 'sample' } } });
        expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'stale_capture' });
        expect(held.controller()).toBe('human');
        expect(await held.spokenContinue()).toBe(true);
        expect(held.controller()).toBe('idle');
    });

    it('offers Hand back only after the Machine drains the interrupted input', async () => {
        await begin({ useComputer: true });
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceVisualControls } = await import('@/components/voice/presence/VoiceBrowserControls');
        const card = await renderScreen(createElement(VoiceVisualControls, { canUseBrowserTools: false, processor: 'Voice' }));
        const handBack = () => card.findByTestId('voice-glance-computer-hand-back');
        const release = await held.holdNativeInput();
        const interrupted = held.onOtherDevice('computer.control.interrupt');
        try {
            // A stale control may still submit. The Machine keeps its own refusal.
            await act(async () => { expect(await held.control('continue')).toMatchObject({
                ok: true, value: { status: 'failed', code: 'control_not_drained' },
            }); });
            await act(async () => held.streamsStatus());
            expect.soft(handBack()).toBeNull();
            expect.soft(await held.spokenContinue()).toBe(false);

            await act(async () => {
                await release();
                expect(await interrupted).toMatchObject({ status: 'interrupted', completion: 'known' });
                held.streamsStatus();
            });
            expect(handBack()).not.toBeNull();
            await card.pressByTestIdAsync('voice-glance-computer-hand-back');
            expect(held.controller()).toBe('idle');
        } finally {
            await release();
            await interrupted;
            await card.unmount();
        }
    });

    it('says who has the window as the computer says it, also when that changed beside Voice', async () => {
        await begin({ useComputer: true });
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceVisualControls } = await import('@/components/voice/presence/VoiceBrowserControls');
        const card = await renderScreen(createElement(VoiceVisualControls, { canUseBrowserTools: false, processor: 'Voice', working: true, onStop() {} }));
        const has = (button: 'take' | 'hand-back') => card.findByTestId(`voice-glance-computer-${button}`) !== null;
        try {
            await vi.waitFor(() => expect(has('take')).toBe(true));
            // Stop leaves the window with the person, so the card offers the way back at once.
            await act(async () => { await held.control('stop'); });
            await vi.waitFor(() => expect(has('hand-back')).toBe(true));
            await card.pressByTestIdAsync('voice-glance-computer-hand-back');
            await vi.waitFor(() => expect(has('take')).toBe(true));
            // The person clicks in the picture and hands back there: only the computer's stream tells of it.
            for (const [actionId, button] of [['computer.control.interrupt', 'hand-back'], ['computer.control.handBack', 'take']] as const) {
                await held.onOtherDevice(actionId);
                await act(async () => held.streamsStatus());
                expect(has(button)).toBe(true);
            }
            // Taken where no stream runs, Voice's next refused step brings it to the card.
            await held.onOtherDevice('computer.control.interrupt');
            await act(async () => { await held.call('action_execute', { actionId: COMPUTER_INPUT_ACTION_ID,
                input: { captureId: 'fixture-observation', operation: { kind: 'type', text: 'sample' } } }); });
            await vi.waitFor(() => expect(has('hand-back')).toBe(true));
            await card.pressByTestIdAsync('voice-glance-computer-hand-back');
            await vi.waitFor(() => expect(has('take')).toBe(true));
            await card.pressByTestIdAsync('voice-glance-computer-take');
            await vi.waitFor(() => expect(has('hand-back')).toBe(true));
            expect(held.controller()).toBe('human');
            await card.pressByTestIdAsync('voice-glance-computer-hand-back');
            await vi.waitFor(() => expect(has('take')).toBe(true));
            expect(held.controller()).toBe('idle');
            expect(card.getTextContent()).toContain(t('voicePresence.viewing'));
        } finally {
            await card.unmount();
        }
    });

    it('still stops the shared window after the person handed it back on another device', async () => {
        await begin({ useComputer: true });
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceVisualControls } = await import('@/components/voice/presence/VoiceBrowserControls');
        const card = await renderScreen(createElement(VoiceVisualControls, { canUseBrowserTools: false, processor: 'Voice', onStop() {} }));
        try {
            await vi.waitFor(() => expect(card.findByTestId('voice-glance-computer-stop')).not.toBeNull());
            await act(async () => { await held.control('pause'); });
            await act(async () => { await held.onOtherDevice('computer.control.handBack'); });
            expect(held.controller()).toBe('idle');
            expect(card.findAll(node => node.props.variant === 'meta' &&
                typeof node.props.children === 'string' && node.props.children.includes(t('computerUse.strip.pausedDetail', { target: '' }).trim())))
                .toHaveLength(0);
            expect(held.canStop()).toBe(true);
            expect(await held.control('stop')).toMatchObject({ ok: true, value: { status: 'interrupted' } });
            expect(held.controller()).toBe('human');
        } finally {
            await card.unmount();
        }
    });

    it.each(['person', 'synthetic'] as const)('accepts a spoken yes for a recording requested in a %s reply', async origin => {
        await begin({ recordingAsks: true });
        const { settings } = storage.getState();
        storage.setState({ settings: { ...settings, voice: { ...settings.voice, canApproveRequests: true } } });
        const answer = await held.call('action_execute', { actionId: recordingIds.start, input: {} }, origin);
        const artifactId = await waitForAsk();
        expect(answer).toMatchObject({ ok: true, result: { artifactId }, voiceApprovalGuidance: 'spoken_decision' });
        expect(held.recorded()).toEqual([]);
        held.hearApprovalQuestion();
        await held.personSpeaks();
        expect(await held.call('action_execute', { actionId: 'approval.request.decide', input: { artifactId, decision: 'approve' } }))
            .toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(held.recorded()).toEqual([expect.objectContaining({ status: 'recording' })]);
    });

    it('says that input was sent when its picture would ask first, and leaves no request behind', async () => {
        await begin({ useComputer: true, captureAsks: true });
        const answer = await held.call('action_execute', { actionId: COMPUTER_INPUT_ACTION_ID,
            input: { captureId: 'fixture-observation', operation: { kind: 'type', text: 'sample' } } });
        expect(answer).toMatchObject({ ok: true, result: { status: 'dispatched', imageStatus: 'unsupported' } });
        expect(held.waiting()).toEqual([]);
        await vi.waitFor(() => expect(askOf()?.request).toMatchObject({ status: 'canceled', actionId: COMPUTER_CAPTURE_ACTION_ID }));
        await tap(askOf()!.artifactId);
        expect(held.captures()).toBe(0);
    });

    it.each(['hangUp', 'stopSharing'] as const)('stops and becomes a clip on %s', async ending => {
        await begin();
        const recordingId = idOf(await held.startsRecording());
        expect(recordingId).toBeTruthy();
        expect(held.recorded()).toEqual([expect.objectContaining({ status: 'recording' })]);
        held[ending]();
        await expectFinishedAndShown();
        expect(held.machineStops).toEqual([recordingId]);
    });

    it.each([
        ['hangUp', 'request'],
        ['stopSharing', 'request'],
        ['hangUp', 'reply'],
    ] as const)('lets the person retry the same Stop after %s loses the %s', async (ending, lost) => {
        await begin();
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        try {
            const recordingId = idOf(await held.startsRecording());
            if (!recordingId) throw new Error('Expected the Machine to start recording');
            held.failNextStop(lost);
            held[ending]();
            const retry = await vi.waitFor(() => {
                const failure = alert.mock.calls.find(([title]) => title === t('browserRecording.failure.stopTitle'));
                expect(failure).toBeDefined();
                expect(held.share.signal.aborted).toBe(true);
                expect(held.recorded()).toEqual([expect.objectContaining({ recordingId, status: lost === 'request' ? 'recording' : 'finalized' })]);
                expect(held.machineStops).toEqual(lost === 'request' ? [] : [recordingId]);
                const button = failure?.[2]?.find(action => action.text === t('common.retry'));
                expect(button?.onPress).toBeTypeOf('function');
                return button!;
            });
            const stopped = held.recordingStopped(recordingId);
            retry.onPress?.();
            expect(await stopped).toEqual(held.recorded()[0]);
            expect(held.machineStops).toEqual(lost === 'request' ? [recordingId] : [recordingId, recordingId]);
            expect(held.recorded()).toEqual([expect.objectContaining({ recordingId, status: 'finalized' })]);
        } finally {
            alert.mockRestore();
        }
    });

    it('shows an explicit Stop refusal without retry', async () => {
        await begin();
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        try {
            const recordingId = idOf(await held.startsRecording());
            expect(recordingId).toBeTruthy();
            held.failNextStop('forbidden');
            held.stopSharing();
            await vi.waitFor(() => {
                const failure = alert.mock.calls.find(([title]) => title === t('browserRecording.failure.stopTitle'));
                expect(failure).toBeDefined();
                expect(failure?.[2]?.map(action => action.text) ?? []).not.toContain(t('common.retry'));
            });
            expect(held.recorded()).toEqual([expect.objectContaining({ recordingId, status: 'recording' })]);
            expect(held.machineStops).toEqual([]);
        } finally {
            alert.mockRestore();
        }
    });

    it.each([2, 20])('hangs up without stopping any of %i finished clips again', async count => {
        await begin();
        for (let index = 0; index < count; index++) {
            const recordingId = idOf(await held.startsRecording());
            expect(idOf(await held.saysStop())).toBe(recordingId);
            expect(held.shown()).toMatchObject({ recordingId, status: 'finalized' });
        }
        const latest = held.shown();
        held.hangUp();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(held.machineStops).toEqual([]);
        expect(held.shown()).toBe(latest);
    });

    it('keeps the newest draft when an older Stop answer arrives late', async () => {
        await begin();
        const older = idOf(await held.startsRecording());
        const answer = held.holdStopAnswer();
        const stopping = held.saysStop();
        let latest: ReturnType<typeof held.shown>;
        try {
            await answer.received;
            expect(held.recorded()).toEqual([expect.objectContaining({ recordingId: older, status: 'finalized' })]);
            const newer = idOf(await held.startsRecording());
            expect(newer).not.toBe(older);
            expect(idOf(await held.saysStop())).toBe(newer);
            latest = held.shown();
            expect(latest).toMatchObject({ recordingId: newer, status: 'finalized' });
        } finally {
            answer.release();
        }
        expect(idOf(await stopping)).toBe(older);
        expect(held.shown()).toBe(latest);
    });

    it('stops when the person says so, without asking, and Voice can send the clip', async () => {
        await begin();
        const recordingId = idOf(await held.startsRecording());
        const stopped = await held.saysStop();
        expect(idOf(stopped), JSON.stringify(stopped)).toBe(recordingId);
        await expectFinishedAndShown();
        expect(askOf()).toBeNull();
        expect(held.spoken).toEqual([]);
        await held.send({ kind: 'recording', recordingId });
        await (await held.card()).approve();
        expect((await held.ending()).text).toContain('It is the Save button.');
        held.hangUp();
        await expectFinishedAndShown();
    });

    it.each(['card', 'spoken Stop', 'share release'] as const)('keeps the shared Machine recording when another viewer starts, then stops by %s', async ending => {
        await begin();
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceVisualControls } = await import('@/components/voice/presence/VoiceBrowserControls');
        const card = await renderScreen(createElement(VoiceVisualControls, { canUseBrowserTools: false, processor: 'Voice', onStop() {} }));
        const viewer = await held.openOtherMachineViewer();
        try {
            let recordingId: string | undefined;
            await act(async () => { recordingId = idOf(await held.startsRecording()); });
            expect(recordingId).toBeTruthy();
            await act(async () => { viewer.getCurrent()?.onStart(); });
            await vi.waitFor(() => expect(viewer.getCurrent()?.recording).toMatchObject({
                machineId: TARGET_MACHINE, sourceId: held.shown()?.sourceId, status: 'recording',
            }));
            const otherClip = viewer.getCurrent()!.recording!;
            expect(card.findByTestId('voice-glance-computer-recording-status-recording')).not.toBeNull();
            if (ending === 'card') await card.pressByTestIdAsync('voice-glance-computer-recording-stop');
            else if (ending === 'spoken Stop') await act(async () => {
                expect(idOf(await held.saysStop())).toBe(recordingId);
            });
            else await act(async () => { held.stopSharing(); });
            await act(expectFinishedAndShown);
            expect(held.shown()).toMatchObject({ machineId: SOURCE_MACHINE, recordingId, status: 'finalized' });
            expect(card.findByTestId('voice-glance-computer-recording-status-recording')).toBeNull();
            expect(viewer.getCurrent()?.recording).toBe(otherClip);
            await act(async () => { viewer.getCurrent()?.onStop(otherClip); });
            await vi.waitFor(() => expect(viewer.getCurrent()?.finishedCaptures).toContainEqual(
                expect.objectContaining({ recordingId: otherClip.recordingId, status: 'finalized' }),
            ));
            expect(held.shown()?.recordingId).toBe(recordingId);
        } finally {
            await viewer.unmount();
            await card.unmount();
        }
    });

    it('says so on the Voice card for as long as it runs, and stops from there', async () => {
        await begin();
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceVisualControls } = await import('@/components/voice/presence/VoiceBrowserControls');
        const card = await renderScreen(createElement(VoiceVisualControls, { canUseBrowserTools: false, processor: 'Voice', onStop() {} }));
        const running = () => card.findByTestId('voice-glance-computer-recording-status-recording');
        try {
            await vi.waitFor(() => expect(card.findByTestId('voice-glance-computer-stop')).not.toBeNull());
            expect(running()).toBeNull();
            await act(async () => { await held.startsRecording(); });
            expect(running()?.props.accessibilityLabel).toBe(t('browserPresence.recording.elapsedA11y', { elapsed: '0:00' }));
            await card.pressByTestIdAsync('voice-glance-computer-recording-stop');
            await act(expectFinishedAndShown);
            expect(running()).toBeNull();
            // Sharing goes on: only the recording ended.
            expect(card.findByTestId('voice-glance-computer-stop')).not.toBeNull();
            held.hangUp();
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(held.machineStops).toEqual([held.shown()?.recordingId]);
        } finally {
            await card.unmount();
        }
    });

    it('ends a recording of a requested length with no viewer open', async () => {
        await begin();
        expect(idOf(await held.startsRecording({ durationMs: 300 }))).toBeTruthy();
        expect(held.shown()?.status).toBe('recording');
        await expectFinishedAndShown();
        held.hangUp();
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(held.machineStops).toEqual([held.shown()?.recordingId]);
    });

    it('keeps the window shared when Voice turns to a Session', async () => {
        await begin();
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceVisualControls } = await import('@/components/voice/presence/VoiceBrowserControls');
        const card = await renderScreen(createElement(VoiceVisualControls, { canUseBrowserTools: false, processor: 'Voice', onStop() {} }));
        try {
            await vi.waitFor(() => expect(card.findByTestId('voice-glance-computer-stop')).not.toBeNull());
            await act(async () => { held.worksWith(TARGET); });
            expect(card.findByTestId('voice-glance-computer-stop')).not.toBeNull();
        } finally {
            await card.unmount();
        }
    });

    it('refuses to stop when Voice records nothing', async () => {
        await begin();
        expect(await held.saysStop()).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    });

    it('stops when the Machine only answers the start after the call ended', async () => {
        await begin();
        const release = held.holdStart();
        const starting = held.startsRecording();
        await new Promise(resolve => setTimeout(resolve, 200)); // The start is on its way to the Machine.
        held.hangUp();
        release();
        expect(await starting).toMatchObject({ ok: false, errorCode: 'tool_cancelled' });
        await expectFinishedAndShown();
    });

    it('stops after hang-up when takeover lands as the Machine publishes the recording', async () => {
        await begin();
        const encoder = held.holdEncoderStart();
        const starting = held.startsRecording();
        try {
            await encoder.entered;
            held.takeControlAtPublication();
            held.hangUp();
        } finally {
            encoder.release();
        }
        expect(await starting).toMatchObject({ ok: false, errorCode: 'tool_cancelled' });
        await vi.waitFor(() => expect({ live: held.liveCaptures(), statuses: held.recorded().map(recording => recording.status) })
            .toEqual({ live: 0, statuses: ['finalized'] }));
        await expectFinishedAndShown();
        expect(held.machineStops).toEqual([held.shown()?.recordingId]);
    });

    it('hangs up during a spoken Stop without sending a second Stop', async () => {
        await begin();
        const recordingId = idOf(await held.startsRecording());
        const answer = held.holdStopAnswer();
        const stopping = held.saysStop();
        try {
            await answer.received;
            held.hangUp();
            await new Promise<void>(resolve => setImmediate(resolve));
        } finally {
            answer.release();
        }
        await stopping;
        await expectFinishedAndShown();
        expect(held.liveCaptures()).toBe(0);
        expect(held.machineStops).toEqual([]);
        expect(held.shown()?.recordingId).toBe(recordingId);
    });

    it('answers with its id once the person approved it, so Voice can send it', async () => {
        await begin({ recordingAsks: true });
        expect(await held.startsRecording()).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        const artifactId = await waitForAsk();
        expect(held.waiting()).toEqual([artifactId]);
        expect(held.recorded()).toEqual([]);
        expect(await tap(artifactId)).toMatchObject({ ok: true, result: { status: 'executed' } });
        const { text, continues } = await held.ending();
        const recordingId = held.recorded()[0]?.recordingId;
        expect(recordingId).toBeTruthy();
        expect(text).toContain(recordingId);
        expect(continues).toBe(true);
        expect(held.shown()).toMatchObject({ recordingId, status: 'recording' });
        expect(idOf(await held.saysStop())).toBe(recordingId);
        await held.send({ kind: 'recording', recordingId });
        await (await held.card()).approve();
        await vi.waitFor(() => expect(held.told).toHaveLength(2));
        expect(held.received).toHaveLength(1);
        held.hangUp();
        await expectFinishedAndShown();
    });

    it('withdraws the request when the call ends first, so a later tap records nothing', async () => {
        await begin({ recordingAsks: true });
        await held.startsRecording();
        const artifactId = await waitForAsk();
        held.hangUp();
        await vi.waitFor(() => expect(askOf()?.request.status).toBe('canceled'));
        expect(held.told).toEqual([]);
        await tap(artifactId);
        expect(held.recorded()).toEqual([]);
    });

    it('withdraws the request on Stop, so a later tap records nothing', async () => {
        await begin({ recordingAsks: true });
        const reply = await held.inReply('action_execute', { actionId: recordingIds.start, input: {} });
        const artifactId = await waitForAsk();
        await reply.answer;
        reply.stop();
        await vi.waitFor(() => expect(askOf()?.request.status).toBe('canceled'));
        expect(held.told).toEqual([]);
        await tap(artifactId);
        expect(held.recorded()).toEqual([]);
    });

    it('does not call it canceled when the person says no after the tap', async () => {
        await begin({ recordingAsks: true });
        const release = held.holdStart();
        await held.startsRecording();
        const artifactId = await waitForAsk();
        const tapped = tap(artifactId);
        await vi.waitFor(() => expect(askOf()?.request.status).toBe('executing'));
        const reply = await held.inReply('action_execute', { actionId: 'approval.request.decide', input: { artifactId, decision: 'reject' } });
        const answer = await reply.answer;
        expect(answer, JSON.stringify(answer)).toMatchObject({ status: 'error' });
        release();
        await tapped;
        held.hangUp();
    });

    it('stops when the call ends while the approved start is still under way', async () => {
        await begin({ recordingAsks: true });
        const release = held.holdStart();
        const starting = held.startsRecording();
        const tapped = tap(await waitForAsk());
        await vi.waitFor(() => expect(askOf()?.request.status).toBe('executing'));
        held.hangUp();
        release();
        await Promise.all([tapped, starting]);
        await expectFinishedAndShown();
    });
});
