import axios from 'axios';
import nacl from 'tweetnacl';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { createActionExecutor, computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeSchema } from '@happier-dev/protocol/actions/externalActionApi';
import { ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import { DiscussionSecondOpinionStartInputV1Schema } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { modelParticipantLaunchesEqual } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS, type SocketRpcRequestPayload } from '@happier-dev/protocol/socketRpc';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import * as installationStore from '@/daemon/identity/store';
import * as persistence from '@/persistence';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { logger } from '@/ui/logger';

import { machineRowKeysFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as requesterAccountOwner from './requesterAccountActionProjection';

import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { createDiscussion, postDiscussionMessage } from '../../../../server/sources/app/discussions/mutations';
import { createPresentUserSessionAccessAuthentication } from '../../../../server/sources/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '../../../../server/sources/storage/db';
import { registerDiscussionRoutes } from '../../../../server/sources/app/api/routes/discussions/registerDiscussionRoutes';

let homeDatabase: LightSqliteHarness;
beforeAll(async () => {
  homeDatabase = await createLightSqliteHarness({ tempDirPrefix: 'review-home-',
    env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1' } });
}, 120_000);
afterAll(async () => { await homeDatabase?.close(); });

let channel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>>;
beforeEach(async () => { channel = await createRequesterCurrentnessSocketHarness(); });
afterEach(async () => {
  requesterAccountOwner.resetVerifiedRequesterAccountSettingsCacheForTests();
  await channel.close();
  vi.restoreAllMocks();
});

it.each([
  { choice: 'Code', failure: null }, { choice: 'Code', failure: null, computer: 'other' }, { choice: 'Claude Preset', failure: null }, { choice: 'named model', failure: null },
  // A colleague's computer takes no reviewer yet. It says so before it looks for the Agent or installs it.
  { choice: 'Code', failure: 'install_needed', computer: 'colleague' },
  { choice: 'Code', failure: 'other_account', computer: 'other' },
  // One computer that knows its Home under a local name.
  { choice: 'Code', failure: null, profile: 'local' },
  { choice: 'Code', failure: 'offline' }, { choice: 'Code', failure: 'home_birth' },
  // Off before anything was sent there, and gone after it had started the reviewer.
  { choice: 'Code', failure: 'computer_off', computer: 'other' }, { choice: 'Code', failure: 'start_answer_lost', computer: 'other' },
] satisfies { choice: string; failure: string | null; computer?: 'other' | 'colleague'; profile?: 'local' }[])('replays an Agent approval into the installed $choice reviewer (failure: $failure, computer: $computer, profile: $profile)', async ({ choice, failure, computer, profile }) => {
  const { DiscussionMessageV1Schema } = await import('@happier-dev/protocol/discussions');
  const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
  const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
  const { registerSessionSpawnNewRpcHandlers } = await import('@/rpc/handlers/sessionLifecycle');
  const { createMachineSessionDirectTargetTransport } = await import('@/rpc/handlers/sessionServerStartLifecycleAdapter');
  const { createSpawnNewSessionLifecycleActionHandler } = await import('@/session/actions/lifecycle/createSpawnNewSessionLifecycleActionHandler');
  const { SESSION_RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
  const { registerDaemonContributionRegistryProjectionHandler } = await import('@/rpc/handlers/daemonContributionRegistryProjection');
  const { createFilesystemEffectAdmission } = await import('@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission');
  const { registerSessionCreationTargetPreparationRpc } = await import('@/session/creation/registerSessionCreationTargetPreparationRpc');
  const { createResolvedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
  const { resolveBuiltInContributions } = await import('@/plugins/projection/registry/resolveBuiltInContributions');
  const { SessionOwnerMetadataEnvelopeV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
  const { RpcHandlerManager } = await import('@/api/rpc/RpcHandlerManager');
  const machineAdmission = await import('@/api/machine/machineRpcAuthorization');
  const { createAvailableSessionSpawnMachineSnapshot } = await import('@/testkit/backends/apiSessionSocketHarness');
  const { createSessionNotificationContextFixture } = await import('@/testkit/backends/sessionFixtures');
  const { DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1 } = await import('@happier-dev/protocol/discussions/secondOpinion');
  const { artifactListResponse, artifactReadResponse } = await import('@/testkit/http/artifactHome');
  const { createCliApprovalsArtifactStore } = await import('@/session/actions/approvals/artifactStore');
  const { createDiscussionAgentPublisher, prepareApprovedDiscussionAgentPublication } = await import('@/discussions/discussionAgentPublisher');
  const { ProfileRecordV1Schema } = await import('@happier-dev/protocol/profiles/profileRecordV1');
  const { SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
  const { createSessionRoleContext } = await import('@/session/roles/sessionRoleContext');
  const { createRoleSourceReader } = await import('@/session/roles/roleSources');
  const { AsyncLocalStorage } = await import('node:async_hooks');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { prepareRequesterSessionBootstrap, lendRequesterSessionBootstrap } = await import('./requesterSessionCredentials');
  const { createDaemonApprovalExecutionAuthorizationPreparer } = await import('@/daemon/externalActions/approvalExecutionAuthorization');
  const { createInstalledAccountActionCustody } = await import('@/daemon/externalActions/installedAccountEncryption');
  const home = 'srv_fixture_home';
  const distinctProfiles = profile === 'local' || computer === 'other' && (!failure || failure === 'other_account');
  const serverId = distinctProfiles ? 'local-profile-a' : home;
  const receiverServerId = distinctProfiles && computer ? 'local-profile-b' : serverId;
  const url = channel.serverUrl;
  const sourceMachine = 'source-machine';
  const targetMachine = computer ? 'other-machine' : sourceMachine;
  const targetInstallation = computer ? 'other-installation' : 'source-installation';
  const sourceSession = failure === 'other_account' ? 'cmv3otheropinion' : profile ? 'cmv3localopinion' : 'cmv3sourceopinion';
  const sourceMessageId = failure === 'other_account' ? 'other-answer' : profile ? 'local-answer' : 'answer';
  const reviewerSession = profile ? 'local-reviewer-session' : 'reviewer-session';
  const slot = 'reviewed-slot';
  const accountId = failure === 'other_account' ? 'second-fixture-account' : profile ? 'local-fixture-account' : 'fixture-account';
  const otherAccountId = 'other-fixture-account';
  const tokenBody = Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url');
  const credentials = { token: `fixture.${tokenBody}.signature`, encryption: null };
  const installedAccountId = computer === 'colleague' ? 'owner' : accountId;
  const installedCredentials = { ...credentials, token: `fixture.${Buffer.from(JSON.stringify({ sub: installedAccountId })).toString('base64url')}.signature` };
  const sourceKeys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(52));
  const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(computer ? 53 : 52));
  const installation = { version: 1 as const, installationId: targetInstallation, createdAt: 1,
    publicKey: Buffer.from(keys.publicKey).toString('base64url'), privateKey: Buffer.from(keys.secretKey).toString('base64url') };
  const sourceInstallation = { version: 1 as const, installationId: 'source-installation', createdAt: 1,
    publicKey: Buffer.from(sourceKeys.publicKey).toString('base64url'), privateKey: Buffer.from(sourceKeys.secretKey).toString('base64url') };
  const receiving = new AsyncLocalStorage<boolean>();
  if (distinctProfiles) {
    vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockImplementation(async () => {
      const id = receiving.getStore() ? receiverServerId : serverId;
      return { schemaVersion: 6, onboardingCompleted: true, activeServerId: id,
        servers: { [id]: { id, name: id, serverUrl: url, webappUrl: url, createdAt: 1, updatedAt: 1 } } };
    });
    vi.spyOn(persistence, 'readSignedInHomeIdentityId').mockImplementation(id =>
      id === (receiving.getStore() ? receiverServerId : serverId) ? home : null);
  }
  vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockImplementation(() => receiving.getStore() ? installation : sourceInstallation);
  vi.spyOn(persistence, 'readStoredCredentials').mockImplementation(async () => receiving.getStore() ? installedCredentials : credentials);
  const { readMachineSecretGrantTestSeedForIdentity } = await import('@/deployments/secrets/machineSecretGrant.testkit');
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-opinion-replay-'));
  const presetRecord = ProfileRecordV1Schema.parse({ v: 1, id: 'review-preset', enabled: true, promptStack: [], secretBindings: {},
    definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: 'review-preset', name: 'Review',
      createdAt: 1, updatedAt: 1, preferredAgentTargetKey: 'agent:happier.agent.claude/claude' } } });
  const backendTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
  const metadata = { machineId: sourceMachine, path: '/source', flavor: 'codex' };
  const roles = createSessionRoleContext({ readMetadata: () => metadata,
    readOrganization: async () => ({ manager: null, origin: null }),
    readRoleSources: createRoleSourceReader({ accountId, readRawAccountSettings: async () => ({}) }),
    readAccountRoleOverrides: () => ({ status: 'ready', overrides: {} }) });
  const reviewerTarget = choice === 'Claude Preset'
    ? { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const
    : backendTarget;
  const launch = { executionTarget: { serverId: home, machineId: targetMachine }, directory: { kind: 'path', path: happyHomeDir },
    agentTarget: reviewerTarget,
    ...(choice === 'Claude Preset' ? { profileId: 'review-preset' } : {}) } as const;
  const selection = choice === 'named model' ? { kind: 'model', launch: { ...launch, modelSelection: { v: 2, updatedAt: 1,
    ref: { source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'fixture-codex' } } } } as const
    : { kind: 'agent', choice: { kind: 'preset',
    presetId: choice === 'Code' ? 'builtin:code' : 'review-preset', presetName: choice },
      placement: { executionTarget: launch.executionTarget, directory: launch.directory } } as const;
  const source = { kind: 'session', message: { kind: 'session', session: { serverId: home, sessionId: sourceSession }, messageId: sourceMessageId } } as const;
  const reviewer = { selection, participantSlotId: slot };
  const acceptedAudience = { audienceAccountIds: [accountId], missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: true } };
  const preview = { source, sourceAudienceAccountIds: [accountId], sourceContentReady: true,
    discussionAudienceAccountIds: [accountId], missingDiscussionSourceAccountIds: [], discussionDisclosure: { ok: true }, canGrantSource: true,
    publisher: { sessionId: sourceSession, answerPolicy: 'when_addressed', audienceAccountIds: [accountId], disclosure: { ok: true } },
    reviewers: [{ ...reviewer, sourceAccess: 'read', runtimeAccountId: accountId, ...acceptedAudience }] };
  const input = DiscussionSecondOpinionStartInputV1Schema.parse({ intent: 'ask', source, title: 'Review', question: 'Check this',
    publisherSessionId: sourceSession, reviewers: [reviewer], confirmedPreview: preview,
    retry: { creationLocalId: 'opinion-create', quoteLocalId: 'opinion-quote', questionLocalId: 'opinion-question' } });
  const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId: 'reviewed-opinion',
    target: { kind: 'machine', machineId: sourceMachine }, input });
  const caller = { kind: 'session', sessionId: sourceSession, starterDepth: 0, turnDepth: 0 } as const;
  const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'opinion-root', binding: {
    accountId, custodianAccountId: accountId, authentication: { kind: 'account', tokenEpoch: 1 },
    serverIdentityId: home, machineId: sourceMachine, installationId: 'source-installation', accountEncryptionMode: 'plain',
    actionId: 'discussion.second_opinion.start', requestId: envelope.requestId, target: envelope.target,
    sessionActionSource: { machineId: sourceMachine, installationId: 'source-installation' },
    sessionActionOrigin: { v: 1, caller, sourceTurnId: 'original-turn', callerPermissionMode: 'default', requestId: envelope.requestId },
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const diagnostic = vi.spyOn(logger, 'infoFile');
  const warnings = vi.spyOn(logger, 'warnLocalFile');
  let admitted: Awaited<ReturnType<typeof requesterAccountOwner.admitRequesterAccountActionContext>>;
  let releaseSource: (() => Promise<void>) | undefined;
  let closeHome: (() => Promise<void>) | undefined;
  try {
    const homeRoutes = distinctProfiles ? await (async () => {
      const app = createAuthenticatedTestApp();
      closeHome = () => app.close();
      registerDiscussionRoutes(app);
      await db.account.createMany({ data: [{ id: accountId, encryptionMode: 'plain' }, ...(failure === 'other_account' ? [{ id: otherAccountId, encryptionMode: 'plain' }] : [])] });
      await db.session.create({ data: { id: sourceSession, accountId, tag: sourceSession, encryptionMode: 'plain',
        metadata: JSON.stringify({ t: 'plain', v: metadata }) } });
      await db.sessionMessage.create({ data: { id: sourceMessageId, sessionId: sourceSession, seq: 1, messageRole: 'agent',
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Actual source answer' } } } } });
      return app;
    })() : null;
    const currentness = { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
    const target = { actorAccountId: accountId, custodianAccountId: installedAccountId, machineId: targetMachine,
      installationId: installation.installationId, role: computer === 'colleague' ? 'use' : 'manage', encryptionMode: 'plain' } as const;
    const machine = { ...createAvailableSessionSpawnMachineSnapshot(targetMachine), kind: 'persistent', active: true, activeAt: Date.now(), installationId: installation.installationId,
      storageMode: 'plain', dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      access: { custodian: { accountId: target.custodianAccountId, displayName: 'Installed owner' }, role: target.role,
        resourceMode: 'plain', accessState: 'ready' }, ...machineRowKeysFixture(keys, installation.installationId) };
    const launchRequests: unknown[] = [];
    const receiverResults: unknown[] = [];
    let preflightResult: unknown;
    let foreignStatus: number | undefined;
    const projections: unknown[] = [];
    const localMethods: string[] = [];
    const localTransport = { machineId: targetMachine, invoke: (method: string, ...args: [unknown, Parameters<InstanceType<typeof RpcHandlerManager>['invokeLocal']>[2]?]) => {
      localMethods.push(method);
      return receiver.invokeLocal(method, ...args).then(result => {
        if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
          const projection = result && typeof result === 'object' ? Reflect.get(result, 'projection') : undefined;
          projections.push({ agents: Object.keys(projection?.agentsById ?? {}) });
        }
        return result;
      });
    } };
    const spawnLifecycleHandler = createSpawnNewSessionLifecycleActionHandler({ serverId: receiverServerId, spawnSession: async options => {
        launchRequests.push(options);
        return { type: 'success', sessionId: reviewerSession,
          sessionCreationOutcome: { disposition: 'created', organizationPlacement: { folderId: null, tagIds: [] } } };
    } });
    const launchTransport = createMachineSessionDirectTargetTransport({ machineId: targetMachine, spawnLifecycleHandler,
      readMachineMetadataSnapshot: () => ({ status: 'ready', metadata: {} }) });
    const receiver: InstanceType<typeof RpcHandlerManager> = new RpcHandlerManager({ scopePrefix: targetMachine, localMachineId: targetMachine, encryptionMode: 'plain',
      authorizeRequest: request => machineAdmission.authorizeMachineRpcRequest(request, {
        machineId: targetMachine, resolveCustodianAccountId: async () => target.custodianAccountId,
        resolveInstallationId: () => installation.installationId,
        verifyMachineAdmission: request => machineAdmission.verifyMachineRpcAdmissionCurrent({ ...request,
          privateKey: keys.secretKey, daemonToken: installedCredentials.token, serverHttpBaseUrl: url }) }),
      prepareRequesterAccountContext: request => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({
        ...request, purpose: request.purpose ?? { kind: 'external_action' }, machineId: targetMachine, serverId: receiverServerId,
        serverHttpBaseUrl: url, resolveCurrentMachineExecutionOriginContext: async () => ({ machineId: targetMachine, serverIdentityId: home }),
        ownCredentials: installedCredentials,
        createExecutor: (requester, identity) => createCliActionExecutorFromCredentials({
          credentials: requester.credentials, serverId: receiverServerId, serverApiUrl: url, serverIdentityId: home, machineId: targetMachine,
          externalActionMachineInstallationId: identity.installationId, externalActionMachineRequestPrivateKey: identity.privateKey,
          sessionSpawnDirectTargetTransport: launchTransport,
          readHostedSessionMetadata: sessionId => sessionId === sourceSession ? metadata : undefined,
          machineActionDirectTargetTransport: localTransport,
        }),
      }) });
    registerSessionSpawnNewRpcHandlers({ rpcHandlerManager: receiver, sessionSpawnDirectTargetTransport: launchTransport,
      sessionCreationInstallation: installation,
      requesterBootstrapBoundary: { installedCredentials, serverId: receiverServerId, serverHttpBaseUrl: url, happyHomeDir,
        getObservedServerIdentityId: () => home, readInstallation: async () => ({ machineId: targetMachine, identity: installation }),
        spawnLifecycleHandler },
      machineActionDirectTargetTransport: localTransport });
    registerDaemonContributionRegistryProjectionHandler(receiver, {
      resolveRegistry: async () => createResolvedContributionRegistry(resolveBuiltInContributions({
        pluginIds: ['happier.agent.codex', 'happier.agent.claude'],
      })),
      resolveGeneration: async () => 1,
      resolvePluginProjectionExecutionOriginContext: () => ({ machineId: targetMachine, serverIdentityId: home }),
    });
    receiver.registerHandler(RPC_METHODS.CAPABILITIES_DETECT, (request: { requests: { id: string }[] }) => ({
      protocolVersion: 1, results: Object.fromEntries(request.requests.map(({ id }) => [id, { ok: true, checkedAt: 1, data: {
        installed: failure !== 'install_needed', version: null, latestVersion: null, update: { supported: false, command: null },
        signIn: { status: 'signedIn', loginSupport: 'unsupported' }, platform: { supported: true },
        install: { available: failure === 'install_needed', mode: failure === 'install_needed' ? 'managed' : 'none', sizeBytes: null, guideUrl: null }, dependencies: [],
      } }])),
    }));
    registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: receiver,
      directoryPreflightAdmission: createFilesystemEffectAdmission({
        readAgentIsolation: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
        resolveHomeServerIdentityId: async () => home,
        resolveHostIdentity: async () => ({ machineId: targetMachine, installationId: installation.installationId, custodianAccountId: installedAccountId }),
        resolveSessionRequester: async () => null,
        executeNativeRpc: async () => { throw new Error('This computer does not separate its Agents'); },
      }) });
    const preflight = RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT;
    const paths: string[] = [];
    const creationIds: unknown[] = [];
    const methods: string[] = [];
    let bornSession: Record<string, unknown> | undefined;
    let accessKey: { data: unknown } | null = null;
    let discussion: Record<string, unknown> | null = null;
    let discussionId = 'created-opinion';
    let quoteId = 'quote';
    let reserved: Record<string, unknown> | null = null;
    const messages: ReturnType<typeof DiscussionMessageV1Schema.parse>[] = [];
    let publisherParticipant: Record<string, unknown> | null = null;
    const agentAuthor = { authorAccountId: accountId, accountActor: { v: 1, accountId, profile: null },
      producerV1: { v: 1, kind: 'agent', sessionId: sourceSession } } as const;
    const features = { features: { sessions: { enabled: true, conversations: { enabled: true } },
      sharing: { enabled: true, session: { enabled: true } } },
      capabilities: { serverIdentity: { serverIdentityId: home }, encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } };
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(features), { status: 200 })));
    let interrupted = failure === 'computer_off' || failure === 'start_answer_lost';
    const artifacts = new Map<string, { id: string } & Record<string, unknown>>();
    const respond = async (method: string, rawUrl: string, body: unknown) => {
      const path = new URL(rawUrl).pathname;
      if (typeof body === 'string') body = JSON.parse(body);
      paths.push(`${method} ${path}`);
      const answer = (data: unknown) => ({ status: 200, data });
      if (path.includes('/messages/by-local-id/approval-result')) return { status: 404, data: {} };
      if (path.startsWith('/v1/artifacts')) {
        if (path === '/v1/artifacts' && method === 'GET') return answer(artifactListResponse(rawUrl, [...artifacts.values()]));
        const data = (typeof body === 'string' ? JSON.parse(body) : body) as Record<string, unknown>;
        if (path === '/v1/artifacts/read' && method === 'POST') return artifactReadResponse(data, id => artifacts.get(id) ?? null);
        if (path === '/v1/artifacts' && method === 'POST' && typeof data.id === 'string') {
          const { idScope: _scope, expectedOwnerContentPublicKeyFingerprint: _expected, ...stored } = data;
          const row = { ...stored, id: data.id, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
            publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
          artifacts.set(row.id, row);
          return answer(row);
        }
        const id = decodeURIComponent(path.split('/').at(-1)!);
        const row = artifacts.get(id);
        if (!row) return { status: 404, data: { error: 'not_found' } };
        if (method === 'GET') return answer(row);
        Object.assign(row, { header: data.header, body: data.body, headerVersion: Number(row.headerVersion) + 1,
          bodyVersion: Number(row.bodyVersion) + 1, seq: Number(row.seq) + 1, updatedAt: Number(row.updatedAt) + 1 });
        return answer({ success: true, headerVersion: row.headerVersion, bodyVersion: row.bodyVersion });
      }
      if (path === '/v1/account/entity-rows/profiles/records/read') return answer({
        row: { status: 'present', revision: 1, content: { t: 'plain', v: presetRecord } }, transferControl: { status: 'absent' },
      });
      if (path === '/v1/account/entity-rows/acp') return answer({ status: 'absent' });
      if (path === '/v1/account/entity-rows/prompt-library') return answer({ status: 'listed', rows: [] });
      if (path === '/v1/kv') return answer({ values: [] });
      if (path === '/v1/home/governance/get') return answer({ homeDefaults: null });
      if (path === '/v1/account/entity-rows/connected-accounts/purposes') return answer({ status: 'present', revision: 1,
        content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } } });
      if (path === '/v2/sessions/query') return answer({ sessions: [], hasNext: false });
      if (path === '/v2/sessions/lookup-by-tags') return answer({ sessions: bornSession ? [bornSession] : [] });
      if (path === '/v1/sessions' && method === 'POST' && body && typeof body === 'object') {
        if (failure === 'home_birth') return { status: 401, data: { error: 'invalid_token' } };
        const ownerMetadata = SessionOwnerMetadataEnvelopeV1Schema.parse(Reflect.get(body, 'ownerMetadata'));
        const shared = Reflect.get(body, 'sharedMetadata');
        bornSession = { ...createSessionNotificationContextFixture(reviewerSession), metadataLayoutVersion: 1,
          metadata: shared.ciphertext, ownerMetadata, encryptionMode: 'plain', dataEncryptionKey: null };
        expect(Reflect.get(body, 'discussionParticipant')).toMatchObject({ discussionId, participantSlotId: slot });
        // The Home admits only the launch its slot stored.
        if (!modelParticipantLaunchesEqual(reserved?.launch, Reflect.get(body, 'discussionParticipantLaunch'))) {
          return { status: 401, data: { error: 'invalid_token' } };
        }
        expect(reserved).not.toBeNull();
        if (homeRoutes) {
          await db.$transaction(async tx => {
            await tx.session.create({ data: { id: reviewerSession, accountId, tag: reviewerSession,
              encryptionMode: 'plain', metadata: JSON.stringify({ t: 'plain', v: {} }), originKind: 'discussion',
              originDiscussionId: discussionId, originDiscussionParticipantSlotId: slot } });
            await tx.discussionParticipant.update({ where: { discussionId_participantSlotId: {
              discussionId, participantSlotId: slot,
            } }, data: { sessionId: reviewerSession } });
          });
        }
        if (reserved) reserved.sessionId = reviewerSession;
        return answer({ created: true, session: bornSession });
      }
      if (path === `/v1/access-keys/${reviewerSession}/${targetMachine}`) {
        if (method === 'GET') return answer({ accessKey });
        accessKey = { data: Reflect.get(body as object, 'data') };
        return answer({ success: true, accessKey });
      }
      if (path === '/v1/plugins/availability/intents/list') return answer({ availabilityCursor: 0, pluginIds: [], intentReads: [], failedPluginIds: [] });
      if (path === '/v1/features') return answer(features);
      if (path === '/v1/automations/actions/index') return answer({ v: 1, rows: [] });
      if (path === '/v1/account/profile') return answer({ id: accountId });
      if (path === '/v2/account/settings') return answer({ content: { t: 'plain', v: {} }, version: 1 });
      if (path === '/v1/account/encryption') return answer({ mode: 'plain', updatedAt: 1 });
      if (path.endsWith('/execution-authorization/verify')) return answer({ ok: true });
      if (path === '/v1/account/encryption/currentness') return answer(currentness);
      if (path === `/v1/machines/${targetMachine}`) return answer({ machine });
      if (path === `/v1/machines/${targetMachine}/admission/verify`) return answer({ v: 1, ok: true });
      if (path === ACCOUNT_SIGN_INS_OTHER_COMPUTER_HTTP_PATH_V1) return answer({ token: credentials.token });
      if (path === `/v2/sessions/${sourceSession}`) return answer({ session: { ...createSessionNotificationContextFixture(sourceSession),
        active: true, encryptionMode: 'plain', metadata: JSON.stringify(metadata) } });
      if (path === `/v1/sessions/${sourceSession}/messages`) return answer({ messages: [{
        id: sourceMessageId, localId: sourceMessageId, seq: 1, messageRole: 'agent', createdAt: 1,
        content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Actual source answer' } } },
      }], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null });
      if (path === DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1) return answer({ ok: true, value: input.confirmedPreview });
      if (homeRoutes && (path === '/v1/discussions' || path.startsWith('/v1/discussions/'))) {
        const foreignRead = failure === 'other_account' && receiving.getStore() && method === 'GET'
          && path === `/v1/discussions/${discussionId}` && methods.includes(`${targetMachine}:${RPC_METHODS.SESSION_SPAWN_NEW}`);
        const response = await homeRoutes.inject({ method: method as 'GET' | 'POST', url: path + new URL(rawUrl).search,
          headers: { 'x-test-user-id': foreignRead ? otherAccountId : accountId },
          ...(body === undefined ? {} : { payload: body as object }) });
        const data = response.json();
        if (foreignRead) foreignStatus = response.statusCode;
        if (data.modelParticipant) reserved = data.modelParticipant;
        if (method === 'POST' && path === `/v1/discussions/${discussionId}/messages` && response.statusCode === 200) {
          messages.push(DiscussionMessageV1Schema.parse(data.message));
        }
        return { status: response.statusCode, data };
      }
      if (path === '/v1/discussions' && method === 'POST' && body && typeof body === 'object') {
        const first = Reflect.get(body, 'firstMessage');
        const latest = { id: 'quote', seq: 1, createdAt: 1, localId: first.localId,
          ...agentAuthor };
        const message = DiscussionMessageV1Schema.parse({
          ...latest, discussionId: 'created-opinion', content: first.content, mentionedAccountIds: [],
        });
        messages.push(message);
        creationIds.push(Reflect.get(body, 'creationLocalId'));
        discussion = { id: 'created-opinion', ownerAccountId: accountId, encryptionMode: 'plain', anchor: Reflect.get(body, 'anchor') ?? null,
          access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: Reflect.get(body, 'creationLocalId'),
          titleContent: Reflect.get(body, 'titleContent'), latestMessage: latest, messageSeq: 1,
          lastReadSeq: 0, unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [], archivedAt: null,
          capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true, manageAccess: true, leave: false } };
        return answer({ discussion, firstMessage: message });
      }
      if (path === '/v1/discussions' && method === 'GET') return answer({ discussions: discussion ? [discussion] : [], nextCursor: null });
      if (path === '/v1/discussions/created-opinion') return answer({ discussion });
      if (path === '/v1/discussions/created-opinion/messages') {
        return answer({ messages, hasMoreOlder: false, messageSeq: messages.length });
      }
      if (path === `/v2/sessions/${reviewerSession}`) return answer({ session: bornSession });
      const roster = { discussionId: 'created-opinion', ownerAccountId: accountId, access: 'owner', grants: [],
        participants: [...(publisherParticipant ? [publisherParticipant] : []), ...(reserved ? [reserved] : [])] };
      if (path === '/v1/discussions/created-opinion/participants') return answer(roster);
      if (path === '/v1/discussions/created-opinion/participants/invite' && body && typeof body === 'object') {
        const participant = Reflect.get(body, 'participant');
        if (participant?.kind === 'session' && participant.sessionId === sourceSession) {
          publisherParticipant = { participant, answerPolicy: Reflect.get(body, 'answerPolicy'), createdAt: 1 };
        } else if (participant?.kind === 'model' || participant?.kind === 'agent') {
          reserved = { participant: { kind: 'model', participantSlotId: participant.participantSlotId },
            launch: { ...(participant.launch ?? launch), permissionMode: 'read-only' }, sessionId: null, createdAt: 1, answerPolicy: 'when_addressed' };
        }
        return answer({ discussionId: 'created-opinion', ownerAccountId: accountId, access: 'owner', grants: [], changed: true,
          ...(reserved ? { modelParticipant: reserved } : {}) });
      }
      throw new Error(`Unhandled fixture transport ${method} ${path}`);
    };
    vi.spyOn(axios, 'get').mockImplementation((path: string) => respond('GET', path, undefined));
    vi.spyOn(axios, 'post').mockImplementation((path: string, body: unknown) => respond('POST', path, body));
    vi.spyOn(axios, 'put').mockImplementation((path: string, body: unknown) => respond('PUT', path, body));
    vi.spyOn(axios, 'request').mockImplementation(request => respond(request.method?.toUpperCase() ?? 'GET', request.url!, request.data));
    admitted = await requesterAccountOwner.admitRequesterAccountActionContext({ authorization: root,
      credentials, serverId, serverIdentityId: home, serverHttpBaseUrl: url, isCurrent: async () => true });
    if (!admitted) throw new Error('Missing fixture requester custody');
    channel.server.on('connection', socket => socket.on(SOCKET_RPC_EVENTS.CALL,
      (payload: SocketRpcRequestPayload, ack: (value: unknown) => void) => {
        methods.push(payload.method);
        if (payload.method === `${sourceSession}:${SESSION_RPC_METHODS.SESSION_AGENT_START_SELECTION_READ_V1}`) {
          ack({ ok: true, result: { sessionId: sourceSession, turnId: 'original-turn', selection: { status: 'applied',
            backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
            modelId: null, connectedServices: null } } });
          return;
        }
        const offline = { ok: false, error: 'Machine offline', errorCode: 'target_unavailable', effectAttempted: false,
          machineAvailabilityDiagnostic: { reason: 'machine_offline', requiredFact: 'machine_online', remedy: 'reconnect_machine' } };
        if (interrupted && failure === 'computer_off' && payload.method.startsWith(`${targetMachine}:`)) { ack(offline); return; }
        const readMethod = RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE;
        if (payload.method === `${targetMachine}:${readMethod}`) {
          void runWithServerHttpBaseUrl(url, () => receiver.invokeLocal(readMethod, payload.params))
            .then(result => ack({ ok: true, result }), error => ack({ ok: false,
              error: error instanceof Error ? error.name : 'Fixture read transport rejected' }));
          return;
        }
        if (![RPC_METHODS.SESSION_SPAWN_NEW, preflight].some(method => payload.method === `${targetMachine}:${method}`) || !payload.externalActionExecution) {
          ack({ ok: false, error: 'Unhandled fixture RPC' });
          return;
        }
        if (failure === 'offline' && payload.method === `${targetMachine}:${RPC_METHODS.SESSION_SPAWN_NEW}`) {
          ack(offline);
          return;
        }
        const { method, params, externalActionExecution, originalActionEnvelope } = payload;
        const requestId = payload.requestId!;
        void receiving.run(true, () => runWithServerHttpBaseUrl(url, () => receiver.handleRequest({ method, params, requestId, callerAuthority: 'account_automation', sessionActionOrigin: externalActionExecution.authorization.binding.sessionActionOrigin,
          originalActionEnvelope, callerInputAuthorization: externalActionExecution.authorization, machineAdmission: target,
          workspaceSyncSourceExecution: { method, params, requestId, originalActionEnvelope, externalActionExecution },
        }, undefined, 'authenticated_home_socket'))).then(result => {
          receiverResults.push(result);
          if (method.endsWith(preflight)) preflightResult = result;
          ack(interrupted && failure === 'start_answer_lost' && method.endsWith(RPC_METHODS.SESSION_SPAWN_NEW)
            ? { ok: false, error: 'RPC target disconnected after request submission', errorCode: 'outcome_unknown' } : { ok: true, result }); }, () => {
          ack({ ok: false, error: 'Unexpected fixture receiver rejection' });
        });
      }));
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: sourceSession }, actionId: 'discussion.second_opinion.start', actionArgs: input,
      summary: 'Review the source answer', approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent',
        caller, callerPermissionMode: 'default', sessionInputSource: { sourceSessionId: sourceSession, sourceTurnId: 'original-turn',
          sourceInputId: 'original-input', via: 'action' },
        serverId, serverIdentityId: home, accountId, machineId: sourceMachine, sessionId: sourceSession,
        actionId: 'discussion.second_opinion.start', requestId: envelope.requestId, target: envelope.target,
        externalActionExecutionAuthorization: admitted.authorization, originalActionEnvelope: envelope } });
    const result = await runWithServerHttpBaseUrl(url, async () => {
      const sourceAttribution = { serverId, accountId, machineId: sourceMachine, installationId: sourceInstallation.installationId };
      const preparedSource = await prepareRequesterSessionBootstrap({ credentials, attribution: sourceAttribution,
        admittedAccount: admitted, homeServerIdentityId: home, ownRequestEvidence: { kind: 'admitted' },
        boundary: { serverId, serverHttpBaseUrl: url, happyHomeDir },
        verifyMachineAdmissionCurrent: async () => true, boundSessionId: sourceSession });
      if (!preparedSource) throw new Error('Missing fixture source Session custody');
      const sourceHost = lendRequesterSessionBootstrap(preparedSource);
      releaseSource = sourceHost.release;
      const resolveSourceOrigin = async () => ({ machineId: sourceMachine, serverIdentityId: home });
      const store = createCliApprovalsArtifactStore({ credentials, serverId, serverIdentityId: home, serverHttpBaseUrl: url });
      const { artifactId } = await store.approvalsCreate({ request, serverId });
      const approved = await store.approvalsUpdate({ artifactId, serverId, request: { ...request, status: 'approved',
        updatedAtMs: 2, decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user', decidingAccountId: accountId } } });
      expect(approved).toMatchObject({ ok: true });
      const publisher = createDiscussionAgentPublisher({
        serverId, serverUrl: url, machineId: sourceMachine, readOwnerAccountCredentials: async () => credentials,
        isApprovalExecutionOriginCurrent: async () => true,
        executeSourceAction: (actionId, input, context) => executor.execute(actionId, input, context),
        session: { sessionId: sourceSession, postAgentDiscussionMessage: async publication => {
          if (homeRoutes) {
            const actor = {
              actorAccountId: accountId,
              authentication: createPresentUserSessionAccessAuthentication(),
              producer: { v: 1 as const, kind: 'agent' as const, sessionId: sourceSession,
                ...(publication.sourceSession ? { sourceSession: publication.sourceSession } : {}),
                ...(publication.runId ? { runId: publication.runId } : {}),
                ...(publication.toolCallId ? { toolCallId: publication.toolCallId } : {}) },
            };
            if ('operation' in publication) {
              const result = await createDiscussion({ ...actor, request: publication.request });
              if (!result.ok) return { v: 1, ok: false, error: result.error };
              discussionId = result.value.discussion.id;
              quoteId = result.value.firstMessage.id;
              messages.push(result.value.firstMessage);
              return { v: 1, ok: true, value: result.value };
            }
            const result = await postDiscussionMessage({ ...actor, discussionId: publication.discussionId, request: publication.request });
            if (!result.ok) return { v: 1, ok: false, error: result.error };
            messages.push(result.value.message);
            return { v: 1, ok: true, value: result.value };
          }
          if ('operation' in publication) {
            const response = await respond('POST', url + '/v1/discussions', publication.request);
            return { v: 1, ok: true, value: response.data };
          }
          const message = DiscussionMessageV1Schema.parse({
            id: 'question', seq: 2, createdAt: 2, discussionId: publication.discussionId, localId: publication.request.localId,
            content: publication.request.content, replyTarget: publication.request.replyTarget, mentionedAccountIds: [], ...agentAuthor,
          });
          messages.push(message);
          return { v: 1, ok: true, value: { message, messageSeq: 2 } };
        } },
      });
      const executor = createActionExecutor({
        ...createCliActionDeps({ credentials, token: credentials.token, sessionId: sourceSession,
          mode: 'plain', ctx: null, serverId, serverIdentityId: home, serverHttpBaseUrl: url,
          externalActionMachineInstallationId: 'source-installation', externalActionMachineRequestPrivateKey: sourceKeys.secretKey,
          getCurrentSessionBackendTarget: () => backendTarget, getSessionRoleContext: () => roles,
          getCurrentAppliedChildSelection: async () => ({ status: 'applied', backendTarget, modelId: 'fixture-codex',
            modelSelection: { source: 'native', agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'fixture-codex' }, connectedServices: null }),
          postAgentDiscussionMessage: async (request, options) => {
            const publication = prepareApprovedDiscussionAgentPublication({ request, replay: options?.approvedActionReplay });
            return publication ? await publisher(publication, { callerAuthority: 'present_user', signal: options?.signal })
              : { v: 1, ok: false, error: 'discussion_post_denied' };
          } }),
        ...store, isApprovalExecutionOriginCurrent: async () => true,
        prepareApprovalExecutionAuthorization: createDaemonApprovalExecutionAuthorizationPreparer({
          machineId: sourceMachine, serverId, serverBaseUrl: url, installedAccountId: accountId,
          resolveCurrentMachineExecutionOriginContext: resolveSourceOrigin,
          daemonWorkSignal: new AbortController().signal,
          receivingCustody: createInstalledAccountActionCustody(credentials, accountId),
          prepareRequesterAccountContext: request => requesterAccountOwner.prepareInstalledRequesterAccountActionContext({
            ...request, purpose: request.purpose ?? { kind: 'external_action' }, machineId: sourceMachine,
            serverId, serverHttpBaseUrl: url, ownCredentials: credentials,
            resolveCurrentMachineExecutionOriginContext: resolveSourceOrigin,
            resolveRequesterSessionBootstrap: async sessionId => sessionId === sourceSession
              ? { ...sourceHost.bootstrap, release: sourceHost.bootstrap.retain!() } : null,
            createExecutor: () => executor,
          }),
        }),
      });
      const replay = () => executor.replayApprovedApprovalRequest({
        artifactId, callerAuthority: 'present_user', currentAccount: { accountId, serverId, serverIdentityId: home },
      });
      const result = await replay();
      if (interrupted) {
        expect(launchRequests).toHaveLength(failure === 'computer_off' ? 0 : 1);
        expect(result).toMatchObject({ ok: true, result: failure === 'computer_off'
          ? { status: 'failed', execution: { errorCode: 'machine_offline', details: { failure: { details: { machineId: targetMachine } } } } }
          : { status: 'outcome_unknown', execution: { errorCode: 'outcome_unknown' } } });
        // The computer is back and the Agent asks again with the ids it kept.
        interrupted = false;
        const again = ExternalActionRequestEnvelopeSchema.parse({ ...envelope, requestId: 'asked-again' });
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ ...root, token: 'opinion-root-again', binding: { ...root.binding,
          requestId: again.requestId, sessionActionOrigin: { ...root.binding.sessionActionOrigin, requestId: again.requestId },
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(again) } });
        const askedAgain = ApprovalRequestV2Schema.parse({ ...request, executionOriginV1: { ...request.executionOriginV1, requestId: again.requestId,
          externalActionExecutionAuthorization: authorization, originalActionEnvelope: again } });
        const { artifactId: againId } = await store.approvalsCreate({ request: askedAgain, serverId });
        await store.approvalsUpdate({ artifactId: againId, serverId, request: { ...askedAgain, status: 'approved',
          updatedAtMs: 2, decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user', decidingAccountId: accountId } } });
        expect(await executor.replayApprovedApprovalRequest({ artifactId: againId, callerAuthority: 'present_user',
          currentAccount: { accountId, serverId, serverIdentityId: home } })).toMatchObject({ ok: true, result: { status: 'executed' } });
        expect(launchRequests).toHaveLength(1);
        expect(new Set(creationIds)).toEqual(new Set(['opinion-create']));
        expect(messages.filter(message => message.localId === 'opinion-question')).toHaveLength(1);
        return null;
      }
      if (!failure && result.ok && Reflect.get(Object(result.result), 'status') === 'executed') {
        expect(await replay()).toMatchObject({ ok: true, result: { status: 'executed' } });
      }
      return result;
    });
    if (!result) return;
    const outcome = result.ok && result.result && typeof result.result === 'object'
      ? { status: Reflect.get(result.result, 'status'), execution: Reflect.get(result.result, 'execution'),
        action: Reflect.get(result.result, 'actionExecutionStatus'), keys: Object.keys(result.result) } : result;
    expect(methods, JSON.stringify({ outcome, paths, receiverResults, warnings: warnings.mock.calls.map(([message, details]) => ({ message, details })),
      targetRefusals: diagnostic.mock.calls.filter(([message]) => message === '[MachineRPC] exact target refused').map(([, details]) => details) })).toContain(`${targetMachine}:${RPC_METHODS.SESSION_SPAWN_NEW}`);
    const failureContext = JSON.stringify({ outcome, paths, methods, localMethods, receiverResults, projections });
    if (distinctProfiles) {
      expect(preflightResult, failureContext).toBeDefined();
      expect(preflightResult, failureContext).not.toHaveProperty('errorCode');
    }
    if (failure === 'other_account') {
      expect(foreignStatus).toBe(404);
      expect(receiverResults.at(-1)).toMatchObject({ errorCode: 'RPC_FORBIDDEN', effectAttempted: false });
      expect(launchRequests).toEqual([]);
      expect(outcome).toMatchObject({ status: 'failed', execution: {
        errorCode: 'RPC_FORBIDDEN', failureCause: { phase: 'rpc.admission.discussion_resource' },
      } });
      return;
    }
    if (failure === 'home_birth') {
      expect(paths).toContain('POST /v1/sessions');
      expect(launchRequests).toEqual([]);
      expect(messages.map(message => message.localId)).toEqual(['opinion-quote']);
      expect(outcome, failureContext).toMatchObject({ status: 'failed', execution: {
        errorCode: 'permission_denied', failureCause: { phase: 'session.spawn_new', errorCode: 'invalid_token', httpStatus: 401 },
      } });
      return;
    }
    if (failure === 'install_needed') {
      expect(outcome, failureContext).toMatchObject({ status: 'failed', execution: { errorCode: 'target_unavailable', details: { stage: 'invite' } } });
      expect({ launchRequests, localMethods }).toEqual({ launchRequests: [], localMethods: [] });
      return;
    }
    if (failure === 'offline') {
      expect(launchRequests).toEqual([]);
      expect(messages.map(message => message.localId)).toEqual(['opinion-quote']);
      expect(outcome, failureContext).toMatchObject({ status: 'failed', execution: { errorCode: 'machine_offline', failureCause: { errorCode: 'machine_offline' } } });
      return;
    }
    expect(launchRequests, failureContext).toMatchObject([{
      permissionMode: 'read-only',
      backendTarget: { kind: 'backend', backendId: reviewerTarget.identity.localId, sourceKind: 'built_in' },
      ...(choice === 'Claude Preset' ? { profileId: 'review-preset' } : {}),
    }]);
    expect(outcome, failureContext).toMatchObject({ status: 'executed', execution: { ok: true } });
    expect(messages.map(message => message.localId)).toEqual(['opinion-quote', 'opinion-question']);
    expect(messages[1]).toMatchObject({
      content: { t: 'plain', v: { parts: [
        { t: 'mention', participant: { kind: 'session', sessionId: reviewerSession } },
        { t: 'text', text: ' Check this' },
      ] } },
      replyTarget: { kind: 'message', messageId: quoteId },
    });
  } finally {
    await releaseSource?.();
    await closeHome?.();
    await admitted?.dispose();
    await rm(happyHomeDir, { recursive: true, force: true });
  }
}, 120_000);
