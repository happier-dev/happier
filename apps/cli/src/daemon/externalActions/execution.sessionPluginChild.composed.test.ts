import { installationKeysAnswerFixture, installationRecipientAnswerFixture, installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import fastify from 'fastify';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { normalizeActionsSettingsV1, setActionApprovalOverride, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema, projectExternalActionApprovalDecisionAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DaemonPluginUiTargetedContributionsReadRequestSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { API_TOKEN_FULL_GRANT_V1, projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { SessionMessageContentSchema, UserMessageSchema } from '@/api/types';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { configuration } from '@/configuration';
import { createAgentRuntimeDaemonServiceAuthorityPath, publishAgentRuntimeDaemonServiceAuthority } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { installDaemonMachineAdmissionTransport } from '@/daemon/machineAdmissionTransport';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createCliReviewCommentActionExecutorFromCredentials } from '@/agent/reviews/comments/executor';
import { bindContextualActionToolInput } from '@happier-dev/protocol/actions/actionToolContext';
import { REVIEW_COMMENT_ACTION_VOICE_EXAMPLES } from '@happier-dev/protocol/actions/specs/reviewComments';
import { ReviewCommentCreateResponseV1Schema, buildReviewCommentPublicationEntryV1, createReviewCommentPublicationSettlementRequestV1,
  ReviewCommentTransitionResponseV1Schema,  validateReviewCommentPublicationClaimAgainstPlanV1, type ReviewCommentPublicationPlanV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { ReviewCommentSnapshotV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerReviewCommentRoutes } from '../../../../server/sources/app/reviews/comments/routes';
import { getOrCreateServerIdentityId } from '../../../../server/sources/app/serverIdentity/serverIdentity';
import { db } from '../../../../server/sources/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { createTrustedMachineInstallation } from '../../../../server/sources/testkit/pluginInstallationPublisherTestkit';
import { readDaemonSourceDeclarations } from '@/rpc/handlers/daemonSourceDeclarations';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { openSessionMessageContent } from '@/session/transport/encryption/sessionEncryptionContext';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { executeExternalAction } from './executeExternalAction';
import * as installationStore from '@/daemon/identity/store';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The private OS listener, Home HTTP and the Machine RPC socket are the boundaries. Agent dispatch, the
// Account plugin, the Session's child admission, the receiving daemon and its Ask stay real.
vi.mock('@/daemon/controlServer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/daemon/controlServer')>()),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));

const homeId = 'srv_session_plugin_child';
const homeUrl = 'https://session-home.test';
const accountPluginId = 'acme.session-parent';
const machinePluginId = 'acme.project-launch';
const objectSchema = { type: 'object', properties: {}, additionalProperties: false };
const openSchema = { ...objectSchema, additionalProperties: true };
// The Machine plugin offers its plugin-only Action to the Account plugin's contribution point.
const recordInput = defineProtocolObject({}, { policy: 'closed' });
const recordResult = defineProtocolObject({ recorded: defineProtocolLiteral(true) }, { policy: 'closed' });
const recordProtocol = defineContributionProtocol({ id: 'session-record', version: 1, operations: { record: { required: true,
  input: { kind: 'protocolDefined', schema: recordInput }, resultSchema: recordResult,
  action: { surfaces: ['plugin'], dangerLevel: 'writesRemote' } } } });
const machineContributes = definePlugin({ id: machinePluginId, version: '1.0.0', actions: { record: { title: 'Record remotely',
  surfaces: ['plugin'], dangerLevel: 'writesRemote', confirmation: { title: 'Record remotely' }, inputSchema: recordInput,
  resultSchema: recordResult, run: async () => ({ recorded: true }) } },
contributesTo: { [accountPluginId]: { records: { machine: recordProtocol.contribute({ operations: {
  record: recordProtocol.operations.record.bind('record') } }) } } } }).manifest.contributes;

/** The person's Home with its own comment records and checks. Only the fixture's sign-in is exchanged for one this Home issued. */
async function createCommentHome(h: Awaited<ReturnType<typeof createInstalledProjectAgentDaemonFixture>>) {
  const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-publication-', initAuth: true, initEncrypt: true });
  onTestFinished(() => harness.close());
  await db.account.create({ data: { id: 'requester', publicKey: 'requester', encryptionMode: 'plain' } });
  // The computer signs as the Machine it is registered as.
  await updateMachineRegistration(current => ({ ...current, machineId: 'machine', confirmedByServer: true }));
  const { installationId, privateKey } = h.f.installation;
  await createTrustedMachineInstallation({ accountId: 'requester', machineId: 'machine', installationId,
    keyPair: tweetnacl.sign.keyPair.fromSecretKey(new Uint8Array(Buffer.from(privateKey, 'base64url'))) });
  await db.session.create({ data: { id: h.sessionId, accountId: 'requester', tag: h.sessionId, metadata: '{}', encryptionMode: 'plain', projectKey: 'project-a',
    runtimeMachineTarget: { homeId: await getOrCreateServerIdentityId(), accountId: 'requester', sessionId: h.sessionId, machineId: 'machine', installationId } } });
  await db.accessKey.create({ data: { accountId: 'requester', machineId: 'machine', sessionId: h.sessionId, data: '{}' } });
  const home = createAuthenticatedTestApp({ authentication: 'real' });
  onTestFinished(() => home.close());
  registerReviewCommentRoutes(home);
  await home.ready();
  const token = await createAccountTokenForTests('requester', { kind: 'account', authority: 'present_user' });
  return { request: async (method: 'GET' | 'POST', address: string, config: { headers?: unknown } | undefined, body?: unknown) => {
    const url = new URL(address);
    const response = await home.inject({ method, url: `${url.pathname}${url.search}`, headers: { ...config?.headers as Record<string, string>,
      authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { payload: body as object }) });
    return { status: response.statusCode, data: response.json() };
  } };
}

/**
 * An Agent's Session starts an Account plugin Action that uses a second, plugin-only Action on one Machine.
 * With `chain`, that Account Action is itself used by a Machine Action of the same plugin, which the Agent
 * starts directly ('machine') or through another Account Action ('account').
 */
