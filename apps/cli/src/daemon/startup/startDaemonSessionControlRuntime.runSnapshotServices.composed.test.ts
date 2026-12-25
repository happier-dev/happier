import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Duplex } from 'node:stream';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { resolveSessionHolderExecutablePath } from '@happier-dev/iroh-native/node';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { SessionCreationCorrespondenceV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { PluginError } from '@happier-dev/plugin-sdk';
import { HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1 } from '@happier-dev/protocol/plugins/events/hostV1';

import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { registerManagedWorkspaceTarget, registerSessionTargetWorkspace } from '@/daemon/sessions/sessionTargetWorkspaces';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { spawnSessionHolderChild, type SessionHolderTarget } from '@/subprocess/supervision/sessionHolder';
import { preflightDeepSecReviewScope } from '../../../../../packages/plugins/review-deepsec/src/agent/reviews/scopePreflight';
import {
  AgentRuntimeDaemonServiceRequestV1Schema,
  AgentRuntimeDaemonServiceResponseV1Schema,
  type AgentRuntimeDaemonServiceRequestV1,
} from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { decodeRunnerDaemonPluginServiceWireValueV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonPluginServicesProtocol';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// The listener is an OS boundary. The fixture supplies Home responses; startup,
// snapshot acquisition/release, invocation preparation and dispatch stay real.
vi.mock('@/daemon/controlServer', () => ({
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); boundary.control = null; });

it('serves live checkout facts to an attached finite Review Run requested by an agent Session', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, false, undefined,
    undefined, { additionalPluginIds: ['happier.scm.backend.git'] });
  const cwd = await realpath(h.cwd);
  const git = (...args: string[]) => runScmExecutable(cwd, 'git', args);
  git('init');
  git('config', 'user.name', 'Review Test');
  git('config', 'user.email', 'review@example.test');
  const tracked = join(cwd, 'review.txt');
  await writeFile(tracked, 'before\n');
  git('add', 'review.txt');
  git('commit', '-m', 'base');
  const baseCommit = git('rev-parse', 'HEAD');
  await writeFile(tracked, 'after\n');
  git('add', 'review.txt');
  git('commit', '-m', 'review target');
  const headRef = git('rev-parse', 'HEAD');

  const requester = h.requester.bootstrap.attribution;
  expect(requester.accountId).not.toBe('custodian');
  const { comparison } = await runWithScmAccountScope(requester.accountId, () => captureScmComparison({
    cwd, sessionId: h.sessionId, source: { kind: 'revisionRange', baseOid: baseCommit, headOid: headRef },
  }));
  const acquired = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1',
    nativeRequester: { kind: 'isolated', requester, separationRequired: true } });
  if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error('Missing real Run snapshot');
  const snapshotId = acquired.result.snapshotId;
  const operation = { kind: 'execution_run.review_scm_scope.resolve_v1' as const, cwd,
    intentInput: { comparisonId: comparison.id, comparison } };
  const services = boundary.control?.agentRuntimeDaemonServices;
  if (!services) throw new Error('Missing production daemon service dispatch');
  const otherSessionId = 'other-persons-session';
  const foreign = await services.dispatch(AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
    context: { token: 'b'.repeat(43), sessionId: otherSessionId, executionRunSnapshotId: snapshotId }, operation }), {
    sessionId: otherSessionId, runner: { ...h.runner, snapshotIdentity: 'other-persons-runner' },
    retainedAgent: h.retainedAgent,
    trackedSession: { ...h.tracked, happySessionId: otherSessionId,
      requesterWorkAttributionV1: { ...requester, accountId: 'other-person' } },
    invocationContext: h.tracked.runnerAgentInvocationContext!, isCurrent: async () => true, signal: h.signal,
  });
  expect(foreign).toMatchObject({ ok: false, error: { code: 'execution_run_contribution_snapshot_unavailable' } });

  const preflight = async () => {
    const reply = await h.dispatch(operation, snapshotId);
    expect(reply).toMatchObject({ ok: true, result: { kind: 'execution_run.review_scm_scope',
      scope: { status: 'supported', repositoryRoot: cwd, selectedPaths: ['review.txt'] } } },
      JSON.stringify(reply));
    if (!reply.ok || reply.result.kind !== 'execution_run.review_scm_scope') throw new Error('Missing Review scope');
    return preflightDeepSecReviewScope({ mode: 'current_diff', scope: reply.result.scope, signal: h.signal });
  };
  try {
    const outsideSession = join(dirname(h.cwd), 'outside-session-workspace');
    const commitContext = { kind: 'execution_run.commit_message_context.resolve_v1' as const,
      workingDirectory: h.cwd, maxFiles: 20, maxTotalDiffChars: 60_000 };
    const commitTarget = { kind: 'execution_run.scm_commit_target.capture_v1' as const, cwd: h.cwd };
    for (const request of [{ ...operation, cwd: outsideSession }, { ...commitContext, workingDirectory: outsideSession },
      { ...commitTarget, cwd: outsideSession }]) {
      expect.soft(await h.dispatch(request, snapshotId), request.kind).toMatchObject({
        ok: false, error: { code: 'execution_run_contribution_snapshot_unavailable' },
      });
    }
    await writeFile(join(cwd, 'untracked.txt'), 'outside the committed comparison\n');
    await expect(preflight()).resolves.toBe('current_diff');
    await writeFile(tracked, 'dirty tracked checkout\n');
    await expect(preflight()).rejects.toThrow('uncommitted changes');
    git('add', 'review.txt');
    await expect(preflight()).rejects.toThrow('uncommitted changes');
    expect(await h.dispatch(commitContext, snapshotId)).toMatchObject({
      ok: true, result: { kind: 'execution_run.commit_message_context', context: { ok: true } },
    });
    expect(await h.dispatch(commitTarget, snapshotId)).toMatchObject({
      ok: true, result: { kind: 'execution_run.scm_commit_target', capture: { success: true } },
    });
  } finally {
    await h.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
  }
});

