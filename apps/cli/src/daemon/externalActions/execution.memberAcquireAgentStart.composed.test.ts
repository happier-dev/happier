import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { installationRecipientAnswerFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import axios from 'axios';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import nacl from 'tweetnacl';
import { AUTHORING_MEMORY_ROUTE_V1 } from '@happier-dev/protocol/account/authoringMemory';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { encodeRequesterCredentials, readSettings, updateSettings } from '@/persistence';
import { logger } from '@/ui/logger';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { prepareSessionCreationTarget } from '@/session/creation/prepareSessionCreationTarget';
import type { SessionSpawnDirectTargetTransport } from '@/session/actions/cliActionDeps/types';
import { beforeEach, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  ExternalActionExecutionAuthorizationRequestV1Schema,
  ExternalActionExecutionAuthorizationV1Schema,
  ExternalActionDaemonDispatchRequestSchema,
  ExternalActionRequestEnvelopeSchema,
  EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  parseExternalActionDaemonDispatchResult,
  parseExternalActionDaemonDispatchResultV1,
  projectExternalActionApprovalDecisionAdmissionV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionHttpError';
import { ACTION_API_SERVER_ORIGIN } from '@happier-dev/protocol/rpc';
import { SessionLookupByTagsRequestV2Schema, V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { buildCommittedLaunchMetadata } from '@/agent/runtime/createSessionMetadata';
import { buildSessionMetadataEnvelopeCreateFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createSessionNotificationContextFixture } from '@/testkit/backends/sessionFixtures';
import { APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  PROFILE_RECORD_READ_ROUTE_V1, PROFILE_ROWS_ROUTE_V1, ProfileRecordV1Schema, ProfileRowReadRequestV1Schema,
  ProfileRowReadWithTransferV1Schema, ProfileRowsListResponseV1Schema,
} from '@happier-dev/protocol/profiles/profileRecordSchemaV1';
import { PROFILE_TRANSFER_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { ApprovalExecutionV2Schema, ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { resolveApprovalExecutor } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { SocketRpcRequestPayload } from '@happier-dev/protocol/rpc/socket';
import { applyPermissionModeIntentSessionMetadata } from '@happier-dev/agents/session/state/metadataWriters';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { artifactListResponse, artifactReadResponse } from '@/testkit/http/artifactHome';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { createReceivingControllerDaemon } from '@/daemon/testkit/receivingControllerDaemon.testkit';
import { readInstallationIdentityIfExistsSync } from '@/daemon/identity/store';
import { createDaemonManagedMachineActionAdapter } from '@/daemon/startup/managedMachineActionAdapter';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
import { readBundledPluginAvailabilityHttpFixture } from '@/plugins/testkit/bundledPluginAvailabilityHttpFixture';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { OpenProjectInputV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { executeExternalAction } from './executeExternalAction';
import { createConnectedAccountPurposeBindingOwner } from '@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner';
import { createConnectedAccountRequestAuthSubjectRegistry } from '@/daemon/connectedServices/requestAuth/ConnectedAccountRequestAuthSubjectRegistry';
import { createManagedProviderOperationAuthority } from '@/daemon/connectedServices/purposeBindings/managedProviderOperationAuthority';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { fixture as nativeFixture, pendingEnrollmentGuestRoleSource, roleResult } from '@/plugins/runtime/invocation/actions/managedCustody.testkit';
import { ManagedAcceptedV1Schema, ManagedControllerReportV1Schema, ManagedControllerSubmitInputV1Schema, ManagedGetOutputV1Schema, ManagedInstallationCapabilityRequestV1Schema,
  MANAGED_MACHINE_SIGN_IN_OCCURRENCE_ENTITY_PREFIX_V1, MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1, ManagedGetInputV1Schema, ManagedMachineSignInOccurrenceV1Schema,
  ManagedInstallationServerOriginV1Schema, managedMachineActionEndpointPathV1, readManagedInstallationPurposeV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { ManagedMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ACTION_OPERATION_RPC_METHODS_V2, ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { executeRequesterActionOperationV1 } from '@happier-dev/protocol/actions/operations/requesterReadV1';
import { ManagedConfigurationFactsV1Schema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { projectManagedMachinePresetForRecipientV1, replaceManagedMachinePresetLaunchNameV1, sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { createCliPayloadFixture } from '../../../../../packages/cli-common/src/systemTasks/testkit/createCliPayloadFixture';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const boundary = vi.hoisted(() => ({
  control: null as Parameters<typeof startDaemonControlServer>[0] | null,
  /** Home's Machine RPC relay toward the owner's controller; null leaves sockets real. */
  relay: null as ((packet: unknown) => Promise<unknown>) | null,
  /** Open Home sockets by their sign-in, so Home can tell an Account that something changed. */
  sockets: new Set<Readonly<{ token: unknown; receive(event: string, value: unknown): void }>>(),
}));
// The private OS listener and Home HTTP are the boundaries. Agent dispatch, the
// installed Session Account executor, its daemon executor and approval signer stay real.
vi.mock('@/daemon/controlServer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/daemon/controlServer')>()),
  startDaemonControlServer: async (
    input: Parameters<typeof startDaemonControlServer>[0],
  ) => {
    // The member's daemon starts first; a receiving controller daemon must not replace its listener.
    boundary.control ??= input;
    return { port: 43129, stop: async () => {} };
  },
}));

// Home's Socket.IO endpoint is the boundary between the member's source daemon
// and the owner's controller daemon. While a case installs a relay, a user-scoped
// socket's CALL is handed to it; the client's RPC framing above stays real.
vi.mock('socket.io-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('socket.io-client')>();
  const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/rpc/socket');
  const { createSocketIoManagerStub } = await import('@/testkit/backends/apiSessionSocketHarness');
  const relaySocket = (relay: (packet: unknown) => Promise<unknown>, token: unknown) => {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const home = { token, receive: (event: string, value: unknown) => { for (const fn of listeners.get(event) ?? []) fn(value); } };
    const socket = {
      io: createSocketIoManagerStub(),
      connected: false,
      connect: () => { socket.connected = true; boundary.sockets.add(home); for (const fn of listeners.get('connect') ?? []) fn(); return socket; },
      on: (event: string, fn: (...args: unknown[]) => void) => {
        const current = listeners.get(event) ?? new Set(); current.add(fn); listeners.set(event, current); return socket; },
      once: (event: string, fn: (...args: unknown[]) => void) => socket.on(event, fn),
      off: (event: string, fn?: (...args: unknown[]) => void) => {
        if (fn) listeners.get(event)?.delete(fn); else listeners.delete(event); return socket; },
      removeAllListeners: () => { listeners.clear(); return socket; },
      disconnect: () => { socket.connected = false; boundary.sockets.delete(home); return socket; },
      close: () => socket.disconnect(),
      emit: (event: string, packet: unknown, ack?: (value: unknown) => void) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return socket;
        void relay(packet).then(result => ack?.({ ok: true, result }),
          (error: unknown) => ack?.({ ok: false, error: String(error) }));
        return socket;
      },
      emitWithAck: (event: string, packet: unknown) => new Promise<unknown>(resolve => socket.emit(event, packet, resolve)),
    };
    return socket;
  };
  const readSocketToken = (args: readonly unknown[]) => {
    const auth = (args.find(arg => typeof arg === 'object' && arg !== null && 'auth' in arg) as { auth?: unknown } | undefined)?.auth;
    return typeof auth === 'object' && auth !== null && 'token' in auth ? auth.token : undefined;
  };
  return { ...actual, io: (...args: Parameters<typeof actual.io>) => boundary.relay
    ? relaySocket(boundary.relay, readSocketToken(args)) as unknown as ReturnType<typeof actual.io> : actual.io(...args) };
});

// The calling Session's own runner is a separate process reached over the
// Session socket; it answers the applied Agent selection of the calling turn.
vi.mock('@/session/transport/rpc/sessionRpc', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/session/transport/rpc/sessionRpc')>();
  const { SESSION_RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
  const { resolveBackendTargetFromSessionMetadata } = await import('@/session/backendTargets/resolveBackendTargetFromSessionMetadata');
  return { ...original, callSessionRpc: async (params: Parameters<typeof original.callSessionRpc>[0]) => {
    const method = params.method.slice(params.method.indexOf(':') + 1);
    if (method !== SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1) return await original.callSessionRpc(params);
    const raw = Reflect.get(params, 'rawSession') as { metadata?: unknown } | undefined;
    const metadata = typeof raw?.metadata === 'string' ? JSON.parse(raw.metadata) as Record<string, unknown> : null;
    const backendTarget = resolveBackendTargetFromSessionMetadata(metadata);
    const turnId = (params.request as { turnId: string }).turnId;
    return { sessionId: params.sessionId, turnId, selection: backendTarget
      ? { status: 'applied', backendTarget, modelId: null, connectedServices: null } : { status: 'unavailable' } };
  } };
});

const homeId = 'srv_member_acquire_agent_start';
const homeUrl = 'https://member-home.test';
const sessionHomeUrl = 'https://session-home.test';
const controllerServerId = 'controller-session-home';
const guestServerId = 'guest-session-home';
const OWNER_MACHINE_ID = 'owner-machine';

function accountToken(sub: string) {
  return `e30.${Buffer.from(JSON.stringify({ sub, tokenEpoch: 0,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
}

/** The Account a Home request authenticates as, read from its bearer token. */
function readRequestAccount(config: unknown): string | null {
  const header = (config as { headers?: Record<string, unknown> } | undefined)?.headers?.Authorization;
  const token = typeof header === 'string' ? header.replace(/^Bearer /, '') : '';
  try { return (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { sub?: string }).sub ?? null; }
  catch { return null; }
}

interface TerminalPairingHome {
  ask(publicKey: string): Promise<unknown>;
  own(computer: Readonly<{ homeId: string; managedId: string }>): Promise<void>;
  respond(body: unknown, headers: Record<string, string>): Promise<{ status: number; data: unknown }>;
  close(): Promise<void>;
}
/** Home's real pairing routes, where a member's own computer answers a guest's sign-in. */
async function openTerminalPairingHome(memberChoice: 'full' | 'restricted'): Promise<TerminalPairingHome> {
  const modulePath = '../../../../../apps/server/sources/testkit/terminalPairingHome.testkit.ts';
  const owner = await import(modulePath) as { createTerminalPairingHome(memberChoice: 'full' | 'restricted'): Promise<TerminalPairingHome> };
  const home = await owner.createTerminalPairingHome(memberChoice);
  onTestFinished(async () => { await home.close(); });
  return home;
}

type AcquireCase = Readonly<{
  /** Where the Team preset's controller runs. */
  controller: 'member machine' | 'owner machine';
  /** Whether the acquire input names the controller or leaves it to the preset. */
  namesController: boolean;
  /** An Agent start stamps the root; without it the acquire is an ordinary unstamped Session Action. */
  agentStart?: false;
  /** The member's own Action policy for an Agent's acquire. */
  memberPolicy: 'ask' | 'allow' | 'off' | 'ask-for-computer' | 'allow-start';
  /** The member no longer holds a grant on the owner's controller Machine. */
  controllerGrant?: 'revoked';
  /** A Team preset whose owner delegated acquisition: the member holds no grant on its controller Machine. */
  delegated?: true;
  /** Home's acquire routing refuses this member (for example, the delegation was withdrawn). */
  routingRefused?: true;
  guestEnrollment?: true;
  /** Home's notice of the waiting sign-in names another computer than the one it made for this start. */
  noticeForAnotherComputer?: true;
  /** Exercise the requester daemon’s operation read and automatic pairing. */
  automaticSignIn?: true;
  /** This Home publishes no connection for the sign-in, so the question stays open. */
  unansweredSignIn?: true;
  /** The member chose Restricted for their own computers: Home lets no daemon answer for them. */
  memberChoseRestricted?: true;
  guestPairingLifetimeMs?: number;
  /** The member's Session runs on a Machine another person holds custody of, as a Use guest. */
  sessionHost?: 'custodian machine';
  /** Start under the same installed Session dispatcher using an Account-private Preset. */
  startPreset?: 'requester-preset' | 'custodian-preset';
  startApprovalProfileId?: null;
  /** Start under the same dispatcher with the member's own cloud preset, which no computer manages. */
  homeMadePreset?: true;
  /** Ask only for a computer from that cloud preset, without a Session. */
  homeMadeComputer?: true;
  /** Start under the same dispatcher with the owner's delegated Team preset. */
  teamPresetStart?: true;
  /** The Team preset's new computer is made and joined, so the start goes on there. */
  computerJoins?: true;
  /** What the Home's record of the member's answer says by the time the new computer reads it. */
  approvalAtNewComputer?: (approval: Record<string, unknown>) => Record<string, unknown>;
  /** The member's Ask for new computers stands in the calling Session's approval profile, not in their settings. */
  asksInProfile?: true;
  /** Start under the same dispatcher in a new folder of the owner's computer or the member's own, with or without a copy of a folder on the member's computer. */
  newFolderStart?: { on: 'owner machine' | 'member machine'; copy: boolean };
  /** The Preset isn't delegated: the member starts it by their own access to its computer. */
  byOwnAccess?: true;
  /** Home finds the controller's computer without a connection when it relays. */
  controllerOffline?: true;
  /** Whose message caused this turn: the member's when absent, a guest's, or a visitor's without an Account. */
  turnOf?: 'guest' | 'visitor';
  sessionHomeUrl?: string;
}>;

// A Session agent's managed acquire with agentStart on the member's installed
// daemon. With the owner's controller on another Machine, the member's source
// daemon reaches the owner's real controller daemon through Home's Machine RPC relay.
let delegatedGuests = 0;
async function runMemberAcquire(acquire: AcquireCase) {
  const pairingHome = acquire.automaticSignIn && !acquire.unansweredSignIn
    ? await openTerminalPairingHome(acquire.memberChoseRestricted ? 'restricted' : 'full') : null;
  const managedId = `delegated-guest-${++delegatedGuests}`;
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    boundary.control = null;
    boundary.relay = null;
    boundary.sockets.clear();
    resetServerFeaturesClientForTests();
  });
  const credentials = {
    token: accountToken('requester'),
    encryption: null,
    credentialProvenance: 'stored_session' as const,
  };
  const ownerCredentials = { token: accountToken('owner'), encryption: null };
  const actionId = acquire.startPreset || acquire.homeMadePreset || acquire.teamPresetStart || acquire.newFolderStart ? SESSION_SPAWN_NEW_ACTION_ID_V1 : 'machines.managed.acquire';
  if (acquire.guestEnrollment) {
    const payload = await createCliPayloadFixture();
    vi.stubEnv('HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT', payload.payloadRoot);
    onTestFinished(async () => {
      vi.unstubAllEnvs();
      await payload.cleanup();
    });
  }
  const policyFor = (policy: 'ask' | 'allow' | 'off' | 'ask-for-computer' | 'allow-start') => normalizeActionsSettingsV1(policy === 'ask-for-computer'
    ? { v: 1, actions: acquire.asksInProfile ? {} : { 'machines.managed.acquire': { approvalRequiredSurfaces: ['agent'] } },
      approvalWaivedSurfaces: { [actionId]: ['agent'] } } : policy === 'off'
    ? { v: 1, actions: { [actionId]: { disabledSurfaces: ['agent'] } } } : policy === 'ask'
    ? { v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } }
    : { v: 1, actions: {}, approvalWaivedSurfaces: { [actionId]: ['agent'],
      ...(policy === 'allow' ? { 'machines.managed.acquire': ['agent' as const] } : {}) } });
  // The owner waives Agent acquires on its own Account, so an Ask at its
  // controller can only come from the member's policy.
  const ownerSettings = { actionsSettingsV1: policyFor('allow') };
  let titleUpdates: 'disabled' | 'initial' = 'disabled';
  let presetRevision = 1;
  const transferControl = { status: 'present' as const, revision: 1, content: { t: 'plain' as const, v: {
    v: 1 as const, phase: 'active' as const, sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [],
  } } };
  const profileRowForAccount = (account: string | null | undefined) => {
    const id = account === 'requester' ? 'requester-preset' : 'custodian-preset';
    const record = ProfileRecordV1Schema.parse({ v: 1, id, enabled: true, definition: { kind: 'inline', profile: {
      v: SESSION_PRESET_BODY_VERSION, id, name: id, createdAt: 1, updatedAt: 1,
      startsAs: { kind: 'role', roleId: 'assistant' },
      toolCalls: 'hidden', codingPromptBehaviorOverrides: { sessionTitleUpdates: titleUpdates },
    } }, secretBindings: {} });
    return { id, revision: presetRevision, content: { t: 'plain' as const, v: record } };
  };
  let committedChild: ReturnType<typeof V2SessionByIdResponseSchema.parse>['session'] | undefined;
  const spawned: { request: Parameters<SessionSpawnDirectTargetTransport['spawnedSession']['spawn']>[0]; accountId?: string }[] = [];
  const spawnTransport: SessionSpawnDirectTargetTransport = {
    machineId: 'machine',
    prepare: (request, options) => prepareSessionCreationTarget({ request, signal: options?.signal }),
    spawnedSession: {
      // The installed Action executor builds the native launch. Only the runner process is substituted.
      spawn: async (request, options) => {
        spawned.push({ request, accountId: options?.localActionContext?.runtimeAccountId });
        // The process boundary reports a native birth. Publish its real owner
        // metadata through Home so the client can authenticate the created row.
        const id = 'guest-preset-child';
        const metadata = { ...buildCommittedLaunchMetadata({ options: request, directory: request.directory }),
          ...(request.sessionCreationCorrespondence ? { sessionCreationCorrespondenceV1: request.sessionCreationCorrespondence } : {}) };
        const fields = buildSessionMetadataEnvelopeCreateFields({
          credentials, metadata, agentState: null, accountEncryptionMode: 'plain', storedContentMode: 'plain',
          writePolicy: admitAccountWritePolicy({ mode: 'plain' }),
        });
        committedChild = V2SessionByIdResponseSchema.parse({ session: {
          ...createSessionNotificationContextFixture(id),
          // Home gives a new layout-one Session metadata version zero.
          encryptionMode: 'plain', metadataLayoutVersion: fields.metadataLayoutVersion, metadataVersion: 0,
          metadata: fields.sharedMetadata.ciphertext, ownerMetadata: fields.ownerMetadata, agentState: fields.agentState,
          displayProjectionV1: fields.displayProjectionV1,
        } }).session;
        return { type: 'success', sessionId: id,
          sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
      },
      resolveSpawnSessionByNonce: async () => ({ status: 'not_found' }),
    },
  };
  const h = await createInstalledProjectAgentDaemonFixture(
    () => boundary.control,
    undefined,
    true,
    acquire.delegated ? delegatedComputePlugin(acquire.guestEnrollment, acquire.guestPairingLifetimeMs).plugin : undefined,
    undefined,
    {
      // A Use guest's Session on another person's Machine runs on that custodian's
      // daemon, which holds its own sign-in beside the requester's custody.
      ...(acquire.sessionHost === 'custodian machine' ? {
        credentials: { token: accountToken('custodian'), encryption: null },
        externalActionAccountId: 'custodian',
        machineAccess: { custodianAccountId: 'custodian', role: 'use' as const },
      } : {
        ordinaryAccountSession: true,
        credentials,
        externalActionAccountId: 'requester',
        machineAccess: { custodianAccountId: 'requester', role: 'manage' as const },
      }),
      accountActionCredentials: credentials,
      requesterCredentials: credentials,
      ...(acquire.startPreset || acquire.homeMadePreset || acquire.teamPresetStart || acquire.newFolderStart ? { resolveSessionSpawnDirectTargetTransport: () => spawnTransport } : {}),
      ...(acquire.homeMadePreset || acquire.homeMadeComputer ? { managedProviderOperationAuthority: createControllerProviderAuthority() } : {}),
      // The calling Session's own Agent is installed on the new computer too.
      ...(acquire.computerJoins ? { additionalPluginIds: ['happier.agent.codex'] } : {}),
      homeServerIdentityId: homeId,
      ...(acquire.sessionHomeUrl ? { serverUrl: acquire.sessionHomeUrl } : {}),
      accountSettings: { actionsSettingsV1: policyFor(acquire.memberPolicy) },
      resolveServerFeaturesSnapshot: () => ({
        status: 'ready',
        features: FeaturesResponseSchema.parse({
          features: {},
          capabilities: {},
        }),
      }),
      resolveCurrentMachineExecutionOriginContext: async () => ({
        serverIdentityId: homeId,
        machineId: 'machine',
      }),
    },
  );
  // A live Session reaches the private dispatcher through its runner's published
  // authority. The daemon's tracked record of it is what Session-caller currentness reads.
  const authority = await publishAgentRuntimeDaemonServiceAuthority({ happyHomeDir: h.f.directory,
    publicReleaseRing: configuration.publicReleaseRing,
    path: await createAgentRuntimeDaemonServiceAuthorityPath({ happyHomeDir: h.f.directory,
      publicReleaseRing: configuration.publicReleaseRing }),
    sessionId: h.sessionId, runner: h.runner, retainedAgent: h.retainedAgent, httpPort: 43129 });
  Object.assign(h.tracked, { agentRuntimeDaemonServiceAuthorityFilePath: authority.path,
    agentRuntimeDaemonServiceCapabilityHash: authority.capabilityDigest });
  // One process holds one Installation identity, so the owner's controller row names it too.
  const controller = acquire.controller === 'owner machine'
    ? { machineId: OWNER_MACHINE_ID, installationId: h.f.installation.installationId }
    : { machineId: 'machine', installationId: h.f.installation.installationId };
  const homeWrite = vi.mocked(axios.post).getMockImplementation();
  const homeRead = vi.mocked(axios.get).getMockImplementation();
  if (!homeWrite || !homeRead)
    throw new Error('Missing Home transport boundary');
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const input = args[0];
    const url = new URL(
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    if (
      url.pathname === '/v1/features/authenticated' ||
      url.pathname === '/v1/features'
    )
      return Response.json(
        FeaturesResponseSchema.parse({
          features: {},
          ...(acquire.automaticSignIn && !acquire.unansweredSignIn && url.pathname === '/v1/features/authenticated' ? { homeConnectionDescriptor: {
            v: 1, homeServerIdentityId: homeId, canonicalServerUrl: sessionHomeUrl, revision: 1,
            endpoints: [{ kind: 'https', url: sessionHomeUrl }],
          } } : {}),
          capabilities: { serverIdentity: { serverIdentityId: homeId },
            // Home's guest CLI source, which the owner's controller reads before acquiring.
            ...(acquire.delegated ? { guestCli: { source: acquire.guestEnrollment ? 'home-payload' : 'public-release', line: '0.3', channel: 'stable' } } : {}) },
        }),
      );
    return await homeFetch(...args);
  });
  const paths: string[] = [];
  /** Roots the member's daemon handed to Home's admitted-root relay. */
  const guestStarts: unknown[] = [];
  const enrollmentReads: unknown[] = [];
  const homeRelayed: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>[] = [];
  const homeRelayResults: unknown[] = [];
  /** The owner's controller steps on Home's managed row, and its native reports. */
  const controllerSteps: string[] = [];
  const controllerReports: unknown[] = [];
  const requesterOccurrences: unknown[] = [];
  /** Guest-installation answers Home forwarded to the owner's controller, with the Account that sent each. */
  const installationAnswers: unknown[] = [];
  /** Pairing approvals Home received, with the Account that sent each. */
  const pairingApprovals: string[] = [];
  /** Everything the owner's controller process received from the member's side. */
  const controllerReceived: unknown[] = [];
  const delegatedPresetContent = sealManagedMachinePresetContentV1({ presetId: 'team-preset', mode: 'plain', content: { v: 1, name: 'Guest',
    launch: { provider: { pluginId: 'acme.project-launch', localId: delegatedComputePlugin().provisionerId },
      schemaVersion: 1, name: 'guest', choices: {} } } });
  const joinedContent = { ...delegatedPresetContent, content: replaceManagedMachinePresetLaunchNameV1({ presetId: 'team-preset', mode: 'plain',
    content: delegatedPresetContent.content, launchName: 'guest',
    reviewedFacts: ManagedConfigurationFactsV1Schema.parse({ launch: { provider: { pluginId: 'acme.project-launch',
      localId: delegatedComputePlugin().provisionerId }, schemaVersion: 1, name: 'guest', choices: {} }, optionStatus: 'current', prerequisites: [],
    billing: { location: 'cloud', stoppedBilling: 'unknown' }, retentionCapabilities: { supportedIntents: ['delete'] },
    retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false }),
    nativeResult: { kind: 'bound', resource: { contributionRef: { pluginId: 'acme.project-launch', localId: delegatedComputePlugin().provisionerId },
      schemaVersion: 1, value: { id: 'vm-1' } } } })! };
  const homeMadeContent = { content: delegatedPresetContent.content, recipients: [] };
  const homeMadeProvider = { pluginId: 'acme.project-launch', localId: delegatedComputePlugin().provisionerId };
  const boundHomeMadeContent = { recipients: [], content: { t: 'plain' as const, v: { v: 1,
    name: 'Guest', launch: { provider: homeMadeProvider, schemaVersion: 1, name: 'guest', choices: {} },
    nativeResult: { kind: 'bound', resource: { contributionRef: homeMadeProvider, schemaVersion: 1, value: { id: 'vm-1' }, origin: 'created' } } } } };
  const homeMade = { id: 'team-preset', homeId, revision: 1, owner: { kind: 'account' as const, accountId: 'requester' },
    contentEncryptionMode: 'plain' as const, retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: false, ...homeMadeContent };
  let managed: ReturnType<typeof ManagedMachineV1Schema.parse> | undefined;
  let retainedPresetContent: ReturnType<typeof sealManagedMachinePresetContentV1>['content'] | undefined;
  let receiverManager: Awaited<ReturnType<typeof createReceivingControllerDaemon>>['manager'] | undefined;
  /** The new computer, which belongs to the person who started. */
  let guestManager: typeof receiverManager;
  let controllerMachine: Awaited<ReturnType<typeof createReceivingControllerDaemon>>['machine'] | undefined;
  /** Each Home request with the Account it authenticated as. */
  const homeRequests: string[] = [];
  const mints: ReturnType<
    typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse
  >[] = [];
  /** Approval Artifacts by id, with the Account whose Home stored them. */
  const artifacts = new Map<string, Record<string, unknown> & { id: string }>();
  /** Each computer keeps its own saved Home. The daemons here share one folder, so it holds the one of the computer that works. */
  const savedHome = (id: string) => ({ id, name: 'Team Home', serverUrl: sessionHomeUrl, webappUrl: sessionHomeUrl,
    createdAt: 1, updatedAt: 1, lastUsedAt: 1, homeConnectionDescriptorAuthority: 'exact' as const, homeConnectionDescriptor: { v: 1 as const,
      homeServerIdentityId: homeId, canonicalServerUrl: sessionHomeUrl, revision: 1, endpoints: [{ kind: 'https' as const, url: sessionHomeUrl }] } });
  /** Home signs the new computer's start from the start it continues, and relays it there. */
  const startOnNewComputer = async (sent: unknown) => {
    guestStarts.push(sent);
    const changeApproval = acquire.approvalAtNewComputer;
    if (changeApproval) for (const artifact of artifacts.values()) {
      if (artifact.ownerAccountId !== 'requester' || artifact.id === 'asks-for-computers') continue;
      const open = (value: unknown) => JSON.parse(Buffer.from(String(value), 'base64').toString('utf8'));
      const store = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
      const body = open(artifact.body), header = open(artifact.header);
      const changed = changeApproval(JSON.parse(body.v.body));
      Object.assign(artifact, { body: store({ ...body, v: { ...body.v, body: JSON.stringify(changed) } }),
        header: store({ ...header, v: { ...header.v, ...buildApprovalRequestArtifactHeaderV1(ApprovalRequestV2Schema.parse(changed)) } }) });
    }
    const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(JSON.stringify(sent)));
    const root = mints.at(-1);
    const receivingManager = guestManager;
    if (!receivingManager || !root || !body.managedContinuation) return { status: 503, data: { error: 'unavailable' } };
    const authentication = { kind: 'terminal' as const, tokenEpoch: 0 };
    const dispatch = ExternalActionDaemonDispatchRequestSchema.parse(JSON.parse(JSON.stringify({
      actionId, envelope: body.envelope, placement: { machineId: 'guest', target: body.envelope.target },
      principal: { accountId: 'requester', authority: 'account_automation', authentication, sessionActionOrigin: root.sessionActionOrigin },
      executionAuthorization: { v: 1, token: 'guest-start-root', installationRecipient: installationRecipientAnswerFixture(h.f.installation, controller.installationId), binding: {
        accountId: 'requester', custodianAccountId: 'requester', serverIdentityId: homeId, authentication, accountEncryptionMode: 'plain',
        machineId: 'guest', installationId: controller.installationId, admittedMachineRole: 'manage', actionId,
        requestId: body.envelope.requestId, target: body.envelope.target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(body.envelope),
        sessionActionOrigin: root.sessionActionOrigin, sessionActionSource: root.sessionActionSource,
        // A Home-made computer has no managing computer to name.
        managedContinuation: { ...body.managedContinuation, ...(acquire.computerJoins ? { controller } : {}),
          acquireRequestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(root.envelope) } } } })));
    const { servers } = await readSettings();
    if (acquire.computerJoins) await updateSettings(settings => ({ ...settings, servers: { [guestServerId]: savedHome(guestServerId) } }));
    const guestHome = { serverId: acquire.computerJoins ? guestServerId : controllerServerId, serverApiUrl: sessionHomeUrl };
    const result = await runWithServerHttpBaseUrl(guestHome, async () => {
      // The simulated receiving daemon starts with its own Home’s Settings open.
      await ensureCliActionPolicySettings(credentials, guestHome.serverApiUrl);
      return await receivingManager.handleRequest({ method: `guest:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
        params: dispatch, authorization: ACTION_API_SERVER_ORIGIN, callerAuthority: 'account_automation',
        ...(root.sessionActionOrigin ? { sessionActionOrigin: root.sessionActionOrigin } : {}),
        machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester', machineId: 'guest',
          installationId: controller.installationId, role: 'manage', encryptionMode: 'plain' } }, undefined, 'authenticated_home_socket');
    }).finally(() => updateSettings(settings => ({ ...settings, servers })));
    homeRelayResults.push(result);
    const parsed = parseExternalActionDaemonDispatchResult(result);
    return parsed?.kind === 'response' ? { status: 200, data: JSON.parse(parsed.prepared.body) }
      : { status: 503, data: { error: 'unavailable' } };
  };
  if (acquire.asksInProfile) {
    const profile = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: 'Asks for computers',
      actions: { 'machines.managed.acquire': { approvalRequiredSurfaces: ['agent' as const] } } } };
    artifacts.set('asks-for-computers', { id: 'asks-for-computers', ownerAccountId: 'requester', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
      kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent(buildApprovalProfileArtifactHeaderV1(profile)),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(profile) }) });
  }
  onTestFailed(() => console.error('Member acquire boundary outcomes', JSON.stringify({ homeRequests,
    origins: mints.map(mint => mint.sessionActionOrigin), artifacts: [...artifacts.keys()] })));
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    const account = readRequestAccount(args[1]);
    paths.push(`GET ${path}`);
    homeRequests.push(`${account} GET ${path}`);
    if ((acquire.startPreset || acquire.homeMadePreset || acquire.computerJoins) && path === '/v2/sessions/guest-preset-child') {
      return account === 'requester' && committedChild
        ? { status: 200, data: { session: committedChild } }
        : { status: 404, data: { error: 'not_found' } };
    }
    if (acquire.startPreset) {
      if (path === PROFILE_TRANSFER_ROUTE_V1) return { status: 200, data: transferControl };
      if (path === `${AUTHORING_MEMORY_ROUTE_V1}/lastUsedProfile`) return { status: 200, data: { status: 'absent' } };
      if (path === `${PROFILE_ROWS_ROUTE_V1}/reference-guard`) return { status: 200, data: { status: 'ready', revision: 1 } };
      if (path === PROFILE_ROWS_ROUTE_V1) {
        return { status: 200, data: ProfileRowsListResponseV1Schema.parse({ status: 'listed',
          rows: [profileRowForAccount(account)], nextCursor: null,
          complete: true, diagnostics: [], referenceGuardRevision: 1, transferControl }) };
      }
    }
    // The sign-ins that wait for this Account, as Home lists them from its last reports.
    if (path === MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1) {
      const latest = new Map(requesterOccurrences.map(value => ManagedMachineSignInOccurrenceV1Schema.parse(value)).map(item => [item.taskId, item]));
      return { status: 200, data: { occurrences: [...latest.values()].filter(item => item.requesterAccountId === account && item.state === 'pending')
        .map(item => ({ ...item, ...(acquire.noticeForAnotherComputer ? { managedId: 'another-guest' } : {}) })) } };
    }
    // The test Asks are the only Artifacts, each in its Account.
    if (path === '/v1/artifacts')
      return { status: 200, data: artifactListResponse(String(args[0]),
        [...artifacts.values()].filter(artifact => artifact.ownerAccountId === account)) };
    // Neither Account has Action automations; Home answers its empty index.
    if (path === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1)
      return { status: 200, data: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
    // Home returns the person authenticated by each enrolled daemon's bearer.
    if (path === '/v1/account/profile' && (account === 'owner' || account === 'custodian'))
      return { status: 200, data: { id: account } };
    if (path === '/v2/account/settings' && account === 'owner')
      return { status: 200, data: { content: { t: 'plain', v: ownerSettings }, version: 0 } };
    // The live calling Session records the permission mode its turn runs under,
    // through the same metadata writer its runner uses.
    if (path === `/v2/sessions/${h.sessionId}`) {
      // The preset's owner can't open the member's Session.
      if (account === 'owner') throw Object.assign(new axios.AxiosError('Request failed with status code 404', 'ERR_BAD_REQUEST'),
        { response: { status: 404, data: { error: 'Session not found' } } });
      const read = await homeRead(...args);
      const session = read.data.session;
      return { ...read, data: { ...read.data, session: { ...session, metadata: JSON.stringify(
        { ...applyPermissionModeIntentSessionMetadata(JSON.parse(session.metadata), { permissionMode: 'default', updatedAt: 1 }),
          ...(acquire.asksInProfile ? { approvalProfileId: 'asks-for-computers' } : {}) }) } } };
    }
    // Without a grant, Home's exact Machine read answers as for any Machine the actor cannot see.
    if (path === `/v1/machines/${OWNER_MACHINE_ID}` && (acquire.controllerGrant === 'revoked' || acquire.delegated)
      // The owner's own computer reads itself.
      && !(acquire.teamPresetStart && readRequestAccount(args[1]) === 'owner'))
      throw Object.assign(new axios.AxiosError('Request failed with status code 404', 'ERR_BAD_REQUEST'),
        { response: { status: 404, data: { error: 'Machine not found' } } });
    if (acquire.newFolderStart && path === `/v1/machines/${OWNER_MACHINE_ID}/access`) {
      const custodian = { accountId: 'owner', displayName: 'Owner' };
      return { status: 200, data: { machineId: OWNER_MACHINE_ID, custodian, canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', effectiveAccessClass: 'full' } } };
    }
    // The owner's controller Machine, which the member reaches through its Team grant.
    if (path === `/v1/machines/${OWNER_MACHINE_ID}`) {
      const read = await homeRead(String(args[0]).replace(path, '/v1/machines/machine'), ...args.slice(1));
      // Home publishes the controller Installation's key; the source seals the requester's context to it.
      return { ...read, data: { machine: { ...read.data.machine, id: OWNER_MACHINE_ID,
        ...(acquire.newFolderStart ? { active: true, revokedAt: null, replacedByMachineId: null, access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'use', resourceMode: 'plain', accessState: 'ready', effectiveAccessClass: 'full' } } : {}),
        ...installationRecipientAnswerFixture(h.f.installation, controller.installationId),
        installationPublicKey: Buffer.from(h.f.installation.publicKey, 'base64url').toString('base64') } } };
    }
    if (path.startsWith('/v1/artifacts/')) {
      const artifact = artifacts.get(path.slice('/v1/artifacts/'.length));
      return artifact && artifact.ownerAccountId === account
        ? { status: 200, data: artifact }
        : { status: 404, data: { error: 'not_found' } };
    }
    return await homeRead(...args);
  });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    const account = readRequestAccount(args[2]);
    paths.push(`POST ${path}`);
    homeRequests.push(`${account} POST ${path}`);
    if (acquire.startPreset && path === PROFILE_RECORD_READ_ROUTE_V1) {
      const request = ProfileRowReadRequestV1Schema.parse(args[1]);
      expect(request).toEqual({ id: acquire.startPreset, includeTransferControl: true });
      const { id, revision, content } = profileRowForAccount(account);
      return { status: 200, data: ProfileRowReadWithTransferV1Schema.parse({
        row: request.id === id ? { status: 'present', revision, content } : { status: 'absent' },
        transferControl,
      }) };
    }
    if (acquire.startPreset && path === '/v2/sessions/lookup-by-tags') {
      const lookup = SessionLookupByTagsRequestV2Schema.parse(args[1]);
      if (account !== 'requester') return { status: 403, data: { error: 'access_denied' } };
      return { status: 200, data: lookup.matchExternalIdentity ? { sessions: [], externalIdentities: [] } : { sessions: [] } };
    }
    // The Agent target's plugin availability is a Home read.
    const availability = readBundledPluginAvailabilityHttpFixture(path, args[1]);
    if (availability !== undefined) return { status: 200, data: availability };
    if (path === '/v1/artifacts/read') return artifactReadResponse(args[1], artifactId => {
      const artifact = artifacts.get(artifactId);
      return artifact && artifact.ownerAccountId === account ? artifact : null;
    });
    const artifactId = path.startsWith('/v1/artifacts/') ? path.slice('/v1/artifacts/'.length) : null;
    if (path === '/v1/artifacts' || (artifactId && artifacts.has(artifactId))) {
      const mutation = readCarrierMutation(args[1]);
      const id = artifactId ?? mutation.id;
      if (typeof id !== 'string') throw new Error('Artifact write must identify its row');
      const previous = artifactId ? artifacts.get(artifactId) : undefined;
      const version = Number(previous?.bodyVersion ?? 0) + 1;
      const artifact = {
        ...previous,
        ...mutation,
        id,
        ownerAccountId: previous?.ownerAccountId ?? account,
        access: 'owner',
        publicAudience: 'none',
        encryptionMode: 'plain',
        headerVersion: version,
        bodyVersion: version,
        seq: version,
        createdAt: 1,
        updatedAt: version,
      };
      artifacts.set(id, artifact);
      return {
        status: 200,
        data: {
          id: artifact.id,
          success: true,
          headerVersion: version,
          bodyVersion: version,
        },
      };
    }
    // The receiving controller's Home Machine admission check.
    if (path === `/v1/machines/${OWNER_MACHINE_ID}/admission/verify`)
      return { status: 200, data: { v: 1, ok: true } };
    // The Home makes the computer: the admit answers at once, the row says when it's ready.
    if (acquire.homeMadePreset || acquire.homeMadeComputer) {
      const row = (ready: boolean) => ManagedMachineV1Schema.parse({ id: 'home-made', homeId, custodianAccountId: 'requester',
        preset: { id: 'team-preset', revision: 1, contentEncryptionMode: 'plain' }, creationState: 'active', desired: 'start',
        desiredWhen: 'now', intentRevision: 0, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
        ...(ready ? { allocation: 'bound', enrolledMachineId: 'guest', homeCreation: {} } : { allocation: 'unsubmitted', homeCreation: { pending: true } }) });
      if (path === '/v1/machines/presets/get') return { status: 200, data: { kind: 'found', preset: homeMade } };
      if (path === '/v1/machines/managed/controller/admit') return { status: 200, data: { machine: row(false), presetContent: homeMadeContent, replayed: false } };
      if (path === managedMachineActionEndpointPathV1('machines.managed.get')) return { status: 200, data: ManagedGetOutputV1Schema.parse({ machine: row(true),
        presetContent: projectManagedMachinePresetForRecipientV1({ ...boundHomeMadeContent, recipientAccountId: 'requester' }) }) };
      if (path === '/v1/machines/managed/controller/context') {
        enrollmentReads.push(args[1]);
        return { status: 200, data: { machine: row(true), requestId: mints.at(-1)?.envelope.requestId, presetContent: homeMadeContent,
          enrollmentInstallation: { machineId: 'guest', ...installationRecipientAnswerFixture(h.f.installation, controller.installationId) } } };
      }
      if (path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
      if (path === '/v1/actions/session.spawn_new') return await startOnNewComputer(args[1]);
    }
    // The Team preset names its controller Machine.
    if ((acquire.computerJoins || acquire.newFolderStart) && path === '/v2/sessions/lookup-by-tags') return { status: 200, data: { sessions: [] } };
    if (acquire.computerJoins && path === managedMachineActionEndpointPathV1('machines.managed.get')) return { status: 200, data: ManagedGetOutputV1Schema.parse({
      machine: managed, presetContent: projectManagedMachinePresetForRecipientV1({ ...joinedContent, recipientAccountId: 'requester' }) }) };
    if (path === '/v1/machines/presets/get')
      return { status: 200, data: { kind: 'found', preset: { id: 'team-preset', homeId, revision: 1,
        owner: acquire.delegated ? { kind: 'team', teamId: 'team' } : { kind: 'account', accountId: 'requester' },
        ...(acquire.delegated ? { teamAcquireDelegated: true } : {}), contentEncryptionMode: 'plain', recipients: [],
        content: { t: 'plain', v: { v: 1, name: 'Guest', launch: { provider: acquire.delegated
          ? { pluginId: 'acme.project-launch', localId: delegatedComputePlugin().provisionerId } : { pluginId: 'acme.compute', localId: 'vm' },
          schemaVersion: 1, name: 'guest', choices: {} } } },
        controller } } };
    // Home's acquire routing admits the member for the preset's exact controller,
    // with the controller's public installation key and custodian (no Machine grant).
    if (path === MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1)
      return { status: 200, data: acquire.routingRefused ? { kind: 'refused', code: 'permission_denied' }
        : { kind: 'resolved', controller, controllerAccess: { custodian: { accountId: 'owner' },
          installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(h.f.installation) } } };
    // The requester's own Account read of the guest row it enrolls.
    if (acquire.automaticSignIn && managed && account === 'requester' && path === managedMachineActionEndpointPathV1('machines.managed.get')) {
      const read = ManagedGetInputV1Schema.parse(args[1]);
      // Home finds the computer it made for a request only by that request.
      if ('creationRequestId' in read ? read.creationRequestId !== mints.at(-1)?.envelope.requestId : read.managedId !== managed.id)
        return { status: 404, data: { code: 'managed_not_found' } };
      const presetContent = projectManagedMachinePresetForRecipientV1({ content: retainedPresetContent ?? delegatedPresetContent.content,
        recipients: delegatedPresetContent.recipients, recipientAccountId: account });
      return { status: 200, data: ManagedGetOutputV1Schema.parse({ machine: managed, presetContent }) };
    }
    // Home's pairing response: the approving Account's own sign-in seals the guest's credential.
    if (path === '/v1/auth/response') {
      const home = pairingHome!;
      await home.own({ homeId, managedId });
      await home.ask((args[1] as { publicKey: string }).publicKey);
      const reply = await home.respond(args[1], args[2]?.headers as Record<string, string>);
      if (reply.status >= 400) throw Object.assign(new Error(`Request failed with status code ${reply.status}`), { response: reply });
      pairingApprovals.push(String(account));
      return { status: 200, data: { success: true } };
    }
    // Home's managed-row routes the owner's controller reaches after it opens the relayed root.
    if (acquire.delegated && path.startsWith('/v1/machines/managed/controller/')) {
      const step = path.slice('/v1/machines/managed/controller/'.length);
      // A creation that an earlier case left running still reports; that is not this case's computer.
      const named = args[1] && typeof args[1] === 'object' && 'managedId' in args[1] ? args[1].managedId : managedId;
      if (named !== managedId) return { status: 404, data: { code: 'managed_not_found' } };
      controllerSteps.push(`${account} ${step}`);
      managed ??= ManagedMachineV1Schema.parse({ id: managedId, homeId, custodianAccountId: 'owner',
        ...(acquire.guestEnrollment || acquire.computerJoins ? { enrollmentAccountId: 'requester' } : {}),
        preset: { id: 'team-preset', revision: 1, contentEncryptionMode: 'plain' }, controller,
        ...(acquire.computerJoins ? { allocation: 'bound', enrolledMachineId: 'guest' } : { allocation: 'unsubmitted' }),
        creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 0,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
      if (acquire.computerJoins && step === 'admit') return { status: 200, data: { machine: managed, presetContent: joinedContent, replayed: true } };
      if (acquire.computerJoins && step === 'context') return { status: 200, data: { machine: managed, requestId: mints.at(-1)?.envelope.requestId,
        presetContent: joinedContent, enrollmentInstallation: { machineId: 'guest', ...installationRecipientAnswerFixture(h.f.installation, controller.installationId) } } };
      if (step === 'admit') return { status: 200, data: { machine: managed, presetContent: delegatedPresetContent, replayed: false } };
      if (step === 'current') return { status: 200, data: { machine: managed } };
      if (step === 'enrollment-context') return { status: 200, data: { machine: managed } };
      if (step === 'context') return { status: 200, data: { machine: managed, requestId: mints.at(-1)?.envelope.requestId,
        presetContent: retainedPresetContent ? { ...delegatedPresetContent, content: retainedPresetContent } : delegatedPresetContent } };
      if (step === 'submit') {
        ManagedControllerSubmitInputV1Schema.parse(args[1]);
        managed = ManagedMachineV1Schema.parse({ ...managed, allocation: 'may-exist' });
        return { status: 200, data: { machine: managed, submitted: true } };
      }
      if (step === 'report') {
        if (typeof args[1] === 'object' && args[1] && 'signInOccurrence' in args[1]) {
          requesterOccurrences.push({ ...args[1].signInOccurrence as Record<string, unknown>,
            homeId: managed.homeId, managedId: managed.id, requesterAccountId: managed.enrollmentAccountId });
          // Home tells the person's own open connections that a sign-in changed.
          for (const socket of boundary.sockets) if (socket.token === credentials.token) socket.receive('update', { id: `sign-in-${requesterOccurrences.length}`,
            seq: requesterOccurrences.length, createdAt: 1, body: { t: 'account-change', changeKinds: ['account'],
              entityIds: [`${MANAGED_MACHINE_SIGN_IN_OCCURRENCE_ENTITY_PREFIX_V1}${requesterOccurrences.length}`] } });
          return { status: 200, data: { observed: true } };
        }
        const report = ManagedControllerReportV1Schema.parse(args[1]);
        controllerReports.push(report);
        if (acquire.guestEnrollment) {
          if ('presetContent' in report) retainedPresetContent = report.presetContent;
          managed = ManagedMachineV1Schema.parse({ ...managed, allocation: 'bound' });
        }
        return { status: 200, data: { machine: managed } };
      }
    }
    // Home's admitted-root relay: the member's HTTP body arrives as JSON, and Home
    // forwards its closed dispatch frame to the owner's Machine socket with the
    // Action API server origin (externalActionDispatcher.ts), as Home delivers it.
    if (path === '/v1/actions/machines.managed.acquire' || acquire.teamPresetStart && path === '/v1/actions/session.spawn_new') {
      const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(JSON.stringify(args[1])));
      if (body.managedContinuation) return await startOnNewComputer(args[1]);
      homeRelayed.push(body);
      if (acquire.controllerOffline) {
        const refused = projectExternalActionHttpError('target_unavailable', body.envelope.requestId, undefined, undefined, undefined,
          { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' });
        return { status: refused.statusCode, data: refused.payload };
      }
      const authorization = body.executionAuthorization;
      if (!receiverManager || !authorization) return { status: 503, data: { error: 'unavailable' } };
      const dispatch = ExternalActionDaemonDispatchRequestSchema.parse(JSON.parse(JSON.stringify({
        actionId, envelope: body.envelope, executionAuthorization: authorization,
        principal: { accountId: 'requester', authority: 'account_automation', authentication: { kind: 'terminal', tokenEpoch: 0 } },
        placement: { machineId: OWNER_MACHINE_ID, target: body.envelope.target } })));
      controllerReceived.push(dispatch);
      const result = await receiverManager.handleRequest({ method: `${OWNER_MACHINE_ID}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
        params: dispatch, authorization: ACTION_API_SERVER_ORIGIN,
        // Home's public managed admission for the admitted member (its delegation fact stays server-side).
        machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner', machineId: OWNER_MACHINE_ID,
          installationId: controller.installationId, role: 'manage', encryptionMode: 'plain' } }, undefined, 'authenticated_home_socket');
      homeRelayResults.push(result);
      const parsed = parseExternalActionDaemonDispatchResult(result);
      return parsed?.kind === 'response' ? { status: 200, data: JSON.parse(parsed.prepared.body) }
        : { status: 503, data: { error: 'unavailable' } };
    }
    if (path.endsWith('/execution-authorization/verify'))
      return { status: 200, data: { ok: true } };
    // Home's requester operation carrier: it mints a root for the member's read or Stop of their own
    // operation on the owner's controller and relays the sealed request to that Machine.
    const operationActionId = acquire.automaticSignIn
      ? (['action.operations.get', 'action.operations.cancel'] as const).find(id => path.startsWith(`/v1/actions/${id}`)) : undefined;
    if (operationActionId && path.endsWith('/execution-authorization')) {
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(JSON.stringify(args[1])));
      return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'member-operation-read',
        installationRecipient: installationRecipientAnswerFixture(h.f.installation, controller.installationId),
        binding: { accountId: 'requester', custodianAccountId: 'owner', serverIdentityId: homeId,
          authentication: { kind: 'terminal', tokenEpoch: 0 }, accountEncryptionMode: 'plain', machineId: request.machineId,
          installationId: controller.installationId, requesterOperationRead: true, actionId: operationActionId,
          requestId: request.envelope.requestId, target: request.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope) } }) };
    }
    if (operationActionId) {
      const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(JSON.parse(JSON.stringify(args[1])));
      if (!receiverManager || !body.executionAuthorization) return { status: 503, data: { error: 'unavailable' } };
      const dispatch = ExternalActionDaemonDispatchRequestSchema.parse(JSON.parse(JSON.stringify({
        actionId: operationActionId, envelope: body.envelope, executionAuthorization: body.executionAuthorization,
        principal: { accountId: 'requester', authority: 'account_automation', authentication: { kind: 'terminal', tokenEpoch: 0 } },
        placement: { machineId: OWNER_MACHINE_ID, target: body.envelope.target } })));
      controllerReceived.push(dispatch);
      const result = await receiverManager.handleRequest({ method: `${OWNER_MACHINE_ID}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
        params: dispatch, authorization: ACTION_API_SERVER_ORIGIN,
        machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner', machineId: OWNER_MACHINE_ID,
          installationId: controller.installationId, role: 'manage', encryptionMode: 'plain' } }, undefined, 'authenticated_home_socket');
      const parsed = parseExternalActionDaemonDispatchResult(result);
      return parsed?.kind === 'response' ? { status: 200, data: JSON.parse(parsed.prepared.body) }
        : { status: 503, data: { error: 'unavailable' } };
    }
    // The Agent also reads how its request for a computer went.
    const signedActionId = acquire.homeMadeComputer && path.startsWith('/v1/actions/action.operations.get/') ? 'action.operations.get' as const : actionId;
    if (path !== `/v1/actions/${signedActionId}/execution-authorization`)
      return await homeWrite(...args);
    // Home signs the origin the source host sends; this boundary echoes it into the root.
    const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(
      args[1],
    );
    mints.push(request);
    return {
      status: 200,
      data: ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1,
        token: 'member-acquire-root',
        installationRecipient: installationRecipientAnswerFixture(h.f.installation, controller.installationId), binding: {
          accountId: 'requester',
          // Home binds the receiver the request names.
          custodianAccountId: request.machineId === 'machine'
            ? acquire.sessionHost === 'custodian machine' ? 'custodian' : 'requester' : 'owner',
          serverIdentityId: homeId,
          authentication: { kind: 'terminal', tokenEpoch: 0 },
          accountEncryptionMode: 'plain',
          machineId: request.machineId,
          installationId: controller.installationId,
          admittedMachineRole: request.machineId === 'machine' && acquire.sessionHost === 'custodian machine' ? 'use' : 'manage',
          actionId: signedActionId,
          requestId: request.envelope.requestId,
          target: request.envelope.target,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(
            request.envelope,
          ),
          ...(request.sessionActionOrigin ? { sessionActionOrigin: request.sessionActionOrigin } : {}),
          ...(request.sessionActionSource ? { sessionActionSource: request.sessionActionSource } : {}),
          // Home signs the preset owner's reviewed delegation; callers cannot supply it.
          ...(acquire.delegated ? { managedAcquireDelegation: true } : {}),
          ...(request.envelope.sessionSpawnAdmission?.managedPresetAcquisition ? { sessionPresetAcquisition: {
            ...request.envelope.sessionSpawnAdmission.managedPresetAcquisition, admission: acquire.teamPresetStart ? { delegated: !acquire.byOwnAccess,
              preset: { id: 'team-preset', homeId, revision: 1, owner: { kind: 'team', teamId: 'team' }, teamAcquireDelegated: !acquire.byOwnAccess,
                contentEncryptionMode: 'plain', controller }, presetContent: delegatedPresetContent } : { delegated: false,
              preset: (({ content: _content, recipients: _recipients, ...preset }) => preset)(homeMade), presetContent: homeMadeContent } } } : {}),
          // Home finds no access of this member to the computer the Preset runs on.
          ...(acquire.teamPresetStart && !acquire.byOwnAccess && request.machineId === OWNER_MACHINE_ID ? { restrictedTarget: true } : {}),
        },
      }),
    };
  });
  // The Home rows are the storage boundary. Seed the current empty library so
  // Role admission does not require unrelated legacy history migration.
  for (const key of PromptLibraryCatalogKeyV1Schema.options) h.f.mutatePromptLibraryRow(key, {
    expectedRevision: 'absent', sourceSettingsVersion: 0, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) },
  });
  await runWithServerHttpBaseUrl(homeUrl, () =>
    ensureCliActionPolicySettings(credentials, homeUrl),
  );
  // The owner's controller daemon runs on its own Machine and answers Home's relay.
  const relayed: SocketRpcRequestPayload[] = [];
  const delivered: unknown[] = [];
  /** What Home had seen when each CALL reached the controller. */
  const atDelivery: { homeRequests: number; artifacts: number }[] = [];
  if (acquire.controller === 'owner machine') {
    // The start goes on from here, so this daemon has to know its own Home.
    if (acquire.computerJoins) await updateSettings(settings => ({ ...settings,
      servers: { ...settings.servers, [controllerServerId]: savedHome(controllerServerId) } }));
    const receiver: Awaited<ReturnType<typeof createReceivingControllerDaemon>> = await createReceivingControllerDaemon({ machineId: OWNER_MACHINE_ID, custodianAccountId: 'owner',
      credentials: ownerCredentials, serverId: controllerServerId, serverBaseUrl: 'https://session-home.test',
      homeServerIdentityId: homeId, installationId: controller.installationId, happyHomeDir: h.f.directory,
      pluginRuntimeController: h.plugin.controller,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready',
        features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) }),
      // The owner's installed daemon holds its provider authority, as daemon startup supplies it.
      ...(acquire.teamPresetStart || acquire.newFolderStart ? { resolveSessionSpawnDirectTargetTransport: () => ({ ...spawnTransport, machineId: OWNER_MACHINE_ID }) } : {}),
      ...(acquire.delegated ? { managedProviderOperationAuthority: createControllerProviderAuthority() } : {}) });
    receiverManager = receiver.manager;
    controllerMachine = receiver.machine;
    boundary.relay = async packet => {
      const call = packet as SocketRpcRequestPayload;
      const installation = ManagedInstallationCapabilityRequestV1Schema.safeParse(call.params);
      if (acquire.automaticSignIn && installation.success && managed) {
        // Home's managed installation forwarder: it admits the requester's exact purpose on the
        // retained row and stamps it for the custodian controller's socket only.
        const requestId = mints.find(mint => mint.machineId === OWNER_MACHINE_ID)?.envelope.requestId;
        const origin = ManagedInstallationServerOriginV1Schema.parse({ kind: 'machine.managedInstallation.serverOrigin',
          actorAccountId: 'requester', custodianAccountId: 'owner',
          purpose: { ...readManagedInstallationPurposeV1(installation.data.params), requestId } });
        installationAnswers.push(installation.data.params);
        const forwarded = { ...installation.data, params: { ...installation.data.params, requestId } };
        controllerReceived.push(forwarded);
        return await receiver.manager.handleRequest({ method: call.method, params: forwarded, authorization: origin },
          undefined, 'authenticated_home_socket');
      }
      relayed.push(call);
      atDelivery.push({ homeRequests: homeRequests.length, artifacts: artifacts.size });
      const result = await receiver.deliver(call, { actorAccountId: 'requester', role: 'manage' });
      delivered.push(result);
      return result;
    };
  }
  // A new computer runs its own daemon with the sign-in of the person who started.
  if (acquire.homeMadePreset || acquire.computerJoins) guestManager = (await createReceivingControllerDaemon({ machineId: 'guest', custodianAccountId: 'requester',
    credentials, serverId: acquire.computerJoins ? guestServerId : controllerServerId, serverBaseUrl: 'https://session-home.test', homeServerIdentityId: homeId,
    installationId: controller.installationId, happyHomeDir: h.f.directory, pluginRuntimeController: h.plugin.controller,
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) }),
    resolveSessionSpawnDirectTargetTransport: () => ({ ...spawnTransport, machineId: 'guest',
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: {} }) }) })).manager;
  // The Agent's program is there, so nothing is downloaded for it.
  if (acquire.computerJoins) {
    vi.stubEnv('HAPPIER_CODEX_PATH', process.execPath);
    onTestFinished(() => { vi.unstubAllEnvs(); });
  }
  // The daemon listens for Account changes while the computer is being made.
  if (acquire.homeMadePreset || acquire.homeMadeComputer) boundary.relay = async () => { throw new Error('No Machine is called over the relay'); };
  if (acquire.sessionHost === 'custodian machine') {
    // Initialize the Machine connection's own Account observation before dispatching the Action.
    expect(await h.machine.resolveAuthenticatedAccountId(h.signal)).toBe('custodian');
  }
  const homeRequestsBeforeDispatch = homeRequests.length;
  const ownFolder = join(h.f.directory, 'own-notes');
  if (acquire.newFolderStart) {
    await mkdir(ownFolder);
    await writeFile(join(ownFolder, 'notes.md'), 'first version');
    // The computer is online. The checkout owner has its own tests; here it opens the folder and copies it.
    Reflect.set(h.machine, 'socket', createApiSessionSocketStub({ connected: true }));
    const manager: unknown = Reflect.get(h.machine, 'rpcHandlerManager');
    if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine RPC receiver');
    manager.registerHandler(RPC_METHODS.PROJECTS_OPEN, async raw => {
      const request = OpenProjectInputV1Schema.parse(raw);
      const opened = (workspaceId: string, directory: string) => ({ kind: 'opened', directory, setup: 'notRequired',
        workspace: { serverId: request.serverId, workspaceId, machineId: request.machineId, rootPath: directory } });
      if (request.source.kind === 'folder') return { ...opened('own-notes', request.source.path), noRepository: true };
      if (request.source.kind !== 'workspace' || !request.source.checkout || request.materialization.kind !== 'sync') throw new Error('Expected a copy');
      await cp(request.source.checkout.rootPath, request.materialization.targetPath, { recursive: true });
      return opened('copied-notes', request.materialization.targetPath);
    });
  }
  const newFolderTarget = acquire.newFolderStart && { serverId: h.requester.bootstrap.attribution.serverId,
    machineId: acquire.newFolderStart.on === 'owner machine' ? OWNER_MACHINE_ID : 'machine' };
  const outcome = await h.dispatch({
    kind: 'action.execute',
    surface: 'agent',
    actionId,
    // One approval counts once in this process, and its id comes from the request.
    requestId: acquire.computerJoins ? 'request-team-preset' : h.operationBase().requestId,
    toolCallId: 'tool-acquire',
    input: newFolderTarget ? {
      creationKey: 'agent-new-folder-start', executionTarget: newFolderTarget, directory: { kind: 'managed' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } },
      ...(acquire.newFolderStart?.copy ? { sessionPlacement: { kind: 'machine', target: newFolderTarget, projectFiles: { kind: 'copy_once' },
        projectFilesSource: { target: { ...newFolderTarget, machineId: 'machine' }, directory: ownFolder } } } : {}),
    } : acquire.homeMadePreset || acquire.teamPresetStart ? {
      creationKey: acquire.teamPresetStart ? 'agent-team-preset-start' : 'agent-home-made-start', directory: { kind: 'managed' },
      sessionPlacement: { kind: 'preset', homeId, presetId: 'team-preset', projectFiles: { kind: 'none' } },
      ...(acquire.computerJoins ? { connectedServicesAuthIntent: { kind: 'native' } } : {}),
      ...(acquire.teamPresetStart ? {} : { agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } } }),
    } : acquire.startPreset ? {
      creationKey: 'agent-preset-start',
      executionTarget: { serverId: h.requester.bootstrap.attribution.serverId, machineId: 'machine' },
      directory: { kind: 'managed' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'acme.project-launch', localId: 'agent' } },
      profileId: acquire.startPreset,
      ...(acquire.startApprovalProfileId === null ? { approvalProfileId: null } : {}),
    } : {
      selection: { kind: 'preset', homeId, id: 'team-preset', revision: 1 },
      // The preset's controller places the acquire on a Machine, so it needs a Machine root.
      ...(acquire.namesController ? { controller } : {}),
      ...(acquire.agentStart === false ? {} : { agentStart: {
        directory: { kind: 'managed' },
        agentTarget: {
          kind: 'agent',
          identity: { pluginId: 'acme.project-launch', localId: 'agent' },
        },
      } }),
    },
    witness: {
      turnId: 'turn',
      inputId: 'input',
      userMessageSeq: 1,
      userMessageSeqs: [1],
      workDepth: 0,
      agentStartCaller: {
        kind: 'session',
        sessionId: h.sessionId,
        starterDepth: 0,
        turnDepth: 0,
      },
      callerPermissionMode: 'default',
      ...(acquire.turnOf ? { actionRequestAttributionV1: { requestRef: 'turn', persona: { serverId: homeId, sessionId: h.sessionId }, origin: null,
        requester: acquire.turnOf === 'guest' ? { serverId: homeId, accountId: 'guest' } : null } } : {}),
      ...(acquire.turnOf === 'visitor' ? { causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default',
        sourceAuthority: { kind: 'mediatedExternal', mediatorPluginId: 'example.channels', sourceRef: 'source', sourceRevisionOrEpoch: '1',
          admittedPermissionCeiling: 'default', remoteApprovalMaxScope: 'off' } } } : {}),
    },
  });
  const approvals = (accountId: string) => [...artifacts.values()].filter(artifact => artifact.ownerAccountId === accountId && artifact.id !== 'asks-for-computers');
  const readApproval = async (artifactId: unknown) => ApprovalRequestV2Schema.parse(await createCliApprovalsArtifactStore({
    credentials, serverHttpBaseUrl: homeUrl }).approvalsGet({ artifactId: String(artifactId) }));
  /** Home requests the controller's handling of the first delivered CALL caused. */
  const controllerRequests = () => homeRequests.slice(atDelivery[0]?.homeRequests ?? homeRequests.length);
  /** The member approves an Ask through its own daemon's ingress, as Home delivers the decision. */
  const approve = async (artifactId: unknown) => {
    const owner = h.daemon.externalActionIngressOwner;
    if (!owner) throw new Error('Missing member external Action ingress');
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const decideInput = { artifactId: String(artifactId), decision: 'approve', serverIdentityId: homeId };
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: 'decide-acquire', target, input: decideInput });
    return await executeExternalAction({ ...owner, actionId: 'approval.request.decide', envelope,
      executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'decide-root', installationRecipient: installationRecipientAnswerFixture(h.f.installation, h.f.installation.installationId), binding: {
        accountId: 'requester', custodianAccountId: 'requester', serverIdentityId: homeId,
        authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
        machineId: 'machine', installationId: h.f.installation.installationId, admittedMachineRole: 'manage',
        actionId: 'approval.request.decide', requestId: envelope.requestId, target,
        approvalDecisionAdmission: projectExternalActionApprovalDecisionAdmissionV1(decideInput),
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } }),
      principal: { accountId: 'requester', authority: 'present_user', authentication: { kind: 'account', tokenEpoch: 0 } },
      currentMachineId: 'machine', currentAccountId: 'requester', currentInstallationId: h.f.installation.installationId,
      verifyExecutionAuthorization: async () => true, signal: h.signal });
  };
  const decideGuestPreset = async (artifactId: string, accountId: 'requester' | 'custodian') => {
    const owner = h.daemon.externalActionIngressOwner;
    if (!owner) throw new Error('Missing installed Action ingress');
    const target = { kind: 'machine' as const, machineId: 'machine' };
    const input = { artifactId, decision: 'approve', serverIdentityId: homeId };
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: `decide-preset:${accountId}`, target, input });
    const authentication = { kind: 'account' as const, tokenEpoch: 0 };
    const role = accountId === 'requester' ? 'use' : 'manage';
    const installationId = h.f.installation.installationId;
    const actionId = APPROVAL_REQUEST_DECIDE_ACTION_ID_V1;
    const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: `decide-root:${accountId}`, installationRecipient: installationRecipientAnswerFixture(h.f.installation, installationId), binding: {
      accountId, custodianAccountId: 'custodian', serverIdentityId: homeId,
      authentication, accountEncryptionMode: 'plain', machineId: target.machineId, installationId, admittedMachineRole: role,
      actionId, requestId: envelope.requestId, target,
      approvalDecisionAdmission: projectExternalActionApprovalDecisionAdmissionV1(input),
      requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
    } });
    const executionAuthorization = accountId === 'requester'
      ? sealExternalActionRequesterAccountContextV1({ authorization: root, purpose: { kind: 'external_action' },
        credentials: await encodeRequesterCredentials(credentials), accountProofKeys: resolveAccountProofKeys(credentials),
        ...await readOwnInstallationRecipient(h.f.installation), randomBytes: nacl.randomBytes })
      : root;
    return executeExternalAction({ ...owner, actionId, envelope, executionAuthorization,
      principal: { accountId, authority: 'present_user', authentication },
      currentMachineId: target.machineId, currentAccountId: 'custodian', currentInstallationId: installationId,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'custodian',
        machineId: target.machineId, installationId, role, encryptionMode: 'plain' },
      verifyExecutionAuthorization: async () => true, signal: h.signal });
  };
  const retry = async () => {
    // The test Home admits the exact requester's Retry. Keep the controller's
    // real operation runner and native bootstrap below that admission boundary.
    if (!controllerMachine) throw new Error('Missing managed controller');
    const installation = readInstallationIdentityIfExistsSync();
    if (!installation || installation.installationId !== controller.installationId) throw new Error('Missing controller installation');
    const actionId = MANAGED_BOOTSTRAP_RETRY_ACTION_ID_V1;
    const target = { kind: 'machine' as const, machineId: OWNER_MACHINE_ID };
    const input = { homeId, managedId, expectedIntentRevision: 0 };
    const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: 'retry-sign-in', target, input });
    const authentication = { kind: 'account' as const, tokenEpoch: 0 };
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'member-acquire-root', installationRecipient: installationRecipientAnswerFixture(h.f.installation, controller.installationId), binding: {
      accountId: 'requester', custodianAccountId: 'owner', serverIdentityId: homeId, authentication, accountEncryptionMode: 'plain',
      machineId: OWNER_MACHINE_ID, installationId: controller.installationId, admittedMachineRole: 'manage', actionId,
      requestId: envelope.requestId, target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
      managedAdmission: { actionId, input: { ...input, guestCli: { source: 'home-payload', line: '0.3', channel: 'stable' } } },
    } });
    const isCurrent = async () => !h.signal.aborted;
    const projected = await projectExternalActionRequesterHttpAuthorization({
      authorization, target, serverId: controllerServerId, serverIdentityId: homeId,
      serverHttpBaseUrl: 'https://session-home.test', installationId: installation.installationId,
      privateKey: installation.privateKey, rootAdmitted: true, isCurrent,
    });
    if (!projected) throw new Error('The fixture did not admit the retry');
    const adapter = createDaemonManagedMachineActionAdapter({
      credentials: ownerCredentials, machineId: OWNER_MACHINE_ID,
      serverId: controllerServerId, serverBaseUrl: 'https://session-home.test', installationIdentity: installation,
      resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: OWNER_MACHINE_ID, serverIdentityId: homeId }),
      acquireRuntimeRegistryLease: () => h.plugin.controller.acquireRuntimeRegistry(),
      managedProviderOperationAuthority: createControllerProviderAuthority(),
    });
    return await controllerMachine.observeActionExecution({ actionId, input, actionRequestId: envelope.requestId,
      response: 'admission', rpcContext: { signal: h.signal, verifyMachineAdmissionCurrent: isCurrent,
        machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner', machineId: OWNER_MACHINE_ID,
          installationId: controller.installationId, role: 'manage', encryptionMode: 'plain' } },
      execute: async operation => ({ ok: true, result: await adapter({ actionId, input, signal: operation.signal, context: {
        ...operation, surface: 'ui', authority: 'present_user', runtimeAccountId: 'requester',
        actionCaller: { kind: 'host' }, actionsSettings: policyFor(acquire.memberPolicy),
        externalActionExecutionAuthorization: projected, externalActionTarget: target, originalActionEnvelope: envelope,
      } }) }),
    });
  };
  return { h, managedId, credentials, controller, outcome, paths, homeRequests, homeRequestsBeforeDispatch, mints, relayed, delivered, atDelivery, homeRelayed, homeRelayResults, controllerSteps, controllerReports, approve, receiverManager,
    approvals, readApproval, controllerRequests, requesterOccurrences, retry, installationAnswers, pairingApprovals, controllerReceived,
    spawned, ownFolder, guestStarts, enrollmentReads, decideGuestPreset, editPreset: () => { titleUpdates = 'initial'; presetRevision += 1; } };
}

