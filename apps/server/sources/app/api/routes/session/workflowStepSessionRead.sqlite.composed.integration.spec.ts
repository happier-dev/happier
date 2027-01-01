import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import tweetnacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import {
  encodeExternalActionResolvedTargetV1,
  type ExternalActionTargetV1,
} from '@happier-dev/protocol/actions';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { buildTrustedHostSessionInputAdmissionV1, SESSION_INPUT_AUTHORITY_META_KEY, SESSION_INPUT_REQUEST_META_KEY } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { sealWorkflowStepSessionBirthV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { Socket } from 'socket.io';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { encrypt } from '../../../../../../cli/src/api/encryption';
import { enqueueSessionPendingByMachineOnSocket } from '../../../../../../cli/src/api/machine/enqueueSessionPendingByMachine';
import { admitAcceptedWorkflowRunAuthorization } from '../../../../../../cli/src/daemon/sessionEncryption/acceptedWorkflowRunAuthorization';
import { createCliActionDeps } from '../../../../../../cli/src/session/actions/createCliActionDeps';
import { sendSessionMessage } from '../../../../../../cli/src/session/services/sendSessionMessage';
import { featuresRoutes } from '@/app/api/routes/features/featuresRoutes';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { registerAccountSettingsRoutes } from '@/app/api/routes/account/registerAccountSettingsRoutes';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { writeSessionDataKeyEnvelopeInTx } from '@/app/session/encryption/sessionDataKeyEnvelopePersistence';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { registerHomeSettingsRoutes } from '@/app/api/routes/home/homeSettingsRoutes';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { registerAutomationActionIndexRoutes } from '@/app/api/routes/automations/registerAutomationActionIndexRoutes';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { createAuthenticatedFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { sessionRoutes } from '@/app/api/routes/session/sessionRoutes';
import { ensureOtherComputerSignInInTx, revokeAccountSignInInTx } from '@/app/auth/accountSignIns';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { inTx } from '@/storage/inTx';
import { createSignedPluginInstallationPublisherHeader } from '@/testkit/pluginInstallationPublisherTestkit';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';

let harness: LightSqliteHarness;
beforeAll(async () => {
  harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-workflow-step-session-', initAuth: true, initEncrypt: true,
    env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
}, 120_000);
afterAll(async () => { await harness?.close(); });

type Grant = Parameters<typeof auth.createApiToken>[0]['grant'];
type App = Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0];
const START = 'workflow.run.start';
const MESSAGES = (id: string) => `/v1/sessions/${id}/messages`;
const DETAIL = (id: string) => `/v2/sessions/${id}`;

const createAccount = (homeRole: 'owner' | 'member' = 'member') => db.account.create({ data: { publicKey: null, encryptionMode: 'plain', homeRole } });
const createSession = async (accountId: string, machineId?: string) => (await db.session.create({ data: { accountId, tag: crypto.randomUUID(),
  encryptionMode: 'plain', metadata: JSON.stringify(machineId ? { machineId, host: 'controller', path: '/repo' } : { t: 'plain', v: {} }), agentState: null } })).id;

async function createMachine(accountId: string) {
  const keys = installationKeyPairFixture();
  const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId, metadataVersion: 1,
    metadata: encodePlainMachineStoredContent({ host: 'controller', platform: 'linux', happyCliVersion: 'test',
      homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
    dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'), daemonState: null, daemonStateVersion: 0,
    installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey) } });
  return { id: machine.id, installationId: machine.installationId!, keys };
}

/** A Workflow started on the person's own computer: with a token, or by the person who signed in. */
async function signRun(account: Awaited<ReturnType<typeof createAccount>>, grant?: (machineId: string) => Grant, custodian = account) {
  const machine = await createMachine(custodian.id);
  const token = grant ? await auth.createApiToken({ accountId: account.id, tokenId: crypto.randomUUID(),
    label: plainPrivateLabel('Workflows'), grant: grant(machine.id) }) : null;
  const principal = token ? await auth.verifyPat(token.token) : null;
  if (principal && !principal.ok) throw new Error('Expected admitted API token');
  const target = { kind: 'machine' as const, machineId: machine.id };
  const root = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
    serverIdentityId: await getOrCreateServerIdentityId(),
    ...(principal ? { principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant }
      : { authentication: { kind: 'account' as const, tokenEpoch: account.tokenEpoch } }),
    actionId: START, machineId: machine.id, target, requestId: crypto.randomUUID(), requestEnvelopeDigest: 'a'.repeat(43) }, { input: {} });
  return { machine, target, root };
}

