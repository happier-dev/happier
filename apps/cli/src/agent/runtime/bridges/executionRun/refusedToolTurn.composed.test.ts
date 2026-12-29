import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentExecutionRunConversationEventV1, AgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { reloadConfiguration } from '@/configuration';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import { createExecutionRunPermissionHandler } from '@/agent/executionRuns/policy/executionRunPermissionDecision';
import { createRunScopedExecutionPermissionHandler } from '@/agent/executionRuns/policy/runScopedExecutionPermissionHandler';
import {
  createNativeAgentExecutionRunContextLeaseFactory,
  createNativeAgentExecutionRunHostRuntime,
  createNativeAgentSessionInteractionHostRuntime,
} from './nativeAgentExecutionRun';
import { projectExecutionRunError } from './errors';
import { createNativeSessionBoundary, createVoiceSessionContextLease } from './testkit/nativeSessionContext';

const runtimeFactoryMock = vi.hoisted(() => ({ createExecutionRunBridgeRuntime: vi.fn() }));
vi.mock('./createExecutionRunBridgeRuntime', () => ({
  createExecutionRunBridgeRuntime: runtimeFactoryMock.createExecutionRunBridgeRuntime,
}));

import { ExecutionRunHostBridge } from './ExecutionRunHostBridge';

const TEST_BACKEND_ID = `${'refused'}.${'tool'}` as never;
const lease = {
  pluginId: 'acme.agent', pluginVersion: '1.0.0', agentId: 'acme.agent/default',
  localAgentId: 'default', occurrenceId: 'refused-tool', isCurrent: () => true,
};
const REFUSED_WRITE = { code: 'execution_run_tool_refused', refusedTool: { name: 'Write', readOnly: true } };

/** What the external Agent does in one turn. Like Droid, it ends the turn itself after a refused tool. */
type AgentStep = 'refused write' | 'text' | 'later tool' | 'stop';

