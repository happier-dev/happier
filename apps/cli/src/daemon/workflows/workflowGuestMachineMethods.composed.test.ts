import type { AxiosRequestConfig } from 'axios';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol';
import { resolveApprovalSurface } from '@happier-dev/protocol/actions/actionApprovalSurface';
import { WORKFLOW_RUN_START_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { invokeHostReviewedChildV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { DEFAULT_MEMORY_SETTINGS } from '@happier-dev/protocol/memory/memorySettings';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { projectExternalActionRequesterHttpAuthorization } from '@/api/externalActionExecutionAuthorization';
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
  const leave = vi.fn(async () => { throw new Error('left this computer'); });
  vi.spyOn(machineRpc, 'callMachineRpc').mockImplementation(leave);
  vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(leave);
  return leave;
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

it("runs what a step of an API token's Workflow Run starts on this computer", async () => {
  const { child, fixture, localMethods } = await claimWorkflowRun(owner, 'manage', API_TOKEN_FULL_GRANT_V1);
  const throughHome = refuseTheNetwork();
  const made = await child('daemon.filesystem.createDirectory', { rootPath: fixture.directory, path: 'asked-for' });
  // As above: the answer of a computer without a running daemon shows that it was asked.
  expect.soft(made, JSON.stringify(made)).toMatchObject({ ok: false, errorCode: 'filesystem_action_owner_unavailable' });
  expect.soft(localMethods).toEqual([RPC_METHODS.DAEMON_FILESYSTEM_CREATE_DIRECTORY]);
  expect(throughHome).not.toHaveBeenCalled();
}, 60_000);

it.each<{ actionId: ActionId; input: (rootPath: string) => Record<string, string> }>([
  { actionId: 'daemon.filesystem.createDirectory', input: rootPath => ({ rootPath, path: 'not-made' }) },
  { actionId: 'machines.command.run', input: () => ({ command: 'mkdir not-made' }) },
  { actionId: 'workspace.files.search', input: rootPath => ({ rootPath, machineId: 'machine', query: 'anything' }) },
])("does not run $actionId on this computer for a step whose API token does not allow it", async ({ actionId, input }) => {
  const { child, fixture, localMethods } = await claimWorkflowRun(owner, 'manage', onlyActions('skills.found.list'), true);
  const throughHome = refuseTheNetwork();
  const answer = await child(actionId, input(fixture.directory));
  expect.soft(answer, JSON.stringify(answer)).toMatchObject({ ok: false });
  expect.soft(existsSync(join(fixture.directory, 'not-made'))).toBe(false);
  expect.soft(localMethods).toEqual([]);
  // The start allowed the child, so only this computer's own entrance held it.
  expect(throughHome).toHaveBeenCalled();
}, 60_000);

const noRoles = { active: [] };
const noIsolation = { configuredSandboxes: {}, workKinds: { sessions: { kind: 'directly' }, botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } } };

/** The steps whose owner first admits the Run's requester, before it calls this computer. */
function computerSteps({ fixture, step }: Awaited<ReturnType<typeof claimWorkflowRun>>) {
  const target = { serverId: fixture.serverId, machineId: 'machine' };
  return {
    services: () => step('machines.services.list', target),
    watchService: () => step('machines.services.watch', { ...target, candidateId: 'some-service', expectedRevision: 'r1', lifecyclePurpose: 'development' }),
    scheduled: () => step('machines.scheduled.list', { ...target, pageSize: 1 }),
    setRoles: () => step('machines.roles.set', { ...target, expectedMetadataVersion: 0, expectedPolicy: noRoles, policy: noRoles }),
    setIsolation: () => step('machines.isolation.set', { ...target, expectedMetadataVersion: 0, expectedPolicy: noIsolation, policy: noIsolation }),
  };
}

it.each([
  { who: 'an API token that allows it', grant: API_TOKEN_FULL_GRANT_V1 },
  { who: 'the signed-in person', grant: undefined },
])("asks this computer for its services and scheduled jobs, and sets its roles and isolation, in a Workflow Run of $who", async ({ grant }) => {
  const run = await claimWorkflowRun(owner, 'manage', grant);
  const throughHome = refuseTheNetwork();
  const steps = computerSteps(run);
  const scheduled = await steps.scheduled();
  expect.soft(scheduled, JSON.stringify(scheduled)).toMatchObject({ ok: true, result: { kind: 'snapshot' } });
  // No plugins run here, so the service owner answers that it has nothing to read. That answer shows that it was asked.
  const services = await steps.services();
  expect.soft(services, JSON.stringify(services)).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
  await steps.setRoles();
  await steps.setIsolation();
  expect.soft(run.localServices).toEqual(['machines.services.list']);
  expect.soft(run.localMethods).toEqual([RPC_METHODS.MACHINES_SCHEDULED_LIST, RPC_METHODS.MACHINES_ROLES_SET, RPC_METHODS.MACHINES_ISOLATION_SET]);
  expect(throughHome).not.toHaveBeenCalled();
}, 60_000);

it('asks this computer for none of them in a Workflow Run whose API token does not allow the Action', async () => {
  const run = await claimWorkflowRun(owner, 'manage', onlyActions('skills.found.list'));
  refuseTheNetwork();
  for (const [name, call] of Object.entries(computerSteps(run))) {
    const answer = await call();
    expect.soft(answer, `${name} ${JSON.stringify(answer)}`).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
  }
  expect(run.localServices).toEqual([]);
  expect(run.localMethods).toEqual([]);
}, 60_000);

it.each([
  { who: "a guest's API token", grant: API_TOKEN_FULL_GRANT_V1 },
  { who: 'the signed-in guest', grant: undefined },
])('lets $who only look at the services of a computer they may use', async ({ grant }) => {
  const run = await claimWorkflowRun('member', 'use', grant);
  refuseTheNetwork();
  const steps = computerSteps(run);
  const services = await steps.services();
  expect.soft(services, JSON.stringify(services)).toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
  expect.soft(run.serviceRequesters).toEqual(['member']);
  for (const [name, call, errorCode] of [['watch', steps.watchService, 'access_denied'], ['scheduled', steps.scheduled, 'custodian_only'],
    ['roles', steps.setRoles, 'access_denied'], ['isolation', steps.setIsolation, 'access_denied']] as const) {
    const answer = await call();
    expect.soft(answer, `${name} ${JSON.stringify(answer)}`).toMatchObject({ ok: false, errorCode });
  }
  expect(run.localServices).toEqual(['machines.services.list']);
  expect(run.localMethods).toEqual([]);
}, 60_000);

async function claimWorkflowRun(accountId: string, role: 'use' | 'manage', grant?: ApiTokenGrantV1, startsInFolder = false) {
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
  const localServices: string[] = [];
  const serviceRequesters: (string | null)[] = [];
  const claim = createWorkflowRunMachineTransport({
    runId: 'run-1', credentials, isCurrent: async () => true, requesterWorkAttributionV1: attribution,
    machineAdmission: { actorAccountId: accountId, custodianAccountId: owner, machineId: 'machine', installationId, role, encryptionMode: 'plain' },
    boundary: { serverId: fixture.serverId, serverHttpBaseUrl: fixture.serverHttpBaseUrl, happyHomeDir: fixture.directory,
      getObservedServerIdentityId: () => fixture.homeServerIdentityId },
    transport: { machineId: 'machine',
      invoke: (method, request, options) => {
        localMethods.push(method);
        return fixture.machine.invokeLocalMachineAction(method, request, options);
      },
      machineServiceAction: request => {
        localServices.push(request.actionId);
        serviceRequesters.push(request.requesterAccountId);
        return fixture.machine.executeMachineServiceAction(request);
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
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine',
        ...(startsInFolder ? { project: { machineId: 'machine', directory: fixture.directory } } : {}) }, admittedMachineRole: role } }) }
    : { principal: { kind: 'host' as const }, admittedPermissionCeiling: 'read-only' as const };
  const stepContext = () => ({ ...buildWorkflowActionContext({ runId: 'run-1', authorization, workspace: { machineId: 'machine' } }, attribution),
    ...requester, runtimeAccountId: accountId, serverId: fixture.serverId, actionRequestId: 'run-1/step/0', bypassApprovals: true });
  const step = (actionId: ActionId, input: Readonly<Record<string, unknown>> = grant ? {} : { machineId: 'machine' }) =>
    executor.execute(actionId, input, stepContext());
  /** What a step of a signed start goes on to start: its real issuer hands on a copy of that start. */
  const child = async (actionId: ActionId, input: JsonValue) => {
    const context = stepContext();
    const start = context.externalActionExecutionAuthorization;
    const root = start && await projectExternalActionRequesterHttpAuthorization({ authorization: start, rootAdmitted: true,
      serverId: fixture.serverId, serverIdentityId: fixture.homeServerIdentityId, serverHttpBaseUrl: fixture.serverHttpBaseUrl,
      target: start.binding.target, installationId, privateKey: fixture.installation.privateKey });
    const surface = resolveApprovalSurface(context);
    if (!root || surface.kind === 'ambiguous') throw new Error('The Run has no signed start.');
    return await invokeHostReviewedChildV1({
      parent: { actionId: WORKFLOW_RUN_START_ACTION_ID_V1, input: {} }, child: { action: actionId, role: 'run-1/step/0', input },
      context: { ...context, externalActionExecutionAuthorization: root },
      admittedReview: { action: actionId, role: 'run-1/step/0', surface: surface.surface },
      execute: (childInput, childContext) => executor.execute(actionId, childInput, childContext),
    });
  };
  return { child, fixture, localMethods, localServices, serviceRequesters, step };
}