/** What the computer running a step asks Home, under the Run's start or as the step's own Action. */
async function askHome(app: App, { machine, target, root, runId }: Awaited<ReturnType<typeof signRun>> & Readonly<{ runId?: string }>, path: string,
  { signer = machine, method = 'GET' as 'GET' | 'POST' | 'DELETE', step, body }: Readonly<{ signer?: typeof machine; method?: 'GET' | 'POST' | 'DELETE';
    step?: Readonly<{ actionId: string; target?: ExternalActionTargetV1 }>; body?: Readonly<Record<string, unknown>> }> = {}) {
  const request = { effectActionId: step?.actionId ?? START, target: step?.target ?? target };
  const response = await app.inject({ method, url: path, ...(body ? { payload: body } : {}), headers: { ...currentAccountStoredContentCompatibilityHeaders,
    ...(body ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
      keyPair: signer.keys, machineId: signer.id, installationId: signer.installationId, path, body }) } : {}),
    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token, [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: request.effectActionId,
    ...(runId ? { [EXTERNAL_ACTION_WORKFLOW_RUN_HEADER_V1]: runId } : {}),
    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(request.target),
    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token, ...request,
      installationId: signer.installationId, requestId: root.binding.requestId, method, path, ...(body ? { body } : {}), privateKey: signer.keys.secretKey }) } });
  return response.statusCode;
}

async function startRun(app: App, account: Awaited<ReturnType<typeof createAccount>>, grant?: (machineId: string) => Grant) {
  const run = await signRun(account, grant);
  return async (path: string, signer = run.machine, method: 'GET' | 'DELETE' = 'GET') =>
    await askHome(app, run, path, { signer, method }) === 200 ? 'read' : 'refused';
}

describe('a step of a signed Workflow Run that works on a Session', () => {
  it('reads that Session, whoever started the Run', async () => {
    await withAuthenticatedTestApp(sessionRoutes, async app => {
      const account = await createAccount();
      const session = await createSession(account.id);
      const starts: Readonly<Record<string, ((machineId: string) => Grant) | undefined>> = { person: undefined, 'full token': () => API_TOKEN_FULL_GRANT_V1,
        'token for this Session and computer': machineId => ({ ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [session], machines: [machineId], environments: [] } }) };
      for (const [starter, grant] of Object.entries(starts)) {
        const read = await startRun(app, account, grant);
        expect.soft(await read(DETAIL(session)), starter).toBe('read');
        expect.soft(await read(`${DETAIL(session)}?accessProjectionVersion=1`), `${starter}, with access`).toBe('read');
        expect.soft(await read(MESSAGES(session)), `${starter}, conversation`).toBe('read');
      }
    }, { authentication: 'real' });
  });

  it('reads no Session outside the token and none of another person', async () => {
    await withAuthenticatedTestApp(sessionRoutes, async app => {
      const [account, stranger] = [await createAccount(), await createAccount()];
      const [named, unnamed, foreign] = [await createSession(account.id), await createSession(account.id), await createSession(stranger.id)];
      const limited = await startRun(app, account, machineId => ({ ...API_TOKEN_FULL_GRANT_V1,
        targets: { sessions: [named], machines: [machineId], environments: [] } }));
      expect.soft(await limited(DETAIL(named))).toBe('read');
      for (const path of [DETAIL(unnamed), MESSAGES(unnamed), DETAIL(foreign), MESSAGES(foreign)]) {
        expect.soft(await limited(path), `limited token ${path}`).toBe('refused');
      }
      for (const grant of [undefined, () => API_TOKEN_FULL_GRANT_V1]) {
        const read = await startRun(app, account, grant);
        for (const path of [DETAIL(foreign), MESSAGES(foreign)]) expect.soft(await read(path), path).toBe('refused');
      }
    }, { authentication: 'real' });
  });

  it('opens the conversation only to a token that may read conversations, and changes nothing', async () => {
    await withAuthenticatedTestApp(sessionRoutes, async app => {
      const account = await createAccount();
      const session = await createSession(account.id);
      const read = await startRun(app, account, () => ({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [START] } }));
      expect.soft(await read(DETAIL(session)), 'the Session a step works on').toBe('read');
      expect.soft(await read(MESSAGES(session)), 'its conversation').toBe('refused');
      const full = await startRun(app, account, () => API_TOKEN_FULL_GRANT_V1);
      expect.soft(await full(DETAIL(session), await createMachine(account.id)), 'another computer').toBe('refused');
      expect.soft(await full(DETAIL(session), undefined, 'DELETE'), 'delete').toBe('refused');
      expect(await db.session.count({ where: { id: session } })).toBe(1);
    }, { authentication: 'real' });
  });
});

