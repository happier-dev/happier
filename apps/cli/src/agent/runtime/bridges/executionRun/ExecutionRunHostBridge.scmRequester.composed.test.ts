import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterAll, expect, it, vi } from 'vitest';
import { definePlugin, readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import { createFiniteExecutionRunHostRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { EXECUTION_RUN_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  ExternalActionExecutionAuthorizationV1Schema,
  externalActionTargetsEqualV1,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  decodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { AgentExecutionRunRuntimeContextV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { createTestGitScmBackendRegistry } from '@/scm/rpc/__tests__/testRpcHarness';
import { registerScmHandlers } from '@/rpc/handlers/scm';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { authorizeMachineRpcRequest } from '@/api/machine/machineRpcAuthorization';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { retainVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { reloadConfiguration } from '@/configuration';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { createCliMachineActionTransport } from '@/session/actions/cliActionDeps/machineTransport';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { resolveMachineRpcRoutePolicy } from '@happier-dev/protocol/machines/peer/mediation/rpc/routePolicyV1';
import { createExecutionRunRpcActionExecutor } from '@/rpc/handlers/executionRuns/dispatchExecutionRunRpcAction';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';
import { runWithRealGitScmRuntime } from '../../../../../../../packages/plugins/scm-git/src/testkit/scmRuntime.test-support';

const home = await vi.hoisted(async () => {
  const [{ mkdtemp }, { tmpdir }, { join }] = await Promise.all([
    import('node:fs/promises'), import('node:os'), import('node:path'),
  ]);
  const directory = await mkdtemp(join(tmpdir(), 'happier-scm-requester-home-'));
  const original = process.env.HAPPIER_HOME_DIR;
  process.env.HAPPIER_HOME_DIR = directory;
  return { directory, original };
});
const token = `e30.${Buffer.from(JSON.stringify({ sub: 'owner', tokenEpoch: 0,
  provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.fixture`;
// Physical persisted credentials are the runtime's own Account, never the child requester.
vi.mock('@/persistence', async importOriginal => ({
  ...await importOriginal<typeof import('@/persistence')>(),
  readStoredCredentials: async () => ({ token, encryption: null }),
}));
// The daemon's control route is another process; it prepares the home of a Run another Account asked for.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: async (input: { activationId?: string; connectedServices: unknown }) => ({ ok: true,
    result: { activationId: input.activationId ?? 'activation', env: {}, connectedServicesBindings: input.connectedServices } }),
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

afterAll(async () => {
  await pluginReloadController.shutdown();
  if (home.original === undefined) delete process.env.HAPPIER_HOME_DIR;
  else process.env.HAPPIER_HOME_DIR = home.original;
  reloadConfiguration();
  await rm(home.directory, { recursive: true, force: true });
});

it.each(['owner', 'guest', 'foreign-installation', 'root-owner', 'root-guest', 'root-foreign-installation',
  'root-stale', 'root-unverified', 'root-signed-transport', 'root-signed-foreign-installation'] as const)(
  'retains the admitted %s requester from a detached Run through SDK SCM and receiving RPC', async control => runWithRealGitScmRuntime(async () => {
    const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-scm-requester-' });
    const directory = await mkdtemp(join(tmpdir(), 'happier-scm-requester-fixture-'));
    await writeFile(join(repository.rootPath, repository.trackedPath), 'pending review change\n');
    const rootOnly = control.startsWith('root-');
    const signedTransport = control.startsWith('root-signed-');
    const signingKeys = installationKeyPairFixture();
    const guest = control.endsWith('guest');
    const foreign = control.endsWith('foreign-installation');
    const actorAccountId = guest ? 'guest' : 'owner';
    const machineAdmission = { actorAccountId, custodianAccountId: 'owner', machineId: 'machine',
      installationId: foreign ? 'foreign' : 'installation',
      role: 'manage' as const, encryptionMode: 'plain' as const };
    const verifiedActors: string[] = [];
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: request => authorizeMachineRpcRequest(request, {
        machineId: 'machine', resolveHomeServerIdentityId: async () => 'home',
        resolveCustodianAccountId: async () => 'owner', resolveInstallationId: () => 'installation',
        // Home's permission response is the external boundary. A guest has no
        // raw repository grant; it must never borrow the daemon owner's stamp.
        verifyMachineAdmission: async ({ context }) => { verifiedActors.push(context.actorAccountId); return context.actorAccountId === 'owner'; },
      }) });
    registerScmHandlers(rpc, repository.rootPath, { machineId: 'machine', registry: createTestGitScmBackendRegistry() });
    let response: unknown;
    let failure: unknown;
    const plugin = definePlugin({ id: 'test.scm-requester', version: '0.0.0', displayName: 'SCM requester boundary',
      entrypoints: { daemon: './daemon.mjs' }, agents: { reviewer: {
        declaration: { title: 'SCM requester', runtime: { kind: 'custom' }, primary: 'executionRuns',
          capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } } },
        factory: () => ({ executionRuns: { open: (request, context: AgentExecutionRunRuntimeContextV1) => {
          if (request.kind !== 'create') throw new Error('Expected a new finite Run');
          return createFiniteExecutionRunHostRuntime({ request, signal: context.signal,
            unsupportedSendDiagnostic: { code: 'fixture_single_shot', severity: 'error' },
            mapFailure: error => ({ code: 'fixture_execution_failed', severity: 'error', message: String(error) }),
            async execute({ signal }) {
              try {
                response = await context.services.actions.execute('scm.status.snapshot', { cwd: repository.rootPath,
                  includeWorktreeStatus: false }, { signal });
              } catch (error) { failure = error; throw error; }
              return { status: 'complete' };
            },
          });
        } } }),
      } } });
    const signedLookupTargets = vi.fn<(matchesAdmittedTarget: boolean) => void>();
    vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
      const path = new URL(String(url)).pathname;
      if (!signedTransport || path !== '/v1/machines/machine') throw new Error('Unexpected Home read');
      const headers = config?.headers;
      const encodedTarget = headers?.[EXTERNAL_ACTION_RESOLVED_TARGET_HEADER];
      const target = typeof encodedTarget === 'string' ? decodeExternalActionResolvedTargetV1(encodedTarget) : null;
      // Home verifies the signature over the carried target, then requires that
      // target to equal the admitted root target exactly.
      const signedByInstallation = target !== null && verifyExternalActionMachineRequestV1({
        authorizationToken: String(headers?.[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]),
        effectActionId: 'scm.status.snapshot',
        target,
        installationId: 'installation',
        requestId: 'scm-requester-root',
        method: 'GET',
        path,
        signature: String(headers?.[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]),
        publicKey: signingKeys.publicKey,
      });
      signedLookupTargets(signedByInstallation && target !== null
        && externalActionTargetsEqualV1(target, { kind: 'machine', machineId: 'machine' }));
      // Stop at the Home transport boundary. Other cases exercise the receiving
      // Machine and repository with the real local transport.
      throw new Error('End of signed Machine lookup fixture');
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      const availability = absentAccountPluginAvailabilityHttpResponse(String(url), body);
      if (availability) return availability;
      throw new Error(`Unexpected Home request: ${new URL(String(url)).pathname}`);
    });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
      happyHomeDir: home.directory,
      runtimeOptions: { resolveCurrentMachineId: () => 'machine',
        scopedActionRuntime: { credentials: { token, encryption: null }, actionsSettingsProvider: createActionSettingsProvider() },
        agentIsolation: {
          requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'home',
            hostAccountAgent: { accountId: 'owner', custodianAccountId: 'owner', machineId: 'machine', installationId: 'installation' } }),
          read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
        },
        ...(signedTransport ? { externalActionHomeBinding: { serverId: 'home', serverIdentityId: 'home',
          externalActionMachineRequestPrivateKey: signingKeys.secretKey, externalActionMachineInstallationId: 'installation' } }
          : { machineActionDirectTargetTransport: { machineId: 'machine', invoke: rpc.invokeLocal.bind(rpc) } }),
      }, plugins: [{ manifest: plugin.manifest, replaceExisting: true, files: { 'daemon.mjs': 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: plugin.activate }) }] });
    let bridge: ExecutionRunHostBridge | undefined;
    try {
      const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
      const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog();
      const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-original-root', binding: {
          accountId: actorAccountId, custodianAccountId: 'owner', authentication: { kind: 'account', tokenEpoch: 0 },
          accountEncryptionMode: 'plain', serverIdentityId: 'home', machineId: 'machine', installationId: machineAdmission.installationId,
          actionId: 'review.start', requestId: 'scm-requester-root', requestEnvelopeDigest: 'a'.repeat(43),
          target: { kind: 'machine', machineId: 'machine' },
        } });
      // Only original ingress can retain this proof. JSON-shaped root data is
      // deliberately not enough, and retirement must refuse the next child.
      const authorization = control === 'root-unverified' ? root : retainVerifiedExternalActionRequester({
        isCurrent: async () => control !== 'root-stale', authorization: root });
      const ingress: RpcHandlerContext = { signal: new AbortController().signal,
        ...(rootOnly ? { callerInputAuthorization: authorization, localActionContext: {
          authority: 'account_automation', externalActionExecutionAuthorization: authorization,
        } } : { machineAdmission }),
        verifyMachineAdmissionCurrent: async () => true, callerAuthority: rootOnly ? 'account_automation' : 'present_user' };
      bridge = new ExecutionRunHostBridge({ parentProvider: 'codex', cwd: repository.rootPath, machineId: 'machine',
        happyHomeDir: directory, runtimeAccountId: 'owner', resolveAccountSettings: async () => ({}),
        sendAcp: async () => {}, resolveExecutionRunProfileCatalog: () => ({ profileCatalog, engineRegistry }) });
      const requester = { serverId: 'home', accountId: actorAccountId, machineId: 'machine',
        installationId: machineAdmission.installationId };
      const started = await bridge.start({ sessionId: null, intent: 'agent',
        backendTarget: { kind: 'agent', identity: { pluginId: plugin.manifest.id, localId: 'reviewer' } },
        instructions: 'Read checkout facts', permissionMode: 'read_only', retentionPolicy: 'ephemeral',
        runClass: 'bounded', ioMode: 'request_response', requesterWorkAttributionV1: requester,
        projectLaunchContext: { ingress, isCurrent: () => true, resolveRuntime: async () => null },
      });
      await bridge.waitForTerminal(started.runId);
      if (signedTransport) {
        // The Home still sees the widened target for a root another installation admitted.
        expect(signedLookupTargets.mock.calls, JSON.stringify({ failure: String(failure), run: bridge.getPublic(started.runId) })).toEqual([[!foreign]]);
        expect(verifiedActors).toEqual([]);
      } else if (control === 'owner' || control === 'root-owner') {
        expect(response, JSON.stringify(bridge.getPublic(started.runId))).toMatchObject({ success: true,
          snapshot: { repo: { isRepo: true, rootPath: repository.rootPath } } });
        expect(verifiedActors).toEqual(rootOnly ? [] : ['owner']);
      } else {
        expect(response).toBeUndefined();
        expect(failure).toMatchObject({ code: control === 'root-unverified' ? 'not_authenticated' : 'RPC_FORBIDDEN' });
        expect(verifiedActors).toEqual(guest && !rootOnly ? ['guest'] : []);
        if (control === 'guest') {
          const requestId = readPluginErrorRequestIdV1(failure);
          expect(requestId).toEqual(expect.stringMatching(/\S/u));
          const executor = createExecutionRunRpcActionExecutor({ manager: bridge, context: { sessionId: null, cwd: repository.rootPath },
            isExecutionRunsEnabled: () => true, policy: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null,
              maxTurns: null, allowIoModes: new Set(['streaming', 'request_response']) } });
          await expect(executor.execute(EXECUTION_RUN_GET_ACTION_ID_V1, { sessionId: null, runId: started.runId }, {
            surface: 'rpc', authority: 'present_user', requesterWorkAttributionV1: requester,
          })).resolves.toMatchObject({ ok: true, result: { run: { status: 'failed', error: {
            code: 'RPC_FORBIDDEN', failureCause: { phase: 'dispatch', errorClass: 'RpcError', errorCode: 'RPC_FORBIDDEN', requestId },
          } } } });
        }
      }
    } finally {
      await bridge?.dispose(); await fixture.dispose(); vi.restoreAllMocks();
      await Promise.all([rm(repository.rootPath, { recursive: true, force: true }), rm(directory, { recursive: true, force: true })]);
    }
  }));

