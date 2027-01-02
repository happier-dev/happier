import type { AxiosRequestConfig } from 'axios';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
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
  expect(await step('machines.capabilities.install', { machineId: 'machine', capabilityId: 'dep.gh', method: 'install' })).toMatchObject({
    ok: true, result: { supported: false, reason: 'error' } });
  expect(await step('machines.agents.uninstall', { machineId: 'machine', agentId: 'missing-agent' })).toMatchObject({ ok: false, errorCode: 'install_unavailable' });
  expect(throughHome.mock.calls.map(([call]) => call.method)).toEqual([RPC_METHODS.DAEMON_AGENTS_INSTALL_START]);
  expect(localMethods).toEqual([RPC_METHODS.CAPABILITIES_INVOKE]);
  expect(installOrUpgrade).not.toHaveBeenCalled();
}, 60_000);

const onlyActions = (...ids: ActionId[]): ApiTokenGrantV1 => ({ ...API_TOKEN_FULL_GRANT_V1,
  actions: { families: [], ids: [WORKFLOW_RUN_START_ACTION_ID_V1, ...ids] } });

/** A step that leaves this computer gets no answer here, so only what the Run itself may do here can succeed. */
function refuseTheNetwork() {
  return vi.spyOn(machineRpc, 'callMachineRpc').mockRejectedValue(new Error('left this computer'));
}

it('asks this computer for a step of a Workflow Run whose API token allows the Action here', async () => {
  const { fixture, localMethods, step } = await claimWorkflowRun(owner, 'manage', API_TOKEN_FULL_GRANT_V1);
  const throughHome = refuseTheNetwork();
  const made = await step('daemon.filesystem.createDirectory', { rootPath: fixture.directory, path: 'asked-for' });
  // No daemon runs here that could make the folder, so this computer says so. That answer shows that it was asked.
  expect.soft(made, JSON.stringify(made)).toMatchObject({ ok: false, errorCode: 'filesystem_action_owner_unavailable' });
  expect.soft(localMethods).toEqual([RPC_METHODS.DAEMON_FILESYSTEM_CREATE_DIRECTORY]);
  expect(throughHome).not.toHaveBeenCalled();
}, 60_000);

it.each([
  { what: 'does not allow the Action', grant: onlyActions('skills.found.list') },
  { what: 'allows another computer only', grant: { ...API_TOKEN_FULL_GRANT_V1, targets: { machines: ['another-machine'], sessions: [] } } },
] satisfies { what: string; grant: ApiTokenGrantV1 }[])('runs nothing here in a Workflow Run whose API token $what', async ({ grant }) => {
  const { fixture, localMethods, step } = await claimWorkflowRun(owner, 'manage', grant);
  refuseTheNetwork();
  const made = await step('daemon.filesystem.createDirectory', { rootPath: fixture.directory, path: 'not-made' });
  expect(made, JSON.stringify(made)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
  expect(existsSync(join(fixture.directory, 'not-made'))).toBe(false);
  expect(localMethods).toEqual([]);
}, 60_000);

it('runs a step for another computer not on this one', async () => {
  const { localMethods, step } = await claimWorkflowRun(owner, 'manage', API_TOKEN_FULL_GRANT_V1);
  refuseTheNetwork();
  expect(await step('skills.found.list', { machineId: 'another-machine' })).toMatchObject({ ok: false });
  expect(localMethods).toEqual([]);
}, 60_000);

it("holds a guest's API token to the guest's role on this computer", async () => {
  const { fixture, localMethods, step } = await claimWorkflowRun('member', 'use', API_TOKEN_FULL_GRANT_V1);
  const throughHome = refuseTheNetwork();
  // A guest may look for Skills here. Only whether this computer was asked counts: the list needs a running daemon.
  await step('skills.found.list', { machineId: 'machine' });
  const installed = await step('skills.machine.install', { machineId: 'machine', skillId: 'some-skill' });
  expect.soft(installed, JSON.stringify(installed)).toMatchObject({ ok: false, errorCode: 'access_denied' });
  const cancelled = await step('scm.diffSummary.commitPlan.cancel', { cwd: fixture.directory, resultId: 'some-result', expectedRevision: 1 });
  expect.soft(cancelled, JSON.stringify(cancelled)).toMatchObject({ ok: false, errorCode: 'custodian_only' });
  expect.soft(localMethods).toEqual([RPC_METHODS.SKILLS_FOUND_LIST]);
  expect(throughHome).not.toHaveBeenCalled();
}, 60_000);

it("says that an Action needing the person's own signature can't run in an API token's Workflow Run", async () => {
  const { localMethods, step } = await claimWorkflowRun(owner, 'manage', API_TOKEN_FULL_GRANT_V1);
  const throughHome = refuseTheNetwork();
  const inspected = await step('machines.security.inspect', { machineId: 'machine' });
  expect.soft(inspected, JSON.stringify(inspected)).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
    error: 'This Run needs your own sign-in.' });
  expect(localMethods).toEqual([]);
  expect(throughHome).not.toHaveBeenCalled();
}, 60_000);

async function claimWorkflowRun(accountId: string, role: 'use' | 'manage', grant?: ApiTokenGrantV1) {
  const token = signIn(accountId);
  const fixture = await createInstalledFilesystemMachineFixture({
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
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
    externalActionMachineRequestPrivateKey: fixture.installation.privateKey, externalActionMachineInstallationId: installationId,
    serverIdentityId: fixture.homeServerIdentityId,
    actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
  onTestFinished(() => claim.dispose());
  const requester = await claim.resolveActionRequesterContext();
  expect(requester).not.toBeNull();
  const pat = { accountId, principalId: accountId, credentialId: '0f4f4f0e-3c1f-4a5e-9a53-5d0f4f1f2a11' };
  // What the Home signed at the Run's start and the Run keeps.
  const authorization = grant ? { principal: { kind: 'api' as const, ...pat }, admittedPermissionCeiling: 'yolo' as const,
    externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-start', binding: {
      ...pat, grant, custodianAccountId: owner, serverIdentityId: fixture.homeServerIdentityId, machineId: 'machine', installationId,
      accountEncryptionMode: 'plain', actionId: WORKFLOW_RUN_START_ACTION_ID_V1, requestId: 'signed-start',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' }, admittedMachineRole: role } }) }
    : { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'read-only' as const };
  const step = (actionId: ActionId, input: Readonly<Record<string, unknown>> = grant ? {} : { machineId: 'machine' }) => executor.execute(actionId, input, {
    ...buildWorkflowActionContext({ runId: 'run-1', authorization, workspace: { machineId: 'machine' } }, attribution),
    ...requester, runtimeAccountId: accountId, serverId: fixture.serverId, actionRequestId: 'run-1/step/0', bypassApprovals: true });
  return { fixture, localMethods, step };
}