describe('a step of a signed Workflow Run that does its own Action', () => {
  const SEND = 'session.message.send';
  const onSession = (sessionId: string) => ({ kind: 'session' as const, sessionId });
  const only = (ids: readonly string[], sessions: readonly string[]) => (machineId: string): Grant => ({ ...API_TOKEN_FULL_GRANT_V1,
    actions: { families: [], ids: [START, ...ids] as never }, targets: { sessions: [...sessions], machines: [machineId], environments: [] } });
  const createHostedSession = async (accountId: string, machineId: string) => {
    const sessionId = await createSession(accountId, machineId);
    await db.accessKey.create({ data: { accountId, machineId, sessionId, data: 'opaque' } });
    return sessionId;
  };

  const stepRoutes = (app: App) => {
    registerHomeSettingsRoutes(app, { authEmailDelivery: { deliver: async () => { throw new Error('No mail is sent here'); } } });
    for (const register of [sessionRoutes, registerWorkflowRunStorageRoutes, sessionPendingRoutes, registerAutomationActionIndexRoutes, featuresRoutes,
      registerAccountEncryptionRoutes, registerAccountSettingsRoutes, machinesRoutes]) register(app);
  };

  /** Home admits the Run under its signed start; the computer that runs it then holds it. */
  async function startSteps(app: App, account: Awaited<ReturnType<typeof createAccount>>, grant?: (machineId: string) => Grant) {
    const run = await signRun(account, grant);
    const [{ machine }, runId] = [run, crypto.randomUUID()];
    await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date() } });
    const snapshot = await materializeWorkflowAcceptedSnapshotFixture({ definition: { version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } }, blocks: ['work'] },
      context: { source: { kind: 'inline' }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } } });
    expect(await askHome(app, run, WORKFLOW_RUN_STORAGE_HTTP_PATH, { method: 'POST', body: { operation: 'admit', publisherMachineId: machine.id,
      machineId: machine.id, runId, origin: { kind: 'direct' }, accountCurrentness: { mode: 'plain', version: (await db.account.findUniqueOrThrow({ where: { id: account.id } })).seq, contentKeyFingerprint: null },
      acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
        binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.id, runId }, acceptedSnapshot: snapshot })) } })).toBe(200);
    const setState = (state: 'running' | 'pause_requested' | 'succeeded' | 'cancelled') =>
      db.automationRun.update({ where: { id: runId }, data: { state, claimedByMachineId: machine.id } });
    await setState('running');
    return { ...run, runId, setState };
  }

  /** The step as the computer runs it: the real Action executor, real HTTP and Home's real message handler. */
  /** What a changed program on that computer could send: the step's message as if its mode were already admitted. */
  function assertAdmittedMode<Request extends Readonly<{ content: unknown }>>(request: Request, permission: Readonly<Record<string, unknown>>): Request {
    const content = request.content as { t: 'plain'; v: { meta: Record<string, unknown> } };
    const { [SESSION_INPUT_REQUEST_META_KEY]: asked, ...meta } = content.v.meta;
    return { ...request, content: { ...content, v: { ...content.v, meta: { ...meta,
      [SESSION_INPUT_AUTHORITY_META_KEY]: { ...asked as object, permission } } } } };
  }

  async function sendFromStep(app: App, run: Pick<Awaited<ReturnType<typeof startSteps>>, 'machine' | 'root' | 'runId'>, sessionId: string, started = true, asserted?: Readonly<Record<string, unknown>>) {
    const { machine, runId } = run;
    const root = admitAcceptedWorkflowRunAuthorization(run.root, runId);
    const { accountId, custodianAccountId, serverIdentityId } = root.binding;
    await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(),
      operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
    const serverHttpBaseUrl = app.server.listening ? app.listeningOrigin : await app.listen({ port: 0, host: '127.0.0.1' });
    const credentials = { token: await auth.createToken(accountId, undefined,
      { signIn: { none: 'readiness' }, kind: 'terminal', authority: 'account_automation' }), encryption: null };
    const socket = createAuthenticatedFakeSocket({ nsp: { server: createSocketRoomDiscoveryHarness(async () => []) },
      data: { clientType: 'machine-scoped', machineId: machine.id, verifiedMachineInstallationId: machine.installationId } });
    machineUpdateHandler(custodianAccountId, socket as unknown as Socket, {
      operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
    const executor = createActionExecutor(createCliActionDeps({ credentials, token: credentials.token, sessionId, mode: 'plain', ctx: null,
      serverId: serverIdentityId, serverIdentityId, serverHttpBaseUrl, externalActionMachineRequestPrivateKey: machine.keys.secretKey,
      externalActionMachineInstallationId: machine.installationId,
      // Only the Socket.IO connection is replaced: the computer signs the message and Home's own handler answers it.
      machineAdmissionTransport: (request, options) => enqueueSessionPendingByMachineOnSocket({ machineId: machine.id, options,
        request: asserted ? assertAdmittedMode(request, asserted) : request,
        readInstallation: () => ({ installationId: machine.installationId, privateKey: machine.keys.secretKey }),
        socket: { emitWithAck: (name: string, payload: unknown) => new Promise(resolve => { void getSocketHandler(socket, name)(payload, resolve); }) } as never }) }));
    // A Run that nobody started in person, such as a scheduled one, has no signed start: its step has the person's sign-in.
    const signed = started ? { externalActionExecutionAuthorization: root } : {};
    return runWithServerHttpBaseUrl(serverHttpBaseUrl, () => executor.execute(SEND, { sessionId, message: 'From a step' }, {
      surface: 'agent', authority: 'account_automation', serverId: serverIdentityId, runtimeAccountId: accountId,
      ...signed, ...(started ? { externalActionTarget: root.binding.target } : {}), actionRequestId: crypto.randomUUID(),
      executionRunWorkflowRunId: runId, workflowSessionInput: { purpose: 'invocation', runId, invocationRecordId: 'step-1' },
      callerPermissionMode: 'default',
      actionCaller: { kind: 'workflowRun', runId, authorization: { admittedPermissionCeiling: 'default',
        principal: 'credentialId' in root.binding ? { kind: 'api', accountId, principalId: root.binding.principalId,
          credentialId: root.binding.credentialId } : { kind: 'host' }, ...signed } } }));
  }

  it.each([['the person', undefined], ['a full token', () => API_TOKEN_FULL_GRANT_V1]] as const)(
    'sends a message in a Run started by %s', async (_starter, grant) => {
    await withAuthenticatedTestApp(stepRoutes, async app => {
      const account = await createAccount();
      const run = await startSteps(app, account, grant);
      const session = await createHostedSession(account.id, run.machine.id);
      const sent = await sendFromStep(app, run, session);
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect(await db.sessionPendingMessage.count({ where: { sessionId: session } })).toBe(1);
    }, { authentication: 'real' });
  });

  it('sends with a limited token only when it names the Session and may send messages', async () => {
    for (const [name, ids, named, stored] of [['both', [SEND], true, 1], ['no messages', [], true, 0], ['another Session', [SEND], false, 0]] as const) {
      await withAuthenticatedTestApp(stepRoutes, async app => {
        const account = await createAccount();
        const session = await createSession(account.id);
        const run = await startSteps(app, account, only(ids, named ? [session] : []));
        const host = named ? run.machine : await createMachine(account.id);
        await db.session.update({ where: { id: session }, data: { metadata: JSON.stringify({ machineId: host.id, host: 'controller', path: '/repo' }) } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: host.id, sessionId: session, data: 'opaque' } });
        await sendFromStep(app, run, session);
        expect.soft(await db.sessionPendingMessage.count({ where: { sessionId: session } }), name).toBe(stored);
      }, { authentication: 'real' });
    }
  });

  it('prepares and does any Action a step may be, on the Session it names only', async () => {
    await withAuthenticatedTestApp(stepRoutes, async app => {
      const [account, stranger] = [await createAccount(), await createAccount()];
      for (const grant of [undefined, () => API_TOKEN_FULL_GRANT_V1]) {
        const run = await startSteps(app, account, grant);
        const [own, other] = [await createHostedSession(account.id, run.machine.id), await createSession(account.id)];
        const foreign = await createSession(stranger.id);
        const archive = (path: string, sessionId = own, actionId = 'session.archive') =>
          askHome(app, run, `${DETAIL(path)}/archive`, { method: 'POST', step: { actionId, target: onSession(sessionId) } });
        for (const actionId of [SEND, 'session.title.set', 'session.archive', 'execution.run.start']) {
          expect.soft(await askHome(app, run, DETAIL(own), { step: { actionId, target: onSession(own) } }), actionId).toBe(200);
        }
        expect.soft(await archive(other), 'another Session than the step names').toBe(401);
        expect.soft(await archive(own, own, SEND), 'another Action than the step does').toBe(401);
        expect.soft(await archive(foreign, foreign), 'another person').not.toBe(200);
        for (const actionId of ['workflow.run.cancel', 'approval.request.decide', 'session.user_action.answer']) {
          expect.soft(await askHome(app, run, DETAIL(own), { step: { actionId, target: onSession(own) } }), `not a step's own: ${actionId}`).toBe(401);
        }
        expect(await db.session.count({ where: { id: { in: [own, other, foreign] }, archivedAt: null } })).toBe(3);
        expect(await archive(own)).toBe(200);
        expect(await db.session.count({ where: { id: own, archivedAt: null } })).toBe(0);
      }
    }, { authentication: 'real' });
  });

  /** A guest's own Workflow, on the computer of the person who shared it and a Session there. */
  async function startGuestSteps({ mode = 'plain', level = 'edit', restrictedTarget, signIn = true, key }: Readonly<{ mode?: 'plain' | 'e2ee'; level?: 'edit' | 'view'; restrictedTarget?: true; signIn?: boolean; key?: true }> = {}) {
    const createPerson = async () => mode === 'plain' ? { ...await createAccount(), content: null }
      : await createEnrolledE2eeFixtureAccount().then(async ({ id, content }) => ({ ...await db.account.findUniqueOrThrow({ where: { id } }), content }));
    const [owner, guest] = [await createPerson(), await createPerson()];
    const machine = await createMachine(owner.id);
    if (owner.content) await db.machine.update({ where: { id: machine.id }, data: { metadata: 'encrypted-metadata', dataEncryptionKey:
      sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
        recipientPublicKey: owner.content.publicKey, randomBytes: tweetnacl.randomBytes }) } });
    await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(),
      operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
    expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: machine.id,
      principal: { kind: 'account', accountId: guest.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
    const share = async (accessLevel: 'edit' | 'view') => {
      const sessionId = await createHostedSession(owner.id, machine.id);
      await db.session.update({ where: { id: sessionId }, data: { encryptionMode: mode, metadataLayoutVersion: 1,
        runtimeMachineTarget: { homeId: await getOrCreateServerIdentityId(), accountId: owner.id, sessionId, machineId: machine.id, installationId: machine.installationId },
        ...(mode === 'e2ee' ? { metadata: 'opaque', ownerMetadata: JSON.stringify({ t: 'encrypted', c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==' }) } : { metadata: JSON.stringify({ v: 1 }), ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }) }) } });
      await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, accountId: guest.id, accessLevel, createdByAccountId: owner.id } });
      return sessionId;
    };
    const session = await share(level);
    const [target, requestId] = [{ kind: 'machine' as const, machineId: machine.id }, crypto.randomUUID()];
    const signInId = signIn ? await inTx(tx => ensureOtherComputerSignInInTx(tx, guest.id, machine.id)) : null;
    const token = key && await auth.createApiToken({ accountId: guest.id, tokenId: crypto.randomUUID(), label: plainPrivateLabel('Workflows'), grant: API_TOKEN_FULL_GRANT_V1 });
    const principal = token ? await auth.verifyPat(token.token) : null;
    if (principal && !principal.ok) throw new Error('Expected admitted API token');
    const root = await auth.mintExternalActionExecutionAuthorization({ accountId: guest.id, serverIdentityId: await getOrCreateServerIdentityId(),
      ...(principal ? { principalId: principal.principalId, credentialId: principal.credentialId, grant: principal.grant }
        : { authentication: { kind: 'account' as const, tokenEpoch: guest.tokenEpoch } }), actionId: START, machineId: machine.id, target, requestId,
      requestEnvelopeDigest: 'a'.repeat(43), ...(restrictedTarget ? { restrictedTarget } : {}) }, { input: {} });
    const now = new Date();
    const { id: runId } = await db.automationRun.create({ data: { accountId: guest.id, linkedAccountId: guest.id, originKind: 'direct', causeKind: null,
      state: 'running', scheduledAt: now, dueAt: now, claimedByMachineId: machine.id, workflowAcceptedSnapshotEnvelope: '{}', workflowCustodyState: 'pending' } });
    return { owner, guest, machine, target, root, runId, session, signInId };
  }
  const countMessages = (sessionId: string) => db.sessionPendingMessage.count({ where: { sessionId } });

  it('sends from an encrypted guest CLI to its own scheduled Session before the App claims it', async () => {
    await withAuthenticatedTestApp(stepRoutes, async app => {
      const { id: accountId, homeId, cliEncryption } = await createEnrolledE2eeFixtureAccount();
      const computerOwner = await createAccount();
      const machine = await createMachine(computerOwner.id);
      await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(),
        operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
      const principal = { kind: 'account' as const, accountId };
      expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, {
        actorAccountId: computerOwner.id, machineId: machine.id, principal, level: 'view', accessClass: 'full',
      }))).toMatchObject({ kind: 'saved' });
      const recipient = (await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId)?.recipient;
      if (!recipient) throw new Error('Expected the guest’s enrolled content recipient');
      const contentRoot = cliEncryption.contentRoot;
      const randomBytes = tweetnacl.randomBytes;
      const metadata = { machineId: machine.id, path: '/repo', host: 'friend' };
      const owner = createSessionOwnerMetadataV1({ metadata });
      if (!owner.ok) throw new Error('Expected valid owner metadata');
      const agentState = { controlledByUser: false };
      const shared = projectSessionSharedMetadataV1({ metadata, agentState });
      const token = await auth.createToken(accountId, undefined, { kind: 'terminal', authority: 'account_automation', signIn: 'new' });
      const origin = await app.listen({ port: 0, host: '127.0.0.1' });
      const send = (sessionId: string, localId: string) => runWithServerHttpBaseUrl(origin, () => sendSessionMessage({
        credentials: { token, encryption: cliEncryption, credentialProvenance: 'stored_session' },
        idOrPrefix: sessionId, message: 'Hello from the guest', wait: false, timeoutMs: 2000, localId,
        executionAuthority: 'present_user', explicitMessageSend: true, inputAdmission: buildTrustedHostSessionInputAdmissionV1('cli'),
      }));

      const scheduledSessionId = crypto.randomUUID();
      for (const scheduled of [false, true]) {
        const sessionId = scheduled ? scheduledSessionId : crypto.randomUUID();
        const birth = scheduled ? sealWorkflowStepSessionBirthV1({ sessionId, runDataKey: randomBytes(32),
          ownerMetadata: owner.ownerMetadata, recipient, kem: await loadXWingDraft11(), randomBytes }) : null;
        const sessionKey = birth ? decodeBase64(birth.sessionDataKey) : randomBytes(32);
        const target = { homeId, accountId, sessionId, machineId: machine.id, installationId: machine.installationId };
        await db.session.create({ data: {
          id: sessionId, accountId, tag: sessionId, active: true, lastActiveAt: new Date(),
          encryptionMode: 'e2ee', metadataLayoutVersion: 1,
          metadata: encodeBase64(encrypt(sessionKey, 'dataKey', shared)),
          agentState: encodeBase64(encrypt(sessionKey, 'dataKey', agentState)),
          ownerMetadata: JSON.stringify(birth?.ownerMetadata ?? sealSessionOwnerMetadataEnvelopeV1({
            material: { type: 'contentRoot', contentRoot }, randomBytes, ownerMetadata: owner.ownerMetadata,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
          })),
          ...(scheduled ? { originKind: 'run_step', originRunId: crypto.randomUUID(), workDepth: 1 } : {}),
          runtimeMachineTarget: target,
        } });
        expect(await inTx(tx => writeSessionDataKeyEnvelopeInTx(tx, {
          sessionId, recipientAccountId: accountId, markRecipientChanged: false,
          ...(birth
            ? { encryptedDataKey: decodeBase64(birth.dataEncryptionKey), suite: 'other', recipientContentPublicKeyFingerprint: recipient.bindingFingerprint }
            : { encryptedDataKey: sealOwnResourceDataKeyEnvelopeV1({ purpose: 'session', contentRoot, dataKey: sessionKey, randomBytes }), suite: 'self' }),
        }))).toEqual({ ok: true });
        await db.accessKey.create({ data: { accountId, machineId: machine.id, sessionId, data: 'opaque' } });
        const label = scheduled ? 'scheduled before App claim' : 'ordinary App start';
        expect.soft(await send(sessionId, 'guest-input'), label).toMatchObject({ ok: true, admissionResult: { status: 'accepted' } });
        expect.soft(await db.sessionPendingMessage.findMany({ where: { sessionId } }), label).toMatchObject([
          { localId: 'guest-input', inputAdmissionReceipt: { actorAccountId: accountId, sessionRelationship: 'owner', admittedTarget: target } },
        ]);
      }

      expect(await inTx(tx => removeMachineAccessGrantInTx(tx, {
        actorAccountId: computerOwner.id, machineId: machine.id, principal,
      }))).toMatchObject({ kind: 'removed' });
      const detail = await app.inject({ method: 'GET', url: DETAIL(scheduledSessionId), headers: {
        authorization: `Bearer ${token}`, ...currentAccountStoredContentCompatibilityHeaders,
      } });
      expect(detail.statusCode).toBe(200);
      expect(detail.json().session).not.toHaveProperty('computerMachineBinding');
    }, { authentication: 'real' });
  });

  it('sends the message of a guest, on the computer of the Session\'s owner', async () => {
    await withAuthenticatedTestApp(stepRoutes, async app => {
      const run = await startGuestSteps();
      const sent = await sendFromStep(app, run, run.session);
      expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      expect(await countMessages(run.session)).toBe(1);
    }, { authentication: 'real' });
  });

  /** The encrypted message as the computer signs it: Home sees its Session and its sealed text only. */
  async function sendSealed(run: Awaited<ReturnType<typeof startGuestSteps>>, to = { sessionId: run.session, machineId: run.machine.id }) {
    const socket = createAuthenticatedFakeSocket({ nsp: { server: createSocketRoomDiscoveryHarness(async () => []) },
      data: { clientType: 'machine-scoped', machineId: run.machine.id, verifiedMachineInstallationId: run.machine.installationId } });
    machineUpdateHandler(run.owner.id, socket as unknown as Socket, {
      operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
    return await enqueueSessionPendingByMachineOnSocket({ machineId: run.machine.id,
      request: { v: 1, sessionId: to.sessionId, targetMachineId: to.machineId, localId: crypto.randomUUID(),
        content: { t: 'encrypted', c: Buffer.from('sealed').toString('base64') }, requestedAction: { v: 1, kind: 'enqueue' } },
      options: { callerInputAuthorization: admitAcceptedWorkflowRunAuthorization(run.root, run.runId) },
      readInstallation: () => ({ installationId: run.machine.installationId, privateKey: run.machine.keys.secretKey }),
      socket: { emitWithAck: (name: string, payload: unknown) => new Promise(resolve => { void getSocketHandler(socket, name)(payload, resolve); }) } as never });
  }

  it('does the same for an encrypted guest', async () => {
    await withAuthenticatedTestApp(stepRoutes, async app => {
      const run = await startGuestSteps({ mode: 'e2ee' });
      expect.soft(await askHome(app, run, DETAIL(run.session), { step: { actionId: SEND, target: onSession(run.session) } })).toBe(200);
      expect.soft(await sendSealed(run)).toMatchObject({ status: 'accepted' });
      expect(await countMessages(run.session)).toBe(1);
    }, { authentication: 'real' });
  });

  it.each([['may only view the Session', { level: 'view' }, { result: { status: 'rejected' } }],
    ['started it Restricted', { restrictedTarget: true }, { ok: false }]] as const)(
    'sends nothing for a guest who %s', async (_guest, options, refused) => {
    await withAuthenticatedTestApp(stepRoutes, async app => {
      for (const mode of ['plain', 'e2ee'] as const) {
        const run = await startGuestSteps({ mode, ...options });
        const sent = mode === 'plain' ? await sendFromStep(app, run, run.session) : await sendSealed(run);
        expect.soft(sent, mode).toMatchObject(mode === 'plain' ? refused : { status: 'rejected' });
        expect.soft(await countMessages(run.session), mode).toBe(0);
      }
    }, { authentication: 'real' });
  });

  it('reaches on another person\'s computer no more than the sign-in that computer holds', async () => {
    await withAuthenticatedTestApp(app => { stepRoutes(app); registerSavedSecretResourceRoutes(app); }, async app => {
      const archive = (run: Awaited<ReturnType<typeof startGuestSteps>>) => askHome(app, run, DETAIL(run.session), { step: { actionId: 'session.archive', target: onSession(run.session) } });
      const shareSecret = (run: Pick<Awaited<ReturnType<typeof startSteps>>, 'machine' | 'target' | 'root' | 'runId'>) =>
        askHome(app, run, homeDomainActionPathForMethod('secrets.shared.grants.set', 'POST'), { method: 'POST', step: { actionId: 'secrets.shared.grants.set' },
          body: { resourceId: crypto.randomUUID(), expectedRevision: 0, accountGrants: [], teamGrants: [], groupGrants: [] } });
      const run = await startGuestSteps();
      expect.soft(await archive(run), 'an ordinary step').toBe(200);
      expect.soft(await shareSecret(run), 'closed for that sign-in').toBe(403);
      expect.soft(await shareSecret(await startSteps(app, await createAccount())), 'their own computer: the route itself answers').toBe(400);
      expect.soft(await archive(await startGuestSteps({ signIn: false })), 'a start that gave no sign-in').toBe(401);
      expect.soft(await archive(await startGuestSteps({ key: true })), 'a start with an API key').toBe(401);
      expect(await inTx(tx => revokeAccountSignInInTx(tx, run.guest.id, run.signInId!))).toBe(true);
      expect.soft(await archive(run), 'signed out').toBe(401);
      await inTx(tx => ensureOtherComputerSignInInTx(tx, run.guest.id, run.machine.id));
      expect.soft(await archive(run), 'a sign-in for later work').toBe(401);
      const sealed = await startGuestSteps({ mode: 'e2ee' });
      await inTx(tx => revokeAccountSignInInTx(tx, sealed.guest.id, sealed.signInId!));
      expect.soft(await sendSealed(sealed), 'a message, signed out').toMatchObject({ status: 'rejected' });
      expect(await countMessages(sealed.session)).toBe(0);
    }, { authentication: 'real' });
  });

  it('sends only what a guest may send in a Run without a signed start', async () => {
    for (const [level, stored] of [['edit', 1], ['view', 0]] as const) {
      await withAuthenticatedTestApp(stepRoutes, async app => {
        const run = await startGuestSteps({ level });
        const sent = await sendFromStep(app, run, run.session, false);
        expect.soft(await countMessages(run.session), `${level}: ${JSON.stringify(sent)}`).toBe(stored);
      }, { authentication: 'real' });
    }
  });

  /** One of this person's Sessions, on a computer of their own. */
  async function createSessionElsewhere(accountId: string) {
    const machine = await createMachine(accountId);
    await db.machine.update({ where: { id: machine.id }, data: { active: true, lastActiveAt: new Date(),
      operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
    const sessionId = await createHostedSession(accountId, machine.id);
    await db.session.update({ where: { id: sessionId }, data: { metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
      ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1, workspace: { machineId: machine.id, path: '/repo', host: 'own' } } }), runtimeMachineTarget: { homeId: await getOrCreateServerIdentityId(),
        accountId, sessionId, machineId: machine.id, installationId: machine.installationId } } });
    return { sessionId, machineId: machine.id };
  }

  it.each([['they started in the App', true], ['a schedule started', false]] as const)(
    'writes from a Run %s on another person\'s computer into the guest\'s own Sessions elsewhere, and no longer than that Run', async (_start, started) => {
    await withAuthenticatedTestApp(stepRoutes, async app => {
      type Run = Awaited<ReturnType<typeof startGuestSteps>>;
      const send = async (change: (run: Run) => Promise<unknown> = async () => {}, whose: (run: Run) => string = run => run.guest.id, asserted?: Readonly<Record<string, unknown>>) => {
        const run = await startGuestSteps();
        await db.automationRun.update({ where: { id: run.runId }, data: { leaseExpiresAt: new Date(Date.now() + 60_000),
          assignments: { create: { machineId: run.machine.id, admittedMachineInstallationId: run.machine.installationId, priority: 0 } } } });
        const { sessionId: session } = await createSessionElsewhere(whose(run));
        if (whose(run) !== run.guest.id) await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session,
          accountId: run.guest.id, accessLevel: 'edit', createdByAccountId: whose(run) } });
        await change(run);
        const sent = await sendFromStep(app, run, session, started, asserted);
        return { sent, stored: await db.sessionPendingMessage.findMany({ where: { sessionId: session } }), run };
      };
      const own = await send();
      expect(own.sent, JSON.stringify(own.sent)).toMatchObject({ ok: true, result: { status: 'accepted' } });
      // It arrives as that step's message, not as one the guest typed.
      expect(own.stored).toMatchObject([{ inputAdmissionReceipt: { issuer: 'authenticatedMachine' } }]);
      expect(own.stored[0]!.inputAdmissionReceipt).not.toHaveProperty('verifiedPresentUser');
      expect(JSON.stringify(own.stored[0]!.content)).toContain(own.run.runId);
      const [carol, stranger] = [await createAccount(), await createAccount()];
      const run = (data: Parameters<typeof db.automationRun.update>[0]['data']) => ({ runId }: Run) => db.automationRun.update({ where: { id: runId }, data });
      for (const [why, change, whose, asserted] of [
        ['the Run has ended', run({ state: 'succeeded' })],
        ['the computer no longer renews it', run({ leaseExpiresAt: new Date(0) })],
        ['the Run is another person\'s', run({ accountId: stranger.id })],
        ['the Run was given to another installation', ({ runId }: Run) => db.automationRunAssignment.updateMany({ where: { runId }, data: { admittedMachineInstallationId: crypto.randomUUID() } })],
        ['the guest lost the computer', ({ owner, guest, machine }: Run) => inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: owner.id,
          machineId: machine.id, principal: { kind: 'account', accountId: guest.id } }))],
        ['the guest signed that computer out', ({ guest, signInId }: Run) => inTx(tx => revokeAccountSignInInTx(tx, guest.id, signInId!))],
        ['a third person only shared the Session', undefined, () => carol.id],
        // Without a signed start the computer writes as its owner, as in every Run of the owner.
        ...(started ? [['the computer\'s owner only shared the Session', undefined, ({ owner }: Run) => owner.id] as const] : []),
        ['that computer says the mode was admitted already', undefined, undefined, { admittedPermissionCeiling: 'yolo' }],
      ] as const satisfies ReadonlyArray<readonly [string, ((run: Run) => Promise<unknown>)?, ((run: Run) => string)?, Readonly<Record<string, unknown>>?]>) {
        const { sent, stored } = await send(change, whose, asserted);
        expect.soft(stored, `${why}: ${JSON.stringify(sent)}`).toEqual([]);
      }
      // The Home can't read who writes in an encrypted Session.
      const sealed = await startGuestSteps({ mode: 'e2ee' });
      await db.automationRun.update({ where: { id: sealed.runId }, data: { leaseExpiresAt: new Date(Date.now() + 60_000),
        assignments: { create: { machineId: sealed.machine.id, admittedMachineInstallationId: sealed.machine.installationId, priority: 0 } } } });
      const sealedSession = await createSessionElsewhere(sealed.guest.id);
      await db.session.update({ where: { id: sealedSession.sessionId }, data: { encryptionMode: 'e2ee' } });
      expect.soft(await sendSealed(sealed, sealedSession), 'an encrypted Session').toMatchObject({ status: 'rejected' });
      expect(await countMessages(sealedSession.sessionId)).toBe(0);
    }, { authentication: 'real' });
  });

  it('acts only while its Run is active', async () => {
    await withAuthenticatedTestApp(stepRoutes, async app => {
      const [account, stranger] = [await createAccount(), await createAccount()];
      for (const grant of [undefined, () => API_TOKEN_FULL_GRANT_V1]) {
        const run = await startSteps(app, account, grant);
        const session = await createHostedSession(account.id, run.machine.id);
        const archive = () => askHome(app, run, `${DETAIL(session)}/archive`, { method: 'POST', step: { actionId: 'session.archive', target: onSession(session) } });
        for (const state of ['succeeded', 'cancelled'] as const) {
          await run.setState(state);
          expect.soft(await archive(), state).toBe(401);
          await sendFromStep(app, run, session);
          expect.soft(await db.sessionPendingMessage.count({ where: { sessionId: session } }), state).toBe(0);
        }
        await run.setState('running');
        const read = (runId?: string) => askHome(app, { ...run, runId }, DETAIL(session), { step: { actionId: SEND, target: onSession(session) } });
        expect.soft(await read(run.runId), 'its Run').toBe(200);
        expect.soft(await read(), 'no Run named').toBe(401);
        expect.soft(await read((await startSteps(app, account)).runId), 'a Run on another computer').toBe(401);
        await db.automationRun.update({ where: { id: run.runId }, data: { accountId: stranger.id } });
        expect.soft(await read(run.runId), 'a Run of another person').toBe(401);
        await db.automationRun.update({ where: { id: run.runId }, data: { accountId: account.id } });
        await run.setState('pause_requested');
        expect.soft(await archive(), 'the running step finishes').toBe(200);
      }
    }, { authentication: 'real' });
  });

  it('changes a Home setting for its owner only, and with a token only when it lists that', async () => {
    await withAuthenticatedTestApp(stepRoutes, async app => {
      const [SET, NAME] = ['home.settings.set', 'HAPPIER_HOME_DISPLAY_NAME'];
      const [owner, member] = [await createAccount('owner'), await createAccount()];
      const listing = (...ids: string[]) => (): Grant => ({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [START, ...ids] as never } });
      const readSettings = () => db.homeSettings.findUnique({ where: { id: 'home' } });
      const set = async (account: typeof owner, value: string, grant?: () => Grant) => askHome(app, await startSteps(app, account, grant), homeDomainActionPathForMethod(SET, 'POST'),
        { method: 'POST', step: { actionId: SET }, body: { expectedRevision: (await readSettings())?.revision ?? 0, values: { [NAME]: value } } });
      expect.soft(await set(owner, 'Refused', listing()), 'a token that does not list it').toBe(401);
      expect.soft(await set(member, 'Refused'), 'not an owner').toBe(403);
      expect.soft(await readSettings()).toBeNull();
      expect.soft(await set(owner, 'Studio'), 'the owner').toBe(200);
      expect.soft(await set(owner, 'Workshop', listing(SET)), 'a token that lists it').toBe(200);
      expect(await readSettings()).toMatchObject({ values: { [NAME]: 'Workshop' } });
    }, { authentication: 'real' });
  });
});