async function sessionPluginChild(options: Readonly<{ requester?: string; approvalProfileId?: string; machineId?: string;
  chain?: 'machine' | 'account'; cancelsChild?: boolean;
  /** The Machine plugin's own `lead` Action uses its `effect` Action of this danger level in the same daemon. */
  effect?: 'externalSideEffect' | 'writesRemote' | 'destructive'; actionsSettings?: ActionsSettingsV1;
  runnerAuthority?: boolean; directAccountWrite?: boolean; parentDanger?: 'confirms';
  /** An Action that asks (`publish`), or never does (`quiet`), hands its post to an internal step, as the forge plugins do. Comments live in a real Home. */
  publishes?: true;
  /** The step reaches the daemon with an API token, or its Home is from before steps named an Ask. */
  stepAsToken?: true; olderHome?: true }> = {}) {
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    boundary.control = null;
    resetServerFeaturesClientForTests();
  });
  const effects: string[] = [];
  Reflect.set(globalThis, '__sessionPluginChildEffects', effects);
  const machineId = options.machineId ?? 'machine';
  const callingPluginId = options.chain || options.publishes ? machinePluginId : accountPluginId;
  // Read-only parents need no Ask of their own under any profile, so an Ask can only be the child's.
  const startAction = { id: 'start', title: 'Start from an Agent', scopes: ['global'], surfaces: options.chain ? ['plugin'] : ['agent'],
    ...(options.parentDanger ? { dangerLevel: 'writesRemote', confirmation: { title: 'Start' } } : { dangerLevel: 'safe', readOnly: true }), placementBindings: [],
    execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } }, inputSchema: objectSchema };
  const accountWrite = { ...startAction, id: 'change', title: 'Change a record', readOnly: false,
    dangerLevel: 'writesRemote', confirmation: { title: 'Change a record' },
    execution: { ...startAction.execution, invokingUi: true } };
  const firstAction = { ...startAction, id: 'first', title: 'Start first', surfaces: ['agent'] };
  const publishing = { ...startAction, inputSchema: openSchema, surfaces: ['agent', 'plugin'], readOnly: false, dangerLevel: 'externalSideEffect',
    confirmation: { title: 'Publish' }, confirmationWhen: { presentUserUi: false } };
  const stepCallers = options.publishes ? [{ ...publishing, id: 'publish', title: 'Publish' },
    { ...startAction, inputSchema: openSchema, id: 'quiet', title: 'Publish quietly', surfaces: ['agent'] },
    { ...startAction, inputSchema: openSchema, id: 'below', title: 'Publish through publish', surfaces: ['agent'] }] : [];
  // Declared as the GitHub plugin declares its `-native` steps.
  const publishStep = { ...publishing, id: 'publish-native', title: 'Publish', surfaces: ['plugin'],
    confirmationWhen: { presentUserUi: false, cli: false }, execution: { target: 'daemon' } };
  // Offered to Agents too, so a saved choice names it.
  const otherAction = { ...publishStep, id: 'other', title: 'Delete elsewhere', surfaces: ['agent', 'plugin'] };
  const machineActions = [...machineContributes.actions ?? [], ...(options.publishes ? [publishStep, otherAction, ...stepCallers] : []), ...(options.chain ? [{ id: 'chain', title: 'Start on the Machine',
    scopes: ['global'], surfaces: ['agent', 'plugin', 'cli'], dangerLevel: 'safe', readOnly: true, placementBindings: [],
    execution: { target: 'daemon' }, inputSchema: objectSchema }, startAction, firstAction] : []),
  ...(options.effect ? [{ id: 'lead', title: 'Lead', scopes: ['global'], surfaces: ['agent', 'cli'], dangerLevel: 'safe', readOnly: true,
    placementBindings: [], execution: { target: 'daemon' }, inputSchema: objectSchema },
  { id: 'effect', title: 'Change something outside', scopes: ['global'], surfaces: ['agent', 'plugin'], dangerLevel: options.effect, confirmation: { title: 'Change something outside' },
    placementBindings: [], execution: { target: 'daemon' }, inputSchema: objectSchema }] : [])];
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
  encryption: null, credentialProvenance: 'stored_session' as const };
  const origin = async () => ({ serverIdentityId: homeId, machineId: 'machine' });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, {
    manifest: createPluginManifestV2Fixture({ id: machinePluginId, contributes: {
      agents: [{ id: 'agent', title: 'Project launch Agent', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
      actions: machineActions, targetedPluginContributions: machineContributes.targetedPluginContributions,
    } }),
    files: {
      'agent.mjs': `export function factory() { return { sessions: { open() { throw new Error('No Agent open'); } } }; }`,
      'daemon.mjs': `import { factory } from './agent.mjs';
        export function activate(api) {
          api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
          api.actions.register('record', async (_input, context) => {
            globalThis.__sessionPluginChildEffects.push('record');
            if (${options.cancelsChild === true}) {
              globalThis.__sessionPluginChildCancel.abort();
              globalThis.__sessionPluginChildEffects.push(context.signal.aborted ? 'stopped' : 'still running');
            }
            return { recorded: true };
          });
          ${options.publishes ? `api.actions.register('publish-native', async (input, context) => {
            await globalThis.__sessionPluginChildPublish(context.services.actions, input); return { published: true }; });
          api.actions.register('other', async () => { globalThis.__sessionPluginChildEffects.push('other'); return {}; });` : ''}
          ${options.chain ? `api.actions.register('chain', async (_input, context) =>
            context.services.actions.execute({ pluginId: '${machinePluginId}', localId: 'start' }, {}));` : ''}
          ${options.effect ? `api.actions.register('lead', async (_input, context) => ({
              lead: await context.services.actions.execute({ pluginId: '${machinePluginId}', localId: 'effect' }, {}) }));
            api.actions.register('effect', async () => { globalThis.__sessionPluginChildEffects.push('effect'); return { changed: true }; });` : ''}
        }`,
    },
  }, undefined, {
    pluginRuntimeOptions: { resolveCurrentMachineId: () => 'machine', resolveCurrentMachineExecutionOriginContext: origin,
      // The daemon binds its own profile id to the Home identity, as startup does.
      externalActionHomeBinding: { serverId: 'session-home', serverIdentityId: homeId } },
    ordinaryAccountSession: true, credentials, externalActionAccountId: 'requester', accountActionCredentials: credentials,
    requesterCredentials: credentials, homeServerIdentityId: homeId, machineAccess: { custodianAccountId: 'requester', role: 'manage' },
    accountSettings: { actionsSettingsV1: options.actionsSettings ?? normalizeActionsSettingsV1({ v: 1 }) },
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) }),
    resolveCurrentMachineExecutionOriginContext: origin,
  });
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('Missing installed external Action owner');
  if (options.runnerAuthority) {
    // The Session's live runner authority, as its host publishes it; an answer given after the call returned rechecks it.
    const authority = { happyHomeDir: h.f.directory, publicReleaseRing: configuration.publicReleaseRing };
    const bridge = await publishAgentRuntimeDaemonServiceAuthority({ ...authority, path: await createAgentRuntimeDaemonServiceAuthorityPath(authority),
      sessionId: h.sessionId, runner: h.runner, retainedAgent: h.retainedAgent, httpPort: 43129, capability: 'a'.repeat(43) });
    h.tracked.agentRuntimeDaemonServiceAuthorityFilePath = bridge.path;
    h.tracked.agentRuntimeDaemonServiceCapabilityHash = bridge.capabilityDigest;
  }
  // The Machine socket on which this daemon hands a message to a Session.
  const sent: Array<Readonly<{ sessionId: string; localId: string; text: unknown }>> = [];
  if (options.runnerAuthority) onTestFinished(installDaemonMachineAdmissionTransport({ serverId: configuration.activeServerId, transport: async request => {
    const message = UserMessageSchema.parse(openSessionMessageContent({ mode: 'plain', ctx: null, content: SessionMessageContentSchema.parse(request.content) }));
    sent.push({ sessionId: request.sessionId, localId: request.localId, text: message.content.type === 'text' ? JSON.parse(message.content.text) : message.content });
    return { status: 'accepted', localId: request.localId };
  } }));

  // The Account plugin is the requester's own release, read from Home.
  const app = fastify();
  onTestFinished(() => app.close());
  const directory = await mkdtemp(join(tmpdir(), 'session-plugin-child-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const manifest = createPluginManifestV2Fixture({ id: callingPluginId, entrypoints: {},
    contributes: { actions: options.chain || options.publishes ? machineActions : options.directAccountWrite ? [startAction, accountWrite] : [startAction] } });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: '@example/session-parent', type: 'module',
    exports: { './happier-plugin-ui/account-runtime': './index.mjs' } }), 'utf8');
  await writeFile(join(directory, 'index.mjs'), `export const manifest = ${JSON.stringify(manifest)};
    export function activateAccount(api) {
      ${options.publishes ? `for (const id of ['publish', 'quiet']) api.actions.register(id, async (input, context) =>
        globalThis.__sessionPluginChildHandOver(step => context.services.actions.execute({ pluginId: '${machinePluginId}', localId: 'publish-native' }, step), input));
      api.actions.register('below', async (input, context) => context.services.actions.execute({ pluginId: '${machinePluginId}', localId: 'publish' }, input));` : ''}
      ${options.publishes ? '' : `api.actions.register('start', async (_input, context) => {
        const cancel = globalThis.__sessionPluginChildCancel = new AbortController();
        return await context.services.actions.execute({ pluginId: '${machinePluginId}', localId: 'record' }, {},
          { signal: cancel.signal${options.machineId ? `, machineId: '${options.machineId}'` : ''} });
      });`}
      ${options.directAccountWrite ? `api.actions.register('change', async () => {
        globalThis.__sessionPluginChildEffects.push('account-change');
        return { changed: true };
      });` : ''}
      ${options.chain ? `api.actions.register('first', async (_input, context) =>
        context.services.actions.execute({ pluginId: '${machinePluginId}', localId: 'chain' }, {}));` : ''}
    }
    export function activate() {}`, 'utf8');
  await registerAuthoredAccountActionRelease(app, 'requester', { primary: { manifest, projectRoot: directory, entryPath: join(directory, 'index.mjs') } });
  await app.ready();

  const receiver = installationKeyPairFixture();
  const installationId = machineId === 'machine' ? h.f.installation.installationId : 'other-installation';
  const machineRow = (id: string, custodian: string, installation: Readonly<{ installationId: string; publicKey: string }>) =>
    MachinePublishedRowV1Schema.parse({ id, kind: 'persistent', managedMachineRef: null, metadata: null, metadataVersion: 0,
      daemonState: null, daemonStateVersion: 0, active: true, revokedAt: null, replacedByMachineId: null, storageMode: 'plain',
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId: installation.installationId,
      ...installationKeysAnswerFixture(installation),
      installationPublicKey: Buffer.from(installation.publicKey, 'base64').toString('base64'),
      access: { custodian: { accountId: custodian, displayName: 'Custodian' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
  const machineRows: Readonly<Record<string, ReturnType<typeof machineRow>>> = {
    '/v1/machines/machine': machineRow('machine', 'requester', h.f.installation),
    '/v1/machines/other-machine': machineRow('other-machine', 'other-person', { installationId: 'other-installation',
      publicKey: Buffer.from(receiver.publicKey).toString('base64') }),
  };
  const commentHome = options.publishes ? await createCommentHome(h) : null;
  const relayed: Array<ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>> = [];
  const asks = new Map<string, Record<string, unknown>>();
  const homeRead = vi.mocked(axios.get).getMockImplementation();
  const homeWrite = vi.mocked(axios.post).getMockImplementation();
  if (!homeRead || !homeWrite) throw new Error('Missing Home transport boundary');
  const homeFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    const url = new URL(args[0] instanceof Request ? args[0].url : String(args[0]));
    if (url.pathname === '/v1/features/authenticated' || url.pathname === '/v1/features') return Response.json(
      FeaturesResponseSchema.parse({ features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } }));
    return await homeFetch(...args);
  });
  vi.mocked(axios.get).mockImplementation(async (...args) => {
    const url = new URL(String(args[0]));
    if (commentHome && url.pathname.startsWith('/v1/reviews/comments')) return await commentHome.request('GET', axios.getUri({ url: url.href, params: args[1]?.params }), args[1]);
    if (url.pathname.startsWith('/v1/artifacts')) {
      const ask = asks.get(url.pathname.slice('/v1/artifacts/'.length));
      if (ask) return { status: 200, data: ask };
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
      return { status: response.statusCode, data: response.json() };
    }
    const machine = machineRows[url.pathname];
    if (machine) return { status: 200, data: { machine } };
    if (url.pathname.includes('/messages/by-local-id/')) throw Object.assign(new Error('Not found'), { isAxiosError: true,
      response: { status: 404, data: { error: 'Message not found' } } });
    const response = await homeRead(...args);
    if (url.pathname !== `/v2/sessions/${h.sessionId}`) return response;
    return { ...response, data: { ...response.data, session: { ...response.data.session, metadata: JSON.stringify({
      ...JSON.parse(response.data.session.metadata), machineId: 'machine', ...(options.runnerAuthority ? { permissionMode: 'default' } : {}),
      ...(options.approvalProfileId ? { approvalProfileId: options.approvalProfileId } : {}) }) } } };
  });
  vi.mocked(axios.post).mockImplementation(async (...args) => {
    const path = new URL(String(args[0])).pathname;
    if (path.startsWith('/v1/plugins/availability/')) {
      const response = await app.inject({ method: 'POST', url: path, payload: args[1] as object });
      return { status: response.statusCode, data: response.json() };
    }
    if (path === '/v2/sessions/access-grants/list') return { status: 200, data: { visibility: 'complete', primaryTeamId: null, grants: [],
      owner: { kind: 'account', accountId: 'requester', firstName: 'Requester', lastName: null, username: 'requester', avatarUrl: null },
      effectiveAccess: { v: 1, level: 'owner', capabilities: { readTranscript: true, submitAgentInput: true, editSessionRecords: true,
        approveRuntimePermissions: true, manageAccess: true, managePermissionDelegation: true, managePublicLink: true, archiveSession: true,
        renameSession: true, assignResponsibility: true, stopSession: true, deleteSession: true }, sources: [{ kind: 'owner' }] },
      // The guest may still write in the Session, so Home lets them see the Ask they answer.
      ...((args[1] as { recipientAccountId?: string }).recipientAccountId === 'guest' ? { recipientAccess: { accountId: 'guest', effectiveAccess: {
        v: 1, level: 'edit', sources: [{ kind: 'direct', shareId: 'share-guest' }],
        capabilities: projectSessionAccessCapabilitiesV1({ owner: false, grants: [{ accessLevel: 'edit', canApprovePermissions: false }] }) } } } : {}) } };
    if (path === '/v1/artifacts/read') return artifactReadResponse(args[1], id => asks.get(id) ?? null);
    if (path === '/v1/artifacts' || asks.has(path.slice('/v1/artifacts/'.length))) {
      const existing = asks.get(path.slice('/v1/artifacts/'.length));
      const mutation = readCarrierMutation(args[1]);
      const version = Number(existing?.bodyVersion ?? 0) + 1;
      const next = { ...existing, ...mutation, ownerAccountId: 'requester', access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
        headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
      asks.set(String(next.id), next);
      return { status: 200, data: { id: next.id, success: true, headerVersion: version, bodyVersion: version } };
    }
    if (path.endsWith('/execution-authorization/verify')) return { status: 200, data: { ok: true } };
    const minted = path.match(/^\/v1\/actions\/([^/]+)\/execution-authorization$/u);
    if (minted) {
      // Home mints the child for the signed request it receives and binds the plugin caller that request names.
      const request = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
      const invocation = request.envelope.pluginInvocation;
      if (options.olderHome && invocation?.kind === 'clientPluginAction' && 'answeredAskId' in invocation.clientActionBinding) {
        return { status: 400, data: { error: 'invalid_request', code: 'invalid_envelope' } };
      }
      return { status: 200, data: JSON.parse(JSON.stringify(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'child-root', installationRecipient: installationRecipientAnswerFixture(machineId === 'machine' ? h.f.installation : receiver, installationId), binding: {
        accountId: 'requester', custodianAccountId: machineId === 'machine' ? 'requester' : 'other-person', serverIdentityId: homeId,
        authentication: { kind: 'terminal', tokenEpoch: 0 }, accountEncryptionMode: 'plain', machineId: request.machineId, installationId,
        admittedMachineRole: 'manage', actionId: decodeURIComponent(minted[1]!), requestId: request.envelope.requestId,
        target: request.envelope.target, ...(path.startsWith('/v1/actions/action.invoke/') ? {
          contributedActionId: formatQualifiedPluginActionId(ActionInvokeInputSchema.parse(request.envelope.input).action) } : {}),
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        sessionActionOrigin: request.sessionActionOrigin, sessionActionSource: request.sessionActionSource,
        ...(invocation?.kind === 'clientPluginAction' ? { sessionPluginChild: invocation.clientActionBinding } : {}),
      } }))) };
    }
    if (commentHome && path.startsWith('/v1/reviews/comments')) return await commentHome.request('POST', String(args[0]), args[2], args[1]);
    if (path !== '/v1/actions/action.invoke') return await homeWrite(...args);
    // Home's relay hands the unchanged signed child to the installed daemon it names, and a closed request ends it there.
    const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
    relayed.push(body);
    if (body.machineId !== 'machine') return { status: 200, data: { v: 1, actionId: 'action.invoke', requestId: body.envelope.requestId,
      execution: { ok: true, result: { recorded: true } } } };
    const sessionActionOrigin = body.executionAuthorization?.binding.sessionActionOrigin;
    if (!body.executionAuthorization || !sessionActionOrigin) throw new Error('The relayed child names no Session');
    const received = await executeExternalAction({ ...owner, actionId: 'action.invoke', envelope: body.envelope,
      executionAuthorization: body.executionAuthorization, currentMachineId: 'machine', currentAccountId: 'requester',
      currentInstallationId: installationId, verifyExecutionAuthorization: async () => true,
      signal: AbortSignal.any([h.signal, ...(args[2]?.signal instanceof AbortSignal ? [args[2].signal] : [])]),
      principal: options.stepAsToken ? { accountId: 'requester', principalId: 'pat-principal', credentialId: 'pat-1', authority: 'account_automation', grant: API_TOKEN_FULL_GRANT_V1 }
        : { accountId: 'requester', authority: 'account_automation', authentication: { kind: 'terminal', tokenEpoch: 0 }, sessionActionOrigin } });
    if (received.kind !== 'response') throw new Error(`The receiving daemon refused the request: ${JSON.stringify(received)}`);
    return { status: 200, data: received.response };
  });
  const askViewers: string[] = [];
  vi.spyOn(axios, 'put').mockImplementation(async (url, input) => {
    const artifactId = new URL(String(url)).pathname.split('/')[3]!;
    const { principal, accessLevel } = input as { principal: { kind: 'account'; accountId: string }; accessLevel: 'view' };
    askViewers.push(principal.accountId);
    return { status: 200, data: { artifactId, ownerAccountId: 'requester', access: 'owner', changed: true,
      grants: [{ principal, accessLevel, createdByAccountId: 'requester', createdAt: 1, display: { name: null } }] } };
  });
  const direct: string[] = [];
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
    if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
      direct.push(request.method);
      if (!options.publishes) return { ok: true, result: { recorded: true } };
      // Home hands the unchanged request to the installed daemon with the sender's admission.
      return await h.rpc.invokeLocal(request.method, request.request, { rpcContext: {
        callerAuthority: request.authorityCeiling ?? 'present_user', machineAdmission: { actorAccountId: 'requester', custodianAccountId: 'requester',
          machineId: 'machine', installationId, role: 'manage', encryptionMode: 'plain' } } });
    }
    return readDaemonSourceDeclarations(h.plugin.registry, DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.request));
  });
  await runWithServerHttpBaseUrl(homeUrl, () => ensureCliActionPolicySettings(credentials, homeUrl));
  const execute = (actionId: 'action.invoke' | 'reviews.comments.create', input: unknown, turn?: AbortSignal) => h.dispatch({
    kind: 'action.execute', surface: 'agent', actionId, requestId: h.operationBase().requestId, toolCallId: 'tool-start',
    input,
    // The Agent's tool bridge names the Agent of this Session as the author on each call.
    ...(options.publishes ? { reviewCommentPrincipal: { actor: { kind: 'agent', agentId: 'claude', sessionId: h.sessionId } } } : {}),
    witness: { turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
      agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      actionRequestAttributionV1: { requestRef: 'input', requester: { serverId: homeId, accountId: options.requester ?? 'requester' },
        persona: { serverId: homeId, sessionId: h.sessionId }, origin: null } },
  }, undefined, turn);
  const invoke = (action: Readonly<{ pluginId: string; localId: string }>, turn?: AbortSignal, input: unknown = {}) => execute('action.invoke', { action, input }, turn);
  // The same signed request without a Session behind it, as the person's own command line sends it.
  const startWithoutSession = async (localId = 'chain') => {
    const requestId = 'request-without-session';
    const envelope = { v: 1 as const, requestId, target: { kind: 'machine' as const, machineId: 'machine' },
      input: { action: { pluginId: localId === 'chain' ? callingPluginId : machinePluginId, localId }, input: {} } };
    const principal = { accountId: 'requester', authority: 'account_automation' as const,
      authentication: { kind: 'terminal' as const, tokenEpoch: 0 } };
    return await executeExternalAction({ ...owner, actionId: 'action.invoke', envelope, currentMachineId: 'machine',
      currentAccountId: 'requester', currentInstallationId: installationId, verifyExecutionAuthorization: async () => true,
      signal: h.signal, principal, executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'own-root',
        binding: { accountId: 'requester', custodianAccountId: 'requester', serverIdentityId: homeId,
          authentication: principal.authentication, accountEncryptionMode: 'plain', machineId: 'machine', installationId,
          admittedMachineRole: 'manage', actionId: 'action.invoke', requestId, target: envelope.target,
          contributedActionId: formatQualifiedPluginActionId(envelope.input.action),
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope) } }) });
  };
  const readAsks = () => [...asks.values()].map(ask => {
    const body = JSON.parse((decodePlainArtifactStoredContent(String(ask.body)) as { body: string }).body) as Record<string, unknown>;
    return (body.request ?? body) as Record<string, unknown>;
  });
  const readAsk = () => readAsks()[0] ?? null;
  const changeStoredProof = (proof: 'missing' | 'altered') => {
    const row = [...asks.values()][0];
    if (!row) throw new Error('No approval request was saved');
    const stored = decodePlainArtifactStoredContent(String(row.body)) as { body: string };
    const body = JSON.parse(stored.body);
    const origin = (body.request ?? body).executionOriginV1;
    if (proof === 'missing') delete origin.externalActionInputSignature;
    else origin.externalActionInputSignature = Buffer.alloc(3309, 1).toString('base64url');
    asks.set(String(row.id), { ...row, body: encodePlainArtifactStoredContent({ ...stored, body: JSON.stringify(body) }) });
  };
  /** Replaces the first Ask by another one the Home could hold; a shape the real store would refuse fails the test. */
  const replaceAsk = (change: (ask: TargetActionApprovalRequestV1) => unknown) => {
    const row = [...asks.values()][0];
    if (!row) throw new Error('No approval request was saved');
    const stored = decodePlainArtifactStoredContent(String(row.body)) as { body: string };
    const changed = change(TargetActionApprovalRequestV1Schema.parse(JSON.parse(stored.body)));
    if (!changed) { asks.delete(String(row.id)); return; }
    const request = TargetActionApprovalRequestV1Schema.parse(changed);
    asks.set(String(row.id), { ...row, header: encodePlainArtifactStoredContent(buildTargetActionApprovalArtifactHeaderV1(request)),
      body: encodePlainArtifactStoredContent({ ...stored, body: JSON.stringify(request) }) });
  };
  // The answer as the Session's daemon receives it: Home names the person who decided.
  const answer = async (accountId: string, decision: 'approve' | 'reject', accessCurrent = true) => await runWithServerHttpBaseUrl(homeUrl, async () =>
    await owner.executor.execute('approval.request.decide', { artifactId: [...asks.keys()][0]!, decision }, {
      surface: 'rpc', authority: 'present_user', runtimeAccountId: 'requester', requesterApprovalDecision: { sessionId: h.sessionId,
        actor: { kind: 'accountUser', accountId, relationship: accountId === 'requester' ? 'owner' : 'sharedApprover' }, isCurrent: async () => accessCurrent } }));
  /** The Session's Agent drafts an answer with its own tool, and the person accepts it. */
  const acceptedDraft = async () => {
    const workspace = { machineId: 'machine', path: '/repo' };
    const drafted = await execute('reviews.comments.create', bindContextualActionToolInput({ actionId: 'reviews.comments.create',
      input: { ...JSON.parse(REVIEW_COMMENT_ACTION_VOICE_EXAMPLES['reviews.comments.create']), workspace, projectId: 'project-a' },
      context: { defaultSessionId: h.sessionId } })) as { ok: boolean; result?: { outcome?: { result?: unknown } } };
    const created = ReviewCommentCreateResponseV1Schema.safeParse(drafted.result?.outcome?.result);
    if (!created.success) throw new Error(`The Agent's draft was refused: ${JSON.stringify(drafted)}`);
    expect(created.data.comment).toMatchObject({ state: 'proposed', sessionId: h.sessionId, author: { kind: 'agent' } });
    return ReviewCommentTransitionResponseV1Schema.parse(await runWithServerHttpBaseUrl(homeUrl, () =>
      createCliReviewCommentActionExecutorFromCredentials({ credentials })('reviews.comments.transition', { commentId: created.data.comment.id, workspace, projectId: 'project-a',
        expectedState: 'proposed', toState: 'open', expectedServerRevision: 1, clientMutationId: 'accept-draft' }))).comment;
  };
  /** A comment the person wrote themselves, in this or another Session. */
  const ownComment = async (sessionId: string) => {
    if (sessionId !== h.sessionId) await db.session.create({ data: { id: sessionId, accountId: 'requester', tag: sessionId, metadata: '{}', encryptionMode: 'plain' } });
    return ReviewCommentCreateResponseV1Schema.parse(await runWithServerHttpBaseUrl(homeUrl, () =>
      createCliReviewCommentActionExecutorFromCredentials({ credentials })('reviews.comments.create', { sessionId, workspace: { machineId: 'machine', path: '/repo' },
        anchor: { kind: 'line', filePath: 'src/main.ts', line: 4 }, snapshot: { kind: 'none', capturedAt: 1 }, body: 'Written by the person.',
        authorIntent: 'open', clientMutationId: 'own-comment' }))).comment;
  };
  // The Session's owner answers their own Ask in their signed-in App, which sends the answer signed through Home.
  const answerAsOwner = async (decision: 'approve' | 'reject') => {
    const ownInstallationId = h.f.installation.installationId;
    const requestId = `answer-${decision}`;
    const envelope = { v: 1 as const, requestId, target: { kind: 'machine' as const, machineId: 'machine' },
      input: { artifactId: [...asks.keys()][0]!, decision, serverIdentityId: homeId, originServerId: 'session-home' } };
    const principal = { accountId: 'requester', authority: 'present_user' as const, authentication: { kind: 'account' as const, tokenEpoch: 0 } };
    const received = await runWithServerHttpBaseUrl(homeUrl, () => executeExternalAction({ ...owner, actionId: 'approval.request.decide', envelope,
      currentMachineId: 'machine', currentAccountId: 'requester', currentInstallationId: ownInstallationId, verifyExecutionAuthorization: async () => true,
      signal: h.signal, principal, executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'answer-root',
        installationRecipient: installationRecipientAnswerFixture(h.f.installation, ownInstallationId),
        binding: { accountId: 'requester', custodianAccountId: 'requester', serverIdentityId: homeId, authentication: principal.authentication,
          accountEncryptionMode: 'plain', machineId: 'machine', installationId: ownInstallationId, admittedMachineRole: 'manage', actionId: 'approval.request.decide', requestId,
          target: envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
          approvalDecisionAdmission: projectExternalActionApprovalDecisionAdmissionV1(envelope.input) } }) }));
    if (received.kind !== 'response' || !('execution' in received.response) || !received.response.execution.ok) {
      throw new Error(`The owner's answer was refused: ${JSON.stringify(received)}`);
    }
  };
  return { invoke, acceptedDraft, ownComment, answer, answerAsOwner, changeStoredProof, replaceAsk, sent, startWithoutSession, start: () => invoke({ pluginId: callingPluginId,
    localId: options.chain === 'machine' ? 'chain' : options.chain ? 'first' : 'start' }), effects, relayed, direct, asks, askViewers, readAsk, readAsks, sessionId: h.sessionId };
}

