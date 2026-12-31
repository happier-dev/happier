import { AsyncResource } from 'node:async_hooks';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createFiniteExecutionRunHostRuntime, type AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { ConnectedServiceBindingsV2Schema } from '@happier-dev/protocol';

import { reloadConfiguration } from '@/configuration';
import { resolveExecutionRunRoleV1 } from '@/agent/executionRuns/profiles/review/reviewRole';
import { selectHostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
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
