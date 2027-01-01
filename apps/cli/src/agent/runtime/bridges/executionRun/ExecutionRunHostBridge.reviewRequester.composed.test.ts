import { AsyncResource } from 'node:async_hooks';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createFiniteExecutionRunHostRuntime, type AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol';
import { ExecutionRunStartRequestSchema } from '@happier-dev/protocol/execution/runs/startRequest';
import { ScmDiffSummaryGenerateInputSchema, ScmDiffSummaryGenerateOutputSchema } from '@happier-dev/protocol/scm/diffSummary';

import { reloadConfiguration } from '@/configuration';
import { scmDiffSummaryResultStore } from '@/agent/executionRuns/tasks/scmDiffSummary/results/resultStore';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { executeScmDiffSummaryAction } from '@/scm/actions/executeScmDiffSummaryAction';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { readAgentLaunchFrame } from '@/daemon/agentIsolation/agentLaunchFrame';
import { selectHostRequesterExecutionIdentity, type HostAgentIsolationLaunchContext } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import { prepareRequesterNativeOperation } from '@/daemon/agentIsolation/prepareNativeOperation';
import { deriveAgentIsolationMemberIdentity } from '@/daemon/agentIsolation/provisioning';
import { createExecutionRunNativeOperationOwner } from '@/daemon/agentRuntime/executionRunNativeOperation';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveCliEngineRegistry } from '@/agent/runtime/registry/engineRegistry';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { AgentRuntimeDaemonServiceRequestV1Schema, AgentRuntimeDaemonServiceResponseV1Schema } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { createRunnerExecutionRunProfileCatalog } from '@/agent/runtime/session/process/runnerExecutionRunSnapshot';
import { createRunnerExecutionRunSnapshots } from '@/daemon/agentRuntime/runnerExecutionRunSnapshots';
import type { AgentRuntimeDaemonServiceRoutes } from '@/daemon/controlServer';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createAgentSessionRunnerFactoryBinding } from '@/plugins/runtime/runner/agentSessionRunnerFactoryBinding';
import { createLocalScmRepositoryFixture, runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

// The member's OS user is the boundary: only this answer says whether that user can enter a folder.
const memberOs = vi.hoisted(() => ({ closedFolder: undefined as string | undefined }));
vi.mock('@happier-dev/cli-common/process', async importOriginal => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/process')>();
  return { ...actual, execFileWithDeadline: async (...request: Parameters<typeof actual.execFileWithDeadline>) => {
    const [, args, options] = request;
    if (memberOs.closedFolder === undefined || args.at(-1) !== 'agent-launch' || !options?.inputBytes) return await actual.execFileWithDeadline(...request);
    const frame = await readAgentLaunchFrame(Readable.from([options.inputBytes], { objectMode: false }), undefined, true);
    if (!('action' in frame) || frame.action !== 'resolve_cwd') return { stdout: '', stderr: '' };
    return { stderr: '', stdout: JSON.stringify(frame.cwd.startsWith(memberOs.closedFolder)
      ? { status: 'unavailable', reason: 'cwd_unavailable' }
      : { status: 'resolved', cwd: frame.cwd, workspaceRoots: frame.workspaceRoots }) };
  } };
});

// The member's tool connection is a socket that crosses to their OS user through a native program.
vi.mock('@/mcp/runtime/sessionMcpHostEndpoint', async importOriginal => {
  const actual = await importOriginal<typeof import('@/mcp/runtime/sessionMcpHostEndpoint')>();
  return { ...actual, registerSessionMcpEndpointSession: (async (...input) => memberOs.closedFolder === undefined
    ? await actual.registerSessionMcpEndpointSession(...input)
    : { localContext: { v: 1, socketPath: '/fixture/mcp.sock', bearerToken: 'a'.repeat(43) }, contextFilePath: '/fixture', retire: async () => {} }
  ) satisfies typeof actual.registerSessionMcpEndpointSession };
});

