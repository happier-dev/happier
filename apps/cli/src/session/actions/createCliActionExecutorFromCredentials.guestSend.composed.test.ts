import { readAgentAccountStartSettingsV1, retainAgentAccountStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import { EXECUTION_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_MODEL_CHOICE_BY_OWNER_V1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import { installationRecipientAnswerFixture, installationXWingFixture, machineMetadataKeysFixture, machineRowKeysFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import axios, { AxiosError } from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse, readBackendTargetRefV2 } from '@happier-dev/protocol';
import { projectExecutionRunPublicState } from '@/agent/runtime/bridges/executionRun/publicState';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionRequestEnvelopeSchema,
  prepareExternalActionResponseEnvelopeV1,
} from '@happier-dev/protocol/actions';
import { getActionSpec, projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { areServerProfileIdentifiersEquivalent } from '@happier-dev/protocol/features/payload/capabilities/serverIdentityCapabilities';
import { readActionApprovalScopeAdmissionV1 } from '../../../../../packages/protocol/src/actions/executor/approvalScope';
import { requesterMachineNoticeKey } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { EXECUTION_RUN_ENSURE_ACTION_ID_V1, EXECUTION_RUN_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerExecutionRunActionRpcHandlers } from '@/rpc/handlers/executionRuns/actionRpcRegistration';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { openExternalActionInvocationTransportKeyV1, openManagedControllerActionCodecV1, openSessionRunStartWorkKeyV1, SessionRunStartWorkKeyHandoffV1Schema } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { PROFILE_RECORD_READ_ROUTE_V1, PROFILE_REFERENCE_GUARD_ROUTE_V1, PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { PROFILE_TRANSFER_ROUTE_V1, sealProfileTransferContentV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { digestScopedSessionKey } from '@happier-dev/protocol/crypto/scopedSessionKeyDigestV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { buildSessionStopHoldV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';
import { openSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createResourceDataKey } from '@/api/encryption/resourceDataKey';
import { decodeBase64, decrypt, encodeBase64, encrypt } from '@/api/encryption';
import { configuration } from '@/configuration';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { encryptSessionPayload } from '@/session/transport/encryption/sessionEncryptionContext';
import { openSessionStoredContent } from '@/session/transport/encryption/sessionStoredContentCodec';
import { buildCausalSessionInputAdmissionV1 } from '@/session/services/sessionInputAdmissionIdentity';
import { recoverSessionMessageRepliesForMachine } from '@/session/services/sessionMessageReply';
import { sendSessionMessage } from '@/session/services/sendSessionMessage';
import { PEER_SESSION_RETURN_BINDING_META_KEY, SessionMessageReplyAdmissionV1Schema, type SessionMessageReplyProgressV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { SESSION_OPEN_REQUEST_V1 } from '@happier-dev/protocol/sessions/pending/sessionOpenRequestV1';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { answerOtherComputerSignIn, createOtherComputerSignInToken } from '@/testkit/http/otherComputerSignIn';
import { createAccountEncryptionCurrentnessRequestFixture, createCurrentSessionProjectionRecordFixture, createSessionNotificationContextFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createCliActionDeps } from './createCliActionDeps';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';

const network = vi.hoisted(() => ({ connect: undefined as (() => ReturnType<typeof createApiSessionSocketStub>) | undefined }));
vi.mock('socket.io-client', async importOriginal => {
  const socketIo = await importOriginal<typeof import('socket.io-client')>();
  return { ...socketIo, io: (url: string, options: Parameters<typeof socketIo.io>[1]) => network.connect?.() ?? socketIo.io(url, options) };
});

afterEach(() => { network.connect = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const runId = 'guest-run';
const keptRunState = {
  runId, callId: 'run-call', sidechainId: 'run-sidechain', intent: 'agent',
  backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only',
  backendId: 'claude', instructions: 'One thing', sessionId: null, depth: 0,
  retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'cancelled',
  startedAtMs: 1, finishedAtMs: 2,
} as const;
const keptRun = ExecutionRunGetResponseSchema.parse({ run: projectExecutionRunPublicState({
  ...keptRunState, resumeHandle: {
    kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2(keptRunState.backendTarget), providerSessionId: 'provider-session-1',
  },
}) });
const hostAnswer = { ok: false, error: 'test_host_answered', errorCode: 'test_host_answered' } as const;

const keptRunReadPaths = ['/v1/actions/execution.run.get/execution-authorization', '/v1/actions/execution.run.get'];
const keptRunResumeMintPath = '/v1/actions/execution.run.ensure/execution-authorization';
const keptRunResumePath = '/v1/actions/execution.run.ensure';

function answerKeptRunAction(params: {
  pathname: string;
  body: unknown;
  sessionId: string;
  hostUp: boolean;
  machineOff: boolean;
  mode: 'plain' | 'e2ee';
  signIn: 'account' | 'terminal';
  tokenEpoch: number;
  custodianAccountId: string;
  serverIdentityId: string;
  machineId: string;
  installationId: string;
  key: ReturnType<typeof tweetnacl.sign.keyPair>;
  keptRunResult?: typeof keptRun;
  recordRunResume(): void;
}) {
  const { pathname, body, sessionId, hostUp, machineOff, mode, signIn, tokenEpoch, custodianAccountId,
    serverIdentityId, machineId, installationId, key } = params;
  if (![...keptRunReadPaths, keptRunResumeMintPath, keptRunResumePath].includes(pathname)) return undefined;
  const actionId = keptRunReadPaths.includes(pathname) ? EXECUTION_RUN_GET_ACTION_ID_V1 : EXECUTION_RUN_ENSURE_ACTION_ID_V1;
  const signed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
  const envelope = signed.success ? signed.data.envelope : ExternalActionRequestEnvelopeSchema.parse(body);
  const executionAuthorization = signed.success ? signed.data.executionAuthorization : undefined;
  if (machineOff) {
    const diagnostic = { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } as const;
    return pathname.endsWith('/execution-authorization')
      ? { status: 409, data: { error: 'invalid_request', code: 'target_unavailable', requestId: envelope.requestId, diagnostic } }
      : { status: 200, data: prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId: envelope.requestId,
        execution: { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', details: diagnostic } }).response };
  }
  if (pathname.endsWith('/execution-authorization')) {
    return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'signed-kept-run-action', installationRecipient: { ...installationRecipientAnswerFixture(key, installationId), accessClass: 'full' },
      binding: { accountId: 'guest', custodianAccountId, accountEncryptionMode: mode,
        ...(custodianAccountId === 'guest' ? {} : { admittedMachineRole: 'use' }),
        authentication: { kind: signIn, tokenEpoch }, serverIdentityId, machineId, installationId, actionId,
        requestId: envelope.requestId, target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
        ...(actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1 && custodianAccountId !== 'guest' ? { fullRequesterStart: true } : {}),
      },
    }) };
  }
  const runInput = { sessionId, runId };
  const execution = actionId === EXECUTION_RUN_GET_ACTION_ID_V1 ? { ok: true, result: params.keptRunResult ?? keptRun } : hostAnswer;
  if (actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1) {
    expect(executionAuthorization?.binding).toMatchObject({ accountId: 'guest', custodianAccountId, actionId });
  }
  const input = actionId === EXECUTION_RUN_GET_ACTION_ID_V1 ? runInput : { ...runInput, resume: true };
  expect(hostUp).toBe(actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1);
  if (envelope.v === 1) {
    expect(envelope.input).toMatchObject(input);
    if (actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1) params.recordRunResume();
    return { status: 200, data: prepareExternalActionResponseEnvelopeV1({ v: 1, actionId, requestId: envelope.requestId, execution }).response };
  }
  if (!executionAuthorization) throw new Error('Expected the Home-authorized Run request');
  const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
  const recipient = { authorization: executionAuthorization, installationId, machineId, serverIdentityId,
    installationXWing: installationXWingFixture(key.secretKey) };
  const material = openManagedControllerActionCodecV1(recipient) ?? openExternalActionInvocationTransportKeyV1(recipient);
  if (!material) throw new Error('Expected the addressed installation to open the Run request');
  let refusedPhase: string | undefined;
  const opened = openExternalActionRequestV2({ envelope, binding, material,
    projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, onFailure: ({ phase }) => { refusedPhase = phase; } });
  expect(opened?.input, refusedPhase).toMatchObject(input);
  if (actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1) params.recordRunResume();
  return { status: 200, data: prepareExternalActionResponseV2({ binding, request: envelope, material,
    executedMachineId: machineId, execution, randomBytes: tweetnacl.randomBytes }).response };
}

it.each([
  { mode: 'plain', held: false, scenario: 'reads the reply for a plain Account' },
  { mode: 'e2ee', held: false, scenario: 'keeps the Preset refusal on a Full Replay fork', forkMode: 'deleted-preset' },
  { mode: 'e2ee', held: false, scenario: 'reads the reply for an encrypted Account' },
  { mode: 'e2ee', held: true, scenario: 'explains the held Session to Send and Open' },
  { mode: 'e2ee', held: false, scenario: 'forks a running Session with Replay', forkMode: 'running' },
  { mode: 'e2ee', held: false, scenario: 'forks a stopped Session with Replay', forkMode: 'stopped' },
  { mode: 'e2ee', held: false, scenario: 'refuses a replay fork with Restricted access', forkMode: 'restricted' },
  { mode: 'e2ee', held: false, scenario: 'uses the native fork action on its own Machine', forkMode: 'own' },
] as const)(
  'a paired computer on someone else’s Machine $scenario', async scenario => {
    const { mode, held } = scenario;
    const forkMode = 'forkMode' in scenario ? scenario.forkMode : undefined;
    await withConfiguredDaemonTestHome({ prefix: 'happier-cli-guest-send-' }, async () => {
      const home = 'https://home.test', serverIdentityId = 'srv_home', machineId = 'owner-machine', installationId = 'owner-installation';
      const key = installationKeyPairFixture();
      const ownSessionId = 'cmwiqxdcs00r2mcnz01awx7f6';
      const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5', localId = 'guest-input', turnId = 'accepted-turn', answerId = 'answer-message';
      const secret = new Uint8Array(32).fill(1);
      const material = { type: 'legacy' as const, secret };
      const profileTransfer = forkMode === 'deleted-preset' ? {
        status: 'present', revision: 1,
        content: sealProfileTransferContentV1({
          mode: 'e2ee', material, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          record: { v: 1, phase: 'active', sourceSettingsVersion: 1, migratedLogicalRevision: 0, inventory: [] },
        }),
      } : undefined;
      const provenance = forkMode
        ? { v: 1, kind: 'account', authority: 'present_user' }
        : { v: 1, kind: 'terminal', authority: 'account_automation' };
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest', tokenEpoch: 4,
        provenance })).toString('base64url')}.signature`;
      const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: mode === 'e2ee' ? material : null };
      const sourceKey = forkMode ? await createResourceDataKey({ suite: 'self', purpose: 'session', credentials: { token, encryption: material }, mode: 'e2ee' }) : null;
      const sourceEncryption = sourceKey?.mode === 'e2ee' ? { encryptionVariant: 'dataKey' as const, encryptionKey: sourceKey.dataKey }
        : { encryptionVariant: 'legacy' as const, encryptionKey: secret };
      const contentKeyFingerprint = mode === 'plain' ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint);
      const forkAgent = { pluginId: 'happier.agent.opencode', localId: 'opencode' };
      const agentAccountSettings = { v: 1, agent: forkAgent, decisions: { fixture: {
        value: 'disabled', decision: { status: 'available', source: 'team', lock: { organization: 'Team' }, groupConflict: false },
      } } } as const;
      const fields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
        credentials, accountEncryptionMode: mode, storedContentMode: mode,
        ...(mode === 'e2ee' ? sourceEncryption : {}),
        metadata: { machineId, path: '/repo', lifecycleState: 'running',
          ...(forkMode === 'deleted-preset' ? { profileId: 'deleted-preset' } : {}),
          ...(forkMode ? { flavor: 'opencode',
          sessionModeOverrideV1: { v: 1, updatedAt: 5, modeId: 'plan', resumeModeId: 'ask-first' },
          work: { sessionStartSettingsV1: retainAgentAccountStartSettingsV1(undefined, agentAccountSettings) },
          sessionConfigOptionOverridesV1: { v: 1, updatedAt: 5, overrides: { reasoning_effort: { updatedAt: 5, value: 'high' } } } } : {}) }, agentState: null });
      const machineKey = mode === 'e2ee' ? await createResourceDataKey({ suite: 'legacy', purpose: 'machine', credentials: { token, encryption: material }, mode }) : null;
      const machineContent = createMachineContentCodec(machineKey?.mode === 'e2ee'
        ? { encryptionMode: 'e2ee', encryptionKey: machineKey.dataKey, encryptionVariant: 'dataKey' }
        : { encryptionMode: 'plain' });
      let publishedPin: 'matching' | 'missing' | 'stale' = 'matching';
      const machineMetadata = () => machineContent.encodeStored({
        host: 'studio', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier',
        ...(publishedPin === 'missing' ? {} : machineMetadataKeysFixture(publishedPin === 'matching' ? key.publicKey
          : installationKeyPairFixture(new Uint8Array(32).fill(27)).publicKey)),
      });
      const session = { ...createSessionNotificationContextFixture(sessionId), active: true, encryptionMode: mode, metadataLayoutVersion: 1,
        metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, machineId,
        dataEncryptionKey: sourceKey?.mode === 'e2ee' ? sourceKey.dataEncryptionKey : null,
        ...(forkMode ? { seq: 2 } : {}) };
      const row = (id: string, seq: number, payload: object, messageLocalId: string | null = null) => ({ id, seq, localId: messageLocalId,
        createdAt: 1, updatedAt: 1, content: mode === 'plain' ? { t: 'plain', v: payload }
          : { t: 'encrypted', c: encryptSessionPayload({ ctx: sourceEncryption, payload }) } });
      const inputPath = `/v2/sessions/${sessionId}/messages/by-local-id/${localId}`;
      let accepted = false;
      let disposition = 'observing';
      const progress = () => ({ v: 1, mode: 'wait', disposition, acceptedTurnId: turnId,
        outcome: { kind: 'answer', result: { sessionId, messageId: answerId } } });
      const unexpected: string[] = [];
      const refusedMachineNoticeWrites = vi.fn();
      const waiting: unknown[] = [];
      const signedActions: string[] = [];
      // What the owner's computer does with a start that waits at the Home, and the Session calls that reach it.
      let ownerComputer: 'away' | 'starts' | 'startsDuringCut' | 'refuses' | 'waitingForSignIn' = 'away';
      let homeCut = false;
      let machineOff = false, startsWithoutSignIn = true;
      let queued: string[] = [];
      let heldForSignIn: string | undefined;
      const sockets = new Set<ReturnType<typeof createApiSessionSocketStub>>();
      const routed: Array<{ method: unknown; hostUp: boolean }> = [];
      const openedRunStartHandoffs: boolean[] = [];
      let fullInstallation = true;
      const answerStart = (requestId: string) => {
        homeCut = ownerComputer === 'startsDuringCut';
        if (ownerComputer === 'waitingForSignIn') heldForSignIn = requestId;
        else if (ownerComputer !== 'refuses') { queued = []; session.active = true; } else Object.assign(session, {
          pendingActivationAuthorization: { status: 'failed', requestId, requestedAt: 1, failureCode: 'runtime_start_failed' },
          pendingActivationFailureDetails: { reason: 'session-directory-missing' } });
        for (const socket of sockets) socket.trigger('update', { id: 'pending-update', seq: 1, createdAt: 1, body: { t: 'pending-changed',
          sid: sessionId, pendingVersion: 1, pendingCount: queued.length, pendingBlockedCount: 0 } });
        if (homeCut) setTimeout(() => { homeCut = false; for (const socket of [...sockets]) socket.trigger('disconnect', 'transport close'); }, 50);
      };
      const notFound = (message: string) => Object.assign(new AxiosError(message), { response: { status: 404, data: { error: message } } });
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const { pathname } = new URL(String(url), home);
        if (homeCut) throw new AxiosError('socket hang up', 'ECONNRESET');
        if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
        if (pathname === `/v2/sessions/${ownSessionId}`) return { status: 200, data: { session: {
          ...session, id: ownSessionId, active: true } } };
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode, version: 1, updatedAt: 1,
          signingKeyFingerprint: null, contentKeyFingerprint, ...(mode === 'e2ee' ? { pqEnrollmentAvailable: true } : {}) } };
        if (pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 1 } };
        if (profileTransfer) {
          if (pathname === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: profileTransfer };
          if (pathname === PROFILE_ROWS_ROUTE_V1) return { status: 200, data: { status: 'listed', rows: [],
            nextCursor: null, complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl: profileTransfer } };
          if (pathname === PROFILE_REFERENCE_GUARD_ROUTE_V1) return { status: 200, data: { status: 'ready', revision: 1 } };
          if (pathname === AUTHORING_MEMORY_ROUTE_V1 + '/lastUsedProfile') return { status: 200, data: { status: 'absent' } };
        }
        if (forkMode && pathname === '/v1/account/profile') return { status: 200, data: { id: 'guest' } };
        if (forkMode && (pathname === '/v1/account/entity-rows/connected-accounts/purposes'
          || pathname === '/v1/account/entity-rows/prompt-library')) return { status: 200, data: { status: 'absent' } };
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode, updatedAt: 1 } };
        if (pathname === `/v1/sessions/${sessionId}/machine-secret-grants/lent`) return { status: 200, data: {
          lent: null, projectSelection: { homeId: serverIdentityId, machineId, installationId, custodianAccountId: 'owner',
            installation: { ...installationRecipientAnswerFixture(key, installationId), accessClass: fullInstallation ? 'full' : 'restricted' },
            hasProject: false, workspaceRef: null },
        } };
        if (pathname === `/v1/machines/${machineId}`) return { status: 200, data: { machine: { id: machineId, active: !machineOff, presenceProtocolVersion: 1, kind: 'persistent',
          storageMode: mode, metadata: machineMetadata(),
          dataEncryptionKey: machineKey?.mode === 'e2ee' ? machineKey.dataEncryptionKey : MACHINE_PLAIN_DATA_KEY_MARKER, revokedAt: null,
          replacedByMachineId: null, managedMachineRef: null, installationId,
          ...machineRowKeysFixture(key, installationId), accessClass: forkMode === 'restricted' ? 'restricted' : 'full',
          // The Home's answer for a Machine that runs this person's Sessions without their sign-in.
          access: { custodian: { accountId: forkMode === 'own' ? 'guest' : 'owner', displayName: 'Owner' },
            role: forkMode === 'own' ? 'manage' : 'use', resourceMode: mode, accessState: 'ready',
            ...(startsWithoutSignIn && forkMode !== 'own' ? { sessionStart: 'scoped' } : {}) } } } };
        if (pathname.endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
        if (pathname === inputPath) {
          if (!accepted) throw notFound('Message not found');
          return { status: 200, data: { message: {
            ...row('input-message', 1, { role: 'user', content: { type: 'text', text: 'Question' } }, localId),
            // The Home joins the Turn that answered this input.
            acceptedTurnId: turnId, turn: { turnId, status: 'completed', startedAt: 1, updatedAt: 3, terminalAt: 3,
              transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 } } } } };
        }
        if (pathname === `${inputPath}/reply`) return { status: 200, data: { v: 1, status: 'available', progress: progress() } };
        if (pathname === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { pending: queued.map(id => ({ localId: id, status: 'queued',
          ...(heldForSignIn === id ? { activationHoldReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } : {}) })) } };
        if (pathname === `/v1/sessions/${sessionId}/messages`) return { status: 200, data: { hasMore: false, messages: [
          row(answerId, 2, { role: 'agent', content: { type: 'text', text: 'The answer' } })] } };
        if (pathname === '/v2/sessions' || pathname === '/v2/sessions/archived') return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
        if (profileTransfer && pathname === '/v1/account/entity-rows/mcp') return { status: 200, data: { status: 'absent' } };
        if (pathname === '/v1/artifacts') return { status: 200,
          data: profileTransfer ? artifactListResponse(String(url), []) : { items: [], hasUnclassified: false } };
        unexpected.push(`GET ${pathname}`);
        throw notFound('not found');
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        const { pathname } = new URL(String(url), home);
        const otherSignIn = answerOtherComputerSignIn(String(url), body, config as { headers?: unknown });
        if (otherSignIn) return otherSignIn;
        if (profileTransfer && pathname === PROFILE_RECORD_READ_ROUTE_V1) {
          expect(body).toEqual({ id: 'deleted-preset', includeTransferControl: true });
          return { status: 200, data: { row: { status: 'deleted', revision: 1 }, transferControl: profileTransfer } };
        }
        if (pathname === '/v1/kv' && body?.mutations?.[0]?.key === requesterMachineNoticeKey(machineId)) {
          refusedMachineNoticeWrites();
          return { status: 503, data: { error: 'unavailable' } };
        }
        if (pathname === '/v1/account/project-rows/list') {
          return { status: 200, data: { status: 'listed', rows: [], coverage: 'complete' } };
        }
        if (pathname.startsWith('/v1/actions/')) {
          signedActions.push(pathname);
          if (pathname === '/v1/actions/session.spawn_new/execution-authorization') {
            const prepared = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const { envelope } = prepared;
            return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({
              v: 1, token: 'signed-child-start',
              installationRecipient: { ...installationRecipientAnswerFixture(key, installationId), accessClass: 'full' },
              binding: { accountId: 'guest', custodianAccountId: 'owner', accountEncryptionMode: 'e2ee',
                admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 4 },
                serverIdentityId, machineId, installationId, actionId: 'session.spawn_new', requestId: envelope.requestId,
                target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: prepared.restrictedSpawnBeforeActionSelection,
                sealsRequesterSignIn: true },
            }) };
          }
          if (pathname === '/v1/actions/session.spawn_new') {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the encrypted child start');
            const opened = openManagedControllerActionCodecV1({ authorization: executionAuthorization,
              machineId, installationId, serverIdentityId, installationXWing: installationXWingFixture(key.secretKey),
              includeInvocation: true });
            if (!opened?.restrictedSessionBirth) throw new Error('Expected the guest-owned child birth');
            expect(opened.restrictedSessionBirth.credentials?.token).toBe(createOtherComputerSignInToken('guest', machineId));
            expect(opened.startValues?.recap).toMatchObject({ copies: { sessionId, upToSeqInclusive: 2,
              sessionKeyDigest: digestScopedSessionKey(sessionId, sourceEncryption.encryptionKey) } });
            expect(decodeBase64(opened.restrictedSessionBirth.sessionDataKey)).not.toEqual(sourceEncryption.encryptionKey);
            const childOwner = openSessionOwnerMetadataEnvelopeV1({ accountMode: 'e2ee', material,
              envelope: opened.restrictedSessionBirth.ownerMetadata });
            expect(childOwner).toMatchObject({ ok: true, ownerMetadata: { history: { forkV1: {
              parentSessionId: sessionId, parentCutoffSeqInclusive: 2, strategy: 'replay',
            } } } });
            expect.soft(childOwner.ok && readAgentAccountStartSettingsV1(childOwner.ownerMetadata.work)).toEqual(agentAccountSettings);
            expect.soft(opened.invocation?.sessionCreationDefaults?.agentAccountSettingsByAgentTargetKey)
              .toEqual({ [`${forkAgent.pluginId}/${forkAgent.localId}`]: agentAccountSettings });
            expect(JSON.stringify(body)).not.toContain(sessionId);
            const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
            const child = openExternalActionRequestV2({ envelope, binding, material: opened.material,
              projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            expect(child?.input).toMatchObject({ agentModeId: 'ask-first', configuration: { mode: { value: 'ask-first' }, options: { reasoning_effort: { value: 'high', updatedAtMs: 5 } } } });
            if (!child) throw new Error('Expected the addressed installation to open the child start');
            const receiverProfileId = 'owner-home-profile';
            const admission = await readActionApprovalScopeAdmissionV1({
              actionId: 'session.spawn_new', spec: getActionSpec('session.spawn_new'), input: child.input,
              context: { surface: 'cli', serverId: receiverProfileId, serverIdentityId: binding.serverIdentityId },
              deps: {}, phase: 'prepare',
              isSameHome: (left, right) => areServerProfileIdentifiersEquivalent(left, right, identifier =>
                identifier === receiverProfileId || identifier === binding.serverIdentityId ? binding.serverIdentityId : undefined),
            });
            return { status: 200, data: prepareExternalActionResponseV2({ request: envelope, binding, material: opened.material,
              executedMachineId: machineId, randomBytes: tweetnacl.randomBytes,
              execution: 'ok' in admission ? admission : { ok: true, result: { type: 'success', disposition: 'created',
                sessionId: opened.restrictedSessionBirth.sessionId, executionTarget: { serverId: serverIdentityId, machineId },
                organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' } } },
            }).response };
          }
          const runAction = answerKeptRunAction({ pathname, body, sessionId, hostUp: session.active, machineOff, mode,
            signIn: 'terminal', tokenEpoch: 4, custodianAccountId: 'owner', serverIdentityId, machineId, installationId, key,
            recordRunResume: () => routed.push({ method: `${sessionId}:${EXECUTION_RUN_ENSURE_ACTION_ID_V1}`, hostUp: session.active }) });
          if (runAction) return runAction;
          if (machineOff) return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable', requestId: Reflect.get(Object(Reflect.get(Object(body), 'envelope')), 'requestId'),
            diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } };
          return { status: 409, data: { ok: false, errorCode: 'project_transport_unavailable', error: 'project_transport_unavailable' } };
        }
        if (pathname.endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
        if (pathname === `/v2/sessions/${sessionId}/pending`) {
          accepted = true;
          waiting.push(body);
          const requestId = String(Reflect.get(Object(body), 'localId'));
          if (Reflect.get(Object(body), 'resumeWhenAvailable')) {
            queued = [requestId];
            if (ownerComputer === 'waitingForSignIn') answerStart(requestId);
            else if (ownerComputer !== 'away') setTimeout(answerStart, 20, requestId);
          }
          return { status: 200, data: { didWrite: true, terminal: false } };
        }
        const discardPrefix = `/v2/sessions/${sessionId}/pending/`;
        if (pathname.startsWith(discardPrefix) && pathname.endsWith('/discard')) {
          const localId = pathname.slice(discardPrefix.length, -'/discard'.length);
          queued = queued.filter(id => id !== localId);
          return { status: 200, data: { didWrite: true } };
        }
        if (pathname === `${inputPath}/reply`) {
          disposition = Reflect.get(Object(body), 'kind') === 'inline' ? 'inline' : 'released';
          return { status: 200, data: { v: 1, ok: true, progress: progress() } };
        }
        unexpected.push(`POST ${pathname}`);
        throw notFound('not found');
      });
      vi.stubGlobal('fetch', async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } }));
      const answerCall = async (event: string, payload: unknown) => {
        if (event !== 'rpc-call') return { ok: true };
        const method = Reflect.get(Object(payload), 'method');
        routed.push({ method, hostUp: session.active });
        if (mode === 'e2ee' && method === `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`) {
          const content = { mode: 'e2ee' as const, cipher: {
            encryptRaw: async (value: unknown) => encryptSessionPayload({ ctx: sourceEncryption, payload: value }),
            decryptRaw: async (value: string) => decrypt(sourceEncryption.encryptionKey, sourceEncryption.encryptionVariant, decodeBase64(value)),
          } };
          const decoded = await socketRpcCodec.decodeRequestParams(content, Reflect.get(Object(payload), 'params'), method);
          const { guestWorkKeyHandoff, ...request } = Object(decoded.params);
          const handoff = SessionRunStartWorkKeyHandoffV1Schema.safeParse(guestWorkKeyHandoff);
          const opened = handoff.success ? openSessionRunStartWorkKeyV1({
            handoff: handoff.data, request, homeId: serverIdentityId, accountId: 'guest', sessionId, machineId, installationId,
            installationXWing: installationXWingFixture(key.secretKey),
          }) : null;
          openedRunStartHandoffs.push(opened !== null);
          opened?.fill(0);
        }
        if (forkMode && machineKey?.mode === 'e2ee' && method === `${machineId}:${RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT}`) {
          const content = { mode: 'e2ee' as const, cipher: {
            encryptRaw: async (value: unknown) => encodeBase64(encrypt(machineKey.dataKey, 'dataKey', value)),
            decryptRaw: async (value: string) => decrypt(machineKey.dataKey, 'dataKey', decodeBase64(value)),
          } };
          const decoded = await socketRpcCodec.decodeRequestParams(content, Reflect.get(Object(payload), 'params'), method);
          expect(decoded.params).toMatchObject({ directory: { kind: 'path', path: '/repo' } });
          return { ok: true, result: await socketRpcCodec.encodeResponse(content, {
            ok: true, directory: '/repo', directoryKind: 'path', directoryCreationRequired: false, checkout: null,
          }, decoded.callId) };
        }
        return { ok: false, error: 'test_host_answered', errorCode: 'test_host_answered' };
      };
      network.connect = () => {
        const socket = createApiSessionSocketStub({ emitWithAck: answerCall, emit: (event, [payload, reply]) => {
          if (typeof reply === 'function') void answerCall(event, payload).then(reply);
        } });
        sockets.add(socket);
        return socket;
      };
      // The guest lets their Agent resume a Run without asking.
      const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'execution.run.ensure': ['agent'] } });
      const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
        serverId: configuration.activeServerId, serverIdentityId, serverApiUrl: home,
        actionsSettingsProvider: { getActionsSettings: () => actionsSettings,
          getAccountSettings: () => accountSettingsParse({ actionsSettingsV1: actionsSettings }) } });
      if (forkMode) {
        session.active = forkMode !== 'stopped';
        const forked = await executor.execute('session.fork',
          { sessionId, forkPoint: { type: 'latest' }, strategy: 'replay' },
          { surface: 'cli', authority: 'present_user' });
        if (forkMode === 'deleted-preset') {
          expect(forked, JSON.stringify({ forked, unexpected })).toMatchObject({
            ok: false, errorCode: 'target_unavailable', details: { reason: 'profile_unavailable' },
          });
          expect(signedActions).toEqual([]);
          return;
        }
        if (forkMode === 'restricted') {
          expect(forked).toMatchObject({ ok: false });
          expect(signedActions).toEqual([]);
          return;
        }
        if (forkMode === 'own') {
          expect(forked).toMatchObject({ ok: false, errorCode: 'project_transport_unavailable' });
          expect(signedActions).toEqual(['/v1/actions/session.fork']);
          return;
        }
        expect(forked, JSON.stringify({ forked, signedActions, unexpected, routed })).toMatchObject({ ok: true, result: { childSessionId: expect.any(String) } });
        expect(signedActions).toEqual(['/v1/actions/session.spawn_new/execution-authorization', '/v1/actions/session.spawn_new']);
        return;
      }
      if (held) {
        // Home holds an inactive Full Session after its Account sign-in has been withdrawn.
        const person = { surface: 'cli', authority: 'present_user' } as const;
        const openInApp = expect.stringContaining('Open the Happier app once');
        session.active = false;
        ownerComputer = 'waitingForSignIn';
        const openHeld = await executor.execute('session.open', { sessionId, serverId: configuration.activeServerId, intent: 'resume' },
          { ...person, actionRequestId: 'open-held' });
        expect.soft(openHeld).toMatchObject({ ok: false, error: openInApp,
          failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
        expect.soft(queued).toEqual(['open-held']);

        const sendAtRest = await executor.execute('session.message.send',
          { sessionId, message: 'Continue the conversation', reply: 'none', localId: 'send-at-rest' }, { surface: 'cli' });
        expect.soft(sendAtRest).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'send-at-rest',
          startFailure: { code: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } } });
        expect.soft(queued).toEqual(['send-at-rest']);

        const stop = buildSessionStopHoldV1({ rawSession: { id: sessionId }, stopIntent: 'explicit_stop',
          executionAuthority: 'present_user', requestId: 'person-stop', requestedAtMs: 1 });
        if (stop.kind !== 'hold') throw new Error('Expected the person’s own Stop');
        const stoppedFields = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          credentials, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionVariant: 'legacy', encryptionKey: secret,
          metadata: { machineId, path: '/repo', lifecycleState: 'running', sessionExplicitStopV1: stop.stop }, agentState: null });
        Object.assign(session, { metadata: stoppedFields.sharedMetadata.ciphertext, ownerMetadata: stoppedFields.ownerMetadata });
        const sendHeld = await executor.execute('session.message.send', { sessionId, message: 'Go on', reply: 'none', localId: 'send-held' }, person);
        expect.soft(sendHeld).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'send-held',
          startFailure: { code: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } } });
        expect.soft(queued).toEqual(['send-held']);
        return;
      }
      const sent = await executor.execute('session.message.send',
        { sessionId, message: 'Question', reply: 'wait', localId, timeoutSeconds: 10 }, { surface: 'cli' });
      const read = await executor.execute('session.input.result.get', { sessionId, localId }, { surface: 'cli' });
      const goal = await executor.execute('session.goal.get', { sessionId }, { surface: 'cli' });
      const goalCalls = routed.splice(0);
      const forked = await executor.execute('session.fork', { sessionId, forkPoint: { type: 'latest' } }, { surface: 'cli', authority: 'present_user' });
      const seen = JSON.stringify({ sent, read, goal, goalCalls, forked, signedActions, unexpected });
      expect.soft(sent, seen).toMatchObject({ ok: true, result: { status: 'replied', localId, outcome: { kind: 'answer', text: 'The answer' } } });
      expect.soft(read, seen).toMatchObject({ ok: true, result: { ok: true, sessionId, localId, result: { kind: 'final_text', text: 'The answer' } } });
      // The goal is the running Session's own, so the Session itself is asked.
      expect.soft(goalCalls, seen).toEqual([{ method: `${sessionId}:session.goal.get`, hostUp: true }]);
      // Work on that Machine itself stays refused.
      expect.soft(forked, seen).toMatchObject({ ok: false, failureCause: { nativeErrorReason: 'session_runs_without_requester_sign_in' } });
      expect.soft(routed, seen).toEqual([]);
      // A person's own message is not automated input.
      expect.soft(waiting.map(entry => Reflect.get(Object(entry), 'automatedInput')), seen).toEqual([undefined]);
      // The Session stopped. A message starts it again, and so does Resume, which waits at the Home without one.
      session.active = false;
      waiting.length = 0;
      const next = await executor.execute('session.message.send', { sessionId, message: 'Go on', reply: 'none', localId: 'next-input' }, { surface: 'cli', authority: 'present_user' });
      const resumed = await executor.execute('session.open', { sessionId, serverId: configuration.activeServerId, intent: 'resume' },
        { surface: 'cli', authority: 'present_user', actionRequestId: 'resume-request' });
      const restarted = JSON.stringify({ next, resumed, signedActions, unexpected, waiting });
      expect.soft(next, restarted).toMatchObject({ ok: true });
      expect.soft(resumed, restarted).toMatchObject({ ok: true, result: { status: 'opened', sessionId } });
      const readEntry = (entry: unknown) => {
        const { content, ciphertext, ...rest } = Object(entry);
        return { ...rest, opened: openSessionStoredContent({ ...(mode === 'plain' ? { mode, ctx: null }
          : { mode, ctx: { encryptionKey: secret, encryptionVariant: 'legacy' as const } }), content: content ?? { t: 'encrypted', c: ciphertext } }) };
      };
      expect.soft(waiting.map(readEntry), restarted).toEqual([
        expect.objectContaining({ localId: 'next-input', opened: expect.objectContaining({ role: 'user' }) }),
        expect.objectContaining({ localId: 'resume-request', resumeWhenAvailable: true, opened: SESSION_OPEN_REQUEST_V1 }),
      ]);
      expect.soft(waiting.map(entry => Reflect.get(Object(entry), 'automatedInput')), restarted).toEqual([undefined, undefined]);

      // With that computer off the message waits too, whether or not it would start with their sign-in, and its sender hears why.
      machineOff = true;
      for (const without of [true, false]) {
        startsWithoutSignIn = without;
        waiting.length = 0;
        const away = await executor.execute('session.message.send', { sessionId, message: 'Later', reply: 'none', localId: 'away-input' }, { surface: 'cli', authority: 'present_user' });
        expect.soft(away, JSON.stringify({ mode, without, away, signedActions, waiting })).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'away-input',
          startFailure: { code: 'machine_offline', message: '"studio" is offline' } } });
        expect.soft(waiting.map(readEntry)).toEqual([expect.objectContaining({ localId: 'away-input', opened: expect.objectContaining({ role: 'user' }) })]);
        expect.soft(signedActions.splice(0)).toEqual(without ? [] : ['/v1/actions/session.open/execution-authorization']);
      }
      machineOff = false; startsWithoutSignIn = true;

      // Work in that Session starts it the same way and goes on once its host is up. The guest's Agent does as its person.
      const person = { surface: 'cli', authority: 'present_user' } as const;
      const agent = { surface: 'agent', authority: 'account_automation', defaultSessionId: ownSessionId,
        actionCaller: { kind: 'session', sessionId: ownSessionId, starterDepth: 0, turnDepth: 1 },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
        sessionInputSource: { sourceSessionId: ownSessionId, sourceTurnId: 'own-turn', via: 'action' } } as const;
      const resumeRun = [EXECUTION_RUN_ENSURE_ACTION_ID_V1, { sessionId, runId, resume: true }] as const;
      const work = [
        ['person resumes a Run', ...resumeRun, person],
        ['Agent resumes a Run', ...resumeRun, agent],
        ['person starts a Run', 'execution.run.start', { sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Look', permissionMode: 'read_only',
          retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' }, person],
        ['person delegates a task', 'subagents.delegate.start', { sessionId, backendTargetKeys: ['agent:claude'], instructions: 'Look' }, person],
        ['person asks for a plan', 'subagents.plan.start', { sessionId, backendTargetKeys: ['agent:claude'], instructions: 'Look' }, person],
      ] as const;
      const stopSession = (computer: typeof ownerComputer) => {
        Object.assign(session, { active: false, rollbackEligibleTurnStarts: [1], pendingActivationAuthorization: undefined, pendingActivationFailureDetails: undefined });
        ownerComputer = computer;
        queued = []; heldForSignIn = undefined; waiting.length = 0; routed.length = 0; openedRunStartHandoffs.length = 0;
      };
      for (const [name, actionId, input, context] of work) {
        const activeStates = actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1 ? [false] : [false, true];
        for (const active of activeStates) {
          stopSession('starts');
          session.active = active;
          const answer = await executor.execute(actionId, input, context.authority === 'present_user'
            ? { ...context, actionRequestId: randomUUID() } : context);
          const facts = `${name} (initially ${active ? 'awake' : 'asleep'}): ${JSON.stringify({ answer, routed, unexpected, signedActions })}`;
          expect.soft(waiting.map(readEntry), facts).toEqual(active ? [] : [
            expect.objectContaining({ resumeWhenAvailable: true, opened: SESSION_OPEN_REQUEST_V1 })]);
          expect.soft(waiting.map(entry => Reflect.get(Object(entry), 'automatedInput')), facts)
            .toEqual(active ? [] : [context.authority === 'account_automation' ? true : undefined]);
          const asked = `${sessionId}:${actionId.startsWith('subagents.') ? 'execution.run.start' : actionId}`;
          expect.soft(routed.filter(call => call.method === asked), facts).toEqual([{ method: asked, hostUp: true }]);
          if (mode === 'e2ee' && actionId !== EXECUTION_RUN_ENSURE_ACTION_ID_V1) {
            expect.soft(openedRunStartHandoffs, facts).toEqual([true]);
          }
        }
      }
      if (mode === 'e2ee') {
        fullInstallation = false;
        for (const active of [true, false]) {
          stopSession('starts');
          Object.assign(session, { active });
          const refused = await executor.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
            sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Look',
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
          }, { ...person, actionRequestId: randomUUID() });
          expect.soft(refused).toMatchObject({ ok: false, errorCode: 'execution_run_target_unavailable',
            details: { reason: 'local_account_admission_unavailable' } });
          expect.soft(routed.filter(call => call.method === `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_START}`)).toEqual([]);
          expect.soft(openedRunStartHandoffs).toEqual([]);
          expect.soft(waiting).toHaveLength(0);
          expect.soft(session.active).toBe(active);
        }
        fullInstallation = true;
        for (const pin of ['missing', 'stale'] as const) {
          stopSession('starts');
          publishedPin = pin;
          const refused = await executor.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
            sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Look',
            permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
          }, { ...person, actionRequestId: randomUUID() });
          expect.soft(refused).toMatchObject({ ok: false, errorCode: pin === 'missing' ? 'installation_key_unbound' : 'installation_key_mismatch' });
          expect.soft(routed.filter(({ method }) => !String(method).endsWith(':daemon.extensions.contributionRegistryProjection.describe'))).toEqual([]);
          expect.soft(waiting).toHaveLength(0);
          expect.soft(session.active).toBe(false);
        }
        publishedPin = 'matching';
      }
      expect.soft(refusedMachineNoticeWrites).toHaveBeenCalled();
      // Handing off a task keeps who asks: an Agent stays an Agent on this road, and one whose own Session can't be read starts nothing.
      stopSession('starts');
      const byAgent = await executor.execute('subagents.delegate.start', { sessionId, backendTargetKeys: ['agent:claude'], instructions: 'Look' }, agent);
      expect.soft(byAgent).toMatchObject({ ok: false, errorCode: 'target_unavailable', details: { reason: 'caller_agent_unavailable' } });
      expect.soft(routed).toEqual([]);
      // A short cut of the connection just as the Session starts is not an answer; the wait goes on after it.
      stopSession('startsDuringCut');
      const afterCut = await executor.execute(...resumeRun, { ...person, actionRequestId: randomUUID() });
      expect.soft(routed.filter(call => call.method === `${sessionId}:execution.run.ensure`), JSON.stringify(afterCut)).toEqual([
        { method: `${sessionId}:execution.run.ensure`, hostUp: true }]);
      // Rewind starts the stopped Session the same way and is then asked of the Session.
      stopSession('starts');
      const rewound = await executor.execute('session.rollback', { sessionId, target: { type: 'before_user_message', userMessageSeq: 1 } }, person);
      expect.soft(waiting.map(readEntry), JSON.stringify(rewound)).toEqual([
        expect.objectContaining({ resumeWhenAvailable: true, opened: SESSION_OPEN_REQUEST_V1 })]);
      expect.soft(waiting.map(entry => Reflect.get(Object(entry), 'automatedInput'))).toEqual([true]);
      expect.soft(routed.filter(call => call.method === `${sessionId}:session.rollback`), JSON.stringify(rewound)).toEqual([
        { method: `${sessionId}:session.rollback`, hostUp: true }]);
      // A refused start says so, and nothing is asked of a Session that isn't there.
      stopSession('refuses');
      const refused = await executor.execute(...resumeRun, { ...person, actionRequestId: randomUUID() });
      expect.soft(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'resume_failed' });
      expect.soft(queued, JSON.stringify(refused)).toEqual([]);
      expect.soft(routed).toEqual([]);
      if (mode === 'e2ee') {
        // Home keeps the accepted request queued while telling the person what their next step is.
        stopSession('waitingForSignIn');
        const releasing = new AbortController();
        const held = executor.execute(...resumeRun, { ...person, actionRequestId: randomUUID(), signal: releasing.signal }).then(value => value, (error: unknown) => error);
        try {
          await vi.waitFor(() => expect(heldForSignIn).toBeDefined());
          expect(await Promise.race([held, new Promise(resolve => setTimeout(resolve, 300, 'still waiting'))]))
            .toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable',
              failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
          expect(queued).toEqual([heldForSignIn]);
          expect(routed).toEqual([]);
        } finally {
          releasing.abort();
          await held;
        }
      }
      // While the owner's computer is away the wait has no end of its own; the person ends it.
      stopSession('away');
      const stopping = new AbortController();
      const stopped = executor.execute(...resumeRun, { ...person, actionRequestId: randomUUID(), signal: stopping.signal }).then(value => value, (error: unknown) => error);
      await vi.waitFor(() => expect(waiting).toHaveLength(1));
      const meanwhile = await Promise.race([stopped, new Promise(resolve => setTimeout(resolve, 200, 'still waiting'))]);
      expect(meanwhile, JSON.stringify(meanwhile)).toBe('still waiting');
      stopping.abort();
      expect(await stopped).not.toMatchObject({ ok: true });
      expect.soft(routed).toEqual([]);
      const mintResume = [...keptRunReadPaths, keptRunResumeMintPath];
      const deliverResume = [...mintResume, keptRunResumePath];
      expect.soft(signedActions, seen).toEqual([
        ...deliverResume, ...deliverResume, ...mintResume, ...(mode === 'e2ee' ? mintResume : []), ...mintResume,
      ]);
      // A start in flight settles when its target goes offline, even if Home keeps the queued marker.
      stopSession('away');
      const disconnecting = new AbortController();
      const awaitingStart = executor.execute(...resumeRun, { ...person, actionRequestId: randomUUID(), signal: disconnecting.signal })
        .then(value => value, (error: unknown) => error);
      try {
        await vi.waitFor(() => expect(waiting).toHaveLength(1));
        machineOff = true;
        for (const socket of sockets) socket.trigger('ephemeral', { type: 'machine-activity',
          id: machineId, active: false, activeAt: Date.now() });
        expect(await Promise.race([awaitingStart, new Promise(resolve => setTimeout(resolve, 300, 'still waiting'))]))
          .toMatchObject({ ok: false, errorCode: 'machine_offline' });
        expect.soft(routed).toEqual([]);
      } finally {
        disconnecting.abort();
        await awaitingStart;
      }
    });
  }, 30_000);

// This person signed in on their own computer, so the other computer's start is theirs to ask for, as with `session.open`.
it.each(['account', 'terminal'] as const)(
  'starts a person’s stopped Session on someone else’s Machine with their own %s sign-in before the work goes on', async signIn => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-cli-guest-start-' }, async () => {
      const home = 'https://home.test', serverIdentityId = 'srv_home', machineId = 'owner-machine', installationId = 'owner-installation';
      const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5', ownSessionId = 'cmwiqxdcs00r2mcnz01awx7f6';
      const key = installationKeyPairFixture();
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest', tokenEpoch: 0, provenance: { v: 1, kind: signIn,
        authority: signIn === 'account' ? 'present_user' : 'account_automation' } })).toString('base64url')}.signature`;
      const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: null };
      const metadata = { machineId, path: '/repo', claudeSessionId: 'native-1', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} } };
      const session: Record<string, unknown> = { ...createSessionNotificationContextFixture(sessionId), active: false, encryptionMode: 'plain',
        metadataLayoutVersion: 0, metadata: JSON.stringify(metadata), machineId, dataEncryptionKey: null };
      let computerOff: boolean | 'after the start was signed' = false, custodian = 'owner', mintRefusal: object | undefined;
      let keptRunResult = keptRun;
      const keptAtHome: unknown[] = [];
      const keptRunInputs: unknown[] = [];
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const { pathname } = new URL(String(url), home);
        if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
        if (pathname === `/v2/sessions/${ownSessionId}`) return { status: 200, data: { session: { ...session, id: ownSessionId, active: true } } };
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'plain', version: 1, updatedAt: 1,
          signingKeyFingerprint: null, contentKeyFingerprint: null } };
        if (pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 1 } };
        if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (pathname === `/v1/machines/${machineId}`) return { status: 200, data: { machine: { id: machineId, active: !computerOff, presenceProtocolVersion: 1, kind: 'persistent',
          metadata: encodePlainMachineStoredContent({ host: 'studio', platform: 'linux', happyCliVersion: '0.3.0', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' }),
          storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, revokedAt: null, replacedByMachineId: null, managedMachineRef: null,
          installationId, installationPublicKey: Buffer.from(key.ed25519PublicKey).toString('base64'), installationMlDsa65PublicKey: Buffer.from(key.publicKey).toString('base64url'), accessClass: 'full',
          access: { custodian: { accountId: custodian, displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready' } } } };
        throw Object.assign(new AxiosError(`GET ${pathname}`), { response: { status: 404, data: { error: 'not found' } } });
      });
      let refusal: { ok: false; errorCode: string; error: string } | undefined;
      const asked: string[] = [];
      vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
        const { pathname } = new URL(String(url), home);
        const otherSignIn = answerOtherComputerSignIn(String(url), body, config as { headers?: unknown });
        if (otherSignIn) return otherSignIn;
        if (pathname.endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
        // The signed Run delivery also emits a best-effort Machine sign-in notice.
        if (pathname === '/v1/kv' && body?.mutations?.[0]?.key === requesterMachineNoticeKey(machineId)) {
          return { status: 503, data: { error: 'unavailable' } };
        }
        asked.push(pathname);
        const runAction = answerKeptRunAction({ pathname, body, sessionId, hostUp: session.active === true,
          machineOff: computerOff === true, mode: 'plain', signIn, tokenEpoch: 0, custodianAccountId: custodian,
          serverIdentityId, machineId, installationId, key, keptRunResult,
          recordRunResume: () => routed.push({ method: `${sessionId}:${EXECUTION_RUN_ENSURE_ACTION_ID_V1}`, hostUp: session.active }) });
        if (runAction) return runAction;
        if (pathname === '/v1/actions/session.open/execution-authorization') {
          const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
          if (mintRefusal) return { status: 409, data: { error: 'invalid_request', requestId: envelope.requestId, ...mintRefusal } };
          if (computerOff && computerOff !== 'after the start was signed') return { status: 409, data: { error: 'invalid_request', code: 'target_unavailable', requestId: envelope.requestId,
            diagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } };
          return { status: 200, data: { v: 1, token: 'signed-start', installationRecipient: installationRecipientAnswerFixture(key, installationId), binding: { accountId: 'guest', custodianAccountId: 'owner', accountEncryptionMode: 'plain',
            admittedMachineRole: 'use', authentication: { kind: signIn, tokenEpoch: 0 }, serverIdentityId, machineId, installationId, actionId: 'session.open',
            requestId: envelope.requestId, target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } } };
        }
        if (pathname === '/v1/actions/session.open') {
          // A person's own computer is asked without a signed start.
          const signed = ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(body);
          const requestId = signed.success ? signed.data.envelope.requestId : Reflect.get(Object(body), 'requestId');
          // The owner's computer answers once the Session's host has reported; the Home answers for a computer that is off.
          if (!refusal && !computerOff) session.active = true;
          return { status: 200, data: { v: 1, actionId: 'session.open', requestId,
            execution: computerOff ? { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable',
              details: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } } : refusal ?? { ok: true, result: { status: 'opened', sessionId, serverId: serverIdentityId } } } };
        }
        if (pathname === `/v2/sessions/${sessionId}/execution-runs/${runId}/pending`) {
          keptRunInputs.push(body);
          return { status: 200, data: { didWrite: true, terminal: false } };
        }
        if (pathname === `/v2/sessions/${sessionId}/pending`) {
          keptAtHome.push(body);
          return { status: 200, data: { didWrite: true, terminal: false,
            ...(refusal?.errorCode === 'RPC_METHOD_NOT_AVAILABLE' ? {
              pendingActivationAuthorization: { status: 'waiting', requestId: Reflect.get(Object(body), 'localId'), requestedAt: 2 },
            } : {}) } };
        }
        throw Object.assign(new AxiosError(`POST ${pathname}`), { response: { status: 404, data: { error: 'not found' } } });
      });
      vi.stubGlobal('fetch', async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } }));
      const routed: unknown[] = [];
      const answerCall = (event: string, payload: unknown) => {
        if (event !== 'rpc-call') return { ok: true };
        const method = String(Reflect.get(Object(payload), 'method'));
        // The Home turns a direct call to somebody else's computer away. Nothing answers for a person's own computer that is off.
        if (method.startsWith(`${machineId}:`)) return custodian === 'guest'
          ? { ok: false, error: 'RPC method not available', errorCode: 'RPC_METHOD_NOT_AVAILABLE' } : { ok: false, error: 'Forbidden', errorCode: 'RPC_FORBIDDEN' };
        routed.push({ method, hostUp: session.active });
        return { ok: false, error: 'test_host_answered', errorCode: 'test_host_answered' };
      };
      network.connect = () => createApiSessionSocketStub({ emitWithAck: answerCall, emit: (event, [payload, reply]) => {
        if (typeof reply === 'function') reply(answerCall(event, payload));
      } });
      const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
        serverId: configuration.activeServerId, serverIdentityId, serverApiUrl: home,
        // This person lets their Agent resume a Run without asking.
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'execution.run.ensure': ['agent'] } }),
          getAccountSettings: () => accountSettingsParse({}) } });
      const person = { surface: 'cli', authority: 'present_user' } as const;
      const work = [
        ['execution.run.start', { sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, instructions: 'Look',
          permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response' }],
        [EXECUTION_RUN_ENSURE_ACTION_ID_V1, { sessionId, runId, resume: true }],
      ] as const;
      // Ended by itself, and stopped by this person.
      const hold = buildSessionStopHoldV1({ rawSession: { id: sessionId }, stopIntent: 'explicit_stop', executionAuthority: 'present_user',
        requestId: 'person-stop', requestedAtMs: 1 });
      if (hold.kind !== 'hold') throw new Error('Expected this person\'s own Stop');
      if (signIn === 'account') {
        const recovery = { v: 2, kind: 'recover_execution_run' } as const;
        const followUp = { sessionId, localId: 'run-follow-up', message: 'One more thing', reply: 'none',
          recipient: { kind: 'execution_run', runId } } as const;
        keptRunResult = ExecutionRunGetResponseSchema.parse({ run: {
          ...keptRun.run, status: 'succeeded', runClass: 'bounded', ioMode: 'request_response',
          lifecycle: { v: 1, state: 'recoverable_with_input' },
        } });
        const ordinary = await executor.execute('session.message.send', followUp, person);
        expect.soft(ordinary).toMatchObject({ ok: true, result: { status: 'rejected',
          failureCause: { errorCode: 'execution_run_input_required' } } });
        expect.soft(keptRunInputs).toEqual([]);
        expect.soft(session.active).toBe(false);

        const recovered = await executor.execute('session.message.send', { ...followUp, requestedAction: recovery }, person);
        expect.soft(recovered, JSON.stringify(recovered)).toMatchObject({ ok: true, result: { status: 'accepted', localId: followUp.localId } });
        expect.soft(keptRunInputs).toEqual([expect.objectContaining({ localId: followUp.localId, requestedAction: recovery })]);

        const stoppedWithoutCheckpoint = ExecutionRunGetResponseSchema.parse({ run: projectExecutionRunPublicState(keptRunState) });
        for (const [run, errorCode] of [[keptRun, 'execution_run_resume_required'],
          [stoppedWithoutCheckpoint, 'execution_run_not_running']] as const) {
          keptRunResult = run;
          Object.assign(session, { active: false, metadata: JSON.stringify({ ...metadata, sessionExplicitStopV1: hold.stop }) });
          asked.length = 0;
          const send = await executor.execute('session.message.send', { sessionId, message: 'One more thing', reply: 'none',
            recipient: { kind: 'execution_run', runId } }, person);
          expect.soft(send).toMatchObject({ ok: true, result: { status: 'rejected', failureCause: { errorCode } } });
          expect.soft(asked).toEqual(keptRunReadPaths);
          const explicitlyRecovering = await executor.execute('session.message.send', { ...followUp, requestedAction: recovery }, person);
          expect.soft(explicitlyRecovering).toMatchObject({ ok: true, result: { status: 'rejected', failureCause: { errorCode } } });
          const ensured = await executor.execute(EXECUTION_RUN_ENSURE_ACTION_ID_V1, { sessionId, runId, resume: true },
            { ...person, actionRequestId: randomUUID() });
          expect.soft(ensured).toMatchObject(run === keptRun ? hostAnswer : { ok: false, errorCode: 'execution_run_not_running' });
          expect.soft(session.active).toBe(run === keptRun);
        }
        keptRunResult = keptRun;
      }
      for (const stopped of [{}, { sessionExplicitStopV1: hold.stop }]) {
        for (const [actionId, input] of work) {
          Object.assign(session, { active: false, metadata: JSON.stringify({ ...metadata, ...stopped }) });
          asked.length = 0; routed.length = 0;
          const answer = await executor.execute(actionId, input, { ...person, actionRequestId: randomUUID() });
          const facts = JSON.stringify({ actionId, stopped, answer, asked });
          const startPaths = ['/v1/actions/session.open/execution-authorization', '/v1/actions/session.open'];
          expect.soft(asked, facts).toEqual(actionId === EXECUTION_RUN_ENSURE_ACTION_ID_V1
            ? [...keptRunReadPaths, keptRunResumeMintPath, ...startPaths, keptRunResumePath] : startPaths);
          expect.soft(routed, facts).toEqual([{ method: `${sessionId}:${actionId}`, hostUp: true }]);
        }
      }
      // With that computer off, the person hears exactly that, at once, whose computer it is or what stopped the Session. Nothing waits or starts.
      computerOff = true;
      const offline = '"studio" is offline. Nothing was started. Try again when it is on.';
      for (const owner of ['owner', 'guest']) {
        custodian = owner;
        for (const stopped of [{}, { sessionExplicitStopV1: hold.stop }]) {
          for (const [actionId, input, code] of [[...work[0], 'execution_run_target_unavailable'], [...work[1], 'machine_offline'],
            ['session.open', { serverId: serverIdentityId, sessionId, intent: 'resume' }, 'machine_offline']] as const) {
            Object.assign(session, { active: false, metadata: JSON.stringify({ ...metadata, ...stopped }) });
            asked.length = 0; routed.length = 0;
            const answer = await executor.execute(actionId, input, { ...person, actionRequestId: randomUUID() });
            const facts = JSON.stringify({ owner, actionId, stopped, answer, asked });
            expect.soft(answer, facts).toMatchObject({ ok: false, errorCode: code, error: offline });
            expect.soft({ hostUp: session.active, waiting: asked.filter(path => path.endsWith('/pending')), routed }, facts)
              .toEqual({ hostUp: false, waiting: [], routed: [] });
          }
        }
      }
      if (signIn === 'account') {
        Object.assign(session, { active: false, metadata: JSON.stringify({ ...metadata, flavor: 'claude' }) });
        const deps = createCliActionDeps({ sessionId: 'cli-global', token, credentials, serverId: configuration.activeServerId,
          serverIdentityId, serverHttpBaseUrl: home });
        expect.soft(await deps.readReviewSessionSetup!({
          sessionId, reviewers: [{ agentTargetKey: 'agent:happier.agent.claude/claude' }],
        }, person)).toMatchObject({ selection: { status: 'unavailable', failureCause: { errorCode: 'machine_offline' } } });
        expect.soft(session.active).toBe(false);
      }
      // Only a message waits there, the same with this person's own Stop. The Home keeps it once and starts the Session with it
      // later, and its sender reads why nothing answers yet. The computer can also go off between the signed start and its delivery.
      for (const [owner, off, stopped] of [['owner', true, {}], ['owner', true, { sessionExplicitStopV1: hold.stop }],
        ['owner', 'after the start was signed', {}], ['guest', true, {}]] as const) {
        custodian = owner; computerOff = off;
        Object.assign(session, { active: false, metadata: JSON.stringify({ ...metadata, ...stopped }) });
        asked.length = 0; keptAtHome.length = 0;
        const sent = await executor.execute('session.message.send', { sessionId, message: 'Later', reply: 'none', localId: 'later' }, person);
        const facts = JSON.stringify({ owner, off, stopped, sent, asked, keptAtHome });
        expect.soft(sent, facts).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'later',
          startFailure: { kind: 'launch_error', code: 'machine_offline', message: '"studio" is offline' } } });
        expect.soft(keptAtHome, facts).toEqual([expect.objectContaining({ localId: 'later' })]);
        const [kept] = keptAtHome;
        expect.soft(Reflect.get(Object(kept), 'resumeWhenAvailable') === true
          || Reflect.get(Object(Reflect.get(Object(kept), 'requestedAction')), 'kind') === 'send_now', facts).toBe(true);
        expect.soft(asked.filter(path => path.includes('/delivery/') || path.endsWith('/discard')), facts).toEqual([]);
        expect.soft(session.active, facts).toBe(false);
      }
      // Any other refusal stays one, also while that computer is off: the Home keeps nothing.
      computerOff = true; custodian = 'owner'; mintRefusal = { code: 'credential_scope_denied' };
      keptAtHome.length = 0;
      const refused = await executor.execute('session.message.send', { sessionId, message: 'Later', reply: 'none', localId: 'refused' }, person);
      expect.soft(refused, JSON.stringify({ refused, keptAtHome })).toMatchObject({ ok: true, result: { status: 'rejected' } });
      expect.soft(keptAtHome).toEqual([]);
      mintRefusal = undefined;
      computerOff = false; custodian = 'owner';
      // The Home has the message before the computer finishes registering its start endpoint.
      Object.assign(session, { active: false, metadata: JSON.stringify({ ...metadata, sessionExplicitStopV1: hold.stop }) });
      refusal = { ok: false, errorCode: 'RPC_METHOD_NOT_AVAILABLE', error: 'RPC method not available' };
      asked.length = 0;
      keptAtHome.length = 0;
      const reconnectSend = await executor.execute('session.message.send', {
        sessionId, message: 'Send during reconnect', reply: 'none', localId: 'reconnect-input',
      }, person);
      expect.soft(reconnectSend).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'reconnect-input' } });
      expect.soft(reconnectSend.ok && reconnectSend.result).not.toHaveProperty('startFailure');
      expect.soft(keptAtHome).toEqual([expect.objectContaining({ localId: 'reconnect-input',
        requestedAction: { v: 1, kind: 'steer_if_active' }, resumeWhenAvailable: true })]);
      expect.soft(asked).toEqual(['/v1/actions/session.open/execution-authorization', `/v2/sessions/${sessionId}/pending`, '/v1/actions/session.open']);
      refusal = undefined;
      // Their Agent can't lift this person's own Stop there: nothing is asked of the Home or of that computer.
      Object.assign(session, { active: false, metadata: JSON.stringify({ ...metadata, sessionExplicitStopV1: hold.stop }) });
      asked.length = 0; routed.length = 0;
      const byAgent = await executor.execute(...work[1], { surface: 'agent', authority: 'account_automation', defaultSessionId: ownSessionId,
        actionCaller: { kind: 'session', sessionId: ownSessionId, starterDepth: 0, turnDepth: 1 },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'yolo' },
        sessionInputSource: { sourceSessionId: ownSessionId, sourceTurnId: 'own-turn', via: 'action' } });
      expect.soft(byAgent, JSON.stringify({ byAgent, asked })).toMatchObject({ ok: false, errorCode: 'held_by_person' });
      expect.soft({ asked, routed }).toEqual({ asked: [], routed: [] });
      // That computer's own refusal reaches the person, and nothing is asked of a Session that isn't there.
      refusal = { ok: false, errorCode: 'agent_signed_out', error: 'Sign in to the Agent on that computer.' };
      Object.assign(session, { active: false, metadata: JSON.stringify(metadata) });
      routed.length = 0;
      expect.soft(await executor.execute(...work[1], { ...person, actionRequestId: randomUUID() })).toMatchObject({ ok: false, errorCode: 'agent_signed_out', error: refusal.error });
      expect.soft(routed).toEqual([]);
    });
  }, 30_000);

