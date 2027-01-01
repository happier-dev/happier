import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionApprovalInputV1, verifyExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fastify from 'fastify';
import * as undici from 'undici';
import { expect, it, vi } from 'vitest';
import { QualifiedConnectedAccountConfigurationSnapshotV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountProfileV4Schema,
  sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol';
import { TriageGetInputV1Schema, TriageGetResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { configuration, reloadConfiguration } from '@/configuration';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/scm-github/src/manifest';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE as service, GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { encodeGithubTriageConfiguration } from '../../../../../packages/plugins/scm-github/src/triage/configuration';
import { buildGithubPullRequestComparisonSourceV1 } from '../../../../../packages/plugins/scm-github/src/triage/mapping/protocol';
import { GITHUB_FIXTURE_OWNER, GITHUB_FIXTURE_REPOSITORY, GITHUB_FIXTURE_REPOSITORY_ID,
  GITHUB_REPOSITORY_RESPONSE, GITHUB_PULL_REQUEST_RESPONSE, githubChangedFile } from '../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createCliActionExecutor } from './createCliActionExecutor';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { registerAccountHomeHttp } from './widgetApproval.testkit';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import type { RpcHandler } from '@/api/rpc/types';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { PLUGIN_MANIFEST as SENTRY_MANIFEST } from '../../../../../packages/plugins/sentry/src/manifest';
import { SENTRY_ACTION_IDS, SENTRY_CONNECTED_ACCOUNT_PURPOSE, SENTRY_FAILURE_CODES,
  SENTRY_SCOPE_SEPARATOR } from '../../../../../packages/plugins/sentry/src/sentryContracts';
import { encodeSentryInstanceConfiguration } from '../../../../../packages/plugins/sentry/src/instances/sentryInstanceConfiguration';
import { SENTRY_CONFIRMED_ORIGIN_CREDENTIAL_KEY } from '../../../../../packages/plugins/sentry/src/auth/connectedAccountRuntime';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { executeAccountPluginAction } from './executeAccountPluginAction';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { ensureCliActionPolicySettings } from './ensureCliActionPolicySettings';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';

// Provider HTTP and the Home HTTP adapter are the only substituted boundaries.
vi.mock('undici', async original => {
  const runtime = await original<typeof import('undici')>();
  return { ...runtime, fetch: vi.fn(runtime.fetch) };
});

it('preserves the admitted request identity on a real public Account provider read failure', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sentry-account-source-request-'));
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
  const serverHttpBaseUrl = 'http://sentry-account-source.test';
  const serverId = 'sentry-account-source-home';
  const accountId = 'sentry-source-owner';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
  const app = fastify();
  let restore: (() => void) | undefined;
  try {
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: serverId, HAPPIER_SERVER_URL: serverHttpBaseUrl });
    reloadConfiguration();
    const features = registerAccountHomeHttp(app, { accountId, serverId,
      qualifiedCredential: { read: () => credential, write: next => { credential = next; } } });
    const projectRoot = resolve(import.meta.dirname, '../../../../../packages/plugins/sentry');
    await registerAuthoredAccountActionRelease(app, accountId, { primary: {
      manifest: SENTRY_MANIFEST, projectRoot, entryPath: join(projectRoot, 'src/accountRuntime.ts'),
      artifactId: 'sentry-account-runtime', activateExport: 'activate', manifestExport: null,
    } });
    const recorded = { service: { pluginId: SENTRY_MANIFEST.id, localId: 'sentry-account' }, accountId: 'source-sentry' };
    const authenticationModeId = normalizePluginManifestV2(SENTRY_MANIFEST).contributes.connectedAccountDescriptors
      .find(descriptor => descriptor.id === recorded.service.localId)!.authentication.defaultModeId;
    const revisions = { authenticationModeId, revisionSemantics: 'revisioned' as const,
      credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationRevision: 'sentry-us-region' };
    app.get('/v4/connect/qualified/accounts', async () => ({ service: recorded.service,
      accounts: [QualifiedConnectedAccountProfileV4Schema.parse({ ...revisions, ref: recorded, status: 'connected',
        configurationReady: true, kind: 'token', expiresAt: null, displayName: 'Source Sentry', scopes: [] })] }));
    let credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ...revisions, ref: recorded, metadata: { scopes: [] },
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
        payload: { v: 1, values: { token: 'synthetic-source-sentry-credential',
          [SENTRY_CONFIRMED_ORIGIN_CREDENTIAL_KEY]: 'https://us.sentry.io' } }, randomBytes: length => new Uint8Array(length) }),
    });
    app.get('/v4/connect/qualified/credential', async () => credential);
    app.get('/v4/connect/qualified/configuration', async () => QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
      ...revisions, target: { kind: 'account', ref: recorded },
      configurationContent: sealQualifiedConnectedAccountContentEnvelope({ kind: 'configuration', accountMode: 'plain',
        payload: { values: { region: 'us' }, secretRefs: {}, secretValues: {} }, randomBytes: length => new Uint8Array(length) }),
    }));
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const providerPaths: string[] = [];
    vi.mocked(undici.fetch).mockImplementation(async (url, init) => {
      const target = new URL(String(url));
      expect(target.origin).toBe('https://us.sentry.io');
      expect(new Headers(init?.headers as HeadersInit).get('authorization')).toBe('Bearer synthetic-source-sentry-credential');
      providerPaths.push(target.pathname);
      return new undici.Response('{}', { status: 429, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...features,
      features: { ...features.features, connectedServices: { enabled: true } },
      capabilities: { ...features.capabilities, connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } },
    })));
    const configured = createTriageSourceV1Fixture().configuredInstance;
    const input = TriageGetInputV1Schema.parse({ v: 1, instance: { ...configured,
      instance: { source: { pluginId: SENTRY_MANIFEST.id, localId: 'sentry-issues' },
        sourceInstanceId: configured.instance.sourceInstanceId },
      binding: { purpose: SENTRY_CONNECTED_ACCOUNT_PURPOSE, account: recorded },
      localInstanceKey: `https://us.sentry.io${SENTRY_SCOPE_SEPARATOR}7701`,
      configuration: { v: 1, token: encodeSentryInstanceConfiguration({ v: 1, organizationId: '7701',
        projectScope: { kind: 'allAccessible' }, environmentScope: { kind: 'all' } }) },
    }, localRef: { kindId: 'error-issue', collisionScope: `https://us.sentry.io${SENTRY_SCOPE_SEPARATOR}7701`, entryId: '5501001' } });
    const actionInput = { action: { pluginId: SENTRY_MANIFEST.id, localId: SENTRY_ACTION_IDS.get }, input };
    const host = { token, credentials, happyHomeDir: home, sessionId: '', mode: 'plain' as const, ctx: null,
      serverId, serverHttpBaseUrl, runtimeActionMachineId: 'sentry-source-machine', accountPluginActions: true,
      pluginActionExecutionOwner: 'current_process' as const };
    const cli = createCliActionExecutor(host);
    const admittedRequestId = '78d850bd-9ae8-4f14-a603-163325e24ab6';
    const nativeRequestId = '46a9f559-ed2f-4ad2-a4f5-705f14f5ad85';
    // The transport already admitted this identity. The public Account executor,
    // registered provider, purpose materialization and strict result parser stay real.
    for (const scenario of ['absent', 'public', 'native'] as const) {
      const context = { surface: 'ui' as const, authority: 'present_user' as const,
        serverId, runtimeAccountId: accountId,
        ...(scenario === 'absent' ? {} : { actionRequestId: admittedRequestId }) };
      const accountAttempt = scenario === 'native'
        ? await executeAccountPluginAction({ host, deps: createCliActionExecutorHarness(host).deps,
          actionId: 'action.invoke', input: actionInput, context,
          inheritedInvocation: { operationRequestId: nativeRequestId } }) : undefined;
      if (accountAttempt && !accountAttempt.matched) throw new Error('Expected Account execution');
      const execution = accountAttempt?.matched ? accountAttempt.result
        : await cli.execute('action.invoke', actionInput, context);
      expect(execution).toMatchObject({ ok: true, result: { kind: 'unresolved',
        failure: { class: 'rateLimit', code: SENTRY_FAILURE_CODES.rateLimitedUnhinted } } });
      if (!execution?.ok) throw new Error('Expected the registered Sentry read to return its typed failure');
      const result = TriageGetResultV1Schema.parse(execution.result);
      if (result.kind !== 'unresolved') throw new Error('Expected the provider refusal');
      expect(result.failure.requestId).toBe(scenario === 'public' ? admittedRequestId
        : scenario === 'native' ? nativeRequestId : undefined);
    }
    expect(providerPaths).toContain('/api/0/organizations/7701/issues/5501001/');
  } finally {
    restore?.(); await app.close(); vi.restoreAllMocks(); vi.unstubAllGlobals();
    resetActiveAccountSettingsSnapshotForTests(); env.restore(); reloadConfiguration();
    await rm(home, { recursive: true, force: true });
  }
});

