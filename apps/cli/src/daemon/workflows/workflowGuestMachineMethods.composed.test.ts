import type { AxiosRequestConfig } from 'axios';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DEFAULT_MEMORY_SETTINGS } from '@happier-dev/protocol/memory/memorySettings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { registerMachineMemoryRpcHandlers } from '@/api/machine/rpcHandlers.memory';
import type { MemoryWorkerHandle } from '@/daemon/memory/memoryWorker';
import { createInstalledFilesystemMachineFixture } from '@/daemon/testkit/installedFilesystemMachineFixture';
import * as installables from '@/packagedRuntime/installables/registry';
import type { RuntimeInstallableAdapter } from '@/packagedRuntime/installables/registry';
import { createCliActionExecutor } from '@/session/actions/createCliActionExecutor';
import * as machineRpc from '@/session/transport/rpc/machineRpc';
import { buildWorkflowActionContext } from './workflowActionContext';
import { createWorkflowRunMachineTransport } from './workflowMachineTransport';

afterEach(() => { vi.restoreAllMocks(); });

const owner = 'requester';
const signIn = (sub: string) => `e30.${Buffer.from(JSON.stringify({ sub, tokenEpoch: 1,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;

// The Home's HTTP is the boundary. The Action executor, the claimed Run's transport and the receiving Machine are real.
it.each([
  { who: 'a guest who may only use it', accountId: 'member', role: 'use', settings: 'custodian_only', stop: 'access_denied' },
  { who: 'a guest who may manage it', accountId: 'member', role: 'manage', settings: 'custodian_only', stop: 'runs' },
  { who: 'its owner', accountId: owner, role: 'manage', settings: 'runs', stop: 'runs' },
] as const)('holds a Workflow step on this computer to what the Home allows $who', async ({ accountId, role, settings, stop }) => {
  const { step } = await claimWorkflowRun(accountId, role);
  expect(await step('search.settings.get')).toMatchObject(settings === 'runs'
    ? { ok: true, result: { enabled: DEFAULT_MEMORY_SETTINGS.enabled } } : { ok: false, errorCode: settings });
  expect(await step('machines.daemon.stop')).toMatchObject(stop === 'runs'
    ? { ok: true, result: { message: expect.any(String) } } : { ok: false, errorCode: stop });
}, 60_000);

it('refuses a guest who may only use this computer a Workflow step that installs or removes software here', async () => {
  // The installer downloads and unpacks a program, so it only records that it was asked.
  const installOrUpgrade = vi.fn(async () => ({ ok: true as const, logPath: null }));
  vi.spyOn(installables, 'getRuntimeInstallableAdapter').mockResolvedValue({ installOrUpgrade } as Partial<RuntimeInstallableAdapter> as RuntimeInstallableAdapter);
  const { fixture, localMethods, step } = await claimWorkflowRun('member', 'use');
  // The network to the Home. It hands the call to the receiving Machine with the guest's admitted role.
  const throughHome = vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(({ method, request }) =>
    fixture.invoke(method, request, { actorAccountId: 'member', role: 'use', callerAuthority: 'account_automation' }));
  expect(await step('machines.capabilities.install', { capabilityId: 'dep.gh', method: 'install' })).toMatchObject({
    ok: true, result: { supported: false, reason: 'error' } });
  expect(await step('machines.agents.uninstall', { agentId: 'missing-agent' })).toMatchObject({ ok: false, errorCode: 'install_unavailable' });
  expect(throughHome.mock.calls.map(([call]) => call.method)).toEqual([RPC_METHODS.DAEMON_AGENTS_INSTALL_START]);
  expect(localMethods).toEqual([RPC_METHODS.CAPABILITIES_INVOKE]);
  expect(installOrUpgrade).not.toHaveBeenCalled();
}, 60_000);

async function claimWorkflowRun(accountId: string, role: 'use' | 'manage') {
  const token = signIn(accountId);
  const fixture = await createInstalledFilesystemMachineFixture({
    readAdditionalHttpResponse: async (url: string, request: AxiosRequestConfig | undefined) => {
      if (request?.headers?.Authorization !== `Bearer ${token}`) return undefined;
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: accountId } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
      return url.endsWith('/v1/account/encryption/currentness') ? { status: 200, data: { mode: 'plain', version: 1,
        signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } } } : undefined;
    },
  });
  // Reading the saved Search settings needs nothing of the index worker but that it has started.
  const memoryWorker: Partial<MemoryWorkerHandle> = { waitForReady: async () => {} };
  registerMachineMemoryRpcHandlers({ rpcHandlerManager: fixture.rpcHandlerManager, memoryWorker: memoryWorker as MemoryWorkerHandle });
  const { installationId } = fixture.installation;
  const attribution = { serverId: fixture.serverId, accountId, machineId: 'machine', installationId };
  const credentials = { token, encryption: null };
  const localMethods: string[] = [];
  const claim = createWorkflowRunMachineTransport({
    runId: 'run-1', credentials, isCurrent: async () => true, requesterWorkAttributionV1: attribution,
    machineAdmission: { actorAccountId: accountId, custodianAccountId: owner, machineId: 'machine', installationId, role, encryptionMode: 'plain' },
    boundary: { serverId: fixture.serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl, happyHomeDir: fixture.directory,
      getObservedServerIdentityId: () => fixture.homeServerIdentityId },
    transport: { machineId: 'machine',
      invoke: (method, request, options) => {
        localMethods.push(method);
        return fixture.machine.invokeLocalMachineAction(method, request, options);
      } },
  });
  const executor = createCliActionExecutor({ token, credentials, sessionId: '', mode: 'plain', ctx: null,
    serverId: fixture.serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
    machineActionDirectTargetTransport: claim.transport,
    actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
  onTestFinished(() => claim.dispose());
  const requester = await claim.resolveActionRequesterContext();
  expect(requester).not.toBeNull();
  const step = (actionId: ActionId, input: Readonly<Record<string, unknown>> = {}) => executor.execute(actionId, { machineId: 'machine', ...input }, {
    ...buildWorkflowActionContext({ runId: 'run-1', authorization: { principal: { kind: 'host' },
      admittedPermissionCeiling: 'read-only' } }, attribution),
    ...requester, runtimeAccountId: accountId, serverId: fixture.serverId, actionRequestId: 'run-1/step/0', bypassApprovals: true });
  return { fixture, localMethods, step };
}
