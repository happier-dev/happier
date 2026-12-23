import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DaemonPluginTargetedSourceDeclarationV1Schema, DaemonPluginUiTargetedContributionsReadResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { defineContributionProtocol } from '@happier-dev/plugin-sdk/contributions';
import { defineProtocolLiteral, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { readCarrierMutation } from '@/api/artifacts/accountArtifactStore.testkit';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { executeExternalAction } from './executeExternalAction';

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

/** An Agent's Session starts an Account plugin Action that uses a second, plugin-only Action on one Machine. */
async function sessionPluginChild(options: Readonly<{ requester?: string; approvalProfileId?: string; machineId?: string }> = {}) {
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    boundary.control = null;
    resetServerFeaturesClientForTests();
  });
  const effects: string[] = [];
  Reflect.set(globalThis, '__sessionPluginChildEffects', effects);
  const machineId = options.machineId ?? 'machine';
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'requester', tokenEpoch: 0,
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
  encryption: null, credentialProvenance: 'stored_session' as const };
  const origin = async () => ({ serverIdentityId: homeId, machineId: 'machine' });
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, {
    manifest: createPluginManifestV2Fixture({ id: machinePluginId, contributes: {
      agents: [{ id: 'agent', title: 'Project launch Agent', runtime: { kind: 'custom' }, primary: 'sessions',
        capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } } }],
      actions: machineContributes.actions, targetedPluginContributions: machineContributes.targetedPluginContributions,
    } }),
    files: {
      'agent.mjs': `export function factory() { return { sessions: { open() { throw new Error('No Agent open'); } } }; }`,
      'daemon.mjs': `import { factory } from './agent.mjs';
        export function activate(api) {
          api.agents.register('agent', factory, { sessionRunnerFactory: { module: './agent.mjs', export: 'factory', runtimeApiVersion: 1 } });
          api.actions.register('record', async () => { globalThis.__sessionPluginChildEffects.push('record'); return { recorded: true }; });
        }`,
    },
  }, undefined, {
    pluginRuntimeOptions: { resolveCurrentMachineId: () => 'machine', resolveCurrentMachineExecutionOriginContext: origin },
    ordinaryAccountSession: true, credentials, externalActionAccountId: 'requester', accountActionCredentials: credentials,
    requesterCredentials: credentials, homeServerIdentityId: homeId, machineAccess: { custodianAccountId: 'requester', role: 'manage' },
    accountSettings: { actionsSettingsV1: normalizeActionsSettingsV1({ v: 1 }) },
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) }),
    resolveCurrentMachineExecutionOriginContext: origin,
  });
  const owner = h.daemon.externalActionIngressOwner;
  if (!owner) throw new Error('Missing installed external Action owner');

  // The Account plugin is the requester's own release, read from Home.
  const app = fastify();
  onTestFinished(() => app.close());
  const directory = await mkdtemp(join(tmpdir(), 'session-plugin-child-'));
  // A read-only parent needs no Ask of its own under any profile, so an Ask can only be the child's.
  const manifest = createPluginManifestV2Fixture({ id: accountPluginId, entrypoints: {}, contributes: { actions: [{ id: 'start',
    title: 'Start from an Agent', scopes: ['global'], surfaces: ['agent'], dangerLevel: 'safe', readOnly: true, placementBindings: [],
    execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
    inputSchema: objectSchema }] } });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: '@example/session-parent', type: 'module',
    exports: { './happier-plugin-ui/account-runtime': './index.mjs' } }), 'utf8');
  await writeFile(join(directory, 'index.mjs'), `export const manifest = ${JSON.stringify(manifest)};
    export function activateAccount(api) {
      api.actions.register('start', async (_input, context) =>
        context.services.actions.execute({ pluginId: '${machinePluginId}', localId: 'record' }, {}${options.machineId ? `, { machineId: '${options.machineId}' }` : ''}));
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
    const response = await homeRead(...args);
    if (url.pathname !== `/v2/sessions/${h.sessionId}`) return response;
    return { ...response, data: { ...response.data, session: { ...response.data.session, metadata: JSON.stringify({
      ...JSON.parse(response.data.session.metadata), machineId: 'machine',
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
        renameSession: true, assignResponsibility: true, stopSession: true, deleteSession: true }, sources: [{ kind: 'owner' }] } } };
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
      return { status: 200, data: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'child-root', binding: {
        accountId: 'requester', custodianAccountId: machineId === 'machine' ? 'requester' : 'other-person', serverIdentityId: homeId,
        authentication: { kind: 'terminal', tokenEpoch: 0 }, accountEncryptionMode: 'plain', machineId: request.machineId, installationId,
        admittedMachineRole: 'manage', actionId: decodeURIComponent(minted[1]!), requestId: request.envelope.requestId,
        target: request.envelope.target, contributedActionId: `${machinePluginId}/actions/record`,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(request.envelope),
        sessionActionOrigin: request.sessionActionOrigin, sessionActionSource: request.sessionActionSource,
        ...(invocation?.kind === 'clientPluginAction' ? { sessionPluginChild: invocation.clientActionBinding } : {}),
      } }) };
    }
    if (path !== '/v1/actions/action.invoke') return await homeWrite(...args);
    // Home's relay hands the unchanged signed child to the installed daemon it names.
    const body = ExternalActionExecutionAuthorizationRequestV1Schema.parse(args[1]);
    relayed.push(body);
    if (body.machineId !== 'machine') return { status: 200, data: { v: 1, actionId: 'action.invoke', requestId: body.envelope.requestId,
      execution: { ok: true, result: { recorded: true } } } };
    const sessionActionOrigin = body.executionAuthorization?.binding.sessionActionOrigin;
    if (!body.executionAuthorization || !sessionActionOrigin) throw new Error('The relayed child names no Session');
    const received = await executeExternalAction({ ...owner, actionId: 'action.invoke', envelope: body.envelope,
      executionAuthorization: body.executionAuthorization, currentMachineId: 'machine', currentAccountId: 'requester',
      currentInstallationId: installationId, verifyExecutionAuthorization: async () => true, signal: h.signal,
      principal: { accountId: 'requester', authority: 'account_automation', authentication: { kind: 'terminal', tokenEpoch: 0 }, sessionActionOrigin } });
    if (received.kind !== 'response') throw new Error(`The receiving daemon refused the request: ${JSON.stringify(received)}`);
    return { status: 200, data: received.response };
  });
  const direct: string[] = [];
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request => {
    if (request.method !== RPC_METHODS.DAEMON_PLUGIN_UI_TARGETED_CONTRIBUTIONS_READ) {
      direct.push(request.method);
      throw new Error(`Unexpected Machine RPC: ${request.method}`);
    }
    const source = h.plugin.registry.contributes.pluginDeclarations?.find(row => row.pluginId === machinePluginId);
    if (!source) throw new Error('Missing Machine plugin declaration');
    return DaemonPluginUiTargetedContributionsReadResponseSchema.parse({ status: 'sourceDeclarations', pluginId: accountPluginId,
      sourceDeclarations: [DaemonPluginTargetedSourceDeclarationV1Schema.parse({ manifest: { id: machinePluginId, contributes: {
        actions: source.manifest.contributes.actions, pluginContributionPoints: [],
        targetedPluginContributions: source.manifest.contributes.targetedPluginContributions, ui: { renderers: [] } } },
      occurrenceId: h.plugin.registry.readPluginOccurrenceId?.(machinePluginId),
      sourceCustody: h.plugin.registry.readPluginSourceCustody?.(machinePluginId) })] });
  });
  await runWithServerHttpBaseUrl(homeUrl, () => ensureCliActionPolicySettings(credentials, homeUrl));
  const invoke = (action: Readonly<{ pluginId: string; localId: string }>) => h.dispatch({
    kind: 'action.execute', surface: 'agent', actionId: 'action.invoke', requestId: h.operationBase().requestId, toolCallId: 'tool-start',
    input: { action, input: {} },
    witness: { turnId: 'turn', inputId: 'input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
      agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default',
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' },
      actionRequestAttributionV1: { requestRef: 'input', requester: { serverId: homeId, accountId: options.requester ?? 'requester' },
        persona: { serverId: homeId, sessionId: h.sessionId }, origin: null } },
  });
  const readAsk = () => {
    const ask = [...asks.values()][0];
    if (!ask) return null;
    const body = JSON.parse((decodePlainArtifactStoredContent(String(ask.body)) as { body: string }).body) as Record<string, unknown>;
    return (body.request ?? body) as Record<string, unknown>;
  };
  return { invoke, start: () => invoke({ pluginId: accountPluginId, localId: 'start' }), effects, relayed, direct, readAsk, sessionId: h.sessionId };
}

it('runs a plugin-only Action on the person’s own Machine as the child of their Session', async () => {
  const child = await sessionPluginChild();
  const result = await child.start();
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { outcome: { ok: true, result: { recorded: true } } } });
  expect(child.effects).toEqual(['record']);
  expect(child.readAsk()).toBeNull();
  expect(child.direct).toEqual([]);
}, 120_000);

it.each([
  { name: 'the Session’s stricter approval profile', options: { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID }, requester: 'requester',
    ask: { automaticChecks: { subjects: expect.arrayContaining([
      { role: 'context', subject: { kind: 'approvalProfile', serverId: homeId, profileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } }]) } } },
  { name: 'a guest who sent the message', options: { requester: 'guest' }, requester: 'guest',
    // The Ask names the person whose message started the work, and the Session it came from.
    ask: { executionOriginV1: { actionRequestAttributionV1: { requester: { accountId: 'guest' }, persona: { sessionId: 'ordinary-native-owner' } } } } },
])('asks before the child on the own Machine runs for $name', async ({ options, requester, ask }) => {
  const child = await sessionPluginChild(options);
  const result = await child.start();
  expect(child.effects, JSON.stringify(result)).toEqual([]);
  expect(child.readAsk(), JSON.stringify(result)).toMatchObject({ kind: 'plugin_target_action', status: 'open',
    qualifiedActionId: `${machinePluginId}/actions/record`, ...ask });
  expect(child.relayed).toHaveLength(1);
  expect(child.relayed[0]).toMatchObject({ machineId: 'machine', executionAuthorization: { binding: {
    sessionActionOrigin: { caller: { sessionId: child.sessionId }, callerPermissionMode: 'default', actionRequestAttributionV1: { requester: { accountId: requester } } } } } });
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
