import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type {
  SessionSystemRecordReadRequestV1,
  SessionSystemRecordReadResultV1,
  SessionSystemRecordWriteRequestV1,
} from '@happier-dev/agents';
import {
  SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY,
  type SessionActivityHeadlineBundleV1,
  type SessionWorkStateV1,
  type WorkStatePublisher,
} from '@happier-dev/plugin-sdk/sessions/work-state';

import {
  createEventsFixture,
  createPluginContextFixture,
  createSdkExecFixture,
  createSessionHooksFixture,
  createTerminalHostFixture,
  expectRuntimeEnvelope,
} from '../../engine.testkit.js';
import { getClaudeProjectPath } from '../../../surfaces/sessions/handoff/path.js';
import { claudeHandoffSurface } from '../../../surfaces/sessions/handoff/providerOps.js';
import { createClaudeExternalSessionsContribution } from '../../../surfaces/sessions/external/contribution.js';
import { createClaudeNativeSessionRuntimeFromOperations } from '../../nativeRuntime.js';
import { createClaudeTodoWriteObserver } from '../../nativeServices.js';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createClaudeAgentSdkTurnOperations as createClaudeAgentSdkProviderOperations } from './session.js';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentSessionRuntimeEvent } from '@happier-dev/protocol/runtime';
import { bindClaudeAgentSdkFallbackSession, createClaudeAgentSdkTurnOperations } from './session.testkit.js';

/**
 * Agent-SDK runner parity for goals + Dynamic Workflows.
 *
 * The SDK runner consumes the live `query()` `SDKMessage` stream (workflow activity + the
 * system-init `/goal` capability) and side-follows the persisted transcript JSONL for the
 * file-only `goal_status` attachments. These tests assert the work-state ingress lands through
 * the real workflow/goal runtimes and the host record/metadata writers.
 */

const TWO_AGENT_PROGRESS: unknown[] = [
  { type: 'workflow_phase', index: 1, title: 'Research' },
  { type: 'workflow_phase', index: 2, title: 'Implementation' },
  { type: 'workflow_agent', agentId: 'agent_1', label: 'web_search', phaseIndex: 1, phaseTitle: 'Research', state: 'done' },
  { type: 'workflow_agent', agentId: 'agent_2', label: 'coder', phaseIndex: 2, phaseTitle: 'Implementation', state: 'running' },
];

