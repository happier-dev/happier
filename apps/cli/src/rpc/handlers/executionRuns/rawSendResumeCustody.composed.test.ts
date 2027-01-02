import { readOwnInstallationRecipient } from '@/daemon/externalActions/openInstalledControllerCodec';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import nacl from 'tweetnacl';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { ActionId } from '@happier-dev/protocol/actions';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { buildExecutionRunCallOptions } from '@happier-dev/protocol/actions/executor/executionRuns';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { ExecutionRunHostBridge } from '@/agent/runtime/bridges/executionRun/ExecutionRunHostBridge';
import { createTestExecutionRunHostRuntime } from '@/agent/runtime/bridges/executionRun/testkit/runtime';
import type { ExecutionRunState } from '@/agent/runtime/bridges/executionRun/executionRunTypes';
import { resolveExecutionRunPolicy } from '@/agent/executionRuns/policy/executionRunPolicy';
import { createExecutionRunAccountSettingsSnapshotResolver } from '@/api/machine/resolveExecutionRunAccountSettingsSnapshot';
import { reloadConfiguration } from '@/configuration';
import { bindClaimedWorkflowBootstrap } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { createProjectSessionRuntimeFixture } from '@/daemon/testkit/projectSessionRuntimeFixture';
import { prepareRequesterAccountActionContext, readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import type { ExecutionRunProjectLaunchContext } from '@/agent/runtime/registry/engineRegistryTypes';
import { retainExecutionRunState } from '@/daemon/executionRunRegistry';
import { encodeRequesterCredentials } from '@/persistence';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { buildWorkflowActionContext } from '@/daemon/workflows/workflowActionContext';
import { createWorkflowRunMachineTransport } from '@/daemon/workflows/workflowMachineTransport';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { buildActionExecutorContextForRpc } from '../_actionDispatchAdapter';
import { registerExecutionRunActionRpcHandlers } from './actionRpcRegistration';
import { createExecutionRunRpcActionExecutor } from './dispatchExecutionRunRpcAction';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';

beforeEach(() => { vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity); });

