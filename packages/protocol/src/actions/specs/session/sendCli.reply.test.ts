import { describe, expect, it } from 'vitest';

import { getActionSpec } from '../../actionSpecs.js';
import { bindSessionSendCliInput, SessionSendCliInputSchema } from './sendCli.js';

describe('Session send CLI reply projection', () => {
  it('preserves explicit reply intent and its observation budget without a coordination ceiling', () => {
    const context = { actionId: 'session.message.send', invocationId: 'send-one' } as const;
    const input = SessionSendCliInputSchema.parse({ sessionId: 'worker', message: 'Which revision?', reply: 'wait', timeoutSeconds: 7200 });
    expect(bindSessionSendCliInput(input, context)).toMatchObject({ reply: 'wait', timeoutSeconds: 7200 });
    expect(bindSessionSendCliInput({ sessionId: 'worker', message: 'Which revision?', reply: 'wait' }, context))
      .not.toHaveProperty('timeoutSeconds');
    expect(SessionSendCliInputSchema.safeParse({ ...input, wait: false }).success).toBe(false);
  });

  it('keeps a note apart from a message: nothing has to run for it, and only the command line writes one', () => {
    const spec = getActionSpec('session.message.send');
    const context = { actionId: 'session.message.send', invocationId: 'note-one' } as const;
    const authored = SessionSendCliInputSchema.parse({ sessionId: 'worker', message: 'CI failed', deliver: false, from: 'hub' });
    const note = { ...bindSessionSendCliInput(authored, context), localId: 'note-1' };
    expect(spec.inputSchema.parse(note)).toEqual({ sessionId: 'worker', kind: 'notice', message: 'CI failed', from: 'hub', localId: 'note-1' });
    expect(spec.machineRuntimeDemandForInput?.(note, {})).toBeNull();
    for (const surface of ['agent', 'mcp', 'voice', 'api', 'plugin'] as const) {
      expect(spec.surfaceBindings?.[surface]?.inputSchema?.safeParse(note).success).toBe(false);
    }
  });
});