const holderPath = resolveSessionHolderExecutablePath();
const helperPath = resolveProcessCustodySupportExecutable('linux');
it.skipIf(process.platform !== 'linux' || !holderPath || !helperPath).each(['workspace', 'controller'] as const)(
  'reads the files of a Session on another computer there for its Runs (Agent in the %s)', async (agent) => {
    const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, false, undefined,
      undefined, { additionalPluginIds: ['happier.scm.backend.git'] });
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'run-guest-')));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const guestRoot = join(directory, 'project');
    // The Session's folder on this computer has a change of its own, which is never the reviewed one.
    for (const [root, changed] of [[h.cwd, 'here.txt'], [guestRoot, 'there.txt']] as const) {
      const git = (...args: string[]) => runScmExecutable(root, 'git', args);
      if (root === guestRoot) runScmExecutable(directory, 'git', ['init', 'project']);
      else git('init');
      git('config', 'user.name', 'Review Test');
      git('config', 'user.email', 'review@example.test');
      git('commit', '--allow-empty', '-m', 'base');
      await writeFile(join(root, changed), 'changed\n');
    }
    const lifetime = new AbortController();
    onTestFinished(() => lifetime.abort());
    const openChannel = (argv: readonly string[]) => {
      const child = spawn(argv[0]!, argv.slice(1), { stdio: ['pipe', 'pipe', 'ignore'] });
      return Duplex.from({ readable: child.stdout, writable: child.stdin });
    };
    const target = { id: 'managed:guest', lifetime: lifetime.signal, holderPath: holderPath!, helperPath: helperPath!,
      socketDirectory: directory, openChannel,
      exec: (command: string) => new Promise<{ status: number; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn('sh', ['-c', command], { stdio: ['ignore', 'pipe', 'ignore'] });
        let stdout = '';
        child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8'); });
        child.once('error', reject);
        child.once('close', status => resolve({ status: status ?? 1, stdout, stderr: '' }));
      }) } satisfies SessionHolderTarget & Record<string, unknown>;
    if (agent === 'workspace') {
      const primarySocketPath = join(directory, 'h.sock');
      const held = spawnSessionHolderChild({ executablePath: holderPath!, socketPath: primarySocketPath,
        command: 'sleep', args: ['600'], cwd: guestRoot, target });
      onTestFinished(() => held.terminateGroup({ graceMs: 100 }));
      await new Promise<void>((resolve, reject) => { held.once('spawn', () => resolve()); held.once('error', reject); });
      registerSessionTargetWorkspace({ sessionId: h.sessionId, lifetime: lifetime.signal, primarySocketPath, target,
        workspace: { hostRoot: h.cwd, targetRoot: guestRoot } });
    } else {
      const workspace = { v: 2, kind: 'managed', serverId: 'home', workspaceId: 'guest-checkout', managedId: 'guest',
        controller: { machineId: 'machine', installationId: 'installation' }, rootPath: guestRoot } as const;
      registerManagedWorkspaceTarget({ workspace, requesterAccountId: h.requester.bootstrap.attribution.accountId, target });
      h.tracked.happySessionMetadataFromLocalWebhook = { path: h.cwd, host: 'machine', homeDir: directory,
        happyHomeDir: directory, happyLibDir: directory, happyToolsDir: directory,
        sessionCreationCorrespondenceV1: SessionCreationCorrespondenceV1Schema.parse({ v: 1,
          sessionCreationTag: deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey: 'controller-agent' }),
          recipe: { execution: { machineId: 'machine', directory: { kind: 'path', path: h.cwd } },
            organization: { folderId: null, tagIds: [] },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null,
            configuration: null, connectedServices: null, capabilitySelection: null, transcriptStorage: null,
            terminal: null, agentSessionStartupInstructionsMarkerV1: null, checkout: null,
            inPlaceWorkspace: { ...workspace, agent: 'controller' } } }) };
    }
    const acquired = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1',
      nativeRequester: { kind: 'isolated', requester: h.requester.bootstrap.attribution, separationRequired: true } });
    if (!acquired.ok || acquired.result.kind !== 'execution_run.snapshot') throw new Error('Missing real Run snapshot');
    const snapshotId = acquired.result.snapshotId;
    try {
      const reply = await h.dispatch({ kind: 'execution_run.review_scm_scope.resolve_v1', cwd: h.cwd, intentInput: {} }, snapshotId);
      expect(reply, JSON.stringify(reply)).toMatchObject({ ok: true,
        result: { scope: { status: 'supported', selectedPaths: ['there.txt'] } } });
      if (agent === 'controller') {
        // Its folder can't be reached: say so. The computer the Agent runs on is no replacement.
        lifetime.abort();
        await expect(h.dispatch({ kind: 'execution_run.review_scm_scope.resolve_v1', cwd: h.cwd, intentInput: {} }, snapshotId))
          .resolves.toMatchObject({ ok: false, error: { code: 'workspace_target_unavailable' } });
      }
    } finally {
      await h.dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId });
    }
  }, 60_000);