it.each([
  ['plain', 'plain', true, false], ['plain', 'plain', false, false],
  ['e2ee', 'e2ee', true, true], ['e2ee', 'e2ee', false, true],
  ['e2ee', 'plain', true, true], ['plain', 'e2ee', true, false], ['e2ee', 'plain', true, false],
] as const)(
  'asks a shared Session and receives a reply when allowed (Account: %s, Session: %s, running: %s, Account key: %s)',
  async (accountMode, mode, running, hasAccountKey) => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-cli-agent-ask-' }, async () => {
      const home = 'https://home.test', serverIdentityId = 'srv_home';
      const ownSessionId = 'cmwiqxdcs00r2mcnz01awx7f8', sessionId = 'cmwiqxdcs00r2mcnz01awx7f9';
      const otherSessionId = 'cmwiqxdcs00r2mcnz01awx7fa';
      const localId = 'agent-ask', turnId = 'accepted-turn', answerId = 'answer-message';
      const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(1) };
      const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest', tokenEpoch: 4,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
      const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: hasAccountKey ? material : null };
      const contentKeyFingerprint = accountMode === 'plain' ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
        createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint);
      // The owner's Session key, sealed to the guest, and shared metadata that names no computer.
      const key = await createResourceDataKey({ suite: 'legacy', purpose: 'session', credentials: { token, encryption: material }, mode });
      const ctx = key.mode === 'e2ee' ? { encryptionKey: key.dataKey, encryptionVariant: 'dataKey' as const } : null;
      const stored = (payload: object) => ctx ? { t: 'encrypted', c: encryptSessionPayload({ ctx, payload }) } : { t: 'plain', v: payload };
      const sharedMetadata = { v: 1, agentPresentation: { agentId: 'codex', modelId: 'session-model' } };
      const session = createSessionRecordFixture({ id: sessionId, active: running, encryptionMode: mode, dataEncryptionKey: key.dataEncryptionKey,
        share: { accessLevel: 'edit', canApprovePermissions: false },
        metadata: ctx ? encryptSessionPayload({ ctx, payload: sharedMetadata }) : JSON.stringify(sharedMetadata) });
      const own = createSessionRecordFixture({ id: ownSessionId, active: true, encryptionMode: 'plain', metadata: JSON.stringify({ machineId: 'guest-machine' }) });
      const inputPath = `/v2/sessions/${sessionId}/messages/by-local-id/${localId}`;
      const returnLocalId = 'agent-ask-later';
      const returnPath = `/v2/sessions/${sessionId}/messages/by-local-id/${returnLocalId}`;
      let returnedProgress: SessionMessageReplyProgressV1 | undefined;
      let originalContent: ReturnType<typeof stored> | undefined;
      const row = (id: string, seq: number, payload: object, messageLocalId: string | null = null) => ({
        id, seq, localId: messageLocalId, createdAt: 1, updatedAt: 1, content: stored(payload) });
      const progress = (disposition = 'observing') => ({ v: 1, mode: 'wait', disposition, acceptedTurnId: turnId,
        outcome: { kind: 'answer', result: { sessionId, messageId: answerId } } });
      const waiting: unknown[] = [], observed: unknown[] = [], unexpected: string[] = [], sourceCalls: unknown[] = [];
      const notFound = (path: string) => Object.assign(new AxiosError(path), { response: { status: 404, data: { error: 'not found' } } });
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const { pathname } = new URL(String(url), home);
        if (pathname === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
        if (pathname === `/v2/sessions/${ownSessionId}`) return { status: 200, data: { session: own } };
        if (pathname === `/v2/sessions/${otherSessionId}`) return { status: 200, data: { session: { ...own, id: otherSessionId } } };
        if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: { mode: accountMode, version: 1, updatedAt: 1,
          signingKeyFingerprint: null, contentKeyFingerprint } };
        if (pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 1 } };
        if (pathname.endsWith('/messages/reply-capability')) return { status: 200, data: { v: 1, protocolVersions: [1] } };
        if (pathname === '/delivery-mutes' || pathname.endsWith('/delivery-mutes')) return { status: 200, data: { scopes: [] } };
        if (pathname === '/v2/machines/guest-machine/session-message-replies/pending') return { status: 200, data: {
          v: 1, entries: [{ requestSessionId: sessionId, requestLocalId: returnLocalId, progress: returnedProgress }], nextAfter: null } };
        if ((pathname === inputPath && waiting.length > 0) || (pathname === returnPath && originalContent)) {
          const message = pathname === returnPath
            ? { ...row('return-input', 1, {}, returnLocalId), content: originalContent }
            : row('input-message', 1, { role: 'user', content: { type: 'text', text: 'Question' } }, localId);
          return { status: 200, data: { message: { ...message, acceptedTurnId: turnId,
            turn: { turnId, status: 'completed', startedAt: 1, updatedAt: 3, terminalAt: 3,
              transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 2, finalAssistantMessageSeq: 2 } } } } };
        }
        if (pathname === `${returnPath}/reply`) return { status: 200, data: { v: 1, status: 'available', progress: returnedProgress } };
        if (pathname === `${inputPath}/reply`) return { status: 200, data: { v: 1, status: 'available', progress: progress() } };
        if (pathname === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { pending: [] } };
        if (pathname === `/v1/sessions/${sessionId}/messages`) return { status: 200, data: { hasMore: false, messages: [
          row(answerId, 2, { role: 'agent', content: { type: 'text', text: 'On Monday' } })] } };
        unexpected.push(`GET ${pathname}`);
        throw notFound(pathname);
      });
      vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        const { pathname } = new URL(String(url), home);
        if (pathname === `/v2/sessions/${sessionId}/pending`) {
          waiting.push(body);
          return { status: 200, data: { didWrite: true, terminal: false } };
        }
        if (pathname === `${inputPath}/reply`) {
          observed.push(body);
          return { status: 200, data: { v: 1, ok: true, progress: progress('inline') } };
        }
        unexpected.push(`POST ${pathname}`);
        throw notFound(pathname);
      });
      vi.stubGlobal('fetch', async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } }));
      network.connect = () => createApiSessionSocketStub({ emitWithAck: () => ({ ok: true }) });
      const executor = createCliActionExecutorFromCredentials({ credentials, serverId: configuration.activeServerId, serverIdentityId, serverApiUrl: home,
        getCurrentTurnWorkDepth: () => 0, pluginActionExecutionOwner: 'current_process',
        machineAdmissionTransport: async () => { throw new Error('No computer is named for this Session'); },
        // The asking Session holds no reply of a Session that isn't its person's own.
        sessionActionRpcTransport: async request => { sourceCalls.push(request); throw new Error('The asking Session holds no such reply'); },
        actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => accountSettingsParse({}) } });
      const agent = { surface: 'agent', authority: 'account_automation', defaultSessionId: ownSessionId,
        actionCaller: { kind: 'session', sessionId: ownSessionId, starterDepth: 0, turnDepth: 0 },
        causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
        sessionInputSource: { sourceSessionId: ownSessionId, sourceTurnId: 'own-turn', via: 'action' } } as const;

      const inputAdmission = buildCausalSessionInputAdmissionV1({
        ...agent.sessionInputSource, causalPermissionAuthority: agent.causalPermissionAuthority,
      });
      // The signed wire is exercised through Home in the cross-Machine Action suite.
      const sendReturn = () => sendSessionMessage({ credentials, idOrPrefix: sessionId, localId: returnLocalId,
        message: 'A later question', wait: false, timeoutMs: 5_000, inputAdmission, replyIntent: { mode: 'return' },
        resolveAuthorizationHeaders: () => ({ authorization: 'test-signed-request' }),
      });
      if (!hasAccountKey && (accountMode === 'e2ee' || mode === 'e2ee')) {
        const result = await sendReturn();
        expect.soft(result).toMatchObject({ ok: false, code: 'encryption_material_unavailable' });
        expect(waiting).toEqual([]);
        return;
      }

      const otherModel = await executor.execute(EXECUTION_RUN_START_ACTION_ID_V1, {
        sessionId, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, instructions: 'Look',
        permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'other-model', providerConnectionId: null },
      }, agent);
      expect(otherModel, JSON.stringify(otherModel)).toMatchObject({ ok: false, errorCode: SESSION_MODEL_CHOICE_BY_OWNER_V1,
        details: { executionRunStart: { runCreation: 'noRunCreated' } } });
      expect({ waiting, sourceCalls }).toEqual({ waiting: [], sourceCalls: [] });

      const later = await executor.execute('session.message.send', { sessionId, message: 'Question', reply: 'return', localId }, agent);
      expect.soft(later, JSON.stringify({ later, unexpected })).toMatchObject({
        ok: true, result: { status: 'rejected', code: 'session_input_unauthorized' },
      });
      expect.soft(waiting).toEqual([]);

      const asked = await executor.execute('session.message.send', { sessionId, message: 'Question', reply: 'wait', localId, timeoutSeconds: 5 }, agent);
      const facts = JSON.stringify({ asked, waiting, observed, sourceCalls, unexpected });
      expect.soft(asked, facts).toMatchObject({ ok: true, result: { status: 'replied', localId, outcome: { kind: 'answer', text: 'On Monday' } } });
      // It goes as its person's own message does: nothing names the asking Session, and only a stopped Session is asked to start.
      expect.soft(waiting, facts).toEqual([expect.objectContaining({ localId, reply: { mode: 'wait' } })]);
      expect.soft(Reflect.get(Object(waiting[0]), 'resumeWhenAvailable'), facts).toBe(running ? undefined : true);
      const { content, ciphertext } = Object(waiting[0]);
      const opened = openSessionStoredContent({ ...(ctx ? { mode: 'e2ee' as const, ctx } : { mode: 'plain' as const, ctx: null }),
        content: content ?? { t: 'encrypted', c: ciphertext } });
      expect.soft(opened, facts).toMatchObject({ content: { text: 'Question' } });
      expect.soft(JSON.stringify(opened)).not.toContain(ownSessionId);
      expect.soft(observed, facts).toEqual([{ kind: 'inline' }]);
      expect.soft(sourceCalls, facts).toEqual([]);

      waiting.length = 0;
      const sent = await sendReturn();
      expect(sent, JSON.stringify({ sent, unexpected })).toMatchObject({ ok: true, localId: returnLocalId });
      expect(waiting).toHaveLength(1);
      const original = Object(waiting[0]);
      const returnReply = SessionMessageReplyAdmissionV1Schema.parse(original.reply);
      expect(returnReply).toEqual({ mode: 'return', sourceSession: agent.sessionInputSource });
      originalContent = original.content ?? { t: 'encrypted', c: original.ciphertext };
      if (!originalContent) throw new Error('Pending did not retain the original input');
      const openedOriginal = openSessionStoredContent({
        ...(ctx ? { mode: 'e2ee' as const, ctx } : { mode: 'plain' as const, ctx: null }), content: originalContent,
      });
      expect(openedOriginal).toMatchObject({ content: { text: 'A later question' } });
      expect(JSON.stringify(openedOriginal)).not.toContain(ownSessionId);

      const completed: SessionMessageReplyProgressV1 = { ...returnReply, v: 1, disposition: 'return_pending', acceptedTurnId: turnId,
        outcome: { kind: 'answer', result: { sessionId, messageId: answerId } } };
      type Recovery = Parameters<typeof recoverSessionMessageRepliesForMachine>[0];
      const deliver = vi.fn<Recovery['machineAdmissionTransport']>(async request => ({ status: 'accepted', localId: request.localId }));
      const acknowledge = vi.fn<Recovery['markReturned']>(async () => ({ v: 1, ok: true,
        progress: { ...completed, disposition: 'returned' } }));
      const wake = vi.fn<NonNullable<Recovery['machineResumeTransport']>>(async () => ({ type: 'success', sessionId: ownSessionId }));
      const recover = () => recoverSessionMessageRepliesForMachine({ credentials, serverId: serverIdentityId, machineId: 'guest-machine',
        signal: new AbortController().signal, isCurrent: async () => true,
        machineAdmissionTransport: deliver, machineResumeTransport: wake, markReturned: acknowledge });
      const expectOnlyNotice = (destinationSessionId: string, name: string) => {
        const requests = deliver.mock.calls.map(([request]) => request);
        expect.soft(requests, name).toEqual([expect.objectContaining({ sessionId: destinationSessionId,
          content: { t: 'plain', v: expect.objectContaining({ meta: expect.objectContaining({ happierInputRequestV1: expect.objectContaining({
            returnedAnswer: expect.objectContaining({ outcome: 'failed', delivery: 'next_turn' }) }) }) }) } })]);
        expect.soft(JSON.stringify(requests), name).not.toContain('On Monday');
        expect.soft(acknowledge, name).toHaveBeenCalledTimes(1);
        deliver.mockClear();
        acknowledge.mockClear();
        wake.mockClear();
      };
      if (hasAccountKey) {
        if (originalContent.t === 'plain') {
          const retainedContent = originalContent;
          const meta = { ...Object(Reflect.get(Object(retainedContent.v), 'meta')) };
          delete meta[PEER_SESSION_RETURN_BINDING_META_KEY];
          originalContent = { t: 'plain', v: { ...Object(retainedContent.v), meta } };
          returnedProgress = completed;
          await recover();
          expectOnlyNotice(ownSessionId, 'Original without a binding');
          originalContent = retainedContent;
        }
        returnedProgress = { ...completed, sourceSession: { ...agent.sessionInputSource, sourceSessionId: otherSessionId } };
        await recover();
        expectOnlyNotice(otherSessionId, 'Different asking Session');
      } else {
        Object.assign(own, { active: false, metadata: JSON.stringify({ machineId: 'guest-machine', path: '/repo',
          claudeSessionId: 'native-source', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
          ...(running ? { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'person-stop', requestedAtMs: 1 } } : {}),
        }) });
      }
      returnedProgress = completed;
      await recover();
      expect(deliver.mock.calls.map(([request]) => request), JSON.stringify({ unexpected })).toEqual([expect.objectContaining({
        sessionId: ownSessionId, requestedAction: { v: 1, kind: 'enqueue' },
        content: { t: 'plain', v: expect.objectContaining({ content: { type: 'text', text: 'On Monday' },
          meta: expect.objectContaining({ happierInputRequestV1: expect.objectContaining({
            returnedAnswer: expect.objectContaining({ delivery: 'next_turn', requestSessionId: sessionId, requestLocalId: returnLocalId }),
          }) }) }) },
      })]);
      expect(acknowledge.mock.calls).toEqual([[{ requestSessionId: sessionId, requestLocalId: returnLocalId,
        returnedInputLocalId: deliver.mock.calls[0]?.[0].localId }]]);
      expect(wake).toHaveBeenCalledTimes(accountMode === 'plain' && !running ? 1 : 0);
    });
  });

