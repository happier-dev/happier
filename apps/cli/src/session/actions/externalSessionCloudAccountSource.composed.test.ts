import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createPlainMachineRowFixture } from '../../../../ui/sources/dev/testkit/fixtures/machineFixtures';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fastify from 'fastify';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import * as undici from 'undici';
import { expect, it, vi } from 'vitest';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountProfileV4Schema, QualifiedConnectedAccountRefSchema,
  sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { SessionLookupByTagsRequestV2Schema } from '@happier-dev/protocol/sessions/control/contract';
import { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { reloadConfiguration } from '@/configuration';
import { registerAccountHomeHttp } from './widgetApproval.testkit';
import type { RpcHandler } from '@/api/rpc/types';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';

// Provider HTTP and the Home HTTP adapter are the only substituted boundaries.
vi.mock('undici', async original => {
  const runtime = await original<typeof import('undici')>();
  return { ...runtime, fetch: vi.fn(runtime.fetch) };
});

it.each(['browse history', 'list models with a separate Local choice'] as const)('uses the admitted requester Connected Account to %s', async operation => {
  const browseHistory = operation === 'browse history';
  const { admitRequesterAccountActionContext } = await import('@/daemon/sessionEncryption/requesterAccountActionProjection');
  const { registerMachineExternalSessionsRpcHandlers } = await import('@/api/machine/rpcHandlers.externalSessions');
  const { createAuthoredAdmittedPluginRuntimeFixture } = await import('@/plugins/testkit/admittedRuntime');
  const { loadInstalledPlugins } = await import('@/plugins/discovery/load/installed');
  const { projectLoadedPluginContributes } = await import('@/plugins/projection/registry/fullProjection');
  const { createResolvedContributionRegistry } = await import('@/plugins/projection/registry/createResolvedContributionRegistry');
  const { createPersistentToken } = await import('privacy-kit');
  const { EXTERNAL_SESSION_CANDIDATES_LIST_ACTION_ID_V1,
    EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID, EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID, SESSION_SPAWN_NEW_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const { createSessionRecordFixture, createSessionListResponseFixture } = await import('@/testkit/backends/sessionFixtures');
  const { StoredSessionOwnerMetadataEnvelopeV1Schema } = await import('@happier-dev/protocol');
  const { parseActionExecuteFailure } = await import('@happier-dev/protocol/actions/actionExecutionResult');
  const { createConnectedAccountPurposeBindingOwner } = await import('@/daemon/connectedServices/purposeBindings/ConnectedAccountPurposeBindingOwner');
  const { projectConnectedAccountPurposeBindingOwner } = await import('@/plugins/runtime/composition/connectedAccountAssembly');
  const { createRequesterCurrentnessSocketHarness } = await import('@/testkit/backends/requesterCurrentnessSocketHarness');
  const { PLUGIN_MANIFEST: cursorManifest, CURSOR_PLUGIN } = await import('../../../../../packages/plugins/cursor/src/manifest');
  const { createCursorAgentRuntime, cursorExternalSessionsContribution } =
    await import('../../../../../packages/plugins/cursor/src/agent/runtime/engine');
  const { CURSOR_CLOUD_HISTORY_PURPOSE_ID, CURSOR_CLOUD_ORIGIN, CURSOR_CLOUD_SOURCE_KIND } =
    await import('../../../../../packages/plugins/cursor/src/agent/connectedAccount');
  const { CURSOR_CLOUD_SESSION_PURPOSE } = await import('../../../../../packages/plugins/cursor/src/agent/cloudIdentity');
  const { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1, ConnectedAccountCatalogRowReadResponseV1Schema } =
    await import('@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1');
  const home = await mkdtemp(join(tmpdir(), 'external-sessions-cloud-requester-'));
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
  const serverHttpBaseUrl = 'http://external-sessions-cloud-home.test';
  const serverId = 'srv_external-sessions-cloud-home';
  const accountId = 'cloud-requester';
  const machineId = 'cloud-history-machine';
  const custodianAccountId = 'installed-daemon-account';
  const issuer = await createPersistentToken({ service: 'handy', seed: 'cloud-reader-requester-fixture' });
  const token = await issuer.new({ user: accountId, extras: { tokenEpoch: 0,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } } });
  const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
  const installedCredentials = { ...credentials, token: await issuer.new({ user: custodianAccountId,
    extras: { tokenEpoch: 0, provenance: { v: 1, kind: 'account', authority: 'present_user' } } }) };
  const { bindExternalActionExecutionAuthorizationVerifyHttpPathV1, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER } = await import('@happier-dev/protocol/actions/externalActionApi');
  const { computeExternalActionRequestEnvelopeDigestV1 } = await import('@happier-dev/protocol/actions/externalActionExecutionAuthorization');
  const { verifyExternalActionMachineRequestV1 } = await import('@happier-dev/protocol/actions/externalActionMachineSignature');
  const { verifyExternalActionExecutionAuthorizationCurrent } = await import('@/api/externalActionExecutionAuthorization');
  const installationId = 'fixture-installation';
  const installation = installationKeyPairFixture();
  const patVerifications: string[] = [];
  const app = fastify();
  const modelsActionId = 'agents.models.list';
  const accountsService = { pluginId: cursorManifest.id, localId: 'cursor-account' };
  const account = { service: accountsService, accountId: 'controlled-requester-cursor-key' };
  const savedDefaultAccount = { service: accountsService, accountId: 'different-requester-default-cursor-key' };
  const foreignAccountId = 'controlled-custodian-cursor-key';
  const syntheticCredential = 'synthetic-requester-cursor-key';
  const savedDefaultCredential = 'synthetic-requester-saved-default-cursor-key';
  const ownedSessionId = 'controlled-requester-cursor-session';
  const candidate = { id: ownedSessionId, name: 'Owned conversation', createdAt: '2026-12-09T15:00:00.000Z', updatedAt: '2026-12-09T15:00:01.000Z' };
  const custodianAccount = { service: accountsService, accountId: foreignAccountId };
  const purpose = { consumer: { pluginId: cursorManifest.id, localId: 'cursor' }, purpose: CURSOR_CLOUD_HISTORY_PURPOSE_ID };
  let installedMaterialReads = 0;
  const unexpectedCustodianEffect = async (): Promise<never> => { throw new Error('Requester Browse attempted an installed Account mutation'); };
  const installed = projectConnectedAccountPurposeBindingOwner(createConnectedAccountPurposeBindingOwner({
    store: { read: async () => ({ v: 1, bindings: [{ purpose, target: { kind: 'account', account: custodianAccount } }] }),
      update: unexpectedCustodianEffect, subscribe: () => ({ dispose() {} }) },
    credentialOwnerAccountId: custodianAccountId, selectTarget: unexpectedCustodianEffect,
    resolveTarget: async target => target.kind === 'account' && target.account.accountId === foreignAccountId
      ? { account: custodianAccount, displayName: 'Installed Account' } : null,
    materializeAccount: async () => { installedMaterialReads++; return unexpectedCustodianEffect(); },
    projectTargetAccounts: unexpectedCustodianEffect, assertTargetAccountMaterializable: unexpectedCustodianEffect,
  }));
  if (!installed) throw new Error('Installed Connected Account fixture needs ordinary daemon custody');
  const revisions = { authenticationModeId: 'api-key', revisionSemantics: 'revisioned' as const,
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: null };
  let snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...revisions, ref: account,
    content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
      payload: { v: 1, values: { apiKey: syntheticCredential } }, randomBytes: length => new Uint8Array(length) }),
    metadata: { scopes: [] } });
  let restore: (() => void) | undefined;
  let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
  let currentnessChannel: Awaited<ReturnType<typeof createRequesterCurrentnessSocketHarness>> | undefined;
  let registration: ReturnType<typeof registerMachineExternalSessionsRpcHandlers> | undefined;
  let materialReads = 0;
  let requesterCredentialAvailable = true;
  const providerPaths: string[] = [];
  const linkedSessionId = 'controlled-happier-linked-session';
  let linkedTag: string | null = null;
  let linkedRow: ReturnType<typeof createSessionRecordFixture> | null = null;
  let storedIdentity: string | null = null;
  const conversation = [
    { id: 'vendor-user-one', type: 'user_message', text: 'Read my first question.' },
    { id: 'vendor-agent-one', type: 'assistant_message', text: 'First answer.' },
  ];
  try {
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: serverId, HAPPIER_SERVER_URL: serverHttpBaseUrl });
    reloadConfiguration();
    currentnessChannel = await createRequesterCurrentnessSocketHarness();
    const homeReads: string[] = [];
    app.addHook('onResponse', async (request, reply) => {
      homeReads.push(`${request.method} ${request.url.split('?')[0]} ${reply.statusCode}`);
    });
    const features = registerAccountHomeHttp(app, { accountId, serverId,
      settings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { [modelsActionId]: ['mcp'] } } },
      qualifiedCredential: { read: () => snapshot, write: next => { snapshot = next; } } });
    const qualifiedFeatures = { ...features, features: { ...features.features, connectedServices: { enabled: true } },
      capabilities: { ...features.capabilities, connectedServices: { qualifiedAccounts: { protocolVersion: 4 } },
        encryption: { storagePolicy: 'optional', defaultAccountMode: 'plain', allowAccountOptOut: true } } };
    app.get('/v1/features', async () => qualifiedFeatures);
    app.get('/v1/features/authenticated', async () => qualifiedFeatures);
    // The computer's own row; its owner's daemon reads it before a guest's start.
    app.get('/v1/machines/:id', async () => ({ machine: { ...createPlainMachineRowFixture({ id: machineId, accountId: custodianAccountId }), installationId } }));
    app.get('/v2/changes', async () => ({ changes: [], nextCursor: 0 }));
    app.get(`${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      return ConnectedAccountCatalogRowReadResponseV1Schema.parse({
        status: 'present', revision: 1, content: { t: 'plain', v: {
          key: 'purposes', value: { v: 1, bindings: [
            { purpose: CURSOR_CLOUD_SESSION_PURPOSE, target: { kind: 'account', account: savedDefaultAccount } },
          ] },
        } },
      });
    });
    for (const id of [EXTERNAL_SESSION_CANDIDATES_LIST_ACTION_ID_V1, SESSION_SPAWN_NEW_ACTION_ID_V1]) {
      const verifyPatRootPath = bindExternalActionExecutionAuthorizationVerifyHttpPathV1(id);
      app.post(verifyPatRootPath, async (request, reply) => {
        const body = request.body as { binding: import('@happier-dev/protocol/actions/externalActionApi').ExternalActionExecutionAuthorizationV1['binding'] };
        const tokenHeader = request.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER];
        const signature = request.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER];
        const { binding } = body;
        if (typeof tokenHeader !== 'string' || typeof signature !== 'string'
            || !verifyExternalActionMachineRequestV1({ authorizationToken: tokenHeader, signature,
              effectActionId: binding.actionId, target: binding.target, installationId, requestId: binding.requestId,
              method: 'POST', path: verifyPatRootPath, body, publicKey: installation.publicKey })) return reply.code(403).send({ error: 'invalid_token' });
        patVerifications.push(binding.requestId);
        if (binding.requestId.endsWith('-unavailable')) return reply.code(503).send({ error: 'server_unavailable' });
        if (binding.requestId.endsWith('-forbidden')) return reply.code(403).send({ error: 'action_forbidden', authorizationRefusal: 'verification_purpose' });
        return { ok: true };
      });
    }
    app.get('/v4/connect/qualified/accounts', async () => ({ service: accountsService,
      accounts: [account, savedDefaultAccount].map(ref => QualifiedConnectedAccountProfileV4Schema.parse({
        ...revisions, ref, status: 'connected', configurationReady: true, kind: 'token', expiresAt: null,
        displayName: 'Requester key', scopes: [],
      })) }));
    app.get('/v4/connect/qualified/credential', async (request, reply) => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      materialReads++;
      const selected = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema,
        (request.query as { ref?: unknown }).ref);
      if (!requesterCredentialAvailable || ![account.accountId, savedDefaultAccount.accountId].includes(selected.accountId)) {
        return reply.code(404).send({ error: 'connect_credential_not_found' });
      }
      expect(selected.service).toEqual(accountsService);
      if (selected.accountId === account.accountId) return snapshot;
      return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...revisions, ref: savedDefaultAccount,
        content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
          payload: { v: 1, values: { apiKey: savedDefaultCredential } }, randomBytes: length => new Uint8Array(length) }),
        metadata: { scopes: [] } });
    });
    app.post('/v2/sessions/lookup-by-tags', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      const { tags, matchExternalIdentity } = SessionLookupByTagsRequestV2Schema.parse(request.body);
      const matched = linkedRow && linkedTag !== null && tags.includes(linkedTag);
      if (!matchExternalIdentity) return { sessions: matched ? [linkedRow] : [] };
      return matched ? { sessions: [linkedRow], externalIdentities: [{
        sessionId: linkedSessionId, externalIdentityTag: storedIdentity, tagMatched: true,
      }] } : { sessions: [], externalIdentities: [] };
    });
    app.get('/v2/sessions', async () => createSessionListResponseFixture([]));
    app.get('/v2/sessions/archived', async () => createSessionListResponseFixture([]));
    app.post('/v1/sessions', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      const body = request.body as { tag: string; sharedMetadata: { ciphertext: string }; ownerMetadata: unknown };
      expect(body.tag).toBeTruthy();
      expect(linkedRow).toBeNull();
      linkedTag = body.tag;
      linkedRow = createSessionRecordFixture({ id: linkedSessionId, encryptionMode: 'plain', currentStorageState: 'machine_only',
        metadataLayoutVersion: 1, metadata: body.sharedMetadata.ciphertext,
        ownerMetadata: StoredSessionOwnerMetadataEnvelopeV1Schema.parse(body.ownerMetadata), share: null });
      return { created: true, session: linkedRow };
    });
    const requesterSessionId = 'requester-session';
    app.get('/v2/sessions/:sessionId', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      if ((request.params as { sessionId: string }).sessionId === requesterSessionId) {
        return { session: createSessionRecordFixture({ id: requesterSessionId, encryptionMode: 'plain',
          metadata: JSON.stringify({ machineId, permissionMode: 'default' }), share: null }) };
      }
      expect(request.params).toEqual({ sessionId: linkedSessionId });
      return { session: linkedRow };
    });
    app.patch('/v2/sessions/:sessionId', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      expect(request.params).toEqual({ sessionId: linkedSessionId });
      const body = request.body as { externalIdentityTag: string };
      expect(body.externalIdentityTag).toBe(linkedTag);
      storedIdentity = body.externalIdentityTag;
      return { externalIdentity: 'claimed' };
    });
    const projectRoot = resolve(import.meta.dirname, '../../../../../packages/plugins/cursor');
    await registerAuthoredAccountActionRelease(app, accountId, { primary: {
      manifest: cursorManifest, projectRoot, entryPath: join(projectRoot, 'src/connectedAccounts/account.ts'),
      artifactId: 'connected-account-authentication', activateExport: 'activate', manifestExport: null,
    } });
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const receive = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const http = new Request(input, init);
      const url = new URL(http.url);
      if (url.origin === serverHttpBaseUrl) {
        const response = await app.inject({ url: url.pathname + url.search,
          method: http.method as 'GET' | 'POST' | 'PATCH', headers: Object.fromEntries(http.headers),
          ...(http.body ? { payload: await http.text() } : {}) });
        return new Response(response.body || null, { status: response.statusCode,
          headers: { 'content-type': String(response.headers['content-type'] ?? 'application/json') } });
      }
      expect(url.origin).toBe(CURSOR_CLOUD_ORIGIN);
      const authorization = http.headers.get('authorization');
      const usesSavedDefault = authorization === 'Basic ' + Buffer.from(savedDefaultCredential + ':').toString('base64');
      if (url.pathname !== '/v1/models' || !usesSavedDefault) {
        expect(authorization).toBe('Basic ' + Buffer.from(syntheticCredential + ':').toString('base64'));
      }
      providerPaths.push(url.pathname);
      if (url.pathname === '/v1/models') {
        expect(http.method).toBe('GET');
        return Response.json({ items: [{
          id: usesSavedDefault ? 'hosted-saved-default-model' : 'hosted-fixture-model',
          displayName: 'Hosted fixture model',
        }] });
      }
      if (url.pathname === '/v1/agents') return Response.json({ items: [candidate] });
      if (url.pathname === `/v1/agents/${ownedSessionId}`) return Response.json(candidate);
      expect(url.pathname).toBe(`/v0/agents/${ownedSessionId}/conversation`);
      return Response.json({ id: ownedSessionId, messages: conversation });
    };
    vi.stubGlobal('fetch', vi.fn(receive));
    const realUndici = await vi.importActual<typeof import('undici')>('undici');
    vi.mocked(undici.fetch).mockImplementation(async (input, init) => {
      if (new URL(String(input)).hostname === '127.0.0.1') return await realUndici.fetch(input, init);
      const response = await receive(String(input), init as RequestInit);
      return new undici.Response(await response.text(), { status: response.status, headers: response.headers });
    });
    const manifest = { ...cursorManifest, entrypoints: { daemon: './daemon.mjs' } };
    const resourceFiles = Object.fromEntries(await Promise.all(normalizePluginManifestV2(cursorManifest).contributes.resources
      .flatMap(resource => 'path' in resource && typeof resource.path === 'string' ? [resource.path] : [])
      .map(async path => [path, await readFile(join(projectRoot, path))] as const)));
    runtime = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: home,
      coldStart: true, runtimeOptions: { connectedAccounts: installed },
      plugins: [{ manifest, files: {
        'daemon.mjs': "export { configure } from './agent/runtime/engine.mjs'; export function activate() {}",
        'agent/runtime/engine.mjs': `
          export let createCursorAgentRuntime, cursorExternalSessionsContribution;
          export function configure(factory, history) {
            createCursorAgentRuntime = factory;
            cursorExternalSessionsContribution = history;
          }
        `,
        'assets/agent-mark.svg': await readFile(join(projectRoot, 'assets/agent-mark.svg')),
        ...resourceFiles,
      },
        instantiateCommittedModule: module => {
          // Use the fixture's committed module boundary with the real author functions.
          const configure = module.configure as (factory: typeof createCursorAgentRuntime, history: typeof cursorExternalSessionsContribution) => void;
          configure(createCursorAgentRuntime, cursorExternalSessionsContribution);
          return { ...module, activate: CURSOR_PLUGIN.activate };
        } }],
      async resolveContributes(happyHomeDir) {
        return createResolvedContributionRegistry(projectLoadedPluginContributes({
          loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'first_party',
        }));
      },
    });
    const cursorDiagnostics = () => (runtime?.registry.pluginDiagnosticsByPluginId[cursorManifest.id] ?? [])
      .map(item => ({ code: item.code, message: item.message, stage: item.stage }));
    expect(cursorDiagnostics()).toEqual([]);
    expect(runtime.registry.contributes.activationTargets.some(target => target.pluginId === cursorManifest.id)).toBe(true);
    const handlers = new Map<string, RpcHandler>();
    registration = registerMachineExternalSessionsRpcHandlers({
      rpcHandlerManager: { registerHandler: (method, handler) => { handlers.set(method, handler); } } as never,
      machineId,
    });
    const actionId = EXTERNAL_SESSION_CANDIDATES_LIST_ACTION_ID_V1;
    const execute = registration.hostExternalSessionActionExecutor.execute;
    const { createHostExternalSessionActionAdapter } = await import('./externalSessions/hostExternalSessionActionTransport');
    const hostAction = createHostExternalSessionActionAdapter({ credentials: installedCredentials,
      execute: ({ actionId, input, context, signal }) => execute(actionId, input, {
        ...context, ...(signal ? { signal } : {}),
      }) });
    const invoke = async (id: Parameters<typeof execute>[0], input: unknown,
      target: typeof machineTarget | { kind: 'session'; sessionId: string }, agent: boolean) => {
      const requestId = `external-cloud-${agent ? 'agent' : 'person'}-${id}`;
      const sessionActionOrigin = agent ? { v: 1 as const, caller: { kind: 'session' as const, sessionId: 'requester-session',
        starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'current-turn', callerPermissionMode: null, requestId } : undefined;
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId, binding: {
        accountId, custodianAccountId, serverIdentityId: serverId, machineId, installationId: 'fixture-installation',
        admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
        actionId: id, requestId, requestEnvelopeDigest: 'a'.repeat(43), target,
        ...(sessionActionOrigin ? { sessionActionOrigin, sessionActionSource: { machineId, installationId: 'fixture-installation' } } : {}),
      } });
      const admitted = await admitRequesterAccountActionContext({ authorization, credentials, serverId,
        serverIdentityId: serverId, serverHttpBaseUrl, isCurrent: async () => true });
      if (!admitted) throw new Error('Requester admission fixture did not open Account custody');
      try {
        return await hostAction({ actionId: id, input, signal: new AbortController().signal,
          context: { surface: agent ? 'mcp' : 'ui', externalActionTarget: target,
            externalActionExecutionAuthorization: admitted.authorization } }).catch(error => {
          const refusal = parseActionExecuteFailure(error);
          if (refusal) return refusal;
          throw error;
        });
      } finally { await admitted.dispose(); }
    };
    const machineTarget = { kind: 'machine' as const, machineId };
    const identity = { machineId, agentId: 'cursor', source: { kind: CURSOR_CLOUD_SOURCE_KIND, accountId: account.accountId }, remoteSessionId: ownedSessionId };
    if (browseHistory) {
      for (const agent of [false, true]) {
        const actionInput = { machineId, agentId: 'cursor', source: { kind: CURSOR_CLOUD_SOURCE_KIND, accountId: account.accountId } };
        expect(CURSOR_CLOUD_HISTORY_PURPOSE_ID).toBe('cloud-external-history');
        const outcome = await invoke(actionId, actionInput, machineTarget, agent);
        expect(outcome).toMatchObject({ ok: true, result: { ok: true, candidates: [{ remoteSessionId: ownedSessionId, title: candidate.name }] } });
        const effects = { materialReads, count: providerPaths.length };
        const foreign = { ...actionInput, source: { ...actionInput.source, accountId: foreignAccountId } };
        await expect(invoke(actionId, foreign, machineTarget, agent)).resolves.toMatchObject({
          ok: false, errorCode: 'plugin_host_access_resource_not_selected', effectAttempted: false,
        });
        await expect(execute(actionId, actionInput, { surface: 'cli', signal: new AbortController().signal }))
          .resolves.toMatchObject({ ok: false, errorCode: 'plugin_connected_account_binding_out_of_scope', effectAttempted: false });
        expect({ materialReads, count: providerPaths.length }).toEqual(effects);
      }
      const pageInput = { ...identity, direction: 'newer' };
      await expect(invoke(EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID, pageInput, machineTarget, true))
        .resolves.toMatchObject({ ok: false, errorCode: 'candidate_not_found', effectAttempted: false });
      expect(providerPaths).toEqual(['/v1/agents', '/v1/agents']);
      expect(materialReads).toBe(2);

      const linked = await invoke('sessions.external.link.ensure', { ...identity, titleHint: candidate.name }, machineTarget, false);
      expect(linked).toMatchObject({ ok: true, result: { ok: true, sessionId: linkedSessionId, created: true } });
      const page = await invoke(EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID, pageInput, machineTarget, true);
      expect(page).toMatchObject({ ok: true, result: { ok: true,
        items: [{ id: 'vendor-user-one' }, { id: 'vendor-agent-one' }] } });
      if (!page.ok) throw new Error('Missing first history page');
      const cursor = (page.result as { tailCursor?: string | null }).tailCursor;
      expect(cursor).toEqual(expect.any(String));

      const sessionReadsBeforeAppend = homeReads.filter(path => path.startsWith('GET /v2/sessions/')).length;
      conversation.push({ id: 'vendor-user-two', type: 'user_message', text: 'Read my second question.' },
        { id: 'vendor-agent-two', type: 'assistant_message', text: 'Second answer.' });
      await expect(invoke(EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID, { ...identity, cursor },
        { kind: 'session', sessionId: linkedSessionId }, false)).resolves.toMatchObject({ ok: true, result: { ok: true, truncated: false,
        items: [{ id: 'vendor-user-two' }, { id: 'vendor-agent-two' }], nextCursor: expect.any(String) } });
      expect(homeReads.filter(path => path.startsWith('GET /v2/sessions/'))).toHaveLength(sessionReadsBeforeAppend);
      const effects = { materialReads, count: providerPaths.length };
      await expect(invoke(EXTERNAL_SESSION_TRANSCRIPT_READ_AFTER_ACTION_ID, { ...identity, cursor },
        { kind: 'session', sessionId: 'unrelated-owned-happier-session' }, true))
        .resolves.toMatchObject({ ok: false, errorCode: 'candidate_not_found', effectAttempted: false });
      expect({ materialReads, count: providerPaths.length }).toEqual(effects);
      await expect(invoke(EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID,
        { ...pageInput, source: { ...identity.source, accountId: foreignAccountId } }, machineTarget, false))
        .resolves.toMatchObject({ ok: false, errorCode: 'plugin_host_access_resource_not_selected', effectAttempted: false });
      expect({ materialReads, count: providerPaths.length }).toEqual(effects);
      expect(providerPaths).toEqual(['/v1/agents', '/v1/agents', `/v1/agents/${ownedSessionId}`,
        `/v0/agents/${ownedSessionId}/conversation`, `/v0/agents/${ownedSessionId}/conversation`]);
      expect(materialReads).toBe(5);
      requesterCredentialAvailable = false;
      const revoked = await invoke(EXTERNAL_SESSION_TRANSCRIPT_PAGE_ACTION_ID, pageInput, machineTarget, true);
      expect(revoked).toMatchObject({ ok: false, errorCode: 'credential_unavailable',
        failureCause: { phase: 'connected_account.http.materialize' }, effectAttempted: false });
      expect(providerPaths).toHaveLength(5);
      expect(materialReads).toBe(6);
      expect(installedMaterialReads).toBe(0);

      const { API_TOKEN_FULL_GRANT_V1 } = await import('@happier-dev/protocol');
      const { executeExternalAction } = await import('@/daemon/externalActions/executeExternalAction');
      const { prepareRequesterAccountActionContext } = await import('@/daemon/sessionEncryption/requesterAccountActionProjection');
      const requesterPatPrincipal = { accountId, principalId: 'cloud-reader-pat', credentialId: 'owned-cloud-reader-pat',
        grant: API_TOKEN_FULL_GRANT_V1, authority: 'account_automation' as const };
      let hostedDispatches = 0;
      const executePat = async (foreign: boolean, probe?: 'unavailable' | 'forbidden' | 'hosted-write') => {
        const receiverAccountId = foreign ? custodianAccountId : accountId;
        const requestId = `cloud-pat-${foreign ? 'foreign' : 'owned'}${probe ? `-${probe}` : ''}`;
        const selectedActionId = probe === 'hosted-write' ? SESSION_SPAWN_NEW_ACTION_ID_V1 : actionId;
        const envelope = { v: 1 as const, requestId, target: machineTarget, input: probe === 'hosted-write' ? {
          creationKey: requestId, directory: { kind: 'managed' }, organizationPlacement: { sectionId: null, tagIds: [] },
          agentTarget: { kind: 'agent', identity: { pluginId: cursorManifest.id, localId: 'cursor' } },
          sessionPlacement: { kind: 'machine', target: { machineId, serverId }, projectFiles: { kind: 'none' } },
          initialInput: { text: 'Start on the named fixture.' },
          configuration: {
            mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
            permissionIntent: { value: null, updatedAtMs: 0 }, options: {},
            providerSessionResume: { kind: 'provider_session.v1', source: 'cloud', providerSessionId: 'bc-00000000-0000-0000-0000-000000000001' },
          },
        } : {
          machineId, agentId: 'cursor', source: { kind: CURSOR_CLOUD_SOURCE_KIND, accountId: account.accountId },
        } };
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: requestId, binding: {
          accountId, principalId: requesterPatPrincipal.principalId, credentialId: requesterPatPrincipal.credentialId,
          grant: requesterPatPrincipal.grant, custodianAccountId: receiverAccountId, accountEncryptionMode: 'plain',
          serverIdentityId: serverId, actionId: selectedActionId, requestId, machineId, installationId, admittedMachineRole: 'use', target: machineTarget,
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } });
        const executor = { execute: async (id: string, value: unknown, context: Parameters<typeof execute>[2]) => {
          try {
            if (id === SESSION_SPAWN_NEW_ACTION_ID_V1) {
              hostedDispatches++;
              const { createCliActionExecutorFromCredentials } = await import('./createCliActionExecutorFromCredentials');
              return await createCliActionExecutorFromCredentials({ credentials: foreign ? installedCredentials : credentials,
                serverId, serverIdentityId: serverId, serverApiUrl: serverHttpBaseUrl, machineId,
                externalActionMachineInstallationId: installationId,
                externalActionMachineRequestPrivateKey: installation.secretKey,
                machineAdmissionTransport: unexpectedCustodianEffect,
                sessionSpawnDirectTargetTransport: {
                  machineId,
                  prepare: async () => ({ ok: true, directory: home, directoryKind: 'managed',
                    directoryCreationRequired: false, checkout: null }),
                  // This signed request reached the exact receiver. Refusal must precede spawning.
                  spawnedSession: { spawn: unexpectedCustodianEffect, resolveSpawnSessionByNonce: unexpectedCustodianEffect },
                },
              }).execute(id, value, context);
            }
            return await execute(id as typeof actionId, value, context);
          }
          catch (error) { const result = parseActionExecuteFailure(error); if (result) return result; throw error; }
        } };
        return await executeExternalAction({ receivingCustody: testAccountActionCustody, actionId: selectedActionId, envelope, principal: requesterPatPrincipal, executionAuthorization: authorization,
          currentMachineId: machineId, currentAccountId: receiverAccountId, currentServerId: serverId, currentInstallationId: installationId,
          ...(probe === 'hosted-write' ? { machineAdmission: {
            actorAccountId: accountId, custodianAccountId: receiverAccountId, machineId, installationId,
            role: 'use' as const, encryptionMode: 'plain' as const,
          } } : {}),
          isInstallationCurrent: () => true,
          currentServerHttpBaseUrl: serverHttpBaseUrl, externalActionMachineRequestPrivateKey: installation.secretKey,
          verifyExecutionAuthorization: async request => verifyExternalActionExecutionAuthorizationCurrent({ ...request,
            installationId, privateKey: installation.secretKey, serverHttpBaseUrl }), resolveTarget: async () => machineTarget, executor,
          prepareRequesterAccountContext: request => prepareRequesterAccountActionContext({ ...request, purpose: { kind: 'external_action' },
            machineId, installationId, installationPrivateKey: installation.secretKey, serverId, serverIdentityId: serverId,
            serverHttpBaseUrl, ownCredentials: foreign ? installedCredentials : credentials,
            resolveAuthenticatedOwnAccountId: async () => receiverAccountId, isCurrent: async () => true, createExecutor: () => executor,
          }),
        });
      };
      requesterCredentialAvailable = true;
      const foreignPat = await executePat(true);
      expect.soft(foreignPat).toMatchObject({ kind: 'invalid_request', errorCode: 'requester_account_material_unavailable' });
      expect(JSON.stringify(foreignPat)).not.toContain(account.accountId);
      expect(JSON.stringify(foreignPat)).not.toContain(ownedSessionId);
      expect(materialReads).toBe(6);
      expect(providerPaths).toHaveLength(5);
      const ownPat = await executePat(false);
      expect(ownPat, JSON.stringify({ outcome: ownPat.kind === 'invalid_request' ? ownPat.errorCode
        : ownPat.response.v === 1 && !ownPat.response.execution.ok ? ownPat.response.execution.errorCode : '', homeReads: homeReads.slice(-10) })).toMatchObject({ kind: 'response', response: { execution: {
        ok: true, result: { ok: true, candidates: [{ remoteSessionId: ownedSessionId, title: candidate.name }] },
      } } });
      expect.soft(await executePat(true, 'unavailable')).toMatchObject({ kind: 'invalid_request',
        errorCode: 'project_requester_home_unavailable', failureCause: { httpStatus: 503 } });
      expect.soft(await executePat(true, 'forbidden')).toMatchObject({ kind: 'invalid_request',
        errorCode: 'action_forbidden', failureCause: { httpStatus: 403 } });
      const callsBeforeHostedWrite = providerPaths.length;
      const foreignHostedWrite = await executePat(true, 'hosted-write');
      expect(foreignHostedWrite, JSON.stringify(foreignHostedWrite)).toMatchObject({
        kind: 'response', response: {
          execution: { ok: false, errorCode: 'permission_denied' },
        },
      });
      expect(hostedDispatches).toBe(1);
      expect(providerPaths).toHaveLength(callsBeforeHostedWrite);
      expect(patVerifications).toEqual(['cloud-pat-foreign', 'cloud-pat-owned', 'cloud-pat-foreign-unavailable',
        'cloud-pat-foreign-forbidden', 'cloud-pat-foreign-hosted-write']);
      expect(materialReads).toBe(7);
      expect(providerPaths.at(-1)).toBe('/v1/agents');
      expect(installedMaterialReads).toBe(0);
    }

    const { createSessionDaemonAuthorityFixture } = await import('@/mcp/runtime/sessionDaemonAuthority.testkit');
    const { createSessionAccountActionExecutor } = await import('@/mcp/runtime/createSessionAccountActionExecutor');
    const { createDaemonSessionAccountActionExecutor } = await import('@/daemon/agentRuntime/createDaemonSessionAccountActionExecutor');
    const { createCliActionExecutor } = await import('@/session/actions/createCliActionExecutor');
    const restricted = createCliActionExecutor({ token: '', sessionId: requesterSessionId, mode: 'plain', ctx: null });
    const { createCliActionExecutorFromCredentials } = await import('./createCliActionExecutorFromCredentials');
    const inventory = createCliActionExecutorFromCredentials({ credentials: installedCredentials,
      serverId, serverIdentityId: serverId, serverApiUrl: serverHttpBaseUrl, machineId });
    const requestModels = (profileId: string, descriptorAgentId = 'happier.agent.cursor/cursor') => ({
      machineId, agentId: 'cursor', backendTargetKey: 'agent:happier.agent.cursor/cursor',
      probe: { runtimeDescriptorV1: { v: 1, agentId: descriptorAgentId, agent: { source: 'cloud' } },
        connectedServices: { v: 2, bindingsByServiceId: { [`${accountsService.pluginId}/${accountsService.localId}`]: {
          source: 'connected', selection: 'profile', profileId,
        } } },
      },
    });
    const dispatchInventory = async (value: unknown, context: Parameters<typeof execute>[2], executor = inventory) => {
      try { return await executor.execute(modelsActionId, value, context); }
      catch (error) { const result = parseActionExecuteFailure(error); if (result) return result; throw error; }
    };
    const hostedModels = { ok: true, result: { source: 'dynamic', probeObservation: { runtimeDescriptorV1Accepted: true },
      items: expect.arrayContaining([expect.objectContaining({ id: 'hosted-fixture-model', searchRank: 0 })]) } };
    if (browseHistory) {
      const modelReceipt = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'hosted-models-person', binding: {
        accountId, custodianAccountId, serverIdentityId: serverId, machineId, installationId,
        admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
        actionId: modelsActionId, requestId: 'hosted-models-person', requestEnvelopeDigest: 'a'.repeat(43), target: machineTarget,
      } });
      const admittedModels = await admitRequesterAccountActionContext({ authorization: modelReceipt, credentials, serverId,
        serverIdentityId: serverId, serverHttpBaseUrl, isCurrent: async () => true });
      if (!admittedModels) throw new Error('Requester model discovery fixture could not open Account custody');
      const beforePersonModels = { materialReads, requests: providerPaths.length };
      try {
        const readModels = (request: ReturnType<typeof requestModels>) => dispatchInventory(request, { surface: 'ui', authority: 'present_user',
          externalActionTarget: machineTarget, externalActionExecutionAuthorization: admittedModels.authorization });
        const observed = await readModels(requestModels(account.accountId));
        expect(observed, JSON.stringify({ code: observed.ok ? null : observed.errorCode, homeReads: homeReads.slice(-10) })).toMatchObject(hostedModels);
        await expect(readModels(requestModels(foreignAccountId))).resolves.toMatchObject({
          ok: false, errorCode: 'plugin_host_access_resource_not_selected',
        });
        await expect(readModels(requestModels(account.accountId, 'happier.agent.codex/codex'))).resolves.toMatchObject({
          ok: false, errorCode: 'invalid_params',
        });
      } finally { await admittedModels.dispose(); }
      expect(materialReads - beforePersonModels.materialReads).toBe(1);
      expect(providerPaths.slice(beforePersonModels.requests)).toEqual(['/v1/models']);
      expect(installedMaterialReads).toBe(0);
    }

    let admittedMcp: Awaited<ReturnType<typeof admitRequesterAccountActionContext>>;
    // The calling Session already holds its own Account policy. The installed
    // plugin runtime still has the distinct custodian credential owner above.
    const { createActionSettingsProvider } = await import('@/settings/actionsSettingsProvider');
    const { resolveAccountSettingsScopeKey } = await import('@/settings/accountSettings/accountSettingsScopeKey');
    const executeFromSession = createDaemonSessionAccountActionExecutor({ serverId, serverHttpBaseUrl,
      token, machineId, credentials, readAccountEncryptionMode: async () => 'plain',
      // Supply the exact admitted Home root at the authorization transport port.
      prepareExternalActionAuthorization: async ({ operation, sessionActionOrigin }) => {
        expect(sessionActionOrigin).toMatchObject({ caller: { sessionId: requesterSessionId }, sourceTurnId: 'host-turn' });
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: operation.requestId, binding: {
          accountId, custodianAccountId, serverIdentityId: serverId, machineId, installationId,
          admittedMachineRole: 'use', authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
          actionId: operation.actionId, requestId: operation.requestId, requestEnvelopeDigest: 'a'.repeat(43), target: machineTarget,
          sessionActionOrigin, sessionActionSource: { machineId, installationId },
        } });
        admittedMcp = await admitRequesterAccountActionContext({ authorization, credentials, serverId,
          serverIdentityId: serverId, serverHttpBaseUrl, isCurrent: async () => true });
        if (!admittedMcp) throw new Error('Requester Session fixture could not open Account custody');
        return { authorization: admittedMcp.authorization, target: machineTarget };
      },
      createExecutor: () => ({ ...restricted, execute: async (id, value, context) => {
        if (id === modelsActionId) {
          expect(admittedMcp?.accountSettingsContext!.settings.actionsSettingsV1.approvalWaivedSurfaces?.[modelsActionId])
            .toEqual(['mcp']);
          const actionsSettingsProvider = createActionSettingsProvider({
            scopeKey: resolveAccountSettingsScopeKey(credentials),
            getAccountSettings: () => admittedMcp?.accountSettingsContext!.settings ?? null,
          });
          const requesterInventory = createCliActionExecutorFromCredentials({ credentials, actionsSettingsProvider,
            serverId, serverIdentityId: serverId, serverApiUrl: serverHttpBaseUrl, machineId });
          return await dispatchInventory(value, context, requesterInventory);
        }
        try { return await hostAction({ actionId: id as typeof actionId, input: value, context: context ?? { surface: 'mcp' } }); }
        catch (error) { const result = parseActionExecuteFailure(error); if (result) return result; throw error; }
      } }),
    });
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId: requesterSessionId, execute: async operation => {
      expect(operation).toMatchObject({ surface: 'mcp', witness: { turnId: 'host-turn', workDepth: 0 } });
      try { return await executeFromSession(operation, { sessionId: requesterSessionId, isCurrent: async () => true }); }
      finally { await admittedMcp?.dispose(); }
    } });
    try {
      const mcp = createSessionAccountActionExecutor({ base: restricted, client: { sessionId: requesterSessionId,
        getServerBinding: () => ({ serverId, serverUrl: serverHttpBaseUrl }),
        rpcHandlerManager: { invokeLocal: async () => null, registerHandler() {} }, updateMetadata() {},
        getActiveTurnAdmissionWitness: () => ({ turnId: 'host-turn', inputId: 'host-input', userMessageSeq: 1, userMessageSeqs: [1],
          agentStartCaller: { kind: 'session', sessionId: requesterSessionId, starterDepth: 0, turnDepth: 0 } }),
      } });
      if (browseHistory) {
        await expect(mcp.execute(actionId, { machineId, agentId: 'cursor', source: identity.source },
          { surface: 'mcp', actionRequestId: 'internal-cursor-mcp-owned' })).resolves.toMatchObject({
          ok: true, result: { ok: true, candidates: [{ remoteSessionId: ownedSessionId }] },
        });
        const foreign = await mcp.execute(actionId, { machineId, agentId: 'cursor', source: { ...identity.source, accountId: foreignAccountId } },
          { surface: 'mcp', actionRequestId: 'internal-cursor-mcp-foreign' });
        expect(foreign).toMatchObject({ ok: false, errorCode: 'plugin_host_access_resource_not_selected', effectAttempted: false });
        expect(JSON.stringify(foreign)).not.toContain(ownedSessionId);
        expect(JSON.stringify(foreign)).not.toContain(foreignAccountId);
        expect(daemon.actionRequestCount).toBe(2);
        expect(materialReads).toBe(9);
        expect(providerPaths).toHaveLength(8);
      }

      const observedFromSession = await mcp.execute(modelsActionId, requestModels(account.accountId),
        { surface: 'mcp', actionRequestId: 'internal-cursor-mcp-models' });
      expect(observedFromSession, JSON.stringify({ code: observedFromSession.ok ? null : observedFromSession.errorCode,
        requests: daemon.actionRequestCount, homeReads: homeReads.slice(-10) })).toMatchObject(hostedModels);
      await expect(mcp.execute(modelsActionId, requestModels(foreignAccountId),
        { surface: 'mcp', actionRequestId: 'internal-cursor-mcp-models-foreign' })).resolves.toMatchObject({
        ok: false, errorCode: 'plugin_host_access_resource_not_selected',
      });
      expect(daemon.actionRequestCount).toBe(browseHistory ? 4 : 2);
      expect(materialReads).toBe(browseHistory ? 10 : 1);
      expect(providerPaths).toHaveLength(browseHistory ? 9 : 1);
      expect(providerPaths.at(-1)).toBe('/v1/models');
      expect(installedMaterialReads).toBe(0);

      if (!browseHistory) {
        const selectedModelRequest = requestModels(account.accountId);
        const unrelatedSelection = {
          [buildQualifiedPluginContributionKey(ANTHROPIC_CONNECTED_ACCOUNT_SERVICE)]: {
            source: 'connected', selection: 'profile', profileId: 'separate-local-account',
          },
        };
        const readModelsWithSelection = (bindingsByServiceId: Record<string, unknown>, actionRequestId: string) => mcp.execute(
          modelsActionId,
          { ...selectedModelRequest, probe: { ...selectedModelRequest.probe,
            connectedServices: { v: 2, bindingsByServiceId } } },
          { surface: 'mcp', actionRequestId },
        );
        await expect(readModelsWithSelection(unrelatedSelection, 'internal-cursor-mixed-models')).resolves.toMatchObject({
          ok: true, result: { source: 'dynamic', items: [{ id: 'hosted-saved-default-model' }] },
        });
        const beforeExplicitNative = { materialReads, requests: providerPaths.length };
        await expect(readModelsWithSelection({
          ...unrelatedSelection, [buildQualifiedPluginContributionKey(accountsService)]: { source: 'native' },
        }, 'internal-cursor-native-models')).resolves.toMatchObject({
          ok: false, errorCode: 'credential_unavailable',
        });
        expect(materialReads).toBe(beforeExplicitNative.materialReads);
        expect(providerPaths).toHaveLength(beforeExplicitNative.requests);
        expect(installedMaterialReads).toBe(0);
      }
    } finally { await daemon.close(); }
  } finally {
    await registration?.dispose();
    await runtime?.dispose();
    restore?.();
    await currentnessChannel?.close();
    await app.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    env.restore();
    reloadConfiguration();
    await rm(home, { recursive: true, force: true });
  }
});
