import { expect, it, vi } from 'vitest';

import { withCodeBuddyEngine, withFxEngine, withAntigravityEngine, withOhMyPiEngine } from './acp';
import { describeEngine } from './engineContract';
import { createRunParentSession, openSession, startRun } from './host';

describeEngine('CodeBuddy', withCodeBuddyEngine);
describeEngine('FX', withFxEngine);
describeEngine('Antigravity', withAntigravityEngine);
describeEngine('Oh My Pi', withOhMyPiEngine);

it.each(['Session', 'Run'] as const)('publishes the FX shell row only when it changes in a %s', surface => withFxEngine(async engine => {
  const prompt = 'Print 3000 lines in a shell command.';
  const conversation = surface === 'Session'
    ? await openSession(engine, prompt)
    : await startRun(engine, prompt, { attached: createRunParentSession(engine) });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    // FX reports one content block per line, then repeats the output in the completed update.
    const toolCallId = 'call_7m77r2xexq';
    const command = 'for i in $(seq 1 3000); do echo line $i of the test run; done';
    const shell = {
      toolCallId, kind: 'execute', title: 'Running', status: 'pending',
      rawInput: { action: 'run', command }, _meta: { fx: { toolCall: { internal: false } } },
    };
    const update = (fields: object) => ({
      method: 'session/update', params: { sessionId: '$conversation', update: { toolCallId, ...fields } },
    });
    const output = (text: string) => [{ type: 'content', content: { type: 'text', text } }];
    const lines = Array.from({ length: 3000 }, (_, index) => `line ${index + 1} of the test run\n`);
    await engine.vendor.replay!([
      update({ sessionUpdate: 'tool_call', ...shell }),
      update({ sessionUpdate: 'tool_call_update', status: 'in_progress' }),
      ...lines.map(text => update({ sessionUpdate: 'tool_call_update', content: output(text) })),
      update({ sessionUpdate: 'tool_call_update', status: 'completed', content: output(lines.join('')) }),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
    ]);

    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    const shown = conversation.shown();
    const stored = JSON.parse(shown);
    const writes: unknown[] = surface === 'Session' ? stored : stored[0];
    const callWrites = writes.filter(row => Array.isArray(row)
      && row[1]?.type === 'tool-call' && row[1]?.callId?.endsWith(toolCallId));
    expect(callWrites.length).toBeGreaterThan(0);
    expect(callWrites.length).toBeLessThanOrEqual(3);
    expect(shown).toContain(lines[0]!.trim());
    expect(shown).toContain(lines.at(-1)!.trim());
  } finally { await conversation.dispose(); }
}));

it.each(['Session', 'Run'] as const)('completes large FX command output and accepts the next prompt in a %s', surface => withFxEngine(async engine => {
  const prompt = 'Run the command that prints BIGBEGIN, seq 1 600000, and BIGFINISH.';
  const conversation = surface === 'Session'
    ? await openSession(engine, prompt)
    : await startRun(engine, prompt, { attached: createRunParentSession(engine) });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
    const toolCallId = 'call_fx_big_output';
    const command = 'echo BIGBEGIN; seq 1 600000; echo BIGFINISH';
    const update = (fields: object) => ({
      method: 'session/update', params: { sessionId: '$conversation', update: { toolCallId, ...fields } },
    });
    const output = (text: string) => [{ type: 'content', content: { type: 'text', text } }];
    // The audit saw a final content block with the full output. Use only its first and last
    // progress frames to isolate the completed result from the volume of live updates.
    const lines = Array.from({ length: 600_000 }, (_, index) => String(index + 1));
    await engine.vendor.replay!([
      update({ sessionUpdate: 'tool_call', kind: 'execute', title: 'Running', status: 'pending',
        rawInput: { action: 'run', command }, _meta: { fx: { toolCall: { internal: false } } } }),
      update({ sessionUpdate: 'tool_call_update', status: 'in_progress' }),
      update({ sessionUpdate: 'tool_call_update', content: output('BIGBEGIN\n') }),
      update({ sessionUpdate: 'tool_call_update', content: output('BIGFINISH\n') }),
      update({ sessionUpdate: 'tool_call_update', status: 'completed', content: output(`BIGBEGIN\n${lines.join('\n')}\nBIGFINISH\n`) }),
      { id: '$prompt', result: { stopReason: 'end_turn' } },
    ]);

    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
    expect(conversation.shown()).toContain('BIGBEGIN\\n1\\n2');
    expect(conversation.shown()).toContain('599999\\n600000\\nBIGFINISH');

    await conversation.send('Continue after the command.');
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(2), { timeout: 15_000 });
    await engine.vendor.replay!([{ id: '$prompt', result: { stopReason: 'end_turn' } }]);
    expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
  } finally { await conversation.dispose(); }
}));