it.each([
  ['plain', 'agent', false, 'edit', true], ['plain', 'agent', true, 'edit', true],
  ['plain', 'review', false, 'edit', true], ['plain', 'review', true, 'edit', true],
  ['e2ee', 'agent', false, 'edit', true], ['e2ee', 'agent', true, 'edit', true],
  ['e2ee', 'review', false, 'edit', true], ['e2ee', 'review', true, 'edit', true],
  ['plain', 'agent', true, 'edit', false],
  ['e2ee', 'review', false, 'edit', false],
  ['plain', 'agent', true, 'view', true], ['plain', 'review', false, 'withdrawn', false],
] as const)('reopens a kept Run via the Session (%s, %s, Session active: %s, access: %s, computer binding: %s)', async (mode, intent, active, access, shared = true) => {
  await withConfiguredDaemonTestHome({ prefix: 'happier-cli-shared-run-resume-' }, async ({ homeDir }) => {
    const home = 'https://home.test';
    const serverIdentityId = 'srv_home';
    const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5';
    const machineId = 'owner-machine';
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'guest', tokenEpoch: 0,
      provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
    const accountKeys = tweetnacl.box.keyPair();
    const encryption = mode === 'e2ee'
      ? { type: 'dataKey' as const, publicKey: accountKeys.publicKey, machineKey: accountKeys.secretKey } : null;
    const credentials = { token, credentialProvenance: 'stored_session' as const, encryption };
    const sessionKey = new Uint8Array(32).fill(21);
    const crypto = { encryptionKey: sessionKey, encryptionVariant: 'dataKey' as const };
    const level = access === 'view' ? 'view' : 'edit';
    const sharedMetadata = { v: 1 };
    const session = createCurrentSessionProjectionRecordFixture({
      id: sessionId, active, encryptionMode: mode, metadataLayoutVersion: 1,
      ...(shared ? { computerMachineBinding: { machineId, homeId: serverIdentityId } } : {}),
      metadata: encryption ? encryptSessionPayload({ ctx: crypto, payload: sharedMetadata }) : JSON.stringify(sharedMetadata),
      dataEncryptionKey: encryption ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy',
        dataKey: sessionKey, recipientPublicKey: encryption.publicKey, randomBytes: tweetnacl.randomBytes })) : null,
      effectiveAccess: { v: 1, level, sources: [], capabilities: projectSessionAccessCapabilitiesV1({
        owner: false, grants: [{ accessLevel: level, canApprovePermissions: false }],
      }) },
    });
    const outsideSession: string[] = [];
    const missing = (pathname: string) => Object.assign(new AxiosError(pathname), { response: { status: 404, data: {} } });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const { pathname } = new URL(String(url), home);
      if (pathname === `/v2/sessions/${sessionId}` && access !== 'withdrawn') {
        return { status: 200, data: { session } };
      }
      if (pathname === `/v2/sessions/${sessionId}`) return { status: 404, data: { error: 'Session not found' } };
      if ((pathname === '/v2/sessions' || pathname === '/v2/sessions/archived')) return { status: 200, data: { sessions: [], nextCursor: null } };
      if (pathname === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { pending: [] } };
      if (pathname === '/v1/account/encryption/currentness') return createAccountEncryptionCurrentnessRequestFixture(credentials)();
      if (pathname === '/v2/account/settings') return { status: 200, data: { content: null, version: 1 } };
      if (pathname.startsWith('/v1/machines')) outsideSession.push(pathname);
      throw missing(pathname);
    });
    const wakes: unknown[] = [];
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const { pathname } = new URL(String(url), home);
      if (pathname.endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
      if (pathname === `/v2/sessions/${sessionId}/pending` && access === 'edit') {
        wakes.push(body);
        session.active = true;
        return { status: 200, data: { didWrite: true, terminal: false } };
      }
      if (pathname.startsWith('/v1/actions/')) outsideSession.push(pathname);
      throw missing(pathname);
    });
    vi.stubGlobal('fetch', async () => Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId } } }));

    const bridge = new ExecutionRunHostBridge({ cwd: homeDir, parentProvider: 'claude', sendAcp: async () => {} });
    const run = { ...keptRunState, intent, sessionId, admittedAccountId: 'owner', resumeHandle: {
      kind: 'provider_session.v1' as const, backendTarget: readBackendTargetRefV2(keptRunState.backendTarget),
      providerSessionId: 'kept-provider-session',
    } };
    // Retained storage and the provider are the boundaries of this routing test.
    vi.spyOn(bridge, 'getForRequest').mockImplementation(async (id, scope) => id === runId && scope === sessionId ? run : null);
    const ensure = vi.spyOn(bridge, 'ensure').mockResolvedValue({ ok: true });
    const rpc = new RpcHandlerManager({ scopeKind: 'session', scopePrefix: sessionId, localMachineId: machineId,
      encryptionMode: mode, ...crypto, logger: () => {} });
    const dispatcher = createExecutionRunRpcActionExecutor({ manager: bridge,
      context: { cwd: homeDir, sessionId, runtimeAccountId: 'owner', readHomeServerIdentityId: () => serverIdentityId },
      isExecutionRunsEnabled: () => true, policy: resolveExecutionRunPolicy({}),
    });
    registerExecutionRunActionRpcHandlers(rpc, { executor: dispatcher, defaultSessionId: sessionId, runtimeAccountId: 'owner' });
    const answerCall = async (event: string, payload: unknown) => {
      if (event !== 'rpc-call') return { ok: true };
      const packet = payload as Parameters<typeof rpc.handleRequest>[0];
      if (packet.method !== `${sessionId}:${SESSION_RPC_METHODS.EXECUTION_RUN_ENSURE}`) {
        outsideSession.push(packet.method);
        return { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Forbidden' };
      }
      if (access !== 'edit') return { ok: false, errorCode: 'RPC_FORBIDDEN', error: 'Forbidden' };
      expect(session.active).toBe(true);
      return { ok: true, result: await rpc.handleRequest({ ...packet, callerAuthority: 'present_user',
        authorization: { kind: 'session.write', sessionId } }, undefined, 'authenticated_home_socket') };
    };
    network.connect = () => createApiSessionSocketStub({ emitWithAck: answerCall, emit: (event, [payload, reply]) => {
      if (typeof reply === 'function') void answerCall(event, payload).then(reply);
    } });
    const executor = createCliActionExecutorFromCredentials({ credentials, externalActionClient: true,
      serverId: configuration.activeServerId, serverIdentityId, serverApiUrl: home,
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }),
        getAccountSettings: () => accountSettingsParse({}) } });
    const answer = await executor.execute(EXECUTION_RUN_ENSURE_ACTION_ID_V1, { sessionId, runId, resume: true },
      { surface: 'cli', authority: 'present_user', actionRequestId: randomUUID() });
    if (access === 'edit') {
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(ensure).toHaveBeenCalledWith(runId, expect.objectContaining({ admittedRun: run, resume: true }));
      expect(wakes).toHaveLength(active ? 0 : 1);
    } else {
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: false, errorCode: access === 'view' ? 'RPC_FORBIDDEN' : 'session_not_found' });
      expect(ensure).not.toHaveBeenCalled();
      expect(wakes).toHaveLength(0);
    }
    expect(outsideSession).toEqual([]);
  });
});