// The worker's build has no native programs; this fixture never starts this one.
vi.mock('@happier-dev/iroh-native/node', async importOriginal => {
  const actual = await importOriginal<typeof import('@happier-dev/iroh-native/node')>();
  return { ...actual, resolveSessionHolderExecutablePath: (...input: Parameters<typeof actual.resolveSessionHolderExecutablePath>) =>
    memberOs.closedFolder === undefined ? actual.resolveSessionHolderExecutablePath(...input) : '/fixture/session-holder' };
});

// The daemon control route is a separate process. Its reply represents an isolated home.
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  requestExecutionRunConnectedServicesMaterialization: (async input => {
    const connectedServicesBindings = ConnectedServiceBindingsV2Schema.parse(input.connectedServices);
    return { ok: true, result: {
      activationId: '00000000-0000-4000-8000-000000000001', env: {}, connectedServicesBindings,
      registration: { v: 1, runKey: input.runId, agentId: input.agentId, materializationKey: input.runId,
        connectedServicesBindings, connectedServiceSelectionsEnv: {}, sessionDirectory: null, materializedRoot: null },
    } };
  }) satisfies typeof import('@/daemon/controlClient')['requestExecutionRunConnectedServicesMaterialization'],
  releaseExecutionRunConnectedServices: async () => ({ ok: true, released: true }),
}));