// Ruling O-MACH 2026-11-24 13:42Z (S-IDENTITY step 5a) moves the requester's
// approval decision to the source for roots bound to another Machine; it leaves
// this same-Machine path as it is. The producer resolves the controller from the
// preset, so an acquire that names none is placed on that controller exactly as one that names it.
it.each([true, false])("today: a Session agent's acquire whose preset controller is its own Machine is admitted once and asked on that Machine, with the stamped root in its Ask (names controller=%s)", async namesController => {
  const run = await runMemberAcquire({ controller: 'member machine', namesController, memberPolicy: 'ask' });
  const { outcome, paths, mints, credentials } = run;
  expect(outcome, JSON.stringify({ outcome, paths, origins: mints.map(mint => mint.sessionActionOrigin) })).toMatchObject({
    ok: true,
    result: {
      kind: 'action.execution',
      outcome: { ok: true, result: { kind: 'approval_request_created' } },
    },
  });
  // One source admission, before Home signs: the origin Home receives carries its stamp.
  expect(mints).toHaveLength(1);
  expect(mints[0]?.envelope).toMatchObject({ target: { kind: 'machine', machineId: 'machine' },
    input: { controller: run.controller } });
  const stamp = mints[0]?.sessionActionOrigin?.agentStartAdmission;
  expect(stamp).toMatchObject({ workDepth: 1 });
  // The Ask retains that signed root, so its replay consumes the same admission.
  const [artifact] = run.approvals('requester');
  const store = createCliApprovalsArtifactStore({
    credentials,
    serverHttpBaseUrl: homeUrl,
  });
  const request = ApprovalRequestV2Schema.parse(
    await store.approvalsGet({ artifactId: String(artifact?.id) }),
  );
  expect(request).toMatchObject({
    status: 'open',
    actionId: 'machines.managed.acquire',
    executionOriginV1: {
      surface: 'agent',
      caller: { kind: 'session' },
      externalActionExecutionAuthorization: {
        token: 'member-acquire-root',
        binding: { sessionActionOrigin: { agentStartAdmission: stamp } },
      },
    },
  });
  expect(
    paths.some((path) =>
      path.startsWith('POST /v1/machines/managed/controller/'),
    ),
  ).toBe(false);
  // The producer reads the preset once per acquire to resolve its controller.
  expect(paths.filter(path => path === 'POST /v1/machines/presets/get')).toHaveLength(1);
  expect(run.relayed).toEqual([]);
}, 120_000);

