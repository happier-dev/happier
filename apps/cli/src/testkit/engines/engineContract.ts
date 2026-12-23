import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { canSteer, openSession, startRun, withFailingClose, type EngineConversation } from './host';
import type { VendorRecording } from './recordings/fill';
import type { SimulatedEngine, WithSimulatedEngine } from './types';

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
 * fail; once its fault is fixed it turns that Agent's test red until its line is deleted here.
 */
const OPEN_FAULTS: Readonly<Record<string, string>> = {
  'Codex, background Run: asks only once': 'A5: the lasting answer reaches Codex as a refusal',
  'Claude, background Run: adds a message': 'A11: the message waits although Claude can take it now',
  'Codex, background Run: adds a message': 'A11: the message waits although Codex can take it now',
  'Claude, Session: says so and goes on when the five-hour limit': 'B3: the person reads "The Provider endpoint is rate limited … Reload current Provider state"',
  'Claude, background Run: says so and goes on when the five-hour limit': 'B3: the person reads "The Provider endpoint is rate limited … Reload current Provider state"',
  'Claude, background Run: says so and goes on when the plan has ended': 'B3: the person reads "Provider reported an error"',
  'Pi, background Run: asks only once': 'A5: the lasting answer reaches Pi as a refusal',
  'Pi, background Run: adds a message': 'A11: the message waits although Pi can take it now',
  'OpenCode, background Run: asks only once': 'A5: the lasting answer reaches OpenCode as a refusal',
  'OpenCode, background Run: adds a message': 'A11: the message waits although OpenCode can take it now',
  'OpenCode, Session: shows the model and effort': 'B1c: the App names "Medium" for a turn that ran with the chosen "high"',
  'OpenCode, Session: says why the vendor refused': 'A6: the person reads "Authentication failed"',
  'OpenCode, background Run: says why the vendor refused': 'A6: the person reads "Authentication failed"',
  'OpenCode, Session: runs a tool': 'refusing one tool ends as a failed turn ("Permission blocked"), not as a stopped one',
  'OpenCode, background Run: runs a tool': 'refusing one tool ends as a failed turn ("Permission blocked"), not as a stopped one',
  ...Object.fromEntries(['Copilot', 'Kiro', 'FX', 'Antigravity', 'Oh My Pi'].map(agent =>
    [`${agent}, background Run: adds a message`, 'A11: a detached Run queues the message because its conversation adapter only opens a new turn'])),
  ...Object.fromEntries(['Kimi', 'Antigravity'].map(agent =>
    [`${agent}, Session: runs a tool`, 'A3: Session denial closes the native connection before delivering the refusal'])),
  'Kimi, background Run: runs a tool': 'A3: Run denial closes the native connection before delivering the refusal',
  ...Object.fromEntries(['says that the usage limit', 'never sends a message twice', 'continues its own vendor conversation'].map(name =>
    [`Gemini, background Run: ${name}`, 'A Run keeps Gemini\'s conversation in a temporary home that is deleted when its process ends, so it cannot be reopened'])),
  'Copilot, Session: shows the model and effort': 'B1c: the Session picker hides the effort the native model reports when its request override is absent',
  ...Object.fromEntries(['Gemini', 'Kilo', 'Qwen', 'Kiro', 'Auggie', 'CodeBuddy', 'FX', 'Antigravity', 'Cursor', 'Droid', 'Kimi'].map(agent =>
    [`${agent}, background Run: shows the model and effort`, 'B1c: a Run names only an effort whose option is called "reasoning_effort"'])),
};