it('runs a plugin-only Action on the person’s own Machine as the child of their Session', async () => {
  const child = await sessionPluginChild();
  const result = await child.start();
  expect(result, JSON.stringify([child.effects, result])).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { recorded: true } } } });
  expect(child.effects).toEqual(['record']);
  expect(child.readAsk()).toBeNull();
  expect(child.direct).toEqual([]);
}, 120_000);

/** The first Action waits while its child asks; a call that ends before an Ask reports its result. */
const waitForAsk = (child: Awaited<ReturnType<typeof sessionPluginChild>>, pending: Promise<unknown>) => Promise.race([
  vi.waitFor(() => expect(child.readAsk()).not.toBeNull(), { timeout: 20_000 }),
  pending.then(result => { if (!child.readAsk()) throw new Error(`Ended before it asked: ${JSON.stringify(result)}`); }),
]);

it.each([
  { name: 'the Session’s stricter approval profile', options: { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID }, requester: 'requester',
    ask: { automaticChecks: { subjects: expect.arrayContaining([
      { role: 'context', subject: { kind: 'approvalProfile', serverId: homeId, profileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } }]) } } },
  { name: 'a guest who sent the message', options: { requester: 'guest' }, requester: 'guest',
    // The Ask names the person whose message started the work, and the Session it came from.
    ask: { executionOriginV1: { actionRequestAttributionV1: { requester: { accountId: 'guest' }, persona: { sessionId: 'ordinary-native-owner' } } } } },
])('asks before the child on the own Machine runs for $name', async ({ options, requester, ask }) => {
  const child = await sessionPluginChild(options);
  const pending = child.start();
  await waitForAsk(child, pending);
  expect(child.effects).toEqual([]);
  expect(child.readAsk()).toMatchObject({ kind: 'plugin_target_action', status: 'open',
    qualifiedActionId: `${machinePluginId}/actions/record`, ...ask });
  expect(child.relayed).toHaveLength(1);
  expect(child.relayed[0]).toMatchObject({ machineId: 'machine', executionAuthorization: { binding: {
    sessionActionOrigin: { caller: { sessionId: child.sessionId }, callerPermissionMode: 'default', actionRequestAttributionV1: { requester: { accountId: requester } } } } } });
  if (requester === 'guest') {
    // The calling Action waits for the guest and then receives what its child returned.
    const answered = await child.answer('guest', 'approve');
    expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true });
  }
  const result = await pending;
  if (requester === 'guest') expect(result, JSON.stringify(result)).toMatchObject({ ok: true,
    result: { outcome: { ok: true, result: { recorded: true } } } });
  expect(child.effects, JSON.stringify(result)).toEqual(requester === 'guest' ? ['record'] : []);
}, 120_000);

