import { expect, it, vi } from 'vitest';
import { readAcpConfigOptionIntentFromMetadata } from '@happier-dev/agents';

import {
  withAntigravityEngine, withAuggieEngine, withCodeBuddyEngine, withCopilotEngine, withCursorEngine,
  withCustomAcpEngine, withDevinEngine, withDroidEngine, withFxEngine, withGeminiEngine, withGrokEngine,
  withKiloEngine, withKimiEngine, withKiroEngine, withOhMyPiEngine, withQwenEngine,
} from './acp';
import { withClaudeEngine } from './claude';
import { withCodexEngine, withConnectedCodexEngine } from './codex';
import { describeEngineEffort } from './engineContract';
import { openSession } from './host';
import { withMuseEngine } from './muse';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';

it('reopens a Session with the changed effort from its metadata', () => withCodexEngine(async engine => {
  const session = await openSession(engine, 'First message');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.effort)).toEqual([engine.effort]));
    await engine.vendor.say('First answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
    const changed = engine.effort === 'high' ? 'low' : 'high';
    await session.chooseEffort(changed);
    expect(readAcpConfigOptionIntentFromMetadata(session.readMetadata() ?? {}, engine.effortOption)?.value).toBe(changed);
    await session.send('Use my new effort.');
    await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.effort)).toEqual([engine.effort, changed]));
    await engine.vendor.say('Answer at the chosen effort.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });

    const reopened = await session.reopen('Message after reopening');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.effort)).toEqual([engine.effort, changed, changed]));
      await engine.vendor.say('Second answer.');
      await engine.vendor.finishTurn();
      expect(await reopened.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(reopened.shownChoice().effort).toBe(changed);
    } finally {
      await reopened.dispose();
    }
  } finally {
    await session.dispose();
  }
}));

for (const [agent, withEngine] of [
  ['Antigravity', withAntigravityEngine],
  ['Auggie', withAuggieEngine],
  ['Claude', withClaudeEngine],
  ['CodeBuddy', withCodeBuddyEngine],
  ['Codex Connected Account', withConnectedCodexEngine],
  ['Copilot', withCopilotEngine],
  ['Cursor', withCursorEngine],
  ['Custom ACP', withCustomAcpEngine],
  ['Devin', withDevinEngine],
  ['Droid', withDroidEngine],
  ['FX', withFxEngine],
  ['Gemini', withGeminiEngine],
  ['Grok', withGrokEngine],
  ['Kilo', withKiloEngine],
  ['Kimi', withKimiEngine],
  ['Kiro', withKiroEngine],
  ['Muse', withMuseEngine],
  ['Oh My Pi', withOhMyPiEngine],
  ['OpenCode', withOpenCodeEngine],
  ['Pi', withPiEngine],
  ['Qwen', withQwenEngine],
] as const) {
  describeEngineEffort(agent, withEngine);
}