describe('Claude agent-SDK session work-state ingress', () => {
  it('publishes a replacement TodoWrite list and its clear through the SDK stream', async () => {
    const exec = createSdkExecFixture();
    const publications: Parameters<WorkStatePublisher['publish']>[0][] = [];
    const publisher: WorkStatePublisher = {
      async publish(snapshot) {
        publications.push(snapshot);
        return { status: 'applied', sourceSequence: snapshot.sourceSequence, revision: String(snapshot.sourceSequence) };
      },
    };
    const operations = createClaudeAgentSdkProviderOperations({
      observeTodoWrite: createClaudeTodoWriteObserver({
        workState: { publisher: () => publisher },
        services: { logger: { warn: vi.fn() } },
      }),
      ctx: createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service }),
      directory: '/tmp/claude-todo-write',
      launchEnv: {},
      permissionMode: 'default',
      happierSessionId: 'claude-todo-write',
      enableSessionWorkState: true,
    });
    const todoWrite = (id: string, todos: unknown[]) => ({
      type: 'assistant', session_id: 'claude-todo-session', uuid: id, parent_tool_use_id: null,
      message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'TodoWrite', input: { todos } }] },
    });
    try {
      await operations.sendProviderTurnPrompt('Track work');
      const first = todoWrite('list', [{ content: 'Write tests', status: 'completed' }]);
      const clear = todoWrite('clear', []);
      await exec.emit(first);
      await exec.emit(todoWrite('repeated', [{ content: 'Write tests', status: 'completed' }]));
      await exec.emit({ ...todoWrite('child', [{ content: 'Child work', status: 'pending' }]), parent_tool_use_id: 'child-parent' });
      await exec.emit(clear);
      await exec.emit({ type: 'result', subtype: 'success', session_id: 'claude-todo-session' });
      await operations.waitForProviderTurnCompletion();
      expect(publications.map(publication => publication.items)).toEqual([
        [expect.objectContaining({ kind: 'todo', origin: 'vendor', title: 'Write tests', status: 'complete' })],
        [],
      ]);
    } finally {
      await operations.disposeProviderSession();
    }
  });

  it('refuses a native Goal command while the person turn still owns the SDK transport', async () => {
    const terminalHost = createTerminalHostFixture();
    const events = createEventsFixture();
    const exec = createSdkExecFixture();
    const operations = createClaudeAgentSdkProviderOperations({
      ctx: createPluginContextFixture(terminalHost.service, events.service, { exec: exec.service }),
      directory: '/tmp/claude-goal-busy',
      launchEnv: {},
      permissionMode: 'default',
      happierSessionId: 'claude-goal-busy',
      enableSessionWorkState: true,
    });
    try {
      operations.beginProviderTurn('person-turn');
      await expect(operations.sendProviderTurnPrompt('Person owns this turn')).resolves.toEqual({ kind: 'accepted' });
      if (!('setGoal' in operations) || typeof operations.setGoal !== 'function') {
        throw new Error('Running Claude SDK has no native Goal control');
      }
      await expect(operations.setGoal('Do not acknowledge a rejected native command')).resolves.toMatchObject({
        ok: false,
        errorCode: 'session_goal_control_inject_failed',
      });
    } finally {
      await operations.disposeProviderSession();
    }
  });

  it('publishes a Dynamic Workflow run (phases/agents) from the SDK stream and binds the host writers', async () => {
    const terminalHost = createTerminalHostFixture();
    const events = createEventsFixture();
    const exec = createSdkExecFixture();
    const systemRecords: SessionSystemRecordWriteRequestV1[] = [];
    let metadata: Record<string, unknown> = {};
    let persistedRunRecord: SessionSystemRecordReadResultV1 | null = {
      namespace: 'activity',
      kind: 'workflow_run.v1',
      localId: 'activity:workflow_run:v1:wf-tool-1',
      payload: {
        v: 1,
        projectionVersion: 1,
        runId: 'wf-tool-1',
        backendId: 'claude',
        agentId: 'claude',
        title: 'Implement Feature',
        status: 'active',
        workflowToolUseId: 'wf-tool-1',
        recordRevision: '7',
        updatedAt: 1,
        totalAgents: 0,
        completedAgents: 0,
        phases: [],
        agents: [],
      },
    };
    const writeSystemRecord = vi.fn(async (request: SessionSystemRecordWriteRequestV1) => {
      systemRecords.push(request);
      persistedRunRecord = {
        namespace: request.namespace,
        kind: request.kind,
        localId: request.localId,
        payload: request.payload,
      };
    });
    const publishHeadline = vi.fn(async (bundle: SessionActivityHeadlineBundleV1) => {
      // One mutation, both keys — the same merge the host performs.
      metadata = {
        ...metadata,
        sessionWorkflowActivityHeadlineV1: bundle.workflow,
        [SESSION_AGENT_ACTIVITY_HEADLINE_METADATA_KEY]: bundle.agentActivity,
      };
    });
    const readSystemRecord = vi.fn(async (
      request: SessionSystemRecordReadRequestV1,
    ): Promise<SessionSystemRecordReadResultV1 | null> => (
      request.localId === persistedRunRecord?.localId ? persistedRunRecord : null
    ));
    const ctx = createPluginContextFixture(terminalHost.service, events.service, {
      exec: exec.service,
      sessionWriteSystemRecord: writeSystemRecord,
      sessionReadSystemRecord: readSystemRecord,
      sessionPublishWorkflowHeadline: publishHeadline,
    });

    const sessionRuntime = await bindClaudeAgentSdkFallbackSession({
      ctx,
      sessionParams: {
        cwd: '/tmp/claude-project',
        sessionId: 'happy-session-1',
        permissionMode: 'default',
      },
    });
    const runtime = expectRuntimeEnvelope(sessionRuntime).operations;

    try {
      runtime.beginTurnLifecycle();
      await runtime.sendTurnPrompt('run a workflow');
      await vi.waitFor(() => {
        expect(exec.spawnClient).toHaveBeenCalledTimes(1);
      });

      await exec.emit({ type: 'system', subtype: 'init', session_id: 'claude-session-1' });
      await exec.emit({
        type: 'assistant',
        session_id: 'claude-session-1',
        uuid: 'uuid-wf-1',
        message: {
          role: 'assistant',
          content: [{
            type: 'tool_use',
            id: 'wf-tool-1',
            name: 'Workflow',
            input: { script: "export const meta = { name: 'Implement Feature' }" },
          }],
        },
      });
      await exec.emit({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'w1',
        tool_use_id: 'wf-tool-1',
        task_type: 'local_workflow',
        session_id: 'claude-session-1',
        workflow_progress: TWO_AGENT_PROGRESS,
      });
      await exec.emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'claude-session-1',
        num_turns: 1,
        total_cost_usd: 0,
        duration_ms: 10,
        duration_api_ms: 8,
      });
      await runtime.waitForTurnCompletion();

      await vi.waitFor(() => {
        expect(writeSystemRecord).toHaveBeenCalled();
      });

      // Record FIRST: a durable activity/workflow_run.v1 record keyed by the run id; the latest
      // write for the run carries the parsed phases and agents from the progress event.
      await vi.waitFor(() => {
        const latest = [...systemRecords].reverse().find((record) => record.localId.includes('wf-tool-1'));
        expect((latest?.payload as { totalAgents?: number } | undefined)?.totalAgents).toBe(2);
      });
      const runRecord = [...systemRecords].reverse().find((record) => record.localId.includes('wf-tool-1'));
      expect(runRecord?.namespace).toBe('activity');
      expect(runRecord?.kind).toBe('workflow_run.v1');
      const snapshot = runRecord?.payload as {
        runId: string;
        totalAgents: number;
        phases: unknown[];
        agents: unknown[];
      };
      expect(snapshot.totalAgents).toBe(2);
      expect(snapshot.phases).toHaveLength(2);
      expect(snapshot.agents).toHaveLength(2);
      // The SDK path observes the Workflow start and then the progress event as two material
      // changes, so a persisted revision 7 advances monotonically to the latest revision 9.
      expect(snapshot).toMatchObject({ recordRevision: '9' });
      expect(readSystemRecord).toHaveBeenCalledWith({
        namespace: 'activity',
        localId: 'activity:workflow_run:v1:wf-tool-1',
        reason: 'claude_workflow_activity_record_readback',
      });

      // Headline SECOND: the locked metadata key points at the run.
      await vi.waitFor(() => {
        const currentHeadline = metadata.sessionWorkflowActivityHeadlineV1 as
          | { activeRuns: Array<{ runId: string; totalAgents: number }> }
          | undefined;
        expect(currentHeadline?.activeRuns?.[0]?.totalAgents).toBe(2);
      });
      const headline = metadata.sessionWorkflowActivityHeadlineV1 as
        | { activeRuns: Array<{ runId: string; totalAgents: number }> }
        | undefined;
      expect(headline?.activeRuns?.[0]?.runId).toBe('wf-tool-1');
      expect(headline?.activeRuns?.[0]?.totalAgents).toBe(2);
    } finally {
      await runtime.resetOrDisposeRuntime().catch(() => undefined);
    }
  });

  it('flips a workflow run terminal on a system task_notification(status:completed)', async () => {
    const terminalHost = createTerminalHostFixture();
    const events = createEventsFixture();
    const exec = createSdkExecFixture();
    const systemRecords: SessionSystemRecordWriteRequestV1[] = [];
    const writeSystemRecord = vi.fn(async (request: SessionSystemRecordWriteRequestV1) => {
      systemRecords.push(request);
    });
    const ctx = createPluginContextFixture(terminalHost.service, events.service, {
      exec: exec.service,
      sessionWriteSystemRecord: writeSystemRecord,
      sessionPublishWorkflowHeadline: vi.fn(async () => undefined),
    });

    const sessionRuntime = await bindClaudeAgentSdkFallbackSession({
      ctx,
      sessionParams: {
        cwd: '/tmp/claude-project',
        sessionId: 'happy-session-1',
        permissionMode: 'default',
      },
    });
    const runtime = expectRuntimeEnvelope(sessionRuntime).operations;

    try {
      runtime.beginTurnLifecycle();
      await runtime.sendTurnPrompt('run a workflow');
      await vi.waitFor(() => {
        expect(exec.spawnClient).toHaveBeenCalledTimes(1);
      });

      await exec.emit({ type: 'system', subtype: 'init', session_id: 'claude-session-1' });
      await exec.emit({
        type: 'assistant',
        session_id: 'claude-session-1',
        uuid: 'uuid-wf-1',
        message: {
          role: 'assistant',
          content: [{
            type: 'tool_use',
            id: 'wf-tool-1',
            name: 'Workflow',
            input: { script: "export const meta = { name: 'Implement Feature' }" },
          }],
        },
      });
      await exec.emit({
        type: 'system',
        subtype: 'task_progress',
        task_id: 'w1',
        tool_use_id: 'wf-tool-1',
        task_type: 'local_workflow',
        session_id: 'claude-session-1',
        workflow_progress: TWO_AGENT_PROGRESS,
      });
      await exec.emit({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'w1',
        tool_use_id: 'wf-tool-1',
        session_id: 'claude-session-1',
        status: 'completed',
        summary: 'workflow finished',
      });
      await exec.emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: 'claude-session-1',
        num_turns: 1,
        total_cost_usd: 0,
        duration_ms: 10,
        duration_api_ms: 8,
      });
      await runtime.waitForTurnCompletion();

      await vi.waitFor(() => {
        const last = [...systemRecords].reverse().find((record) => record.localId.includes('wf-tool-1'));
        expect((last?.payload as { status?: string } | undefined)?.status).toBe('complete');
      });
    } finally {
      await runtime.resetOrDisposeRuntime().catch(() => undefined);
    }
  });

  it('does not let a stdout acknowledgment move Goal settlement ahead of the ordered native command echo', async () => {
    const exec = createSdkExecFixture();
    const providerSessionId = 'claude-goal-ordering';
    const baseDir = await mkdtemp(join(tmpdir(), 'claude-sdk-goal-ordering-'));
    const configDir = join(baseDir, '.claude');
    const cwd = join(baseDir, 'project');
    await mkdir(cwd, { recursive: true });
    const transcriptPath = join(getClaudeProjectPath(cwd, configDir), `${providerSessionId}.jsonl`);
    await mkdir(dirname(transcriptPath), { recursive: true });
    await writeFile(transcriptPath, '');
    const snapshots: SessionWorkStateV1[] = [];
    const operations = createClaudeAgentSdkProviderOperations({
      ctx: createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, { exec: exec.service }),
      directory: cwd, launchEnv: { CLAUDE_CONFIG_DIR: configDir }, permissionMode: 'default',
      happierSessionId: 'goal-ordering', enableSessionWorkState: true,
      publishGoalWorkState: snapshot => { snapshots.push(snapshot); },
    });
    try {
      await operations.sendProviderTurnPrompt('Establish native Goal capability');
      await exec.emit({ type: 'system', subtype: 'init', session_id: providerSessionId, slash_commands: ['goal'] });
      await exec.emit({ type: 'result', subtype: 'success', session_id: providerSessionId });
      await operations.waitForProviderTurnCompletion();
      if (!operations.setGoal) throw new Error('Expected native Goal control');
      let settled = false;
      const goal = operations.setGoal('Same objective').then(result => { settled = true; return result; });
      await vi.waitFor(() => expect(exec.written.filter(record =>
        record && typeof record === 'object' && Reflect.get(record, 'type') === 'user')).toHaveLength(2));
      const command = exec.written.findLast(record =>
        record && typeof record === 'object' && Reflect.get(record, 'type') === 'user');
      if (!command || typeof command !== 'object') throw new Error('Expected Goal user record');
      const uuid: unknown = Reflect.get(command, 'uuid');
      if (typeof uuid !== 'string') throw new Error('Expected Goal native UUID');
      await exec.emit({ ...command, uuid, type: 'user', isReplay: true, parent_tool_use_id: null, session_id: providerSessionId });
      const sentinel = (id: string) => ({ type: 'attachment', uuid: id, sessionId: providerSessionId,
        attachment: { type: 'goal_status', sentinel: true, met: false, condition: 'Same objective' } });
      await appendFile(transcriptPath, `${JSON.stringify(sentinel('old-sentinel'))}\n`);
      await vi.waitFor(() => expect(snapshots.some(snapshot => snapshot.items.some(item => item.vendorRef === 'old-sentinel'))).toBe(true));
      expect(settled).toBe(false);
      await appendFile(transcriptPath, [sentinel('new-sentinel'), {
        type: 'user', uuid, sessionId: providerSessionId, parentUuid: 'new-sentinel',
        message: { role: 'user', content: '<command-name>/goal</command-name><command-args>Same objective</command-args>' },
      }].map(row => JSON.stringify(row)).join('\n') + '\n');
      await expect(goal).resolves.toBeUndefined();
      expect(snapshots.at(-1)?.items).toEqual([expect.objectContaining({ vendorRef: 'new-sentinel', title: 'Same objective' })]);
    } finally {
      await operations.disposeProviderSession();
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it('uses a persisted Goal and checkpoints only main-thread usage from the live SDK', async () => {
    const terminalHost = createTerminalHostFixture();
    const events = createEventsFixture();
    const exec = createSdkExecFixture();

    const providerSessionId = 'claude-provider-session-goal';
    const baseDir = await mkdtemp(join(tmpdir(), 'claude-sdk-goal-'));
    const configDir = join(baseDir, '.claude');
    const cwd = join(baseDir, 'project');
    await mkdir(cwd, { recursive: true });
    const transcriptPath = join(getClaudeProjectPath(cwd, configDir), `${providerSessionId}.jsonl`);
    await mkdir(dirname(transcriptPath), { recursive: true });
    const goalRow = {
      type: 'attachment',
      uuid: 'goal-row-1',
      sessionId: providerSessionId,
      attachment: { type: 'goal_status', met: false, condition: 'Ship the SDK goal parity' },
    };
    await writeFile(transcriptPath, `${JSON.stringify(goalRow)}\n`, 'utf8');

    const goalSnapshots: SessionWorkStateV1[] = [];
    const ctx = createPluginContextFixture(terminalHost.service, events.service, {
      exec: exec.service,
    });

    const readIdleReleaseMs = vi.fn(async () => 40);
    const sessionRuntime = createClaudeAgentSdkTurnOperations({
      ctx,
      directory: cwd,
      launchEnv: { CLAUDE_CONFIG_DIR: configDir },
      readIdleReleaseMs,
      permissionMode: 'default',
      happierSessionId: 'happy-session-goal',
      publishTranscriptMessages: true,
      enableSessionWorkState: true,
      publishGoalWorkState: (snapshot) => { goalSnapshots.push(snapshot); },
    });
    const runtime = expectRuntimeEnvelope(sessionRuntime).operations;

    try {
      runtime.beginTurnLifecycle();
      await runtime.sendTurnPrompt('set a goal');
      await vi.waitFor(() => {
        expect(exec.spawnClient).toHaveBeenCalledTimes(1);
      });

      // Learning the provider session id arms the narrow goal_status JSONL tail.
      await exec.emit({ type: 'system', subtype: 'init', session_id: providerSessionId });

      await vi.waitFor(() => {
        const workState = goalSnapshots.at(-1);
        const goalItem = workState?.items?.find((item) => item.id === 'goal:claude');
        expect(goalItem).toMatchObject({ kind: 'goal', status: 'active' });
      });

      const beforeUsage = goalSnapshots.length;
      const assistant = (parentToolUseId: string | null, output: number, stopReason: string) => ({
        type: 'assistant', uuid: 'usage-' + output, session_id: providerSessionId, parent_tool_use_id: parentToolUseId,
        message: { id: 'message-' + output, role: 'assistant', stop_reason: stopReason,
          usage: { input_tokens: 1, output_tokens: output }, content: [{ type: 'text', text: 'Checking progress.' }] },
      });
      await exec.emit(assistant(null, 2, 'tool_use'));
      await exec.emit(assistant('toolu-child', 40, 'end_turn'));
      await exec.emit(assistant(null, 3, 'end_turn'));

      const dispose = vi.spyOn(await exec.spawnClient.mock.results[0]!.value, 'dispose');
      await exec.emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: providerSessionId,
        num_turns: 1,
        total_cost_usd: 0,
        duration_ms: 10,
        duration_api_ms: 8,
      });
      await runtime.waitForTurnCompletion();
      await vi.waitFor(() => expect(goalSnapshots.slice(beforeUsage).map(snapshot =>
        snapshot.items.find(item => item.kind === 'goal')?.tokensUsed,
      )).toEqual([7]));
      await vi.waitFor(() => expect(readIdleReleaseMs.mock.calls.length).toBeGreaterThan(1));
      expect(dispose).not.toHaveBeenCalled();
    } finally {
      await runtime.resetOrDisposeRuntime().catch(() => undefined);
    }
  });
});