// COORD-PROVE-RAW-SEND-RESUME-CUSTODY-2-1125 (SEC-COORD-OPUS-1125D P1-1).
// Real: the Machine-scope execution-run executor, requester scoping, retained Run storage
// and recovery, the bridge's send/ensure/resume owners, and the production Account
// snapshot resolver apiMachine.ts installs (createExecutionRunAccountSettingsSnapshotResolver).
// Boundary: the Machine's stored-credential port (readCredentials) is a recording fake
// holding the custodian's sign-in, and runtime creation is observed then stopped (no
// provider process is spawned) so the test asserts on the objects handed to the launch.
describe('raw execution.run.send resume custody (guest on owner Machine, isolation off)', () => {
  let directory: string;
  let manager: ExecutionRunHostBridge;
  const custodianCredentials = { token: 'custodian-stored-token', encryption: null };
  let credentialReads = 0;
  let baseResolver: ReturnType<typeof createExecutionRunAccountSettingsSnapshotResolver>;
  let launches: Array<{ runId?: string; resolver: unknown; projectLaunchContext?: ExecutionRunProjectLaunchContext }>;
  const attribution = (accountId: string) => ({ serverId: 'home', accountId, machineId: 'machine', installationId: 'installation' });

  const retained = (runId: string, accountId: string, runClass: 'bounded' | 'long_lived'): ExecutionRunState => ({
    runId, callId: `${runId}-call`, sidechainId: `${runId}-sidechain`, sessionId: null,
    depth: 0, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, backendId: 'codex',
    instructions: `Private ${accountId} instructions`, permissionMode: 'read_only', retentionPolicy: 'resumable',
    runClass, ioMode: runClass === 'bounded' ? 'request_response' : 'streaming', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2,
    resumeHandle: { kind: 'provider_session.v1', backendTarget: readBackendTargetRefV2({ kind: 'builtInAgent', agentId: 'codex' }),
      providerSessionId: `${runId}-provider-session` },
    requesterWorkAttributionV1: attribution(accountId),
  });

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'happier-raw-send-resume-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    credentialReads = 0;
    launches = [];
    // The resolver apiMachine.ts:2396 installs; readCredentials is the Machine's stored sign-in (the custodian 'alice').
    baseResolver = createExecutionRunAccountSettingsSnapshotResolver({ machineId: 'machine', serverHttpBaseUrl: 'https://home.test',
      readCredentials: async () => { credentialReads++; return custodianCredentials; }, isOwnerCurrent: () => true,
      readHostAgentExecutionContext: async () => null, onSettings: () => {} });
    for (const runClass of ['bounded', 'long_lived'] as const) {
      await retainExecutionRunState(retained(`alice-${runClass}`, 'alice', runClass));
      // Not creatable today (Start is custodian_only at Home); the row the pending guest Start would retain.
      await retainExecutionRunState(retained(`bob-${runClass}`, 'bob', runClass));
    }
    manager = new ExecutionRunHostBridge({ parentProvider: 'daemon.executionRuns', cwd: directory, sendAcp: async () => {},
      runtimeAccountId: 'alice', machineId: 'machine', resolveAccountSettingsSnapshot: baseResolver });
    const bridge = manager as unknown as { createExecutionRunRuntime(opts: Record<string, unknown>): unknown };
    vi.spyOn(bridge, 'createExecutionRunRuntime').mockImplementation(opts => {
      launches.push({ runId: opts.runId as string | undefined, resolver: opts.resolveAccountSettingsSnapshot,
        projectLaunchContext: opts.projectLaunchContext as ExecutionRunProjectLaunchContext | undefined });
      throw new Error('launch boundary observed');
    });
  });

  afterEach(async () => {
    await manager?.dispose();
    await baseResolver?.dispose();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(directory, { recursive: true, force: true });
  });

  // Exactly what Home forwards for a raw call it admitted: admission context only,
  // no callerInputAuthorization, no requesterSessionBootstrap.
  const raw = (actorAccountId: string, role: 'use' | 'manage') => buildActionExecutorContextForRpc({
    serverId: 'home', callerAuthority: 'present_user', localActionContext: { surface: 'rpc' },
    machineAdmission: { actorAccountId, custodianAccountId: 'alice', machineId: 'machine',
      installationId: 'installation', role, encryptionMode: 'plain' },
  } as Parameters<typeof buildActionExecutorContextForRpc>[0]);

  const executor = (projectLaunchContext?: ExecutionRunProjectLaunchContext) => createExecutionRunRpcActionExecutor({
    manager, context: { sessionId: null, cwd: directory, serverId: 'home', projectLaunchContext },
    policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
    isExecutionRunsEnabled: () => true });

  const call = async (actionId: ActionId, input: Record<string, unknown>, ctx: ReturnType<typeof raw>) => {
    const request = { sessionId: null, ...input };
    getActionSpec(actionId).inputSchema.parse(request);
    return await executor().execute(actionId, request, ctx);
  };

  it.each(['bounded', 'long_lived'] as const)('(1) owner control: the custodian cold-resumes their own %s Run under the base resolver', async runClass => {
    const result = await call('execution.run.send', { runId: `alice-${runClass}`, message: 'Owner resume', localInputId: `owner-${runClass}`, resume: true }, raw('alice', 'manage'));
    expect(launches, JSON.stringify(result)).toHaveLength(1);
    expect(launches[0]).toMatchObject({ runId: `alice-${runClass}`, projectLaunchContext: undefined });
    expect(launches[0]!.resolver).toBe(baseResolver);
  });

  it.each(['bounded', 'long_lived'] as const)('(2) a Use guest\'s raw resume of their own %s Run never launches under the custodian\'s Account', async runClass => {
    const result = await call('execution.run.send', { runId: `bob-${runClass}`, message: 'Guest resume', localInputId: `guest-${runClass}`, resume: true }, raw('bob', 'use'));
    const observed = { result, launches: launches.map(l => ({ runId: l.runId, baseResolver: l.resolver === baseResolver,
      projectLaunchContext: l.projectLaunchContext === undefined ? 'absent' : 'present' })) };
    // Evidence of what the base resolver hands the launch: it reads the Machine's stored sign-in.
    if (launches[0]?.resolver === baseResolver) {
      await (launches[0].resolver as typeof baseResolver)().catch(() => {});
      Object.assign(observed, { custodianCredentialReads: credentialReads });
    }
    // Contract: without retained requester custody a non-custodian cold resume is refused
    // with a typed cause and nothing is handed to a native launch.
    expect(observed.launches, JSON.stringify(observed)).toEqual([]);
    expect(result, JSON.stringify(observed)).toMatchObject({ ok: false,
      errorCode: 'provider_authorization_changed', error: 'requester_not_current' });
    expect(credentialReads).toBe(0);
  });

  it.each([
    { name: 'the guest who started it', claimedBy: 'bob', sameWorkflow: true, launched: true },
    { name: 'another person', claimedBy: 'carol', sameWorkflow: true, launched: false },
    { name: 'another Workflow of that guest', claimedBy: 'bob', sameWorkflow: false, launched: false },
  ])('reopens the step Run of a claimed Workflow only for $name ($launched)', async ({ claimedBy, sameWorkflow, launched }) => {
    const workflowRunId = randomUUID();
    const runId = 'bob-step';
    await retainExecutionRunState({ ...retained(runId, 'bob', 'long_lived'),
      originWorkflowRunId: sameWorkflow ? workflowRunId : randomUUID() });
    const context = raw('bob', 'use');
    const launch: ExecutionRunProjectLaunchContext = { isCurrent: async () => true,
      resolveRuntime: async () => { throw new Error('the launch is observed before the Project'); }, ingress: {
      signal: new AbortController().signal, machineAdmission: context.machineAdmission,
      localActionContext: { surface: 'rpc', executionRunWorkflowRunId: workflowRunId },
      admittedHostWorkflowRequester: bindClaimedWorkflowBootstrap(context.machineAdmission!,
        workflowRunId, { credentials: { pressedWorkflowRun: { runId: workflowRunId, requesterAccountId: claimedBy } }, attribution: attribution(claimedBy) }),
    } };
    const result = await executor(launch).execute('execution.run.send',
      { sessionId: null, runId, message: 'Next step', localInputId: 'step-input', resume: true }, context);
    expect(launches.map(({ runId: id }) => id), JSON.stringify(result)).toEqual(launched ? [runId] : []);
    if (!launched) expect(result).toMatchObject({ ok: false, errorCode: 'provider_authorization_changed', error: 'requester_not_current' });
    expect(credentialReads).toBe(0);
  });

  it('keeps foreign encrypted Full Run history readable after restart and refuses Resume without live custody', async () => {
    const context = (actionId: ActionId) => buildActionExecutorContextForRpc({ serverId: 'home', callerAuthority: 'present_user',
      callerInputAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'verified-full-run-action', binding: {
        actionId, authentication: { kind: 'account', tokenEpoch: 0 }, accountId: 'bob', custodianAccountId: 'alice',
        accountEncryptionMode: 'e2ee', serverIdentityId: 'srv_resume_home', machineId: 'machine', installationId: 'installation',
        admittedMachineRole: 'use', requestId: randomUUID(), requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      } }),
      machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'alice', machineId: 'machine',
        installationId: 'installation', role: 'use', encryptionMode: 'e2ee' },
    });
    await manager.recoverRetainedRuns();
    const runId = 'bob-long_lived';
    expect(await manager.captureRequester(runId)).toBeNull();
    await expect(call('execution.run.get', { runId }, context('execution.run.get')))
      .resolves.toMatchObject({ ok: true, result: { run: { runId, status: 'succeeded' } } });
    await expect(call('execution.run.send', { runId, message: 'Continue', localInputId: 'foreign-full-resume', resume: true }, context('execution.run.send')))
      .resolves.toMatchObject({ ok: false, errorCode: 'provider_authorization_changed', error: 'requester_not_current' });
    expect(launches).toEqual([]);
    expect(credentialReads).toBe(0);
  });

  it.each(['bounded', 'long_lived'] as const)('(3) a guest raw resume of the owner %s Run is execution_run_not_found', async runClass => {
    const result = await call('execution.run.send', { runId: `alice-${runClass}`, message: 'Foreign', localInputId: `foreign-${runClass}`, resume: true }, raw('bob', 'use'));
    expect(result).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    expect(launches).toEqual([]);
  });

  it.each(['bounded', 'long_lived'] as const)('(5) after the installed Account changes, the new custodian cannot reach the previous Account\'s %s Run', async runClass => {
    // Restart under a different sign-in: Run records stay on the Machine home, scoped by their recorded requester.
    await manager.dispose();
    manager = new ExecutionRunHostBridge({ parentProvider: 'daemon.executionRuns', cwd: directory, sendAcp: async () => {},
      runtimeAccountId: 'bob', machineId: 'machine', resolveAccountSettingsSnapshot: baseResolver });
    vi.spyOn(manager as unknown as { createExecutionRunRuntime(opts: Record<string, unknown>): unknown }, 'createExecutionRunRuntime')
      .mockImplementation(opts => { launches.push({ runId: opts.runId as string | undefined, resolver: opts.resolveAccountSettingsSnapshot });
        throw new Error('launch boundary observed'); });
    const newCustodian = buildActionExecutorContextForRpc({
      serverId: 'home', callerAuthority: 'present_user', localActionContext: { surface: 'rpc' },
      machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'bob', machineId: 'machine',
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
    } as Parameters<typeof buildActionExecutorContextForRpc>[0]);
    for (const actionId of ['execution.run.send', 'execution.run.ensure'] as const) {
      const result = await call(actionId, { runId: `alice-${runClass}`, resume: true,
        ...(actionId === 'execution.run.send' ? { message: 'After switch', localInputId: `switch-${runClass}` } : {}) }, newCustodian);
      expect(result, actionId).toMatchObject({ ok: false, errorCode: 'execution_run_not_found' });
    }
    expect(launches).toEqual([]);
    expect(credentialReads).toBe(0);
  });

  it('(4a) a guest raw send without resume to their cold Run launches nothing', async () => {
    const result = await call('execution.run.send', { runId: 'bob-bounded', message: 'No resume', localInputId: 'guest-plain' }, raw('bob', 'use'));
    expect(result).toMatchObject({ ok: false });
    expect(launches).toEqual([]);
  });

  it.each([
    { actionId: 'execution.run.ensure', input: { resume: true } },
    { actionId: 'execution.run.ensure_or_start', input: { resume: true } },
  ] satisfies ReadonlyArray<{ actionId: ActionId; input: Record<string, unknown> }>)('(4b) daemon-side $actionId for a guest long-lived Run (Home refuses it custodian_only)', async ({ actionId, input }) => {
    const result = await call(actionId, { runId: 'bob-long_lived', ...input }, raw('bob', 'use'));
    const observed = { result, launches: launches.map(l => ({ runId: l.runId, baseResolver: l.resolver === baseResolver })) };
    expect(observed.launches, JSON.stringify(observed)).toEqual([]);
    expect(result).toMatchObject({ ok: false, errorCode: 'provider_authorization_changed', error: 'requester_not_current' });
    expect(credentialReads).toBe(0);
  });
  describe('an API token continues a Run that already exists', () => {
    // What the Session host receives for a token's call once Home has verified its signed root.
    const root = (actionId: ActionId, grant: ApiTokenGrantV1) => ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'token-root', binding: {
      accountId: 'alice', principalId: 'alice', credentialId: 'pat', grant, custodianAccountId: 'alice',
      serverIdentityId: 'srv_resume_home', machineId: 'machine', installationId: 'installation', actionId,
      requestId: randomUUID(), requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' } } });
    const signed = (actionId: ActionId, limits: Partial<ApiTokenGrantV1>) => {
      const grant = { ...API_TOKEN_FULL_GRANT_V1, ...limits };
      return buildActionExecutorContextForRpc({ serverId: 'home', callerAuthority: 'account_automation',
        callerInputConstraints: { models: grant.models, permissionModes: grant.permissionModes },
        callerInputAuthorization: root(actionId, grant),
        machineAdmission: { actorAccountId: 'alice', custodianAccountId: 'alice', machineId: 'machine',
          installationId: 'installation', role: 'manage', encryptionMode: 'plain' } });
    };
    const readOnly = { permissionModes: ['read-only'] } satisfies Partial<ApiTokenGrantV1>;
    const send = { message: 'Continue', localInputId: 'token-input', resume: true };
    const ways = [
      { actionId: 'execution.run.send', input: send },
      { actionId: 'execution.run.send', input: { ...send, resume: false } },
      { actionId: 'execution.run.ensure', input: { resume: true } },
      { actionId: 'execution.run.ensure_or_start', input: { resume: true } },
      { actionId: 'execution.run.action', input: { actionId: 'review.follow_up', input: { findingIds: ['finding'], messageMarkdown: 'Continue' } } },
    ] satisfies ReadonlyArray<{ actionId: ActionId; input: Record<string, unknown> }>;
    beforeEach(async () => {
      await retainExecutionRunState({ ...retained('alice-writes', 'alice', 'long_lived'), permissionMode: 'workspace_write' });
    });

    it.each(ways)('refuses a read-only token $actionId $input.actionId on a Run that may write', async ({ actionId, input }) => {
      const result = await call(actionId, { runId: 'alice-writes', ...input }, signed(actionId, readOnly));
      expect(result).toMatchObject({ ok: false, errorCode: 'permission_mode_not_granted' });
      expect(launches).toEqual([]);
    });

    it.each(ways.slice(2, 4).concat(ways[0]!))('continues with $actionId when the token allows what the Run may do', async ({ actionId, input }) => {
      await call(actionId, { runId: 'alice-writes', ...input }, signed(actionId, {}));
      expect(launches.map(launch => launch.runId)).toEqual(['alice-writes']);
      await call(actionId, { runId: 'alice-long_lived', ...input }, signed(actionId, readOnly));
      expect(launches.map(launch => launch.runId)).toEqual(['alice-writes', 'alice-long_lived']);
    });

    it('keeps the token\'s limits when its own Workflow continues the Run', async () => {
      const home = await createProjectSessionRuntimeFixture({ accountId: 'alice', serverId: 'home',
        homeServerIdentityId: 'srv_resume_home', serverUrl: 'https://home.test',
        machineAccess: { custodianAccountId: 'alice', role: 'manage' } });
      const { bootstrap, installation: { installationId } } = home;
      for (const runId of ['step-writes', 'step-reads']) {
        await retainExecutionRunState({ ...retained(runId, 'alice', 'long_lived'), requesterWorkAttributionV1: bootstrap.attribution,
          permissionMode: runId === 'step-writes' ? 'workspace_write' : 'read_only' });
      }
      const rpc = new RpcHandlerManager({ scopePrefix: 'machine', localMachineId: 'machine', encryptionMode: 'plain' });
      registerExecutionRunActionRpcHandlers(rpc, { executor: executor(), defaultSessionId: null, machineId: 'machine', serverId: 'home' });
      const workflowRunId = randomUUID();
      const claimed = createWorkflowRunMachineTransport({ runId: workflowRunId, credentials: bootstrap.credentials,
        requesterWorkAttributionV1: bootstrap.attribution, isCurrent: async () => true,
        machineAdmission: { actorAccountId: 'alice', custodianAccountId: 'alice', machineId: 'machine', installationId, role: 'manage', encryptionMode: 'plain' },
        boundary: { serverId: 'home', serverHttpBaseUrl: 'https://home.test', happyHomeDir: home.directory, getObservedServerIdentityId: () => 'srv_resume_home' },
        transport: { machineId: 'machine', invoke: (method, request, options) => rpc.invokeLocal(method, request, options) } });
      onTestFinished(() => claimed.dispose());
      const context = buildWorkflowActionContext({ runId: workflowRunId, authorization: {
        principal: { kind: 'api', accountId: 'alice', principalId: 'alice', credentialId: 'pat' }, admittedPermissionCeiling: 'read-only',
        externalActionExecutionAuthorization: root('workflow.run.start', { ...API_TOKEN_FULL_GRANT_V1, ...readOnly }) } }, bootstrap.attribution);
      const deps = createCliActionDeps({ credentials: bootstrap.credentials, token: bootstrap.credentials.token, sessionId: 'cli-global',
        serverId: 'home', serverIdentityId: 'srv_resume_home', serverHttpBaseUrl: 'https://home.test', machineActionDirectTargetTransport: claimed.transport });
      const options = { ...buildExecutionRunCallOptions('account_automation', 'home', undefined, undefined, 'machine', undefined, undefined, context), exactMachineId: 'machine' };
      const step = (runId: string) => deps.executionRunEnsure!(null, { runId, resume: true }, options);

      const refused = await step('step-writes');
      expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'permission_mode_not_granted' });
      expect(launches).toEqual([]);
      await step('step-reads');
      expect(launches.map(launch => launch.runId)).toEqual(['step-reads']);
    });
  });

  it('continues a guest\'s Workflow step after a restart with the sign-in that Workflow holds, and only that person\'s', async () => {
    const home = await createProjectSessionRuntimeFixture({ accountId: 'bob', serverId: 'home',
      homeServerIdentityId: 'srv_resume_home', serverUrl: 'https://home.test',
      machineAccess: { custodianAccountId: 'alice', role: 'manage' } });
    const bootstrap = home.bootstrap;
    for (const [runId, accountId] of [['bob-step', 'bob'], ['carol-step', 'carol']] as const) {
      await retainExecutionRunState({ ...retained(runId, accountId, 'long_lived'), originWorkflowRunId: 'guest-workflow',
        requesterWorkAttributionV1: { ...bootstrap.attribution, accountId } });
    }
    let borrowed: Awaited<ReturnType<ExecutionRunHostBridge['captureRequester']>> = null;
    const bridge = manager as unknown as { createExecutionRunRuntime(opts: Record<string, unknown>): unknown };
    vi.mocked(bridge.createExecutionRunRuntime).mockImplementation(opts => {
      launches.push({ runId: opts.runId as string, resolver: opts.resolveAccountSettingsSnapshot });
      return createTestExecutionRunHostRuntime({ readResumeSupport: async () => true, provisionRuntime: async () => {
        // The AI accounts of the resumed Agent are chosen for this person.
        borrowed = await manager.captureRequester(String(opts.runId));
        throw new Error('provider boundary observed');
      } }).runtime;
    });
    const rpcContext = { signal: home.signal, requesterSessionBootstrap: bootstrap,
      machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'alice', machineId: 'machine',
        installationId: home.installation.installationId, role: 'manage', encryptionMode: 'plain' } as const };
    const send = (runId: string) => executor({ ingress: rpcContext, isCurrent: async () => home.isHomeCurrent(),
      requester: { bootstrap, isCurrent: bootstrap.isCurrent }, resolveRuntime: async () => null })
      .execute('execution.run.send', { sessionId: null, runId, message: 'Answer again', localInputId: `${runId}-again`, resume: true },
        buildActionExecutorContextForRpc({ ...rpcContext, serverId: 'home', callerAuthority: 'account_automation' }));
    expect(await send('bob-step')).toMatchObject({ ok: false, error: 'provider boundary observed' });
    expect(launches.map(launch => launch.runId)).toEqual(['bob-step']);
    expect(launches[0]?.resolver).not.toBe(baseResolver);
    expect(borrowed).toMatchObject({ workflowRunId: 'guest-workflow', bootstrap });
    // Somebody else's step stays out of reach, and the computer owner's sign-in is never the way out.
    expect(await send('carol-step')).toMatchObject({ ok: false });
    expect(launches).toHaveLength(1);
    expect(credentialReads).toBe(0);
  });

  it.each([
    { kind: 'explicit resume', resume: true, ongoing: false },
    { kind: 'ordinary send after restart', resume: undefined, ongoing: true },
  ])('retains the signed guest requester for $kind and releases it on a launch refusal', async ({ resume, ongoing }) => {
    const home = await createProjectSessionRuntimeFixture({ accountId: 'bob', serverId: 'home',
      homeServerIdentityId: 'srv_resume_home', serverUrl: 'https://home.test',
      machineAccess: { custodianAccountId: 'alice', role: 'use' } });
    const checkpoint = { ...retained('bob-long_lived', 'bob', 'long_lived'),
      requesterWorkAttributionV1: { ...attribution('bob'), installationId: home.installation.installationId } };
    if (ongoing) {
      const fixture = new URL('../../../agent/runtime/bridges/executionRun/testkit/retainedRunHost.fixture.ts', import.meta.url);
      const host = fork(fileURLToPath(fixture), {
        execArgv: ['--import', fileURLToPath(new URL('../../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url))],
        env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL('../../../../tsconfig.runtime.json', import.meta.url)) },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
      const stopHost = async () => {
        if (host.exitCode !== null || host.signalCode !== null) return;
        const exited = once(host, 'exit');
        host.kill('SIGKILL');
        await exited;
      };
      onTestFinished(stopHost);
      const waitForHost = () => Promise.race([
        once(host, 'message').then(([message]) => message),
        once(host, 'exit').then(() => { throw new Error('Retained host exited before checkpointing'); }),
      ]);
      try {
        expect(await waitForHost()).toBe('ready');
        const retained = waitForHost();
        host.send({ ...checkpoint, status: 'running', finishedAtMs: undefined, turnInFlight: false,
          inputTurns: { occurrenceId: 'earlier-host', last: { turnId: 'first-turn', inputIds: ['first-input'], state: 'completed' } },
        });
        expect(await retained).toBe('retained');
      } finally {
        await stopHost();
      }
    } else {
      await retainExecutionRunState(checkpoint);
    }
    const binding = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'resume-root', binding: {
      accountId: 'bob', custodianAccountId: 'alice', authentication: { kind: 'account', tokenEpoch: 1 },
      accountEncryptionMode: 'plain', serverIdentityId: 'srv_resume_home', machineId: 'machine',
      installationId: home.installation.installationId, actionId: 'execution.run.send', requestId: randomUUID(),
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
    } });
    const purpose = { kind: 'external_action' } as const;
    const credentials = home.bootstrap.credentials;
    const authorization = sealExternalActionRequesterAccountContextV1({ authorization: binding, purpose,
      credentials: await encodeRequesterCredentials(credentials),
      ...await readOwnInstallationRecipient(home.installation), randomBytes: nacl.randomBytes });
    const ingress = new AbortController();
    const current = async () => home.isHomeCurrent();
    const requester = await prepareRequesterAccountActionContext({ authorization, purpose,
      machineId: 'machine', installationId: home.installation.installationId,
      installationPrivateKey: Buffer.from(home.installation.privateKey, 'base64url'),
      serverId: 'home', serverIdentityId: 'srv_resume_home', serverHttpBaseUrl: 'https://home.test',
      signal: ingress.signal, isCurrent: current, isCustodyCurrent: current, isRetainedCustodyCurrent: current,
      createExecutor: () => ({ execute: async () => { throw new Error('No requester Action expected'); } }) });
    if (!requester) throw new Error('Missing signed requester fixture');
    const rpcContext = { signal: ingress.signal,
      ...(ongoing
        ? { localActionContext: { surface: 'rpc' as const, externalActionExecutionAuthorization: requester.authorization } }
        : { callerInputAuthorization: requester.authorization }),
      machineAdmission: { actorAccountId: 'bob', custodianAccountId: 'alice', machineId: 'machine',
        installationId: home.installation.installationId, role: 'use', encryptionMode: 'plain' } as const };
    try {
      const receiver = createExecutionRunRpcActionExecutor({
        manager, context: { sessionId: null, cwd: directory, serverId: 'home',
          resolveProjectLaunchContext: async context => ({
            ingress: { ...context, localActionContext: context }, isCurrent: current,
            resolveRuntime: async () => { throw new Error('Launch intercepted before Project open'); },
          }),
        },
        policy: resolveExecutionRunPolicy({ defaults: { boundedTimeoutMs: null, reviewBoundedTimeoutMs: null, maxTurns: null } }),
        isExecutionRunsEnabled: () => true,
      });
      const result = await receiver.execute('execution.run.send',
        { sessionId: null, runId: 'bob-long_lived', message: 'Signed resume', localInputId: 'signed-resume',
          ...(resume === undefined ? {} : { resume }) },
        buildActionExecutorContextForRpc({ ...rpcContext, serverId: 'home', callerAuthority: 'present_user' }));
      expect(result).toMatchObject({ ok: false, error: 'launch boundary observed' });
      expect(launches).toHaveLength(1);
      expect(launches[0]?.resolver).not.toBe(baseResolver);
      const lifetime = launches[0]?.projectLaunchContext?.forRunLifetime?.(new AbortController().signal);
      const account = readRequesterAccountActionContext(lifetime?.ingress?.callerInputAuthorization);
      expect(account?.authorization.binding.accountId).toBe('bob');
      expect(await account?.isCurrent()).toBe(false);
      expect(credentialReads).toBe(0);
    } finally {
      await requester.dispose();
    }
  }, 90_000);

});
