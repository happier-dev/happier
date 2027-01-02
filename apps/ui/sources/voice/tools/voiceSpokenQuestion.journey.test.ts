/// <reference lib="dom" />
// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { AccountSettingsV2UpdateRequestSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import type { AccountSettingsStoredContentEnvelope } from '@happier-dev/protocol/account/settings/accountSettingsStoredContentEnvelope';
import type { ComputerActionResultV1 } from '@happier-dev/protocol/computer/v1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ApprovalRequestSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { parseVoiceToolResultsFollowUp } from '@happier-dev/protocol/voice/toolResultsChannel';
import type { VoiceRealtimeJsonValue, VoiceRealtimeToolResultV1 } from '@happier-dev/protocol/voice/realtime/events';
import { createOpenAiHostTextPlayback, type VoiceRealtimeCanonicalEvent } from '@happier-dev/plugin-sdk/voice/client';

import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createGitSessionRpcHarness, git, initBareRemote, initRepo } from '@/sync/ops/__tests__/gitRepoHarness';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { beginLocalVoiceSpokenDecisionLedger, type VoiceSpokenDecisionLedger } from '@/sync/ops/actions/voiceActionApprovalAuthority';
import { readVoiceHostText } from '@/voice/session/types';

const speech = vi.hoisted(() => ({
    speak: vi.fn<(text: string, options: { onStart?: () => void; onDone?: () => void }) => void>(),
    stop: vi.fn(),
}));
// test-policy-boundary: the device speech engine reports when the App's actual words play.
vi.mock('expo-speech', () => speech);
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const gitOnMachine = vi.hoisted(() => ({ folder: '', willow: '' }));
// test-policy-boundary: the transport to the Session's Machine. Behind it is real Git in a temporary repository.
vi.mock('@/sync/ops/scm/machineScm', async importOriginal => ({ ...await importOriginal<typeof import('@/sync/ops/scm/machineScm')>(),
    runMachineScmRpcWithFallback: async (_machineId: string, method: string, request: Record<string, unknown>) => {
        const willow = gitOnMachine.willow && request.cwd === gitOnMachine.willow;
        return createGitSessionRpcHarness(willow ? gitOnMachine.willow : gitOnMachine.folder)(willow ? WILLOW : SESSION, method, { ...request, cwd: '.' });
    } }));

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
await loadSyncSingletonForTests();
const { admitVoiceVisualTurn, createVoiceToolHandlers } = await import('./handlers');
const { createRealtimeToolBarrierForVoiceHandlers } = await import('./defaultRealtimeToolBarrier');
const { beginVoiceSessionRuntimePreparation, resetVoiceSessionStoreForTests, setVoiceSessionSnapshot } = await import('../session/voiceSessionStore');
const { registerVoiceAdapters, resetVoiceAdapterRegistryForTests } = await import('../session/voiceAdapterRegistry');
const { attachVoiceAgentActionEffectId } = await import('../agent/types');
const { createVoiceRunActionReverseHandler } = await import('../agent/voiceRunActionReverseHandler');
const { DaemonVoiceAgentClient } = await import('../agent/daemonVoiceAgentClient');
const { voiceSessionBindingStore } = await import('../binding/voiceConversationBindingStore');
const { sendVoiceTextTurn } = await import('../local/sendVoiceTextTurn');
const { createVoicePlaybackController } = await import('../runtime/playback/VoicePlaybackController');
const { VOICE_AGENT_GLOBAL_SESSION_ID } = await import('../agent/voiceAgentGlobalSessionId');
const { createVoiceConversationController } = await import('../runtime/controller/VoiceConversationController');
const { createSdkHandleConnection } = await import('../runtime/connection/VoiceRealtimeConnection');
const { createOpenAiRealtimeProtocolAdapter } = await import('../../../../../packages/plugins/openai/src/ui/voice/protocol');
const { readSpokenApprovalQuestion } = await import('../context/spokenApprovalQuestion');
const { readVoicePrivacySettings } = await import('@/sync/domains/settings/readVoicePrivacySettings');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { createDefaultActionExecutor, executeDefaultActionInCapturedAccount } = await import('@/sync/ops/actions/defaultActionExecutor');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createApprovalArtifact, writeApprovalRequestArtifact } = await import('@/sync/ops/actions/approvalArtifactWriter');
const { storage } = await import('@/sync/domains/state/storage');
const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
const { registerVoiceGlancePresentation } = await import('@/components/voice/presence/voiceCompanionSectionReveal');
const { VOICE_RUNTIME_CONFIG_DEFAULTS } = await import('../runtime/voiceRuntimeConfigDefaults');
const { t } = await import('@/text');
const { resolveVoiceToolResultHumanSummary } = await import('../context/resolveVoiceToolResultHumanSummary');
const initial = storage.getState();

const SESSION = 'blue-notes';
const WILLOW = 'willow-notes';
const MACHINE = 'desk-machine';
const SETTING = 'voiceConversations.minSpeechMs';
const SCREEN = { sourceId: 'shared-display', target: { kind: 'display', displayId: 'primary' }, provider: 'cua' } as const;
const snapshot = { adapterId: 'local_conversation', sessionId: VOICE_AGENT_GLOBAL_SESSION_ID, status: 'connecting', mode: 'idle', canStop: true } as const;