it.each(['owner', 'guest', 'foreign-installation'] as const)(
  'does not open a non-isolated local route with a retained %s root', async control => {
    const method = RPC_METHODS.CAPABILITIES_DESCRIBE;
    expect(resolveMachineRpcRoutePolicy(method).requesterExecutionIsolationRequired).not.toBe(true);
    let effects = 0;
    const rpc = new RpcHandlerManager({ scopePrefix: 'machine', encryptionMode: 'plain', logger: () => {},
      authorizeRequest: () => { throw new Error('This route has no requester isolation admission'); } });
    rpc.registerHandler(method, () => { effects++; return { ok: true }; });
    const authorization = retainVerifiedExternalActionRequester({ isCurrent: async () => true,
      authorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-original-root', binding: {
        accountId: control === 'guest' ? 'guest' : 'owner', custodianAccountId: 'owner',
        authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: 'plain', serverIdentityId: 'home',
        machineId: 'machine', installationId: control === 'foreign-installation' ? 'foreign' : 'installation',
        actionId: 'review.start', requestId: 'scm-requester-root', requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: 'machine' },
      } }) });
    const transport = createCliMachineActionTransport({ credentials: { token, encryption: null },
      serverId: 'home', serverIdentityId: 'home',
      machineActionDirectTargetTransport: { machineId: 'machine', invoke: rpc.invokeLocal.bind(rpc) } });
    await expect.soft(transport.callMachineAction({ machineId: 'machine', method, request: {},
      context: { authority: 'account_automation', externalActionExecutionAuthorization: authorization } }))
      .rejects.toMatchObject({ code: 'not_authenticated' });
    expect.soft(await authorizeMachineRpcRequest({ method: `machine:${RPC_METHODS.SCM_STATUS_SNAPSHOT}`, params: {},
      localActionContext: { authority: 'account_automation', externalActionExecutionAuthorization: authorization } }))
      .toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
    expect(effects).toBe(0);
  });
