import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { withGeminiEngine, withKiloEngine } from './acp';
import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { canSteer, openSession, startRun, type EngineConversation } from './host';
import type { SimulatedEngine } from './types';

// Isolate only the OS-user startup lock of the Codex client.
vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, userInfo: () => ({ ...actual.userInfo(), homedir: process.env.TMPDIR || actual.userInfo().homedir }) };
});

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'happier-engine-home-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(home, { recursive: true, force: true });
});

const COMPLETED = { status: 'completed', reason: '' };
const TOOL = { name: 'Bash', input: { command: 'ls' } };

/**
 * Faults these scenarios found and their fix has not landed yet, by their row in the engine plan. Such a scenario must
 * fail; once its fault is fixed it turns this file red until its line is deleted here.
 */
const OPEN_FAULTS: Readonly<Record<string, string>> = {
  'Codex, background Run: asks only once': 'A5: the lasting answer reaches Codex as a refusal',
  'Claude, background Run: adds a message': 'A11: the message waits although Claude can take it now',
  'Codex, background Run: adds a message': 'A11: the message waits although Codex can take it now',
};

describe.each([['Claude', withClaudeEngine], ['Codex', withCodexEngine], ['Gemini', withGeminiEngine], ['Kilo', withKiloEngine]] as const)('%s', (agent, withEngine) => {
  describe.each([['Session', openSession], ['background Run', startRun]] as const)('as a %s', (surface, start) => {
    /** Starts the conversation with one message and waits until the vendor runs it. */
    const scenario = (name: string, act: (engine: SimulatedEngine, conversation: EngineConversation) => Promise<void>) => {
      const fault = Object.entries(OPEN_FAULTS).find(([scenarioStart]) => `${agent}, ${surface}: ${name}`.startsWith(scenarioStart))?.[1];
      return (fault ? it.fails : it)(fault ? `${name} [open fault ${fault}]` : name, async () => {
        await withEngine(async engine => {
          const conversation = await start(engine, 'First message');
          try {
            await vi.waitFor(async () => {
              if (!engine.vendor.prompts.length) throw new Error('The vendor got no message');
            }, { timeout: 5_000 });
            await act(engine, conversation);
          } finally {
            await conversation.dispose();
          }
        });
      });
    };

    scenario('sends the first message with the chosen model and effort and shows the answer', async ({ vendor, model, effort }, conversation) => {
      await vendor.say('Hello');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect(vendor.prompts).toEqual([{ text: expect.stringContaining('First message'), model, effort, conversation: expect.any(String), resumed: null }]);
    });

    scenario('runs a tool the person allows and refuses one the person denies', async ({ vendor, refusalEndsTurn }, conversation) => {
      const allowed = vendor.askForTool(TOOL);
      await conversation.answer('approved');
      expect(await allowed).toBe('allowed');
      const denied = vendor.askForTool(TOOL);
      await conversation.answer('denied');
      expect(await denied).toBe('refused');
      if (!refusalEndsTurn) await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(refusalEndsTurn ? { ...COMPLETED, status: 'cancelled' } : COMPLETED);
    });

    scenario('asks only once for a tool the person allows for the whole conversation', async ({ vendor, grantableTool = TOOL }, conversation) => {
      if (!grantableTool) return;
      const [first] = await Promise.all([vendor.askForTool(grantableTool), conversation.answer('approved_for_session')]);
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      if (first === 'allowed from now on') return;
      expect(first).toBe('allowed');
      // The vendor was not told, so the host has to remember the answer.
      const { asked } = conversation;
      await conversation.send('Use the same tool again');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      const again = vendor.askForTool(grantableTool);
      await vi.waitFor(async () => expect(await Promise.race([again, conversation.asked > asked ? 'asked again' : 'no answer yet'])).not.toBe('no answer yet'));
      expect(conversation.asked).toBe(asked);
      expect(await again).toBe('allowed');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
    });

    scenario('adds a message to the running turn, or lets it wait for the end, and never stops the work for it', async (engine, conversation) => {
      const { vendor } = engine;
      const steers = canSteer(engine);
      // A Session's queue holds the message back for an Agent that cannot steer, before the engine is reached.
      if (!steers && start === openSession) return;
      const sent = conversation.sendWhileBusy('Also this');
      void sent.catch(() => undefined);
      if (steers) await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining('Also this')]));
      await vendor.finishTurn();
      if (!steers) {
        await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(['First message', expect.stringContaining('Also this')]));
        await vendor.finishTurn();
      }
      await sent;
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect(vendor.stops).toBe(0);
    });

    scenario('stops the turn and takes the next message in the same vendor conversation', async ({ vendor }, conversation) => {
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: 'cancelled' });
      await vi.waitFor(() => expect(vendor.stops).toBe(1));
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect(vendor.prompts[1]!.conversation).toBe(vendor.prompts[0]!.conversation);
    });

    scenario('says that the usage limit ended the turn and goes on with the next message', async ({ vendor }, conversation) => {
      await vendor.hitUsageLimit();
      expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringMatching(/limit/i) });
      await conversation.send('Go on');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
    });

    scenario('continues its own vendor conversation after closing and opening again', async ({ vendor, model, effort }, conversation) => {
      await vendor.finishTurn();
      await conversation.outcome();
      const reopened = await conversation.reopen('Second message');
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
        await vendor.finishTurn();
        expect(await reopened.outcome()).toEqual(COMPLETED);
        expect(vendor.prompts[1]).toMatchObject({ model, effort, resumed: vendor.prompts[0]!.conversation });
      } finally {
        await reopened.dispose();
      }
    });
  });
});