function composeDetachedBridge(turns: readonly (readonly AgentStep[])[], permissionMode: 'default' | 'read_only' = 'read_only') {
  const decisions: string[] = [];
  let turnIndex = 0;
  const openRun: NonNullable<Parameters<typeof createNativeAgentExecutionRunHostRuntime>[0]['openRun']> = async (_request, context) => {
    let listener: ((event: AgentExecutionRunConversationEventV1) => void) | undefined;
    return {
      watch(next) { listener = next; return { dispose() { listener = undefined; } }; },
      async send(input) {
        const { turnId } = input.delivery;
        const steps = turns[turnIndex++] ?? [];
        listener?.({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
        listener?.({ kind: 'turn-start', turnId, startedBy: 'host' });
        void (async () => {
          for (const step of steps) {
            if (step === 'refused write') {
              const result = await context.services.interactions.requestApproval({ kind: 'approval', title: 'Write a file',
                subject: { kind: 'tool', name: 'Write', input: { path: '/repo/a.txt' } } });
              decisions.push(result.status);
            } else if (step === 'text') {
              listener?.({ kind: 'message-delta', turnId, channel: 'assistant', text: 'I may not write here.' });
            } else if (step === 'later tool') {
              listener?.({ kind: 'tool-call', turnId, toolCallId: 'later-read', toolName: 'Read', input: { path: '/repo/b.txt' } });
              listener?.({ kind: 'tool-result', turnId, toolCallId: 'later-read', output: 'content' });
            }
          }
          listener?.(steps.includes('stop') ? { kind: 'turn-cancelled', turnId, cause: 'providerInterrupted' }
            : { kind: 'turn-complete', turnId });
        })();
        return { status: 'admitted' };
      },
      async dispose() {},
    };
  };
  runtimeFactoryMock.createExecutionRunBridgeRuntime.mockImplementation((options: Record<string, unknown>) => {
    const createExecutionRunContext = createNativeAgentExecutionRunContextLeaseFactory({
      lease, runId: String(options.runId), controllerOccurrenceId: String(options.controllerOccurrenceId),
      backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
      callId: String(options.callId), sidechainId: String(options.sidechainId), runtimeRegistry: null,
      directory: String(options.cwd), machineId: 'machine-1', accountSettings: null,
      permissionMode: String(options.permissionMode), start: options.start as never,
      causalPermissionAuthority: options.causalPermissionAuthority as never,
      getPermissionRequestStore: options.getPermissionRequestStore as never,
    });
    return createNativeAgentExecutionRunHostRuntime({
      runtime: { sessions: { open: vi.fn() } } satisfies AgentRuntime, openRun, lease, options: options as never,
      supportsResume: false, createExecutionRunContext,
      respondToPermissionRequest: createExecutionRunContext.respondToPermissionRequest,
      abortPendingPermissionRequests: createExecutionRunContext.abortPendingPermissionRequests,
    });
  });
  const manager = new ExecutionRunHostBridge({ parentProvider: TEST_BACKEND_ID, cwd: '/repo', sendAcp: async () => {} });
  const start = (runClass: 'bounded' | 'long_lived') => manager.start({
    sessionId: null, intent: 'agent', backendTarget: { kind: 'builtInAgent', agentId: TEST_BACKEND_ID },
    instructions: 'Write the file.', localInputId: 'first-input', permissionMode,
    ...(permissionMode === 'read_only' ? {
      causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' },
    } : {}),
    retentionPolicy: runClass === 'bounded' ? 'ephemeral' : 'resumable', runClass, ioMode: 'request_response',
  });
  return { manager, start, decisions };
}

describe('a Run turn that ends on a refused tool', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'happier-refused-tool-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    reloadConfiguration();
    runtimeFactoryMock.createExecutionRunBridgeRuntime.mockReset();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    reloadConfiguration();
    rmSync(directory, { recursive: true, force: true });
  });

  it.each([
    ['ends its turn', []],
    ['reports its turn as interrupted', ['stop']],
  ] as const)('fails a read-only one-time Run and names the refused tool, for the Workflow step too, when the Agent %s', async (_ending, stop) => {
    const { manager, start, decisions } = composeDetachedBridge([['refused write', ...stop]]);
    try {
      const started = await start('bounded');
      await manager.waitForTerminal(started.runId);
      expect(decisions).toEqual(['declined']);
      const run = manager.getPublic(started.runId);
      expect(run).toMatchObject({ status: 'failed', error: REFUSED_WRITE });
      expect(run?.error?.message).toContain('Write');
      // The answer another device reads keeps the refused tool.
      expect(ExecutionRunGetResponseSchema.parse({ run }).run.error).toMatchObject(REFUSED_WRITE);
      await expect(observeWorkflowDetachedExecutionRunInput({
        runId: started.runId, localInputId: 'first-input', get: async ({ runId }) => ({ run: manager.getPublic(runId) }),
      })).resolves.toMatchObject({ kind: 'failed', code: 'execution_run_tool_refused', message: expect.stringContaining('Write') });
    } finally { await manager.dispose(); }
  });

  it('fails only the turn of a kept Run, which takes the next message', async () => {
    const { manager, start } = composeDetachedBridge([['refused write'], ['text']]);
    try {
      const started = await start('long_lived');
      await vi.waitFor(() => expect(manager.getPublic(started.runId)?.inputTurns?.last)
        .toMatchObject({ inputIds: ['first-input'], state: 'failed', error: REFUSED_WRITE }));
      expect(manager.getPublic(started.runId)?.status).toBe('running');
      await expect(manager.send(started.runId, { message: 'Then only read', localInputId: 'second-input' })).resolves.toEqual({ ok: true });
      await vi.waitFor(() => expect(manager.getPublic(started.runId)?.inputTurns?.last)
        .toMatchObject({ inputIds: ['second-input'], state: 'completed' }));
    } finally { await manager.dispose(); }
  });

  async function declineTool(manager: ExecutionRunHostBridge, runId: string) {
    await vi.waitFor(() => expect(manager.getPublic(runId)?.attention?.requestIds).toHaveLength(1));
    const requestId = manager.getPublic(runId)!.attention!.requestIds[0]!;
    await expect(manager.completePermissionRequest(runId, { requestId, approved: false },
      { kind: 'accountUser', relationship: 'owner', accountId: 'person' })).resolves.toEqual({ ok: true });
  }

  it('settles the waiting parent with the cancelled turn and keeps its earlier text', async () => {
    const { manager, start } = composeDetachedBridge([['text', 'refused write'], ['text']], 'default');
    try {
      const { runId } = await start('long_lived');
      const waiting = manager.waitForInputTurn(runId, 'first-input');
      await declineTool(manager, runId);
      await expect(waiting).resolves.toMatchObject({ turn: {
        inputIds: ['first-input'], state: 'cancelled', result: { kind: 'text', value: 'I may not write here.' },
      } });
      expect(manager.getPublic(runId)?.status).toBe('running');
      await expect(manager.send(runId, { message: 'Then only read', localInputId: 'second-input' })).resolves.toEqual({ ok: true });
      await expect(manager.waitForInputTurn(runId, 'second-input')).resolves.toMatchObject({ turn: {
        inputIds: ['second-input'], state: 'completed', result: { kind: 'text', value: 'I may not write here.' },
      } });
    } finally { await manager.dispose(); }
  });

  it('settles the waiting Workflow step as cancelled after the person declines the tool', async () => {
    const { manager, start } = composeDetachedBridge([['refused write']], 'default');
    try {
      const { runId } = await start('long_lived');
      const observe = () => observeWorkflowDetachedExecutionRunInput({
        runId, localInputId: 'first-input', get: async ({ runId }) => ({ run: manager.getPublic(runId) }),
      });
      await expect(observe()).resolves.toEqual({ kind: 'pending' });
      await declineTool(manager, runId);
      await manager.waitForInputTurn(runId, 'first-input');
      await expect(observe()).resolves.toMatchObject({ kind: 'cancelled', code: 'execution_run_input_cancelled' });
    } finally { await manager.dispose(); }
  });

  it.each([
    { name: 'no text and nothing refused', steps: [] },
    { name: 'an answer after the refusal', steps: ['refused write', 'text'] },
    { name: 'another tool that worked after the refusal', steps: ['refused write', 'later tool'] },
  ] as const)('keeps success for $name', async ({ steps }) => {
    const { manager, start } = composeDetachedBridge([steps]);
    try {
      const started = await start('bounded');
      await manager.waitForTerminal(started.runId);
      expect(manager.getPublic(started.runId)).toMatchObject({ status: 'succeeded' });
    } finally { await manager.dispose(); }
  });

  it('fails the turn of a Run that keeps its Agent Session, and only that turn', async () => {
    const boundary = createNativeSessionBoundary();
    const permissions = createRunScopedExecutionPermissionHandler({
      runId: 'session-road', controllerOccurrenceId: 'session-road-1', parentSessionId: null,
      handler: createExecutionRunPermissionHandler({ permissionMode: 'read_only', backendId: lease.agentId }),
    });
    const host = createNativeAgentSessionInteractionHostRuntime({
      runtime: { sessions: { open: boundary.open } }, lease,
      options: { cwd: '/repo', runId: 'session-road', scope: 'session_owned', backendId: lease.agentId,
        permissionMode: 'read_only', start: { intent: 'delegate' } },
      sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
      createSessionContext: Object.assign(
        ({ services, signal }: Parameters<Parameters<typeof createNativeAgentSessionInteractionHostRuntime>[0]['createSessionContext']>[0]) =>
          createVoiceSessionContextLease({ services, signal, async dispose() {} }),
        { onTurnTerminal: permissions.settleTurnPermissions, readRefusedTool: permissions.readRefusedTool },
      ),
    });
    const events: { kind: string }[] = [];
    host.subscribeRuntimeEvents?.(event => { events.push(event); });
    try {
      await host.provisionRuntime({ initialPrompt: 'Write the file' });
      await expect(permissions.handler.handleToolCall('write-1', 'Write', { path: '/repo/a.txt' })).resolves.toMatchObject({ decision: 'denied' });
      boundary.complete('');
      const failure = await host.waitForTurnCompletion?.().then(() => null, (error: unknown) => error);
      expect(failure && projectExecutionRunError(failure)).toMatchObject(REFUSED_WRITE);
      expect(events.map(event => event.kind)).toContain('turn-failed');
      expect(events.map(event => event.kind)).not.toContain('turn-complete');

      await expect(host.deliverInput!('session-road', { text: 'Then only read' }, { localId: 'second' })).resolves.toMatchObject({ status: 'admitted' });
      boundary.complete('');
      await expect(host.waitForTurnCompletion?.()).resolves.toBeUndefined();
      expect(events.map(event => event.kind)).toContain('turn-complete');
    } finally { await host.dispose(); }
  });

  it.each([null, 'I checked the file without changing it.'])(
    'keeps the unavailable approval through a safe read in a retained Session turn with answer %s', async answer => {
      const boundary = createNativeSessionBoundary();
      const permissions = createRunScopedExecutionPermissionHandler({
        runId: 'session-road', controllerOccurrenceId: 'session-road-1', parentSessionId: null,
        handler: createExecutionRunPermissionHandler({ permissionMode: 'workspace_write', backendId: lease.agentId }),
        readInteractionMode: () => 'interaction_unavailable',
      });
      const host = createNativeAgentSessionInteractionHostRuntime({
        runtime: { sessions: { open: boundary.open } }, lease,
        options: { cwd: '/repo', runId: 'session-road', scope: 'session_owned', backendId: lease.agentId,
          permissionMode: 'workspace_write', start: { intent: 'delegate' } },
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false },
        createSessionContext: Object.assign(
          ({ services, signal }: Parameters<Parameters<typeof createNativeAgentSessionInteractionHostRuntime>[0]['createSessionContext']>[0]) =>
            createVoiceSessionContextLease({ services, signal, async dispose() {} }),
          { onTurnTerminal: permissions.settleTurnPermissions, readRefusedTool: permissions.readRefusedTool },
        ),
      });
      try {
        await host.provisionRuntime({ initialPrompt: 'Write the file' });
        const code = 'execution_run_interaction_unavailable';
        await expect(permissions.handler.handleToolCall('bash', 'Bash', { command: 'touch draft.txt' }, {
          origin: 'host_acp_terminal', requireExplicitApproval: 'provider',
          nativeChoices: { source: 'fixture', requirementId: 'approval-1', choices: [
            { id: 'allow', label: 'Allow', decision: 'approved', scope: 'once', response: { approved: true, decision: 'approved' } },
          ] },
        })).resolves.toMatchObject({ decision: 'denied', reasonCode: code });
        await expect(permissions.handler.handleToolCall('read', 'read_file', { path: '/repo/README.md' }))
          .resolves.toMatchObject({ decision: 'approved' });
        boundary.complete(answer);
        const refusedTool = { name: 'Bash', reasonCode: code };
        if (answer) {
          await expect(host.waitForTurnCompletion?.()).resolves.toMatchObject({ refusedTool });
        } else {
          const failure = await host.waitForTurnCompletion?.().then(() => null, (error: unknown) => error);
          expect(failure && projectExecutionRunError(failure)).toMatchObject({ refusedTool });
        }
      } finally { await host.dispose(); }
    },
  );
});