/**
 * The Agent plugin plus a local provisioner, installed once in the shared plugin
 * runtime, so the owner's controller can run the delegated preset's provider.
 */
let delegatedCompute: Readonly<{ plugin: NonNullable<Parameters<typeof createInstalledProjectAgentDaemonFixture>[3]>;
  provisionerId: string }> | undefined;
function delegatedComputePlugin(guestEnrollment?: true, pairingLifetimeMs?: number) {
  if (!guestEnrollment && delegatedCompute) return delegatedCompute;
  const native = nativeFixture({ credentialPurposes: [] });
  const nativeManifest = native.manifest;
  native.retire();
  const provisioner = nativeManifest.contributes.machineProvisioners[0]!;
  const result = { provisionerId: provisioner.id, plugin: {
    manifest: createPluginManifestV2Fixture({ id: 'acme.project-launch', contributes: {
      agents: [{ id: 'agent', title: 'Project launch Agent', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
      machineProvisioners: [{ ...provisioner, billing: { location: 'local', stoppedBilling: 'not-billed' } }],
      actions: nativeManifest.contributes.actions,
    } }), files: {
      'agent.mjs': `export function factory() { return { sessions: { open() { throw new Error('No Agent open at authorization'); } } }; }`,
      'daemon.mjs': `import { factory } from './agent.mjs';
        ${guestEnrollment ? pendingEnrollmentGuestRoleSource({ pluginId: 'acme.project-launch', localId: provisioner.id, homeId, pairingLifetimeMs }) : ''}
        export function activate(api) {
          api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
          ${nativeManifest.contributes.actions.map(({ id }) => `api.actions.register(${JSON.stringify(id)}, async input => ${guestEnrollment
            ? `nativeGuestRoles[${JSON.stringify(id)}]?.(input) ?? (${JSON.stringify(roleResult(id))})` : id === 'acquire'
              ? `({ kind: 'rejected', code: 'provider_unavailable' })` : `(${JSON.stringify(roleResult(id))})`});`).join('\n')}
        }`,
    } } };
  if (!guestEnrollment) delegatedCompute = result;
  return result;
}

/** The owner's provider authority; the local provisioner needs no connected Account material. */
function createControllerProviderAuthority() {
  const unavailable = async (): Promise<never> => { throw new Error('The local provisioner does not need connected Account material'); };
  return createManagedProviderOperationAuthority({ materializationBaseDir: '/unused-member-delegated-acquire',
    purposeBindingOwner: createConnectedAccountPurposeBindingOwner({
      store: { read: async () => ({ v: 1, bindings: [] }), update: unavailable, subscribe: () => ({ dispose() {} }) },
      selectTarget: unavailable, resolveTarget: unavailable, materializeAccount: unavailable,
      projectTargetAccounts: unavailable, assertTargetAccountMaterializable: unavailable,
    }), requestAuthRegistry: createConnectedAccountRequestAuthSubjectRegistry(), resolveRequestAuthHttpPort: () => 43123,
    createRedactionLease: () => ({ add() {}, close() {} }) });
}

/** The delivered CALL carries the source's one signed root unchanged. */
function expectDeliveredRoot(run: Awaited<ReturnType<typeof runMemberAcquire>>) {
  expect(run.mints).toHaveLength(1);
  expect(run.relayed).toHaveLength(1);
  expect(run.relayed[0]).toMatchObject({ method: `${OWNER_MACHINE_ID}:machines.managed.acquire`,
    externalActionExecution: { authorization: { token: 'member-acquire-root', binding: {
      accountId: 'requester', custodianAccountId: 'owner', machineId: OWNER_MACHINE_ID,
      requestId: run.mints[0]?.envelope.requestId,
      sessionActionOrigin: run.mints[0]?.sessionActionOrigin,
      sessionActionSource: { machineId: 'machine' } } } } });
  // No Ask existed anywhere when the root left the member's daemon.
  expect(run.atDelivery).toEqual([expect.objectContaining({ artifacts: 0 })]);
}

// Ruling O-MACH 2026-11-24 13:42Z (S-IDENTITY step 5a) flips this: the member's
// Ask-first policy is decided at the source, which will ask before delivering,
// and the owner's controller will stop creating an Ask from the member's policy.
it("today: under the member's Ask-first policy the source delivers the stamped root unasked and the owner's controller creates the Ask from the member's policy in the member's Account", async () => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: true, memberPolicy: 'ask' });
  expectDeliveredRoot(run);
  const stamp = run.mints[0]?.sessionActionOrigin?.agentStartAdmission;
  expect(stamp).toMatchObject({ workDepth: 1 });
  // The controller answers with an Ask; the member's Session receives that answer.
  const [ask] = run.approvals('requester');
  expect(run.delivered).toEqual([{ kind: 'approval_request_created', actionId: 'machines.managed.acquire', artifactId: ask?.id }]);
  expect(run.outcome).toMatchObject({ ok: true, result: { kind: 'action.execution',
    outcome: { ok: true, result: { kind: 'approval_request_created', artifactId: ask?.id } } } });
  // The controller read the member's policy, never the owner's, and stored the
  // Ask under the member's Account: the member sees it, the owner does not.
  const controllerRequests = run.controllerRequests();
  expect(controllerRequests).toContain('requester GET /v2/account/settings');
  expect(controllerRequests).toContain('requester POST /v1/artifacts');
  expect(run.homeRequests).not.toContain('owner GET /v2/account/settings');
  expect(run.approvals('owner')).toEqual([]);
  expect(await run.readApproval(ask?.id)).toMatchObject({ status: 'open', actionId: 'machines.managed.acquire',
    // The Ask's replay host is the owner's controller Machine.
    executionOriginV1: { surface: 'agent', accountId: 'requester', machineId: OWNER_MACHINE_ID, caller: { kind: 'session' },
      externalActionExecutionAuthorization: { token: 'member-acquire-root',
        binding: { machineId: OWNER_MACHINE_ID, sessionActionOrigin: { agentStartAdmission: stamp } } } } });
  // Nothing reached the controller's managed admission while the Ask is open.
  expect(run.paths.some(path => path.startsWith('POST /v1/machines/managed/controller/'))).toBe(false);
}, 120_000);