describe('SDK workflow hook resumption', () => {
  it('settles the SDK reply while ordered source history is still opening', async () => {
    const exec = createSdkExecFixture();
    const hooks = createSessionHooksFixture();
    const history = Promise.withResolvers<{ dispose: () => Promise<void> }>();
    const historyHandle = { dispose: vi.fn(async () => {}) };
    const followSource = vi.fn(() => history.promise);
    const baseCtx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service);
    let proof: Parameters<NonNullable<typeof baseCtx.agentRuntime.transcripts.fileFollow>['follow']>[0] | undefined;
    const ctx = createPluginContextFixture(createTerminalHostFixture().service, createEventsFixture().service, {
      exec: exec.service, sessionHooks: hooks.service,
      transcripts: { ...baseCtx.agentRuntime.transcripts, followSource, fileFollow: { follow: async request => {
        proof = request;
        return { id: 'proof', close: async () => {}, drainNow: async () => {} };
      } } },
    });
    const operations = createClaudeAgentSdkProviderOperations({
      ctx, directory: '/tmp/claude-project', launchEnv: {}, happierSessionId: 'happy-pending-history',
      permissionMode: 'default', enableSessionResumability: true, enableSessionWorkState: true,
    });
    const context = { session: { services: {
      activeInput: { bind: () => ({ dispose() {} }) }, models: { bind: () => ({ dispose() {} }) },
    } } } as unknown as AgentSessionRuntimeContext;
    const session = createClaudeNativeSessionRuntimeFromOperations(operations,
      { kind: 'create', sessionId: 'happy-pending-history', cwd: '/tmp/claude-project' }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = session.watch(event => events.push(event));
    const nativeId = 'claude-pending-history';
    const prompt = 'Please reply OK';
    try {
      await session.send({ inputIds: ['pending-history-input'], input: { text: prompt },
        delivery: { kind: 'newTurn', turnId: 'pending-history-turn' } });
      const hook = hooks.service.startServer.mock.calls[0]?.[0]?.onSessionHook;
      if (!hook) throw new Error('Session hook server did not start');
      await hook(nativeId, { hook_event_name: 'SessionStart', session_id: nativeId,
        source: 'startup', transcript_path: '/tmp/claude-project/claude-pending-history.jsonl' });
      await hook(nativeId, { hook_event_name: 'UserPromptSubmit', session_id: nativeId, prompt });
      if (!proof) throw new Error('Missing native transcript proof follower');
      const observed = proof.onLine({ line: JSON.stringify({ type: 'user', sessionId: nativeId,
        message: { role: 'user', content: prompt } }), sourcePath: proof.path, sequence: 1 });
      await vi.waitFor(() => expect(followSource).toHaveBeenCalledOnce());
      await exec.emit({ type: 'assistant', session_id: nativeId, uuid: 'answer',
        message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }] } });
      await exec.emit({ type: 'result', subtype: 'success', is_error: false, result: 'OK',
        session_id: nativeId, queued_turn_count: 0, usage: {}, modelUsage: {} });
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({
        kind: 'turn-complete', turnId: 'pending-history-turn',
      })));
      expect(events).toContainEqual(expect.objectContaining({
        kind: 'provider-session-id', providerSessionId: nativeId, nativeSessionLogPath: proof.path,
      }));
      history.resolve(historyHandle);
      await observed;
    } finally {
      history.resolve(historyHandle);
      subscription.dispose();
      await session.dispose();
    }
    expect(historyHandle.dispose).toHaveBeenCalledOnce();
  });

  it('exports the SDK Session transcript after accepted-prompt follow identity admission fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'claude-follow-acquire-'));
    const providerSessionId = 'claude-follow-acquire';
    const configDir = join(root, 'session-config');
    const otherConfigDir = join(root, 'daemon-config');
    const transcriptPath = join(getClaudeProjectPath(root, configDir), `${providerSessionId}.jsonl`);
    const otherTranscriptPath = join(getClaudeProjectPath(root, otherConfigDir), `${providerSessionId}.jsonl`);
    await mkdir(dirname(transcriptPath), { recursive: true });
    await mkdir(dirname(otherTranscriptPath), { recursive: true });
    await writeFile(transcriptPath, '');
    const terminalHost = createTerminalHostFixture();
    const exec = createSdkExecFixture();
    const sessionHooks = createSessionHooksFixture();
    const baseCtx = createPluginContextFixture(terminalHost.service, createEventsFixture().service);
    const signal = new AbortController().signal;
    const externalSessions = createClaudeExternalSessionsContribution();
    let sourceAvailable = false;
    const followSource = vi.fn(async () => {
      const linked = await externalSessions.resolveLinkIdentity({
        source: { kind: 'claudeConfig', configDir: sourceAvailable ? configDir : otherConfigDir },
        remoteSessionId: providerSessionId,
        signal, maxSerializedBytes: 1024 * 1024, deadlineAtMs: Date.now() + 30_000,
      });
      if (!linked.ok) {
        expect(linked.code).toBe('candidate_not_found');
        throw Object.assign(new Error('Terminal transcript follow admission failed (bind): plugin_external_follow_identity_unavailable'), {
          code: 'native_agent_terminal_transcript_follow_admission_failed',
          followCode: 'plugin_external_follow_identity_unavailable', phase: 'bind', retryable: true,
        });
      }
      return { dispose: async () => {} };
    });
    const ctx = createPluginContextFixture(terminalHost.service, createEventsFixture().service, {
      exec: exec.service, sessionHooks: sessionHooks.service,
      transcripts: { ...baseCtx.agentRuntime.transcripts, followSource },
    });
    const operations = createClaudeAgentSdkProviderOperations({
      ctx, directory: root, happierSessionId: 'happy-follow-acquire', launchEnv: { CLAUDE_CONFIG_DIR: configDir },
      permissionMode: 'default', enableSessionWorkState: true, enableSessionResumability: true,
    });
    const context = {
      services: { exec: exec.service, logger: ctx.logger },
      session: { services: {
        activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
        models: { bind: () => ({ dispose() {} }) },
      } },
    } as unknown as AgentSessionRuntimeContext;
    const session = createClaudeNativeSessionRuntimeFromOperations(operations, {
      kind: 'create', sessionId: 'happy-follow-acquire', cwd: root,
      launchEnvironment: { values: { CLAUDE_CONFIG_DIR: configDir }, unset: [] },
      runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: { backendMode: 'agentSdk' } },
    }, context);
    const events: AgentSessionRuntimeEvent[] = [];
    const subscription = session.watch(event => events.push(event));
    vi.stubEnv('CLAUDE_CONFIG_DIR', otherConfigDir);
    vi.stubEnv('HAPPIER_E2E_FAKE_CLAUDE_LOG', '');
    vi.stubEnv('HAPPY_E2E_FAKE_CLAUDE_LOG', '');
    try {
      operations.beginProviderTurn('follow-acquire-turn');
      await operations.sendProviderTurnPrompt('reply OK only');
      await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledOnce());
      const hook = sessionHooks.service.startServer.mock.calls[0]?.[0]?.onSessionHook;
      if (!hook) throw new Error('Session hook server was not started');
      await hook(providerSessionId, { hook_event_name: 'SessionStart', session_id: providerSessionId,
        source: 'startup', transcript_path: transcriptPath });
      await hook(providerSessionId, { hook_event_name: 'UserPromptSubmit', session_id: providerSessionId,
        prompt: 'reply OK only' });
      await appendFile(transcriptPath, JSON.stringify({ type: 'user', sessionId: providerSessionId,
        message: { content: 'reply OK only' } }) + '\n');
      await vi.waitFor(() => expect(followSource).toHaveBeenCalledOnce());
      await expect(followSource.mock.results[0]?.value).rejects.toMatchObject({
        phase: 'bind', followCode: 'plugin_external_follow_identity_unavailable',
      });
      await exec.emit({ type: 'assistant', session_id: providerSessionId,
        message: { role: 'assistant', content: [{ type: 'text', text: 'OK.' }] } });
      expect(events.filter(event => event.kind === 'runtime-activity-snapshot').at(-1)).toMatchObject({ state: 'unknown' });
      await exec.emit({ type: 'result', subtype: 'success', is_error: false, result: 'OK.',
        session_id: providerSessionId, num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
      await expect(operations.waitForProviderTurnCompletion()).resolves.toBeUndefined();
      // The computer may sleep now: history that can't be followed says nothing about work that still runs.
      expect(events.filter(event => event.kind === 'runtime-activity-snapshot').at(-1))
        .toMatchObject({ state: 'idle', activeCount: 0 });
      expect(followSource).toHaveBeenCalledOnce();
      expect(events.some(event => event.kind === 'runtime-ended')).toBe(false);
      const exportInput = {
        sessionId: providerSessionId,
        metadata: { path: root, runtimeDescriptorV1: session.runtimeDescriptorV1 },
        directory: root,
      };
      const exportContext = { signal, maxSerializedBytes: 1024 * 1024, deadlineAtMs: Date.now() + 30_000 };
      expect(await claudeHandoffSurface.exportBundle(exportInput, exportContext)).toMatchObject({
        ok: true, value: { bundle: { remoteSessionId: providerSessionId, transcriptFile: { filePath: await realpath(transcriptPath) } } },
      });
      sourceAvailable = true;
      operations.beginProviderTurn('follow-acquire-next-turn');
      await operations.sendProviderTurnPrompt('reply OK again');
      // The same process takes the next prompt (no new SessionStart); the prompt retries the baseline.
      expect(exec.spawnClient).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(followSource).toHaveBeenCalledTimes(2));
      await expect(followSource.mock.results[1]?.value).resolves.toMatchObject({ dispose: expect.any(Function) });
      await exec.emit({ type: 'result', subtype: 'success', is_error: false, result: 'OK.',
        session_id: providerSessionId, num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
      await expect(operations.waitForProviderTurnCompletion()).resolves.toBeUndefined();
      await vi.waitFor(() => expect(events.filter(event => event.kind === 'runtime-activity-snapshot').at(-1))
        .toMatchObject({ state: 'idle', activeCount: 0 }));
      await rm(transcriptPath);
      await writeFile(otherTranscriptPath, '{}\n');
      expect(await claudeHandoffSurface.exportBundle(exportInput, exportContext)).toMatchObject({
        ok: false, code: 'handoff_failed', diagnostics: [{ code: 'transcript_missing', details: { pathKind: 'transcript_file' } }],
      });
    } finally {
      vi.unstubAllEnvs();
      subscription.dispose();
      await session.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([
    { outcome: 'unavailable', recover: false, nativeLoss: false },
    { outcome: 'recovered', recover: true, nativeLoss: false },
    { outcome: 'recovered with native observation loss', recover: true, nativeLoss: true },
    { outcome: 'recovered then source follow lost', recover: true, nativeLoss: false, sourceLoss: true },
  ])('keeps ordered baseline failure scoped when $outcome', async ({ recover, nativeLoss, sourceLoss = false }) => {
    const terminalHost = createTerminalHostFixture();
    const exec = createSdkExecFixture();
    const sessionHooks = createSessionHooksFixture();
    const baselineFailure = new Error('plugin_external_sources_reconfiguring');
    let sourceAvailable = false;
    let failSource!: (error: Error) => void;
    const failure = new Promise<Error>(resolve => { failSource = resolve; });
    const baseCtx = createPluginContextFixture(terminalHost.service, createEventsFixture().service);
    const ctx = createPluginContextFixture(terminalHost.service, createEventsFixture().service, {
      exec: exec.service, sessionHooks: sessionHooks.service,
      transcripts: { ...baseCtx.agentRuntime.transcripts,
        followSource: vi.fn(async () => {
          if (!sourceAvailable) throw baselineFailure;
          return { failure, dispose: async () => {} };
        }) },
    });
    const runtime = createClaudeAgentSdkProviderOperations({
      ctx, directory: '/tmp/claude-project', happierSessionId: 'happy-sdk-history-failed',
      launchEnv: {}, permissionMode: 'default', enableSessionWorkState: true, enableSessionResumability: true,
    });
    // Host service registration is an external boundary; the native adapter and ledger stay real.
    const context = { session: { services: {
      activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
      models: { bind: () => ({ dispose() {} }) },
    } } } as unknown as AgentSessionRuntimeContext;
    const session = createClaudeNativeSessionRuntimeFromOperations(runtime, {
      kind: 'create', sessionId: 'happy-sdk-history-failed', cwd: '/tmp/claude-project',
    }, context);
    const activityEvents: AgentSessionRuntimeEvent[] = [];
    const subscription = session.watch(event => activityEvents.push(event));
    try {
      runtime.beginProviderTurn('sdk-resume');
      await runtime.sendProviderTurnPrompt('resume workers');
      await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledTimes(1));
      const hookRequest = sessionHooks.service.startServer.mock.calls[0]?.[0];
      if (!hookRequest?.onSessionHook) throw new Error('session hook server was not started');
      await expect(hookRequest.onSessionHook('claude-provider-session-1', {
        hook_event_name: 'SessionStart', session_id: 'claude-provider-session-1', source: 'resume',
        transcript_path: '/tmp/claude-provider-session-1.jsonl',
      })).resolves.toBeUndefined();
      await vi.waitFor(() => expect(activityEvents.at(-1)).toMatchObject({
        kind: 'runtime-activity-snapshot', state: 'unknown', activeCount: 0,
      }));
      if (nativeLoss) await exec.emit({ type: 'system', subtype: 'hook_response',
        hook_event: 'SubagentStop', outcome: 'error', session_id: 'claude-provider-session-1' });
      if (recover) {
        sourceAvailable = true;
        // The same authenticated source binding retries; no replacement identity or loss reset.
        await hookRequest.onSessionHook('claude-provider-session-1', {
          hook_event_name: 'SessionStart', session_id: 'claude-provider-session-1', source: 'resume',
          transcript_path: '/tmp/claude-provider-session-1.jsonl',
        });
      }
      await exec.emit({ type: 'result', subtype: 'success', is_error: false, result: 'done',
        session_id: 'claude-provider-session-1', queued_turn_count: 0,
        num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
      await runtime.waitForProviderTurnCompletion();
      expect(activityEvents.filter(event => event.kind === 'runtime-activity-snapshot').at(-1)).toMatchObject({ kind: 'runtime-activity-snapshot',
        state: nativeLoss ? 'unknown' : 'idle', activeCount: 0 });
      if (sourceLoss) {
        runtime.beginProviderTurn('sdk-after-loss');
        await runtime.sendProviderTurnPrompt('go on');
        failSource(new Error('source channel lost after admission'));
        await vi.waitFor(() => expect(activityEvents.filter(event => event.kind === 'runtime-activity-snapshot').at(-1))
          .toMatchObject({ state: 'unknown', activeCount: 0 }));
        await exec.emit({ type: 'result', subtype: 'success', is_error: false, result: 'done',
          session_id: 'claude-provider-session-1', queued_turn_count: 0,
          num_turns: 1, total_cost_usd: 0, duration_ms: 10, duration_api_ms: 8 });
        await runtime.waitForProviderTurnCompletion();
        expect(activityEvents.filter(event => event.kind === 'runtime-activity-snapshot').at(-1))
          .toMatchObject({ state: 'idle', activeCount: 0 });
        expect(activityEvents.some(event => event.kind === 'runtime-ended')).toBe(false);
      }
    } finally { subscription.dispose(); await session.dispose(); }
  });

  it.each(['paused', 'attended'] as const)('replaces a failed transcript observer on the next prompt into the %s SDK process', async (mode) => {
    const exec = createSdkExecFixture();
    const sessionHooks = createSessionHooksFixture();
    const terminal = createTerminalHostFixture();
    const events = createEventsFixture();
    const baseCtx = createPluginContextFixture(terminal.service, events.service);
    const activeObservers = new Set<object>();
    let failSource!: (error: Error) => void;
    const failure = new Promise<Error>(resolve => { failSource = resolve; });
    const firstObserver = {
      failure,
      dispose: async () => { activeObservers.delete(firstObserver); },
    };
    const nextObserver = {
      dispose: async () => { activeObservers.delete(nextObserver); },
    };
    const followSource = vi.fn(async (_input: { providerSessionId: string }) => {
      const observer = followSource.mock.calls.length === 1 ? firstObserver : nextObserver;
      activeObservers.add(observer);
      return observer;
    });
    const ctx = createPluginContextFixture(terminal.service, events.service, {
      exec: exec.service, sessionHooks: sessionHooks.service,
      transcripts: { ...baseCtx.agentRuntime.transcripts, followSource },
    });
    const runtime = createClaudeAgentSdkProviderOperations({
      ctx, directory: '/tmp/claude-project', happierSessionId: 'happy-sdk-rebind',
      launchEnv: {}, permissionMode: 'default', enableSessionWorkState: true,
    });
    const sessionId = 'claude-provider-session-1';
    try {
      runtime.beginProviderTurn('first-turn');
      await expect(runtime.sendProviderTurnPrompt('start work')).resolves.toEqual({ kind: 'accepted' });
      const hook = sessionHooks.service.startServer.mock.calls[0]?.[0]?.onSessionHook;
      if (!hook) throw new Error('session hook server was not started');
      await hook(sessionId, {
        hook_event_name: 'SessionStart', session_id: sessionId, source: 'resume',
        transcript_path: '/tmp/claude-provider-session-1.jsonl',
      });
      await vi.waitFor(() => expect(activeObservers).toEqual(new Set([firstObserver])));
      if (mode === 'attended') {
        await exec.emit({ type: 'system', subtype: 'task_started', task_id: 'worker',
          task_type: 'local_agent', is_backgrounded: true, session_id: sessionId });
      }
      await exec.emit({ type: 'result', subtype: 'success', is_error: false, result: 'done',
        session_id: sessionId, queued_turn_count: 0 });
      await runtime.waitForProviderTurnCompletion();

      failSource(new Error('source channel closed'));
      runtime.beginProviderTurn('next-turn');
      await expect(runtime.sendProviderTurnPrompt('continue work')).resolves.toEqual({ kind: 'accepted' });
      await vi.waitFor(() => expect(activeObservers).toEqual(new Set([nextObserver])));
      expect(followSource.mock.calls.map(([input]) => input.providerSessionId)).toEqual([sessionId, sessionId]);
      expect(exec.spawnClient).toHaveBeenCalledTimes(1);
      expect(exec.written.filter(row => row && typeof row === 'object' && Reflect.get(row, 'type') === 'user'))
        .toEqual([expect.objectContaining({ message: expect.objectContaining({ content: 'start work' }) }),
          expect.objectContaining({ message: expect.objectContaining({ content: 'continue work' }) })]);
    } finally { await runtime.disposeProviderSession(); }
  });

  it('follows the conversation /branch copied into a new log as history', async () => {
    const terminalHost = createTerminalHostFixture();
    const exec = createSdkExecFixture();
    const sessionHooks = createSessionHooksFixture();
    const baseCtx = createPluginContextFixture(terminalHost.service, createEventsFixture().service);
    const followSource = vi.fn(async (_input: object) => ({ dispose: async () => {} }));
    const ctx = createPluginContextFixture(terminalHost.service, createEventsFixture().service, {
      exec: exec.service, sessionHooks: sessionHooks.service,
      transcripts: { ...baseCtx.agentRuntime.transcripts, followSource },
    });
    const runtime = createClaudeAgentSdkProviderOperations({
      ctx, directory: '/tmp/claude-project', happierSessionId: 'happy-sdk-branch',
      launchEnv: {}, permissionMode: 'default', enableSessionWorkState: true, enableSessionResumability: true,
    });
    // Host registration services are genuine boundaries; the SDK operations and adapter stay real.
    const session = createClaudeNativeSessionRuntimeFromOperations(runtime, {
      kind: 'create', sessionId: 'happy-sdk-branch', cwd: '/tmp/claude-project',
    }, { session: { services: {
      activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
      models: { bind: () => ({ dispose() {} }) },
    } } } as unknown as AgentSessionRuntimeContext);
    try {
      runtime.beginProviderTurn('sdk-branch');
      await runtime.sendProviderTurnPrompt('hello');
      await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledTimes(1));
      const hook = sessionHooks.service.startServer.mock.calls[0]?.[0]?.onSessionHook;
      if (!hook) throw new Error('session hook server was not started');
      await hook('native-first', { hook_event_name: 'SessionStart', session_id: 'native-first', source: 'startup',
        transcript_path: '/tmp/native-first.jsonl' });
      await hook('native-branch', { hook_event_name: 'SessionStart', session_id: 'native-branch', source: 'fork',
        transcript_path: '/tmp/native-branch.jsonl' });
      await vi.waitFor(() => expect(followSource).toHaveBeenCalledWith(
        expect.objectContaining({ providerSessionId: 'native-branch', replay: 'historical' })));
    } finally { await session.dispose(); }
  });

  it('reconciles a native restart across failed admission before ordered SDK resume history', async () => {
    const terminalHost = createTerminalHostFixture();
    const exec = createSdkExecFixture();
    const sessionHooks = createSessionHooksFixture();
    const records: unknown[] = [];
    let replayHistory: (() => Promise<void>) | undefined;
    let receiveNativeRestart: (() => Promise<void>) | undefined;
    let rejectFirstAdmission = true;
    const baselineFailure = new Error('plugin_external_sources_reconfiguring');
    const baseCtx = createPluginContextFixture(terminalHost.service, createEventsFixture().service);
    const ctx = createPluginContextFixture(terminalHost.service, createEventsFixture().service, {
      exec: exec.service, sessionHooks: sessionHooks.service,
      transcripts: { ...baseCtx.agentRuntime.transcripts, followSource: vi.fn(async () => {
        if (rejectFirstAdmission) {
          rejectFirstAdmission = false;
          await receiveNativeRestart?.();
          throw baselineFailure;
        }
        await replayHistory?.();
        return { dispose: vi.fn(async () => undefined) };
      }) },
      sessionWriteSystemRecord: vi.fn(async (request: SessionSystemRecordWriteRequestV1) => { records.push(request.payload); }),
    });
    const runtime = createClaudeAgentSdkProviderOperations({
      ctx, directory: '/tmp/claude-project', happierSessionId: 'happy-sdk-ordered-history',
      launchEnv: {}, permissionMode: 'default', enableSessionWorkState: true, enableSessionResumability: true,
    });
    // Host registration services are genuine boundaries; the SDK operations and adapter stay real.
    const context = { session: { services: {
      activeInput: { bind: () => ({ dispose() {} }), publishStatus: vi.fn() },
      models: { bind: () => ({ dispose() {} }) },
    } } } as unknown as AgentSessionRuntimeContext;
    const session = createClaudeNativeSessionRuntimeFromOperations(runtime, {
      kind: 'create', sessionId: 'happy-sdk-ordered-history', cwd: '/tmp/claude-project',
    }, context);
    const activityEvents: AgentSessionRuntimeEvent[] = [];
    const subscription = session.watch(event => activityEvents.push(event));
    try {
      runtime.beginProviderTurn('sdk-resume');
      await runtime.sendProviderTurnPrompt('resume workers');
      await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledTimes(1));
      const hookRequest = sessionHooks.service.startServer.mock.calls[0]?.[0] as Readonly<{
        onSessionHook?: (providerSessionId: string, payload: Readonly<Record<string, unknown>>) => void | Promise<void>;
      }> | undefined;
      if (!hookRequest?.onSessionHook) throw new Error('session hook server was not started');
      const rows: JsonValue[] = [{
        type: 'assistant', session_id: 'claude-provider-session-1', uuid: 'sdk-history-start', timestamp: '2026-01-02T03:04:05.000Z',
        message: { content: ['a', 'b'].map(id => ({ type: 'tool_use', id, name: 'Agent', input: { description: id } })) },
      }];
      for (const id of ['a', 'b']) rows.push({
        type: 'user', session_id: 'claude-provider-session-1', uuid: `sdk-history-alias-${id}`, timestamp: '2026-01-02T03:04:06.000Z',
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'launched' }] },
        toolUseResult: { status: 'async_launched', agentId: `native-${id}` },
      }, {
        type: 'user', session_id: 'claude-provider-session-1', uuid: `sdk-history-complete-${id}`, timestamp: '2026-01-02T03:04:07.000Z',
        origin: { kind: 'task-notification' },
        message: { content: `<task-notification><task-id>native-${id}</task-id><status>completed</status></task-notification>` },
      });
      receiveNativeRestart = async () => {
        await hookRequest.onSessionHook?.('claude-provider-session-1', {
          hook_event_name: 'SubagentStart', session_id: 'claude-provider-session-1', agent_id: 'native-a',
        });
      };
      replayHistory = async () => {
        for (const [index, row] of rows.entries()) await session.observeSourceTranscript?.({
          providerSessionId: 'claude-provider-session-1', sourceId: `sdk-history:${index}`, row, phase: 'initial_replay',
        });
        expect(activityEvents.some(event => event.kind === 'runtime-activity-snapshot' && event.state === 'active')).toBe(false);
        expect(records).toHaveLength(0);
      };
      const sessionStart = {
        hook_event_name: 'SessionStart', session_id: 'claude-provider-session-1', source: 'resume',
        transcript_path: '/tmp/claude-provider-session-1.jsonl',
      };
      await expect(hookRequest.onSessionHook('claude-provider-session-1', sessionStart)).resolves.toBeUndefined();
      await hookRequest.onSessionHook('claude-provider-session-1', sessionStart);
      await vi.waitFor(() => expect(activityEvents.at(-1)).toMatchObject({ state: 'active', activeCount: 1 }));
      await exec.emit({ type: 'system', subtype: 'task_notification', session_id: 'claude-provider-session-1',
        task_id: 'native-a', tool_use_id: 'send-message-a', status: 'completed',
      });
      await vi.waitFor(() => expect(activityEvents.at(-1)).toMatchObject({ state: 'idle', activeCount: 0 }));
    } finally { subscription.dispose(); await session.dispose(); }
  });

  it('does not count finished helpers as working again on an unknown or late start', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-sdk-hook-resume-'));
    const transcriptPath = join(root, 'claude-provider-session-1.jsonl');
    await writeFile(transcriptPath, '');
    const terminalHost = createTerminalHostFixture();
    const exec = createSdkExecFixture();
    const sessionHooks = createSessionHooksFixture();
    const ctx = createPluginContextFixture(terminalHost.service, createEventsFixture().service, {
      exec: exec.service, sessionHooks: sessionHooks.service,
      transcripts: { ...createPluginContextFixture(terminalHost.service, createEventsFixture().service).agentRuntime.transcripts, followSource: vi.fn(async () => ({ dispose: vi.fn(async () => undefined) })) },
    });
    const runtime = createClaudeAgentSdkProviderOperations({
      ctx, directory: '/tmp/claude-project', happierSessionId: 'happy-sdk-hook-resume',
      launchEnv: {}, permissionMode: 'default', enableSessionWorkState: true, enableSessionResumability: true,
    });
    const activity: unknown[] = [];
    const unsubscribe = runtime.subscribeCanonicalAgentSessionEvents(event => {
      if (event.kind === 'runtime-activity-snapshot') activity.push(event);
    });
    try {
      runtime.beginProviderTurn('run-agents');
      await runtime.sendProviderTurnPrompt('run agents');
      await vi.waitFor(() => expect(exec.spawnClient).toHaveBeenCalledTimes(1));
      await exec.emit({ type: 'system', subtype: 'init', session_id: 'claude-provider-session-1' });
      const hookRequest = sessionHooks.service.startServer.mock.calls[0]?.[0] as Readonly<{
        onSessionHook?: (providerSessionId: string, payload: Readonly<Record<string, unknown>>) => void | Promise<void>;
      }> | undefined;
      if (!hookRequest?.onSessionHook) throw new Error('session hook server was not started');
      await hookRequest.onSessionHook('claude-provider-session-1', {
        hook_event_name: 'SessionStart', session_id: 'claude-provider-session-1', source: 'startup',
        transcript_path: transcriptPath,
      });
      await hookRequest.onSessionHook('claude-provider-session-1', {
        hook_event_name: 'UserPromptSubmit', session_id: 'claude-provider-session-1', prompt: 'run agents',
      });
      await appendFile(transcriptPath, JSON.stringify({ type: 'user', uuid: 'accepted-run-agents',
        sessionId: 'claude-provider-session-1', timestamp: new Date().toISOString(), message: { content: 'run agents' } }) + '\n');
      // Materialize the accepted native prompt before exercising known-child resumption.
      await vi.waitFor(() => expect(ctx.agentRuntime.transcripts.followSource).toHaveBeenCalledOnce());
      const launch = {
        type: 'assistant', session_id: 'claude-provider-session-1', uuid: 'hook-child-launch',
        message: { role: 'assistant', content: ['a', 'b'].map(id => ({ type: 'tool_use', id, name: 'Agent', input: { description: id } })) },
      };
      await exec.emit(launch);
      for (const id of ['a', 'b']) {
        await exec.emitSessionHook('claude-provider-session-1', {
          hook_event_name: 'PostToolUse', session_id: 'claude-provider-session-1',
          tool_name: 'Agent', tool_use_id: id, tool_response: { status: 'async_launched', agentId: `native-${id}` },
        });
      }
      await vi.waitFor(() => expect(activity.at(-1)).toMatchObject({ state: 'active', activeCount: 2 }));
      for (const id of ['a', 'b']) {
        await exec.emit({ type: 'system', subtype: 'task_notification', session_id: 'claude-provider-session-1',
          uuid: `hook-complete-${id}`, task_id: `native-${id}`, tool_use_id: id, status: 'completed',
        });
      }
      await vi.waitFor(() => expect(activity.at(-1)).toMatchObject({ state: 'idle', activeCount: 0 }));
      await exec.emitSessionHook('claude-provider-session-1', {
        hook_event_name: 'SubagentStart', session_id: 'claude-provider-session-1', agent_id: 'unknown-child',
      });
      // An unknown helper is not counted.
      expect(activity.at(-1)).toMatchObject({ state: 'idle', activeCount: 0 });
      await exec.emit({ type: 'system', subtype: 'task_started', session_id: 'claude-provider-session-1',
        uuid: 'late-start', task_id: 'native-a', tool_use_id: 'a', task_type: 'local_agent',
      });
      expect(activity.at(-1)).toMatchObject({ state: 'idle', activeCount: 0 });
    } finally { unsubscribe(); await runtime.disposeProviderSession(); await rm(root, { recursive: true, force: true }); }
  });
});