it('binds retained Discussion subscriptions to the admitted Session Turn or isolated Run requester', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control);
  const broker = h.plugin.registry.stableEventsBroker;
  if (!broker) throw new Error('Missing installed daemon Host Event broker');
  const requester = h.requester.bootstrap.attribution;
  const owner = { serverId: requester.serverId, accountId: requester.accountId };
  const otherAccount = { ...owner, accountId: 'other-account' };
  const otherHome = { ...owner, serverId: 'other-home' };
  const target = { eventId: HAPPIER_DISCUSSION_INVALIDATED_HOST_EVENT_ID_V1, scope: { kind: 'account' } } as const;
  const admitTurn = (requester: typeof owner | null) => {
    const witness = { turnId: 'discussion-turn', inputId: 'discussion-input', userMessageSeq: 5, userMessageSeqs: [5],
      actionRequestAttributionV1: { requestRef: 'discussion-input', requester, origin: null,
        persona: { serverId: owner.serverId, sessionId: h.sessionId } } };
    Object.assign(h.tracked, { agentRuntimeDaemonServiceAdmittedTurnId: witness.turnId,
      agentRuntimeDaemonServiceAdmittedInputId: witness.inputId, agentRuntimeDaemonServiceAdmittedUserMessageSeq: witness.userMessageSeq,
      agentRuntimeDaemonServiceAdmittedUserMessageSeqs: witness.userMessageSeqs });
    return witness;
  };
  const acquire = async (withRequester: boolean) => {
    const result = await h.dispatch({ kind: 'execution_run.snapshot.acquire_v1',
      backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId },
      ...(withRequester ? { nativeRequester: { kind: 'isolated', requester, separationRequired: true } } : {}) });
    if (!result.ok || result.result.kind !== 'execution_run.snapshot') throw new Error('Missing real Run snapshot');
    return result.result.snapshotId;
  };
  const sessionWitness = admitTurn(owner);
  const unscopedWitness = admitTurn(null);
  const isolated = await acquire(true);
  const unknown = await acquire(false);
  const subscriptions = [
    { id: 'session-discussion', witness: sessionWitness },
    { id: 'unknown-session', witness: unscopedWitness },
    // A snapshot-backed Run cannot substitute its parent Session's current Turn.
    { id: 'isolated-discussion', snapshot: isolated, witness: admitTurn(otherAccount) },
    { id: 'unknown-run', snapshot: unknown, witness: sessionWitness },
  ];
  for (const { id, snapshot, witness } of subscriptions) {
    expect(await h.dispatch({ kind: 'plugin_services.prepare_v1', ...h.operationBase(id),
      ...(snapshot ? { executionRunCwd: h.cwd } : {}), witness }, snapshot)).toMatchObject({ ok: true });
    expect(await h.dispatch({ kind: 'plugin_events.host.subscribe.open_v1', ...h.operationBase(id),
      subscriptionId: id, target, witness }, snapshot)).toMatchObject({ ok: true });
  }
  const deliveries = new Map<string, Awaited<ReturnType<typeof h.dispatch>>>();
  const reads = subscriptions.map(({ id, snapshot }) => h.dispatch({ kind: 'plugin_services.subscription.next_v1',
    ...h.operationBase(id), subscriptionId: id }, snapshot).then(result => deliveries.set(id, result)));
  try {
    for (const [discussionId, accountAudience] of Object.entries({ foreignAccount: otherAccount, foreignHome: otherHome, owner })) {
      broker.publishHostEventEnvelope({ ...target, payload: { discussionId } }, { accountAudience });
    }
    for (const id of ['session-discussion', 'isolated-discussion']) {
      await vi.waitFor(() => {
        const reply = deliveries.get(id);
        if (!reply?.ok || reply.result.kind !== 'plugin_services.result_v1') throw new Error(`Missing Host Event delivery for ${id}`);
        expect(decodeRunnerDaemonPluginServiceWireValueV1(reply.result.value)).toMatchObject({
          kind: 'plugin_events.host.subscribe.event_v1', event: { payload: { t: 'object', value: { discussionId: { t: 'string', value: 'owner' } } } },
        });
      });
    }
    expect([...deliveries.keys()].sort()).toEqual(['isolated-discussion', 'session-discussion']);
  } finally {
    for (const { id, snapshot } of subscriptions) {
      await h.dispatch({ kind: 'plugin_services.close_v1', ...h.operationBase(id) }, snapshot);
    }
    await Promise.all(reads);
  }
});