it.each(['requester', 'guest'])('lends no sign-in to a Machine Action the Agent starts for %s when it uses an Account Action', async requester => {
  const child = await sessionPluginChild({ chain: 'machine', requester });
  const result = await child.start();
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { outcome: { ok: false,
    errorCode: 'plugin_action_execution_placement_unavailable' } } });
  expect(child.direct).toEqual([]);
  expect(child.relayed).toEqual([]);
  expect(child.effects).toEqual([]);
}, 120_000);

it.each(['requester', 'guest'])('ends a longer chain the Agent starts for %s before its last Machine Action', async requester => {
  const child = await sessionPluginChild({ chain: 'account', requester, approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID });
  const result = await child.start();
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { outcome: { ok: false,
    errorCode: 'plugin_action_execution_placement_unavailable' } } });
  expect(child.relayed).toHaveLength(1);
  expect(child.direct).toEqual([]);
  expect(child.effects).toEqual([]);
}, 120_000);

it('completes the same Actions when no Session started them', async () => {
  const child = await sessionPluginChild({ chain: 'machine' });
  const result = await child.startWithoutSession();
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: { recorded: true } } } });
  expect(child.direct).toEqual([RPC_METHODS.DAEMON_PLUGIN_STRUCTURED_MESSAGE_ACTION_EXECUTE]);
}, 120_000);