it('carries the recorded Review requester through the bridge to the plugin, including an unnamed admission', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-review-requester-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-review-custody-' });
  onTestFinished(() => rm(repository.rootPath, { recursive: true, force: true }));
  await writeFile(join(repository.rootPath, repository.trackedPath), 'updated for the Review\n');
  runScmExecutable(repository.rootPath, 'git', ['commit', '-am', 'Change the tracked file']);
  const admittedAccounts: (string | undefined)[] = [];
  const open: NonNullable<AgentRuntime['executionRuns']>['open'] = (request, context) => {
    if (request.kind !== 'create') throw new Error('Expected a new Review');
    admittedAccounts.push(context.requesterAccount?.accountId);
    return createFiniteExecutionRunHostRuntime({
      request, signal: context.signal,
      unsupportedSendDiagnostic: { code: 'unsupported', severity: 'error' },
      mapFailure: error => ({ code: 'fixture_failure', severity: 'error', message: String(error) }),
      async execute({ emit }) {
        emit({ kind: 'output-delta', channel: 'assistant', text: '{"summary":"Reviewed","findings":[]}' });
        return { status: 'complete' };
      },
    });
  };
  const plugin = definePlugin({ id: 'test.review-requester', version: '0.0.0', displayName: 'Review requester',
    entrypoints: { daemon: './daemon.mjs' }, agents: { reviewer: {
      declaration: { title: 'Reviewer', runtime: { kind: 'custom' }, primary: 'executionRuns',
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true, workspaceWrites: 'deny' } } },
      factory: () => ({ executionRuns: { open } }),
    } } });
  let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
  let bridge: ExecutionRunHostBridge | undefined;
  let snapshots: ReturnType<typeof createRunnerExecutionRunSnapshots> | undefined;
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  reloadConfiguration();
  try {
    fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      happyHomeDir: directory, controller: pluginReloadController,
      runtimeOptions: { pluginIds: [plugin.manifest.id, 'happier.scm.backend.git'], agentIsolation: {
        requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'fixture-home',
          hostAccountAgent: { accountId: 'installed-account', custodianAccountId: 'installed-account',
            machineId: 'fixture-machine', installationId: 'fixture-installation' } }),
        read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
      } },
      plugins: [{
        manifest: plugin.manifest,
        files: { 'daemon.mjs': 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: plugin.activate }),
      }],
    });
    const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
    const role = resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } });
    if (!role) throw new Error('Missing fixture Reviewer role');
    const sessionId = 'review-session';
    const retainedAgent = createAgentSessionRunnerFactoryBinding({ v: 1, pluginId: 'test.parent-agent', pluginVersion: '1.0.0',
      agentId: 'parent', localAgentId: 'parent', sourceCustody: {
        kind: 'managed', immutableGenerationId: `sha256:${'1'.repeat(64)}`, installSource: 'npm',
      }, locator: { module: './runtime.mjs', export: 'createRuntime', runtimeApiVersion: 1 },
      normalizedModulePath: '/immutable/runtime.mjs', loadMode: 'immutable-js' });
    const runnerContext: Parameters<AgentRuntimeDaemonServiceRoutes['dispatch']>[1] = {
      sessionId, runner: { pid: 123, processStartTimeMs: 1, processCommandHash: 'a'.repeat(64), snapshotIdentity: 'review' },
      retainedAgent, invocationContext: { cwd: repository.rootPath, environment: {}, providerBindingActive: false },
      trackedSession: { trackingKey: legacyPidSessionTrackingKey(123), pid: 123, startedBy: 'daemon', happySessionId: sessionId },
      isCurrent: async () => true,
    };
    const daemonSnapshots = createRunnerExecutionRunSnapshots({ controller: fixture.controller, custodianAccountId: 'installed-account' });
    snapshots = daemonSnapshots;
    // The real transport crosses a process boundary and cannot carry the runner's ambient SCM scope.
    const daemonTransport = new AsyncResource('fixtureReviewDaemonTransport');
    onTestFinished(() => { daemonTransport.emitDestroy(); });
    const dispatch = async (operation: unknown, executionRunSnapshotId?: string) => {
      const request = AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
        context: { token: 'A'.repeat(43), sessionId, executionRunSnapshotId }, operation });
      const response = AgentRuntimeDaemonServiceResponseV1Schema.parse(await daemonTransport.runInAsyncScope(
        () => daemonSnapshots.dispatch(request, runnerContext)));
      if (!response.ok) throw new Error('Fixture daemon snapshot operation failed');
      return response.result;
    };
    bridge = new ExecutionRunHostBridge({
      parentProvider: 'codex', cwd: repository.rootPath, happyHomeDir: directory, runtimeAccountId: 'installed-account',
      machineId: 'fixture-machine', sendAcp: async () => {},
      resolveExecutionRunProfileCatalog: async (_target, _runner, _nativeRequester, _secrets, scmRequesterAccountId) => {
        const snapshot = await dispatch({ kind: 'execution_run.snapshot.acquire_v1', scmRequesterAccountId });
        if (snapshot.kind !== 'execution_run.snapshot') throw new Error('Missing fixture Review snapshot');
        return { engineRegistry, profileCatalog: createRunnerExecutionRunProfileCatalog({ snapshot, engineRegistry, sessionId,
          dispatch: operation => dispatch(operation, snapshot.snapshotId) }) };
      },
    });
    const startReview = (admittedAccountId: string | null, committed: boolean,
      sharedSessionAdmission?: Pick<Parameters<ExecutionRunHostBridge['start']>[0],
        'sessionId' | 'admittedWithoutAccount' | 'requesterWorkAttributionV1'>) => bridge!.start({
      sessionId: null, intent: 'review', admittedAccountId, instructions: 'Review this guidance for clarity.',
      ...sharedSessionAdmission,
      backendTarget: { kind: 'agent', identity: { pluginId: plugin.manifest.id, localId: 'reviewer' } },
      permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
      roleId: role.roleId, resolvedRole: role,
      ...(committed ? { intentInput: { changeType: 'committed', base: { kind: 'commit', baseCommit: repository.headCommit } } } : {}),
    });
    for (const [admittedAccountId, committed] of [['guest-account', true], [null, false]] as const) {
      const started = await startReview(admittedAccountId, committed);
      await bridge.waitForTerminal(started.runId);
      expect(bridge.getStructuredMeta(started.runId), JSON.stringify(bridge.getPublic(started.runId))).toMatchObject({
        kind: 'review_findings.v2', payload: { summary: 'Reviewed', findings: [] },
      });
    }
    await expect(startReview(null, true)).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
    await expect(startReview(null, true, {
      sessionId,
      admittedWithoutAccount: 'session_receipt',
      requesterWorkAttributionV1: {
        serverId: 'fixture-home', accountId: 'installed-account',
        machineId: 'fixture-machine', installationId: 'fixture-installation',
      },
    })).rejects.toMatchObject({ code: 'DIFF_UNAVAILABLE' });
    expect(admittedAccounts).toEqual(['guest-account', undefined]);
  } finally {
    await bridge?.dispose();
    await snapshots?.dispose();
    await fixture?.dispose();
    vi.unstubAllEnvs();
    reloadConfiguration();
  }
});

