import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunGetResultV1Schema, WorkflowRunListResultV1Schema, WorkflowRunStartResultV1Schema,
  WorkflowInvocationListResultV1Schema, WorkflowInvocationGetResultV1Schema, WorkflowInvocationRetryResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { createIsolatedFakeClaudeControlShim } from '../../src/testkit/fakeClaude';
import { readFakeClaudeRuntimeContinuityEvidence, waitForFakeClaudeRuntimeContinuityEffect } from '../../src/testkit/providers/fakeClaudeContinuity';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

const dirs = createRunDirs({ runLabel: 'workflow-kill-sessions' });
const features = { HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' };

it.each([
  ['direct', 'drain'], ['manual', 'drain'], ['scheduled', 'drain'],
  ['direct', 'crash'], ['scheduled', 'crash'],
] as const)('keeps one original input after a real %s restart (%s)', async (cause, stop) => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = dirs.testDir(cause + '-' + stop);
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    serverEnv: { ...features, HAPPIER_API_RATE_LIMITS_ENABLED: '0' } });
  onTestFinished(() => fixture.stop());
  const person = await fixture.createAccount('workflow-owner');
  await fixture.claimHomeOwner(person);
  const release = join(testDir, 'release');
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'), captureEnvironmentKeys: [],
    logFullStdin: true, scenario: 'daemon-runtime-continuity', runtimeContinuityReleaseFile: release });
  const machine = await fixture.enrollDaemon(person, { env: { ...features, HAPPIER_CLAUDE_PATH: agent.executablePath,
    ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' } });
  const project = { machineId: machine.target.machineId, directory: machine.workspaceDir };
  const act = async (id: ActionId, input: unknown) => {
    const result = await person.executeAsPerson(id, input, {
      externalActionTarget: { kind: 'machine', machineId: project.machineId, project },
    });
    if (!result.ok) throw new Error(id + ' refused: ' + result.errorCode);
    return result.result;
  };
  const marker = 'DAEMON_RUNTIME_CONTINUITY_HOLD_' + randomUUID();
  const definition = { version: 1, defaults: {
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
    permissionMode: 'read-only',
  }, blocks: [{ kind: 'step', id: 'rank', document: { text: marker, references: [], attachments: [] },
    input: [], result: { kind: 'text' } }] };
  let runId: string | undefined;
  let automationIdForRun: string | undefined;
  if (cause === 'direct') {
    runId = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), source: { kind: 'inline', definition },
    })).run.id;
  } else {
    const { set: { automationId } } = WorkflowTriggerWriteResultV1Schema.parse(await act('workflow.trigger.add', {
      project, target: { kind: 'inline', definition },
      trigger: { kind: 'schedule', enabled: true, schedule: cause === 'scheduled'
        ? { kind: 'interval', scheduleExpr: null, everyMs: 30_000, timezone: null }
        : { kind: 'cron', scheduleExpr: '0 0 1 1 *', everyMs: null, timezone: 'UTC' } },
    }));
    automationIdForRun = automationId;
    if (cause === 'manual') await act('workflow.trigger.run_now', { automationId });
    await waitFor(async () => {
      const result = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { automationId }));
      runId = result.runs.find(run => run.state === 'running')?.id;
      return runId !== undefined;
    }, { timeoutMs: 90_000, intervalMs: 1_000, failFast: true });
  }
  if (!runId) throw new Error('No Run started');
  const history = async () => WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list',
    { runId, includeContent: true })).invocationDetails?.find(row => row.progress.invocationPath.blockId === 'rank');
  const originalEffect = await waitForFakeClaudeRuntimeContinuityEffect({ logPath: agent.logPath, promptMarker: marker, timeoutMs: 65_000 });
  const original = await history();
  expect(original).toMatchObject({ index: { lifecycle: 'running' }, progress: { execution: { kind: 'session' } } });
  if (!original) throw new Error('No stored open step');
  const previous = machine.daemon.state;
  if (stop === 'drain') {
    const accepted = await daemonControlPostJson({
      port: previous.httpPort, path: '/stop', controlToken: previous.controlToken,
      body: { stopSessions: true }, timeoutMs: 30_000,
    });
    expect(accepted).toMatchObject({ status: 200, data: { status: 'stopping' } });
    await waitFor(() => machine.daemon.proc.child.exitCode !== null || machine.daemon.proc.child.signalCode !== null,
      { timeoutMs: 65_000, intervalMs: 100 });
    await machine.restart();
  } else {
    await machine.restart(async () => {});
    await writeFile(release, '');
  }
  expect(machine.daemon.state.pid).not.toBe(previous.pid);
  let parent = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
  await waitFor(async () => {
    parent = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
    return ['failed', 'interrupted', 'succeeded'].includes(parent.run.state);
  }, { timeoutMs: 80_000, intervalMs: 1_000, failFast: true });
  const step = await history();
  const opened = WorkflowInvocationGetResultV1Schema.parse(await act('workflow.run.invocations.get',
    { runId, invocationId: original.index.id }));
  const retry = opened.invocation.recoveryAvailability?.retry;
  const providerEffects = async () => (await readFakeClaudeRuntimeContinuityEvidence(agent.logPath)).providerEffectEntries
    .filter(effect => effect.sessionId === originalEffect.sessionId && effect.userTextPreview.includes(marker)).length;
  expect(await providerEffects()).toBe(1);
  if (stop === 'drain') {
    expect(parent.run.state).toBe('interrupted');
    expect(step).toMatchObject({ index: { lifecycle: 'needs_attention' },
      progress: { reason: { code: 'workflow_step_stopped_with_daemon' } } });
    expect(retry?.kind).toBe('available');
  }
  if (stop === 'drain' && cause === 'scheduled') {
    await waitFor(async () => {
      const result = WorkflowRunListResultV1Schema.parse(await act('workflow.run.list', { automationId: automationIdForRun }));
      return result.runs.some(run => run.id !== runId && run.state === 'running');
    }, { timeoutMs: 80_000, intervalMs: 1_000, failFast: true });
    expect(await providerEffects()).toBe(1);
  }
  if (stop === 'drain' && retry?.kind === 'available') {
    await writeFile(release, '');
    const readyRevision = parent.run.revision;
    const result = WorkflowInvocationRetryResultV1Schema.parse(await act('workflow.run.invocations.retry', {
      runId, expectedRevision: parent.run.revision, invocation: { recordId: original.index.id },
      causalInvocationIds: retry.causalInvocationIds, conversation: 'same_conversation', input: { kind: 'original' },
      ...(opened.invocation.progress.uncertainPriorEffects?.activity === 'stopped'
        ? { acknowledgeUncertainPriorEffects: true } : {}),
    }));
    expect(result.disposition).toBe('accepted');
    await waitFor(async () => {
      parent = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
      return parent.run.revision > readyRevision && ['failed', 'interrupted', 'succeeded'].includes(parent.run.state);
    }, { timeoutMs: 80_000, intervalMs: 1_000, failFast: true });
    expect(parent.run.state).toBe('succeeded');
    expect(await providerEffects()).toBe(2);
  }
}, 360_000);