// Ruling O-MACH 2026-11-24 13:42Z (S-IDENTITY step 5a) keeps the outcome and
// moves where the "allow" is decided: the source, not the owner's controller.
it("today: under the member's allow policy the source delivers the stamped root and the owner's controller reads the member's policy, asks no one and accepts the acquire operation", async () => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: true, memberPolicy: 'allow' });
  expectDeliveredRoot(run);
  expect(run.delivered).toEqual([{ status: 'accepted', operationId: expect.any(String), machineId: OWNER_MACHINE_ID }]);
  expect(run.outcome).toMatchObject({ ok: true, result: { kind: 'action.execution',
    outcome: { ok: true, result: { status: 'accepted', machineId: OWNER_MACHINE_ID } } } });
  expect(run.controllerRequests()).toContain('requester GET /v2/account/settings');
  expect(run.homeRequests).not.toContain('owner GET /v2/account/settings');
  expect(run.approvals('requester')).toEqual([]);
  expect(run.approvals('owner')).toEqual([]);
}, 120_000);

// Ruling O-MACH 2026-11-24 13:42Z (S-IDENTITY step 5a) applies to every
// Session-origin root bound to another Machine, stamped or not.
it("today: an unstamped Session acquire on the owner's controller under the member's Ask-first policy is delivered unasked and asked by the controller in the member's Account", async () => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: true, memberPolicy: 'ask', agentStart: false });
  expectDeliveredRoot(run);
  expect(run.mints[0]?.sessionActionOrigin).not.toHaveProperty('agentStartAdmission');
  const [ask] = run.approvals('requester');
  expect(run.delivered).toEqual([{ kind: 'approval_request_created', actionId: 'machines.managed.acquire', artifactId: ask?.id }]);
  expect(run.controllerRequests()).toEqual(expect.arrayContaining(['requester GET /v2/account/settings', 'requester POST /v1/artifacts']));
  expect(run.homeRequests).not.toContain('owner GET /v2/account/settings');
  expect(run.approvals('owner')).toEqual([]);
  expect(await run.readApproval(ask?.id)).toMatchObject({ status: 'open', actionId: 'machines.managed.acquire',
    executionOriginV1: { accountId: 'requester', machineId: OWNER_MACHINE_ID } });
}, 120_000);

