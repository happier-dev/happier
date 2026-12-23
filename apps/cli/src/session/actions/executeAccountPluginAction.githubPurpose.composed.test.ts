import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, resolve } from 'node:path';
import fastify from 'fastify';
import * as undici from 'undici';
import { afterEach, expect, it, vi } from 'vitest';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountProfileV4Schema,
  sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DeploymentTargetLinkCreateIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_TARGET_LINK_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { registerAuthoredAccountActionRelease } from '@/plugins/runtime/accountPluginActions.testkit';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { PLUGIN_MANIFEST } from '../../../../../packages/plugins/scm-github/src/manifest';
import * as cloudflare from '../../../../../packages/plugins/deploy-cloudflare/src/index';
import { GITHUB_OVERVIEW_TARGET_ACTION_ID } from '../../../../../packages/plugins/scm-github/src/actions/overviewContracts';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE as service, GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts';
import { createCliActionExecutor } from './createCliActionExecutor';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { executeScmSourceReadForRequester, resolveScmHostingRefForHost } from '@/scm/hostingProviders/resolveRefForHost';
import { projectDeploymentFailure } from '@/deployments/deploymentFailure';
import { createRuntimeTargetForHost, prepareRuntimeTargetCreateForHost, resolveRuntimeTargetCreateInputForHost } from '@/deployments/runtimeTargetCreateForHost';
import { readDeploymentTargetV1 } from '@/deployments/targets/deploymentTargetCatalog';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { ActionOperationAcceptedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionOperationTerminalResultV1 } from '@happier-dev/protocol/actions/operations/v1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { stagePluginDaemonRuntime } from '@/plugins/authoring/bundleDaemonRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { reloadConfiguration } from '@/configuration';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { ensureCliActionPolicySettings } from './ensureCliActionPolicySettings';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN, startRequesterAccountMcpSession } from '@/agent/runtime/session/loop/requesterAccountMcpSession.composed.testkit';

// Only Home/provider HTTP and the gh executable boundary vary; runtime owners remain real.
vi.mock('undici', async importOriginal => {
  const runtime = await importOriginal<typeof import('undici')>();
  return { ...runtime, fetch: vi.fn(runtime.fetch) };
});
afterEach(() => { vi.mocked(undici.fetch).mockReset(); vi.unstubAllGlobals(); resetActiveAccountSettingsSnapshotForTests(); });

