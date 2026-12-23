import { randomBytes } from 'node:crypto';
import fastify from 'fastify';
import nacl from 'tweetnacl';
import { afterEach, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema, TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { computeOpenedTargetActionAskBodyDigestV1 } from '@happier-dev/protocol/approvals/openedTargetActionAskV1';
import { projectExternalActionRequesterInvocationV1, sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodeBase64, decryptWithDataKey, encodeBase64, encryptWithDataKey } from '@/api/encryption';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { prepareInstalledRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { createDaemonShutdownCancellationDomains } from '@/daemon/startup/shutdownCancellationDomains';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { encodeRequesterCredentials, type StoredCredentials } from '@/persistence';
import { resolveAccountProofKeys } from '@/auth/accountProofKeys';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { registerAccountArtifactRoutes, registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createDaemonExternalActionContributedInvoker } from './createDaemonExternalActionContributedInvoker';
import { createDaemonApprovalExecutionOriginCurrentnessFromCredentials } from './daemonExternalActionTargetResolver';
import { createDaemonExternalActionExecution, createRequesterAccountOperationContext } from './execution';

const endpoint = 'http://carried-ask.test';
const homeId = 'srv_carried_ask';
const machineId = 'custodians-machine';
const requesterId = 'requester';
const custodianId = 'custodian';
const pluginId = 'acme.carried-ask';
const artifactId = 'carried-ask-1';
const wrappedKey = 'wrapped-for-requester';
const requestId = 'decide-carried-ask';
const target = { kind: 'machine' as const, machineId };

afterEach(() => { vi.restoreAllMocks(); resetServerFeaturesClientForTests(); });

function unmounted<T>(name: string): T {
  const unavailable = () => { throw new Error(`Unexpected daemon capability: ${name}`); };
  return new Proxy(unavailable, { get: unavailable }) as T;
}

const tokenFor = (accountId: string, signature: string) =>
  `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.${signature}`;

/**
 * An encrypted requester decides their own Ask on another person's Machine. The Home HTTP and the
 * installation files are the boundaries; the requester's admission, the daemon entry, the Ask store,
 * the decision and the plugin runtime that runs the effect are the real owners.
 */
async function decideOnAnotherPersonsMachine(carried: 'a correct key' | 'a malformed digest') {
  const effects: string[] = [];
  Reflect.set(globalThis, '__carriedAskEffects', effects);
  return await withConfiguredDaemonTestHome({ prefix: 'carried-ask-', env: { HAPPIER_SERVER_URL: endpoint } }, async () => {
    resetServerFeaturesClientForTests();
    const serverId = configuration.activeServerId;
    const requests: string[] = [];
    const app = fastify();
    app.addHook('onRequest', async request => { requests.push(`${request.method} ${request.url.split('?')[0]}`); });
    const restoreAxios = installAxiosFastifyAdapter({ app, origin: endpoint });
    const channel = await createRequesterCurrentnessSocketHarness();
    const requester: StoredCredentials = { token: tokenFor(requesterId, 'requester-signature'),
      encryption: { type: 'legacy', secret: nacl.randomBytes(32) } };
    // The requester's settings are sealed to their own root, which Home stores opaquely.
    app.addHook('preSerialization', async (request, _reply, payload) => {
      if (request.url === '/v2/account/settings') {
        return { content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
          material: requester.encryption!, payload: {}, randomBytes: nacl.randomBytes }) }, version: 1 };
      }
      if (request.url.split('?')[0] === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1) {
        return { ...AccountEncryptionCurrentnessResponseSchema.parse(payload), settingsVersion: 1 };
      }
      return payload;
    });
    const features = registerAccountHomeHttp(app, { accountId: requesterId, serverId: homeId, encryptionMode: 'e2ee' });
    app.get('/v1/features', async () => ({ ...features, capabilities: { ...features.capabilities,
      encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'e2ee' } } }));
    app.get('/v1/features/authenticated', async () => features);
    // Home keeps only the requester's encrypted Ask row; this Machine's Account holds no key for it.
    const home = registerAccountArtifactRoutes(app, requesterId, { encryptionMode: 'e2ee' });
    app.post(bindExternalActionExecutionAuthorizationVerifyHttpPathV1('approval.request.decide'), async () => ({ ok: true }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async resource => {
      const url = new URL(resource instanceof Request ? resource.url : String(resource));
      const response = await app.inject({ method: 'GET', url: `${url.pathname}${url.search}` });
      return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } });
    });
    const actionInputSchema = { type: 'object', properties: { operation: { type: 'string' }, idempotencyKey: { type: 'string' } },
      required: ['operation', 'idempotencyKey'], additionalProperties: false };
    const runtime = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      runtimeOptions: { resolveCurrentMachineId: () => machineId,
        resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }) },
      plugins: [{
        manifest: createPluginManifestV2Fixture({ id: pluginId, contributes: { actions: [{ id: 'rotate', title: 'Rotate heartbeat',
          scopes: ['global'], surfaces: ['mcp', 'cli', 'agent'], execution: { target: 'daemon' }, dangerLevel: 'writesRemote',
          confirmation: { title: 'Rotate heartbeat' }, inputSchema: actionInputSchema,
          resultSchema: { type: 'object', properties: { rotated: { type: 'boolean' } }, required: ['rotated'], additionalProperties: false } }] } }),
        files: { 'daemon.mjs': `export function activate(api) { api.actions.register('rotate', async () => { globalThis.__carriedAskEffects.push('rotate'); return { rotated: true }; }); }` },
      }] });
    let prepared: Awaited<ReturnType<typeof prepareInstalledRequesterAccountActionContext>> = null;
    try {
      const installation = await readOrCreateInstallationIdentity();

      // The Ask is the real plugin Action's own approval request: its fingerprints, origin and placement are the runtime's.
      const asked: { request?: TargetActionApprovalRequestV1 } = {};
      const invoke = createDaemonExternalActionContributedInvoker({ requestCurrentIntent: createTargetActionCurrentIntentAdapter({
        create: async request => { asked.request = request; return { artifactId }; }, read: async () => asked.request ?? null }) });
      const created = await createActionExecutor({ invokeContributedAction: invoke, approvalsGet: async () => asked.request ?? null })
        .execute('action.invoke', { action: { pluginId, localId: 'rotate' }, input: { operation: 'rotate', idempotencyKey: 'rotate-1' } }, {
          surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' }, runtimeAccountId: requesterId,
          serverId, serverIdentityId: homeId, actionRequestId: 'carried-ask-origin' });
      if (!asked.request) throw new Error(`The plugin Action created no Ask: ${JSON.stringify(created)}`);
      // Sealed with the Ask's own content key, which only the requester's App holds.
      const dataKey = new Uint8Array(randomBytes(32));
      const seal = (value: unknown) => encodeBase64(encryptWithDataKey(value, dataKey), 'base64');
      home.seed(artifactId, seal(buildTargetActionApprovalArtifactHeaderV1(asked.request)), seal({ body: JSON.stringify(asked.request) }), wrappedKey);
      const row = home.read(artifactId)!;
      Object.assign(row, { kindHint: null });
      const shownBody = String(row.body);
      const readStored = () => TargetActionApprovalRequestV1Schema.parse(JSON.parse(
        (decryptWithDataKey(decodeBase64(String(home.read(artifactId)!.body), 'base64'), dataKey) as { body: string }).body));

      // The requester's own sign-in reaches this Machine sealed to its installation, without their Account root.
      const installed: StoredCredentials = { token: tokenFor(custodianId, 'custodian-signature'), encryption: null };
      const authentication = { kind: 'account' as const, tokenEpoch: 1 };
      const decisionInput = { artifactId, decision: 'approve' as const, serverIdentityId: homeId, originServerId: serverId };
      const transportMaterial = { type: 'dataKey' as const, machineKey: nacl.randomBytes(32) };
      const envelope = sealExternalActionRequestV2({ input: decisionInput, writePolicy: 'invocation',
        projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, material: transportMaterial, randomBytes: nacl.randomBytes,
        binding: { serverIdentityId: homeId, accountId: requesterId, actionId: 'approval.request.decide', requestId, target, authentication } });
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'decide-root', binding: {
        serverIdentityId: homeId, accountId: requesterId, custodianAccountId: custodianId, authentication, accountEncryptionMode: 'e2ee',
        actionId: 'approval.request.decide', requestId, machineId, installationId: installation.installationId, target,
        admittedMachineRole: 'manage', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...(envelope.approvalDecisionAdmission ? { approvalDecisionAdmission: envelope.approvalDecisionAdmission } : {}),
      } });
      const invocation = projectExternalActionRequesterInvocationV1({ actionId: 'approval.request.decide',
        account: { accountId: requesterId, serverId: homeId }, target,
        context: { surface: 'ui', actionCaller: { kind: 'host' }, authority: 'present_user' },
        requesterPolicy: { requestId, input: decisionInput, settings: { v: 1, actions: {} }, settingsVersion: 1 } });
      if (!invocation || 'ok' in invocation) throw new Error('Requester policy was not admitted');
      const carriedAuthorization = sealExternalActionRequesterAccountContextV1({ authorization: root, purpose: { kind: 'external_action' },
        credentials: await encodeRequesterCredentials(requester), accountProofKeys: resolveAccountProofKeys(requester),
        transportMaterial, invocation, installationPublicKey: Buffer.from(installation.publicKey, 'base64url'), randomBytes: nacl.randomBytes });

      const resolveCurrentMachineExecutionOriginContext = async () => ({ serverIdentityId: homeId, machineId });
      const isCallerCurrent = async () => true;
      const createExternal = createDaemonExternalActionExecution({
        params: { machineId, serverId, serverBaseUrl: endpoint, credentials: installed,
          getApiMachineForSessions: () => new Proxy({ getMachineEncryptionMode: () => 'plain' as const },
            { get: (own, key) => key === 'then' ? undefined : key in own ? Reflect.get(own, key) : vi.fn() }) as never,
          resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({ features: {},
            capabilities: { serverIdentity: { serverIdentityId: homeId } } }) }),
          resolveCurrentMachineExecutionOriginContext },
        requiresPortableSessionSpawnServerIdentity: () => false,
        requesterAccountOperationContext: createRequesterAccountOperationContext({ machineId, custodianAccountId: custodianId, installationIdentity: installation }),
        acquireDaemonPluginRuntimeRegistryLease: () => acquireAuthoritativePluginRuntimeRegistryLease({
          happyHomeDir: configuration.happyHomeDir, controller: pluginReloadController }),
        shutdownCancellationDomains: createDaemonShutdownCancellationDomains(),
        isSessionCallerCurrent: isCallerCurrent,
        externalActionApprovalExecutionOriginCurrentness: createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
          credentials: installed, serverId, serverApiUrl: endpoint, machineId, isSessionCallerCurrent: isCallerCurrent }),
        externalActionIngressOwner: undefined,
        externalActionContributedApprovalReplay: null,
        observeContributedPluginExecution: unmounted('pluginExecution'),
        relayDiscussionAgentPublication: unmounted('discussion'),
        externalActionInstallationIdentity: installation,
        ownerRemainder: unmounted('processRemainder'),
        isRuntimePublicationQuiescing: () => false,
        pluginRuntimeController: pluginReloadController,
        connectedAccountRequestAuthRegistry: unmounted('connectedAccounts'),
        requireConnectedAccountRequestAuthHttpPort: unmounted('connectedAccountHttp'),
        localServicesActionFeatureGate: unmounted('localServicesGate'),
        localServicesRuntimeActionRoutes: unmounted('localServicesRoutes'),
        localServicesRuntime: unmounted('localServices'),
        externalActionContributedInvoker: null,
        externalActionContributedDefinitionLister: null,
        externalActionTranscriptFollowLeaseRegistry: null,
      });
      let external: ReturnType<typeof createExternal> | undefined;
      prepared = await runWithServerHttpBaseUrl(endpoint, () => prepareInstalledRequesterAccountActionContext({
        authorization: carriedAuthorization, purpose: { kind: 'external_action' }, isRetainedCustodyCurrent: async () => true,
        machineId, serverId, serverHttpBaseUrl: endpoint, ownCredentials: installed,
        resolveAuthenticatedOwnAccountId: async () => custodianId, resolveCurrentMachineExecutionOriginContext,
        createExecutor: admitted => (external = createExternal(admitted.credentials, undefined, undefined, undefined, undefined, undefined, admitted)),
      }));
      if (!prepared || !external) throw new Error(`The requester was not admitted on this Machine after ${JSON.stringify(requests)}`);

      // The App carries this one Ask's key, at the revision and ciphertext it showed.
      const openedAsk = { dataKey: encodeBase64(dataKey, 'base64'), dataEncryptionKey: wrappedKey, headerVersion: 1, bodyVersion: 1,
        bodySha256: carried === 'a correct key' ? computeOpenedTargetActionAskBodyDigestV1(shownBody) : 'not-a-sha256-digest' };
      const writesBefore = requests.filter(request => request.startsWith('POST /v1/artifacts')).length;
      const decided = await runWithServerHttpBaseUrl(endpoint, () => Promise.resolve(external!.execute('approval.request.decide',
        { ...decisionInput, openedAsk }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
          runtimeAccountId: requesterId, serverId, serverIdentityId: homeId, actionRequestId: requestId,
          externalActionExecutionAuthorization: prepared!.authorization, externalActionTarget: target }))
        .then(result => result, (error: unknown) => ({ ok: false as const, thrown: error instanceof Error ? error.message : String(error) })));
      return { decided, effects, stored: readStored(), shownBody, currentBody: String(home.read(artifactId)!.body), requests,
        writes: requests.filter(request => request.startsWith('POST /v1/artifacts')).length - writesBefore };
    } finally {
      await prepared?.dispose?.();
      await runtime.dispose();
      await channel.close();
      restoreAxios();
      await app.close();
    }
  });
}

it('runs the Ask exactly once with the key its requester carried, and leaves it executed and still readable with that key', async () => {
  const carriedAsk = await decideOnAnotherPersonsMachine('a correct key');
  const evidence = JSON.stringify({ decided: carriedAsk.decided, effects: carriedAsk.effects, requests: carriedAsk.requests });

  expect(carriedAsk.decided, evidence).toMatchObject({ ok: true });
  expect(carriedAsk.effects, evidence).toEqual(['rotate']);
  expect(carriedAsk.stored.status, evidence).toBe('executed');
}, 120_000);

it('runs nothing and writes nothing when the carried Ask is malformed', async () => {
  const carriedAsk = await decideOnAnotherPersonsMachine('a malformed digest');
  const evidence = JSON.stringify({ decided: carriedAsk.decided, effects: carriedAsk.effects, requests: carriedAsk.requests });

  expect(carriedAsk.decided, evidence).toMatchObject({ ok: false });
  expect(carriedAsk.effects, evidence).toEqual([]);
  expect(carriedAsk.writes, evidence).toBe(0);
  expect(carriedAsk.currentBody, evidence).toBe(carriedAsk.shownBody);
  expect(carriedAsk.stored.status, evidence).toBe('open');
}, 120_000);
