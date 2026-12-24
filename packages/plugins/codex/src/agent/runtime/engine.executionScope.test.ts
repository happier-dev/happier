import { openFiniteAgentConversation } from '../../../../../plugin-sdk/src/testing/agentExecutionRunContract.test-support.js';
import type {
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunEvent,
  AgentExecutionRunRuntimeContextV1,
  AgentRuntimeFactoryContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { readAgentExecutionRunConversationFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import { describe, expect, it, vi } from 'vitest';

const { openCodexNativeAppServerConversation } = vi.hoisted(() => ({
  openCodexNativeAppServerConversation: vi.fn(),
}));

vi.mock('./appServer/native.js', () => ({ openCodexNativeAppServerConversation }));

import { createCodexAgentRuntime } from './engine.js';

describe('Codex truthful detached execution scope', () => {
  it('keeps the Run identity through the shared conversation opener', async () => {
    const listeners = new Set<Parameters<AgentExecutionRunConversationRuntimeV1['watch']>[0]>();
    const conversation: AgentExecutionRunConversationRuntimeV1 = {
      async send(request) {
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener({ kind: 'turn-complete', turnId: request.delivery.turnId });
          }
        });
        return { status: 'admitted' };
      },
      watch(listener) {
        listeners.add(listener);
        return { dispose: () => { listeners.delete(listener); } };
      },
      async dispose() {},
    };
    openCodexNativeAppServerConversation.mockResolvedValueOnce(conversation);
    const context = {
      scope: { kind: 'execution_run', executionRunId: 'run-codex-1' },
      executionRun: {
        id: 'run-codex-1',
        services: {
          features: { isEnabled: () => true },
          hooks: {},
          fileFollow: {},
          mcp: {},
          toolExecution: {},
        },
      },
      protocols: { acp: { openExecutionRunConversationV1: vi.fn() } },
      services: {},
      signal: new AbortController().signal,
    } as unknown as AgentExecutionRunRuntimeContextV1;
    const request = {
      kind: 'create' as const,
      runId: 'run-codex-1',
      cwd: '/repo',
      profile: { pluginId: 'happier.agent.codex', localId: 'default' },
      input: { text: 'Implement the change.' },
      localInputId: 'workflow-input-1',
    };

    const agent = await createCodexAgentRuntime({} as AgentRuntimeFactoryContext);
    const execution = await openFiniteAgentConversation(readAgentExecutionRunConversationFactory(agent.sessions)!, request, context);
    const events: AgentExecutionRunEvent[] = [];
    execution.watch((event) => { events.push(event); });
    await vi.waitFor(() => expect(events.some((event) => event.kind === 'run-complete')).toBe(true));

    expect(openCodexNativeAppServerConversation).toHaveBeenCalledWith(request, context);
    expect(events.every((event) => event.runId === 'run-codex-1' && !('sessionId' in event))).toBe(true);
  });
});
