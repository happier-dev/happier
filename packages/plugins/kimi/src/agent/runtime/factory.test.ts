import { expect, it } from 'vitest';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import { createKimiAgentRuntime } from './factory.js';

it('projects only the foreground Agent result for its native child', async () => {
  const toolCallId = '0:tool-child-probe';
  const open: AgentSessionRuntimeContext['protocols']['acp']['open'] = async (_request, options) => {
    const resolve = options.definition?.toolNameResolver;
    const project = options.definition?.sessionUpdates?.projectToolChildObservations;
    const name = resolve?.({
      toolName: 'other', toolCallId, input: { _acp: { title: 'Agent', kind: 'other' } },
      context: { toolCallCountSincePrompt: 1 },
    });
    expect(name).toBe('Agent');
    expect(resolve?.({ toolName: 'other', toolCallId, input: { _acp: { title: 'Agent description', kind: 'other' } },
      context: { toolCallCountSincePrompt: 1 },
    })).toBeNull();
    const tool = { name: String(name), input: { description: 'Read the entry point' } };
    expect(project?.({ sessionUpdate: 'tool_call', title: 'Agent', kind: 'other', toolCallId }, tool)).toEqual([]);
    const summary = '[summary]\nKIMI_CHILD_RESULT';
    const header = 'agent_id: fixture-child\nactual_subagent_type: explore';
    const result = (rawOutput: string, status = 'completed') => ({ sessionUpdate: 'tool_call_update', toolCallId, status, rawOutput });
    const success = `${header}\nstatus: completed\nstop_reason: completed\n\n${summary}\n\nresume_hint: Continue with Agent(resume="fixture-child").`;
    expect(project?.(result(success), tool)).toEqual([{
      child: { id: 'fixture-child', providerSessionId: 'fixture-child' }, label: 'explore',
      status: 'completed', output: { id: 'fixture-child', text: 'KIMI_CHILD_RESULT' },
    }]);
    expect(project?.(result(`${header}\nstatus: failed\nstop_reason: cancelled\n\nsubagent error: Stopped.\n\nNo partial output.\n`, 'failed'), tool))
      .toMatchObject([{ child: { id: 'fixture-child' }, status: 'aborted' }]);
    expect(project?.(result(`task_id: background-1\nstatus: running\n${header}`), tool)).toBeNull();
    expect(project?.(result(success), { name: 'read', input: undefined })).toBeNull();
    return { send: async () => ({ status: 'admitted' }), watch: () => ({ dispose() {} }), dispose: async () => {} };
  };
  // The host ACP port is the boundary under the real plugin factory.
  const context = { protocols: { acp: { open } } } as unknown as AgentSessionRuntimeContext;
  const agent = await createKimiAgentRuntime({
    plugin: { id: 'happier.agent.kimi', version: '0.0.0' }, agent: { id: 'kimi' }, signal: new AbortController().signal,
  });
  const session = await agent.sessions.open({ kind: 'create', sessionId: 'kimi-native-child', cwd: '/workspace' }, context);
  await session.dispose();
});