it.each(['cli', 'rpc', 'guest-manage-rpc', 'guest-use-rpc', 'review', 'agent-review', 'guest-ask', 'agent-guest-ask', 'foreign-account', 'changed-home'] as const)(
  'captures Files through the source-owned Account Action from the Machine SCM %s ingress', async ingress => {
  const home = await mkdtemp(join(tmpdir(), 'scm-account-source-'));
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
  const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'scm-account-source-repo-' });
  const serverHttpBaseUrl = 'http://scm-account-source.test';
  const serverId = 'scm-account-source-home';
  const accountId = 'scm-source-owner';
  const machineId = 'scm-source-machine';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
  const app = fastify();
  const guestRpc = ingress === 'guest-manage-rpc' || ingress === 'guest-use-rpc';
  const reviewed = ingress !== 'cli' && ingress !== 'rpc' && !guestRpc;
  const asks = ingress === 'guest-ask' || ingress === 'agent-guest-ask';
  const agent = ingress === 'agent-review' || ingress === 'agent-guest-ask';
  const hostAccountId = reviewed ? 'installed-account' : accountId;
  const hostToken = reviewed ? `e30.${Buffer.from(JSON.stringify({ sub: hostAccountId })).toString('base64url')}.signature` : token;
  const credentialReads: string[] = [];
  let approvalBearer: string | undefined;
  let approvalId: string | undefined;
  let approvalCreateAttempts = 0;
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  let restore: (() => void) | undefined;
  try {
    app.addHook('preHandler', async (request, reply) => {
      if (request.url.startsWith('/v4/connect/qualified/')) {
        credentialReads.push(request.headers.authorization === `Bearer ${token}` ? 'requester' : 'other');
      }
      if (asks && request.url.startsWith('/v1/artifacts')) {
        if (request.method === 'POST' && request.url === '/v1/artifacts') approvalCreateAttempts += 1;
        if (request.method === 'POST' && request.url === '/v1/artifacts' && !approvalId) {
          approvalId = (request.body as { id?: string }).id;
          approvalBearer = request.headers.authorization;
        }
        if (approvalId && request.headers.authorization !== approvalBearer) {
          if (request.method === 'POST' && request.url === '/v1/artifacts') {
            return reply.code(403).send({ error: 'credential_scope_denied' });
          }
          if (request.url === '/v1/artifacts/read') return reply.send(artifactReadResponse(request.body,
            id => id === approvalId ? null : artifacts.read(id) ?? null).data);
          if (request.url.startsWith(`/v1/artifacts/${approvalId}`)) {
            return reply.code(404).send({ error: 'artifact_not_found' });
          }
        }
      }
    });
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: serverId, HAPPIER_SERVER_URL: serverHttpBaseUrl });
    reloadConfiguration();
    await updateMachineRegistration(registration => ({
      ...registration,
      machineId,
    }), serverId);
    registerAccountHomeHttp(app, { accountId, serverId,
      ...(asks ? { settings: { actionsSettingsV1: { v: 1, actions: {
        [ACTION_INVOKE_ACTION_ID_V1]: { approvalRequiredSurfaces: ['ui', 'agent'] },
      } } } } : {}),
      qualifiedCredential: { read: () => credential, write: next => { credential = next; } } });
    const { artifacts } = await registerAuthoredAccountActionRelease(app, accountId, { primary: {
      manifest: PLUGIN_MANIFEST, projectRoot: resolve(import.meta.dirname, '../../../../../packages/plugins/scm-github'),
      entryPath: resolve(import.meta.dirname, '../../../../../packages/plugins/scm-github/src/accountRuntime.ts'),
      artifactId: 'github-account-runtime', activateExport: 'activate', manifestExport: null,
    } });
    const recorded = { service, accountId: 'source-github' };
    const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
    const authenticationModeId = normalizePluginManifestV2(PLUGIN_MANIFEST).contributes.connectedAccountDescriptors
      .find(descriptor => descriptor.id === service.localId)!.authentication.defaultModeId;
    app.get(`/v1/machines/${machineId}`, async () => ({ machine: MachinePublishedRowV1Schema.parse({
      id: machineId, managedMachineRef: null, storageMode: 'plain', metadata: '{}', metadataVersion: 1,
      daemonState: null, daemonStateVersion: 0,
      access: { custodian: { accountId: hostAccountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    }) }));
    app.get('/v4/connect/qualified/accounts', async () => ({ service,
      accounts: [QualifiedConnectedAccountProfileV4Schema.parse({ ref: recorded, status: 'connected', authenticationModeId,
        revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true, configurationRevision: null,
        kind: 'token', expiresAt: null, displayName: 'Source GitHub', scopes: [] })] }));
    let credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
      ref: recorded, authenticationModeId, revisionSemantics: 'revisioned', credentialRevision: revision, configurationRevision: null,
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
        payload: { v: 1, values: { token: 'synthetic-source-github-credential' } }, randomBytes: length => new Uint8Array(length) }),
      metadata: { scopes: [] },
    });
    app.get('/v4/connect/qualified/credential', async () => credential);
    const sessionId = 'c111111111111111111111111';
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: {
      id: sessionId, seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, encryptionMode: 'plain',
      metadata: JSON.stringify({ machineId, path: fixture.rootPath }), metadataVersion: 1,
      dataEncryptionKey: null, agentState: null, agentStateVersion: 0,
    } }));
    await app.ready();
    restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
    const repository = `${GITHUB_FIXTURE_OWNER}/${GITHUB_FIXTURE_REPOSITORY}`;
    const baseSha = '1b0847af63d5c1e299f2c1a7d4b6e08f3a5c9d2e';
    const headSha = '9f2c1a7d4b6e08f3a5c9d2e1b0847af63d5c1e29';
    const paths: string[] = [];
    vi.mocked(undici.fetch).mockImplementation(async (url, init) => {
      expect(new Headers(init?.headers as HeadersInit).get('authorization')).toBe('Bearer synthetic-source-github-credential');
      const path = new URL(String(url)).pathname;
      paths.push(path);
      const body = path === `/repos/${repository}` ? GITHUB_REPOSITORY_RESPONSE
        : path === `/repos/${repository}/pulls/1284` ? { ...GITHUB_PULL_REQUEST_RESPONSE, changed_files: 1 }
          : path === `/repos/${repository}/pulls/1284/files` ? [{ ...githubChangedFile({ filename: 'current.ts', additions: 1, deletions: 1 }),
            patch: '@@ -1 +1 @@\n-old\n+new\n' }]
            : path.startsWith(`/repos/${repository}/compare/`) ? { base_commit: { sha: baseSha }, merge_base_commit: { sha: baseSha } }
              : undefined;
      if (!body) throw new Error(`Unexpected provider route: ${path}`);
      return new undici.Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: { connectedServices: { enabled: true } },
      capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } } })));
    runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir: home, controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.scm.backend.git'] } });
    const configured = createTriageSourceV1Fixture().configuredInstance;
    const configurationToken = encodeGithubTriageConfiguration({ v: 1, scope: { kind: 'repository', repositoryKey: repository } });
    if (configurationToken === null) throw new Error('Invalid configured-source fixture');
    const source = buildGithubPullRequestComparisonSourceV1({
      instance: { ...configured, instance: { source: { pluginId: service.pluginId, localId: 'github-forge' },
        sourceInstanceId: configured.instance.sourceInstanceId }, binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: recorded },
        localInstanceKey: 'github.com', configuration: { v: 1, token: configurationToken } },
      localRef: { kindId: 'pull-request', collisionScope: `github:${GITHUB_FIXTURE_REPOSITORY_ID}`, entryId: '1284' },
      routingToken: repository, revision: { baseSha, headSha },
    });
    if (!source) throw new Error('Expected source-owned comparison');
    const handlers = new Map<string, RpcHandler>();
    const machineAdmission = { actorAccountId: accountId, custodianAccountId: accountId, machineId,
      installationId: 'source-installation', role: 'manage' as const, encryptionMode: 'plain' as const };
    const installationKey = installationKeyPairFixture();
    const host = { token: hostToken, credentials: { ...credentials, token: hostToken },
      happyHomeDir: home, sessionId: reviewed ? sessionId : '', mode: 'plain', ctx: null,
      ...(reviewed ? { getCurrentSessionMetadata: () => ({ machineId, path: fixture.rootPath }) } : {}),
      serverId, serverIdentityId: serverId, serverHttpBaseUrl, runtimeActionMachineId: machineId, accountPluginActions: true,
      pluginActionExecutionOwner: 'current_process',
      invokeContributedAction: createCommittedContributedActionInvoker(),
      scmFilesystemAccessPolicy: { kind: 'restrictedRoots', roots: [fixture.rootPath] },
      externalActionMachineRequestPrivateKey: reviewed ? installationKey.secretKey : undefined,
      externalActionMachineInstallationId: machineAdmission.installationId,
      // The transport boundary delivers to the real registered receiving owner.
      machineActionDirectTargetTransport: { machineId, invoke: async (method, request, options) => {
        const handler = handlers.get(method);
        if (!handler) throw new Error(`Unregistered Machine method: ${method}`);
        return handler(request, { ...options?.rpcContext, signal: options?.signal ?? new AbortController().signal,
          localActionContext: options?.localActionContext, machineAdmission: options?.rpcContext?.machineAdmission ?? machineAdmission,
          ...(reviewed ? { authorization: { kind: 'session.write' as const, sessionId } } : {}),
          verifyMachineAdmissionCurrent: async () => true });
      } },
    } satisfies Parameters<typeof createCliActionExecutor>[0];
    const cli = createCliActionExecutor(host);
    const input = { cwd: fixture.rootPath, source };
    const target = { kind: 'machine' as const, machineId, project: { machineId, directory: fixture.rootPath } };
    registerScmHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, fixture.rootPath,
      { machineId, actionExecutor: cli, accessPolicy: { kind: 'restrictedRoots', roots: [fixture.rootPath] } });
    if (reviewed) {
      await ensureCliActionPolicySettings(credentials, serverHttpBaseUrl);
      const snapshot = getActiveAccountSettingsSnapshot();
      if (!snapshot) throw new Error('Expected the admitted requester snapshot');
      // Home admission and its retained credential are supplied at the transport
      // boundary. Dispatch and the source comparison use the production owners.
      const reviewAction = { pluginId: 'happier.triage', localId: 'sessions/start-pull-request-review-v1' };
      const requestId = 'admitted-review-start';
      const sessionCaller = { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 };
      const sessionActionOrigin = { v: 1 as const, caller: sessionCaller, sourceTurnId: 'review-turn',
        callerPermissionMode: null, requestId };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({
        v: 1, token: requestId, binding: {
          accountId: ingress === 'foreign-account' ? 'different-person' : accountId,
          custodianAccountId: hostAccountId, serverIdentityId: ingress === 'changed-home' ? 'previous-home' : serverId,
          machineId, installationId: 'source-installation', admittedMachineRole: 'manage',
          authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain',
          actionId: 'action.invoke', requestId, requestEnvelopeDigest: 'a'.repeat(43), target,
          ...(asks && agent ? { sessionActionOrigin,
            sessionActionSource: { machineId, installationId: machineAdmission.installationId } } : {}),
        },
      });
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({
        credentials, snapshot, serverHttpBaseUrl, isCurrent: async () => true,
      });
      Object.defineProperty(authorization, 'requesterAccountProjection', { value: {
        [requesterActionContext]: { authorization, credentials, serverHttpBaseUrl, savedSecretOperationContext,
          accountSettingsContext: { ...snapshot, whenRefreshed: null },
          accountEncryptionCurrentness: createAccountEncryptionCurrentnessFixture() },
      } });
      // The admitted requester always carries its Home reader; a reviewed child keeps the original admission through it.
      Object.defineProperty(authorization, 'requesterHttpProjection', { value: {
        accountId: authorization.binding.accountId, serverId, serverIdentityId: serverId, serverHttpBaseUrl,
        isCurrent: async () => true, createRequestHeaders: async () => ({ Authorization: `Bearer ${token}` }),
      } });
      const parent = { actionId: 'action.invoke', input: { action: reviewAction, input: {} } };
      const actionCaller = agent
        ? sessionCaller
        : { kind: 'plugin' as const, pluginId: reviewAction.pluginId, contributionLocalId: reviewAction.localId };
      const context = {
        surface: 'plugin' as const, authority: 'account_automation' as const, actionRequestId: requestId,
        serverId, serverIdentityId: serverId,
        runtimeAccountId: authorization.binding.accountId, externalActionTarget: target,
        actionCaller,
        defaultSessionId: sessionId,
        machineAdmission: { ...machineAdmission, custodianAccountId: hostAccountId },
        verifyMachineAdmissionCurrent: async () => true,
        externalActionExecutionAuthorization: retainVerifiedExternalActionRequester({ authorization, isCurrent: async () => true }),
        signExternalActionApprovalInput: (({ authorization: signed, ...request }) => signExternalActionApprovalInputV1({
          ...request, authorizationToken: signed.token, privateKey: installationKey.secretKey,
        })) satisfies NonNullable<import('@happier-dev/protocol/actions/actionExecutor').ActionExecutorContext['signExternalActionApprovalInput']>,
      };
      if (asks) {
        const harness = createCliActionExecutorHarness(host);
        const result = await executeAccountPluginAction({ host, deps: harness.deps, resolveContext: harness.resolveContext,
          actionId: ACTION_INVOKE_ACTION_ID_V1, input: source.locator.sourceAction,
          context: { ...context, surface: agent ? 'agent' : 'ui',
            actionCaller: agent ? sessionCaller : { kind: 'host' },
            ...(agent ? { callerPermissionMode: null,
              sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: sessionActionOrigin.sourceTurnId, via: 'action' } } : {}),
          },
        });
        expect(approvalBearer === `Bearer ${token}` ? 'requester' : approvalBearer ? 'custodian' : 'missing',
          JSON.stringify(result)).toBe('requester');
        expect(paths).toEqual([]);
        if (!approvalId) throw new Error('Expected the requester approval');
        const approval = { artifactId: approvalId };
        const decision = { ...approval, decision: 'approve' as const };
        const person = { surface: 'ui' as const, authority: 'present_user' as const, serverId, serverIdentityId: serverId };
        const unrelatedToken = `e30.${Buffer.from(JSON.stringify({ sub: 'unrelated-account' })).toString('base64url')}.signature`;
        const unrelated = createCliActionExecutor({ ...host, token: unrelatedToken, credentials: { ...credentials, token: unrelatedToken } });
        for (const other of [cli, unrelated]) {
          expect(await other.execute('approval.request.get', approval, person)).toMatchObject({ ok: false, errorCode: 'approval_not_found' });
          expect(await other.execute('approval.request.decide', decision, person)).toMatchObject({ ok: false, errorCode: 'approval_not_found' });
        }
        expect(paths).toEqual([]);
        const guest = createCliActionExecutor({ ...host, token, credentials,
          // The fixture supplies the Home's re-admission of the original root.
          // The installing Machine's proof over the stored Action remains real.
          prepareApprovalExecutionAuthorization: async ({ authorization: original }) =>
            original.token === authorization.token ? { authorization: context.externalActionExecutionAuthorization,
              signExternalActionApprovalInput: context.signExternalActionApprovalInput } : null,
          isApprovalExecutionOriginCurrent: async ({ origin, request }) => origin.accountId === accountId
            && origin.target !== undefined && verifyExternalActionApprovalInputV1({
              authorizationToken: authorization.token, actionId: request.actionId, input: request.actionArgs,
              target: origin.target, publicKey: installationKey.publicKey, signature: origin.externalActionInputSignature ?? '',
            }),
        });
        const opened = await guest.execute('approval.request.get', approval, person);
        expect(opened).toMatchObject({ ok: true, result: { request: {
          status: 'open', executionOriginV1: { accountId, caller: agent ? sessionCaller : { kind: 'host' } },
        } } });
        const content = decodePlainArtifactStoredContent(artifacts.read(approvalId)!.body);
        if (!content || typeof content !== 'object' || !('body' in content) || typeof content.body !== 'string') {
          throw new Error('Expected the stored requester approval');
        }
        const request = ApprovalRequestV2Schema.parse(JSON.parse(content.body));
        expect(request.executionOriginV1?.externalActionExecutionAuthorization?.binding)
          .toMatchObject({ accountId, custodianAccountId: hostAccountId });
        const createsBeforeRefusal = approvalCreateAttempts;
        await expect(harness.deps.approvalsCreate!({
          request, serverId, context: { ...context, externalActionExecutionAuthorization: { ...authorization } },
        })).rejects.toMatchObject({ errorCode: 'approvals_not_supported', effectAttempted: false,
          failureCause: { nativeErrorReason: 'requester_sign_in_required' } });
        expect(approvalCreateAttempts).toBe(createsBeforeRefusal);
        const settled = await guest.execute('approval.request.decide', decision, person);
        expect(settled, JSON.stringify(settled)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
        await guest.execute('approval.request.decide', decision, person);
        expect(paths.filter(path => path.endsWith('/files'))).toHaveLength(1);
        return;
      }
      const result = await invokeHostReviewedChildV1({
        parent,
        context,
        child: { role: 'actions.execute', action: 'scm.diffSummary.capture', input: { ...input, sessionId } },
        admittedReview: { role: 'actions.execute', action: 'scm.diffSummary.capture', surface: 'plugin' },
        execute: (childInput, context, actionId) => cli.execute(actionId, childInput, context),
      });
      if (ingress === 'review' || ingress === 'agent-review') {
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { success: true, comparison: {
          freshness: 'current', inventory: { state: 'complete',
            files: [expect.objectContaining({ path: 'current.ts' })], reasons: [] },
        } } });
        expect(credentialReads).toContain('requester');
        expect(credentialReads).not.toContain('other');
        expect(paths.filter(path => path.endsWith('/files'))).toHaveLength(1);
      } else {
        expect(result).toMatchObject({ ok: false, effectAttempted: false, details: {
          authorizationRefusalReason: ingress === 'foreign-account' ? 'requester_account_custody_mismatch' : 'dependency_home_identity_mismatch',
        } });
        expect(credentialReads).toEqual([]);
        expect(paths).toEqual([]);
      }
      return;
    }
    // Files uses the authenticated Machine RPC ingress, whose surface is rpc,
    // rather than the person's own CLI command exercised by the original regression.
    const result = ingress === 'cli'
      ? await cli.execute('scm.diffSummary.capture', input, {
          surface: 'cli', authority: 'present_user', serverId: configuration.activeServerId, externalActionTarget: target,
        })
      : await handlers.get('scm.diffSummary.capture')!(createTargetedActionRpcRequestV1(input, target), {
          signal: new AbortController().signal,
          machineAdmission: { actorAccountId: guestRpc ? 'guest-account' : accountId, custodianAccountId: accountId, machineId,
            installationId: 'source-installation', role: ingress === 'guest-use-rpc' ? 'use' : 'manage', encryptionMode: 'plain' },
          verifyMachineAdmissionCurrent: async () => true,
          transportRequestId: 'rpc-source-comparison',
        });
    if (guestRpc) {
      // The guest has no connection of its own; the installed owner's connection never serves it.
      expect(result, JSON.stringify(result)).toMatchObject({ success: false });
      expect(credentialReads).not.toContain('requester');
      expect(paths).toEqual([]);
      return;
    }
    const capture = ingress === 'cli' && result && typeof result === 'object' && 'result' in result ? result.result : result;
    expect(capture, JSON.stringify(result)).toMatchObject({ success: true, comparison: {
      source, freshness: 'current', inventory: { state: 'complete', files: [expect.objectContaining({ path: 'current.ts',
        evidence: { state: 'available', unifiedDiff: expect.stringContaining('+new') } })], reasons: [] },
    } });
    expect(paths.filter(path => path.endsWith('/files'))).toHaveLength(1);
  } finally {
    await runtime?.dispose(); restore?.(); await app.close();
    vi.restoreAllMocks(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests();
    env.restore(); reloadConfiguration();
    await Promise.all([rm(home, { recursive: true, force: true }), rm(fixture.rootPath, { recursive: true, force: true })]);
  }
}, 120_000);