it.each([['review', 'the Run'], ['scm_diff_summary', 'the Run'], ['scm_diff_summary', 'only its input']] as const)(
  'gives a separated member no Git facts of a folder their own OS user cannot enter (%s, named by %s)', async (intent, namedBy) => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-review-member-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const repository = async (fileName: string, mode: number) => {
    const fixture = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-review-member-repository-' });
    onTestFinished(() => rm(fixture.rootPath, { recursive: true, force: true }));
    await writeFile(join(fixture.rootPath, fileName), `content of ${fileName}\n`);
    runScmExecutable(fixture.rootPath, 'git', ['add', '.']);
    if (intent === 'review') runScmExecutable(fixture.rootPath, 'git', ['commit', '-m', 'Add a file']);
    await chmod(fixture.rootPath, mode);
    return fixture;
  };
  const ownerRepository = await repository('owner-only.txt', 0o700);
  const memberRepository = await repository('member-own.txt', 0o755);
  const prompts: string[] = [];
  const plugin = definePlugin({ id: 'test.review-member', version: '0.0.0', displayName: 'Review member',
    entrypoints: { daemon: './daemon.mjs' }, agents: { reviewer: {
      declaration: { title: 'Reviewer', runtime: { kind: 'custom' }, primary: 'executionRuns',
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true, workspaceWrites: 'deny' } } },
      factory: () => ({ executionRuns: { open: (request, context) => {
        if (request.kind !== 'create') throw new Error('Expected a new Review');
        prompts.push(request.input.text);
        return createFiniteExecutionRunHostRuntime({
          request, signal: context.signal,
          unsupportedSendDiagnostic: { code: 'unsupported', severity: 'error' },
          mapFailure: error => ({ code: 'fixture_failure', severity: 'error', message: String(error) }),
          async execute({ emit }) {
            emit({ kind: 'output-delta', channel: 'assistant', text: intent === 'review'
              ? '{"summary":"Reviewed","findings":[]}' : '{"summaryMarkdown":"Adds a file."}' });
            return { status: 'complete' };
          },
        });
      } } } satisfies AgentRuntime),
    } } });
  const machine = { machineId: 'fixture-machine', installationId: 'fixture-installation' };
  const requester = { serverId: 'fixture-home', accountId: 'member-account', ...machine };
  const memberIdentity = { ...deriveAgentIsolationMemberIdentity({ homeServerIdentityId: 'fixture-home', requester }),
    agentUid: 2401, agentGid: 2401 };
  const agentIsolation: HostAgentIsolationLaunchContext = {
    managedHappierBinaryPath: '/opt/happier/cli/current/happier',
    read: () => ({ enabled: true, memberProvisioning: 'linuxUsersV1',
      status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' },
      workspaceRoots: [memberRepository.rootPath], localTransport: { agentUid: 2401, agentGid: 2401 } }),
    readMember: async () => ({ identity: memberIdentity, daemonObservation: {} }),
  };
  let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
  let bridge: ExecutionRunHostBridge | undefined;
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  reloadConfiguration();
  memberOs.closedFolder = ownerRepository.rootPath;
  try {
    fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      happyHomeDir: directory, controller: pluginReloadController,
      runtimeOptions: { pluginIds: [plugin.manifest.id, 'happier.scm.backend.git'], agentIsolation: {
        requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'fixture-home',
          hostAccountAgent: { accountId: 'installed-account', custodianAccountId: 'installed-account', ...machine } }),
        read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
      } },
      plugins: [{ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
    });
    const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
    const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog();
    const role = resolveExecutionRunRoleV1({ roleId: 'reviewer', accountRoleOverrides: { status: 'ready', overrides: {} } });
    if (!role) throw new Error('Missing fixture Reviewer role');
    bridge = new ExecutionRunHostBridge({
      parentProvider: 'codex', cwd: directory, happyHomeDir: directory, runtimeAccountId: 'installed-account',
      machineId: machine.machineId, sendAcp: async () => {}, resolveAccountSettings: async () => ({}),
      resolveExecutionRunProfileCatalog: () => ({ engineRegistry, profileCatalog }),
    });
    const start = async (repository: typeof ownerRepository, inputRepository = repository) => {
      const ingress: RpcHandlerContext = { signal: new AbortController().signal, callerAuthority: 'present_user',
        verifyMachineAdmissionCurrent: async () => true,
        machineAdmission: { actorAccountId: requester.accountId, custodianAccountId: 'installed-account', ...machine,
          role: 'use', encryptionMode: 'plain' } };
      const native = createExecutionRunNativeOperationOwner({ agentIsolation, ingress,
        resolveRequesterIdentity: async () => selectHostRequesterExecutionIdentity({ rpcContext: ingress, hostHomeServerIdentityId: 'fixture-home' }),
        machine: { readMemberFolderOwner: async () => null,
          prepareNativeOperation: input => prepareRequesterNativeOperation(input, { machine: agentIsolation,
            homeServerIdentityId: 'fixture-home', ...machine }) } });
      const started = await bridge!.start({
        sessionId: null, cwd: repository.rootPath, instructions: 'Read the change.',
        admittedAccountId: requester.accountId, requesterWorkAttributionV1: requester,
        backendTarget: { kind: 'agent', identity: { pluginId: plugin.manifest.id, localId: 'reviewer' } },
        retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
        ...(intent === 'review' ? { intent, permissionMode: 'read_only', roleId: role.roleId, resolvedRole: role,
          intentInput: { changeType: 'committed', base: { kind: 'commit', baseCommit: repository.headCommit } } }
          : { intent, permissionMode: 'no_tools', intentInput: { cwd: inputRepository.rootPath, source: { kind: 'workingTree' }, outputs: ['summary'] } }),
        projectLaunchContext: { ingress, isCurrent: () => true, resolveRuntime: async () => null, ...native },
      });
      await bridge!.waitForTerminal(started.runId);
      return bridge!.getPublic(started.runId);
    };
    const own = await start(memberRepository);
    expect(own, JSON.stringify(own)).toMatchObject({ status: 'succeeded' });
    expect(prompts).toEqual([expect.stringContaining('member-own.txt')]);

    if (namedBy === 'only its input') {
      expect(await start(memberRepository, ownerRepository)).toMatchObject({ status: 'succeeded' });
      expect(prompts).toEqual([expect.stringContaining('member-own.txt'), expect.stringContaining('member-own.txt')]);
      expect(prompts.join('\n')).not.toContain('owner-only.txt');
      return;
    }
    const refusal = await start(ownerRepository).then(run => run, (error: unknown) => error);
    expect.soft(prompts.join('\n')).not.toContain('owner-only.txt');
    expect(refusal).toMatchObject({ code: 'agent_isolation_unavailable' });
    expect(String(refusal)).not.toContain('owner-only.txt');
  } finally {
    memberOs.closedFolder = undefined;
    await bridge?.dispose();
    await fixture?.dispose();
    vi.unstubAllEnvs();
    reloadConfiguration();
  }
});