// A member whose grant on the owner's controller was revoked after Home signed
// the root gets the Machine RPC admission owner's typed access_denied refusal, not an internal error, and nothing is delivered.
it("a member's acquire on the owner's controller after the member's grant was revoked is refused as access denied", async () => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: true, memberPolicy: 'ask', controllerGrant: 'revoked' });
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { kind: 'action.execution',
    outcome: { ok: false, errorCode: 'access_denied',
      failureCause: { phase: 'rpc.admission.machine', errorClass: 'RpcError', errorCode: 'access_denied', httpStatus: 404 } } } });
  expect(run.relayed).toEqual([]);
  expect(run.approvals('requester')).toEqual([]);
  expect(run.approvals('owner')).toEqual([]);
}, 120_000);

// Ruling O-MACH 2026-11-25 01:03Z: a delegated Team preset's acquire is the member's
// own local Action. The member's approval owner asks first; after approval the
// effect hands off to the resolve-acquire / Home relay route as the member's own invocation.
it("a member's Agent acquire through the owner's delegated Team preset asks the member once, then reaches the owner's controller through Home's relay as the member's own invocation", async () => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy: 'ask', delegated: true });
  const [ask] = run.approvals('requester');
  expect(run.outcome, JSON.stringify({ outcome: run.outcome, homeRequests: run.homeRequests })).toMatchObject({ ok: true,
    result: { kind: 'action.execution', outcome: { ok: true, result: { kind: 'approval_request_created', artifactId: ask?.id } } } });
  expect(run.approvals('requester')).toHaveLength(1);
  expect(run.approvals('owner')).toEqual([]);
  expect(await run.readApproval(ask?.id)).toMatchObject({
    preview: { accountSignIn: 'requester_confirms' },
  });
  // Nothing reached the controller before approval.
  expect(run.relayed).toEqual([]);
  expect(run.homeRelayed).toEqual([]);
  // The only Home admission so far is for the member's own Machine; none names the controller.
  expect(run.mints.map(mint => mint.machineId)).not.toContain(OWNER_MACHINE_ID);
  expect(run.paths.some(path => path.startsWith('POST /v1/machines/managed/controller/'))).toBe(false);
  expect(run.paths).not.toContain(`GET /v1/machines/${OWNER_MACHINE_ID}`);
  const decided = await run.approve(ask?.id);
  expect(run.homeRelayed, JSON.stringify({ decided, homeRequests: run.homeRequests })).toHaveLength(1);
  const root = run.homeRelayed[0]?.executionAuthorization?.binding;
  // The member's own invocation: no Session origin, Home's delegation signed in.
  expect(root).toMatchObject({ accountId: 'requester', custodianAccountId: 'owner', machineId: OWNER_MACHINE_ID,
    actionId: 'machines.managed.acquire', managedAcquireDelegation: true });
  expect(root?.sessionActionOrigin).toBeUndefined();
  expect(root?.sessionActionSource).toBeUndefined();
  // What Home received at mint for the controller: the member's own request, no Session origin.
  const controllerMints = run.mints.filter(mint => mint.machineId === OWNER_MACHINE_ID);
  expect(controllerMints).toHaveLength(1);
  expect(controllerMints[0]?.sessionActionOrigin).toBeUndefined();
  expect(controllerMints[0]?.sessionActionSource).toBeUndefined();
  // The owner's controller opens the relayed root and admits exactly one allocation on Home's row.
  expect(decided, JSON.stringify({ steps: run.controllerSteps, relay: run.homeRelayResults })).toMatchObject({ kind: 'response',
    response: { execution: { ok: true, result: { status: 'executed', execution: { ok: true,
      result: { managedId: run.managedId, operation: { operationId: expect.any(String) } } } } } } });
  const operationId = (decided as { response: { execution: { result: { execution: { result: { operation: { operationId: string } } } } } } })
    .response.execution.result.execution.result.operation.operationId;
  // Observe the accepted acquisition through the controller's real operation read, in the member's admitted scope.
  const terminal = await run.receiverManager!.invokeLocal(ACTION_OPERATION_RPC_METHODS_V2.get, { operationId, waitForTerminal: true },
    { signal: run.h.signal, rpcContext: { machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner',
      machineId: OWNER_MACHINE_ID, installationId: run.controller.installationId, role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true } });
  // One allocation: one admitted row, one submission; then the provider's one native child acquisition.
  expect(run.controllerSteps.filter(step => step.endsWith(' admit')), JSON.stringify({ steps: run.controllerSteps, terminal })).toHaveLength(1);
  expect(run.controllerSteps.filter(step => step.endsWith(' submit')), JSON.stringify({ steps: run.controllerSteps, terminal })).toHaveLength(1);
  // The fixture provider answers its one native child acquisition with a typed refusal; the controller reports it.
  expect(run.controllerReports, JSON.stringify({ steps: run.controllerSteps, terminal })).toEqual([expect.objectContaining({
    managedId: run.managedId, requestId: controllerMints[0]?.envelope.requestId,
    presetContent: { t: 'plain', v: expect.objectContaining({ nativeResult: { kind: 'rejected', code: 'provider_unavailable' } }) } })]);
  // The acquisition is the member's operation on the owner's Machine, settled with the provider's typed cause.
  expect(terminal).toMatchObject({ kind: 'found', operation: { actionId: 'machines.managed.acquire', state: 'failed',
    scope: { accountId: 'requester', machineId: OWNER_MACHINE_ID }, error: { errorCode: 'provider_unavailable' } } });
  expect(run.approvals('owner')).toEqual([]);
  expect(run.relayed).toEqual([]);
}, 180_000);