it('stops the child on the own Machine when the calling plugin cancels it', async () => {
  const child = await sessionPluginChild({ cancelsChild: true });
  await child.start();
  expect(child.effects).toEqual(['record', 'stopped']);
}, 120_000);

it('sends the child to another person’s Machine through Home with its plugin caller and sender', async () => {
  const child = await sessionPluginChild({ requester: 'guest', machineId: 'other-machine' });
  const result = await child.start();
  expect(result, JSON.stringify([child.effects, result])).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { recorded: true } } } });
  expect(child.direct).toEqual([]);
  expect(child.relayed).toHaveLength(1);
  expect(child.relayed[0]).toMatchObject({ machineId: 'other-machine',
    envelope: { pluginInvocation: { kind: 'clientPluginAction', clientActionBinding: { pluginId: accountPluginId, contributionLocalId: 'start' } } },
    executionAuthorization: { binding: { sessionPluginChild: { pluginId: accountPluginId },
      sessionActionOrigin: { caller: { sessionId: child.sessionId }, actionRequestAttributionV1: { requester: { accountId: 'guest' } } } } } });
}, 120_000);

it('keeps a plugin-only Action closed to the Agent itself', async () => {
  const child = await sessionPluginChild();
  const result = await child.invoke({ pluginId: machinePluginId, localId: 'record' });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { outcome: { ok: false } } });
  expect(child.effects).toEqual([]);
  expect(child.relayed).toEqual([]);
}, 120_000);