it('preserves the real snapshot service failure and its diagnostic cause', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control);
  const services = boundary.control?.agentRuntimeDaemonServices;
  if (!services) throw new Error('Missing production daemon service dispatch');
  const privateText = 'PRIVATE_EXCEPTION_TEXT';
  const failures = [
    { error: new TypeError(privateText), code: 'runner_plugin_services_unavailable',
      cause: { code: 'TypeError', stage: 'dispatch' } },
    { error: new PluginError({ code: 'provider_model_not_found', message: privateText,
        details: { cause: { code: 'ENOENT', stage: 'registry_acquisition' } } }),
      code: 'provider_model_not_found', cause: { code: 'ENOENT', stage: 'registry_acquisition' } },
  ];
  for (const failure of failures) {
    // Cancellation is an OS boundary; all snapshot and failure projection logic remains real.
    const result = AgentRuntimeDaemonServiceResponseV1Schema.parse(await services.dispatch(
      AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
        context: { token: 'a'.repeat(43), sessionId: h.sessionId },
        operation: { kind: 'execution_run.snapshot.acquire_v1' } }),
      { sessionId: h.sessionId, runner: h.runner, retainedAgent: h.retainedAgent,
        trackedSession: h.tracked, invocationContext: h.tracked.runnerAgentInvocationContext!,
        isCurrent: async () => true, signal: AbortSignal.abort(failure.error) }));
    expect(result).toMatchObject({ ok: false, error: { code: failure.code, cause: failure.cause } });
    expect(JSON.stringify(result)).not.toContain(privateText);
  }
});

