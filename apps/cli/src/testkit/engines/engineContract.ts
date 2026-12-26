import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { removeTempDir } from '@/testkit/fs/tempDir';
import { logger } from '@/ui/logger';
import { canSteer, openSession, startRun, withFailingClose, type BusyChoice, type EngineConversation } from './host';
import { getHappierTempRoot } from '@happier-dev/cli-common/tempDirs';
import type { ConversationRecording, VendorRecording } from './recordings/fill';
import type { SimulatedEngine, WithSimulatedEngine } from './types';

let home: string;
/** Windows can need over a second to save a turn's end and start the next Agent; Vitest's own wait is one second. */
const waitFor = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 5_000 });
let logStart = 0;
/** Where the running scenario stands, for the report of one that hangs. */
let readStage: (() => object) | null = null;
const readLog = () => {
  logger.flushSync();
  return existsSync(logger.logFilePath) ? readFileSync(logger.logFilePath, 'utf8') : '';
};
beforeEach(() => {
  // The name stays short, because some Agents put a socket into their temporary folder.
  home = mkdtempSync(join(tmpdir(), 'eng-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  mkdirSync(join(home, 't'));
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, join(home, 't'));
  reloadConfiguration();
  logStart = readLog().length;
});
afterEach(async ({ task }) => {
  // A hang that only another computer shows can't be looked at later: say what is known now.
  if (task.result?.state === 'fail') console.error('Left at the failure:', readStage?.(), readLog().slice(logStart).split('\n').slice(-100).join('\n'));
  readStage = null;
  vi.unstubAllEnvs();
  reloadConfiguration();
  await removeTempDir(home);
});

const COMPLETED = { status: 'completed', reason: '' };
const TOOL = { name: 'Bash', input: { command: 'ls' } };
const OTHER_TOOL = { name: 'Write', input: { filePath: 'other.txt', command: 'rm other.txt' } };
const conversations = Object.values(import.meta.glob<ConversationRecording>('./recordings/*.conversation.json', { eager: true, import: 'default' }));

/**
 * Faults these scenarios found and their fix has not landed yet, by their row in the engine plan; * is every Agent. Such a
 * scenario must fail; once its fault is fixed it turns that Agent's test red until its line is deleted here.
 */
const OPEN_FAULTS: Readonly<Record<string, string>> = {
  'Claude, background Run: shows a background report and answers the next message': '32',
  'Codex, Session: shows the plan (conversation recorded': '5',
  'Codex, background Run: shows the plan (conversation recorded': '5',
};

/** The processes that were started for this conversation's folder: the Agent and what holds it. */
const readProcesses = (folder: string) => process.platform === 'win32'
  // Windows refuses to remove a folder a process still works in, so the end of each scenario checks it there.
  ? [] : execFileSync('ps', ['-Aww', '-o', 'args='], { encoding: 'utf8', maxBuffer: 1 << 28 }).split('\n').filter(line => line.includes(folder));

/** Names the process that made a private folder; it lies beside the folder. */
const MARKER = '.owner.json';

/** The folders in the temporary one. Happier's own folder for local connections stays; what is in it must go. */
const readTemporaryFolders = () => {
  const own = basename(getHappierTempRoot());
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
          readStage = () => ({ running: engine.vendor.running, messages: engine.vendor.prompts.length, stops: engine.vendor.stops,
            folders: readTemporaryFolders().filter(name => !folders.includes(name)) });
          await act(engine, why => context.skip(`doesn't apply: ${why}`));
          await waitFor(() => expect({ running: engine.vendor.running, processes: readProcesses(engine.cwd), folders: readTemporaryFolders() },
            'left behind after the end').toEqual({ running: 0, processes: [], folders }));
        }));
    };
    /** Starts the conversation with one message and waits until the vendor runs it. */
    const scenario = (name: string, act: (engine: SimulatedEngine, conversation: EngineConversation) => Promise<void>,
      whyNot: (engine: SimulatedEngine) => string | false | Promise<string | false> = () => false,
      input = 'First message') => check(name, async (engine, notApplicable) => {
      const reason = await whyNot(engine);
      if (reason) return notApplicable(reason);
      const conversation = await start(engine, input);
      try {
        await waitFor(async () => {
          if (!engine.vendor.prompts.length) throw new Error('The vendor got no message');
        });
        await act(engine, conversation);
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
      await waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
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
      await waitFor(() => expect(conversation.shownChoice()).toEqual({ model, effort }));
    });

    check('shows no effort that neither the person chose nor the vendor named', async engine => {
      const conversation = await start({ ...engine, effort: null }, 'First message');
      try {
        await waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await engine.vendor.say('Hello');
        await engine.vendor.finishTurn();
        expect(await conversation.outcome()).toEqual(COMPLETED);
        expect([null, engine.vendor.prompts[0]!.effort]).toContain(conversation.shownChoice().effort);
      } finally {
        await conversation.dispose();
      }
    });

    scenario('runs a tool the person allows and refuses one the person denies', async ({ vendor }, conversation) => {
      const allowed = vendor.askForTool(TOOL);
      await conversation.answer('approved');
      expect(await allowed).toBe('allowed');
      const denied = vendor.askForTool(TOOL);
      await conversation.answer('denied');
      expect(await denied).toBe('refused');
      // Refusing one tool leaves the turn to the vendor.
      await vendor.say('Then I leave it.');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
    });

    scenario('says which refused tool ended the work when the vendor adds no word', async ({ vendor }, conversation) => {
      const denied = vendor.askForTool(TOOL);
      await conversation.answer('denied');
      expect(await denied).toBe('refused');
      await vendor.finishTurn();
      // In a Session the person sees the refused tool; a Run hands on its result, so it must not pass for a finished one.
      // Some simulated vendors always write a line of their own; that line is the Run's answer.
      const outcome = await conversation.outcome();
      const answered = ['Working on it.', '"Done"'].some(line => conversation.shown().includes(line));
      expect(outcome).toEqual(surface === 'Session' || answered ? COMPLETED
        : { status: 'failed', reason: expect.stringMatching(/^\w+ was refused\. The Agent stopped there without an answer\.$/u) });
    });

    scenario('asks only once for a tool the person allows for the whole conversation, and again for another tool', async ({ vendor, grantableTool }, conversation) => {
      const tool = grantableTool ?? TOOL;
      const [first] = await Promise.all([vendor.askForTool(tool), conversation.answer('approved_for_session')]);
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      const { asked } = conversation;
      await conversation.send('Use the same tool again, then another one');
      await waitFor(() => expect(vendor.prompts).toHaveLength(2));
      if (first !== 'allowed from now on') {
        // The vendor was not told, so the host has to remember the answer.
        expect(first).toBe('allowed');
        const again = vendor.askForTool(tool);
        await waitFor(async () => expect(await Promise.race([again, conversation.asked > asked ? 'asked again' : 'no answer yet'])).not.toBe('no answer yet'));
        expect(conversation.asked).toBe(asked);
        expect(await again).toBe('allowed');
      }
      const other = vendor.askForTool(OTHER_TOOL);
      await waitFor(() => expect(conversation.openAsks, 'the other tool waits for the person').toBe(1));
      await conversation.answer('approved');
      expect(await other).toBe('allowed');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
    }, engine => engine.grantableTool === null && 'this Agent offers no lasting answer');

    // While the Agent works, what the vendor received decides, never only that the message came through somehow.
    const joinsTurn = async ({ vendor }: SimulatedEngine, conversation: EngineConversation, choice: BusyChoice) => {
      await waitFor(() => expect(conversation.working).toBe(true));
      const sent = conversation.sendWhileBusy('Also this', choice);
      void sent.catch(() => undefined);
      await waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining('Also this')]));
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
      await waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(['First message', 'Also this'].map(text => expect.stringContaining(text))));
      await vendor.finishTurn();
      await sent;
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect({ steers: vendor.steers, stops: vendor.stops }).toEqual({ steers: [], stops: 0 });
    };

    scenario('adds a message to the running turn', (engine, conversation) => joinsTurn(engine, conversation, 'add to turn'),
      async engine => !(await canSteer(engine)) && 'this Agent takes nothing into a running turn');

    scenario('lets a message wait for the end of the turn when the Agent takes nothing into it', (engine, conversation) => waitsForTurn(engine, conversation, 'add to turn'),
      async engine => await canSteer(engine) && 'this Agent takes messages into a running turn');

    scenario('lets a message wait when the person chose "Wait for turn"', (engine, conversation) => waitsForTurn(engine, conversation, 'wait for turn'));

    scenario('never stops the work for a message sent without a choice, as Agents and Workflows do', async (engine, conversation) =>
      (await canSteer(engine) ? joinsTurn : waitsForTurn)(engine, conversation, null));

    scenario('shows the Agent at work before it has said anything', (_engine, conversation) => waitFor(() => expect(conversation.working).toBe(true)));

    scenario('stops the turn and then sends when the person chose "Stop and send"', async ({ vendor }, conversation) => {
      await vendor.say('Working');
      await waitFor(() => expect(conversation.working).toBe(true));
      await conversation.sendWhileBusy('Do this instead', 'stop and send');
      await waitFor(() => expect(vendor.prompts).toHaveLength(2));
      expect({ steers: vendor.steers, stops: vendor.stops }).toEqual({ steers: [], stops: 1 });
      expect(vendor.prompts[1]).toMatchObject({ text: expect.stringContaining('Do this instead'), conversation: vendor.prompts[0]!.conversation });
      await vendor.say('The replacement answer');
      if (surface === 'background Run') await waitFor(() => expect(conversation.working).toBe(true));
      await vendor.finishTurn();
      await waitFor(() => expect(conversation.shown()).toContain('The replacement answer'));
      if (surface === 'background Run') {
        await waitFor(() => expect(conversation.working).toBe(false));
        expect(await conversation.outcome()).toEqual(COMPLETED);
      }
    });

    scenario('shows the answer to a message sent while the Agent worked', async ({ vendor }, conversation) => {
      const sent = conversation.sendWhileBusy('Also this', 'wait for turn');
      void sent.catch(() => undefined);
      await vendor.finishTurn();
      await waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await vendor.say('The second answer');
      await vendor.finishTurn();
      await waitFor(() => expect(conversation.shown()).toContain('The second answer'));
    });

    scenario('takes "Steer now" into the turn or refuses it with a reason', async (engine, conversation) => {
      if (await canSteer(engine)) return await joinsTurn(engine, conversation, 'steer now');
      const { vendor } = engine;
      await vendor.say('Working');
      await waitFor(() => expect(conversation.working).toBe(true));
      await expect(conversation.sendWhileBusy('Also this', 'steer now')).rejects.toThrow(/steer/i);
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect({ turns: vendor.prompts.length, steers: vendor.steers, stops: vendor.stops }).toEqual({ turns: 1, steers: [], stops: 0 });
    });

    scenario('stops the turn and takes the next message in the same vendor conversation', async ({ vendor }, conversation) => {
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: 'cancelled' });
      await waitFor(() => expect(vendor.stops).toBe(1));
      await conversation.send('Second message');
      await waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await vendor.say('The answer after the stop');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      await waitFor(() => expect(conversation.shown()).toContain('The answer after the stop'));
      expect(vendor.prompts[1]!.conversation).toBe(vendor.prompts[0]!.conversation);
    });

    scenario('withdraws an open question when the person stops the turn', async ({ vendor }, conversation) => {
      void vendor.askForTool(TOOL).catch(() => undefined);
      await waitFor(() => expect(conversation.openAsks).toBe(1));
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: 'cancelled' });
      await waitFor(() => expect(conversation.openAsks).toBe(0));
    });

    scenario('says that the usage limit ended the turn and goes on with the next message', async ({ vendor }, conversation) => {
      await vendor.hitUsageLimit();
      expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringMatching(/limit/i) });
      await conversation.send('Go on');
      await waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
    });

    for (const [name, { personReads, frames }] of Object.entries(recording?.cases ?? {})) {
      scenario(`says so and goes on when ${name} (recorded with ${agent} ${recording!.cli})`, async ({ vendor }, conversation) => {
        await vendor.replay!(frames);
        expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringMatching(new RegExp(personReads, 'i')) });
        await conversation.send('Go on');
        await waitFor(() => expect(vendor.prompts).toHaveLength(2));
        await vendor.finishTurn();
        expect(await conversation.outcome()).toEqual(COMPLETED);
      });
    }

    for (const { name, cli, input, steps } of conversations.filter(record => record.agent === agent)) {
      scenario(`${name} (conversation recorded with ${agent} ${cli})`, async ({ vendor }, conversation) => {
        try {
          const missing: string[] = [];
          for (const step of steps) {
            await vendor.replay!(step.frames, step.onStop);
            if (step.onStop) {
              await waitFor(() => expect(conversation.working).toBe(true));
              await conversation.stop();
            }
            if (step.status) expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: step.status });
            if (step.shown) {
              const { shown } = step;
              await waitFor(() => expect(conversation.shown()).toContain(shown)).catch(() => { missing.push(shown); });
            }
            if (step.approve) {
              await waitFor(() => expect(conversation.openAsks).toBe(1));
              await conversation.answer('approved');
              expect(conversation.asked).toBe(1);
            }
            if (step.send) {
              const prior = vendor.prompts.length;
              await conversation.send(step.send);
              await waitFor(() => expect(vendor.prompts).toHaveLength(prior + 1));
            }
          }
          expect(missing, 'recorded output missing from the conversation').toEqual([]);
        } finally {
          vendor.reportUnreadEvents?.();
        }
      }, undefined, input);
    }

    scenario('tells the sender of a waiting message why the turn before it failed', async (engine, conversation) => {
      const sent = conversation.sendWhileBusy('Also this', 'add to turn');
      void sent.catch(() => undefined);
      await engine.vendor.hitUsageLimit();
      await expect(sent).rejects.toThrow(/limit/i);
    }, async engine => (start === openSession && 'a Session keeps the message in its queue') || (await canSteer(engine) && 'the message joins the running turn'));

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
      let failedCloses = 0;
      const conversation = await start(withFailingClose(engine, () => { failedCloses++; }), 'First message');
      await waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.hitUsageLimit();
      expect(await conversation.outcome()).toEqual({ status: 'failed', reason: expect.stringMatching(/limit/i) });
      await conversation.dispose().catch(() => undefined);
      await waitFor(() => expect(failedCloses, 'the close that had to fail').toBeGreaterThan(0));
    });

    scenario('never sends a message twice when its answer is lost', async ({ vendor }, conversation) => {
      await vendor.finishTurn();
      await conversation.outcome();
      vendor.loseNextAnswer();
      const sendFailure = await conversation.send('Do this once').then(() => null, (error: unknown) => error);
      if (sendFailure) {
        expect(sendFailure).toMatchObject({ message: expect.stringMatching(/^(execution_run_send_outcome_unknown|pi_input_outcome_unknown):/) });
      } else {
        expect((await conversation.outcome()).status).not.toBe('completed');
      }
      const reopened = await conversation.reopen('And now this');
      try {
        await waitFor(() => expect(vendor.prompts.at(-1)!.text).toContain('And now this'));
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
        await waitFor(() => expect(vendor.prompts).toHaveLength(2));
        await vendor.finishTurn();
        expect(await reopened.outcome()).toEqual(COMPLETED);
        expect(vendor.prompts[1]).toMatchObject({ model, effort, resumed: vendor.prompts[0]!.conversation });
      } finally {
        await reopened.dispose();
      }
    });
  });
});