/** One call as it runs: the controller, its tools and the Home are real. Only the model, whose words and tool calls the test supplies, is not. */
async function startCall(privacy: Partial<typeof settingsDefaults.voice.privacy> = {}, currentSessionId: string | null = null,
    { canApproveRequests = true, asksFirst, allows, openSessionOnScreen = false, boundSession = false, foreignMachine = false }: {
        canApproveRequests?: boolean; asksFirst?: ActionId; allows?: ActionId; openSessionOnScreen?: boolean; boundSession?: boolean; foreignMachine?: boolean;
    } = {}) {
    const accountId = 'alice';
    const secret = new Uint8Array(32).fill(31);
    const credentials = foreignMachine ? { token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(secret, 'base64url') } : undefined;
    const serverId = await home.addHome({ name: 'Studio', serverUrl: 'https://voice-asks.test', serverIdentityId: 'srv_voice_asks', accountId, currentAccount: true,
        ...(credentials ? { credentials, accountEncryptionMode: 'e2ee' } as const : {}) });
    const custody = foreignMachine ? { custodian: { accountId: 'bob', displayName: 'Bob' }, accessClass: 'full' as const } : {};
    if (credentials) home.answer(serverId, '/v1/account/encryption/currentness', {
        body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: 'srv_voice_asks', accountId }),
    });
    const scope = { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId };
    let content: Extract<AccountSettingsStoredContentEnvelope, { t: 'plain' }> = { t: 'plain', v: { voice: { ...settingsDefaults.voice,
        providerId: 'local_conversation', canApproveRequests, privacy: { ...settingsDefaults.voice.privacy, shareDeviceInventory: true, ...privacy } },
        ...(asksFirst ? { actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: { [asksFirst]: { approvalRequiredSurfaces: ['voice'] } } }) } : {}),
        ...(allows ? { actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {}, approvalWaivedSurfaces: { [allows]: ['voice'] } }) } : {}) } };
    let version = 1;
    if (!credentials) home.answer(serverId, 'GET /v2/account/settings', { select: () => ({ body: { content, version } }) });
    let saving: Promise<void> | null = null;
    if (!credentials) home.answer(serverId, 'POST /v2/account/settings', { select: async raw => {
        await saving;
        const request = AccountSettingsV2UpdateRequestSchema.parse(raw);
        if (!request.content || request.content.t !== 'plain') throw new Error('Expected a plain Account fixture');
        content = request.content;
        return { body: { success: true, version: ++version } };
    } });
    const features = createRootLayoutFeaturesResponse({ features: { encryption: { plaintextStorage: { enabled: true }, accountOptOut: { enabled: true } }, voice: { enabled: true } } });
    for (const path of ['/v1/features', '/v1/features/authenticated']) home.answer(serverId, path, { body: features });
    // The Machine's side of an Action, which only runs after the person agreed.
    home.answer(serverId, '/v1/account/entity-rows/acp', { body: { status: 'absent' } });
    // The Session's Machine runs the real Action executor, which owns the Ask of what runs there.
    const account = await captureLazyActionAccountContext(serverId);
    const read = (artifactId: string) => account.fetchArtifact(artifactId);
    const sharedTarget = { provider: SCREEN.provider, sourceId: SCREEN.sourceId, selectedTarget: SCREEN.target, consentGranted: true,
        approvalDisplay: { machineDisplayName: 'Desk', requiresTargetSelection: false } };
    const computerInput = vi.fn<(input: unknown) => unknown>(() => ({ ...SCREEN, status: 'dispatched' }));
    let beforeDecisionRead: (() => Promise<void>) | undefined;
    let beforeSend: (() => Promise<void>) | undefined;
    let returnReleaseUnavailable = false;
    let sendReceiptUnavailable = false;
    let onReplyTimeout: ((localId: string) => void) | undefined;
    let decisionSignal: AbortSignal | null | undefined;
    const sentMessages: Array<{ sessionId: string; message: string; reply?: string; returnToSessionId?: string }> = [];
    const daemon = createActionExecutor(createActionExecutorBoundaryFixture({
        sessionSendMessage: async ({ sessionId, message, reply, returnToSessionId, localId }) => {
            await beforeSend?.();
            sentMessages.push({ sessionId, message, reply, returnToSessionId });
            if (sendReceiptUnavailable && localId) return { status: 'outcomeUnknown', code: 'session_input_pending', localId };
            const admission = { status: 'accepted', localId } as const;
            if (reply === 'return' && returnReleaseUnavailable) {
                return { ok: false, errorCode: 'session_reply_return_unavailable', error: 'session_reply_return_unavailable',
                    details: { admission } };
            }
            if (reply === 'wait' && onReplyTimeout && localId) {
                onReplyTimeout(localId);
                return { ok: false, errorCode: 'session_reply_timeout', error: 'session_reply_timeout', details: { admission } };
            }
            return admission;
        },
        approvalsCreate: ({ request }) => createApprovalArtifact({ request, accountId, read, create: async (artifactId, header, body, idScope) =>
            (await account.createArtifactDocument({ artifactId, header, body, idScope })).artifact }),
        isApprovalExecutionOriginCurrent: async () => true,
        approvalsGet: async ({ artifactId }) => {
            await beforeDecisionRead?.();
            const body = (await read(artifactId))?.body;
            if (typeof body !== 'string') throw new Error('Expected the saved request');
            return ApprovalRequestSchema.parse(JSON.parse(body));
        },
        approvalsUpdate: ({ artifactId, request, expectedStatus }) => writeApprovalRequestArtifact({ artifactId, request, expectedStatus, read,
            write: (basis, header, body) => account.updateArtifact(artifactId, header, body, basis, undefined, { savedBy: null }) }),
        runtimeActionExecute: async ({ actionId, input }) => actionId === 'computer.target.get' ? sharedTarget : computerInput(input),
        // The Machine took the start and nothing says yet whether the Session is there.
        sessionSpawnNew: async () => ({ type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' }),
        scmActionExecute: async ({ actionId, input, context }) => {
            // All the real Machine gets: its own name and the Session. That it finds the folder with these is shown in the CLI's createCliActionDeps.scm.test.ts.
            const willow = gitOnMachine.willow && context.defaultSessionId === WILLOW;
            const sessionId = willow ? WILLOW : SESSION;
            expect(context).toMatchObject({ defaultSessionId: sessionId, externalActionTarget: { kind: 'machine', machineId: MACHINE } });
            return createGitSessionRpcHarness(willow ? gitOnMachine.willow : gitOnMachine.folder)(sessionId, getActionSpec(actionId).bindings!.rpcMethod!, { ...input as object, cwd: '.' });
        },
    }));
    const machineCapabilities = { operationProtocolCapabilitiesRevision: 1,
        operationProtocolCapabilities: { sessionMessageReply: { protocolVersions: [1] as const } } };
    for (const actionId of ['action.spec.get', 'session.message.send', 'session.spawn_new', 'computer.input', 'approval.request.decide'] as const) {
        await answerExternalActionAccountForHome(home, serverId, { machineId: MACHINE, tokenEpoch: 0, actionId,
            machine: machineCapabilities, ...(foreignMachine && actionId === 'session.message.send' ? { sessionId: SESSION } : {}), ...custody,
            requesterInvocation: foreignMachine && actionId !== 'action.spec.get' ? 'credentials' : 'optional',
            ...(foreignMachine ? { failure: (result: unknown) => ActionExecuteFailureSchema.safeParse(result).data ?? null } : {}),
            async execute(input: unknown, context: { requestId?: string; signal?: AbortSignal | null; invocation?: { surface: NonNullable<Parameters<typeof daemon.execute>[2]>['surface'] } }) {
                const { requestId, invocation, signal } = context;
                const asks = actionId !== 'action.spec.get';
                const decidesFromApp = beforeDecisionRead !== undefined && actionId === 'approval.request.decide';
                if (actionId === 'approval.request.decide') {
                    decisionSignal = signal;
                    if (foreignMachine) expect(input).toHaveProperty('openedAsk');
                }
                const answered = await daemon.execute(actionId, input, { serverId, serverIdentityId: 'srv_voice_asks', runtimeAccountId: accountId,
                    actionCaller: { kind: 'host' }, surface: asks ? 'voice' : invocation?.surface ?? 'ui', authority: asks ? 'present_user' : 'account_automation',
                    ...(asks ? { actionRequestId: requestId, externalActionTarget: { kind: 'machine', machineId: MACHINE } } as const : {}),
                    // Send reaches this daemon with its native input after the App binds the Voice recipient.
                    ...(asks && actionId !== 'session.message.send' ? { voiceActionTransport: 'mounted_client' as const } : {}),
                    ...(decidesFromApp ? { surface: 'ui' as const } : {}),
                    actionsSettings: normalizeActionsSettingsV1(allows === actionId
                        ? { v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['voice'] } }
                        : { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['voice'] } } }) });
                return answered.ok ? answered.result : answered;
            } });
    }
    await answerExternalActionAccountForHome(home, serverId, { machineId: MACHINE, tokenEpoch: 0, requesterInvocation: 'optional', actionId: 'computer.target.get',
        machine: machineCapabilities, ...custody, execute: () => sharedTarget });
    const metadata = { path: '/work/blue', host: 'desk', machineId: MACHINE, summary: { text: gitOnMachine.willow ? 'Cedar' : 'Blue notes', updatedAt: 1 } };
    const session = createSessionFixture({ id: SESSION, serverId: scope.serverId, active: true, encryptionMode: credentials ? 'e2ee' : 'plain', metadata,
        viewer: createSessionViewerFixture({ follow: { follows: true, notificationLevel: 'all_messages', includeInVoice: true } }) });
    const machine = createMachineFixture({ id: MACHINE, kind: 'persistent', active: true, metadata: { host: 'desk', displayName: 'Desk', homeDir: '/home/alice', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/alice/.happier' } });
    const willowMetadata = { ...metadata, path: gitOnMachine.willow, summary: { text: 'Willow', updatedAt: 1 } };
    const willow = gitOnMachine.willow ? createSessionFixture({ ...session, id: WILLOW, metadata: willowMetadata }) : null;
    storage.setState(state => ({ ...state, profileScope: scope, sessions: { ...state.sessions, [SESSION]: session, ...(willow ? { [WILLOW]: willow } : {}) },
        machines: { [MACHINE]: machine }, machineListByServerId: { ...state.machineListByServerId, [serverId]: [machine] },
        settings: { ...state.settings, voice: content.v.voice as typeof state.settings.voice } }));
    const plainSessionRow = createPlainSessionCurrentProjectionRecordFixture({ id: SESSION, active: true, metadata });
    let sessionRow = plainSessionRow;
    if (credentials) {
        const { encryption } = await account.resolveAccountEncryption();
        if (!encryption) throw new Error('Expected the requester’s Session encryption');
        const dataKey = new Uint8Array(32).fill(32);
        await encryption.initializeSessions(new Map([[SESSION, dataKey]]));
        const cipher = encryption.getSessionEncryption(SESSION);
        if (!cipher || plainSessionRow.ownerMetadata?.t !== 'plain') throw new Error('Expected the Session metadata fixture');
        sessionRow = { ...plainSessionRow, encryptionMode: 'e2ee',
            metadata: await cipher.encryptRaw(JSON.parse(plainSessionRow.metadata ?? '{}')),
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                ownerMetadata: { ...plainSessionRow.ownerMetadata.v, ...nameSessionInOwnerMetadataV1(SESSION, dataKey) },
                material: { type: 'legacy', secret },
                randomBytes: length => crypto.getRandomValues(new Uint8Array(length)),
            }),
            dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'self', purpose: 'session' })),
        };
    }
    for (const query of ['', '?accessProjectionVersion=1']) {
        home.answer(serverId, `/v2/sessions/${SESSION}${query}`, { body: { session: sessionRow } });
        if (willow) home.answer(serverId, `/v2/sessions/${WILLOW}${query}`, { body: { session: createPlainSessionCurrentProjectionRecordFixture({ id: WILLOW, active: true, metadata: willowMetadata }) } });
    }

    const told: string[] = [];
    const continuingReports: string[] = [];
    const readBacks: string[] = [];
    const continuationReadouts: string[] = [];
    const modelSpeech: string[] = [];
    let speaksExactWords = false;
    let playContinuation = false;
    let replyContinuations = 0;
    let duringReadBack: { spoken?: () => void; lastWords?: () => void } = {};
    // The voice service says the App's exact words and reports that as it does live.
    const exactWords = createOpenAiHostTextPlayback({
        bindResponseToOutputItem: true,
        onSyntheticResponseRequested: () => {
            const attemptId = controller.getOwnedAttemptId();
            if (playContinuation && attemptId !== null) controller.noteSyntheticResponseRequested(attemptId);
        },
        capture: () => ({ waitForDrain: async () => { duringReadBack.lastWords?.(); return 'completed'; } }),
        send: async event => {
            const { item } = event as { item: { id: string; content: [{ text: string }] } };
            const [{ text }] = item.content;
            readBacks.push(text);
            const id = `response-${item.id}`;
            const continuation = playContinuation;
            const report = continuation ? deliver : exactWords.observe;
            if (continuation) deliver({ type: 'response_created', responseId: id });
            report({ type: 'response.output_item.added', response_id: id, item: { id: item.id } });
            report({ type: 'response.output_audio.delta', response_id: id, item_id: item.id, delta: 'sound' });
            if (continuation) deliver({ type: 'assistant_output_started', responseId: id });
            duringReadBack.spoken?.();
            report({ type: 'response.output_audio_transcript.done', response_id: id, item_id: item.id, transcript: text });
            report({ type: 'response.done', response: { id, status: 'completed' } });
            if (continuation) {
                deliver({ type: 'response_finished', responseId: id });
                deliver({ type: 'assistant_output_stopped', responseId: id });
            }
        },
    });
    registerVoiceAdapters([{ id: snapshot.adapterId, engineKind: 'local', resolveContextChannel: () => ({ hostAuthoredContext: 'session_context',
        sendContextualUpdate() {}, sendTextMessage(message: Parameters<typeof readVoiceHostText>[0], _context?: string, admit?: () => boolean) {
            if (admit?.() === false) return;
            const { text, continuesPersonTurn } = readVoiceHostText(message);
            told.push(text);
            if (continuesPersonTurn) continuingReports.push(text);
        } }) } as unknown as Parameters<typeof registerVoiceAdapters>[0][number]]);
    const preparation = beginVoiceSessionRuntimePreparation(snapshot, { accountScope: scope, conversationScope: null });
    const feature = await preparation.visualFeature;
    if (!feature?.available) throw new Error('Expected the installed visual feature');
    preparation.adopt({ ...snapshot, status: 'connected' });

    let remoteClose: () => void = () => {};
    let beforeConnectionClosed: Promise<void> | undefined;
    const closing = createDeferred<void>();
    let deliver: (event: VoiceRealtimeJsonValue) => void = () => {};
    let answer: (results: readonly VoiceRealtimeToolResultV1[]) => void = () => {};
    let continued = () => {};
    let ledger: VoiceSpokenDecisionLedger;
    const protocol = createOpenAiRealtimeProtocolAdapter({ prepare: async () => ({ kind: 'declined', code: 'unused' }) });
    const controller: ReturnType<typeof createVoiceConversationController> = createVoiceConversationController({
        adapter: { ...protocol, id: 'asks',
            turnControls: { cancelResponse: 'unsupported', truncatePlayback: 'unsupported', clearInput: false, stopSession: true, resumption: 'none', exactMessage: false },
            decodeControl: event => {
                const type = readRecord(event).type;
                if (typeof type === 'string' && type.startsWith('response.')) {
                    exactWords.observe(event);
                    return [];
                }
                return type === 'conversation.item.input_audio_transcription.completed'
                    ? protocol.decodeControl(event) : [event as VoiceRealtimeCanonicalEvent];
            },
            prepare: async () => ({ kind: 'prepared', session: { config: {}, safeMetadata: null } }) },
        machine: { connecting() {}, connected() {}, ending() {}, disconnected() {}, failed() {
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false });
        } },
        createConnection: async () => {
            const connection = createSdkHandleConnection({ driver: {
                open: async ({ onControl, onRemoteClose }) => {
                    deliver = onControl;
                    remoteClose = () => onRemoteClose('connection_lost', new Error('connection_lost'));
                },
                close: async () => { await beforeConnectionClosed; },
                sendControl: async () => {},
            } });
            return { ...connection, close(reason) {
                closing.resolve();
                return connection.close(reason);
            } };
        },
        isSelectionCurrent: () => true, onCanonicalEvent: async () => {}, clientRequestsResponses: true,
        projectTranscript: ({ event }) => {
            if (event.role === 'assistant' && event.type === 'voice.transcript.final') modelSpeech.push(event.text);
        },
        createToolBarrier: ({ decisionLedger }) => (ledger = decisionLedger, createRealtimeToolBarrierForVoiceHandlers({
            decisionLedger,
            handlers: createVoiceToolHandlers({ playHostText: async request => speaksExactWords ? await exactWords.play(request)
                : { status: 'unavailable', code: 'host_text_playback_unavailable' },
                ...(openSessionOnScreen ? { currentUiContext: {
                    readCurrentUiContext: () => ({ navigation: { area: 'session', screen: 'session', title: metadata.summary.text },
                        session: { sessionId: SESSION }, commands: [] }),
                    readCurrentSessionId: () => SESSION, resolveCurrentUiCommand: () => null, subscribe: () => () => {},
                } } : {}),
                ...(boundSession && currentSessionId ? { currentSessionAddress: { serverId, sessionId: currentSessionId } } : {}),
                resolveSessionId: () => currentSessionId, currentServerId: serverId, currentExecutionTarget: { serverId, machineId: MACHINE }, decisionLedger }),
            readRedactionPrefs: () => readVoicePrivacySettings(storage.getState().settings),
            submitResults: async (_id, results) => { answer(results); },
            // The provider begins the next reply for the same person turn.
            continueResponse: async (_id, signal, turnOrigin, personTurnSeq, hostText, continueAfterReadout) => {
                replyContinuations += 1;
                if (hostText) continuationReadouts.push(hostText);
                if (hostText && playContinuation) {
                    const { status } = await controller.playAppText(exactWords.play, { text: hostText, signal });
                    if (status === 'completed' && !continueAfterReadout) { continued(); return; }
                }
                await controller.sendClientControl({}, { turnOrigin, continuation: true, personTurnSeq });
                continued();
            } })),
    });
    expect(await controller.start({ controlSessionId: 'asks' })).toEqual({ status: 'connected' });
    let reply = 0;
    let spoken = 0;
    const issueTool = (toolName: string, args: Record<string, unknown>, word = false, playingReply?: string) => {
        const responseId = playingReply ?? `reply-${++reply}`;
        if (!playingReply) deliver({ type: 'response_created', responseId });
        if (word) deliver({ type: 'assistant_output_started', responseId });
        deliver({ type: 'tool_calls', responseId, calls: [{ v: 1, responseId, callId: `call-${reply}`, toolName, order: 0, arguments: args as VoiceRealtimeJsonValue }] });
        return responseId;
    };
    const artifacts = home.artifacts(serverId);
    const requests = () => artifacts.list().map(({ id }) => ({ id, ...ApprovalRequestSchema.parse(JSON.parse(artifacts.readPlainBody(id)!)) }));
    let machineSendRequests = 0;
    return {
        serverId, told, continuingReports, readBacks, continuationReadouts, modelSpeech, requests, sentMessages,
        replyContinuations: () => replyContinuations,
        timeOutReply: () => {
            const receipt = createDeferred<string>();
            onReplyTimeout = localId => receipt.resolve(localId);
            return receipt.promise;
        },
        failReplyReturnRelease: () => { returnReleaseUnavailable = true; },
        loseSendReceipt: () => { sendReceiptUnavailable = true; },
        pauseDecisionRead: (beforeRead: () => Promise<void>) => { beforeDecisionRead = beforeRead; },
        decisionSignal: () => decisionSignal,
        interruptReply: () => controller.stopActiveResponse({ replyOnly: true }),
        interruptToolResponse: () => controller.stopActiveResponse(),
        stopWork: () => feature.controlSharedWork('stop'),
        async createSettingsRequest(value: number) {
            const result = await executeDefaultActionInCapturedAccount(account, 'approval.request.create', {
                actionId: 'settings.set', actionArgs: { anchor: SETTING, value },
                createdBy: { surface: 'agent' }, summary: `Change the speech threshold to ${value}`,
            }, { surface: 'agent', authority: 'account_automation', serverId, actionRequestId: `agent-setting-${value}` });
            expect(result).toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
            if (!result.ok) throw new Error('Expected the settings request');
            return (result.result as { artifactId: string }).artifactId;
        },
        async createMachineSendRequest(message: string) {
            const actionId = 'session.message.send';
            const result = await daemon.execute(actionId, { sessionId: SESSION, message, reply: 'none' }, {
                serverId, serverIdentityId: 'srv_voice_asks', runtimeAccountId: accountId, actionCaller: { kind: 'host' },
                surface: 'voice', authority: 'present_user', actionRequestId: `earlier-send-${++machineSendRequests}`,
                externalActionTarget: { kind: 'machine', machineId: MACHINE },
                actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['voice'] } } }),
            });
            expect(result).toMatchObject({ ok: true, result: { artifactId: expect.any(String) } });
            if (!result.ok) throw new Error('Expected the Machine’s send request');
            return (result.result as { artifactId: string }).artifactId;
        },
        waiting: () => feature.waitingRequests.read(),
        shownApproval: (artifactId: string) => ledger.readShownApprovalRequest(`approval:${artifactId}`),
        async replaceRequestedMessage(artifactId: string, message: string) {
            const artifact = await read(artifactId);
            if (typeof artifact?.body !== 'string') throw new Error('Expected the saved request');
            const request = ApprovalRequestSchema.parse(JSON.parse(artifact.body));
            const changed = ApprovalRequestSchema.parse({ ...request, actionArgs: { ...readRecord(request.actionArgs), message } });
            expect(await account.updateArtifact(artifactId, buildApprovalRequestArtifactHeaderV1(changed), JSON.stringify(changed), artifact)).not.toBeNull();
        },
        computerInput,
        /** The person shares their screen, and Voice has a picture of it. */
        async sharesScreen(access: 'see' | 'use' = 'use', allowUse = false) {
            if (!feature.available) throw new Error('Expected the installed visual feature');
            const share = await feature.reviewComputerShare({ source: { machineId: MACHINE, target: SCREEN.target, provider: SCREEN.provider }, processingDestination: 'Voice', access },
                { sourceId: SCREEN.sourceId, allowUse, signal: new AbortController().signal, accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) } }).share();
            if (!('marks' in share)) throw new Error('Expected the shared screen');
            feature.presentComputerCapture(share, { ok: true, result: { ...SCREEN, status: 'captured', captureId: 'picture', frame: { mimeType: 'image/png', base64: 'CQ==' },
                geometry: { captureWidth: 1, captureHeight: 1, nativeWidth: 1, nativeHeight: 1, scaleX: 1, scaleY: 1, originX: 0, originY: 0, crop: { x: 0, y: 0, width: 1, height: 1 } } } });
            deliver({ type: 'input_transcript_finished' });
            await new Promise(resolve => setTimeout(resolve, 0));
            await admitVoiceVisualTurn(ledger, ledger.currentPersonTurnSeq(), scope);
            return { access: () => feature.readComputerShare()?.access, inputResult: () => feature.readComputerControlResult(share), stop: () => feature.controlSharedWork('stop') };
        },
        saved: () => version - 1,
        /** The Home takes its time with a save. */
        saveWaitsFor: (until: Promise<void>) => { saving = until; },
        stored: () => JSON.stringify(content),
        /** From here on the voice service can say the App's exact words. */
        speakExactWords: (during: typeof duringReadBack = {}) => { speaksExactWords = true; duringReadBack = during; },
        /** The person starts to talk while the exact words are heard. */
        talkOver: () => { exactWords.observe({ type: 'input_audio_buffer.speech_started' }); },
        personSpeaks: () => { deliver({ type: 'input_transcript_finished' }); },
        beginSpokenAnswer(text: string) {
            const turn = ++spoken;
            const itemId = `answer-${turn}`;
            deliver({ type: 'input_audio_committed', itemId });
            const events = protocol.decodeControl({ type: 'conversation.item.input_audio_transcription.completed', item_id: itemId,
                event_id: `transcription-${turn}`, transcript: text });
            for (const event of events) if (event.type !== 'transcript') deliver(event);
            return () => { for (const event of events) if (event.type === 'transcript') deliver(event); };
        },
        speaksAnswer(text: string) {
            const itemId = `answer-${++spoken}`;
            deliver({ type: 'input_audio_committed', itemId });
            deliver({ type: 'conversation.item.input_audio_transcription.completed', item_id: itemId,
                event_id: `transcription-${spoken}`, transcript: text });
        },
        playHostContinuations: () => { playContinuation = true; },
        pauseSend: (until: () => Promise<void>) => { beforeSend = until; },
        sendFromInstalledAgent(message: string, personTurnSeq: number, signal: AbortSignal, occurrenceId = message) {
            const conversationSessionId = 'installed-agent-conversation';
            storage.getState().applySessions([createSessionFixture({ id: conversationSessionId, serverId: scope.serverId })]);
            const bindings = voiceSessionBindingStore.getState();
            bindings.bind({ adapterId: snapshot.adapterId, controlSessionId: snapshot.sessionId, conversationSessionId,
                conversationSessionAddress: { serverId: scope.serverId, sessionId: conversationSessionId },
                transcriptMode: 'native_session', targetSessionAddress: { serverId: scope.serverId, sessionId: SESSION }, updatedAt: 1 });
            const handle = {
                accountLifetime: account.accountLifetime,
                actionInvocation: { caller: { kind: 'host' }, surface: 'voice', authority: 'present_user' },
                backend: 'daemon', agentBackendId: null, client: new DaemonVoiceAgentClient(scope),
                metadataSessionId: null, rpcSessionId: 'native-session', transcriptEpoch: 0, voiceAgentId: 'native-voice-run',
                toolTurnContext: { current: { turnOrigin: 'person', personTurnSeq } },
            } as const;
            return createVoiceRunActionReverseHandler(handle, VOICE_AGENT_GLOBAL_SESSION_ID)({
                v: 1, actionId: 'session.message.send', input: { sessionTitle: null, message, reply: 'none' },
                voiceRun: { runId: handle.voiceAgentId, sessionId: handle.rpcSessionId,
                    occurrenceId, actionRequestId: occurrenceId, turnId: 'person-turn' },
            }, { signal }).finally(() => { bindings.unbind(conversationSessionId); });
        },
        /** The reply in which the model calls this tool, after a first word if it says one. The next reply says what came back. */
        async calls(toolName: string, args: Record<string, unknown>, {
            word = false, playingReply, continuation = true,
        }: { word?: boolean; playingReply?: string; continuation?: boolean } = {}): Promise<Record<string, any>> { // Untyped tool-result JSON.
            const answered = new Promise<readonly VoiceRealtimeToolResultV1[]>(resolve => { answer = resolve; });
            const goesOn = new Promise<void>(resolve => { continued = resolve; });
            const responseId = issueTool(toolName, args, word, playingReply);
            const [result] = await answered;
            if (!playingReply) deliver({ type: 'response_finished', responseId });
            if (continuation) await goesOn;
            return result!;
        },
        async callsTogether(...tools: ReadonlyArray<readonly [string, Record<string, VoiceRealtimeJsonValue>]>) {
            const answered = new Promise<readonly VoiceRealtimeToolResultV1[]>(resolve => { answer = resolve; });
            const goesOn = new Promise<void>(resolve => { continued = resolve; });
            const responseId = `reply-${++reply}`;
            deliver({ type: 'response_created', responseId });
            deliver({ type: 'tool_calls', responseId, calls: tools.map(([toolName, args], order) => ({
                v: 1, responseId, callId: `call-${reply}-${order}`, toolName, order, arguments: args,
            })) });
            const results = await answered;
            deliver({ type: 'response_finished', responseId });
            await goesOn;
            return results;
        },
        /** Emits the event order around playback, with an optional speech onset. */
        async reads({ over = false, before = false, wordEnds = false, lastMoment = false, silent = false, written = false, cutOff = false, text = '', duringPlayback }: {
            over?: boolean; before?: boolean; wordEnds?: boolean; lastMoment?: boolean; silent?: boolean; written?: boolean; cutOff?: boolean;
            text?: string; duringPlayback?: (responseId: string) => Promise<void>;
        } = {}) {
            const wordId = `reply-${reply}`;
            const responseId = `reply-${++reply}`;
            deliver({ type: 'response_created', responseId });
            if (before) deliver({ type: 'input_speech_started' });
            if (!silent && !written) deliver({ type: 'assistant_output_started', responseId });
            if (text) deliver({ type: 'transcript', event: { v: 1, type: 'voice.transcript.final', role: 'assistant',
                epoch: 1, sequence: reply, revision: 1, eventId: `event-${reply}`, itemId: responseId, provenance: 'live', text } });
            if (duringPlayback) await duringPlayback(responseId);
            deliver({ type: 'response_finished', responseId, ...(written ? { textOnly: true } : {}) });
            if (wordEnds) deliver({ type: 'assistant_output_stopped', responseId: wordId });
            if (over || lastMoment) deliver({ type: 'input_speech_started' });
            if (!silent && !written) deliver({ type: 'assistant_output_stopped', responseId, ...(cutOff ? { interrupted: true } : {}) });
            await new Promise(resolve => setTimeout(resolve, 0));
        },
        tap: (artifactId: string) => createDefaultActionExecutor().execute('approval.request.decide', { artifactId, decision: 'approve' },
            { surface: 'ui', authority: 'present_user', serverId }),
        reconnect: () => controller.requestReconnect(),
        loseLine: () => remoteClose(),
        issueTool,
        delayConnectionClose(until: Promise<void>) {
            beforeConnectionClosed = until;
            return closing.promise;
        },
        hangUp: () => { setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false }); },
        async disconnect() {
            await controller.stop();
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false });
        },
        async end() {
            await controller.stop();
            account.dispose();
            setVoiceSessionSnapshot({ ...snapshot, status: 'disconnected', canStop: false });
        },
    };
}