it('keeps exact Run service custody through rejected replacements and permits only close after snapshot release', async () => {
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control);
  const services = boundary.control?.agentRuntimeDaemonServices;
  if (!services) throw new Error('Missing production daemon service dispatch');
  const context = { sessionId: h.sessionId, runner: h.runner, retainedAgent: h.retainedAgent,
    trackedSession: h.tracked, invocationContext: h.tracked.runnerAgentInvocationContext!,
    isCurrent: async () => true, signal: h.signal };
  const dispatch = async (operation: AgentRuntimeDaemonServiceRequestV1['operation'], snapshotId?: string,
    activeContext = context) => AgentRuntimeDaemonServiceResponseV1Schema.parse(await services.dispatch(
      AgentRuntimeDaemonServiceRequestV1Schema.parse({ v: 1,
        context: { token: 'a'.repeat(43), sessionId: activeContext.sessionId,
          ...(snapshotId ? { executionRunSnapshotId: snapshotId } : {}) }, operation }), activeContext));
  const acquire = async (activeContext = context) => {
    const response = await dispatch({ kind: 'execution_run.snapshot.acquire_v1',
      backendTarget: { kind: 'backend', backendId: h.retainedAgent.agentId } }, undefined, activeContext);
    if (!response.ok || response.result.kind !== 'execution_run.snapshot') throw new Error('Missing real Run snapshot');
    return response.result.snapshotId;
  };
  const first = await acquire();
  const replacement = await acquire();
  const foreignParent = { ...context, sessionId: 'foreign-parent',
    trackedSession: { ...h.tracked, happySessionId: 'foreign-parent' } };
  const foreign = await acquire(foreignParent);
  const prepare = () => ({ kind: 'plugin_services.prepare_v1' as const,
    ...h.operationBase('resumed-run'), executionRunCwd: h.cwd });
  const read = () => ({ kind: 'plugin_storage.get_v1' as const,
    ...h.operationBase('resumed-run'), scope: 'ephemeral' as const, key: 'custody' });
  const close = () => ({ kind: 'plugin_services.close_v1' as const, ...h.operationBase('resumed-run') });
  const unavailableSnapshot = { ok: false, error: { code: 'execution_run_contribution_snapshot_unavailable' } };

  expect(await dispatch(prepare(), first)).toMatchObject({ ok: true });
  expect(await dispatch({ kind: 'plugin_storage.set_v1', ...h.operationBase('resumed-run'),
    scope: 'ephemeral', key: 'custody', value: { t: 'string', value: 'first-occurrence' } }, first)).toMatchObject({ ok: true });
  for (const rejected of [randomUUID(), foreign]) {
    expect(await dispatch(prepare(), rejected)).toMatchObject(unavailableSnapshot);
    // Rejection must preserve the actual invocation and its state, not merely
    // leave a retained authority row that no longer owns working services.
    expect(await dispatch(read(), first)).toMatchObject({ ok: true,
      result: { value: { t: 'string', value: 'first-occurrence' } } });
  }
  expect(await dispatch(prepare(), replacement)).toMatchObject({ ok: true });
  expect(await dispatch(close(), first)).toMatchObject({ ok: false,
    error: { code: 'plugin_services_invocation_unavailable' } });
  expect(await dispatch(read(), replacement)).toMatchObject({ ok: true });

  expect(await dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId: replacement })).toMatchObject({ ok: true });
  expect(await dispatch(read(), replacement)).toMatchObject(unavailableSnapshot);
  for (const activeContext of [foreignParent,
    { ...context, runner: { ...h.runner, snapshotIdentity: 'foreign-runner' } },
    { ...context, retainedAgent: { ...h.retainedAgent, pluginVersion: 'foreign-parent' } }]) {
    expect(await dispatch(close(), replacement, activeContext)).toMatchObject({ ok: false,
      error: { code: 'plugin_services_invocation_unavailable' } });
  }
  expect(await dispatch(close(), replacement)).toMatchObject({ ok: true });
  expect(await dispatch(close(), replacement)).toMatchObject({ ok: false,
    error: { code: 'plugin_services_invocation_unavailable' } });
  expect(await dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId: first })).toMatchObject({ ok: true });
  expect(await dispatch({ kind: 'execution_run.snapshot.release_v1', snapshotId: foreign }, undefined, foreignParent)).toMatchObject({ ok: true });
});