const lead = { pluginId: machinePluginId, localId: 'lead' };
const effectAction = { pluginId: machinePluginId, localId: 'effect' };
it.each(['externalSideEffect', 'writesRemote', 'destructive'] as const)(
  'asks the guest before a plugin of the same daemon uses its %s Action, as when the Agent calls it', async effect => {
    const direct = await sessionPluginChild({ requester: 'guest', effect });
    await direct.invoke(effectAction);
    const directAsk = direct.readAsk();
    expect(directAsk).toMatchObject({ kind: 'plugin_target_action', status: 'open', requesterConfirmation: { requesterAccountId: 'guest' } });

    const child = await sessionPluginChild({ requester: 'guest', effect });
    const pending = child.invoke(lead);
    await waitForAsk(child, pending);
    expect(child.effects).toEqual([]);
    expect(child.readAsk()).toMatchObject({ kind: 'plugin_target_action', status: 'open', qualifiedActionId: directAsk!.qualifiedActionId,
      requesterConfirmation: directAsk!.requesterConfirmation, summary: directAsk!.summary });
    await vi.waitFor(() => expect(child.askViewers).toEqual(direct.askViewers));
    expect(child.askViewers).toEqual(['guest']);
    await child.answer('guest', 'reject');
    await pending;
  }, 120_000);

it.each(['externalSideEffect', 'writesRemote', 'destructive'] as const)(
  'returns the result of a %s Action to the plugin that used it once the guest agrees', async effect => {
    const child = await sessionPluginChild({ requester: 'guest', effect });
    const pending = child.invoke(lead);
    await waitForAsk(child, pending);
    // Only the person who sent the message answers; the Session's owner cannot answer for them.
    expect(await child.answer('requester', 'approve')).toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(child.effects).toEqual([]);
    const answered = await child.answer('guest', 'approve');
    expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true });
    const result = await pending;
    expect(result, JSON.stringify([child.effects, result])).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { lead: { changed: true } } } } });
    expect(child.effects).toEqual(['effect']);
  }, 120_000);

it('ends the first Action without the effect when the guest declines', async () => {
  const child = await sessionPluginChild({ requester: 'guest', effect: 'externalSideEffect' });
  const pending = child.invoke(lead);
  await waitForAsk(child, pending);
  const answered = await child.answer('guest', 'reject');
  expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true });
  expect(await pending).toMatchObject({ ok: true, result: { outcome: { ok: false } } });
  expect(child.effects).toEqual([]);
}, 120_000);

it('closes the question of the second Action when the turn that asked it ends', async () => {
  const child = await sessionPluginChild({ requester: 'guest', effect: 'externalSideEffect' });
  const turn = new AbortController();
  const pending = child.invoke(lead, turn.signal);
  await waitForAsk(child, pending);
  turn.abort();
  await pending;
  await vi.waitFor(() => expect(child.readAsk()).toMatchObject({ kind: 'plugin_target_action', status: 'canceled' }), { timeout: 5_000 });
  expect(await child.answer('guest', 'approve')).toMatchObject({ ok: false });
  expect(child.readAsk()).toMatchObject({ status: 'canceled' });
  expect(child.effects).toEqual([]);
}, 120_000);

it.each([
  { name: 'the owner sent the message', requester: 'requester', saved: null },
  { name: 'the owner saved “don’t ask” for Agents', requester: 'guest', saved: false },
] as const)('runs the second Action without an Ask when $name', async ({ requester, saved }) => {
  const child = await sessionPluginChild({ requester, effect: 'externalSideEffect', ...(saved === null ? {} : {
    actionsSettings: setActionApprovalOverride({ settings: normalizeActionsSettingsV1({ v: 1 }),
      actionId: formatQualifiedPluginActionId(effectAction), surface: 'agent', approvalRequired: saved }) }) });
  const result = await child.invoke(lead);
  expect(result, JSON.stringify([child.effects, result])).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { lead: { changed: true } } } } });
  expect(child.effects).toEqual(['effect']);
  expect(child.readAsk()).toBeNull();
}, 120_000);

it('runs the second Action without an Ask when no Session started it', async () => {
  const child = await sessionPluginChild({ effect: 'externalSideEffect' });
  const result = await child.startWithoutSession('lead');
  expect(result, JSON.stringify(result)).toMatchObject({ kind: 'response', response: { execution: { ok: true, result: { lead: { changed: true } } } } });
  expect(child.readAsk()).toBeNull();
}, 120_000);

it.each(['approve', 'reject'] as const)('tells only the Session that asked, once, what came of a plugin Action after its guest answers %s', async decision => {
  const ask = await sessionPluginChild({ requester: 'guest', effect: 'destructive', runnerAuthority: true });
  const asked = await ask.invoke(effectAction);
  expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { kind: 'approval_request_created' } } } });
  expect(await ask.answer('requester', 'approve')).toMatchObject({ ok: false, errorCode: 'present_user_required' });
  expect(ask.sent).toEqual([]);
  const answered = await ask.answer('guest', decision);
  expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true });
  await ask.answer('guest', decision);
  expect(ask.effects).toEqual(decision === 'approve' ? ['effect'] : []);
  expect(ask.sent).toEqual([{ sessionId: ask.sessionId, localId: expect.stringMatching(/^approval-result:/u),
    text: expect.objectContaining({ actionId: formatQualifiedPluginActionId(effectAction), ...(decision === 'approve'
      ? { status: 'executed', execution: expect.objectContaining({ ok: true, result: { changed: true } }) } : { status: 'rejected' }) }) }]);
  expect(ask.readAsk()).toMatchObject({ status: decision === 'approve' ? 'executed' : 'rejected', delivery: { status: 'accepted' } });
}, 120_000);

const accountWrite = { pluginId: accountPluginId, localId: 'change' };

it.each(['approve', 'reject'] as const)('lets the steerer %s their own Account plugin Ask in the owner’s Session', async decision => {
  const request = await sessionPluginChild({ requester: 'guest', runnerAuthority: true, directAccountWrite: true });
  const pending = request.invoke(accountWrite);
  await waitForAsk(request, pending);
  expect(request.readAsk()).toMatchObject({
    kind: 'plugin_target_action', status: 'open',
    requesterConfirmation: { requesterAccountId: 'guest', executionAccountId: 'requester' },
    executionOriginV1: {
      accountId: 'requester',
      actionRequestAttributionV1: { requester: { accountId: 'guest' } },
      externalActionExecutionAuthorization: { binding: { accountId: 'requester' } },
      externalActionInputSignature: expect.any(String),
    },
  });
  await vi.waitFor(() => expect(request.askViewers).toContain('guest'));
  expect(await request.answer('requester', decision)).toMatchObject({ ok: false, errorCode: 'present_user_required' });
  expect(request.effects).toEqual([]);

  const answered = await request.answer('guest', decision);
  expect(answered, JSON.stringify(answered)).toMatchObject({ ok: true });
  expect(await pending).toMatchObject({ ok: true, result: { outcome: decision === 'approve'
    ? { ok: true, result: { changed: true } }
    : { ok: false } } });
  await request.answer('guest', decision);
  expect(request.effects).toEqual(decision === 'approve' ? ['account-change'] : []);
  expect(request.readAsk()).toMatchObject({ status: decision === 'approve' ? 'executed' : 'rejected' });
}, 120_000);

