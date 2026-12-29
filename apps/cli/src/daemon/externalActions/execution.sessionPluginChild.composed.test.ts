import { installationKeysAnswerFixture, installationRecipientAnswerFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { normalizeActionsSettingsV1, setActionApprovalOverride, type ActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DaemonPluginUiTargetedContributionsReadRequestSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol';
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
import { readDaemonSourceDeclarations } from '@/rpc/handlers/daemonSourceDeclarations';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { openSessionMessageContent } from '@/session/transport/encryption/sessionEncryptionContext';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { executeExternalAction } from './executeExternalAction';
import * as installationStore from '@/daemon/identity/store';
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

/**
 * An Agent's Session starts an Account plugin Action that uses a second, plugin-only Action on one Machine.
 * With `chain`, that Account Action is itself used by a Machine Action of the same plugin, which the Agent
 * starts directly ('machine') or through another Account Action ('account').
 */
async function sessionPluginChild(options: Readonly<{ requester?: string; approvalProfileId?: string; machineId?: string;
  chain?: 'machine' | 'account'; cancelsChild?: boolean;
  /** The Machine plugin's own `lead` Action uses its `effect` Action of this danger level in the same daemon. */
  effect?: 'externalSideEffect' | 'writesRemote' | 'destructive'; actionsSettings?: ActionsSettingsV1;
  runnerAuthority?: boolean; directAccountWrite?: boolean; parentDanger?: 'confirms' }> = {}) {
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    boundary.control = null;
    resetServerFeaturesClientForTests();
  });
  const effects: string[] = [];
  Reflect.set(globalThis, '__sessionPluginChildEffects', effects);
  const machineId = options.machineId ?? 'machine';
  const callingPluginId = options.chain ? machinePluginId : accountPluginId;
  // Read-only parents need no Ask of their own under any profile, so an Ask can only be the child's.
  const startAction = { id: 'start', title: 'Start from an Agent', scopes: ['global'], surfaces: options.chain ? ['plugin'] : ['agent'],
    ...(options.parentDanger ? { dangerLevel: 'writesRemote', confirmation: { title: 'Start' } } : { dangerLevel: 'safe', readOnly: true }), placementBindings: [],
    execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } }, inputSchema: objectSchema };
  const accountWrite = { ...startAction, id: 'change', title: 'Change a record', readOnly: false,
    dangerLevel: 'writesRemote', confirmation: { title: 'Change a record' },
    execution: { ...startAction.execution, invokingUi: true } };
  const firstAction = { ...startAction, id: 'first', title: 'Start first', surfaces: ['agent'] };
  const machineActions = [...machineContributes.actions ?? [], ...(options.chain ? [{ id: 'chain', title: 'Start on the Machine',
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
    contributes: { actions: options.chain ? machineActions : options.directAccountWrite ? [startAction, accountWrite] : [startAction] } });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: '@example/session-parent', type: 'module',
    exports: { './happier-plugin-ui/account-runtime': './index.mjs' } }), 'utf8');
  await writeFile(join(directory, 'index.mjs'), `export const manifest = ${JSON.stringify(manifest)};
    export function activateAccount(api) {
      api.actions.register('start', async (_input, context) => {
        const cancel = globalThis.__sessionPluginChildCancel = new AbortController();
        return await context.services.actions.execute({ pluginId: '${machinePluginId}', localId: 'record' }, {},
          { signal: cancel.signal${options.machineId ? `, machineId: '${options.machineId}'` : ''} });
      });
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

  const receiver = nacl.sign.keyPair();
  const installationId = machineId === 'machine' ? h.f.installation.installationId : 'other-installation';
  const machineRow = (id: string, custodian: string, installation: Readonly<{ installationId: string; publicKey: string }>) =>
    MachinePublishedRowV1Schema.parse({ id, kind: 'persistent', managedMachineRef: null, metadata: null, metadataVersion: 0,
      daemonState: null, daemonStateVersion: 0, active: true, revokedAt: null, replacedByMachineId: null, storageMode: 'plain',
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, installationId: installation.installationId,
      ...installationKeysAnswerFixture({ publicKey: Buffer.from(installation.publicKey, 'base64') }),
      installationPublicKey: Buffer.from(installation.publicKey, 'base64').toString('base64'),
      access: { custodian: { accountId: custodian, displayName: 'Custodian' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } });
  const machineRows: Readonly<Record<string, ReturnType<typeof machineRow>>> = {
    '/v1/machines/machine': machineRow('machine', 'requester', h.f.installation),
    '/v1/machines/other-machine': machineRow('other-machine', 'other-person', { installationId: 'other-installation',
      publicKey: Buffer.from(receiver.publicKey).toString('base64') }),
  };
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
      return { status: 200, data: JSON.parse(JSON.stringify(ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'child-root', installationRecipient: installationRecipientAnswerFixture(machineId === 'machine' ? h.f.installation : receiver, installationId), binding: {
        accountId: 'requester', custodianAccountId: machineId === 'machine' ? 'requester' : 'other-person', serverIdentityId: homeId,
        authentication: { kind: 'terminal', tokenEpoch: 0 }, accountEncryptionMode: 'plain', machineId: request.machineId, installationId,
        admittedMachineRole: 'manage', actionId: decodeURIComponent(minted[1]!), requestId: request.envelope.requestId,
        target: request.envelope.target, contributedActionId: formatQualifiedPluginActionId(ActionInvokeInputSchema.parse(request.envelope.input).action),
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        sessionActionOrigin: request.sessionActionOrigin, sessionActionSource: request.sessionActionSource,
        ...(invocation?.kind === 'clientPluginAction' ? { sessionPluginChild: invocation.clientActionBinding } : {}),
      } }))) };
    }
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
      principal: { accountId: 'requester', authority: 'account_automation', authentication: { kind: 'terminal', tokenEpoch: 0 }, sessionActionOrigin } });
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
      return { ok: true, result: { recorded: true } };
    }
    return readDaemonSourceDeclarations(h.plugin.registry, DaemonPluginUiTargetedContributionsReadRequestSchema.parse(request.request));
  });
  await runWithServerHttpBaseUrl(homeUrl, () => ensureCliActionPolicySettings(credentials, homeUrl));
  const invoke = (action: Readonly<{ pluginId: string; localId: string }>, turn?: AbortSignal) => h.dispatch({
    kind: 'action.execute', surface: 'agent', actionId: 'action.invoke', requestId: h.operationBase().requestId, toolCallId: 'tool-start',
    input: { action, input: {} },
    witness: { turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
      agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      actionRequestAttributionV1: { requestRef: 'input', requester: { serverId: homeId, accountId: options.requester ?? 'requester' },
        persona: { serverId: homeId, sessionId: h.sessionId }, origin: null } },
  }, undefined, turn);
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
  const readAsk = () => {
    const ask = [...asks.values()][0];
    if (!ask) return null;
    const body = JSON.parse((decodePlainArtifactStoredContent(String(ask.body)) as { body: string }).body) as Record<string, unknown>;
    return (body.request ?? body) as Record<string, unknown>;
  };
  const changeStoredProof = (proof: 'missing' | 'altered') => {
    const row = [...asks.values()][0];
    if (!row) throw new Error('No approval request was saved');
    const stored = decodePlainArtifactStoredContent(String(row.body)) as { body: string };
    const body = JSON.parse(stored.body);
    const origin = (body.request ?? body).executionOriginV1;
    if (proof === 'missing') delete origin.externalActionInputSignature;
    else origin.externalActionInputSignature = Buffer.alloc(64, 1).toString('base64url');
    asks.set(String(row.id), { ...row, body: encodePlainArtifactStoredContent({ ...stored, body: JSON.stringify(body) }) });
  };
  // The answer as the Session's daemon receives it: Home names the person who decided.
  const answer = async (accountId: string, decision: 'approve' | 'reject', accessCurrent = true) => await runWithServerHttpBaseUrl(homeUrl, async () =>
    await owner.executor.execute('approval.request.decide', { artifactId: [...asks.keys()][0]!, decision }, {
      surface: 'rpc', authority: 'present_user', runtimeAccountId: 'requester', requesterApprovalDecision: { sessionId: h.sessionId,
        actor: { kind: 'accountUser', accountId, relationship: accountId === 'requester' ? 'owner' : 'sharedApprover' }, isCurrent: async () => accessCurrent } }));
  return { invoke, answer, changeStoredProof, sent, startWithoutSession, start: () => invoke({ pluginId: callingPluginId,
    localId: options.chain === 'machine' ? 'chain' : options.chain ? 'first' : 'start' }), effects, relayed, direct, askViewers, readAsk, sessionId: h.sessionId };
}

it('runs a plugin-only Action on the person’s own Machine as the child of their Session', async () => {
  const child = await sessionPluginChild();
  const result = await child.start();
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { recorded: true } } } });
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
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { recorded: true } } } });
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
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { lead: { changed: true } } } } });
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
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { lead: { changed: true } } } } });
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
  expect(request.askViewers).toContain('guest');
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
