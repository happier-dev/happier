import { describe, expect, it, vi } from 'vitest';

import { buildClaudeAgentSdkHooks } from './buildClaudeAgentSdkHooks';

describe('buildClaudeAgentSdkHooks', () => {
  it('preserves authoritative SessionStart source evidence for runtime-activity startup', async () => {
    const onSessionFound = vi.fn();
    const { hooks } = buildClaudeAgentSdkHooks({
      onSessionFound,
      onSessionHook: () => {},
    });
    const sessionStart = hooks.SessionStart as Array<{ hooks: Array<(input: unknown) => Promise<unknown>> }>;

    await sessionStart[0]!.hooks[0]!({
      session_id: 'claude-new',
      transcript_path: '/tmp/claude-new.jsonl',
      hook_event_name: 'SessionStart',
      source: 'startup',
    });

    expect(onSessionFound).toHaveBeenCalledWith('claude-new', {
      transcript_path: '/tmp/claude-new.jsonl',
      transcriptPath: '/tmp/claude-new.jsonl',
      hook_event_name: 'SessionStart',
      source: 'startup',
    });

    await sessionStart[0]!.hooks[0]!({ session_id: 'claude-new', source: 'resume' });
    expect(onSessionFound).toHaveBeenLastCalledWith('claude-new', { source: 'resume' });
  });

  it('registers direct Runtime Activity hooks and forwards their exact inputs', async () => {
    const onSessionHook = vi.fn();
    const { hooks } = buildClaudeAgentSdkHooks({
      onSessionFound: () => {},
      onSessionHook,
    });

    for (const hookName of ['PostToolUse', 'SubagentStart', 'SubagentStop'] as const) {
      const registrations = hooks[hookName] as Array<{ hooks: Array<(input: unknown) => Promise<unknown>> }>;
      expect(registrations).toHaveLength(1);
      const input = { hook_event_name: hookName, session_id: 'session-1' };
      await registrations[0]!.hooks[0]!(input);
      expect(onSessionHook).toHaveBeenCalledWith(input);
    }
  });
});