it.each(['pending', 'expired'] as const)('delivers the %s sign-in occurrence from an approved delegated Agent acquire to its requester', async lifecycle => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy: 'ask',
    delegated: true, guestEnrollment: true, ...(lifecycle === 'expired' ? { guestPairingLifetimeMs: 3_000 } : {}) });
  const [ask] = run.approvals('requester');
  expect(ask).toBeDefined();
  const decided = await run.approve(ask!.id);
  expect(decided).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: {
    status: 'executed', execution: { ok: true, result: { managedId: run.managedId, operation: { operationId: expect.any(String) } } },
  } } } });
  const operationId = (decided as { response: { execution: { result: { execution: { result: { operation: { operationId: string } } } } } } })
    .response.execution.result.execution.result.operation.operationId;
  const owner = run.receiverManager!;
  const context = { signal: run.h.signal, rpcContext: { machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner',
    machineId: OWNER_MACHINE_ID, installationId: run.controller.installationId, role: 'manage' as const, encryptionMode: 'plain' as const },
    verifyMachineAdmissionCurrent: async () => true } };
  const raw = await owner.invokeLocal(ACTION_OPERATION_RPC_METHODS_V2.get,
    { operationId, waitForTerminal: true, includeManagedPrompt: true }, context);
  const observed = ActionOperationGetV1ResponseSchema.parse(raw);
  expect(observed, observed.kind === 'found' ? JSON.stringify({ state: observed.operation.state,
    error: observed.operation.error, progress: observed.operation.progress, steps: run.controllerSteps }) : undefined)
    .toMatchObject({ kind: 'found', operation: { state: 'running', domainRef: { bootstrapTask: {
    id: expect.any(String), prompt: { kind: 'auth.approveRemoteProvisioning' },
  } } } });
  const domain = observed.kind === 'found' ? observed.operation.domainRef : undefined;
  if (domain?.kind !== 'managedMachine' || !domain.bootstrapTask) throw new Error('Missing managed enrollment task');
  const pending = {
    homeId, requesterAccountId: 'requester', managedId: run.managedId, operationId,
    taskId: domain.bootstrapTask!.id, promptKind: 'auth.approveRemoteProvisioning', state: 'pending',
  };
  await vi.waitFor(() => expect(run.requesterOccurrences).toEqual([pending]));
  if (lifecycle === 'expired') {
    const readTerminal = () => owner.invokeLocal(ACTION_OPERATION_RPC_METHODS_V2.get,
      { operationId, waitForTerminal: true }, context);
    const terminal = await readTerminal();
    expect(run.requesterOccurrences).toEqual([pending, { ...pending, state: 'expired' }]);
    expect(terminal).toMatchObject({ kind: 'found', operation: { state: 'failed', error: {
      errorCode: 'auth_request_expired', failureCause: { errorCode: 'auth_request_expired', phase: 'ssh.auth.wait' },
    } } });
    const retried = await run.retry();
    if (!retried.ok) throw new Error(`Retry was not accepted: ${retried.errorCode}`);
    const { operationId: retryOperationId } = ActionOperationAcceptedResultSchema.parse(retried.result);
    expect(retryOperationId).not.toBe(operationId);
    const retryPrompt = ActionOperationGetV1ResponseSchema.parse(await owner.invokeLocal(ACTION_OPERATION_RPC_METHODS_V2.get,
      { operationId: retryOperationId, waitForTerminal: true, includeManagedPrompt: true }, context));
    const retryDomain = retryPrompt.kind === 'found' ? retryPrompt.operation.domainRef : undefined;
    expect(retryDomain, retryPrompt.kind === 'found' ? JSON.stringify(retryPrompt.operation.error) : undefined)
      .toMatchObject({ kind: 'managedMachine', id: pending.managedId, bootstrapTask: { id: expect.any(String),
      prompt: { kind: pending.promptKind } } });
    if (retryDomain?.kind !== 'managedMachine' || !retryDomain.bootstrapTask) throw new Error('Missing retry enrollment task');
    expect(retryDomain.bootstrapTask.id).not.toBe(pending.taskId);
    await vi.waitFor(() => expect(run.requesterOccurrences.slice(0, 3))
      .toEqual([pending, { ...pending, state: 'expired' }, {
        ...pending, operationId: retryOperationId, taskId: retryDomain.bootstrapTask!.id,
      }]));
    expect(await readTerminal()).toEqual(terminal);
  }
  expect(run.approvals('owner')).toEqual([]);
}, 180_000);

// Owner ruling 2026-11-26: the member's approval of the acquire, or their "allow" setting, covers signing the
// guest into their Account. The member's own daemon answers exactly that operation's sign-in question with its
// own sign-in; the owner's controller receives only the answer.
it.each(['ask', 'allow'] as const)("a member's Agent acquire under %s signs its guest into the member's Account from the member's own daemon, with no second question and nothing of the member's sign-in on the owner's controller", async memberPolicy => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy,
    delegated: true, guestEnrollment: true, automaticSignIn: true });
  expect(run.approvals('requester')).toHaveLength(memberPolicy === 'ask' ? 1 : 0);
  let controllerResult: unknown;
  if (memberPolicy === 'ask') {
    const [ask] = run.approvals('requester');
    const decision = await run.approve(ask!.id);
    if (decision.kind !== 'response' || decision.response.v !== 1 || !decision.response.execution.ok) {
      throw new Error('The member’s approval did not return an execution');
    }
    const result = decision.response.execution.result as { status?: unknown; execution?: unknown };
    expect(result.status).toBe('executed');
    controllerResult = ApprovalExecutionV2Schema.parse(result.execution).result;
  } else {
    expect(run.outcome).toMatchObject({ ok: true, result: { outcome: { ok: true } } });
    await vi.waitFor(() => expect(run.homeRelayResults).toHaveLength(1), { timeout: 60_000 });
    const relayed = parseExternalActionDaemonDispatchResultV1(run.homeRelayResults[0]);
    if (relayed?.kind !== 'response' || !relayed.prepared.response.execution.ok) {
      throw new Error('The controller did not accept the member’s acquire');
    }
    controllerResult = relayed.prepared.response.execution.result;
  }
  const accepted = ManagedAcceptedV1Schema.parse(controllerResult);
  expect(accepted.managedId).toBe(run.managedId);
  expect(accepted.operation).toBeDefined();
  const operationId = accepted.operation!.operationId;
  // Nobody in the test answers the question: the member's daemon does, for this operation only.
  await vi.waitFor(() => expect(run.installationAnswers).toEqual([
    expect.objectContaining({ homeId, managedId: accepted.managedId, operationId, expectedPromptKind: 'auth.approveRemoteProvisioning',
      delivery: { kind: 'terminalPairing' } }),
    expect.objectContaining({ homeId, managedId: accepted.managedId, operationId, expectedPromptKind: 'auth.approveRemoteProvisioning',
      answer: { approved: true } }),
  ]), { timeout: 60_000 });
  expect(run.approvals('requester')).toHaveLength(memberPolicy === 'ask' ? 1 : 0);
  // The member's own sign-in approved the guest's pairing at Home.
  expect(run.pairingApprovals).toEqual(['requester']);
  await vi.waitFor(() => expect(run.requesterOccurrences).toContainEqual(expect.objectContaining({ operationId, state: 'answered' })));
  // The owner's controller never received the member's credential token.
  expect(JSON.stringify(run.controllerReceived)).not.toContain(run.credentials.token);
  expect(run.homeRequests.filter(request => request.endsWith('POST /v1/auth/response'))).toEqual(['requester POST /v1/auth/response']);
  expect(run.approvals('owner')).toEqual([]);
}, 180_000);

it('leaves the sign-in of a Team computer to a member who chose Restricted for their own computers', async () => {
  const warn = vi.spyOn(logger, 'warn');
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy: 'allow',
    delegated: true, guestEnrollment: true, automaticSignIn: true, memberChoseRestricted: true });
  await vi.waitFor(() => expect(run.homeRequests).toContain('requester POST /v1/auth/response'), { timeout: 60_000 });
  // The daemon's answer would follow Home's at once; the question stays open for the person instead.
  await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ errorCode: 'present_user_required' })), { timeout: 10_000 });
  expect(run.pairingApprovals).toEqual([]);
  expect(run.installationAnswers).toEqual([expect.objectContaining({ delivery: { kind: 'terminalPairing' } })]);
  expect(run.requesterOccurrences.at(-1)).toMatchObject({ state: 'pending' });
}, 180_000);

it("a member stops their own creation on the owner's controller, and the controller's work ends", async () => {
  // Without a published Home connection nothing answers the guest's sign-in question, so the work is still running.
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy: 'allow',
    delegated: true, guestEnrollment: true, automaticSignIn: true, unansweredSignIn: true });
  await vi.waitFor(() => expect(run.homeRelayResults).toHaveLength(1), { timeout: 60_000 });
  const relayed = parseExternalActionDaemonDispatchResultV1(run.homeRelayResults[0]);
  if (relayed?.kind !== 'response' || !relayed.prepared.response.execution.ok) {
    throw new Error('The controller did not accept the member’s acquire');
  }
  const { operationId } = ManagedAcceptedV1Schema.parse(relayed.prepared.response.execution.result).operation!;
  const operate = async (accountId: string, actionId: 'action.operations.get' | 'action.operations.cancel', requestId: string) =>
    await executeRequesterActionOperationV1({ actionId, input: { serverId: homeId, machineId: OWNER_MACHINE_ID, operationId },
      accountId, accountEncryptionMode: 'plain', serverIdentityId: homeId, tokenEpoch: 0, authenticationKind: 'terminal', requestId,
      randomBytes: length => new Uint8Array(randomBytes(length)),
      request: async (path, body) => {
        const response = await axios.post(`${homeUrl}${path}`, body, { headers: { Authorization: `Bearer ${run.credentials.token}` } });
        return { status: response.status, value: response.data };
      } });
  await vi.waitFor(async () => expect(await operate('requester', 'action.operations.get', `read-${Math.random()}`)).toMatchObject({
    ok: true, result: { kind: 'found', operation: { state: 'running', domainRef: { bootstrapTask: { id: expect.any(String) } } } } }),
  { timeout: 60_000 });
  expect(await operate('requester', 'action.operations.cancel', 'member-stop')).toMatchObject({ ok: true,
    result: { kind: 'requested' } });
  await vi.waitFor(async () => {
    const settled = await operate('requester', 'action.operations.get', `read-${Math.random()}`);
    expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true, result: { kind: 'found', operation: {
      // The stopped installation, not a failure of its own, ended the work.
      settledAt: expect.any(Number), error: { failureCause: { phase: 'machine.bootstrap', errorClass: 'AbortError' } } } } });
  }, { timeout: 30_000 });
}, 180_000);

it("a member's approved Agent acquire on a delegated Team preset that Home no longer routes for the member keeps Home's typed refusal and reaches nothing", async () => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy: 'ask', delegated: true, routingRefused: true });
  const [ask] = run.approvals('requester');
  const decided = await run.approve(ask?.id);
  expect(JSON.stringify(decided)).toContain('permission_denied');
  expect(run.homeRelayed).toEqual([]);
  expect(run.mints.map(mint => mint.machineId)).not.toContain(OWNER_MACHINE_ID);
  expect(run.approvals('owner')).toEqual([]);
}, 180_000);

