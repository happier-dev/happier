import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { canSteer, openSession, startRun, withFailingClose, type BusyChoice, type EngineConversation } from './host';
import { getHappierTempRoot } from '@happier-dev/cli-common/tempDirs';
import type { VendorRecording } from './recordings/fill';
import type { SimulatedEngine, WithSimulatedEngine } from './types';

let home: string;
beforeEach(() => {
  // The name stays short, because some Agents put a socket into their temporary folder.
  home = mkdtempSync(join(tmpdir(), 'eng-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  mkdirSync(join(home, 't'));
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, join(home, 't'));
  reloadConfiguration();
});
afterEach(() => {
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(home, { recursive: true, force: true });
});

const COMPLETED = { status: 'completed', reason: '' };
const TOOL = { name: 'Bash', input: { command: 'ls' } };

/** The scenarios in which a message has to reach the running turn. */
const ADDS = ['adds a message', 'never stops the work for a message sent without a choice', 'takes "Steer now"'];

/**
 * Faults these scenarios found and their fix has not landed yet, by their row in the engine plan; * is every Agent. Such a
 * scenario must fail; once its fault is fixed it turns that Agent's test red until its line is deleted here.
 */
const OPEN_FAULTS: Readonly<Record<string, string>> = {
  'Codex, background Run: asks only once': 'A5: the lasting answer reaches Codex as a refusal',
  'Pi, background Run: asks only once': 'A5: the lasting answer reaches Pi as a refusal',
  ...Object.fromEntries(['Session', 'background Run'].map(surface => [`OpenCode, ${surface}: says why the vendor refused`,
    'A6: OpenCode refuses in the turn, not at the start; the person reads that the provider refused, not its own words'])),
  'OpenCode, background Run: asks only once': 'A5: the lasting answer reaches OpenCode as a refusal',
  ...Object.fromEntries(['Codex', 'Pi', 'OpenCode', 'Copilot', 'Kiro', 'FX', 'Antigravity', 'Oh My Pi', 'Muse'].flatMap(agent => ADDS.map(scenario =>
    [`${agent}, background Run: ${scenario}`, 'A11: the message waits although this Agent can take it now, because the conversation adapter of a detached Run only opens a new turn']))),
  ...Object.fromEntries(['Kimi', 'Antigravity'].map(agent =>
    [`${agent}, Session: runs a tool`, 'A3: Session denial closes the native connection before delivering the refusal'])),
  ...Object.fromEntries(['Qwen', 'Auggie', 'Gemini', 'Kilo', 'Devin', 'Custom ACP', 'CodeBuddy', 'Grok', 'Droid'].map(agent =>
    [`${agent}, Session: shows the Agent at work`, 'the turn is recorded only with the first words of the Agent; until then the Session looks idle and "Stop and send" stops nothing'])),
  ...Object.fromEntries(['Kimi', 'Qwen', 'Gemini', 'Kilo', 'Devin', 'CodeBuddy', 'Cursor', 'Grok', 'Auggie', 'Droid'].map(agent =>
    [`${agent}, Session: takes "Steer now"`, 'N12: a Session lets the message wait and says nothing'])),
  'Kimi, background Run: runs a tool': 'A3: Run denial closes the native connection before delivering the refusal',
  ...Object.fromEntries(['Session', 'background Run'].flatMap(surface => ADDS.map(scenario =>
    [`Custom ACP, ${surface}: ${scenario}`, 'a configured Agent declares steering, but its ACP definition has none, so the message waits for the end of the turn']))),
  'Copilot, Session: shows the model and effort': 'B1c: the Session picker hides the effort the native model reports when its request override is absent',
  ...Object.fromEntries(['Gemini', 'Kilo', 'Qwen', 'Kiro', 'Auggie', 'CodeBuddy', 'FX', 'Antigravity', 'Cursor', 'Droid', 'Kimi', 'Custom ACP'].map(agent =>
    [`${agent}, background Run: shows the model and effort`, 'B1c: a Run names only an effort whose option is called "reasoning_effort"'])),
};

/** Names the process that made a private folder; it lies beside the folder. */
const MARKER = '.owner.json';

/** The folders in the temporary one. Happier's own folder for local connections stays; what is in it must go. */
const readTemporaryFolders = () => {
  const own = `happier-${process.getuid?.() ?? 'user'}`;
  return readdirSync(tmpdir(), { withFileTypes: true }).flatMap(entry => !entry.isDirectory() ? []
    : entry.name === own ? readdirSync(join(tmpdir(), own)).filter(name => !name.endsWith(MARKER)) : [entry.name]);
};

/** Every scenario against one engine, as a Session and as a background Run. */
export const describeEngine = (agent: string, withEngine: WithSimulatedEngine, recording?: VendorRecording) => describe(agent, () => {
  describe.each([['Session', openSession], ['background Run', startRun]] as const)('as a %s', (surface, start) => {
    /** `notApplicable` reports a scenario as skipped with its reason, never as passed. */
    const check = (name: string, act: (engine: SimulatedEngine, notApplicable: (why: string) => never) => Promise<void>) => {
      const fault = Object.entries(OPEN_FAULTS).find(([scenarioStart]) => `${agent}, ${surface}: ${name}`.startsWith(scenarioStart.replace('*', agent)))?.[1];
      return (fault ? it.fails : it)(fault ? `${name} [open fault ${fault}]` : name,
        context => withEngine(async engine => {
          const folders = readTemporaryFolders();
          await act(engine, why => context.skip(`doesn't apply: ${why}`));
          await vi.waitFor(() => expect({ running: engine.vendor.running, folders: readTemporaryFolders() }, 'left behind after the end').toEqual({ running: 0, folders }), { timeout: 5_000 });
        }));
    };
    /** Starts the conversation with one message and waits until the vendor runs it. */
    const scenario = (name: string, act: (engine: SimulatedEngine, conversation: EngineConversation, notApplicable: (why: string) => never) => Promise<void>) => check(name, async (engine, notApplicable) => {
      const conversation = await start(engine, 'First message');
      try {
        await vi.waitFor(async () => {
          if (!engine.vendor.prompts.length) throw new Error('The vendor got no message');
        }, { timeout: 5_000 });
        await act(engine, conversation, notApplicable);
        expect(conversation.openAsks, 'questions nobody can answer any more').toBe(0);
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

    check('removes the marker of every private folder with the folder', async engine => {
      const conversation = await start(engine, 'First message');
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.finishTurn();
      await conversation.outcome();
      await conversation.dispose();
      expect(readdirSync(tmpdir(), { recursive: true }).map(String).filter(name => name.endsWith(MARKER))).toEqual([]);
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

    // While the Agent works, what the vendor received decides, never only that the message came through somehow.
    const joinsTurn = async ({ vendor }: SimulatedEngine, conversation: EngineConversation, choice: BusyChoice) => {
      await vi.waitFor(() => expect(conversation.working).toBe(true));
      const sent = conversation.sendWhileBusy('Also this', choice);
      void sent.catch(() => undefined);
      await vi.waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining('Also this')]));
      await vendor.finishTurn();
      await sent;
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect({ turns: vendor.prompts.length, stops: vendor.stops }).toEqual({ turns: 1, stops: 0 });
    };
    const waitsForTurn = async ({ vendor }: SimulatedEngine, conversation: EngineConversation, choice: BusyChoice) => {
      const sent = conversation.sendWhileBusy('Also this', choice);
      void sent.catch(() => undefined);
      await vendor.say('Still working');
      expect({ turns: vendor.prompts.length, steers: vendor.steers, stops: vendor.stops }).toEqual({ turns: 1, steers: [], stops: 0 });
      await vendor.finishTurn();
      await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(['First message', 'Also this'].map(text => expect.stringContaining(text))));
      await vendor.finishTurn();
      await sent;
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect({ steers: vendor.steers, stops: vendor.stops }).toEqual({ steers: [], stops: 0 });
    };

    scenario('adds a message to the running turn', async (engine, conversation, notApplicable) => {
      if (!canSteer(engine)) return notApplicable('this Agent takes nothing into a running turn');
      await joinsTurn(engine, conversation, 'add to turn');
    });

    scenario('lets a message wait for the end of the turn when the Agent takes nothing into it', async (engine, conversation, notApplicable) => {
      if (canSteer(engine)) return notApplicable('this Agent takes messages into a running turn');
      await waitsForTurn(engine, conversation, 'add to turn');
    });

    scenario('lets a message wait when the person chose "Wait for turn"', (engine, conversation) => waitsForTurn(engine, conversation, 'wait for turn'));

    scenario('never stops the work for a message sent without a choice, as Agents and Workflows do', (engine, conversation) =>
      (canSteer(engine) ? joinsTurn : waitsForTurn)(engine, conversation, null));

    scenario('shows the Agent at work before it has said anything', (_engine, conversation) => vi.waitFor(() => expect(conversation.working).toBe(true)));

    scenario('stops the turn and then sends when the person chose "Stop and send"', async ({ vendor }, conversation) => {
      await vendor.say('Working');
      await vi.waitFor(() => expect(conversation.working).toBe(true));
      await conversation.sendWhileBusy('Do this instead', 'stop and send');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect({ steers: vendor.steers, stops: vendor.stops }).toEqual({ steers: [], stops: 1 });
      expect(vendor.prompts[1]).toMatchObject({ text: expect.stringContaining('Do this instead'), conversation: vendor.prompts[0]!.conversation });
      if (surface === 'background Run') {
        await vendor.say('The replacement answer');
        await vi.waitFor(() => expect(conversation.working).toBe(true));
      }
      await vendor.finishTurn();
      if (surface === 'background Run') {
        await vi.waitFor(() => expect(conversation.working).toBe(false));
        expect(await conversation.outcome()).toEqual(COMPLETED);
      }
    });

    scenario('shows the answer to a message sent while the Agent worked', async ({ vendor }, conversation) => {
      const sent = conversation.sendWhileBusy('Also this', 'wait for turn');
      void sent.catch(() => undefined);
      await vendor.finishTurn();
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await vendor.say('The second answer');
      await vendor.finishTurn();
      await vi.waitFor(() => expect(conversation.shown()).toContain('The second answer'), { timeout: 3_000 });
    });

    scenario('takes "Steer now" into the turn or refuses it with a reason', async (engine, conversation) => {
      if (canSteer(engine)) return await joinsTurn(engine, conversation, 'steer now');
      const { vendor } = engine;
      await vendor.say('Working');
      await vi.waitFor(() => expect(conversation.working).toBe(true));
      await expect(conversation.sendWhileBusy('Also this', 'steer now')).rejects.toThrow(/steer/i);
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect({ turns: vendor.prompts.length, steers: vendor.steers, stops: vendor.stops }).toEqual({ turns: 1, steers: [], stops: 0 });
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

    scenario('withdraws an open question when the person stops the turn', async ({ vendor }, conversation) => {
      void vendor.askForTool(TOOL).catch(() => undefined);
      await vi.waitFor(() => expect(conversation.openAsks).toBe(1));
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: 'cancelled' });
      await vi.waitFor(() => expect(conversation.openAsks).toBe(0));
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
      const sent = conversation.sendWhileBusy('Also this', 'add to turn');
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

    scenario('continues its own vendor conversation, model and effort from what was stored', async ({ vendor, model, effort }, conversation) => {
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