it.each(['~/project/', '/absolute/project/'] as const)('updates the saved result of a summary without a Session for a folder written like %s', async spelling => {
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'happier-summary-home-' });
  onTestFinished(() => rm(repository.rootPath, { recursive: true, force: true }));
  await writeFile(join(repository.rootPath, repository.trackedPath), 'changed for the summary\n');
  const directory = await mkdtemp(join(tmpdir(), 'happier-summary-state-'));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const cwd = `${spelling.startsWith('~') ? `~/${basename(repository.rootPath)}` : repository.rootPath}/`;
  const plugin = definePlugin({ id: 'test.summary-home', version: '0.0.0', displayName: 'Summary home',
    entrypoints: { daemon: './daemon.mjs' }, agents: { writer: {
      declaration: { title: 'Writer', runtime: { kind: 'custom' }, primary: 'executionRuns',
        capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true, workspaceWrites: 'deny' } } },
      factory: () => ({ executionRuns: { open: (request, context) => {
        if (request.kind !== 'create') throw new Error('Expected a new summary');
        return createFiniteExecutionRunHostRuntime({
          request, signal: context.signal,
          unsupportedSendDiagnostic: { code: 'unsupported', severity: 'error' },
          mapFailure: error => ({ code: 'fixture_failure', severity: 'error', message: String(error) }),
          async execute({ emit }) {
            emit({ kind: 'output-delta', channel: 'assistant', text: '{"summaryMarkdown":"Changes a file."}' });
            return { status: 'complete' };
          },
        });
      } } } satisfies AgentRuntime),
    } } });
  let fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>> | undefined;
  let bridge: ExecutionRunHostBridge | undefined;
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  vi.stubEnv('HOME', dirname(repository.rootPath));
  reloadConfiguration();
  try {
    fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      happyHomeDir: directory, controller: pluginReloadController,
      runtimeOptions: { pluginIds: [plugin.manifest.id, 'happier.scm.backend.git'], agentIsolation: {
        requesterIdentity: selectHostRequesterExecutionIdentity({ hostHomeServerIdentityId: 'fixture-home',
          hostAccountAgent: { accountId: 'installed-account', custodianAccountId: 'installed-account',
            machineId: 'fixture-machine', installationId: 'fixture-installation' } }),
        read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }),
      } },
      plugins: [{ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
        instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
    });
    const engineRegistry = await resolveCliEngineRegistry({ runtimeRegistry: fixture.registry });
    const profileCatalog = await engineRegistry.resolveExecutionRunProfileCatalog();
    bridge = new ExecutionRunHostBridge({
      parentProvider: 'codex', cwd: directory, happyHomeDir: directory, runtimeAccountId: 'installed-account',
      machineId: 'fixture-machine', sendAcp: async () => {}, resolveAccountSettings: async () => ({}),
      resolveExecutionRunProfileCatalog: () => ({ engineRegistry, profileCatalog }),
    });
    await runWithScmAccountScope('installed-account', async () => {
      const generated = ScmDiffSummaryGenerateOutputSchema.parse(await executeScmActionOperation({
        actionId: 'scm.diffSummary.generate', workingDirectory: directory,
        input: { cwd, source: { kind: 'workingTree' }, outputs: ['summary'], modelSelector: { modelId: 'default' } },
        executeDiffSummary: ({ request }) => executeScmDiffSummaryAction({
          request: ScmDiffSummaryGenerateInputSchema.parse(request),
          machineId: 'fixture-machine', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' },
          // The Action's transport to this bridge. The fixture's own Agent answers instead of the named one.
          executeCanonicalAction: async (_actionId, input) => {
            const { cwd: runFolder, intentInput, localInputId, retentionPolicy, runClass, ioMode } = ExecutionRunStartRequestSchema.parse(input);
            return { ok: true, result: await bridge!.start({ sessionId: null, intent: 'scm_diff_summary', cwd: runFolder, intentInput,
              admittedAccountId: 'installed-account', instructions: 'Explain the change.', permissionMode: 'no_tools',
              localInputId, retentionPolicy, runClass, ioMode,
              backendTarget: { kind: 'agent', identity: { pluginId: plugin.manifest.id, localId: 'writer' } } }) };
          },
        }),
      }));
      expect(generated, JSON.stringify(generated)).toMatchObject({ success: true, runId: expect.any(String) });
      await vi.waitFor(async () => expect(await scmDiffSummaryResultStore.read({ cwd: repository.rootPath, resultId: generated.resultId! }),
        JSON.stringify(bridge!.getPublic(generated.runId!))).toMatchObject({ success: true,
        result: { output: { runId: generated.runId, outputs: { summary: { state: 'complete',
          value: { summaryMarkdown: 'Changes a file.' } } } } } }));
    });
  } finally {
    await bridge?.dispose();
    await fixture?.dispose();
    vi.unstubAllEnvs();
    reloadConfiguration();
  }
});
