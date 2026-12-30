import { describe, expect, it, vi } from 'vitest';

import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { openSession, startRun } from './host';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';
import claudeTurnEndings from './recordings/claude-turn-endings.json';
import codexTurnEndings from './recordings/codex-turn-endings.json';
import piTurnEndings from './recordings/pi-turn-endings.json';
import type { SimulatedEngine, WithSimulatedEngine } from './types';

// SDKAssistantMessageError and OpenCode v1.2.20 MessageV2.Assistant.error.
// Codex's AppServerErrorInfo rows already run in codex.composed.test.ts.
const claude = {
  authentication_failed: /sign in|authenticat/i,
  oauth_org_not_allowed: /organization|sign in/i,
  account_on_hold: /account|sign in/i,
  verification_required: /verif|sign in/i,
  billing_error: /billing|credit|limit/i,
  rate_limit: /rate limit|too many requests/i,
  overloaded: /overloaded|capacity/i,
  invalid_request: /invalid request/i,
  model_not_found: /model/i,
  server_error: /server error|unavailable/i,
  unknown: /unknown/i,
  max_output_tokens: /output (token |size )?limit|maximum/i,
  cloud_credential_error: /credential|sign in|authenticat/i,
};

const fakeToken = 'etables-fake-bearer-38b7';
const fakePath = '/home/etables-private/provider-key.txt';
const privateDetails = (name: string) => `private-provider-details-${name}`;
const vendorText = (firstLine: string, name: string) =>
  `${firstLine} Bearer ${fakeToken} ${fakePath}\n${privateDetails(name)}`;
const rows = [
  ['Claude', withClaudeEngine, Object.entries(claude).map(([name, kind]) => {
    const firstLine = `Provider rejected this Claude request (${name}).`;
    const text = vendorText(firstLine, name);
    return { name, kind, firstLine, frames: [
      { type: 'assistant', error: name, uuid: '$id', session_id: '$conversation', parent_tool_use_id: null,
        message: { id: '$id', type: 'message', role: 'assistant', model: '<synthetic>', stop_reason: 'end_turn',
          content: [{ type: 'text', text }] } },
      { type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: true,
        api_error_status: null, stop_reason: 'end_turn', terminal_reason: 'api_error', result: text },
    ] };
  })],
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

describe.each([['Session', openSession], ['kept Run', startRun]] as const)('named provider refusals in a %s', (surface, start) => {
  it.each(rows)('shows each %s refusal', (_engine, withEngine, cases) => withEngine(async (engine: SimulatedEngine) => {
    const conversation = await start(engine, 'First request');
    let promptCount = 0;
    try {
      for (const [index, row] of cases.entries()) {
        if (index) await conversation.send(`Request ${index + 1}`);
        promptCount++;
        await vi.waitFor(() => expect(engine.vendor.prompts, row.name).toHaveLength(promptCount), { timeout: 15_000 });
        await engine.vendor.replay!(row.frames);
        if (surface === 'kept Run' && row.name === 'overloaded' && 'readRun' in conversation) {
          // A kept Run automatically continues capacity failures, using the same native conversation.
          await vi.waitFor(() => expect(conversation.readRun()?.usageLimitRecovery?.reason).toBe('capacity'), { timeout: 15_000 });
          promptCount++;
          await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(promptCount), { timeout: 5_000 });
          await engine.vendor.say('Recovered after overload.');
          await engine.vendor.finishTurn();
          expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
          continue;
        }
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

const recordedEndings: ReadonlyArray<{
  name: string;
  withEngine: WithSimulatedEngine;
  recording: {
    cli: string;
    cases: Readonly<Record<string, { frames: readonly unknown[]; personReads: string; status: string }>>;
  };
}> = [
  { name: 'Claude', withEngine: withClaudeEngine, recording: claudeTurnEndings },
  { name: 'Codex', withEngine: withCodexEngine, recording: codexTurnEndings },
  { name: 'Pi', withEngine: withPiEngine, recording: piTurnEndings },
];

it.each(recordedEndings)('shows the recorded $name turn endings', ({ withEngine, recording }) => withEngine(async engine => {
  const cases = Object.entries(recording.cases);
  const prompt = (index: number) => `Request ${index + 1}`;
  const conversation = await openSession(engine, prompt(0));
  try {
    for (const [index, [name, row]] of cases.entries()) {
      if (index > 0) await conversation.send(prompt(index));
      const label = `${recording.cli}: ${name}`;
      await vi.waitFor(() => expect(engine.vendor.prompts, label).toHaveLength(index + 1), { timeout: 15_000 });
      await engine.vendor.replay!(row.frames);
      const outcome = await conversation.outcome();
      expect.soft(outcome.status, label).toBe(row.status);
      const visible = row.status === 'completed' ? conversation.shown() : outcome.reason;
      expect.soft(visible, label).toMatch(new RegExp(row.personReads, 'i'));
      if (row.status === 'completed') {
        expect.soft(visible.match(new RegExp(row.personReads, 'gi')), label).toHaveLength(1);
      }
    }
  } finally { await conversation.dispose(); }
}), 30_000);