it.each(['lost-access', 'missing', 'altered'] as const)('refuses the steerer’s Account plugin approval for %s', async refusal => {
  const request = await sessionPluginChild({ requester: 'guest', runnerAuthority: true, directAccountWrite: true });
  const controller = new AbortController();
  const pending = request.invoke(accountWrite, controller.signal);
  try {
    await waitForAsk(request, pending);
    if (refusal !== 'lost-access') request.changeStoredProof(refusal);
    expect(await request.answer('guest', 'approve', refusal !== 'lost-access')).toMatchObject({ ok: false });
    expect(request.effects).toEqual([]);
  } finally {
    controller.abort();
    await pending.catch(() => undefined);
  }
}, 120_000);

const setStart = (approvalRequired: boolean) => setActionApprovalOverride({ settings: normalizeActionsSettingsV1({ v: 1 }),
  actionId: formatQualifiedPluginActionId({ pluginId: accountPluginId, localId: 'start' }), surface: 'agent', approvalRequired });
it('PROBE allowed parent keeps its Machine child', async () => {
  const child = await sessionPluginChild({ requester: 'guest', parentDanger: 'confirms', actionsSettings: setStart(false) });
  const pending = child.start();
  await waitForAsk(child, pending);
  expect(child.readAsk()).toMatchObject({ qualifiedActionId: machinePluginId + '/actions/record' });
  expect(await child.answer('guest', 'approve')).toMatchObject({ ok: true });
  expect(await pending).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { recorded: true } } } });
}, 120_000);
it('PROBE safe parent set to Ask asks the guest', async () => {
  const child = await sessionPluginChild({ requester: 'guest', actionsSettings: setStart(true) });
  const pending = child.start();
  await waitForAsk(child, pending);
  expect(child.readAsk()).toMatchObject({ qualifiedActionId: accountPluginId + '/actions/start', requesterConfirmation: { requesterAccountId: 'guest' } });
  expect(await child.answer('requester', 'approve')).toMatchObject({ ok: false, errorCode: 'present_user_required' });
  await child.answer('guest', 'reject'); await pending;
}, 120_000);

type StoredComment = Omit<Parameters<typeof buildReviewCommentPublicationEntryV1>[0], 'snapshot' | 'body'> & Readonly<{ snapshot: unknown; body?: unknown }>;
const publicationOf = (comment: StoredComment): ReviewCommentPublicationPlanV1 => ({
  target: { providerId: 'external-forge', nativeService: { pluginId: machinePluginId, localId: 'account' },
    entryRef: { sourceId: `${machinePluginId}/source`, kindId: 'pull-request', collisionScope: 'repo:1', entryId: '1' }, subtarget: null },
  baseRevision: 'base', headRevision: 'head', entries: [buildReviewCommentPublicationEntryV1({ ...comment,
    snapshot: ReviewCommentSnapshotV1Schema.parse(comment.snapshot), body: String(comment.body) })], verdict: null });

/** What a forge plugin's step does with the plan in its input: claim the comments, post them, then record what was posted. */
type Publishing = Awaited<ReturnType<typeof sessionPluginChild>>;
type Step = (input: unknown) => Promise<unknown>;
const publishIn = (child: Publishing, handOver: (step: Step, input: unknown) => Promise<unknown> = (step, input) => step(input)) => {
  Reflect.set(globalThis, '__sessionPluginChildHandOver', handOver);
  Reflect.set(globalThis, '__sessionPluginChildPublish', async (actions: { execute(id: string, input: unknown): Promise<unknown> },
    { plan }: { plan: ReviewCommentPublicationPlanV1 }) => {
    const claim = validateReviewCommentPublicationClaimAgainstPlanV1(plan, await actions.execute('reviews.comments.claimPublicationDispatch', plan));
    if (claim.disposition !== 'dispatch') { child.effects.push(claim.disposition); return; }
    child.effects.push('posted');
    await actions.execute('reviews.comments.claimPublicationDispatch', createReviewCommentPublicationSettlementRequestV1(plan, claim, {
      publicationPlanId: claim.publicationPlanId, entries: claim.entries.map(entry => ({ happierCommentId: entry.happierCommentId,
        publicationCorrelationId: entry.publicationCorrelationId, outcome: { kind: 'published', externalRef: 'reply-1' } })), verdict: { kind: 'notRequested' } }));
    child.effects.push('recorded');
  });
  onTestFinished(() => {
    Reflect.deleteProperty(globalThis, '__sessionPluginChildHandOver');
    Reflect.deleteProperty(globalThis, '__sessionPluginChildPublish');
  });
};
const planInput = (comment: StoredComment, change: Partial<ReviewCommentPublicationPlanV1> = {}) =>
  JSON.parse(JSON.stringify({ plan: { ...publicationOf(comment), ...change } })) as { plan: ReviewCommentPublicationPlanV1 };

/** The Agent asks to publish; `decision` is the answer to the first question that comes up. */
const publishFrom = async (child: Publishing, input: unknown, decision: 'approve' | 'reject', localId: 'publish' | 'quiet' | 'below' = 'publish') => {
  const pending = child.invoke({ pluginId: machinePluginId, localId }, undefined, input);
  await waitForAsk(child, pending);
  await child.answerAsOwner(decision);
  return await pending;
};
const claimAsks = (child: Publishing) => child.readAsks().filter(ask => ask.actionId === 'reviews.comments.claimPublicationDispatch').map(ask => ask.status);

it('posts and records the Agent’s accepted draft once, with one question', async () => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true });
  publishIn(child);
  const result = await publishFrom(child, planInput(await child.acceptedDraft()), 'approve');
  expect(child.effects, JSON.stringify(result)).toEqual(['posted', 'recorded']);
  expect(result).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { published: true } } } });
  expect(child.readAsks().map(ask => [ask.qualifiedActionId, ask.status])).toEqual([[`${machinePluginId}/actions/publish`, 'executed']]);
  expect(child.relayed.map(step => step.envelope.pluginInvocation)).toMatchObject([{ clientActionBinding: { answeredAskId: [...child.asks.keys()][0] } }]);
}, 120_000);

it.each(['one after the other', 'at once'])('posts once when the approved Action starts its step twice, %s', async order => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true });
  publishIn(child, async (step, input) => {
    if (order === 'at once') return (await Promise.allSettled([step(input), step(input)]))[0];
    await step(input);
    return await step(input);
  });
  const result = await publishFrom(child, planInput(await child.acceptedDraft()), 'approve');
  expect(child.relayed).toHaveLength(2);
  expect(child.effects.filter(effect => effect === 'posted'), JSON.stringify([child.effects, result])).toHaveLength(1);
  expect(child.asks.size).toBe(1);
}, 120_000);

it.each(['another comment', 'an older text', 'another head'] as const)('asks before the step posts %s than the person approved', async other => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true });
  const draft = await child.acceptedDraft();
  const stepInput = other === 'another comment' ? planInput(await child.ownComment(child.sessionId))
    : other === 'an older text' ? planInput({ ...draft, body: 'An older text of this comment.' }) : planInput(draft, { headRevision: 'other-head' });
  publishIn(child, step => step(stepInput));
  const result = await publishFrom(child, planInput(draft), 'approve');
  expect(child.effects).toEqual([]);
  expect(claimAsks(child), JSON.stringify(result)).toEqual(['open']);
}, 120_000);

type Ask = TargetActionApprovalRequestV1;
const answeredVia = (ask: Ask, decidedVia: 'settings' | 'agent'): unknown => {
  const decision = { kind: 'approve', decidedAtMs: 1, decidedVia };
  return { ...ask, decision, ...(ask.automaticChecks ? { automaticChecks: { ...ask.automaticChecks, humanDecision: decision } } : {}) };
};
/** The signed admission names one Session and person, so an Ask moved to others can't keep it. */
const withoutAdmission = (ask: Ask) => {
  const { externalActionExecutionAuthorization: _authorization, externalActionInputSignature: _signature, originalActionEnvelope: _envelope,
    proposalKeyEvidence: _keys, reviewCommentActor: _actor, ...origin } = ask.executionOriginV1!;
  return origin;
};
const inSession = (ask: Ask, sessionId: string): unknown => ({ ...ask, executionOriginV1: { ...withoutAdmission(ask), sessionId, caller: { ...ask.executionOriginV1!.caller, sessionId } },
  ...(ask.replayPlacement ? { replayPlacement: { ...ask.replayPlacement, defaultSessionId: sessionId } } : {}) });