/** Every scenario against one engine, as a Session and as a background Run. */
export const describeEngine = (agent: string, withEngine: WithSimulatedEngine, recording?: VendorRecording) => describe(agent, () => {
  describe.each([['Session', openSession], ['background Run', startRun]] as const)('as a %s', (surface, start) => {
    /** `notApplicable` reports a scenario as skipped with its reason, never as passed. */
    const check = (name: string, act: (engine: SimulatedEngine, notApplicable: (why: string) => never) => Promise<void>) => {
      const fault = Object.entries(OPEN_FAULTS).find(([scenarioStart]) => `${agent}, ${surface}: ${name}`.startsWith(scenarioStart))?.[1];
      return (fault ? it.fails : it)(fault ? `${name} [open fault ${fault}]` : name,
        context => withEngine(engine => act(engine, why => context.skip(`doesn't apply: ${why}`))));
    };
    /** Starts the conversation with one message and waits until the vendor runs it. */
    const scenario = (name: string, act: (engine: SimulatedEngine, conversation: EngineConversation, notApplicable: (why: string) => never) => Promise<void>) => check(name, async (engine, notApplicable) => {
      const conversation = await start(engine, 'First message');
      try {
        await vi.waitFor(async () => {
          if (!engine.vendor.prompts.length) throw new Error('The vendor got no message');
        }, { timeout: 5_000 });
        await act(engine, conversation, notApplicable);
      } finally {
        await conversation.dispose();
      }
    });

    scenario('sends the first message with the chosen model and effort and shows the answer', async ({ vendor, model, effort }, conversation) => {
      await vendor.say('Hello from the vendor');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect(conversation.shown()).toContain('Hello from the vendor');
      expect(vendor.prompts).toEqual([{ text: expect.stringContaining('First message'), model, effort, conversation: expect.any(String), resumed: null }]);
    });

    scenario('shows the model and effort the vendor really ran with', async ({ vendor }, conversation) => {
      await vendor.say('Hello');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      const { model, effort } = vendor.prompts[0]!;
      await vi.waitFor(() => expect(conversation.shownChoice()).toEqual({ model, effort }));
    });

    check('shows no effort that neither the person chose nor the vendor named', async engine => {
      const conversation = await start({ ...engine, effort: null }, 'First message');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        await engine.vendor.say('Hello');
        await engine.vendor.finishTurn();
        expect(await conversation.outcome()).toEqual(COMPLETED);
        expect([null, engine.vendor.prompts[0]!.effort]).toContain(conversation.shownChoice().effort);
      } finally {
        await conversation.dispose();
      }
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

    scenario('asks only once for a tool the person allows for the whole conversation', async ({ vendor, grantableTool = TOOL }, conversation, notApplicable) => {
      if (!grantableTool) return notApplicable('this Agent offers no lasting answer');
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
      const sent = conversation.sendWhileBusy('Also this');
      void sent.catch(() => undefined);
      if (steers) await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining('Also this')]));
      else expect(vendor.prompts).toHaveLength(1);
      await vendor.finishTurn();
      if (!steers) {
        await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(['First message', 'Also this'].map(text => expect.stringContaining(text))));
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

    for (const [name, { personReads, frames }] of Object.entries(recording?.cases ?? {})) {
      scenario(`says so and goes on when ${name} (recorded with ${agent} ${recording!.cli})`, async ({ vendor }, conversation) => {
        await vendor.replay!(frames);
        expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringMatching(new RegExp(personReads, 'i')) });
        await conversation.send('Go on');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual(COMPLETED);
      });
    }

    scenario('tells the sender of a waiting message why the turn before it failed', async (engine, conversation, notApplicable) => {
      if (start === openSession) return notApplicable('a Session keeps the message in its queue');
      if (canSteer(engine)) return notApplicable('the message joins the running turn');
      const sent = conversation.sendWhileBusy('Also this');
      void sent.catch(() => undefined);
      await engine.vendor.hitUsageLimit();
      await expect(sent).rejects.toThrow(/limit/i);
    });

    for (const reason of ['Your plan does not include this model.', 'Requests for this workspace are under review.']) {
      check(`says why the vendor refused to start (${reason})`, async engine => {
        const secret = 'fake-vendor-secret-token';
        engine.vendor.refuseStart(`${reason} Bearer ${secret}`);
        const conversation = await start(engine, 'First message').catch((error: unknown) => error as Error);
        if (conversation instanceof Error) {
          expect(conversation.message).toContain(reason);
          expect(conversation.message).not.toContain(secret);
        } else {
          try {
            expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringContaining(reason) });
            expect(conversation.shown()).not.toContain(secret);
          } finally { await conversation.dispose(); }
        }
      });
    }

    check('keeps the reason of a failed turn when closing the engine fails too', async engine => {
      const conversation = await start(withFailingClose(engine), 'First message');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.hitUsageLimit();
      expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringMatching(/limit/i) });
      await conversation.dispose().catch(() => undefined);
    });

    scenario('never sends a message twice when its answer is lost', async ({ vendor }, conversation) => {
      await vendor.finishTurn();
      await conversation.outcome();
      vendor.loseNextAnswer();
      await conversation.send('Do this once').catch(() => undefined);
      expect((await conversation.outcome()).status).not.toBe('completed');
      const reopened = await conversation.reopen('And now this');
      try {
        await vi.waitFor(() => expect(vendor.prompts.at(-1)!.text).toContain('And now this'), { timeout: 5_000 });
        await vendor.finishTurn();
        expect(await reopened.outcome()).toEqual(COMPLETED);
        expect(vendor.prompts.filter(prompt => prompt.text.includes('Do this once'))).toHaveLength(1);
      } finally {
        await reopened.dispose();
      }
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
