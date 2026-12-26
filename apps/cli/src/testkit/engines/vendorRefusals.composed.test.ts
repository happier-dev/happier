import { describe, expect, it, vi } from 'vitest';

import { openSession, startRun } from './host';
import { withOpenCodeEngine } from './opencode';
import type { SimulatedEngine } from './types';

// OpenCode v1.2.20 MessageV2.Assistant.error.
const fakeToken = 'etables-fake-bearer-38b7';
const fakePath = '/home/etables-private/provider-key.txt';
const privateDetails = (name: string) => `private-provider-details-${name}`;
const vendorText = (firstLine: string, name: string) =>
  `${firstLine} Bearer ${fakeToken} ${fakePath}\n${privateDetails(name)}`;
const rows = [
  ['OpenCode', withOpenCodeEngine, ([
    ['ProviderAuthError', { providerID: 'anthropic' }, /sign in|authenticat/i],
    ['UnknownError', {}],
    ['StructuredOutputError', { retries: 2 }, /structured output/i],
    ['ContextOverflowError', {}, /context (window|limit|overflow)|too long/i],
    ['APIError', { isRetryable: false }],
    // Its data object is empty. The published name is the only evidence for an output limit.
    ['MessageOutputLengthError', null, /output (token |size )?limit|maximum/i],
  ] satisfies readonly (readonly [string, object | null, RegExp?])[]).map(([name, fields, kind]) => {
    const firstLine = `Provider rejected this OpenCode request (${name}).`;
    const error = { name, data: fields === null ? {} : { ...fields, message: vendorText(firstLine, name) } };
    return { name, kind, firstLine: fields === null ? undefined : firstLine, frames: [
      { type: 'session.error', properties: { sessionID: '$conversation', error } },
      { type: 'message.updated', properties: { info: {
        id: '$assistant', sessionID: '$conversation', role: 'assistant', parentID: '$user', mode: 'build',
        providerID: 'anthropic', modelID: 'claude-opus-5-5', time: { created: 1, completed: 2 },
        cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, error,
      } } },
      { type: 'session.status', properties: { sessionID: '$conversation', status: { type: 'idle' } } },
      { type: 'session.idle', properties: { sessionID: '$conversation' } },
    ] };
  })],
] as const;

describe.each([['Session', openSession], ['kept Run', startRun]] as const)('named provider refusals in a %s', (_surface, start) => {
  it.each(rows)('shows each %s refusal', (_engine, withEngine, cases) => withEngine(async (engine: SimulatedEngine) => {
    const conversation = await start(engine, 'First request');
    let promptCount = 0;
    try {
      for (const [index, row] of cases.entries()) {
        if (index) await conversation.send(`Request ${index + 1}`);
        promptCount++;
        await vi.waitFor(() => expect(engine.vendor.prompts, row.name).toHaveLength(promptCount));
        await engine.vendor.replay!(row.frames);
        const outcome = await conversation.outcome();
        const visible = `${outcome.reason}\n${conversation.shown()}`;
        expect.soft(outcome.status, String(row.name)).toBe('failed');
        expect.soft(row.kind?.test(outcome.reason) || (!!row.firstLine && visible.includes(row.firstLine)),
          `${row.name}: ${outcome.reason}`).toBe(true);
        expect.soft([fakeToken, fakePath, privateDetails(row.name)].some(value => visible.includes(value)),
          `${row.name} exposes vendor details`).toBe(false);
      }
    } finally { await conversation.dispose(); }
  }), 30_000);
});