/** Every Home request from now on, with the Account its bearer names and the signed root it carries. */
function recordHomeTraffic() {
  const seen: { account: string | null; method: string; path: string; root: string | null; signed: boolean; body?: unknown }[] = [];
  const header = (config: unknown, name: string) => {
    const headers = (config as { headers?: Record<string, unknown> } | undefined)?.headers ?? {};
    const value = Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
    return typeof value === 'string' ? value : null;
  };
  const record = (method: string, url: unknown, config: unknown, body?: unknown) => seen.push({ account: readRequestAccount(config),
    method, path: new URL(String(url)).pathname, root: header(config, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER),
    signed: header(config, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER) !== null, ...(body === undefined ? {} : { body }) });
  const get = vi.mocked(axios.get).getMockImplementation()!;
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.mocked(axios.get).mockImplementation(async (...args) => { record('GET', args[0], args[1]); return await get(...args); });
  vi.mocked(axios.post).mockImplementation(async (...args) => { record('POST', args[0], args[2], args[1]); return await post(...args); });
  const fetchBoundary = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const input = args[0];
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    record(args[1]?.method ?? 'GET', url, { headers: Object.fromEntries(new Headers(args[1]?.headers).entries()) });
    return await fetchBoundary(...args);
  });
  return seen;
}

// What the owner's sign-in may reach while its controller serves a member's
// delegated acquire: its own identity at Machine RPC ingress, its own Account
// mode, and the preset the member's Home-signed root names. Every write about
// the member's allocation spends that root instead (BL72, TS-SECURITY-12 N2).
const OWNER_SIGN_IN_READS = new Set(['GET /v1/account/profile', 'GET /v1/account/encryption/currentness',
  'POST /v1/machines/presets/get']);

/** The member approves its delegated Agent acquire; the owner's controller serves it to the provider's typed answer. */
async function runApprovedDelegatedAcquire() {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy: 'ask', delegated: true });
  const [ask] = run.approvals('requester');
  const seen = recordHomeTraffic();
  const decided = await run.approve(ask?.id);
  const operationId = (decided as { response: { execution: { result: { execution: { result: { operation: { operationId: string } } } } } } })
    .response.execution.result.execution.result.operation.operationId;
  const terminal = await run.receiverManager!.invokeLocal(ACTION_OPERATION_RPC_METHODS_V2.get, { operationId, waitForTerminal: true },
    { signal: run.h.signal, rpcContext: { machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'owner',
      machineId: OWNER_MACHINE_ID, installationId: run.controller.installationId, role: 'manage', encryptionMode: 'plain' },
      verifyMachineAdmissionCurrent: async () => true } });
  return { run, seen, terminal };
}

it("a member's approved delegated acquire runs on the owner's controller as the member: each managed-row write and Home check spends the member's signed root, and the owner's sign-in reaches only its own identity, mode and the named preset", async () => {
  const { run, seen, terminal } = await runApprovedDelegatedAcquire();
  // The root Home signed for the owner's controller is the member's own invocation.
  expect(run.homeRelayed.map(body => body.executionAuthorization?.binding)).toEqual([expect.objectContaining({
    accountId: 'requester', custodianAccountId: 'owner', machineId: OWNER_MACHINE_ID, managedAcquireDelegation: true })]);
  // The member's operation on the owner's Machine, settled with the provider's typed cause.
  expect(terminal).toMatchObject({ kind: 'found', operation: { scope: { accountId: 'requester', machineId: OWNER_MACHINE_ID },
    state: 'failed', error: { errorCode: 'provider_unavailable' } } });
  const managedWrites = seen.filter(entry => entry.path.startsWith('/v1/machines/managed/controller/'));
  expect(managedWrites.map(entry => entry.path.slice('/v1/machines/managed/controller/'.length)))
    .toEqual(expect.arrayContaining(['admit', 'submit', 'report']));
  // No managed-row write carries the owner's bearer; each one spends the member's root, signed by the controller installation.
  for (const write of managedWrites) expect(write, write.path).toMatchObject({ account: null, root: 'member-acquire-root', signed: true });
  // Every root Home is asked to verify during the acquire is bound to the member's Account.
  const verified = seen.filter(entry => entry.path.endsWith('/execution-authorization/verify'));
  expect(verified.length).toBeGreaterThan(0);
  for (const check of verified) expect(check.body).toMatchObject({ binding: { accountId: 'requester' } });
  // The owner's sign-in reads nothing of the owner's Account data for the member, and writes nothing.
  const ownerRequests = seen.filter(entry => entry.account === 'owner');
  expect(ownerRequests.map(entry => `${entry.method} ${entry.path}`).filter(request => !OWNER_SIGN_IN_READS.has(request)),
    JSON.stringify(ownerRequests.map(({ body: _body, ...entry }) => entry))).toEqual([]);
  // Its one preset read names the preset the member's signed envelope selected.
  expect(ownerRequests.filter(entry => entry.path === '/v1/machines/presets/get').map(entry => entry.body))
    .toEqual([{ homeId, id: 'team-preset' }]);
  expect(run.approvals('owner')).toEqual([]);
}, 180_000);

it("the owner's controller refuses a member's delegated acquire root carrying another Account, or the owner's own, and a raw dispatch without a Home-signed root, with typed causes and nothing allocated or run as the owner", async () => {
  // Control: the member's real relayed root reaches the controller and allocates once.
  const { run, seen } = await runApprovedDelegatedAcquire();
  expect(run.controllerSteps.filter(step => step.endsWith(' admit'))).toHaveLength(1);
  const relayed = run.homeRelayed[0]!;
  const signed = relayed.executionAuthorization!;
  // Home answers verification for exactly the binding it signed under that token.
  const post = vi.mocked(axios.post).getMockImplementation()!;
  let homeVerifies = true;
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    if (homeVerifies && new URL(String(args[0])).pathname.endsWith('/execution-authorization/verify'))
      return { status: 200, data: { ok: JSON.stringify((args[1] as { binding?: unknown }).binding) === JSON.stringify(signed.binding) } };
    return await post(...args);
  });
  const deliver = async (params: unknown, actorAccountId: string) => {
    const before = { steps: run.controllerSteps.length, reports: run.controllerReports.length, seen: seen.length };
    const result = await run.receiverManager!.handleRequest({ method: `${OWNER_MACHINE_ID}:${EXTERNAL_ACTION_DAEMON_RPC_METHOD_V1}`,
      params, authorization: ACTION_API_SERVER_ORIGIN, machineAdmission: { actorAccountId, custodianAccountId: 'owner',
        machineId: OWNER_MACHINE_ID, installationId: run.controller.installationId, role: 'manage', encryptionMode: 'plain' } },
      undefined, 'authenticated_home_socket');
    const requests = seen.slice(before.seen);
    return { result, steps: run.controllerSteps.slice(before.steps), reports: run.controllerReports.length - before.reports,
      ownerRequests: requests.filter(entry => entry.account === 'owner').map(entry => entry.path),
      managedWrites: requests.filter(entry => entry.path.startsWith('/v1/machines/managed/')).map(entry => entry.path) };
  };
  const dispatch = (accountId: string, principalAccountId = accountId) => JSON.parse(JSON.stringify({
    actionId: 'machines.managed.acquire', envelope: relayed.envelope, executionAuthorization: { ...signed, binding: { ...signed.binding, accountId } },
    principal: { accountId: principalAccountId, authority: 'account_automation', authentication: { kind: 'terminal', tokenEpoch: 0 } },
    placement: { machineId: OWNER_MACHINE_ID, target: relayed.envelope.target } })) as unknown;
  const nothing = { steps: [], reports: 0, ownerRequests: [], managedWrites: [] };
  const refusedEnvelope = expect.objectContaining({ kind: 'invalid_request', errorCode: 'invalid_envelope', requestId: relayed.envelope.requestId });
  const forbidden = { error: 'Forbidden', errorCode: 'RPC_FORBIDDEN', effectAttempted: false };
  // A third Account, consistently swapped into the root, its principal and Home's admission.
  expect(await deliver(dispatch('mallory'), 'mallory')).toEqual({ result: refusedEnvelope, ...nothing });
  // The owner's own Account forged into the member's root.
  expect(await deliver(dispatch('owner'), 'owner')).toEqual({ result: refusedEnvelope, ...nothing });
  // Even where Home would wrongly verify the altered root, the controller codec is sealed to the member's binding.
  homeVerifies = false;
  expect(await deliver(dispatch('mallory'), 'mallory')).toEqual({ result: refusedEnvelope, ...nothing });
  expect(await deliver(dispatch('owner'), 'owner')).toEqual({ result: refusedEnvelope, ...nothing });
  homeVerifies = true;
  // The member's root under another principal, or under another admitted actor.
  expect(await deliver(dispatch('requester', 'mallory'), 'mallory')).toEqual({ result: forbidden, ...nothing });
  expect(await deliver(dispatch('requester'), 'mallory')).toEqual({ result: forbidden, ...nothing });
  // BL40 shape: the dispatch with the member's context and no Home-signed root.
  const { executionAuthorization: _root, ...unsigned } = dispatch('requester') as Record<string, unknown>;
  expect(await deliver(unsigned, 'requester')).toEqual({ result: forbidden, ...nothing });
  expect(run.approvals('owner')).toEqual([]);
}, 180_000);

it("a Use guest's Session on another person's Machine acquires an owner's delegated Team preset as the guest: the Session host spends only the guest's sign-in, and the controller root Home signs is the guest's", async () => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy: 'allow', delegated: true,
    sessionHost: 'custodian machine' });
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { kind: 'action.execution',
    outcome: { ok: true, result: { status: 'accepted' } } } });
  await vi.waitFor(() => expect(run.homeRelayResults).toHaveLength(1), { timeout: 60_000 });
  const acquireRequests = run.homeRequests.slice(run.homeRequestsBeforeDispatch);
  expect(acquireRequests.filter(request => request.startsWith('custodian '))).toEqual([]);
  // The guest resolves the preset, asks Home to mint the controller root, and submits the relay.
  expect(run.mints.filter(mint => mint.machineId === OWNER_MACHINE_ID)).toHaveLength(1);
  expect(acquireRequests).toEqual(expect.arrayContaining([`requester POST ${MANAGED_PRESET_ACQUIRE_ROUTING_PATH_V1}`,
    'requester POST /v1/actions/machines.managed.acquire/execution-authorization',
    'requester POST /v1/actions/machines.managed.acquire']));
  expect(run.homeRelayed.map(body => body.executionAuthorization?.binding)).toEqual([expect.objectContaining({
    accountId: 'requester', custodianAccountId: 'owner', machineId: OWNER_MACHINE_ID, managedAcquireDelegation: true })]);
}, 180_000);

it("a Session agent starts a Session with a cloud preset no computer manages: the Home makes the computer, the Session starts on it, and the agent reads its answer", async () => {
  const run = await runMemberAcquire({ controller: 'member machine', namesController: false, memberPolicy: 'allow', homeMadePreset: true });
  const seen = JSON.stringify({ outcome: run.outcome, requests: run.homeRequests.slice(-25) });
  // The Home signs the preset with the start; the same request makes the computer and names it afterwards.
  expect(run.mints.map(mint => mint.envelope.sessionSpawnAdmission?.managedPresetAcquisition), seen).toEqual([
    { selection: { kind: 'preset', homeId, id: 'team-preset', revision: 1 }, madeBy: 'home' }]);
  expect(run.homeRequests.filter(request => request.endsWith('/controller/admit')), seen).toHaveLength(1);
  expect(run.enrollmentReads, seen).toEqual([expect.objectContaining({ requestId: run.mints[0]!.envelope.requestId })]);
  expect(run.enrollmentReads[0]).not.toHaveProperty('controller');
  expect(run.guestStarts, seen).toEqual([expect.objectContaining({ envelope: expect.objectContaining({
    target: { kind: 'machine', machineId: 'guest' }, input: expect.objectContaining({ creationKey: 'agent-home-made-start' }) }),
    managedContinuation: expect.objectContaining({ managedId: 'home-made' }) })]);
  // The new computer opens the start and runs it once, as its person's; nothing starts on the agent's own computer.
  expect(run.spawned, JSON.stringify({ outcome: run.outcome, guest: run.homeRelayResults, requests: run.homeRequests.slice(-25) }))
    .toEqual([expect.objectContaining({ accountId: 'requester' })]);
  expect(run.outcome, JSON.stringify({ outcome: run.outcome, requests: run.homeRequests.slice(-14) })).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { type: 'success', sessionId: 'guest-preset-child',
    executionTarget: { machineId: 'guest' } } } } });
}, 180_000);

it("a Session agent asks for a computer from a cloud preset no computer manages: the Home makes one, and the agent gets it when it is ready", async () => {
  const run = await runMemberAcquire({ controller: 'member machine', namesController: false, agentStart: false, memberPolicy: 'allow', homeMadeComputer: true });
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { status: 'accepted' } } } });
  const { operationId } = (run.outcome as { result: { outcome: { result: { operationId: string } } } }).result.outcome.result;
  // The agent reads its request the way its accepted answer tells it to.
  const read = () => run.h.dispatch({ kind: 'action.execute', surface: 'agent', actionId: 'action.operations.get',
    requestId: `read-${Math.random()}`, toolCallId: 'tool-read', input: { serverId: homeId, machineId: 'machine', operationId },
    witness: { turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0, callerPermissionMode: 'default',
      agentStartCaller: { kind: 'session', sessionId: run.h.sessionId, starterDepth: 0, turnDepth: 0 } } });
  let answer: unknown;
  await vi.waitFor(async () => { answer = await read(); expect(answer, JSON.stringify(answer)).toMatchObject({ result: { outcome: { result: { operation: { settledAt: expect.any(Number) } } } } }); }, { timeout: 60_000 });
  const seen = JSON.stringify({ answer, requests: run.homeRequests.slice(-14) });
  expect(run.homeRequests.filter(request => request.endsWith('/controller/admit')), seen).toHaveLength(1);
  // The Home alone makes it: the agent's computer never acts as its provisioner.
  expect(run.homeRequests.filter(request => request.endsWith('/controller/submit') || request.endsWith('/controller/report')), seen).toEqual([]);
  expect(answer, seen).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { operation: { state: 'succeeded' } } } } });
  expect(run.spawned).toEqual([]);
}, 180_000);

const TEAM_PRESET_START = { controller: 'owner machine', namesController: false, delegated: true, teamPresetStart: true } as const;
type TeamPresetStartRun = Awaited<ReturnType<typeof runMemberAcquire>>;

/** The preset's computer took the start as the member's own and asked its provider for exactly one computer. */
function expectOneTeamPresetStart(run: TeamPresetStartRun) {
  expect(run.homeRelayed, JSON.stringify(run.outcome)).toHaveLength(1);
  const root = run.homeRelayed[0]?.executionAuthorization?.binding;
  expect(root).toMatchObject({ accountId: 'requester', custodianAccountId: 'owner', machineId: OWNER_MACHINE_ID,
    actionId: 'session.spawn_new', restrictedTarget: true });
  expect(root?.sessionActionOrigin).toBeUndefined();
  expect(run.controllerSteps.map(step => step.split(' ')[1])).toEqual(['admit', 'submit', 'report']);
  // The fixture provider answers its one acquisition with a typed refusal, which the Agent reads.
  expect(run.controllerReports).toEqual([expect.objectContaining({ managedId: run.managedId,
    presetContent: { t: 'plain', v: expect.objectContaining({ nativeResult: { kind: 'rejected', code: 'provider_unavailable' } }) } })]);
  expect(run.homeRequests.filter(request => request.startsWith('requester ') && request.includes(OWNER_MACHINE_ID))).toEqual([]);
  expect(run.approvals('owner')).toEqual([]);
}

it("a member's Agent starts a Session with the owner's delegated Team preset although the controller's computer isn't shared with them", async () => {
  const run = await runMemberAcquire({ ...TEAM_PRESET_START, memberPolicy: 'allow' });
  expectOneTeamPresetStart(run);
  // The preset's computer never calls the Home with the member's sign-in.
  const relayed = run.homeRequests.indexOf('requester POST /v1/actions/session.spawn_new');
  expect(relayed).toBeGreaterThan(0);
  expect(run.homeRequests.slice(relayed + 1).filter(request => request.startsWith('requester '))).toEqual([]);
  expect(run.outcome).toMatchObject({ ok: true, result: { outcome: { ok: false, errorCode: 'provider_unavailable' } } });
  expect(run.approvals('requester')).toEqual([]);
}, 180_000);