it.each([
  { name: 'the same Ask', posts: true, change: (ask: Ask): unknown => ask },
  { name: 'an Ask whose run ended', change: (ask: Ask): unknown => ({ ...ask, status: 'executed', execution: { executedAtMs: 1, ok: true } }) },
  { name: 'an approved Ask that is not running', change: (ask: Ask): unknown => ({ ...ask, status: 'approved' }) },
  { name: 'a rejected Ask', change: ({ automaticChecks: _checks, ...ask }: Ask): unknown => ({ ...ask, status: 'rejected', decision: { ...ask.decision, kind: 'reject' } }) },
  { name: 'an open Ask', change: ({ decision: _decision, automaticChecks: _checks, ...ask }: Ask): unknown => ({ ...ask, status: 'open' }) },
  { name: 'an Ask of another Session', change: (ask: Ask): unknown => inSession(ask, 'other-session') },
  { name: 'an Ask a saved setting answered', change: (ask: Ask): unknown => answeredVia(ask, 'settings') },
  { name: 'an Ask an Agent answered', change: (ask: Ask): unknown => answeredVia(ask, 'agent') },
  { name: 'an Ask only automatic checks passed', change: ({ decision: _decision, ...ask }: Ask): unknown => ({ ...ask, automaticChecks: { phase: 'passed', humanApprovalRequired: false,
    subjects: [], selectionStatus: 'ready', notices: [], selected: [], consents: [], runs: [], results: [] } }) },
  { name: 'an Ask that is gone', change: (): unknown => null },
])('lets $name decide whether the step may post', async ({ change, posts }) => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true });
  let replaced = false;
  publishIn(child, async (step, input) => { child.replaceAsk(change); replaced = true; return await step(input); });
  const result = await publishFrom(child, planInput(await child.acceptedDraft()), 'approve');
  expect(replaced, JSON.stringify(result)).toBe(true);
  expect(child.effects, JSON.stringify(result)).toEqual(posts ? ['posted', 'recorded'] : []);
  expect(claimAsks(child)).toEqual(posts ? [] : ['open']);
}, 120_000);

it('asks as before when the Home does not know that a step can name an Ask', async () => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true, olderHome: true });
  publishIn(child);
  const result = await publishFrom(child, planInput(await child.acceptedDraft()), 'approve');
  expect(child.relayed.map(step => step.envelope.pluginInvocation?.kind)).toEqual(['clientPluginAction']);
  expect(JSON.stringify(child.relayed)).not.toContain('answeredAskId');
  expect(claimAsks(child), JSON.stringify(result)).toEqual(['open']);
  expect(child.effects).toEqual([]);
}, 120_000);

it('posts nothing when an API token carries the approved step', async () => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true, stepAsToken: true });
  publishIn(child);
  await publishFrom(child, planInput(await child.acceptedDraft()), 'approve');
  expect(child.relayed).toHaveLength(1);
  expect(child.effects).toEqual([]);
}, 120_000);

it('asks for the claim when a saved Allow let the post start unasked', async () => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true, actionsSettings: setActionApprovalOverride({
    settings: normalizeActionsSettingsV1({ v: 1 }), surface: 'agent', approvalRequired: false,
    actionId: formatQualifiedPluginActionId({ pluginId: machinePluginId, localId: 'publish' }) }) });
  publishIn(child);
  await child.invoke({ pluginId: machinePluginId, localId: 'publish' }, undefined, planInput(await child.acceptedDraft()));
  expect(claimAsks(child)).toEqual(['open']);
  expect(child.asks.size).toBe(1);
  expect(child.effects).toEqual([]);
}, 120_000);

it('posts nothing the person rejected', async () => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true });
  publishIn(child);
  expect(await publishFrom(child, planInput(await child.acceptedDraft()), 'reject')).toMatchObject({ ok: true, result: { outcome: { ok: false } } });
  expect(child.effects).toEqual([]);
}, 120_000);

it('refuses a comment of another Session of the same person', async () => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true });
  publishIn(child);
  const result = await publishFrom(child, planInput(await child.ownComment('other-session')), 'approve');
  expect(JSON.stringify(result)).toContain('review_comment_permission_denied');
  expect(child.effects).toEqual([]);
}, 120_000);

it.each(['their own yes', 'the owner’s Ask'])('posts nothing for a guest’s turn that names %s', async named => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true, requester: 'guest' });
  let handedOver = false;
  publishIn(child, async (step, input) => {
    if (named === 'the owner’s Ask') child.replaceAsk(({ requesterConfirmation: _confirmation, automaticChecks: _checks, ...ask }) => {
      const attribution = ask.executionOriginV1!.actionRequestAttributionV1!;
      return { ...ask, decision: { kind: 'approve', decidedAtMs: 1, authority: 'present_user', decidingAccountId: 'requester' }, executionOriginV1: { ...withoutAdmission(ask),
        actionRequestAttributionV1: { ...attribution, requester: { serverId: homeId, accountId: 'requester' } } } };
    });
    handedOver = true;
    return await step(input);
  });
  const pending = child.invoke({ pluginId: machinePluginId, localId: 'publish' }, undefined, planInput(await child.ownComment(child.sessionId)));
  await waitForAsk(child, pending);
  await child.answer('guest', 'approve');
  const result = await pending;
  expect(handedOver, JSON.stringify(result)).toBe(true);
  expect(child.effects).toEqual([]);
}, 120_000);

it.each(['quiet', 'below'] as const)('still asks the person when nobody was asked on the way to the post: %s', async action => {
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true });
  publishIn(child);
  await publishFrom(child, planInput(await child.acceptedDraft()), 'reject', action);
  expect(child.effects).toEqual([]);
  expect(child.asks.size).toBe(1);
}, 120_000);

it.each([{ saved: 'Ask first', code: 'plugin_action_current_intent_unavailable' }, { saved: 'Off', code: 'plugin_action_unavailable' }])(
  'does not run another Action the approved step calls against the person’s $saved', async ({ saved, code }) => {
  const other = { pluginId: machinePluginId, localId: 'other' };
  const actionId = formatQualifiedPluginActionId(other);
  const child = await sessionPluginChild({ publishes: true, runnerAuthority: true, actionsSettings: saved === 'Off'
    ? normalizeActionsSettingsV1({ v: 1, actions: { [actionId]: { enabled: false } } })
    : setActionApprovalOverride({ settings: normalizeActionsSettingsV1({ v: 1 }), surface: 'plugin', approvalRequired: true, actionId }) });
  publishIn(child);
  Reflect.set(globalThis, '__sessionPluginChildPublish', async (actions: { execute(id: unknown, input: unknown): Promise<unknown> }) => {
    child.effects.push('step');
    await actions.execute(other, { record: '1' });
  });
  const result = await publishFrom(child, { plan: 'harmless' }, 'approve');
  // As without an answered Ask: this nested call can't hold a question of its own, so "Ask first" ends it.
  expect(result).toMatchObject({ ok: true, result: { outcome: { ok: false, errorCode: code } } });
  expect(child.effects).toEqual(['step']);
}, 120_000);

it.each([{ machineId: 'machine', named: true }, { machineId: 'other-machine', named: false }])(
  'names the answered Ask only on a step that stays on this computer: $machineId', async ({ machineId, named }) => {
    const child = await sessionPluginChild({ machineId, parentDanger: 'confirms', runnerAuthority: true });
    const pending = child.start();
    await waitForAsk(child, pending);
    await child.answerAsOwner('approve');
    const result = await pending;
    expect(child.relayed, JSON.stringify(result)).toHaveLength(1);
    expect(JSON.stringify(child.relayed[0]).includes('answeredAskId')).toBe(named);
  }, 120_000);