it.each(['unselected', 'selected', 'native custodian', 'native retained Session'] as const)(
  'runs Deploy source HEAD through the requester GitHub purpose (%s)', async scenario => {
  const selected = scenario === 'selected';
  const native = scenario.startsWith('native');
  const retained = scenario === 'native retained Session';
  const home = await mkdtemp(resolve(tmpdir(), 'requester-github-purpose-'));
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'PATH']);
  const app = fastify();
  const serverHttpBaseUrl = 'http://requester-github-purpose.test';
  const homeServerIdentityId = 'requester-github-home';
  const accountId = 'requester-github-purpose';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
  const action = { pluginId: service.pluginId, localId: GITHUB_OVERVIEW_TARGET_ACTION_ID };
  const recorded = { service, accountId: 'requester-github' };
  const revision = 'csr_0123456789ABCDEFGHJKMNPQRS';
  const authenticationModeId = normalizePluginManifestV2(PLUGIN_MANIFEST).contributes.connectedAccountDescriptors
    .find(descriptor => descriptor.id === service.localId)!.authentication.defaultModeId;
  const sentinel = 'synthetic-requester-github-credential';
  const sha = 'a'.repeat(40);
  const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'example/project' };
  await registerAuthoredAccountActionRelease(app, accountId, { primary: {
    manifest: PLUGIN_MANIFEST, projectRoot: resolve(import.meta.dirname, '../../../../../packages/plugins/scm-github'),
    entryPath: resolve(import.meta.dirname, '../../../../../packages/plugins/scm-github/src/accountRuntime.ts'),
    artifactId: 'github-account-runtime', activateExport: 'activate', manifestExport: null,
  } });
  app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
  app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1, settingsVersion: 1,
    signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
  app.get('/v2/account/settings', async () => ({ content: { t: 'plain', v: {} }, version: 1 }));
  app.get('/v1/account/entity-rows/connected-accounts/purposes', async request => {
    expect(request.headers.authorization === `Bearer ${token}`).toBe(true);
    return { status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1,
      bindings: selected ? [{ purpose: { consumer: action, purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE },
        target: { kind: 'account', account: recorded } }] : [] } } } };
  });
  app.get('/v4/connect/qualified/accounts', async request => {
    expect(request.headers.authorization === `Bearer ${token}`).toBe(true);
    return { service, accounts: [QualifiedConnectedAccountProfileV4Schema.parse({ ref: recorded, status: 'connected',
      authenticationModeId, revisionSemantics: 'revisioned', credentialRevision: revision,
      configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null, displayName: 'Requester GitHub', scopes: [] })] };
  });
  app.get('/v4/connect/qualified/credential', async request => {
    expect(request.headers.authorization === `Bearer ${token}`).toBe(true);
    expect(JSON.parse(new URL(request.url, serverHttpBaseUrl).searchParams.get('ref') ?? 'null')).toEqual(recorded);
    return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ref: recorded, authenticationModeId,
      revisionSemantics: 'revisioned', credentialRevision: revision, configurationRevision: null,
      content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'plain',
        payload: { v: 1, values: { token: sentinel } }, randomBytes: length => new Uint8Array(length) }), metadata: { scopes: [] } });
  });
  await app.ready();
  const restore = installAxiosFastifyAdapter({ app, origin: serverHttpBaseUrl });
  const providerPaths: string[] = [];
  vi.mocked(undici.fetch).mockImplementation(async (url, init) => {
    expect(new Headers(init?.headers as HeadersInit).get('authorization') === `Bearer ${sentinel}`).toBe(true);
    const path = new URL(String(url)).pathname;
    providerPaths.push(path);
    return new undici.Response(JSON.stringify(path.endsWith('/commits/main') ? { sha }
      : { full_name: 'example/project', default_branch: 'main', id: 702, owner: { id: 301 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ features: { connectedServices: { enabled: true } },
    capabilities: { connectedServices: { qualifiedAccounts: { protocolVersion: 4 } } } })));
  let runtime: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
  let retainedParent: Awaited<ReturnType<typeof startRequesterAccountMcpSession>> | undefined;
  try {
    env.patch({ HAPPIER_HOME_DIR: home });
    reloadConfiguration();
    const declaration = normalizePluginManifestV2(PLUGIN_MANIFEST);
    const files: Record<string, string | Uint8Array> = {
      ...Object.fromEntries(declaration.contributes.resources.flatMap(resource =>
        'path' in resource && typeof resource.path === 'string' ? [[resource.path, '{}']] : [])),
      [declaration.entrypoints!.daemon!]: 'exports.activate = () => {};',
    };
    const nativeCommandTrace = resolve(home, 'gh-calls');
    if (native) {
      // Compile the actual daemon activation and native credential runtime through
      // the existing author owner; the admitted registry loads these physical bytes.
      const stagedRoot = resolve(home, 'github-daemon');
      await mkdir(stagedRoot);
      const staged = await stagePluginDaemonRuntime({
        sourceRootPath: resolve(import.meta.dirname, '../../../../../packages/plugins/scm-github'),
        sourceEntryPath: resolve(import.meta.dirname, '../../../../../packages/plugins/scm-github/src/index.ts'),
        stagedRootPath: stagedRoot, daemonEntrypoint: declaration.entrypoints!.daemon!,
      });
      for (const path of staged.outputRelativePaths) files[path] = await readFile(resolve(stagedRoot, path));
      files['package.json'] = JSON.stringify({ type: 'module' });
      const executableDirectory = resolve(home, 'bin');
      await writeExecutableShim({ dir: executableDirectory, fileName: process.platform === 'win32' ? 'gh.cmd' : 'gh',
        contents: process.platform === 'win32'
          ? `@echo off\r\necho %*>>"${nativeCommandTrace}"\r\necho ${sentinel}\r\n`
          : `#!/bin/sh\nprintf '%s\\n' "$*" >> '${nativeCommandTrace}'\nprintf '%s\\n' '${sentinel}'\n`,
      });
      env.patch({ PATH: `${executableDirectory}${delimiter}${process.env.PATH ?? ''}` });
    }
    runtime = await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: home, controller: pluginReloadController,
      plugins: [{ manifest: declaration, files }, ...(retained ? [REQUESTER_ACCOUNT_MCP_AGENT_PLUGIN, {
        manifest: cloudflare.manifest,
        files: { [cloudflare.manifest.entrypoints!.daemon!]: 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: cloudflare.activate }),
      }] : [])], coldStart: true });
    const admittedRuntime = runtime;
    await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => ensureCliActionPolicySettings(credentials, serverHttpBaseUrl));
    const snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('Expected requester policy admission');
    // One physical native runtime serves the admitted custodian and both refusals.
    for (const admission of retained ? ['custodian'] as const : native ? ['custodian', 'foreign', 'unadmitted'] as const : ['unadmitted'] as const) {
      const succeeds = selected || admission === 'custodian';
      providerPaths.length = 0;
      await rm(nativeCommandTrace, { force: true });
      const savedSecretOperationContext = createInvocationSavedSecretOperationContextV1({ credentials, snapshot,
        serverHttpBaseUrl, isCurrent: async () => true,
        ...(admission === 'custodian' || admission === 'foreign' ? { machineAdmission: {
          actorAccountId: accountId, custodianAccountId: admission === 'custodian' ? accountId : 'another-custodian',
          role: 'manage' as const,
        } } : {}),
      });
      const cli = createCliActionExecutor({ token, credentials, happyHomeDir: home, sessionId: 'cli-global', mode: 'plain', ctx: null,
        serverId: homeServerIdentityId, serverHttpBaseUrl, runtimeActionMachineId: 'controller', savedSecretOperationContext });
      if (retained) retainedParent = await startRequesterAccountMcpSession({
        credentials, snapshot, serverId: homeServerIdentityId, homeServerIdentityId, serverHttpBaseUrl,
        accountId, machineId: 'controller', installationId: 'installation',
        sessionId: 'retained-github-source-session', happyHomeDir: home,
        pluginRuntimeRegistryLease: admittedRuntime.lease,
      });
      const result = await resolveScmHostingRefForHost({
        repository: { protocol: 'https', provider: { id: `${service.pluginId}/github`, kind: 'github',
          displayName: 'GitHub', baseUrl: repository.deployment },
          repository: { nameWithOwner: repository.repository, cloneUrl: 'https://github.com/example/project.git' } },
        ref: 'main', context: { surface: 'cli' },
        acquireRuntimeRegistryLease: () => admittedRuntime.controller.acquireRuntimeRegistry(),
        executeSourceReadAction: retainedParent?.executeSourceReadAction
          ?? ((sourceAction, input, context) => cli.execute('action.invoke', { action: sourceAction, input }, context)),
      }).then(headSha => ({ ok: true, result: headSha }), (error: unknown) => {
        if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string') throw error;
        return projectDeploymentFailure(error.code, error);
      });
      expect(result, JSON.stringify(result)).toMatchObject(succeeds
        ? { ok: true, result: sha }
        : { ok: false, errorCode: 'plugin_connected_account_native_unavailable',
          error: expect.stringContaining('Choose default connected account'),
          details: {
            remediation: { kind: 'selectAccount', service },
            details: { purpose: { consumer: action, purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE } },
          } });
      expect(providerPaths).toEqual(succeeds ? ['/repos/example/project', '/repos/example/project/commits/main'] : []);
      if (native) {
        const commandTrace = await readFile(nativeCommandTrace, 'utf8').catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
          throw error;
        });
        expect(commandTrace.trim().split(/\r?\n/u).filter(Boolean)).toEqual(
          succeeds ? ['auth token --hostname github.com'] : []);
      }
      expect(JSON.stringify(result)).not.toContain(sentinel);
      // A new Worker, then an existing Worker that only gains its reviewed Builds trigger.
      for (const existing of retainedParent ? [false, true] : []) {
        const session = retainedParent;
        if (!session) break;
        const cloudflareAccount = { service: { pluginId: cloudflare.manifest.id, localId: 'cloudflare' }, accountId: 'requester-cloudflare' };
        const source = { kind: 'plugin' as const, contribution: { pluginId: cloudflare.manifest.id, localId: 'workers' } };
        const request = DeploymentTargetLinkCreateIntentInputV1Schema.parse({
          serverId: homeServerIdentityId, environmentId: 'environment', expectedRevision: 1, requestKey: 'worker-git',
          targetId: 'workers', targetKind: 'cloudflare-workers', role: 'runtime', machines: [], source,
          providerCreate: { credentialRef: cloudflareAccount, credentialPrincipal: { kind: 'account', accountId,
            purpose: { consumer: { pluginId: cloudflare.manifest.id, localId: 'workers-create' }, purpose: 'deploy.manage' },
            target: { kind: 'account', account: cloudflareAccount } }, providerAccountId: 'workspace',
          providerEnvironment: { kind: 'native', selection: { kind: 'script', scriptName: 'worker',
            ...(existing ? { workerTag: 'worker-tag' } : {}) } },
          resourceName: 'worker', repository, productionBranch: 'main', sourceMethod: 'gitIntegration',
          ...(existing ? { existingResource: true, providerIdentity: { providerAccountId: 'workspace',
            providerResourceId: 'worker-tag', providerEnvironment: 'script:worker' } } : {}) },
        });
        const worker = readDeploymentTargetV1(source, admittedRuntime.registry.contributes.deploymentTargets);
        const placement = { kind: 'machine' as const, machineId: 'controller' };
        const envelope = { v: 1 as const, requestId: 'worker-git-request', target: placement, input: request };
        const authorization = (actor: string) => ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token, binding: {
          accountId: actor, custodianAccountId: 'installed-custodian', authentication: { kind: 'account', tokenEpoch: 1 },
          serverIdentityId: homeServerIdentityId, machineId: 'controller', installationId: 'installation',
          admittedMachineRole: 'manage', actionId: DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, requestId: envelope.requestId,
          target: placement, accountEncryptionMode: 'plain',
          requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        } });
        const prepare = (actor: string, admitted: boolean) => resolveRuntimeTargetCreateInputForHost(request, worker, {
          context: { surface: 'agent', runtimeAccountId: actor, externalActionTarget: placement,
            externalActionExecutionAuthorization: { ...authorization(actor), ...(admitted ? {
              requesterAccountExecutor: { execute: async (_actionId, call, readContext) => {
                const { action, input } = call as { action: { pluginId: string; localId: string }; input: unknown };
                return session.executeSourceReadAction(action, input, readContext!);
              } },
            } : {}) } },
          acquireRuntimeRegistryLease: () => admittedRuntime.controller.acquireRuntimeRegistry(),
          executeSourceReadAction: (action, input, context) => executeScmSourceReadForRequester(cli, action, input, context),
          async readRepository() {
            return { protocol: 'https', provider: { id: `${service.pluginId}/github`, kind: 'github', displayName: 'GitHub',
              baseUrl: repository.deployment }, repository: { nameWithOwner: repository.repository } };
          },
        });
        providerPaths.length = 0;
        await expect(prepare('unrelated-account', false)).rejects.toMatchObject({ code: 'scm_ref_credential_unavailable' });
        expect(providerPaths).toHaveLength(0);
        const plan = prepareRuntimeTargetCreateForHost(await prepare(accountId, true), worker);
        expect(providerPaths).toEqual(['/repos/example/project', '/repos/example/project/commits/main']);
        // The review names exactly what the write does: a new Worker, or one trigger on the named existing Worker.
        expect(plan.approvalPreview.summary).toBe(existing
          ? 'Add a build trigger to the existing worker from example/project on branch main. Pushes to the production branch deploy Production.'
          : 'Create service worker from example/project on branch main. Pushes to the production branch deploy Production.');
        expect('deploymentReview' in plan.approvalPreview).toBe(!existing);
        const fixtureBuildToken = crypto.randomUUID();
        const fixtureTrigger = crypto.randomUUID();
        const calls: string[] = [];
        const kit = await createPluginTestkit({ manifest: cloudflare.manifest, module: cloudflare, services: {
          http: createPluginHttpFixture({ async request(http) {
            const url = new URL(http.url);
            const path = url.pathname;
            calls.push(http.method === 'GET' && path.endsWith('/config_autofill') ? 'GET repository access' : (http.method ?? 'GET'));
            let result: unknown;
            if (path.endsWith('/builds/tokens')) result = [{ build_token_uuid: fixtureBuildToken }];
            if (path.endsWith('/config_autofill')) {
              expect(path).toBe('/client/v4/accounts/workspace/builds/repos/github/301/702/config_autofill');
              expect(url.searchParams.get('branch')).toBe('main');
              result = {};
            }
            if (path.endsWith('/connections')) {
              const body = JSON.parse(new TextDecoder().decode(http.body));
              expect({ repository: body.repo_id, owner: body.provider_account_id }).toEqual({ repository: '702', owner: '301' });
              result = { ...body, repo_connection_uuid: crypto.randomUUID() };
            }
            if (path.endsWith('/workers/workers')) result = { id: 'resource', name: 'worker' };
            if (path.endsWith('/workers/workers/worker-tag')) result = { id: 'worker-tag', name: 'worker' };
            if (path.endsWith('/workers/scripts')) result = [{ id: 'worker', tag: 'worker-tag' }];
            if (path.endsWith('/builds/triggers')) {
              const body = JSON.parse(new TextDecoder().decode(http.body));
              expect(body.build_token_uuid === fixtureBuildToken).toBe(true);
              result = { trigger_uuid: fixtureTrigger };
            }
            return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
              success: true, result, ...(path.endsWith('/builds/tokens') ? { result_info: { total_pages: 1 } } : {}),
            })) };
          } }),
        } });
        try {
          const context = { surface: 'agent' as const, runtimeAccountId: accountId, externalActionTarget: placement,
            externalActionExecutionAuthorization: authorization(accountId) };
          const port = createHostReviewedChildPortV1({ actionId: DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, input: request, context, plan,
            reviewAdmitted: true, async execute(envelope, childContext) {
              expect(childContext.externalActionExecutionAuthorization?.binding.accountId).toBe(accountId);
              expect(childContext.externalActionExecutionAuthorization?.binding.custodianAccountId).toBe('installed-custodian');
              const invocation = getActionSpec('action.invoke').inputSchema.parse(envelope);
              return { ok: true, result: await kit.invokeAction(invocation.action.localId, StrictJsonValueSchema.parse(invocation.input)) };
            } });
          const operations = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => accountId });
          const result = await operations.runActionOperation({ actionId: DEPLOYMENT_TARGET_LINK_ACTION_ID_V1, input: request,
            context: { ...context, actionRequestId: envelope.requestId, hostReviewedChild: port },
            async execute(context) {
              const result = await createRuntimeTargetForHost(request, context);
              return result.ok ? { ok: true, result: result.recovery } : result;
            },
          });
          if (!result.ok) throw new Error(result.errorCode);
          const accepted = ActionOperationAcceptedResultSchema.parse(result.result);
          const snapshot = await operations.runner.waitForTerminal({ accountId, machineId: placement.machineId }, accepted.operationId);
          if (!snapshot) throw new Error('Expected the requester-owned Create operation');
          const created = readActionOperationTerminalResultV1(snapshot);
          expect(created).toMatchObject({ ok: true, result: { provider: { preparedNative: { triggerUuid: fixtureTrigger },
            providerIdentity: { providerResourceId: existing ? 'worker-tag' : 'resource' } } } });
          // Only a Worker this write made may later be deleted as Happier-created.
          expect(created.ok && isRecord(created.result) && isRecord(created.result.provider)
            ? created.result.provider.providerResourceOrigin : null).toBe(existing ? undefined : 'created');
          expect(JSON.stringify(created).includes(fixtureBuildToken)).toBe(false);
          expect(calls.filter(call => call !== 'GET')).toEqual(existing
            ? ['GET repository access', 'PUT', 'POST'] : ['GET repository access', 'PUT', 'POST', 'POST']);
          expect(providerPaths).toHaveLength(2);
        } finally { await kit.dispose(); }
      }
    }
  } finally {
    try { await retainedParent?.stop(); await runtime?.dispose(); }
    finally { env.restore(); reloadConfiguration(); restore(); await app.close(); await rm(home, { recursive: true, force: true }); }
  }
}, 120_000);