it("a member's Agent start with the owner's delegated Team preset waits for the member's answer, which then starts it once", async () => {
  const run = await runMemberAcquire({ ...TEAM_PRESET_START, memberPolicy: 'ask' });
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { outcome: { ok: true,
    result: { kind: 'approval_request_created', actionId: 'session.spawn_new' } } } });
  expect(run.homeRelayed).toEqual([]);
  const [ask] = run.approvals('requester');
  const decided = await run.approve(ask?.id);
  expectOneTeamPresetStart(run);
  expect(decided).toMatchObject({ response: { execution: { ok: true, result: { execution: { errorCode: 'provider_unavailable' } } } } });
  expect(run.approvals('requester')).toHaveLength(1);
}, 180_000);

it.each([
  ["with the owner's delegated Team preset", { ...TEAM_PRESET_START, computerJoins: true }, 'codex'],
  ['with a preset whose computer the Home makes', { controller: 'member machine', namesController: false, homeMadePreset: true }, 'agent'],
] as const)("starts an Agent's approved Session on its new computer without asking again there, %s", async (_name, start, agent) => {
  const run = await runMemberAcquire({ ...start, memberPolicy: 'ask' });
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { outcome: { ok: true,
    result: { kind: 'approval_request_created', actionId: 'session.spawn_new' } } } });
  expect(run.guestStarts).toEqual([]);
  const decided = await Promise.race([run.approve(run.approvals('requester')[0]?.id),
    // A second question would leave the start waiting for an answer.
    vi.waitFor(() => { if (run.approvals('requester').length < 2) throw new Error('No second question'); return 'asked again' as const; }, { timeout: 120_000 }).catch(() => new Promise<never>(() => {}))]);
  expect(decided).not.toBe('asked again');
  expect(run.guestStarts, JSON.stringify(decided)).toHaveLength(1);
  // The Agent was settled on the person's own computer: the calling Session's own, or the one the start names.
  expect(run.guestStarts[0]).toMatchObject({ envelope: { input: { agentTarget: { kind: 'agent', identity: { localId: agent } } } } });
  expect(run.spawned.map(spawn => spawn.accountId), JSON.stringify([decided, run.homeRelayResults])).toEqual(['requester']);
  // The asking Session stays its lead, one level above it.
  expect(run.spawned[0]!.request).toMatchObject({ workDepth: 1, manager: { sessionId: run.h.sessionId } });
  expect(run.approvals('requester')).toHaveLength(1);
}, 180_000);

it.each([
  ["another person's approval", (approval: Record<string, unknown>) => ({ ...approval,
    executionOriginV1: JSON.parse(JSON.stringify(approval.executionOriginV1).replaceAll('"requester"', '"someone-else"')) })],
  ['an approval that already ran', (approval: Record<string, unknown>) => ({ ...approval, status: 'executed',
    execution: { executedAtMs: 2, ok: true, requestId: 'request-team-preset' } })],
] as const)("the new computer of the owner's delegated Team preset starts nothing on %s", async (_name, approvalAtNewComputer) => {
  const run = await runMemberAcquire({ ...TEAM_PRESET_START, computerJoins: true, memberPolicy: 'ask', approvalAtNewComputer });
  const decided = await run.approve(run.approvals('requester')[0]?.id);
  expect(run.guestStarts, JSON.stringify(decided)).toHaveLength(1);
  expect(JSON.stringify(decided)).toContain('approval_stale');
  expect(run.spawned).toEqual([]);
  expect(run.approvals('requester')).toHaveLength(1);
}, 180_000);

// Owner ruling 2026-11-26, for a start that makes the computer on its way: the same yes covers that computer's sign-in.
it.each(['ask', 'allow'] as const)("a member's Agent start with the owner's delegated Team preset under %s signs its new computer into the member's Account from the member's own daemon", async memberPolicy => {
  const run = await runMemberAcquire({ ...TEAM_PRESET_START, guestEnrollment: true, automaticSignIn: true, memberPolicy });
  if (memberPolicy === 'ask') {
    // Before the answer nothing is made, so nothing asks.
    expect(run.requesterOccurrences).toEqual([]);
    await run.approve(run.approvals('requester')[0]?.id);
  }
  expect(run.pairingApprovals, JSON.stringify([run.outcome, run.requesterOccurrences])).toEqual(['requester']);
  const [asked] = run.requesterOccurrences as { operationId: string; taskId: string }[];
  expect(run.installationAnswers).toEqual([
    expect.objectContaining({ homeId, managedId: run.managedId, operationId: asked!.operationId, taskId: asked!.taskId,
      expectedPromptKind: 'auth.approveRemoteProvisioning', delivery: { kind: 'terminalPairing' } }),
    expect.objectContaining({ homeId, managedId: run.managedId, operationId: asked!.operationId, taskId: asked!.taskId,
      expectedPromptKind: 'auth.approveRemoteProvisioning', answer: { approved: true } }),
  ]);
  expect(run.approvals('requester')).toHaveLength(memberPolicy === 'ask' ? 1 : 0);
  expect(run.approvals('owner')).toEqual([]);
  expect(JSON.stringify(run.controllerReceived)).not.toContain(run.credentials.token);
}, 180_000);

it("a member's Agent start answers no sign-in of another computer than the one the Home made for it", async () => {
  const run = await runMemberAcquire({ ...TEAM_PRESET_START, guestEnrollment: true, automaticSignIn: true, guestPairingLifetimeMs: 3_000,
    noticeForAnotherComputer: true, memberPolicy: 'allow' });
  expect(run.requesterOccurrences.map(value => (value as { state: string }).state)).toEqual(['pending', 'expired']);
  // The notice was read and compared with the computer Home names for this start.
  expect(run.homeRequests).toContain(`requester GET ${MANAGED_MACHINE_SIGN_IN_OCCURRENCES_PATH_V1}`);
  expect(run.installationAnswers).toEqual([]);
  expect(run.pairingApprovals).toEqual([]);
}, 180_000);

it("asks once for an Agent's start on a new computer when only starting Sessions is Allowed, before the Home makes it", async () => {
  const run = await runMemberAcquire({ controller: 'member machine', namesController: false, memberPolicy: 'allow-start', homeMadePreset: true });
  const made = () => run.homeRequests.filter(request => request.endsWith('/controller/admit')).length;
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { outcome: { ok: true,
    result: { kind: 'approval_request_created', actionId: 'session.spawn_new' } } } });
  expect(made()).toBe(0);
  const decided = await run.approve(run.approvals('requester')[0]?.id);
  expect([made(), run.spawned.length, run.approvals('requester').length], JSON.stringify(decided)).toEqual([1, 1, 1]);
}, 180_000);

it.each([['in their settings', {}], ["in the Session's approval profile", { asksInProfile: true }]] as const)(
  "a member who asks first for new computers %s answers once for their Agent's start with the owner's delegated Team preset", async (_where, choice) => {
  const run = await runMemberAcquire({ ...TEAM_PRESET_START, memberPolicy: 'ask-for-computer', ...choice });
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { outcome: { ok: true,
    result: { kind: 'approval_request_created', actionId: 'session.spawn_new' } } } });
  expect(run.homeRelayed).toEqual([]);
  await run.approve(run.approvals('requester')[0]?.id);
  expectOneTeamPresetStart(run);
  expect(run.approvals('requester')).toHaveLength(1);
}, 180_000);

it("a member who switched the start off for their Agents starts nothing with the owner's delegated Team preset", async () => {
  const run = await runMemberAcquire({ ...TEAM_PRESET_START, memberPolicy: 'off' });
  expect(JSON.stringify(run.outcome)).toContain('action_disabled');
  expect(run.homeRelayed).toEqual([]);
  expect(run.approvals('requester')).toEqual([]);
}, 180_000);

it("a member's Agent starts nothing where the preset's computer would need the member's sign-in", async () => {
  const run = await runMemberAcquire({ ...TEAM_PRESET_START, byOwnAccess: true, memberPolicy: 'allow' });
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { outcome: { ok: false,
    errorCode: 'requester_account_material_unavailable', error: expect.stringContaining('You can start it yourself in the app') } } });
  expect(run.homeRelayed).toEqual([]);
}, 180_000);

it("tells a member's Agent that the computer of the owner's delegated Team preset is offline", async () => {
  const run = await runMemberAcquire({ ...TEAM_PRESET_START, memberPolicy: 'allow', controllerOffline: true });
  expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { outcome: { ok: false,
    details: { reason: 'machine_offline', remedy: 'reconnect_machine' } } } });
}, 180_000);

it.each([
  [undefined, 'ask', 'asks'], ['guest', 'ask', 'permission_denied'], ['guest', 'allow', 'permission_denied'],
  ['visitor', 'ask', 'asks'],
] as const)("the Home makes no computer for an Agent's start without the Session owner's yes (turn of %s, %s)", async (turnOf, memberPolicy, answer) => {
  const run = await runMemberAcquire({ controller: 'member machine', namesController: false, memberPolicy, homeMadePreset: true, ...(turnOf ? { turnOf } : {}) });
  expect(run.homeRequests.filter(request => request.endsWith('/controller/admit'))).toEqual([]);
  expect(run.spawned).toEqual([]);
  const asks = await Promise.all(run.approvals('requester').map(ask => run.readApproval(ask.id)));
  if (answer === 'asks') {
    expect(run.outcome).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { kind: 'approval_request_created', actionId: 'session.spawn_new' } } } });
    expect(asks).toEqual([expect.objectContaining({ status: 'open', actionId: 'session.spawn_new' })]);
  } else {
    expect(run.outcome).toMatchObject({ ok: true, result: { outcome: { ok: false, errorCode: answer } } });
    expect([...asks, ...run.approvals('guest')]).toEqual([]);
  }
}, 180_000);

it.each(['requester-preset', 'custodian-preset'] as const)(
  "a guest Session on another person's Machine admits only its own Start as Preset and Role (%s)",
  async startPreset => {
    const run = await runMemberAcquire({ controller: 'member machine', namesController: false, memberPolicy: 'ask',
      sessionHost: 'custodian machine', startPreset });
    // An active transfer now opens the requested Profile through the addressed reader.
    const profileReads = run.homeRequests.filter(request => request.endsWith(`POST ${PROFILE_RECORD_READ_ROUTE_V1}`));
    expect(profileReads.length, JSON.stringify(run.outcome)).toBeGreaterThan(0);
    expect(new Set(profileReads)).toEqual(new Set([`requester POST ${PROFILE_RECORD_READ_ROUTE_V1}`]));
    if (startPreset === 'custodian-preset') {
      expect(run.outcome).toMatchObject({ ok: true, result: { outcome: {
        ok: false, errorCode: 'target_unavailable', details: { reason: 'profile_unavailable' },
      } } });
      expect(run.approvals('requester')).toEqual([]);
      // Home signs the incoming Session invocation. The refused Preset produces no child effect.
      expect(run.mints).toEqual([expect.objectContaining({
        envelope: expect.objectContaining({ target: { kind: 'machine', machineId: 'machine' } }),
        sessionActionOrigin: expect.objectContaining({ caller: expect.objectContaining({
          kind: 'session', sessionId: run.h.sessionId,
        }) }),
        sessionActionSource: expect.objectContaining({ machineId: 'machine' }),
      })]);
      expect(run.spawned).toEqual([]);
      return;
    }
    expect(run.outcome, JSON.stringify(run.outcome)).toMatchObject({ ok: true, result: { outcome: {
      ok: true, result: { kind: 'approval_request_created' },
    } } });
    const [ask] = run.approvals('requester');
    expect(await run.readApproval(ask?.id)).toMatchObject({ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
      actionArgs: { profileId: startPreset, roleId: 'assistant', initialToolCalls: 'hidden',
        codingPromptBehaviorOverrides: { sessionTitleUpdates: 'disabled' } },
      executionOriginV1: { accountId: 'requester', caller: { kind: 'session', sessionId: run.h.sessionId } },
    });
    expect(run.approvals('custodian')).toEqual([]);
  }, 180_000);

it.each(['omitted', 'cleared'] as const)("keeps the guest's reviewed Preset for their App after an edit and refuses the custodian's decision (%s)", async approval => {
  const run = await runMemberAcquire({ controller: 'member machine', namesController: false, memberPolicy: 'ask',
    sessionHost: 'custodian machine', startPreset: 'requester-preset',
    // Each case owns a separate Home socket. Currentness is shared by Account and Home URL.
    sessionHomeUrl: `https://session-home-${approval}.test`,
    ...(approval === 'cleared' ? { startApprovalProfileId: null } : {}) });
  const [ask] = run.approvals('requester');
  expect(ask?.id, JSON.stringify(run.outcome)).toBeDefined();
  const id = String(ask?.id);
  expect(run.spawned).toEqual([]);

  const refused = await run.decideGuestPreset(id, 'custodian');
  expect(refused, JSON.stringify(refused)).toMatchObject({ kind: 'response',
    response: { execution: { ok: false, errorCode: 'approval_not_found' } } });
  const pending = await run.readApproval(id);
  expect(pending).toMatchObject({ status: 'open',
    launchProfile: { profileId: 'requester-preset', revision: { record: 1 } },
    actionArgs: { roleId: 'assistant', initialToolCalls: 'hidden',
      codingPromptBehaviorOverrides: { sessionTitleUpdates: 'disabled' } },
    executionOriginV1: { accountId: 'requester' },
  });
  if (approval === 'cleared') expect(pending.actionArgs).toHaveProperty('approvalProfileId', null);
  else expect(pending.actionArgs).not.toHaveProperty('approvalProfileId');
  expect(resolveApprovalExecutor(pending)).toMatchObject({ kind: 'app' });

  run.editPreset();
  const decided = await run.decideGuestPreset(id, 'requester');
  expect(decided).toMatchObject({ kind: 'response', response: {
    execution: { ok: false, errorCode: 'present_user_required', effectAttempted: false },
  } });
  expect(await run.readApproval(id)).toEqual(pending);
  expect(run.spawned).toEqual([]);
}, 180_000);

// Only the person themselves may have their folder copied to somebody else's computer, so their Agent's start asks them, also under Allow.
it("asks the person when their Agent starts with a copy of their folder on another person's computer", async () => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy: 'allow', newFolderStart: { on: 'owner machine', copy: true } });
  expect(run.outcome, JSON.stringify([run.outcome, run.relayed.map(call => call.method), run.delivered])).toMatchObject({ ok: true, result: { outcome: { ok: true,
    result: { kind: 'approval_request_created', actionId: 'session.spawn_new' } } } });
  const asks = await Promise.all(run.approvals('requester').map(ask => run.readApproval(ask.id)));
  expect(asks, JSON.stringify(asks)).toEqual([expect.objectContaining({ status: 'open', actionId: 'session.spawn_new',
    actionArgs: expect.objectContaining({ sessionPlacement: expect.objectContaining({ projectFiles: { kind: 'copy_once' } }) }),
    // The card names the other person from this and says what they can read.
    preview: expect.objectContaining({ requesterCredentialDisclosure: expect.objectContaining({ custodian: expect.objectContaining({ accountId: 'owner' }) }) }) })]);
  // Nothing was signed for or sent to the other computer before the answer.
  expect(run.mints.filter(mint => mint.machineId === OWNER_MACHINE_ID)).toEqual([]);
}, 180_000);

it("does not ask when their Agent starts in a new folder there without a copy and they chose Allow", async () => {
  const run = await runMemberAcquire({ controller: 'owner machine', namesController: false, memberPolicy: 'allow', newFolderStart: { on: 'owner machine', copy: false } });
  expect(run.approvals('requester'), JSON.stringify(run.outcome)).toEqual([]);
  expect(run.mints.filter(mint => mint.machineId === OWNER_MACHINE_ID), JSON.stringify(run.outcome)).toHaveLength(1);
}, 180_000);

it("copies the chosen folder into the new one when an Agent starts on the same computer", async () => {
  const run = await runMemberAcquire({ controller: 'member machine', namesController: false, memberPolicy: 'allow', newFolderStart: { on: 'member machine', copy: true } });
  const [ask] = run.approvals('requester');
  const decided = ask ? await run.approve(ask.id) : undefined;
  expect(run.spawned, JSON.stringify([run.outcome, decided])).toHaveLength(1);
  const { directory } = run.spawned[0]!.request;
  expect(directory).not.toBe(run.ownFolder);
  expect(await readFile(join(directory, 'notes.md'), 'utf8')).toBe('first version');
}, 180_000);