describe('What Voice asks aloud before it does something', () => {
    let call: Awaited<ReturnType<typeof startCall>>;
    const begin = async (...args: Parameters<typeof startCall>) => { call = await startCall(...args); call.personSpeaks(); };
    const asksForSetting = (value: number) => call.calls('action_execute', { actionId: 'settings.set', input: { anchor: SETTING, value } });
    let hideCard = () => {};
    const showCard = () => { hideCard = registerVoiceGlancePresentation(() => {}); };
    const says = (artifactId: string, decision: 'approve' | 'reject' | 'cancel' = 'approve') =>
        call.calls('action_execute', { actionId: 'approval.request.decide', input: { artifactId, decision } });
    const decidesHostedApproval = (artifactId: string, decision: 'approve' | 'reject' = 'approve', continuation = true) =>
        call.calls('approval_request_decide', { artifactId, decision }, { continuation });
    beforeEach(async () => { await home.reset(); });
    afterEach(async () => {
        await call.end();
        hideCard();
        hideCard = () => {};
        resetVoiceSessionStoreForTests();
        resetVoiceAdapterRegistryForTests();
        storage.setState(initial, true);
        await home.reset();
    });

    it('refuses repeated input on a See-only Computer share without an approval or a card result', async () => {
        call = await startCall({}, null, { asksFirst: 'computer.input' });
        const screen = await call.sharesScreen('see');
        call.speakExactWords();
        for (const x of [0, 1]) {
            const result = await call.calls('action_execute', { actionId: 'computer.input', input: {
                captureId: 'picture', operation: { kind: 'click', x, y: 0 },
            } });
            expect(result).toMatchObject({ status: 'error', errorCode: 'share_use_required' });
            expect(result).not.toHaveProperty('output.details.explanation');
        }
        expect(call.requests()).toEqual([]);
        expect(call.waiting()).toEqual([]);
        expect(call.readBacks).toEqual([]);
        expect(screen.inputResult()).toBeNull();
        expect(call.computerInput).not.toHaveBeenCalled();
    });

    it.each([
        { words: 'Yes.', decision: 'approve', status: 'executed', access: 'use' },
        { words: 'No.', decision: 'reject', status: 'rejected', access: 'see' },
    ] as const)('continues the Hosted share-use reply after the App takes $words first', async ({ words, decision, status, access }) => {
        call = await startCall({}, null, { asksFirst: 'computer.input' });
        const screen = await call.sharesScreen('see', true);
        const asked = await call.calls('action_execute', { actionId: 'computer.input', input: {
            captureId: 'picture', operation: { kind: 'click', x: 0, y: 0 },
        } });
        expect(asked).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created' } } });
        const { artifactId } = asked.output.result;
        expect(call.waiting()).toMatchObject([{ artifactId }]);
        await call.reads({ text: asked.summary });
        const beforeDecision = call.replyContinuations();

        call.speaksAnswer(words);
        await vi.waitFor(() => {
            expect(call.waiting()).toEqual([]);
            expect(screen.access()).toBe(access);
        });
        expect(await decidesHostedApproval(artifactId, decision, false)).toMatchObject({
            status: 'success', output: { artifactId, status },
        });
        await vi.waitFor(() => expect(call.replyContinuations()).toBe(beforeDecision + 1));
        expect(call.told).toEqual([]);
        expect(call.computerInput).not.toHaveBeenCalled();
    });

    it.each(['a spoken yes', 'Stop', 'End'] as const)('lets %s settle a step on the shared screen where the person chose Ask', async end => {
        call = await startCall({}, null, { asksFirst: 'computer.input' });
        const screen = await call.sharesScreen();
        const asked = await call.calls('action_execute', { actionId: 'computer.input', input: { captureId: 'picture', operation: { kind: 'click', x: 0, y: 0 } } });
        const { artifactId, voiceApprovalGuidance } = asked.output.result;
        expect(call.requests()).toMatchObject([{ id: artifactId, status: 'open' }]);
        expect(call.computerInput).not.toHaveBeenCalled();
        if (end !== 'a spoken yes') {
            expect(call.waiting()).toMatchObject([{ artifactId, actionId: 'computer.input' }]);
            if (end === 'End') await call.disconnect();
            else await screen.stop();
            await vi.waitFor(() => expect(call.requests()).toMatchObject([{ status: 'canceled' }]));
            expect(call.computerInput).not.toHaveBeenCalled();
        } else {
            expect(voiceApprovalGuidance).toBe('spoken_decision');
            await call.reads();
            call.personSpeaks();
            await says(artifactId);
            expect(call.requests()).toMatchObject([{ status: 'executed' }]);
            expect(call.computerInput).toHaveBeenCalledOnce();
            // The Home tells every device that the request changed.
            publishHomeAccountChange(call.serverId, [artifactId]);
            await vi.waitFor(() => expect(screen.inputResult()).toMatchObject({ ok: true, value: { status: 'dispatched' } }));
        }
        expect(call.waiting()).toEqual([]);
    });

    describe('Computer takeover during approved input', () => {
        type Interruption = Extract<ComputerActionResultV1, { status: 'interrupted' }>;
        const settlements = [
            { name: 'before the first step', completion: 'known', inputResult: null, interruptionCause: 'human_interrupted', says: 'errors.personHadControl' },
            { name: 'after dispatch', completion: 'known', inputResult: { status: 'dispatched' }, interruptionCause: 'human_interrupted', says: 'errors.personHadControl' },
            { name: 'after partial typing', completion: 'known', code: 'text_partially_typed', inputResult: { status: 'verified', property: 'address' }, interruptionCause: 'human_interrupted', says: 'errors.personHadControl' },
            { name: 'after a refusal', completion: 'known', inputResult: { status: 'failed', code: 'stale_capture' }, interruptionCause: 'human_interrupted', says: 'errors.personHadControl' },
            { name: 'with a known takeover and no receipt', completion: 'known', interruptionCause: 'human_interrupted', says: 'errors.personHadControl' },
            { name: 'after an ordinary stop', completion: 'known', interruptionCause: 'user_canceled', says: 'voiceSurface.actionCanceled' },
            { name: 'with unknown delivery', completion: 'unknown', interruptionCause: 'human_interrupted', says: 'errors.scmOutcomeUnknown' },
        ] satisfies readonly (Pick<Interruption, 'completion' | 'code' | 'inputResult' | 'interruptionCause'> & {
            name: string; says: 'errors.personHadControl' | 'voiceSurface.actionCanceled' | 'errors.scmOutcomeUnknown';
        })[];

        it.each(settlements)('reports the input result $name and leaves the rest stopped', async ({ name: _name, says, ...settlement }) => {
            const actionId = 'computer.input';
            call = await startCall({}, null, { asksFirst: actionId });
            await call.sharesScreen();
            const toolInput = { actionId, input: { captureId: 'picture', operation: { kind: 'click', x: 0, y: 0 } } };
            const interrupted = { ...SCREEN, status: 'interrupted', ...settlement } satisfies Interruption;
            call.computerInput.mockReturnValueOnce(interrupted);

            const answer = await call.calls('action_execute', toolInput);
            const { artifactId } = answer.output.result;
            expect(call.requests()).toMatchObject([{ id: artifactId, status: 'open' }]);
            expect(call.computerInput).not.toHaveBeenCalled();
            call.pauseDecisionRead(async () => {});
            const decision = await call.tap(artifactId);
            expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true });
            publishHomeAccountChange(call.serverId, [artifactId]);
            await vi.waitFor(() => expect(call.told).toHaveLength(1));
            const report = call.told[0]!.split('\n')[0]!;
            const { result } = JSON.parse(report.slice(report.indexOf('{'))) as { result: unknown };
            const errorCode = settlement.completion === 'unknown' ? 'outcome_unknown' : settlement.interruptionCause;
            expect(result).toMatchObject({ ok: false, errorCode });
            expect(resolveVoiceToolResultHumanSummary({ toolName: 'action_execute', toolInput, toolResult: result,
                shareFilePaths: false, shareSessionSummary: false, outcomeOnly: true,
            })).toBe(t(says));
            if ('code' in settlement) expect(result).toHaveProperty('details.code', settlement.code);
            if ('inputResult' in settlement) {
                expect(result).toHaveProperty('details.inputResult', settlement.inputResult);
            } else {
                expect(result).not.toHaveProperty('details.inputResult');
            }
            expect(call.computerInput).toHaveBeenCalledOnce();
            expect(call.continuingReports).toEqual([]);
        });
    });

    it.each(['same connection', 'after reconnect'] as const)('Hosted keeps the question the person heard after refusing an unseen request (%s)', async connection => {
        await begin();
        const asked = await asksForSetting(1100);
        const first: string = asked.output.result.artifactId;
        expect(asked.summary).toContain('1.1 s');
        await call.reads({ text: asked.summary });
        const unseen = await call.createSettingsRequest(1200);
        call.personSpeaks();
        expect(await says(unseen)).toMatchObject({ status: 'error', errorCode: 'spoken_decision_required' });
        await call.reads({ text: 'I can help with something else in the meantime.' });
        expect(call.modelSpeech).toEqual([asked.summary, 'I can help with something else in the meantime.']);
        if (connection === 'after reconnect') expect(await call.reconnect()).toBe(true);

        call.personSpeaks();
        expect(await says(unseen)).toMatchObject({ status: 'error', errorCode: 'spoken_decision_required' });
        expect(call.saved()).toBe(0);
        const answer = await says(first);
        expect(answer).toMatchObject({ status: 'success' });
        expect(call.requests()).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: first, status: 'executed' }),
            expect.objectContaining({ id: unseen, status: 'open' }),
        ]));
        expect(call.saved()).toBe(1);

        await call.reads({ text: answer.summary || 'The first setting change was saved.' });
        call.personSpeaks();
        const found = await call.calls('approval_request_get', { artifactId: unseen });
        expect(found).toMatchObject({ status: 'success', output: { request: { summary: expect.stringContaining('1.2 s') } } });
        await call.reads({ text: found.output.request.summary });
        call.personSpeaks();
        expect(await says(unseen)).toMatchObject({ status: 'success' });
        expect(call.requests().find(item => item.id === unseen)?.status).toBe('executed');
        expect(call.saved()).toBe(2);
    });

    it.each(['unread', 'the only one heard', 'both', 'unread replacement', 'replacement', 'same model answer'] as const)(
        'Hosted routes the actual spoken answer using the presented question (%s)', async mode => {
            await begin();
            const first = await asksForSetting(1100);
            let second: Awaited<ReturnType<typeof asksForSetting>> | undefined;
            if (mode === 'the only one heard') await call.createSettingsRequest(1200);
            if (mode === 'both') second = await asksForSetting(1200);
            if (mode !== 'unread') await call.reads({ text: second ? `${first.summary} ${second.summary}` : first.summary });
            if (mode === 'replacement' || mode === 'unread replacement') {
                call.personSpeaks();
                second = await asksForSetting(1200);
                if (mode === 'replacement') await call.reads({ text: second.summary });
            }

            call.speaksAnswer('Yes.');
            if (mode === 'same model answer') await says(first.output.result.artifactId);
            const expected = mode === 'unread' || mode === 'both' || mode === 'unread replacement' ? undefined
                : (mode === 'replacement' ? second : first)?.output.result.artifactId;
            if (expected) await vi.waitFor(() => expect(call.requests().find(item => item.id === expected)?.status).toBe('executed'));
            await call.reads({ text: 'Ready.' });
            expect(call.requests().filter(item => item.status !== 'open').map(item => item.id)).toEqual(expected ? [expected] : []);
            expect(call.saved()).toBe(expected ? 1 : 0);
        });

    it('Local uses the words heard on the microphone to answer an ordinary Ask without a model decision', async () => {
        call = await startCall({}, null, { asksFirst: 'settings.set' });
        const local = beginLocalVoiceSpokenDecisionLedger();
        const heard: string[] = [];
        speech.speak.mockImplementation((text, options) => {
            heard.push(text);
            options.onStart?.();
            options.onDone?.();
        });
        try {
            const playbackController = createVoicePlaybackController();
            const sendTurn = vi.fn<Parameters<typeof sendVoiceTextTurn>[0]['voiceAgentSessions']['sendTurn']>()
                .mockResolvedValueOnce({ assistantText: '', actions: [attachVoiceAgentActionEffectId({
                    t: 'action_execute', args: { actionId: 'settings.set', input: { anchor: SETTING, value: 1100 } },
                }, 'local-setting-question')] })
                .mockResolvedValue({ assistantText: 'Ready.', actions: [] });
            const settings = { voice: { providerId: 'local_conversation', providers: {
                local_conversation: { schemaVersion: 1, config: {
                    conversationMode: 'agent', tts: { autoSpeakReplies: true, provider: 'device' },
                } },
            } } };
            const speak = (userText: string, localId: string) => sendVoiceTextTurn({
                sessionId: SESSION, userText, settings, playbackController, voiceAgentSessions: { sendTurn },
                speechTurnSeq: local.ledger.beginPersonTurn(),
                durableDispatch: { localId, deliveryCommand: 'interrupt_and_send' },
            });
            await speak('Change the speech threshold to 1.1 seconds.', 'local-setting-ask');
            expect(heard.at(-1)).toContain('1.1 s');
            expect(call.requests()).toMatchObject([{ status: 'open' }]);

            await speak('Yes.', 'local-setting-yes');
            expect(call.requests()).toMatchObject([{ status: 'executed' }]);
            expect(call.saved()).toBe(1);
            expect(sendTurn.mock.calls.map(([, text]) => text)).not.toContain('Yes.');
        } finally {
            speech.speak.mockReset();
            local.dispose();
        }
    });

    it.each(['unanswered', 'already approved'] as const)(
        'Local installed Agent makes a send visible to Voice and End handles it as %s', async decision => {
            call = await startCall({ shareSessionSummary: true }, SESSION, { asksFirst: 'session.message.send' });
            const ordinary = await call.createSettingsRequest(1200);
            const local = beginLocalVoiceSpokenDecisionLedger();
            const controller = new AbortController();
            const enteredSend = createDeferred<void>();
            const releaseSend = createDeferred<void>();
            call.pauseSend(async () => { enteredSend.resolve(); await releaseSend.promise; });
            const pending = call.sendFromInstalledAgent('Please check the notes.', local.ledger.beginPersonTurn(), controller.signal);
            let approval: Promise<unknown> | undefined;
            try {
                const sendRequest = { actionId: 'session.message.send', status: 'open' };
                await vi.waitFor(() => expect(call.requests()).toContainEqual(expect.objectContaining(sendRequest)));
                const artifactId = call.requests().find(({ actionId }) => actionId === sendRequest.actionId)!.id;
                await vi.waitFor(() => expect(call.waiting()).toMatchObject([{ artifactId, actionId: 'session.message.send' }]));
                expect(await pending).toMatchObject({ execution: { ok: true, result: {
                    artifactId, voiceApprovalGuidance: 'spoken_decision',
                    voiceApprovalQuestion: expect.stringContaining('Please check the notes.'),
                } } });
                expect(call.sentMessages).toEqual([]);

                if (decision === 'already approved') {
                    approval = call.tap(artifactId);
                    await enteredSend.promise;
                }
                call.hangUp();
                releaseSend.resolve();
                await approval;
                await vi.waitFor(() => expect(call.requests()).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: artifactId, status: decision === 'already approved' ? 'executed' : 'open' }),
                    expect.objectContaining({ id: ordinary, status: 'open' }),
                ])));
                if (decision === 'unanswered') {
                    call.pauseDecisionRead(async () => {});
                    expect(await call.tap(artifactId)).toMatchObject({ ok: true });
                }
                expect(call.sentMessages.map(item => item.message)).toEqual(['Please check the notes.']);
                expect(call.told).toEqual([]);
            } finally {
                controller.abort();
                releaseSend.resolve();
                await pending;
                await approval;
                local.dispose();
            }
        });

    it.each(['End', 'turn interruption'] as const)('handles a Local installed Agent approval still arriving after %s', async reason => {
        call = await startCall({ shareSessionSummary: true }, SESSION, { asksFirst: 'session.message.send' });
        const local = beginLocalVoiceSpokenDecisionLedger();
        const controller = new AbortController();
        const created = createDeferred<void>();
        const release = createDeferred<void>();
        home.artifacts(call.serverId).afterNextCreate(() => { created.resolve(); return release.promise; });
        const message = 'Please check the notes.';
        const pending = call.sendFromInstalledAgent(message, local.ledger.beginPersonTurn(), controller.signal);
        try {
            await Promise.race([created.promise, pending.then(() => { throw new Error('Send returned before the Home stored its approval'); })]);
            expect(call.requests()).toMatchObject([{ status: 'open' }]);
            expect(call.waiting()).toEqual([]);
            const { id } = call.requests()[0]!;
            call.pauseDecisionRead(async () => {});
            if (reason === 'End') call.hangUp();
            else controller.abort();
            release.resolve();
            await pending;
            if (reason === 'turn interruption') {
                expect(call.waiting()).toMatchObject([{ artifactId: id }]);
                const repeated = await call.sendFromInstalledAgent(message, local.ledger.beginPersonTurn(), new AbortController().signal, 'repeat-send');
                expect(repeated).toMatchObject({ execution: { ok: true, result: { artifactId: id, voiceApprovalGuidance: 'spoken_decision' } } });
                expect(call.requests()).toMatchObject([{ id, status: 'open' }]);
                await call.stopWork();
                await vi.waitFor(() => expect(call.requests()).toMatchObject([{ id, status: 'canceled' }]));
                expect(call.waiting()).toEqual([]);
                expect(call.sentMessages).toEqual([]);
                return;
            }
            expect(call.waiting()).toEqual([]);
            expect(call.requests()).toMatchObject([{ id, status: 'open' }]);
            expect(await call.tap(id)).toMatchObject({ ok: true });
            expect(call.requests()).toMatchObject([{ id, status: 'executed' }]);
            expect(call.sentMessages.map(item => item.message)).toEqual([message]);
            expect(call.told).toEqual([]);
        } finally {
            controller.abort();
            release.resolve();
            await pending;
            local.dispose();
        }
    });

    it('Local keeps the question the person heard after refusing a decision on an unseen request', async () => {
        call = await startCall({}, null, { asksFirst: 'settings.set' });
        const heard: string[] = [];
        speech.speak.mockImplementation((text, options) => {
            heard.push(text);
            options.onStart?.();
            options.onDone?.();
        });
        try {
            const playbackController = createVoicePlaybackController();
            const sendTurn = vi.fn<Parameters<typeof sendVoiceTextTurn>[0]['voiceAgentSessions']['sendTurn']>();
            const voiceAgentSessions = { sendTurn };
            const settings = { voice: { providerId: 'local_conversation', providers: {
                local_conversation: { schemaVersion: 1, config: {
                    conversationMode: 'agent', tts: { autoSpeakReplies: true, provider: 'device' },
                } },
            } } };
            let turn = 0;
            const execute = async (userText: string, ...actions: { actionId: ActionId; input: Record<string, unknown> }[]) => {
                const localId = `voice-input-${++turn}`;
                sendTurn.mockResolvedValueOnce({ assistantText: 'I will check that.', actions: actions.map((args, index) =>
                    attachVoiceAgentActionEffectId({ t: 'action_execute', args }, `${localId}-${index}`)) })
                    .mockResolvedValueOnce({ assistantText: 'I can help with something else in the meantime.', actions: [] });
                await sendVoiceTextTurn({ sessionId: SESSION, userText, settings, playbackController, voiceAgentSessions,
                    durableDispatch: { localId, deliveryCommand: 'interrupt_and_send' } });
            };
            const decision = (artifactId: string) => ({ actionId: 'approval.request.decide' as const, input: { artifactId, decision: 'approve' } });

            await execute('Change the speech threshold to 1.1 seconds.', { actionId: 'settings.set', input: { anchor: SETTING, value: 1100 } });
            const [asked] = call.requests();
            expect(asked).toMatchObject({ status: 'open' });
            expect(heard.at(-1)).toContain('1.1 s');
            const unseen = await call.createSettingsRequest(1200);
            await execute('Do you have an update?', decision(unseen));
            expect(heard.at(-1)).toBe('I can help with something else in the meantime.');
            expect(call.saved()).toBe(0);
            await execute('Yes.', decision(unseen));
            expect(call.requests().find(item => item.id === unseen)?.status).toBe('open');
            expect(call.saved()).toBe(0);
            await execute('Yes.', decision(asked!.id));
            expect(call.requests()).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: asked!.id, status: 'executed' }),
                expect.objectContaining({ id: unseen, status: 'open' }),
            ]));
            expect(call.saved()).toBe(1);
        } finally {
            speech.speak.mockReset();
        }
    });

    it('Local recovers from a refused decision after listing two requests', async () => {
        call = await startCall();
        const first = await call.createSettingsRequest(1100);
        const second = await call.createSettingsRequest(1200);
        const heard: string[] = [];
        speech.speak.mockImplementation((text, options) => {
            heard.push(text);
            options.onStart?.();
            options.onDone?.();
        });
        try {
            const playbackController = createVoicePlaybackController();
            const voiceAgentSessions = {
                sendTurn: vi.fn<Parameters<typeof sendVoiceTextTurn>[0]['voiceAgentSessions']['sendTurn']>(),
            };
            const settings = { voice: { providerId: 'local_conversation', providers: {
                local_conversation: { schemaVersion: 1, config: {
                    conversationMode: 'agent', tts: { autoSpeakReplies: true, provider: 'device' },
                } },
            } } };
            let turn = 0;
            let effect = 0;
            const action = (actionId: ActionId, input: Record<string, unknown>) => ({
                assistantText: '',
                actions: [attachVoiceAgentActionEffectId({ t: 'action_execute', args: { actionId, input } }, `approval-effect-${++effect}`)],
            });
            const results: unknown[] = [];
            voiceAgentSessions.sendTurn.mockImplementation(async (_sessionId, text) => {
                if (text === 'What is waiting?') return action('approval.request.list', { status: 'open' });
                if (text === 'Yes.') return action('approval.request.decide', { artifactId: first, decision: 'approve' });
                const { toolResults } = readRecord(parseVoiceToolResultsFollowUp(text));
                if (!Array.isArray(toolResults)) throw new Error('Expected the Local tool result');
                const entry = readRecord(toolResults[0]);
                const { actionId } = readRecord(entry.args);
                const result = readRecord(entry.result);
                results.push(result);
                const body = readRecord(result.result);
                if (actionId === 'approval.request.list' && Array.isArray(body.items)) {
                    return { assistantText: body.items.map(item => readRecord(item).summary).join(' '), actions: [] };
                }
                const { nextStep } = readRecord(result.details);
                if (result.errorCode === 'spoken_decision_required' && typeof nextStep === 'string' && nextStep.includes('approval_request_get')) {
                    return action('approval.request.get', { artifactId: first });
                }
                const { summary } = readRecord(body.request);
                return { assistantText: typeof summary === 'string' ? summary : '', actions: [] };
            });
            const say = async (userText: string) => await sendVoiceTextTurn({
                sessionId: SESSION, userText, settings, playbackController, voiceAgentSessions,
                durableDispatch: { localId: `approval-input-${++turn}`, deliveryCommand: 'interrupt_and_send' },
            });

            await say('What is waiting?');
            expect(heard.at(-1)).toContain('1.1 s');
            expect(heard.at(-1)).toContain('1.2 s');
            await say('Yes.');
            expect(results).toContainEqual(expect.objectContaining({ ok: false, errorCode: 'spoken_decision_required' }));
            expect(call.saved()).toBe(0);
            expect(call.requests().filter(item => item.status === 'open')).toHaveLength(2);
            const question = heard.at(-1);
            await say('Yes.');
            expect(call.requests()).toEqual(expect.arrayContaining([
                expect.objectContaining({ id: first, status: 'executed' }),
                expect.objectContaining({ id: second, status: 'open' }),
            ]));
            expect(call.saved()).toBe(1);
            expect(question).toContain('1.1 s');
            expect(question).not.toContain('1.2 s');
        } finally {
            speech.speak.mockReset();
        }
    });

    it.each(['cut in', 'two in the list', 'an earlier question'] as const)('settles a looked-up request after asking it again (%s)', async route => {
        await begin();
        const first = await call.createSettingsRequest(1100);
        const second = route === 'cut in' ? undefined : await call.createSettingsRequest(1200);
        const get = async (artifactId: string) => {
            const found = await call.calls('approval_request_get', { artifactId });
            expect(found).toMatchObject({
                status: 'success', output: { artifactId, request: { status: 'open', summary: expect.any(String) } },
            });
            return found.output.request.summary as string;
        };
        if (route === 'two in the list') {
            const listed = await call.calls('approval_request_list', { status: 'open' });
            expect(listed).toMatchObject({ status: 'success', output: { items: expect.arrayContaining([
                { artifactId: first, status: 'open', actionId: 'settings.set' },
                { artifactId: second, status: 'open', actionId: 'settings.set' },
            ].map(item => expect.objectContaining(item))) } });
            const shown = listed.output.items.map(({ summary }: { summary: string }) => summary).join(' ');
            expect(shown).toContain('1.1 s');
            expect(shown).toContain('1.2 s');
            await call.reads({ text: shown });
            call.personSpeaks();
        } else {
            const text = await get(first);
            await call.reads({ text, ...(route === 'cut in' ? { over: true, cutOff: true } : {}) });
            call.personSpeaks();
            if (route === 'an earlier question') {
                await call.reads({ text: await get(second!) });
                call.personSpeaks();
            }
        }

        const answerAgain = async (artifactId: string, version: number) => {
            const refused = await says(artifactId);
            expect(refused).toMatchObject({ status: 'error', errorCode: 'spoken_decision_required' });
            expect(call.requests().find(item => item.id === artifactId)?.status).toBe('open');
            expect(call.saved()).toBe(version);
            const { nextStep } = readRecord(refused.errorDetails);
            if (typeof nextStep === 'string' && nextStep.includes('approval_request_get')) {
                await call.reads({ text: await get(artifactId) });
            } else {
                await call.reads({ silent: true });
            }
            call.personSpeaks();
            const answer = await says(artifactId);
            expect(answer).toMatchObject({ status: 'success' });
            expect(call.requests().find(item => item.id === artifactId)?.status).toBe('executed');
            expect(call.saved()).toBe(version + 1);
            await call.reads({ text: answer.summary || 'The setting was saved.' });
        };
        await answerAgain(first, 0);
        if (route === 'two in the list') {
            call.personSpeaks();
            await answerAgain(second!, 1);
        }
        const saved = call.saved();
        await says(first);
        expect(call.saved()).toBe(saved);
    });

    it('settles one approval per answer when both questions were heard together', async () => {
        await begin();
        const first = await asksForSetting(1100);
        const second = await asksForSetting(1200);
        const firstId: string = first.output.result.artifactId;
        const secondId: string = second.output.result.artifactId;
        expect(first.summary).toContain('1.1 s');
        expect(second.summary).toContain('1.2 s');
        await call.reads({ text: [first.summary, second.summary].join(' ') });

        call.personSpeaks();
        expect(await says(firstId)).toMatchObject({ status: 'success' });
        await says(secondId);
        expect(call.requests()).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: firstId, status: 'executed' }),
            expect.objectContaining({ id: secondId, status: 'open' }),
        ]));
        expect(call.saved()).toBe(1);
        await call.reads({ text: 'The first setting change was saved.' });

        call.personSpeaks();
        expect(await says(secondId)).toMatchObject({ status: 'success' });
        expect(call.requests().find(item => item.id === secondId)?.status).toBe('executed');
        expect(call.saved()).toBe(2);
    });

    it('says what a new Session is, where it runs and its first message', async () => {
        await begin();
        const asked = await call.calls('spawnSession', { title: 'voice finish', initialInput: { text: 'say hello' },
            executionTarget: { serverId: 'srv_voice_asks', machineId: MACHINE }, directory: { kind: 'managed' } });
        expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { kind: 'approval_request_created', voiceApprovalGuidance: 'spoken_decision' } });
        for (const fact of ['voice finish', 'say hello', 'Desk', 'Claude', t('voiceSurface.approvalAnswerRequired')]) expect(asked.summary).toContain(fact);
        expect(asked.summary).not.toContain(t('voiceSurface.approvalDetailsOnScreen'));
        expect(asked.summary).not.toContain(MACHINE);
    });

    it.each(['Open Code', 'opencode'])('asks for the Agent the person named, heard as %s', async spokenAgentName => {
        await begin();
        const asked = await call.calls('spawnSession', { spokenAgentName, initialInput: { text: 'say hello' },
            executionTarget: { serverId: 'srv_voice_asks', machineId: MACHINE }, directory: { kind: 'managed' } });
        expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
        expect(asked.summary).toContain('OpenCode');
        const [request] = call.requests();
        if (!request || !('actionArgs' in request)) throw new Error('Expected the Action request');
        const { actionArgs } = request;
        expect(actionArgs).toMatchObject({ agentTarget: { kind: 'agent', identity: { localId: 'opencode' } } });
        expect(actionArgs).not.toHaveProperty('spokenAgentName');
    });

    it('starts on the computer of the call when Voice names none', async () => {
        await begin();
        const asked = await call.calls('spawnSession', { spokenAgentName: 'Open Code', initialInput: { text: 'say hello' }, directory: { kind: 'managed' } });
        expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
        expect(call.requests()).toMatchObject([{ actionArgs: { executionTarget: { machineId: MACHINE } } }]);
    });

    it('starts in a private folder when Voice names no folder', async () => {
        await begin();
        const asked = await call.calls('spawnSession', { initialInput: { text: 'say hello' },
            executionTarget: { serverId: 'srv_voice_asks', machineId: MACHINE } });
        expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
        expect(call.requests()).toMatchObject([{ actionArgs: { directory: { kind: 'managed' } } }]);
    });

    it('never calls a start done that nobody confirmed, after the person said yes', async () => {
        await begin();
        const asked = await call.calls('spawnSession', { initialInput: { text: 'say hello' } });
        const { artifactId } = asked.output.result ?? asked.output;
        await call.reads();
        call.personSpeaks();
        const answered = await says(artifactId);
        expect(call.requests()).toMatchObject([{ id: artifactId, status: 'executed' }]);
        expect(answered.summary, JSON.stringify(answered)).toBe(t('voiceSurface.sessionStartUnsure'));
    });

    it('starts in a private folder when Voice names no folder', async () => {
        await begin();
        const asked = await call.calls('spawnSession', { initialInput: { text: 'say hello' },
            executionTarget: { serverId: 'srv_voice_asks', machineId: MACHINE } });
        expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
        expect(call.requests()).toMatchObject([{ actionArgs: { directory: { kind: 'managed' } } }]);
    });

    it('asks nothing for an Agent it does not know, and says where the names are', async () => {
        await begin();
        const answered = await call.calls('spawnSession', { spokenAgentName: 'Nonesuch', initialInput: { text: 'say hello' },
            executionTarget: { serverId: 'srv_voice_asks', machineId: MACHINE }, directory: { kind: 'managed' } });
        expect(answered, JSON.stringify(answered)).toMatchObject({ status: 'error', errorCode: 'invalid_parameters',
            errorDetails: { issues: [{ path: ['spokenAgentName'], message: expect.stringContaining('listAgentBackends') }] } });
        expect(call.requests()).toEqual([]);
    });

    it('names the Agent on the card before anything is opened', async () => {
        await begin();
        const { renderScreen } = await import('@/dev/testkit');
        const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
        const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
        const OpenCard = () => {
            const model = useVoiceSurfaceModel({ variant: 'sidebar' });
            return model ? createElement(VoiceGlance, { model, presentation: 'popover' }) : null;
        };
        const card = await renderScreen(createElement(OpenCard));
        try {
            await act(async () => { await call.calls('spawnSession', { title: 'voice finish', initialInput: { text: 'say hello' },
                executionTarget: { serverId: 'srv_voice_asks', machineId: MACHINE }, directory: { kind: 'managed' } }); });
            await vi.waitFor(() => expect(card.getTextContent()).toContain('Desk'));
            await vi.waitFor(() => expect(card.getTextContent()).toContain('Claude'));
        } finally { await card.unmount(); }
    });

    it('keeps names and paths it may not share out of the question and says that they are on the screen', async () => {
        await begin({ shareSessionSummary: false, shareFilePaths: false, shareDeviceInventory: false }, SESSION);
        const asked = await call.calls('sendSessionMessage', { sessionTitle: null, message: 'Look at /work/blue/notes.md', reply: 'none' });
        expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
        const heard = JSON.stringify(asked);
        for (const hidden of ['Blue notes', 'notes.md', 'Desk']) expect(heard).not.toContain(hidden);
        expect(asked.summary).toContain(t('voiceSurface.approvalDetailsOnScreen'));
    });

    it('names the Session a message goes to when it may', async () => {
        await begin({ shareSessionSummary: true }, SESSION);
        const asked = await call.calls('sendSessionMessage', { sessionTitle: null, message: 'Ship it', reply: 'none' });
        for (const fact of ['Blue notes', 'Ship it']) expect(asked.summary).toContain(fact);
        expect(asked.summary).not.toContain(t('voiceSurface.approvalDetailsOnScreen'));
    });

    it.each(['End', 'lost line'] as const)('leaves a listed send for later approval after %s', async close => {
        await begin({}, SESSION, { boundSession: true });
        const message = 'How is the review going?';
        const asked = await call.calls('sendSessionMessage', { sessionTitle: null, message, reply: 'return' });
        expect(asked.output).toMatchObject({ kind: 'approval_request_created' });
        const { artifactId } = asked.output;
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui', authority: 'present_user', serverId: call.serverId } as const;
        const listOpen = () => executor.execute('approval.request.list', { status: 'open' }, context);
        const open = { ok: true, result: { items: [expect.objectContaining({ artifactId, status: 'open' })] } };
        expect(await listOpen()).toMatchObject(open);

        if (close === 'End') await call.disconnect();
        else call.loseLine();
        await vi.waitFor(() => expect(call.waiting()).toEqual([]));

        expect(await listOpen()).toMatchObject(open);
        expect(call.sentMessages).toEqual([]);
        call.pauseDecisionRead(async () => {});
        expect(await call.tap(artifactId)).toMatchObject({ ok: true });
        await call.tap(artifactId);
        publishHomeAccountChange(call.serverId, [artifactId]);
        expect(call.requests()).toMatchObject([{ id: artifactId, status: 'executed' }]);
        expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'return', returnToSessionId: SESSION }]);
        expect(call.told).toEqual([]);
    });

    it('leaves a send still arriving during lost-line cleanup for one later approval', async () => {
        await begin({}, SESSION, { boundSession: true });
        const stored = createDeferred<void>();
        const releaseSave = createDeferred<void>();
        const releaseClose = createDeferred<void>();
        home.artifacts(call.serverId).afterNextCreate(() => { stored.resolve(); return releaseSave.promise; });
        const message = 'How is the review going?';
        try {
            call.issueTool('sendSessionMessage', { sessionTitle: null, message, reply: 'none' });
            await stored.promise;
            expect(call.requests()).toMatchObject([{ status: 'open' }]);
            expect(call.waiting()).toEqual([]);
            const { id } = call.requests()[0]!;
            call.pauseDecisionRead(async () => {});
            const closing = call.delayConnectionClose(releaseClose.promise);
            call.loseLine();
            await closing;

            releaseSave.resolve();
            await vi.waitFor(() => {
                expect(call.requests()).toMatchObject([{ id, status: 'open' }]);
                expect(call.waiting()).toMatchObject([{ artifactId: id }]);
            });
            releaseClose.resolve();
            await vi.waitFor(() => expect(call.waiting()).toEqual([]));
            expect(call.requests()).toMatchObject([{ id, status: 'open' }]);
            expect(await call.tap(id)).toMatchObject({ ok: true });
            await call.tap(id);
            expect(call.requests()).toMatchObject([{ id, status: 'executed' }]);
            expect(call.sentMessages.map(item => item.message)).toEqual([message]);
            expect(call.told).toEqual([]);
        } finally {
            releaseSave.resolve();
            releaseClose.resolve();
        }
    });

    it('keeps an open send on reply-only interruption and withdraws it on full Stop', async () => {
        await begin({}, SESSION, { boundSession: true });
        const asked = await call.calls('sendSessionMessage', { sessionTitle: null, message: 'Please check the notes.', reply: 'none' }, { word: true });
        const { artifactId } = asked.output;
        expect(call.waiting()).toMatchObject([{ artifactId }]);
        // Let the tool barrier finish while the provider still owns this reply's playback.
        await new Promise(resolve => setTimeout(resolve, 0));
        call.pauseDecisionRead(async () => {});

        call.interruptReply();
        expect(call.waiting()).toMatchObject([{ artifactId }]);
        expect(call.requests()).toMatchObject([{ id: artifactId, status: 'open' }]);

        await call.stopWork();
        await vi.waitFor(() => expect(call.requests()).toMatchObject([{ id: artifactId, status: 'canceled' }]));
        expect(call.waiting()).toEqual([]);
        expect(call.sentMessages).toEqual([]);
    });

    it.each(['hang up', 'stop'] as const)('handles %s while the computer is receiving a tap', async close => {
        await begin({}, SESSION, { boundSession: true });
        const message = 'How is the review going?';
        const send = { message, reply: 'return' };
        const openSessionSend = { ...send, sessionTitle: null };
        const sendSchema = getActionSpec('session.message.send').surfaceBindings!.voice!.inputSchema;
        const voiceSend = sendSchema.safeParse(openSessionSend).success ? openSessionSend : send;
        const asked = await call.calls('sendSessionMessage', voiceSend);
        expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
        const { artifactId } = asked.output;
        expect(call.waiting()).toMatchObject([{ artifactId }]);
        expect(call.requests()).toMatchObject([{ id: artifactId, status: 'open' }]);
        const second = close === 'hang up'
            ? (await call.calls('sendSessionMessage', { ...voiceSend, message: 'A separate message' })).output.artifactId
            : null;

        const reading = createDeferred<void>();
        const release = createDeferred<void>();
        call.pauseDecisionRead(() => { reading.resolve(); return release.promise; });
        const { useApprovalDecisionHandler } = await import('@/components/tools/shell/approvals/useApprovalDecisionHandler');
        const { id: _artifactId, ...request } = call.requests()[0]!;
        const header = buildApprovalRequestArtifactHeaderV1(request);
        const decider = await renderHook(() => useApprovalDecisionHandler({ id: artifactId, header }, request, SESSION, call.serverId));
        const tapped = decider.getCurrent()('approve');
        try {
            await Promise.race([reading.promise, tapped.then(() => { throw new Error('Approval returned before the Machine read it'); })]);
            if (close === 'hang up') await call.disconnect();
            else await call.stopWork();
            await decider.unmount();
            await vi.waitFor(() => expect(call.waiting()).toEqual([]));
            if (second) {
                expect(call.requests()).toMatchObject([{ id: artifactId, status: 'open' }, { id: second, status: 'open' }]);
            } else {
                await vi.waitFor(() => expect(call.requests()).toMatchObject([{ id: artifactId, status: 'canceled' }]));
            }
        } finally {
            release.resolve();
            await tapped;
        }

        expect(call.requests()).toContainEqual(expect.objectContaining({ id: artifactId, status: second ? 'executed' : 'canceled' }));
        expect(call.sentMessages).toEqual(second ? [{ sessionId: SESSION, message, reply: 'return', returnToSessionId: SESSION }] : []);
    });

    it.each(['unchanged', 'changed'] as const)('settles a spoken yes for a %s request on another person’s Machine', async state => {
        await begin({ shareSessionSummary: true }, SESSION, { foreignMachine: true });
        const message = 'How is the review going?';
        const asked = await call.calls('sendSessionMessage', { message, reply: 'none', sessionTitle: null });
        expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { kind: 'approval_request_created', artifactId: expect.any(String) } });
        expect(asked.summary).toContain(message);
        expect(asked.output).not.toHaveProperty('request');
        const { artifactId } = asked.output;
        expect(call.waiting()).toMatchObject([{ artifactId }]);
        expect(call.waiting()[0]).not.toHaveProperty('request');
        expect(call.waiting()[0]).not.toHaveProperty('shownApprovalRequest');
        await call.reads({ text: asked.summary });
        if (state === 'changed') await call.replaceRequestedMessage(artifactId, 'Send this replacement instead');
        call.personSpeaks();
        const decision = await says(artifactId);

        if (state === 'changed') {
            expect(decision, JSON.stringify({ decision, delivered: call.sentMessages })).toMatchObject({
                output: { result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false } } },
            });
            expect(decision.summary).toContain(t('approvals.staleFailure'));
            expect(call.sentMessages).toEqual([]);
        } else {
            expect(decision).toMatchObject({ status: 'success' });
            expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'none', returnToSessionId: undefined }]);
        }
    });

    it.each(['unchanged', 'changed'] as const)('looks up Voice’s own %s request before deciding a spoken yes', async state => {
        await begin({ shareSessionSummary: true }, SESSION, { foreignMachine: true });
        const originalMessage = 'How is the review going?';
        const asked = await call.calls('sendSessionMessage', { message: originalMessage, reply: 'none', sessionTitle: null });
        expect(asked).toMatchObject({ status: 'success', output: { kind: 'approval_request_created', artifactId: expect.any(String) } });
        expect(asked.summary).toContain(originalMessage);
        const { artifactId } = asked.output;
        await call.reads({ text: asked.summary });
        const message = state === 'changed' ? 'Send this replacement instead' : originalMessage;
        if (state === 'changed') await call.replaceRequestedMessage(artifactId, message);
        call.personSpeaks();

        const get = async () => {
            const found = await call.calls('approval_request_get', { artifactId });
            expect(found).toMatchObject({ status: 'success', output: { request: { status: 'open', summary: expect.any(String) } } });
            return found;
        };
        const found = await get();
        const firstAnswer = await says(artifactId);
        let decision = firstAnswer;
        if (state === 'changed') {
            expect(call.sentMessages).toEqual([]);
            await call.reads({ text: found.output.request.summary });
            call.personSpeaks();
            await get();
            decision = await says(artifactId);
        }
        expect(decision, JSON.stringify(decision)).toMatchObject({ status: 'success', output: { result: { status: 'executed' } } });
        expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'none', returnToSessionId: undefined }]);
        if (state === 'changed') {
            expect(firstAnswer).toMatchObject({ status: 'error', errorCode: 'spoken_decision_required',
                errorDetails: { nextStep: expect.stringContaining('approval_request_get') } });
        }
    });

    it.each(['unchanged', 'changed'] as const)('binds Hosted playback to the question heard when a request fetched during playback is %s', async state => {
        await begin({ shareSessionSummary: true }, SESSION, { foreignMachine: true });
        const originalMessage = 'How is the review going?';
        const message = state === 'changed' ? 'Send this replacement instead' : originalMessage;
        const asked = await call.calls('sendSessionMessage', { message: originalMessage, reply: 'none', sessionTitle: null });
        expect(asked).toMatchObject({ status: 'success', output: { kind: 'approval_request_created', artifactId: expect.any(String) } });
        const { artifactId } = asked.output;
        const get = async (playingReply?: string) => {
            const found = await call.calls('approval_request_get', { artifactId }, { playingReply });
            expect(found).toMatchObject({ status: 'success', output: { request: { status: 'open', summary: expect.any(String) } } });
            return found.output.request.summary as string;
        };
        await call.reads({ text: asked.summary, async duringPlayback(responseId) {
            if (state === 'changed') await call.replaceRequestedMessage(artifactId, message);
            await get(responseId);
        } });

        if (state === 'changed') {
            // The old audio drained, so the new body must still be awaiting its own readout.
            expect(call.shownApproval(artifactId)).toBeUndefined();
            // The provider finishes the lookup's continuation without speaking the replacement yet.
            await call.reads({ silent: true });
            call.speaksAnswer('Yes.');
            await call.reads({ text: await get() });
            const shown = call.shownApproval(artifactId)?.request;
            if (!shown || !('actionArgs' in shown)) throw new Error('Expected the shown action request');
            expect(shown.actionArgs).toMatchObject({ message });
            expect(call.sentMessages).toEqual([]);
        }
        call.speaksAnswer('Yes.');
        await vi.waitFor(() => expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'none', returnToSessionId: undefined }]));
    });

    it.each(['approval receipt', 'uncertain send with a model answer'] as const)('Local binds the yes to the question actually heard after %s', async mode => {
        const uncertainSend = mode === 'uncertain send with a model answer';
        call = await startCall({ sharePermissionRequests: true }, null,
            uncertainSend ? { allows: 'session.message.send' } : { asksFirst: 'settings.set' });
        const earlier = await call.createSettingsRequest(1200);
        const heard: string[] = [];
        speech.speak.mockImplementation((text, options) => {
            heard.push(text);
            options.onStart?.();
            options.onDone?.();
        });
        try {
            const playbackController = createVoicePlaybackController();
            const sendTurn = vi.fn<Parameters<typeof sendVoiceTextTurn>[0]['voiceAgentSessions']['sendTurn']>();
            const voiceAgentSessions = { sendTurn };
            const settings = { voice: { providerId: 'local_conversation', providers: {
                local_conversation: { schemaVersion: 1, config: {
                    conversationMode: 'agent', tts: { autoSpeakReplies: true, provider: 'device' },
                } },
            } } };
            let turn = 0;
            const action = (actionId: ActionId, input: Record<string, unknown>) => ({ t: 'action_execute', args: { actionId, input } });
            const decide = (artifactId: string) => action('approval.request.decide', { artifactId, decision: 'approve' });
            const get = action('approval.request.get', { artifactId: earlier });
            async function say(userText: string, actions: readonly { t: string; args: Record<string, unknown> }[]) {
                const localId = `local-lookup-${mode}-${++turn}`;
                sendTurn.mockResolvedValueOnce({ assistantText: '', actions: actions.map((item, index) =>
                    attachVoiceAgentActionEffectId(item, `${localId}-${index}`)) })
                    .mockImplementationOnce(async (_id, prompt) => {
                        const { toolResults } = readRecord(parseVoiceToolResultsFollowUp(prompt));
                        if (!Array.isArray(toolResults)) throw new Error('Expected the tool results');
                        const lookup = toolResults.find(item => readRecord(readRecord(item).args).actionId === 'approval.request.get');
                        if (!lookup) return { assistantText: '', actions: [] };
                        const result = readRecord(readRecord(lookup).result);
                        expect(result.ok, JSON.stringify(toolResults)).toBe(true);
                        expect(result).toMatchObject({ result: { request: { status: 'open' } } });
                        if (uncertainSend) expect(toolResults).toContainEqual(expect.objectContaining({
                            result: expect.objectContaining({ ok: true, status: 'outcomeUnknown', code: 'session_input_pending' }),
                        }));
                        const { summary } = readRecord(readRecord(result.result).request);
                        if (typeof summary !== 'string') throw new Error('Expected the looked-up question');
                        return { assistantText: summary, actions: [] };
                    });
                await sendVoiceTextTurn({ sessionId: SESSION, userText, settings, playbackController, voiceAgentSessions,
                    durableDispatch: { localId, deliveryCommand: 'interrupt_and_send' } });
                sendTurn.mockReset();
            }

            if (uncertainSend) {
                call.loseSendReceipt();
                await say('Send this note, and tell me what is waiting for approval.', [
                    get, { t: 'sendSessionMessage', args: { message: 'Please review this note.', sessionTitle: null, reply: 'none' } },
                ]);
                expect(call.sentMessages).toEqual([expect.objectContaining({ sessionId: SESSION, message: 'Please review this note.' })]);
                expect(heard.at(-1)).toContain(t('session.askRecord.unsure'));
                expect(heard.at(-1)).toContain('1.2 s');
                await say('Yes.', [decide(earlier)]);
                expect(call.requests().find(item => item.id === earlier)?.status).toBe('executed');
                expect(call.saved()).toBe(1);
                return;
            }

            await say('Change the speech threshold to 1.1 seconds.', [action('settings.set', { anchor: SETTING, value: 1100 })]);
            const announced = call.requests().find(request => request.id !== earlier);
            if (!announced) throw new Error('Expected the App to ask about the new setting');
            expect(heard.at(-1)).toContain('1.1 s');

            await say('Yes, and what is the earlier request?', [decide(announced.id), get]);
            expect(call.requests().find(item => item.id === announced.id)?.status).toBe('executed');
            expect(call.saved()).toBe(1);
            expect(heard.at(-1)).not.toContain('1.2 s');
            await say('Yes.', [decide(earlier)]);
            expect(call.saved()).toBe(1);
            expect(call.requests().find(item => item.id === earlier)?.status).toBe('open');

            await say('What is the earlier request?', [get]);
            expect(heard.at(-1)).toContain('1.2 s');
            await say('Yes.', [decide(earlier)]);
            expect(call.requests().find(item => item.id === earlier)?.status).toBe('executed');
            expect(call.saved()).toBe(2);
        } finally {
            speech.speak.mockReset();
        }
    });

    it.each(['approval question', 'send receipt'] as const)('Hosted does not count the App’s %s as the looked-up question', async hostReadout => {
        await begin({ shareSessionSummary: true }, SESSION, { foreignMachine: true });
        const message = 'Send the earlier note';
        const earlier = await call.createMachineSendRequest(message);
        const newerMessage = 'Send the new note';
        let newest: string | undefined;
        if (hostReadout === 'send receipt') {
            const asked = await call.calls('sendSessionMessage', { message: newerMessage, sessionTitle: null, reply: 'none' });
            newest = asked.output.artifactId;
            await call.reads({ text: asked.summary });
            call.personSpeaks();
        }

        call.playHostContinuations();
        const followUp = newest
            ? ['approval_request_decide', { artifactId: newest, decision: 'approve' }] as const
            : ['sendSessionMessage', { message: newerMessage, sessionTitle: null, reply: 'none' }] as const;
        const [found] = await call.callsTogether(['approval_request_get', { artifactId: earlier }], followUp);
        expect(found).toMatchObject({ output: { request: { status: 'open' } } });
        expect(call.readBacks).toEqual([expect.any(String)]);
        expect(call.readBacks[0]).not.toContain(message);
        const sentBeforeYes = newest ? [newerMessage] : [];

        if (newest) {
            // The follow-up starts to speak, but the person interrupts before the whole question is heard.
            await call.reads({ text: 'The other request…', over: true, cutOff: true });
        }
        call.personSpeaks();
        await says(earlier);
        expect(call.sentMessages.map(item => item.message)).toEqual(sentBeforeYes);

        const lookedUp = await call.calls('approval_request_get', { artifactId: earlier });
        await call.reads({ text: lookedUp.output.request.summary });
        call.personSpeaks();
        expect(await says(earlier)).toMatchObject({ output: { result: { status: 'executed' } } });
        expect(call.sentMessages.map(item => item.message)).toEqual([...sentBeforeYes, message]);
    });

    it('does not count the privacy refusal as a readout of the approval request', async () => {
        await begin({ sharePermissionRequests: false }, SESSION, { foreignMachine: true });
        const artifactId = await call.createMachineSendRequest('How is the review going?');
        const found = await call.calls('approval_request_get', { artifactId });
        expect(found).toMatchObject({ output: { ok: false, errorCode: 'privacy_disabled' } });
        await call.reads({ text: 'I cannot see the request.' });
        call.personSpeaks();
        const decision = await says(artifactId);
        expect({ delivered: call.sentMessages, decision }).toMatchObject({
            delivered: [], decision: { status: 'error', errorCode: 'spoken_decision_required' },
        });
    });

    it.each(['unchanged', 'changed'] as const)('settles a spoken yes after looking up the %s request on another person’s Machine', async state => {
        await begin({ shareSessionSummary: true }, SESSION, { foreignMachine: true });
        const message = 'How is the review going?';
        const artifactId = await call.createMachineSendRequest(message);
        expect(call.waiting()).toEqual([]);
        const found = await call.calls('approval_request_get', { artifactId });
        expect(found).toMatchObject({ status: 'success', output: { request: { status: 'open', summary: expect.any(String) } } });
        expect(JSON.stringify(found.output)).not.toContain(message);
        await call.reads({ text: found.output.request.summary });
        if (state === 'changed') await call.replaceRequestedMessage(artifactId, 'Send this replacement instead');
        call.personSpeaks();
        const decision = await says(artifactId);
        if (state === 'changed') {
            expect(decision, JSON.stringify({ decision, delivered: call.sentMessages })).toMatchObject({
                output: { result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false } } },
            });
            expect(call.sentMessages).toEqual([]);
        } else {
            expect(decision).toMatchObject({ status: 'success' });
            expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'none', returnToSessionId: undefined }]);
        }
    });

    it('requires a new readout and binds it when the initial approval question could not read the request', async () => {
        await begin({ shareSessionSummary: true }, SESSION, { foreignMachine: true });
        const artifacts = home.artifacts(call.serverId);
        let firstReadUnavailable = true;
        artifacts.afterNextCreate(async () => {
            const [artifact] = artifacts.list();
            const path = `/v1/artifacts/${artifact.id}`;
            home.answer(call.serverId, `GET ${path}`, { select: async (_body, request) => {
                if (firstReadUnavailable) return { status: 404, body: { error: 'Artifact not found' } };
                const response = await artifacts.handle(path, request.init);
                if (!response) throw new Error('Expected the Home artifact route');
                return { status: response.status, body: await response.json() };
            } });
        });
        const asked = await call.calls('sendSessionMessage', { message: 'How is the review going?', reply: 'none', sessionTitle: null });
        expect(asked).toMatchObject({ status: 'success', output: { artifactId: expect.any(String) } });
        expect(asked.summary).toContain(t('voiceSurface.approvalDetailsOnScreen'));
        const { artifactId } = asked.output;
        firstReadUnavailable = false;
        await call.reads({ text: asked.summary });
        call.personSpeaks();

        const found = await call.calls('approval_request_get', { artifactId });
        expect(found).toMatchObject({ status: 'success', output: { request: { status: 'open', summary: expect.any(String) } } });
        await says(artifactId);
        expect(call.sentMessages).toEqual([]);

        await call.reads({ text: found.output.request.summary });
        await call.replaceRequestedMessage(artifactId, 'Send this replacement instead');
        call.personSpeaks();
        expect(await says(artifactId)).toMatchObject({
            output: { result: { status: 'failed', execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false } } },
        });
        expect(call.sentMessages).toEqual([]);
    });

    it('binds a second readout of changed work and keeps it answerable after a repeat lookup', async () => {
        await begin({ shareSessionSummary: true }, SESSION, { foreignMachine: true });
        const artifactId = await call.createMachineSendRequest('How is the review going?');
        const first = await call.calls('approval_request_get', { artifactId });
        expect(first).toMatchObject({ status: 'success', output: { request: { status: 'open', summary: expect.any(String) } } });
        await call.reads({ text: first.output.request.summary });
        call.personSpeaks();

        const message = 'Send this replacement instead';
        await call.replaceRequestedMessage(artifactId, message);
        const second = await call.calls('approval_request_get', { artifactId });
        expect(second).toMatchObject({ status: 'success', output: { request: { status: 'open', summary: expect.any(String) } } });
        await call.reads({ text: second.output.request.summary });
        call.personSpeaks();

        const repeated = await call.calls('approval_request_get', { artifactId });
        expect(repeated).toMatchObject({ status: 'success', output: { request: { status: 'open' } } });
        const decision = await says(artifactId);
        expect(decision, JSON.stringify(decision)).toMatchObject({ status: 'success', output: { result: { status: 'executed' } } });
        expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'none', returnToSessionId: undefined }]);
    });

    it('asks Voice to get the request after reading a list with just one request on another person’s Machine', async () => {
        await begin({ shareSessionSummary: true }, SESSION, { foreignMachine: true });
        const artifactId = await call.createMachineSendRequest('How is the review going?');
        const listed = await call.calls('approval_request_list', { status: 'open' });
        expect(listed).toMatchObject({ status: 'success', output: { items: [{ artifactId, summary: expect.any(String) }] } });
        const [item] = listed.output.items;
        expect(item).not.toHaveProperty('request');
        await call.reads({ text: item.summary });
        call.personSpeaks();
        const decision = await says(artifactId);
        expect(decision).toMatchObject({ status: 'error', errorCode: 'spoken_decision_required',
            errorDetails: { nextStep: expect.stringContaining('approval_request_get') } });
        expect(call.sentMessages).toEqual([]);
    });

    it('keeps the fetched request when the spoken question cannot be formatted', async () => {
        const privacy = { ...settingsDefaults.voice.privacy, shareSessionSummary: true };
        await begin(privacy, SESSION, { foreignMachine: true });
        const message = 'How is the review going?';
        const artifactId = await call.createMachineSendRequest(message);
        const account = await captureLazyActionAccountContext(call.serverId);
        try {
            // A fault while formatting the caller’s words, after the real artifact has been read.
            const input = { toJSON() { throw new Error('Voice question formatting failed'); } };
            await expect(readSpokenApprovalQuestion({ artifactId, account, input, prefs: privacy })).resolves.toMatchObject({
                full: t('voiceSurface.approvalDetailsOnScreen'), short: null, request: { actionArgs: { message } },
            });
        } finally { account.dispose(); }
    });

    it.each(['transcript', 'tool'] as const)('reports one Hosted approval outcome when the %s arrives first', async first => {
        await begin({}, SESSION, { boundSession: true });
        const message = 'Ask about the mango.';
        const asked = await call.calls('sendSessionMessage', { sessionTitle: null, message, reply: 'none' });
        expect(asked).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
        const { artifactId } = asked.output;
        await call.reads({ text: asked.summary });
        const beforeDecision = call.continuationReadouts.length;

        const sending = createDeferred<void>();
        const release = createDeferred<void>();
        call.pauseSend(() => { sending.resolve(); return release.promise; });
        const transcript = first === 'tool' ? call.beginSpokenAnswer('Yes.') : () => call.speaksAnswer('Yes.');
        try {
            if (first === 'transcript') {
                transcript();
                await sending.promise;
            }
            const answering = decidesHostedApproval(artifactId);
            if (first === 'tool') {
                await Promise.race([sending.promise, answering.then(result => { throw new Error(JSON.stringify(result)); })]);
                transcript();
            }
            // Let the other input reach the App while the Machine has yet to finish the send.
            await new Promise<void>(resolve => setImmediate(resolve));
            expect(call.sentMessages).toEqual([]);
            release.resolve();

            const answer = await answering;
            expect(answer).toMatchObject({ status: 'success', summary: t('voiceSurface.sessionSendQueued', {}) });
            publishHomeAccountChange(call.serverId, [artifactId]);
            await vi.waitFor(() => expect(call.waiting()).toEqual([]));
            expect(call.requests()).toMatchObject([{ id: artifactId, status: 'executed' }]);
            expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'none' }]);
            expect([...call.continuationReadouts.slice(beforeDecision), ...call.readBacks, ...call.told]).toEqual([answer.summary]);
        } finally {
            release.resolve();
        }
    });

    it('returns an already spoken Hosted approval result without starting another reply', async () => {
        await begin({}, SESSION, { boundSession: true });
        const asked = await call.calls('sendSessionMessage', { sessionTitle: null, message: 'Ask about the mango.', reply: 'none' });
        const { artifactId } = asked.output;
        await call.reads({ text: asked.summary });
        const beforeDecision = call.replyContinuations();

        call.speaksAnswer('Yes.');
        await vi.waitFor(() => expect(call.requests()).toMatchObject([{ id: artifactId, status: 'executed' }]));
        publishHomeAccountChange(call.serverId, [artifactId]);
        await vi.waitFor(() => expect(call.told).toEqual([expect.stringContaining(t('voiceSurface.sessionSendQueued', {}))]));

        const answer = await decidesHostedApproval(artifactId, 'approve', false);
        expect(answer).toMatchObject({ status: 'success', summary: t('voiceSurface.sessionSendQueued', {}) });
        expect(call.sentMessages).toHaveLength(1);
        expect(call.replyContinuations()).toBe(beforeDecision);
    });

    it.each(['contrary', 'interrupted'] as const)('leaves the Hosted approval notice with the App for a %s tool response', async (kind) => {
        await begin({}, SESSION, { boundSession: true });
        const asked = await call.calls('sendSessionMessage', { sessionTitle: null, message: 'Ask about the mango.', reply: 'none' });
        const { artifactId } = asked.output;
        await call.reads({ text: asked.summary });
        const beforeDecision = call.replyContinuations();

        const sending = createDeferred<void>();
        const release = createDeferred<void>();
        call.pauseSend(() => { sending.resolve(); return release.promise; });
        call.speaksAnswer('Yes.');
        try {
            await sending.promise;
            if (kind === 'contrary') {
                const answer = await decidesHostedApproval(artifactId, 'reject', false);
                expect(answer).toMatchObject({ status: 'error', errorCode: 'approval_conflict' });
            } else {
                const answering = decidesHostedApproval(artifactId, 'approve', false);
                await new Promise<void>(resolve => setImmediate(resolve));
                call.interruptToolResponse();
                release.resolve();
                await answering;
            }
        } finally {
            release.resolve();
        }
        await vi.waitFor(() => expect(call.requests()).toMatchObject([{ id: artifactId, status: 'executed' }]));
        publishHomeAccountChange(call.serverId, [artifactId]);
        await vi.waitFor(() => expect(call.told).toEqual([expect.stringContaining(t('voiceSurface.sessionSendQueued', {}))]));
        expect(call.sentMessages).toHaveLength(1);
        expect(call.replyContinuations()).toBe(beforeDecision);
    });

    it('returns the original Hosted approval refusal when the Machine changes the work', async () => {
        await begin({ shareSessionSummary: true }, SESSION, { foreignMachine: true });
        const asked = await call.calls('sendSessionMessage', { sessionTitle: null, message: 'Ask about the mango.', reply: 'none' });
        const { artifactId } = asked.output;
        await call.reads({ text: asked.summary });
        await call.replaceRequestedMessage(artifactId, 'Ask about the avocado instead.');
        call.speaksAnswer('Yes.');

        const answer = await decidesHostedApproval(artifactId);
        expect(answer).toMatchObject({ output: { status: 'failed',
            execution: { ok: false, errorCode: 'approval_stale', effectAttempted: false } } });
        expect(call.sentMessages).toEqual([]);
    });

    it('reports the queued message once when return release fails after an approved send', async () => {
        await begin({}, SESSION, { boundSession: true });
        call.failReplyReturnRelease();
        const message = 'How is the review going?';
        const send = { message, reply: 'return' };
        const openSessionSend = { ...send, sessionTitle: null };
        const sendSchema = getActionSpec('session.message.send').surfaceBindings!.voice!.inputSchema;
        const asked = await call.calls('sendSessionMessage', sendSchema.safeParse(openSessionSend).success ? openSessionSend : send);
        expect(asked.output).toMatchObject({ kind: 'approval_request_created' });
        const { artifactId } = asked.output;
        await call.reads({ text: asked.summary });
        call.personSpeaks();
        const beforeDecision = call.continuationReadouts.length;
        const decision = await says(artifactId);

        expect(call.requests()).toMatchObject([{ id: artifactId, status: 'failed',
            execution: { errorCode: 'session_reply_return_unavailable', details: { admission: { status: 'accepted' } } } }]);
        expect(decision.summary).toBe(t('voiceSurface.sessionSendQueued', {}));
        publishHomeAccountChange(call.serverId, [artifactId]);
        await vi.waitFor(() => expect(call.waiting()).toEqual([]));
        expect([...call.continuationReadouts.slice(beforeDecision), ...call.readBacks, ...call.told]).toEqual([decision.summary]);
        expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'return', returnToSessionId: SESSION }]);
    });

    it('shares a failed Hosted approval outcome once when return release fails', async () => {
        await begin({}, SESSION, { boundSession: true });
        call.failReplyReturnRelease();
        const message = 'How is the review going?';
        const send = { message, reply: 'return' };
        const openSessionSend = { ...send, sessionTitle: null };
        const sendSchema = getActionSpec('session.message.send').surfaceBindings!.voice!.inputSchema;
        const asked = await call.calls('sendSessionMessage', sendSchema.safeParse(openSessionSend).success ? openSessionSend : send);
        expect(asked.output).toMatchObject({ kind: 'approval_request_created' });
        const { artifactId } = asked.output;
        await call.reads({ text: asked.summary });
        const sending = createDeferred<void>();
        const release = createDeferred<void>();
        call.pauseSend(() => { sending.resolve(); return release.promise; });
        call.speaksAnswer('Yes.');
        const beforeDecision = call.continuationReadouts.length;
        await sending.promise;
        const answering = decidesHostedApproval(artifactId);
        await new Promise<void>(resolve => setImmediate(resolve));
        release.resolve();
        const decision = await answering;

        expect(call.requests()).toMatchObject([{ id: artifactId, status: 'failed',
            execution: { errorCode: 'session_reply_return_unavailable', details: { admission: { status: 'accepted' } } } }]);
        expect(decision.summary).toBe(t('voiceSurface.sessionSendQueued', {}));
        publishHomeAccountChange(call.serverId, [artifactId]);
        await vi.waitFor(() => expect(call.waiting()).toEqual([]));
        expect([...call.continuationReadouts.slice(beforeDecision), ...call.readBacks, ...call.told]).toEqual([decision.summary]);
        expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'return', returnToSessionId: SESSION }]);
    });

    it('says the approved message was queued after a reply timeout and retains its receipt on reopen', async () => {
        await begin({}, SESSION, { boundSession: true });
        const receipt = call.timeOutReply();
        const message = 'How is the review going?';
        const send = { message, reply: 'wait', sessionTitle: null };
        const asked = await call.calls('sendSessionMessage', send);
        expect(asked.output).toMatchObject({ kind: 'approval_request_created' });
        const { artifactId } = asked.output;
        expect(call.sentMessages).toEqual([]);
        await call.reads({ text: asked.summary });
        call.personSpeaks();
        const beforeDecision = call.continuationReadouts.length;
        const decision = await says(artifactId);

        await call.disconnect();
        const reopened = await captureLazyActionAccountContext(call.serverId);
        try {
            const artifact = await reopened.fetchArtifact(artifactId);
            const request = ApprovalRequestSchema.parse(JSON.parse(artifact!.body as string));
            const { readApprovalExecutionFailure } = await import('@happier-dev/protocol/approvals/approvalExecutionFailure');
            expect(readApprovalExecutionFailure(request)).toMatchObject({
                errorCode: 'session_reply_timeout', details: { admission: { status: 'accepted', localId: await receipt } },
            });
        } finally { reopened.dispose(); }
        expect(decision.summary).toContain(t('voiceSurface.sessionSendQueued', {}));
        expect([...call.continuationReadouts.slice(beforeDecision), ...call.readBacks, ...call.told]).toEqual([decision.summary]);
        expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'wait', returnToSessionId: undefined }]);
    });

    it.each(['disconnect', 'stop'] as const)('handles an accepted spoken yes on %s', async close => {
        await begin({}, SESSION, { boundSession: true });
        const message = 'How is the review going?';
        const send = { message, reply: 'return' };
        const openSessionSend = { ...send, sessionTitle: null };
        const sendSchema = getActionSpec('session.message.send').surfaceBindings!.voice!.inputSchema;
        const asked = await call.calls('sendSessionMessage', sendSchema.safeParse(openSessionSend).success ? openSessionSend : send);
        expect(asked).toMatchObject({ status: 'success', output: { kind: 'approval_request_created' } });
        const { artifactId } = asked.output;
        await call.reads({ text: asked.summary });
        call.personSpeaks();

        const reading = createDeferred<void>();
        const release = createDeferred<void>();
        call.pauseDecisionRead(() => { reading.resolve(); return release.promise; });
        const answering = says(artifactId);
        try {
            await Promise.race([reading.promise, answering.then(result => {
                throw new Error(`The decision returned before the Machine read it: ${JSON.stringify(result)}`);
            })]);
            expect(call.requests()).toMatchObject([{ id: artifactId, status: 'approved' }]);
            if (close === 'stop') {
                await call.stopWork();
                await vi.waitFor(() => expect(call.requests()).toMatchObject([{ id: artifactId, status: 'failed',
                    execution: { errorCode: 'approval_canceled', effectAttempted: false } }]));
            } else {
                await call.disconnect();
                await vi.waitFor(() => expect(call.waiting()).toEqual([]));
                await new Promise<void>(resolve => setImmediate(resolve));
                expect(call.decisionSignal()?.aborted).toBe(false);
                expect(call.requests()).toMatchObject([{ id: artifactId, status: 'approved' }]);
            }
        } finally {
            release.resolve();
        }

        if (close === 'stop') {
            await answering;
            expect(call.sentMessages).toEqual([]);
        } else {
            await vi.waitFor(() => expect(call.requests()).toMatchObject([{ id: artifactId, status: 'executed' }]));
            expect(call.sentMessages).toEqual([{ sessionId: SESSION, message, reply: 'return', returnToSessionId: SESSION }]);
        }
    });

    it.each([false, true])('leaves an unanswered request open when a spoken yes needs another answer (%s)', async canApproveRequests => {
        await begin({}, null, { canApproveRequests });
        const asked = await asksForSetting(1100);
        const { artifactId } = asked.output.result ?? asked.output;
        await call.reads({ before: true });
        call.personSpeaks();
        const answer = await says(artifactId);
        if (canApproveRequests) expect(answer).toMatchObject({ status: 'success', summary: asked.summary });
        else expect(answer).toMatchObject({ status: 'error', errorCode: 'present_user_required' });
        expect(call.requests()).toMatchObject([{ id: artifactId, status: 'open' }]);

        await call.disconnect();

        await vi.waitFor(() => expect(call.requests()).toMatchObject([{ id: artifactId, status: 'open' }]));
        expect(call.saved()).toBe(0);
    });

    it('keeps the request open on End while a spoken no is still being saved', async () => {
        await begin();
        const asked = await asksForSetting(1100);
        const { artifactId } = asked.output.result ?? asked.output;
        await call.reads({ over: true });
        call.personSpeaks();
        const reachedHome = createDeferred<void>();
        const releaseNo = createDeferred<void>();
        home.artifacts(call.serverId).beforeNextUpdate(() => { reachedHome.resolve(); return releaseNo.promise; });
        const answering = says(artifactId, 'reject');
        try {
            await Promise.race([reachedHome.promise, answering.then(() => { throw new Error('Rejection returned before its write'); })]);
            expect(call.requests()).toMatchObject([{ id: artifactId, status: 'open' }]);
            await call.disconnect();
            await vi.waitFor(() => expect(call.requests()).toMatchObject([{ id: artifactId, status: 'open' }]));
        } finally {
            releaseNo.resolve();
        }
        expect(call.saved()).toBe(0);
    });

    it('names both Sessions when reading a saved Send approval aloud', async () => {
        const returnSessionId = 'c7825641-f4c1-4094-aa7d-ef3163c8bff6';
        const privacy = { ...settingsDefaults.voice.privacy, shareSessionSummary: true, shareDeviceInventory: true };
        await begin(privacy);
        const destination = storage.getState().sessions[SESSION];
        storage.setState(state => ({ ...state, sessions: { ...state.sessions,
            [returnSessionId]: { ...destination, id: returnSessionId, metadata: {
                ...destination.metadata!, summary: { text: 'Morning review', updatedAt: 1 },
            } },
        } }));
        const account = await captureLazyActionAccountContext(call.serverId);
        try {
            const input = { sessionId: SESSION, message: 'What is your status?', reply: 'return' };
            const artifactId = '8743107f-75d2-47a3-847c-39959b805e29';
            const request = ApprovalRequestSchema.parse({ v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'voice' }, requestedSurface: 'voice', actionId: 'session.message.send',
                actionArgs: { ...input, returnToSessionId: returnSessionId }, summary: 'Send a message to a Session' });
            await account.createArtifactDocument({ artifactId, header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) });
            const { full } = await readSpokenApprovalQuestion({ artifactId, account, input, prefs: privacy });
            for (const fact of ['Blue notes', 'Morning review', input.message]) expect(full).toContain(fact);
            for (const id of [SESSION, returnSessionId]) expect(full).not.toContain(id);
        } finally { account.dispose(); }
    });

    it('executes the same request on a yes spoken while the question is playing', async () => {
        await begin();
        showCard();
        const asked = await asksForSetting(1100);
        const { artifactId } = asked.output.result ?? asked.output;
        expect(asked.summary).toContain('1.1 s');
        // The model asks for the same thing again with its fields in another order.
        const again = await call.calls('action_execute', { input: { value: 1100, anchor: SETTING }, actionId: 'settings.set' });
        expect((again.output.result ?? again.output).artifactId).toBe(artifactId);
        expect(again.summary).toBe(asked.summary);
        expect(call.requests()).toHaveLength(1);
        await call.reads({ over: true });
        call.personSpeaks();
        call.speakExactWords();
        expect(await says(artifactId)).toMatchObject({ status: 'success' });
        expect(call.saved()).toBe(1);
        expect(call.requests()).toMatchObject([{ id: artifactId, status: 'executed' }]);
        expect(call.stored()).toContain('1100');
        // The yes was the answer to the question. Nothing more is read out before it counts.
        expect(call.readBacks).toEqual([]);
        // Voice has the answer from its own call. It is not told a second time.
        await vi.waitFor(() => expect(call.waiting()).toEqual([]));
        await new Promise(resolve => setTimeout(resolve, 50));
        expect(call.told).toEqual([]);
    });

    it('reprompts with the full question when speech precedes its playback or no audio played', async () => {
        await begin();
        const asked = await asksForSetting(1100);
        const { artifactId } = asked.output.result ?? asked.output;
        await call.reads({ before: true });
        call.personSpeaks();
        expect(await says(artifactId)).toMatchObject({ status: 'success', summary: asked.summary });

        showCard();
        const next = await asksForSetting(1200);
        // The model decides at once, before a word of this question was heard.
        expect(await says((next.output.result ?? next.output).artifactId)).toMatchObject({ status: 'success', summary: next.summary });
        expect(call.saved()).toBe(0);
    });

    it('counts a yes that began in the last moment of the question', async () => {
        await begin();
        showCard();
        const asked = await asksForSetting(1100);
        await call.reads({ lastMoment: true });
        call.personSpeaks();
        const answered = await says((asked.output.result ?? asked.output).artifactId);
        expect(answered.summary).not.toMatch(/Yes or no/);
        expect(call.saved()).toBe(1);
    });

    it.each(['reject', 'cancel'] as const)('takes a no over the question at once (%s)', async decision => {
        await begin();
        const asked = await asksForSetting(1100);
        const { artifactId } = asked.output.result ?? asked.output;
        await call.reads({ over: true });
        call.personSpeaks();
        const answered = await says(artifactId, decision);
        expect(answered, JSON.stringify(answered)).toMatchObject({ status: 'success' });
        // It names what it left, so a misheard no is noticed.
        const status = decision === 'reject' ? 'rejected' : 'canceled';
        expect(answered.summary).toBe(`${t(`approvals.status.${status}`)}: ${asked.summary.split('. ')[0]}.`);
        expect(call.requests()).toMatchObject([{ id: artifactId, status }]);
        expect(call.saved()).toBe(0);
        await vi.waitFor(() => expect(call.waiting()).toEqual([]));
    });

    it('requires onset after the question even when an earlier word stops later', async () => {
        await begin();
        const asked = await call.calls('action_execute', { actionId: 'settings.set', input: { anchor: SETTING, value: 1100 } }, { word: true });
        const { artifactId } = asked.output.result ?? asked.output;
        await call.reads({ wordEnds: true, before: true });
        call.personSpeaks();
        expect(await says(artifactId)).toMatchObject({ status: 'success', summary: asked.summary });
        expect(call.saved()).toBe(0);

        // The reprompt can be answered as soon as its own playback starts.
        await call.reads({ wordEnds: true, over: true });
        call.personSpeaks();
        expect(await says(artifactId)).toMatchObject({ status: 'success' });
        expect(call.saved()).toBe(1);
    });

    it('asks a new question for other content, and a yes to the first one never covers it', async () => {
        await begin();
        const first = await asksForSetting(1100);
        await call.reads();
        call.personSpeaks();
        const second = await asksForSetting(1200);
        await call.reads({ before: true });
        call.personSpeaks();
        const id = (asked: Record<string, any>) => (asked.output.result ?? asked.output).artifactId;
        expect(id(second)).not.toBe(id(first));
        expect(await says(id(second))).toMatchObject({ status: 'success', summary: second.summary });
        expect(call.saved()).toBe(0);
    });

    it.each(['cut off, not looked up again', 'cut off, looked up again', 'cut off before any sound'] as const)('answers only the newer question when the older one was %s', async older => {
        await begin();
        showCard();
        const first = await asksForSetting(1100);
        const firstId = (first.output.result ?? first.output).artifactId;
        await call.reads({ over: true, silent: older === 'cut off before any sound' });

        call.personSpeaks();
        const second = await asksForSetting(1200);
        const secondId = (second.output.result ?? second.output).artifactId;
        expect(secondId).not.toBe(firstId);
        if (older === 'cut off, looked up again') {
            expect(await call.calls('action_execute', { actionId: 'approval.request.get', input: { artifactId: firstId } }))
                .toMatchObject({ status: 'success', output: { result: { request: { status: 'open' } } } });
        }
        await call.reads({ over: true });

        call.personSpeaks();
        const olderAnswer = await says(firstId);
        expect(call.saved()).toBe(0);
        expect(olderAnswer).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created', artifactId: firstId } } });
        expect(await says(secondId)).toMatchObject({ status: 'success' });
        expect(call.saved()).toBe(1);
        expect(call.stored()).toContain('1200');
        expect(call.requests()).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: firstId, status: 'open' }),
            expect.objectContaining({ id: secondId, status: 'executed' }),
        ]));

        await call.reads();
        call.personSpeaks();
        expect(await says(firstId)).toMatchObject({ status: 'success' });
        expect(call.saved()).toBe(2);
        expect(call.stored()).toContain('1100');
        expect(call.requests()).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: firstId, status: 'executed' }),
            expect.objectContaining({ id: secondId, status: 'executed' }),
        ]));
    });

    describe('Git in the repository of the Session', () => {
        const shares = { shareSessionSummary: true };
        const git_ = (...args: string[]) => git(gitOnMachine.folder, args);
        const asks = (actionId: string, input: Record<string, unknown> = {}) => call.calls('action_execute', { actionId, input });
        const idOf = (asked: Record<string, any>) => (asked.output.result ?? asked.output).artifactId;
        let remote = '';
        beforeEach(() => {
            const folder = mkdtempSync(join(tmpdir(), 'voice-git-'));
            remote = mkdtempSync(join(tmpdir(), 'voice-git-remote-'));
            gitOnMachine.folder = folder;
            initRepo(folder);
            initBareRemote(remote);
            writeFileSync(join(folder, 'login.txt'), 'before\n');
            git_('add', '.');
            git_('commit', '-m', 'First');
            git_('branch', '-M', 'main');
            writeFileSync(join(folder, 'login.txt'), 'after\n');
        });
        afterEach(() => { for (const folder of [gitOnMachine.folder, remote]) rmSync(folder, { recursive: true, force: true }); gitOnMachine.willow = ''; });

        it.each([
            ['discardChanges', true, 'default'],
            ['discardChanges', false, 'default'],
            ['action_execute', true, 'default'],
            ['discardChanges', true, 'Ask first'],
        ] as const)('asks about the matched new file before a spoken yes or a tap (%s, %s, %s)', async (tool, canApproveRequests, setting) => {
            mkdirSync(join(gitOnMachine.folder, 'docs'));
            writeFileSync(join(gitOnMachine.folder, 'docs/README.md'), 'new\n');
            await begin({ ...shares, shareFilePaths: true }, SESSION, {
                canApproveRequests,
                asksFirst: setting === 'Ask first' ? 'scm.change.discard' : undefined,
            });
            showCard();
            call.speakExactWords();
            const input = { file: 'readme' };
            const asked = tool === 'discardChanges' ? await call.calls(tool, input) : await asks('scm.change.discard', input);
            expect(asked.status, JSON.stringify({ asked, readBacks: call.readBacks })).toBe('success');
            expect(asked.output.result ?? asked.output, JSON.stringify({ asked, readBacks: call.readBacks })).toMatchObject({
                kind: 'approval_request_created', voiceApprovalGuidance: canApproveRequests ? 'spoken_decision' : 'tap_required',
            });
            expect(call.requests()).toHaveLength(1);
            expect(call.requests()[0]).toMatchObject({ actionArgs: { entries: [{ path: 'docs/README.md', kind: 'untracked' }] } });
            expect(call.requests()[0]!.summary).toContain('docs/README.md');
            expect(call.requests()[0]!.summary).toContain('will be deleted');
            expect(git_('status', '--porcelain', '-uall')).toContain('?? docs/README.md');

            if (canApproveRequests) {
                expect(asked.summary).toContain('docs/README.md');
                expect(asked.summary).toContain('will be deleted');
                await call.reads();
                call.personSpeaks();
                expect(await says(idOf(asked))).toMatchObject({ status: 'success' });
            } else {
                expect(await call.tap(idOf(asked))).toMatchObject({ ok: true });
            }
            expect(call.requests()).toMatchObject([{ status: 'executed' }]);
            expect(git_('status', '--porcelain', '-uall')).toBe('M login.txt');
        });

        it.each([true, false])('uses an explicitly chosen Session for named top-bar discard (open on screen: %s)', async openSessionOnScreen => {
            await begin({ ...shares, shareFilePaths: true, currentUiContextMode: 'on_demand' }, null, { openSessionOnScreen });
            call.speakExactWords();
            const file = { file: 'login' };
            const absent = await call.calls('discardChanges', file);
            expect(absent).toMatchObject({ status: 'error', errorCode: 'session_not_selected' });
            expect(call.requests()).toEqual([]);
            expect(git_('status', '--porcelain')).toBe('M login.txt');
            if (!openSessionOnScreen) {
                expect(absent).not.toHaveProperty('errorDetails.openSession');
                return;
            }
            expect(absent).toMatchObject({ errorDetails: { openSession: { sessionId: SESSION } } });
            const asked = await call.calls('discardChanges', { ...file, sessionId: absent.errorDetails.openSession.sessionId });
            expect(asked.status, JSON.stringify(asked)).toBe('success');
            expect(call.requests()).toMatchObject([{ status: 'open', actionArgs: { entries: [{ path: 'login.txt', kind: 'modified' }] } }]);
            expect(asked.summary).toContain(gitOnMachine.folder.split('/').at(-1));
            expect(git_('status', '--porcelain')).toBe('M login.txt');
        });

        it('names Willow before discarding there while Cedar is active', async () => {
            const willow = join(gitOnMachine.folder, 'Willow');
            gitOnMachine.willow = willow;
            mkdirSync(willow);
            writeFileSync(join(gitOnMachine.folder, 'README.md'), 'Cedar\n');
            initRepo(willow);
            writeFileSync(join(willow, 'README.md'), 'Willow\n');
            await begin({ ...shares, shareFilePaths: true }, SESSION, { openSessionOnScreen: true });
            call.speakExactWords();
            const asked = await call.calls('discardChanges', { file: 'readme', sessionId: WILLOW });
            expect(asked.status, JSON.stringify(asked)).toBe('success');
            expect(call.requests()).toHaveLength(1);
            expect(call.requests()[0]!.summary).toContain('in Willow');
            expect(asked.summary).toContain('in Willow');
            expect(git(willow, ['status', '--porcelain'])).toBe('?? README.md');
            expect(await call.tap(idOf(asked))).toMatchObject({ ok: true });
            expect(git(willow, ['status', '--porcelain'])).toBe('');
            expect(git_('status', '--porcelain')).toContain('?? README.md');
        });

        it('keeps discard candidates from the model with file paths off and names the exact file on the card', async () => {
            mkdirSync(join(gitOnMachine.folder, 'docs'));
            writeFileSync(join(gitOnMachine.folder, 'docs/NEWS.md'), 'first\n');
            writeFileSync(join(gitOnMachine.folder, 'NEWS.txt'), 'second\n');
            await begin(shares, SESSION);
            expect(settingsDefaults.voice.privacy.shareFilePaths).toBe(false);
            const ambiguous = await call.calls('discardChanges', { file: 'news' });
            expect(ambiguous).toMatchObject({ status: 'error', errorCode: 'INVALID_REQUEST' });
            for (const path of ['docs/NEWS.md', 'NEWS.txt']) expect(JSON.stringify(ambiguous)).not.toContain(path);
            expect(ambiguous.errorDetails).not.toHaveProperty('candidates');
            expect(ambiguous.errorDetails.explanation).toContain('File paths are hidden');
            expect(call.requests()).toEqual([]);

            const { renderScreen } = await import('@/dev/testkit');
            const { VoiceGlance } = await import('@/components/voice/presence/VoiceGlance');
            const { useVoiceSurfaceModel } = await import('@/components/voice/surface/useVoiceSurfaceModel');
            const Card = () => {
                const model = useVoiceSurfaceModel({ variant: 'sidebar' });
                return model ? createElement(VoiceGlance, { model, presentation: 'popover' }) : null;
            };
            const card = await renderScreen(createElement(Card));
            try {
                const asked = await call.calls('discardChanges', { file: 'docs/NEWS.md' });
                expect(asked.status, JSON.stringify(asked)).toBe('success');
                expect(asked.summary).not.toContain('NEWS.md');
                await vi.waitFor(() => expect(card.getTextContent()).toContain('docs/NEWS.md'));
                expect(card.getTextContent()).toContain('will be deleted');
                expect(git_('status', '--porcelain', '-uall')).toContain('?? docs/NEWS.md');
            } finally { await card.unmount(); }
        });

        it.each(['discardChanges', 'action_execute'])('asks with the full repository-relative choices through %s when paths are shared', async tool => {
            mkdirSync(join(gitOnMachine.folder, 'apps/docs'), { recursive: true });
            writeFileSync(join(gitOnMachine.folder, 'README.md'), 'root\n');
            writeFileSync(join(gitOnMachine.folder, 'apps/docs/README.md'), 'nested\n');
            await begin({ ...shares, shareFilePaths: true }, SESSION);
            const input = { file: 'readme' };
            const ambiguous = tool === 'discardChanges' ? await call.calls(tool, input) : await asks('scm.change.discard', input);
            expect(ambiguous).toMatchObject({ status: 'error', errorCode: 'INVALID_REQUEST', errorDetails: {
                candidates: [{ path: './README.md' }, { path: 'apps/docs/README.md' }],
            } });
            expect(ambiguous.errorDetails.explanation).toContain('./README.md or apps/docs/README.md');
            expect(call.requests()).toEqual([]);
            expect(git_('status', '--porcelain', '-uall')).toBe('M login.txt\n?? README.md\n?? apps/docs/README.md');
        });

        it.each([
            ['docs/readme', 'docs/README.md', 'README.md'],
            ['./README.md', 'README.md', 'docs/README.md'],
            ['./README', 'README', 'README.md'],
        ])('can choose a changed file after an ambiguous name with %s', async (file, path, otherPath) => {
            mkdirSync(join(gitOnMachine.folder, 'docs'));
            for (const candidate of [path, otherPath]) {
                writeFileSync(join(gitOnMachine.folder, candidate), 'new\n');
            }
            await begin(shares, SESSION);
            for (const name of ['readme', path.slice(path.lastIndexOf('/') + 1)]) {
                expect(await call.calls('discardChanges', { file: name })).toMatchObject({ status: 'error', errorCode: 'INVALID_REQUEST' });
            }
            expect(call.requests()).toEqual([]);

            const asked = await call.calls('discardChanges', { file });
            expect(asked.status, JSON.stringify(asked)).toBe('success');
            expect(call.requests()).toMatchObject([{ status: 'open', actionArgs: { entries: [{ path, kind: 'untracked' }] } }]);
            expect(call.requests()[0]!.summary).toContain(path);
            expect(await call.tap(idOf(asked))).toMatchObject({ ok: true });
            expect(git_('status', '--porcelain', '-uall')).toBe(`M login.txt\n?? ${otherPath}`);
        });

        it('commits after a spoken yes to a question that names the repository, the branch and the message', async () => {
            await begin(shares, SESSION);
            // The model makes up a folder. The question and the commit are about the Session's own.
            const asked = await asks('scm.commit.create', { cwd: '/made/up', message: 'Fix the login button', scope: { kind: 'all-pending' } });
            expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created', voiceApprovalGuidance: 'spoken_decision' } } });
            for (const fact of [gitOnMachine.folder.split('/').at(-1)!, 'main', 'Fix the login button']) expect(asked.summary).toContain(fact);
            for (const noise of ['made', 'all-pending', 'Commit create', t('voiceSurface.approvalDetailsOnScreen')]) expect(asked.summary).not.toContain(noise);
            expect(git_('log', '--format=%s')).toBe('First');

            await call.reads();
            call.personSpeaks();
            expect(await says(idOf(asked))).toMatchObject({ status: 'success' });
            expect(git_('log', '-1', '--format=%s')).toBe('Fix the login button');
            expect(git_('show', 'HEAD:login.txt')).toBe('after');
            expect(call.requests()).toMatchObject([{ status: 'executed' }]);
        });

        describe('when it cannot be undone', () => {
            const stashes = () => git_('stash', 'list').split('\n').filter(Boolean).length;
            const asksToDrop = async () => {
                git_('stash');
                await begin(shares, SESSION);
                showCard();
                const asked = await asks('scm.stash.drop', { stashRef: 'stash@{0}' });
                expect(asked, JSON.stringify(asked)).toMatchObject({ status: 'success', output: { result: { kind: 'approval_request_created', voiceApprovalGuidance: 'spoken_decision' } } });
                return asked;
            };

            it.each([['over the question', { over: true }], ['after it was cut off', { over: true, cutOff: true }], ['before any sound', { silent: true }]] as const)(
                'does nothing on a yes %s, asks again, and does it once after the whole question', async (_when, early) => {
                    const asked = await asksToDrop();
                    await call.reads(early);
                    call.personSpeaks();
                    expect(await says(idOf(asked))).toMatchObject({ status: 'success', summary: asked.summary });
                    expect(stashes()).toBe(1);
                    expect(call.requests()).toMatchObject([{ status: 'open' }]);

                    await call.reads();
                    call.personSpeaks();
                    expect(await says(idOf(asked))).toMatchObject({ status: 'success' });
                    expect(stashes()).toBe(0);
                    expect(call.requests()).toMatchObject([{ status: 'executed' }]);
                });

            it('keeps the changes of a file until the question about losing them was heard', async () => {
                await begin(shares, SESSION);
                showCard();
                const asked = await asks('scm.change.discard', { file: 'login.txt' });
                await call.reads({ over: true });
                call.personSpeaks();
                expect(await says(idOf(asked))).toMatchObject({ status: 'success', summary: asked.summary });
                expect(git_('status', '--porcelain')).toContain('login.txt');

                await call.reads();
                call.personSpeaks();
                expect(await says(idOf(asked))).toMatchObject({ status: 'success' });
                expect(git_('status', '--porcelain')).toBe('');
            });

            it('commits on a yes over the question', async () => {
                await begin(shares, SESSION);
                const asked = await asks('scm.commit.create', { message: 'Fix the login button', scope: { kind: 'all-pending' } });
                await call.reads({ over: true });
                call.personSpeaks();
                expect(await says(idOf(asked))).toMatchObject({ status: 'success' });
                expect(git_('log', '-1', '--format=%s')).toBe('Fix the login button');
            });

            it('takes a yes to the question it only wrote', async () => {
                const asked = await asksToDrop();
                await call.reads({ written: true });
                call.personSpeaks();
                expect(await says(idOf(asked))).toMatchObject({ status: 'success' });
                expect(stashes()).toBe(0);
                expect(call.requests()).toMatchObject([{ status: 'executed' }]);
            });

            it('takes a no over the question, and a tap', async () => {
                const asked = await asksToDrop();
                await call.reads({ over: true, cutOff: true });
                call.personSpeaks();
                expect(await says(idOf(asked), 'reject')).toMatchObject({ status: 'success' });
                expect(call.requests()).toMatchObject([{ status: 'rejected' }]);
                expect(stashes()).toBe(1);

                const repeated = await asks('scm.stash.drop', { stashRef: 'stash@{0}' });
                expect(repeated, JSON.stringify({ repeated, requests: call.requests() })).toMatchObject({
                    output: { result: { kind: 'approval_request_created', artifactId: idOf(asked) } },
                });
                expect(call.requests()).toMatchObject([{ id: idOf(asked), status: 'rejected' }]);
                expect(stashes()).toBe(1);

                await call.reads();
                call.personSpeaks();
                const askedAgain = await asks('scm.stash.drop', { stashRef: 'stash@{0}' });
                expect(askedAgain, JSON.stringify(askedAgain)).toMatchObject({
                    status: 'success',
                    output: { result: { kind: 'approval_request_created', voiceApprovalGuidance: 'spoken_decision' } },
                });
                expect(idOf(askedAgain)).not.toBe(idOf(asked));
                await call.reads({ over: true, cutOff: true });
                expect(await call.tap(idOf(askedAgain))).toMatchObject({ ok: true });
                expect(stashes()).toBe(0);
                expect(call.requests()).toHaveLength(2);
                expect(call.requests()).toEqual(expect.arrayContaining([
                    expect.objectContaining({ id: idOf(asked), status: 'rejected' }),
                    expect.objectContaining({ id: idOf(askedAgain), status: 'executed' }),
                ]));
            });
        });

        it('says which remote and branch a push goes to, read from the repository, and pushes there', async () => {
            git_('remote', 'add', 'studio', remote);
            git_('push', '-u', 'studio', 'main');
            git_('commit', '-am', 'Second');
            await begin(shares, SESSION);
            const asked = await asks('scm.remote.push');
            expect(asked.summary, JSON.stringify(asked)).toContain('studio/main');
            expect(call.requests()).toMatchObject([{ actionArgs: { remote: 'studio', branch: 'main' } }]);
            expect(git(remote, ['log', '--format=%s', 'main'])).toBe('First');
            // The same words again are the same question.
            expect(idOf(await asks('scm.remote.push'))).toBe(idOf(asked));
            await call.reads();
            call.personSpeaks();
            const done = await says(idOf(asked));
            expect(done, JSON.stringify(done)).toMatchObject({ status: 'success' });
            expect(git(remote, ['log', '-1', '--format=%s', 'main'])).toBe('Second');
        });

        it('says where a branch is published', async () => {
            git_('remote', 'add', 'studio', remote);
            await begin(shares, SESSION);
            const asked = await asks('scm.remote.publish');
            for (const fact of ['main', 'studio']) expect(asked.summary, JSON.stringify(asked)).toContain(fact);
            expect(call.requests()).toMatchObject([{ actionArgs: { remote: 'studio' } }]);
        });

        it('asks nothing when it does not know where to push', async () => {
            git_('remote', 'add', 'studio', remote);
            await begin(shares, SESSION);
            expect(await asks('scm.remote.push')).toMatchObject({ status: 'error', errorCode: 'REMOTE_UPSTREAM_REQUIRED' });
            git_('remote', 'add', 'origin', remote);
            expect(await asks('scm.remote.publish')).toMatchObject({ status: 'error', errorCode: 'REMOTE_NOT_FOUND' });
            expect(call.requests()).toEqual([]);
        });

        it.each([
            ['scm.change.discard', { file: 'login.txt' }, ['1 file', 'can’t be undone']],
            ['scm.remote.push', { remote: 'studio', branch: 'main', pushMode: 'force_with_lease', expectedRemoteOid: 'a'.repeat(40) }, ['studio/main', 'may be removed']],
        ])('says what is lost and changes nothing before the yes: %s', async (actionId, input, facts) => {
            git_('remote', 'add', 'studio', remote);
            await begin(shares, SESSION);
            const asked = await asks(actionId, input);
            expect(asked, JSON.stringify(asked)).toMatchObject({ output: { result: { kind: 'approval_request_created' } } });
            for (const fact of facts) expect(asked.summary).toContain(fact);
            expect(git_('status', '--porcelain')).toContain('login.txt');
            // A yes before playback receives the same question in full.
            showCard();
            await call.reads({ before: true });
            call.personSpeaks();
            const reprompt = (await says(idOf(asked))).summary;
            for (const fact of facts) expect(reprompt).toContain(fact);
            // Without a new turn of the person there is no yes.
            await says(idOf(asked));
            expect(call.requests()).toMatchObject([{ status: 'open' }]);
            expect(git_('status', '--porcelain')).toContain('login.txt');
        });

        it('says how many files lose their changes while file paths are not shared, and discards them after the yes', async () => {
            const paths = ['login.txt', 'pay.txt', 'src/app.ts', 'src/deep/er/cart.ts'];
            mkdirSync(join(gitOnMachine.folder, 'src/deep/er'), { recursive: true });
            for (const path of paths) writeFileSync(join(gitOnMachine.folder, path), 'before\n');
            git_('add', '.');
            git_('commit', '-m', 'Second');
            for (const path of paths) writeFileSync(join(gitOnMachine.folder, path), 'after\n');
            await begin(shares, SESSION);
            const asked = await asks('scm.change.discard', { file: '*' });
            expect(asked, JSON.stringify(asked)).toMatchObject({ output: { result: { kind: 'approval_request_created' } } });
            for (const fact of ['4 files', 'can’t be undone', t('voiceSurface.approvalDetailsOnScreen')]) expect(asked.summary).toContain(fact);
            const chosen = await asks('scm.commit.create', { message: 'Fix', scope: { kind: 'paths', include: paths.slice(0, 2) } });
            expect(chosen.summary, JSON.stringify(chosen)).toContain('2 files');
            for (const path of paths) for (const said of [asked, chosen]) expect(said.summary).not.toContain(path.split('/').at(-1));
            showCard();
            await call.reads({ before: true });
            call.personSpeaks();
            const reprompt = (await says(idOf(asked))).summary;
            for (const fact of ['4 files', 'can’t be undone']) expect(reprompt).toContain(fact);
            expect(reprompt).toContain(t('voiceSurface.approvalDetailsOnScreen'));
            expect(git_('status', '--porcelain')).not.toBe('');
            await call.reads();
            call.personSpeaks();
            expect(await says(idOf(asked))).toMatchObject({ status: 'success' });
            expect(git_('status', '--porcelain')).toBe('');
        });

        it('asks about everything with the number of files, and says no other number', async () => {
            writeFileSync(join(gitOnMachine.folder, 'new.txt'), 'new\n');
            await begin(shares, SESSION);
            const asked = await asks('scm.change.discard', { file: '*' });
            expect(asked.summary).toContain('2 files');
            expect(call.requests()[0]!.summary).toContain('login.txt and new.txt');
            expect(call.requests()[0]!.summary).not.toContain('*');
            // When the list was made only serves the computer that discards.
            const { unchangedSince } = call.requests()[0]!.actionArgs as { unchangedSince: number };
            expect(unchangedSince).toEqual(expect.any(Number));
            for (const noise of [String(unchangedSince), 'nchanged since']) expect(asked.summary).not.toContain(noise);
        });

        it.each([true, false])('names the request a no took back, also one that only a tap may approve (yes by voice: %s)', async canApproveRequests => {
            await begin(shares, SESSION);
            storage.setState(state => ({ ...state, settings: { ...state.settings, voice: { ...state.settings.voice, canApproveRequests } } }));
            const asked = await asks('scm.change.discard', { file: 'login.txt' });
            const answered = await says(idOf(asked), 'cancel');
            expect(call.requests(), JSON.stringify(answered)).toMatchObject([{ status: 'canceled' }]);
            for (const fact of [`${t('approvals.status.canceled')}: `, '1 file']) expect(answered.summary).toContain(fact);
            expect(answered.summary).not.toContain('login.txt');
        });

        describe('when the voice service can say exact words', () => {
            const place = () => `in ${gitOnMachine.folder.split('/').at(-1)!}`;
            const commitAll = { message: 'Fix the login button', scope: { kind: 'all-pending' } };

            it('commits and pushes with their own tools, read back like any other', async () => {
                git_('remote', 'add', 'origin', remote);
                await begin(shares, SESSION);
                call.speakExactWords();
                expect(await call.calls('commitChanges', commitAll)).toMatchObject({ status: 'success' });
                expect(git_('log', '-1', '--format=%s')).toBe('Fix the login button');
                expect(await call.calls('pushCommits', { remote: 'origin', branch: 'main' })).toMatchObject({ status: 'success' });
                expect(git_('ls-remote', 'origin', 'refs/heads/main')).toContain(git_('rev-parse', 'HEAD'));
                expect(call.readBacks).toHaveLength(2);
                expect(call.requests()).toEqual([]);
            });

            it('commits and pushes in the Session a call from the top bar names, and in none by itself', async () => {
                git_('remote', 'add', 'origin', remote);
                await begin(shares);
                call.speakExactWords();
                expect(await call.calls('commitChanges', commitAll)).toMatchObject({ status: 'error', errorCode: 'session_not_selected' });
                expect(git_('log', '-1', '--format=%s')).toBe('First');
                expect(call.readBacks).toEqual([]);
                const named = { sessionId: SESSION, cwd: '/made/up' };
                const done = await call.calls('commitChanges', { ...commitAll, ...named });
                expect(done, JSON.stringify(done)).toMatchObject({ status: 'success' });
                expect(call.readBacks).toEqual([`Commit all your changes in 1 file to main ${place()}.`]);
                expect(git_('log', '-1', '--format=%s')).toBe('Fix the login button');
                expect(await asks('scm.status.snapshot', named)).toMatchObject({ status: 'success' });
                expect(await call.calls('pushCommits', { remote: 'origin', branch: 'main', ...named })).toMatchObject({ status: 'success' });
                expect(git_('ls-remote', 'origin', 'refs/heads/main')).toContain(git_('rev-parse', 'HEAD'));
            });

            it('reads back how many files it commits, the branch and the repository, and only then commits', async () => {
                git_('checkout', '-b', 'fix/login/button');
                writeFileSync(join(gitOnMachine.folder, 'pay.txt'), 'new\n');
                await begin(shares, SESSION);
                let before = '';
                call.speakExactWords({ lastWords: () => { before = git_('log', '--format=%s'); } });
                const done = await asks('scm.commit.create', commitAll);
                expect(done, JSON.stringify(done)).toMatchObject({ status: 'success' });
                expect(call.readBacks).toEqual([`Commit all your changes in 2 files to fix/login/button ${place()}.`]);
                expect(before).toBe('First');
                expect(git_('log', '-1', '--format=%s')).toBe('Fix the login button');
                expect(call.requests()).toEqual([]);
            });

            it('counts only what is staged when only that is committed', async () => {
                git_('add', 'login.txt');
                writeFileSync(join(gitOnMachine.folder, 'pay.txt'), 'new\n');
                await begin(shares, SESSION);
                call.speakExactWords();
                await asks('scm.commit.create', { message: 'Fix' });
                expect(call.readBacks).toEqual([`Commit the staged changes in 1 file to main ${place()}.`]);
                expect(git_('status', '--porcelain')).toContain('pay.txt');
            });

            it('says that there is nothing to commit instead of reading it back', async () => {
                writeFileSync(join(gitOnMachine.folder, 'login.txt'), 'before\n');
                await begin(shares, SESSION);
                call.speakExactWords();
                expect(await asks('scm.commit.create', commitAll)).toMatchObject({ status: 'error', errorCode: 'COMMIT_EMPTY', errorDetails: { explanation: 'There are no changes to commit.' } });
                expect(call.readBacks).toEqual([]);
            });

            it('reads back which remote and branch it pushes to, and pushes there', async () => {
                git_('remote', 'add', 'studio', remote);
                git_('push', '-u', 'studio', 'main');
                git_('commit', '-am', 'Second');
                await begin(shares, SESSION);
                let before = '';
                call.speakExactWords({ lastWords: () => { before = git(remote, ['log', '-1', '--format=%s', 'main']); } });
                const done = await asks('scm.remote.push');
                expect(done, JSON.stringify(done)).toMatchObject({ status: 'success' });
                expect(call.readBacks).toEqual([`Push your commits ${place()} to studio/main.`]);
                expect(before).toBe('First');
                expect(git(remote, ['log', '-1', '--format=%s', 'main'])).toBe('Second');
            });

            it('reads back which branch it publishes and where', async () => {
                git_('remote', 'add', 'studio', remote);
                await begin(shares, SESSION);
                call.speakExactWords({ spoken: call.talkOver });
                expect(await asks('scm.remote.publish')).toMatchObject({ status: 'error', errorCode: 'approval_canceled' });
                expect(call.readBacks).toEqual([`Publish main ${place()} to studio.`]);
                expect(git(remote, ['branch', '--list'])).toBe('');
            });

            it('asks which remote is meant when it cannot tell, and pushes nothing', async () => {
                git_('remote', 'add', 'studio', remote);
                git_('remote', 'add', 'origin', remote);
                await begin(shares, SESSION);
                call.speakExactWords();
                expect(await asks('scm.remote.publish')).toMatchObject({ status: 'error', errorCode: 'REMOTE_NOT_FOUND' });
                expect(call.readBacks).toEqual([]);
                expect(git(remote, ['branch', '--list'])).toBe('');
            });

            it('reads back the resolved file before discarding it when Voice is Allowed', async () => {
                await begin({ ...shares, shareFilePaths: true }, SESSION, { allows: 'scm.change.discard' });
                let statusBefore = '';
                call.speakExactWords({ lastWords: () => { statusBefore = git_('status', '--porcelain'); } });
                const done = await call.calls('discardChanges', { file: 'login' });
                expect(done, JSON.stringify(done)).toMatchObject({ status: 'success' });
                expect(call.readBacks).toEqual([expect.stringContaining('login.txt')]);
                expect(statusBefore).toBe('M login.txt');
                expect(call.requests()).toEqual([]);
                expect(git_('status', '--porcelain')).toBe('');
            });

            it('reads back how many files lose their changes, without their names, and that they are lost', async () => {
                writeFileSync(join(gitOnMachine.folder, 'pay.txt'), 'new\n');
                await begin(shares, SESSION);
                call.speakExactWords();
                const done = await asks('scm.change.discard', { entries: [
                    { path: 'login.txt', kind: 'modified' },
                    { path: 'pay.txt', kind: 'untracked' },
                ] });
                expect(done, JSON.stringify(done)).toMatchObject({ status: 'success' });
                expect(call.readBacks).toEqual([`Discard your changes to 2 files on main ${place()}. 1 of them is new and will be deleted.\nThis can’t be undone.`]);
                expect(git_('status', '--porcelain')).toBe('');
            });

            describe('when the person says to discard everything', () => {
                const everything = { file: '*' };

                it('waits for a spoken yes before discarding all the listed changes by default', async () => {
                    writeFileSync(join(gitOnMachine.folder, 'new.txt'), 'new\n');
                    await begin(shares, SESSION);
                    showCard();
                    call.speakExactWords();
                    const asked = await call.calls('discardChanges', everything);
                    expect(asked.status, JSON.stringify(asked)).toBe('success');
                    expect(asked.output.result ?? asked.output).toMatchObject({ kind: 'approval_request_created' });
                    expect(asked.summary).toContain('2 files');
                    expect(asked.summary).toContain('1 of them is new and will be deleted');
                    expect(git_('status', '--porcelain', '-uall')).toBe('M login.txt\n?? new.txt');
                    await call.reads();
                    call.personSpeaks();
                    expect(await says(idOf(asked))).toMatchObject({ status: 'success' });
                    expect(git_('status', '--porcelain')).toBe('');
                });

                it('reads back how many files that is and how many are new, and discards exactly those', async () => {
                    git_('add', 'login.txt');
                    mkdirSync(join(gitOnMachine.folder, 'src'));
                    writeFileSync(join(gitOnMachine.folder, 'src/new.ts'), 'new\n');
                    await begin(shares, SESSION, { allows: 'scm.change.discard' });
                    // What appears while Voice still speaks was in no sentence.
                    call.speakExactWords({ lastWords: () => writeFileSync(join(gitOnMachine.folder, 'later.txt'), 'later\n') });
                    const done = await call.calls('discardChanges', { file: '*' });
                    expect(done, JSON.stringify(done)).toMatchObject({ status: 'success' });
                    expect(call.readBacks).toEqual([`Discard your changes to 2 files on main ${place()}. 1 of them is new and will be deleted.\nThis can’t be undone.`]);
                    expect(git_('status', '--porcelain')).toBe('?? later.txt');
                    expect(call.requests()).toEqual([]);
                });

                it('discards nothing when the person speaks over it', async () => {
                    await begin(shares, SESSION, { allows: 'scm.change.discard' });
                    call.speakExactWords({ spoken: call.talkOver });
                    expect(await asks('scm.change.discard', everything)).toMatchObject({ status: 'error', errorCode: 'approval_canceled' });
                    expect(git_('status', '--porcelain')).toContain('login.txt');
                });

                it('says that there is nothing to discard, and asks nothing', async () => {
                    git_('checkout', '--', 'login.txt');
                    await begin(shares, SESSION);
                    call.speakExactWords();
                    const answered = await asks('scm.change.discard', everything);
                    expect(answered).toMatchObject({ status: 'error', errorDetails: { explanation: 'There are no changes to discard.' } });
                    expect(call.readBacks).toEqual([]);
                    expect(call.requests()).toEqual([]);
                });

                it('asks for one tap about that list while Voice may not approve requests', async () => {
                    await begin(shares, SESSION, { canApproveRequests: false });
                    call.speakExactWords();
                    expect(await asks('scm.change.discard', everything)).toMatchObject({ output: { result: { voiceApprovalGuidance: 'tap_required' } } });
                    expect(call.requests()).toMatchObject([{ status: 'open', actionArgs: { entries: [{ path: 'login.txt', kind: 'modified' }] } }]);
                    expect(git_('status', '--porcelain')).toContain('login.txt');
                });
            });

            it('asks on the card when it may not say where', async () => {
                await begin({ shareSessionSummary: false }, SESSION);
                call.speakExactWords();
                expect(await asks('scm.commit.create', commitAll)).toMatchObject({ output: { result: { kind: 'approval_request_created' } } });
                expect(call.readBacks).toEqual([]);
                expect(git_('log', '--format=%s')).toBe('First');
            });

            it.each(['words over it', 'words over its end', 'hang-up'])('does nothing after %s', async how => {
                await begin(shares, SESSION);
                call.speakExactWords(how === 'words over it' ? { spoken: call.talkOver } : how === 'words over its end' ? { lastWords: call.talkOver } : { spoken: call.hangUp });
                const answered = asks('scm.commit.create', commitAll);
                await vi.waitFor(() => expect(call.readBacks).toHaveLength(1), { timeout: 10_000 });
                if (how !== 'hang-up') expect(await answered).toMatchObject({ status: 'error', errorCode: 'approval_canceled' });
                await new Promise(resolve => setTimeout(resolve, 100));
                expect(git_('log', '--format=%s')).toBe('First');
                expect(call.requests()).toEqual([]);
            });

            it('leaves it to a tap while Voice may not approve requests', async () => {
                await begin(shares, SESSION, { canApproveRequests: false });
                call.speakExactWords();
                expect(await asks('scm.commit.create', commitAll)).toMatchObject({ output: { result: { voiceApprovalGuidance: 'tap_required' } } });
                expect(call.readBacks).toEqual([]);
                expect(git_('log', '--format=%s')).toBe('First');
                expect(call.requests()).toMatchObject([{ status: 'open' }]);
            });
        });

        it('asks once before a commit the person set to ask first, and a spoken yes is enough', async () => {
            await begin(shares, SESSION, { asksFirst: 'scm.commit.create' });
            call.speakExactWords();
            const asked = await asks('scm.commit.create', { message: 'Fix the login button', scope: { kind: 'all-pending' } });
            expect(asked, JSON.stringify(asked)).toMatchObject({ output: { result: { kind: 'approval_request_created', voiceApprovalGuidance: 'spoken_decision' } } });
            expect(call.readBacks).toEqual([]);
            expect(git_('log', '--format=%s')).toBe('First');
            await call.reads();
            call.personSpeaks();
            expect(await says(idOf(asked))).toMatchObject({ status: 'success' });
            // The yes runs it once and brings no second question.
            expect(git_('log', '--format=%s')).toBe('Fix the login button\nFirst');
            expect(call.requests()).toMatchObject([{ status: 'executed' }]);
            expect(call.readBacks).toEqual([]);
        });

        it('asks nothing about a commit the person allowed', async () => {
            await begin(shares, SESSION, { allows: 'scm.commit.create' });
            call.speakExactWords();
            expect(await asks('scm.commit.create', { message: 'Fix the login button', scope: { kind: 'all-pending' } })).toMatchObject({ status: 'success' });
            expect(call.requests()).toEqual([]);
            expect(git_('log', '--format=%s')).toBe('Fix the login button\nFirst');
        });

        it('asks for a commit that Voice starts by itself', async () => {
            call = await startCall(shares, SESSION);
            call.speakExactWords();
            expect(await asks('scm.commit.create', { message: 'Fix', scope: { kind: 'all-pending' } })).toMatchObject({ output: { result: { kind: 'approval_request_created' } } });
            expect(call.readBacks).toEqual([]);
            expect(git_('log', '--format=%s')).toBe('First');
        });

        it('says that no Session is chosen when there is none', async () => {
            await begin(shares);
            expect(await asks('scm.commit.create', { message: 'Fix' })).toMatchObject({ status: 'error', errorCode: 'session_not_selected' });
            expect(call.requests()).toEqual([]);
        });
    });

    it('names the computer whose share it is about to leave, and does nothing when the person talks over that', async () => {
        await begin({ shareSessionSummary: true });
        call.speakExactWords({ spoken: call.talkOver });
        const answered = await call.calls('action_execute', { actionId: 'machines.access.leave', input: { serverId: 'srv_voice_asks', machineId: MACHINE } });
        expect(answered, JSON.stringify(answered)).toMatchObject({ status: 'error', errorCode: 'approval_canceled' });
        expect(call.readBacks).toEqual([expect.stringContaining('Desk')]);
        expect(home.requests.filter(request => request.method === 'DELETE')).toEqual([]);
        expect(call.requests()).toEqual([]);
    });

    const turnsOff = () => call.calls('action_execute', { actionId: 'settings.set', input: { anchor: 'spaces.enabled', value: false } });
    it('changes a harmless setting at once', async () => {
        await begin();
        call.speakExactWords();
        expect(await turnsOff()).toMatchObject({ status: 'success' });
        expect(call.saved()).toBe(1);
        expect(call.requests()).toEqual([]);
    });

    it('asks once before a harmless setting the person set to ask first', async () => {
        await begin({}, null, { asksFirst: 'settings.set' });
        call.speakExactWords();
        const asked = await turnsOff();
        expect(asked, JSON.stringify(asked)).toMatchObject({ output: { result: { kind: 'approval_request_created' } } });
        expect(call.saved()).toBe(0);
        await call.reads();
        call.personSpeaks();
        expect(await says((asked.output.result ?? asked.output).artifactId)).toMatchObject({ status: 'success' });
        expect(call.saved()).toBe(1);
        expect(call.readBacks).toEqual([]);
        expect(call.requests()).toMatchObject([{ status: 'executed' }]);
    });

    it('keeps an unanswered spoken question open after hang-up', async () => {
        await begin();
        await asksForSetting(1100);
        await call.reads();
        call.hangUp();
        await vi.waitFor(() => expect(call.waiting()).toEqual([]));
        expect(call.requests()).toMatchObject([{ status: 'open' }]);
        expect(call.saved()).toBe(0);
    });

    it('takes no spoken yes for a request that came after the call ended here, because nobody was asked', async () => {
        await begin();
        call.hangUp();
        const asked = await asksForSetting(1100);
        await call.reads();
        call.personSpeaks();
        const { artifactId } = asked.output.result ?? asked.output;
        expect(await says(artifactId)).toMatchObject({ status: 'error' });
        expect(call.requests()).toMatchObject([{ status: 'open' }]);
        expect(call.saved()).toBe(0);
    });

    it('takes the answer by a tap too, and tells Voice how it ended', async () => {
        await begin();
        const asked = await asksForSetting(1100);
        await call.reads();
        await call.tap((asked.output.result ?? asked.output).artifactId);
        await vi.waitFor(() => expect(call.told).toHaveLength(1));
        expect(call.saved()).toBe(1);
        expect(call.waiting()).toEqual([]);
    });

    it('needs nobody any more once the request was approved on another device, while what it does still runs', async () => {
        await begin();
        const { renderScreen } = await import('@/dev/testkit');
        const { useVoiceAttemptControl, VOICE_ATTEMPT_IDLE_TARGET_GLOBAL } = await import('@/components/voice/attempt/useVoiceAttemptControl');
        const { VoiceIsland } = await import('@/components/voice/presence/VoiceIsland');
        const anchorRef = { current: null };
        const Bar = () => createElement(VoiceIsland, { voice: useVoiceAttemptControl(VOICE_ATTEMPT_IDLE_TARGET_GLOBAL), phone: true, width: 366,
            anchorRef, sectionOpen: false, onOpenSection: () => {}, shouldSuppressPress: () => false });
        let save = () => {};
        call.saveWaitsFor(new Promise<void>(resolve => { save = resolve; }));
        const bar = await renderScreen(createElement(Bar));
        try {
            let asked: Record<string, any> = {};
            await act(async () => { asked = await asksForSetting(1100); });
            await vi.waitFor(() => expect(bar.getTextContent()).toContain(t('voicePresence.captions.needsYou')));
            let decided: Promise<unknown> = Promise.resolve();
            act(() => { decided = call.tap((asked.output.result ?? asked.output).artifactId); });
            await vi.waitFor(() => expect(call.requests()).toMatchObject([{ status: 'executing' }]));
            await vi.waitFor(() => expect(bar.getTextContent()).not.toContain(t('voicePresence.captions.needsYou')));
            expect(bar.getTextContent()).toContain(t('workStatus.buckets.working'));
            expect(call.saved()).toBe(0);

            await act(async () => { save(); await decided; });
            await vi.waitFor(() => expect(call.told).toHaveLength(1));
            expect(call.saved()).toBe(1);
            expect(bar.getTextContent()).not.toContain(t('workStatus.buckets.working'));
        } finally {
            save();
            await bar.unmount();
        }
    });

    it.each(['spoken', 'tap'] as const)('shows the question in Voice and accepts an answer by %s', async mode => {
        await begin();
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
        const bar = await renderScreen(createElement(ClosedBar));
        const card = await renderScreen(createElement(OpenCard));
        try {
            let asked: Record<string, any> = {};
            await act(async () => { asked = await asksForSetting(1100); });
            await vi.waitFor(() => expect(bar.getTextContent()).toContain(t('voicePresence.captions.needsYou')));
            await vi.waitFor(() => expect(card.findByTestId('voice-waiting-approval')).not.toBeNull());
            await vi.waitFor(() => expect(card.getTextContent()).toContain('1.1 s'));
            expect(card.getTextContent()).toContain(t('voicePresence.needsYouHint.spoken'));
            const artifactId: string = (asked.output.result ?? asked.output).artifactId;
            await act(async () => {
                if (mode === 'spoken') {
                    await call.reads({ text: asked.summary });
                    call.personSpeaks();
                    await says(artifactId);
                } else {
                    expect(call.modelSpeech).toEqual([]);
                    expect(call.readBacks).toEqual([]);
                    await call.tap(artifactId);
                }
            });
            expect(call.requests().find(item => item.id === artifactId)?.status).toBe('executed');
            await vi.waitFor(() => expect(card.findByTestId('voice-waiting-approval')).toBeNull());
            expect(bar.getTextContent()).not.toContain(t('voicePresence.captions.needsYou'));
        } finally {
            await card.unmount();
            await bar.unmount();
        }
    });
});
