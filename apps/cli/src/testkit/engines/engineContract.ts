/// <reference types="vite/client" />

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { compareTranscriptMessagesOldestFirst, type Message } from '@happier-dev/session-core/messages';
import { createReducer, projectSidechainMessages, reducer } from '@happier-dev/session-core/reducer';
import { normalizeToolCallForRendering } from '@happier-dev/session-core/tools';
import { resolveToolErrorDetailsDisplay, resolveToolResultPreview } from '../../../../ui/sources/components/tools/shell/presentation/toolResultDisplayText';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { observeWorkflowDetachedExecutionRunInput } from '@/daemon/workflows/stepExecution';
import { removeTempDir } from '@/testkit/fs/tempDir';
import { logger } from '@/ui/logger';
import { canSteer, createRunParentSession, openCloudSession, openSession, readAnswer, startRun, withFailingClose, type BusyChoice, type CloudHome, type EngineConversation } from './host';
import { getHappierTempRoot } from '@happier-dev/cli-common/tempDirs';
import type { ConversationRecording, VendorRecording } from './recordings/fill';
import twoThoughts from './recordings/opencode-two-thoughts.json';
import { playMissingAnswerControl, playToolThenNoLastWord } from './toolThenNoLastWord';
import type { CloudEnd, CloudEngine, CloudSituation, SimulatedEngine, WithSimulatedEngine } from './types';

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

/** Exercise distinct choices at the vendor and at the person's read surface. */
export function describeEngineEffort(agent: string, withEngine: WithSimulatedEngine, clear?: 'default') {
  it.each(['Session', 'Run'] as const)(`${agent} keeps the chosen effort in a %s`, surface => withEngine(async engine => {
    const first = engine.effort;
    if (!first) throw new Error('The fixture must offer an effort choice');
    const next = first === 'high' ? 'low' : 'high';
    const choices = clear ? [first, next, clear] : [first, next];
    const checkEffort = async (conversation: EngineConversation, promptCount: number, effort: string) => {
      await waitFor(() => expect(engine.vendor.prompts).toHaveLength(promptCount));
      await engine.vendor.say('Done.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect(engine.vendor.prompts[promptCount - 1]!.effort).toBe(effort === clear ? null : effort);
      // A cleared choice shows the default or nothing, never the earlier effort.
      expect(effort === clear ? [clear, null] : [effort]).toContain(conversation.shownChoice().effort);
    };
    if (surface === 'Session') {
      const session = await openSession(engine, 'First message');
      try {
        await checkEffort(session, 1, first);
        for (const [index, effort] of choices.slice(1).entries()) {
          await session.chooseEffort(effort);
          await session.send(`Message ${index + 2}`);
          await checkEffort(session, index + 2, effort);
        }
      } finally {
        await session.dispose();
      }
    } else {
      // Run configuration is chosen at launch, so a new choice starts a new Run.
      for (const [index, effort] of choices.entries()) {
        const run = await startRun({ ...engine, effort }, `Message ${index + 1}`);
        try {
          await checkEffort(run, index + 1, effort);
        } finally {
          await run.dispose();
        }
      }
    }
  }));
}

type AppRow =
  | { kind: 'assistant' | 'thought' | 'failure'; text: string }
  | { kind: 'tool'; name: string; failed: boolean; text: string }
  | { kind: 'compaction'; name: string; failed: boolean };

function readAppRows(messages: Iterable<Message>): AppRow[] {
  return [...messages].sort(compareTranscriptMessagesOldestFirst).flatMap<AppRow>(message => {
    if (message.kind === 'tool-call') {
      const tool = normalizeToolCallForRendering(message.tool);
      const failed = tool.state === 'error';
      return [{
        kind: 'tool', name: message.tool.name, failed,
        text: failed ? resolveToolErrorDetailsDisplay(tool.result).text : resolveToolResultPreview(tool.result) ?? '',
      }];
    }
    if (message.kind === 'agent-event') {
      if (message.event.type === 'context-compaction') return [{
        kind: 'compaction', name: message.event.phase, failed: message.event.phase === 'failed',
      }];
      if (message.event.type === 'message' && message.meta?.runtimeIssueV1) {
        return [{ kind: 'failure', text: message.event.message }];
      }
      return [];
    }
    if (message.kind !== 'agent-text') return [];
    return [{
      kind: message.meta?.runtimeIssueV1 ? 'failure' : message.isThinking ? 'thought' : 'assistant',
      text: message.text,
    }];
  });
}

/** The App reads the same stored state with its own type for it. */
type ReducerAgentState = Parameters<typeof reducer>[2];

function observeAppRows(conversation: EngineConversation) {
  const live = createReducer();
  const liveMessages = new Map<string, Message>();
  const received = new Map<string, string>();
  return {
    live() {
      const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
      // A streamed answer keeps its row and grows, so the App also gets rows that changed.
      const changed = rows.filter(row => received.get(row.id) !== JSON.stringify(row));
      for (const row of changed) received.set(row.id, JSON.stringify(row));
      const update = reducer(live, changed, agentState as ReducerAgentState);
      for (const id of update.removedRootMessageIds ?? []) liveMessages.delete(id);
      for (const message of update.messages) liveMessages.set(message.id, message);
      return readAppRows(sidechainId ? projectSidechainMessages(live, sidechainId) : liveMessages.values());
    },
    reopened() {
      const { rows, agentState, sidechainId } = conversation.readAppTranscriptSources();
      const reopened = createReducer();
      const { messages } = reducer(reopened, rows, agentState as ReducerAgentState, [], { mainHistoryStartLoaded: true });
      return readAppRows(sidechainId ? projectSidechainMessages(reopened, sidechainId) : messages);
    },
  };
}

const CLOUD_REPLY = 'The complete cloud answer, with both sentences. It ends here.';
const CLOUD_NEXT = 'The second cloud answer has its own text.';

/** Cloud Sessions exercise vendor turns through the computer publisher. */
export function describeCloudEngine(engine: CloudEngine, getHome: () => CloudHome) {
  describe(engine.agentId + ' Cloud Session', () => {
    function check(situation: CloudSituation, name: string, exercise: (journey: Awaited<ReturnType<typeof open>>) => Promise<void>) {
      it(name, async context => {
        const reason = engine.unsupported[situation];
        if (reason) return context.skip(`doesn't apply: ${reason}`);
        const journey = await open(engine.freshSession === true || engine.freshSession === situation, situation === 'restartRunning');
        try {
          await exercise(journey);
        } finally {
          await journey.close();
        }
      });
    }

    async function open(fresh: boolean, pairedTerminal: boolean) {
      const fixture = await getHome().createSession('', { enqueueImmediately: false, pairedTerminal });
      const vendor = engine.createVendor();
      const bind = (resume?: string) => openCloudSession(engine, vendor, fixture, resume);
      let active: Awaited<ReturnType<typeof bind>>;
      try {
        active = await bind(fresh ? undefined : engine.retainedId);
      } catch (error) {
        await fixture.close();
        throw error;
      }
      let count = 0;
      const turnId = () => `cloud-turn-${count}`;
      const readTurn = () => active.readTurn(turnId());
      const observe = async () => { await active.observe(); };
      const working = () => waitFor(async () => expect(await readTurn()).toMatchObject({ status: 'in_progress' }));
      const start = async (mayBeRefused = false) => {
        const text = `Cloud question ${++count}`;
        active.send(turnId(), text);
        await waitFor(() => {
          if (!mayBeRefused) expect(active.readSubmitError(), 'core submission error').toBeUndefined();
          expect(vendor.submissions, 'the vendor got each question once').toEqual(
            Array.from({ length: count }, (_, index) => `Cloud question ${index + 1}`));
        });
        if (!mayBeRefused) await working();
      };
      const refused = (expected: string | Record<string, unknown>) => waitFor(() => {
        expect(active.readRefusal()).toMatchObject(typeof expected === 'string' ? { code: expected } : expected);
      });
      const settled = () => waitFor(async () => {
        await observe();
        const row = await readTurn();
        expect(row?.status).toMatch(/^(completed|failed|cancelled)$/);
        return row!;
      });
      const agentMessages = async () => (await fixture.readTranscript()).filter(row => row.messageRole === 'agent');
      const visibleOnce = (text: string) => waitFor(async () => {
        const transcript = (await agentMessages()).map(row => JSON.stringify(row.content)).join('\n');
        expect(transcript.split(text), 'whole assistant reply or explanation, written once').toHaveLength(2);
      });
      const reply = async (text: string) => {
        expect((await settled()).status).toBe('completed');
        await observe();
        await visibleOnce(text);
      };
      const end = (outcome: CloudEnd) => {
        vendor.end(outcome);
        vendor.releaseFinishedStream?.();
      };
      const next = async () => {
        await start();
        end({ text: CLOUD_NEXT });
        await reply(CLOUD_NEXT);
      };
      const restart = async (afterExit?: () => Promise<void>, orderly = false) => {
        const providerId = active.readProviderId();
        expect(providerId, 'the publishing runtime found the vendor Session').toBe(engine.retainedId);
        await active.waitForTurnPublication(turnId());
        await active.dispose();
        if (orderly) {
          await fixture.client.endSessionAndClose();
          expect(fixture.packets.some(packet => packet.event === 'session-end'
            && (packet.response as { ok?: boolean }).ok)).toBe(true);
        }
        await fixture.restartPublisher({ retireBeforeDispatch: true, lostConnection: !orderly && afterExit !== undefined,
          beforeReplacement: afterExit });
        active = await bind(providerId);
      };
      return { vendor, start, working, refused, settled, agentMessages, reply, visibleOnce, end, next, restart, observe, readTurn,
        requestCloudObservationWithoutRunner: fixture.requestCloudObservationWithoutRunner,
        async stopReplacement() {
          await fixture.stopMachinePublisher();
          await active.dispose();
        },
        readRefusalIssue: () => active.readRefusalIssue(),
        readProgress: () => active.readProgress(),
        stop: () => active.stop(),
        async close() {
          vendor.dispose?.();
          try { await active.dispose(); }
          finally { await fixture.close(); }
        },
      };
    }

    check('paused', 'shows the vendor pause and accepts a later message', async ({ start, working, end, observe, settled, reply, visibleOnce, next }) => {
      await start();
      end('paused');
      const pause = engine.pause!;
      if ('notice' in pause) {
        await observe();
        await visibleOnce(pause.notice);
        await working();
        end({ text: CLOUD_REPLY }); // The person answered the elicitation in Factory.
        await reply(CLOUD_REPLY);
      } else {
        expect(await settled()).toMatchObject({ status: 'failed', lastRuntimeIssue: { code: pause.failure } });
      }
      await next();
    });

    check('credit', 'shows that the account is out of credit and can send after it recovers', async ({ vendor, start, end, reply, settled, refused, next }) => {
      await start();
      end({ text: CLOUD_REPLY });
      await reply(CLOUD_REPLY);
      vendor.exhaust!();
      await start(true);
      if (engine.creditRefusal) await refused(engine.creditRefusal);
      else expect(await settled()).toMatchObject({ status: 'failed', lastRuntimeIssue: { code: 'usage_limit' } });
      await next();
    });

    if (engine.agentId === 'devin' || engine.agentId === 'droid') {
      const cases = engine.agentId === 'devin' ? [402, 422, 429] as const : [422, 429] as const;
      for (const status of cases) {
        check('credit', `describes an HTTP ${status} submission refusal and accepts the next message`, async ({
          vendor, start, refused, next, readRefusalIssue,
        }) => {
          vendor.refuseNextSubmit!(status);
          await start(true);
          if (status === 429) {
            await refused({
              code: 'provider_endpoint_rate_limited',
              message: 'The Cloud vendor’s request limit was reached.',
              details: { source: 'agent_status_error', usageLimit: {
                limitCategory: 'rate_limit', quotaScope: 'unknown', retryAfterMs: 7_000,
              } },
            });
          } else {
            await refused({ message: `The Cloud vendor refused the message (HTTP ${status}).` });
          }
          expect(readRefusalIssue()).toMatchObject({
            code: status === 429 ? 'provider_endpoint_rate_limited' : 'cloud_message_refused',
            source: status === 429 ? 'agent_status_error' : 'agent_session_error',
            failureCause: { httpStatus: status, failureReason: status === 429 ? 'rate_limit' : 'unknown' },
            ...(status === 429 ? { usageLimit: { retryAfterMs: 7_000, quotaScope: 'unknown' } } : {}),
          });
          await next();
        });
      }
    }

    const empty = engine.emptyOutcome;
    check('empty', empty
      ? 'reports a typed failure when Factory ends without an answer'
      : 'completes vendor success without fabricating an answer or a failure',
    async ({ start, end, settled, next, observe, agentMessages }) => {
      await start();
      await observe();
      const before = await agentMessages();
      end('empty');
      const terminal = await settled();
      if (empty) {
        expect(terminal).toMatchObject({ status: 'failed', lastRuntimeIssue: { code: empty.failure } });
      } else {
        expect(terminal).toMatchObject({ status: 'completed', lastRuntimeIssue: null });
        await observe();
        expect(await agentMessages()).toEqual(before);
      }
      await next();
    });

    check('quiet', 'handles a stream ending before the work, without leaving the person waiting', async ({ vendor, start, working, end, observe, reply, settled, next }) => {
      await start();
      vendor.quiet!();
      if (engine.quietFailure) {
        expect(await settled()).toMatchObject({ status: 'failed', lastRuntimeIssue: { code: engine.quietFailure } });
      } else {
        await observe();
        await working();
        end({ text: CLOUD_REPLY });
        await reply(CLOUD_REPLY);
      }
      await next();
    });

    check('readRefusal', 'handles a definitive observation failure and accepts the next message', async ({
      vendor, start, observe, working, stop, settled, end, reply, next, readTurn, readProgress,
    }) => {
      if (engine.agentId === 'droid') vendor.refuseReading!(404);
      await start();
      if (engine.agentId === 'droid') {
        // Factory can accept a new turn before its Session record can be read.
        await observe();
        await working();
        vendor.refuseReading!(null);
      }
      await observe(); // Establish that the admitted turn and its vendor account can be read.
      if (engine.agentId === 'droid') await working();

      if (engine.agentId !== 'codex') {
        vendor.refuseReading!(401);
        await observe();
        const runningTurn = await readTurn();
        await waitFor(() => expect(readProgress()).toMatchObject({
          turnId: runningTurn?.turnId, phase: 'retrying', reason: 'authentication_required',
        }));
        await working();
        vendor.refuseReading!(null);
        // A person's observation can read immediately with the restored sign-in.
        await observe();
        await waitFor(() => expect(readProgress()).toBeNull());
        await working();
      }

      if (engine.agentId === 'codex') {
        vendor.quiet!();
        expect(await settled()).toMatchObject({ status: 'failed', lastRuntimeIssue: { code: 'codex_cloud_observation_lost' } });
      } else if (engine.agentId === 'kilo') {
        end({ text: CLOUD_REPLY });
        await reply(CLOUD_REPLY);
        await start();
        await observe();
        vendor.refuseReading!(404);
        expect(await settled()).toMatchObject({ status: 'failed', lastRuntimeIssue: { code: 'cloud_task_gone' } });
        vendor.refuseReading!(null);
      } else {
        vendor.refuseReading!(404);
        await expect(stop()).rejects.toMatchObject(engine.agentId === 'cursor'
          ? { code: 'cursor_cloud_target_unavailable' }
          : {
              code: engine.agentId === 'devin' ? 'devin_rest_request_rejected' : 'factory_cloud_http_404',
              details: { status: 404 },
            });
        expect(vendor.stops).toBe(1);
        vendor.quiet?.();
        expect(await settled()).toMatchObject({ status: 'failed', lastRuntimeIssue: { code: 'cloud_task_gone' } });
        vendor.refuseReading!(null);
        if (engine.agentId === 'devin') {
          await start();
          vendor.refuseReading!(403);
          expect(await settled()).toMatchObject({ status: 'failed', lastRuntimeIssue: { code: 'cloud_task_not_allowed' } });
          vendor.refuseReading!(null);
        }
      }
      await next();
    });

    check('lateStop', 'keeps the answer and allows the next message when Stop follows the vendor end', async ({ vendor, start, end, reply, stop, next }) => {
      await start();
      if (engine.lateStopRace) {
        vendor.end({ text: CLOUD_REPLY }); // The vendor ended while the publisher still observes the stream.
        await stop();
        expect(vendor.stops).toBe(1);
        vendor.releaseFinishedStream?.();
        await reply(CLOUD_REPLY);
      } else {
        end({ text: CLOUD_REPLY });
        await reply(CLOUD_REPLY);
        await stop();
        await reply(CLOUD_REPLY);
      }
      await next();
    });

    check('stop', 'reports the vendor outcome and accepts another message after Stop', async ({ vendor, start, stop, settled, next }) => {
      await start();
      await stop();
      expect(vendor.stops, 'Stop reached the vendor boundary').toBe(1);
      expect(await settled()).toMatchObject(engine.stopFailure
        ? { status: 'failed', lastRuntimeIssue: { code: engine.stopFailure } }
        : { status: 'cancelled' });
      await next();
    });

    check('quick', 'keeps a second message open until its own answer', async ({ vendor, start, end, reply, observe, readTurn, agentMessages }) => {
      await start();
      if (engine.agentId === 'droid') {
        await observe();
        expect(await readTurn()).toMatchObject({ status: 'in_progress' });
        expect(await agentMessages()).toHaveLength(0);
      }
      end({ text: CLOUD_REPLY });
      await reply(CLOUD_REPLY);
      vendor.repeatPriorEnd?.();
      await start();
      await observe();
      expect(await readTurn()).toMatchObject({ status: 'in_progress' });
      if (engine.agentId === 'droid') expect(await agentMessages()).toHaveLength(1);
      end({ text: CLOUD_NEXT });
      await reply(CLOUD_NEXT);
      if (engine.agentId === 'droid') expect(await agentMessages()).toHaveLength(2);
    });

    for (const orderly of [false, true]) check('restartRunning',
      `reads the finished turn after ${orderly ? 'an orderly publisher close' : 'losing the runner'} and continues`, async ({
      vendor, start, restart, end, visibleOnce, observe, readTurn, next, agentMessages, requestCloudObservationWithoutRunner,
    }) => {
      await start();
      const reads = vendor.reads;
      const exactTurn = await vi.waitFor(async () => {
        const turn = await readTurn();
        expect(turn?.agentTurnId).toBeTruthy();
        return turn?.agentTurnId;
      });
      if (reads) expect(exactTurn).toBe(vendor.turnId);
      const priorReads = reads?.length ?? 0;
      await restart(async () => {
        end({ text: CLOUD_REPLY });
        expect(await readTurn()).toMatchObject({ status: 'in_progress', agentTurnId: exactTurn });
        const readsBeforeOpening = reads?.length;
        expect(await requestCloudObservationWithoutRunner()).toMatchObject({
          ok: false, errorCode: 'target_unavailable', effectAttempted: false,
        });
        expect(reads?.length).toBe(readsBeforeOpening);
        expect((await agentMessages()).some(row => JSON.stringify(row.content).includes(CLOUD_REPLY))).toBe(false);
        expect(vendor.submissions).toEqual(['Cloud question 1']);
      }, orderly);
      await vi.waitFor(async () => {
        expect(await readTurn()).toMatchObject({ status: 'completed' });
      }, { timeout: 25_000 });
      await visibleOnce(CLOUD_REPLY);
      await observe();
      await visibleOnce(CLOUD_REPLY);
      expect(vendor.submissions).toEqual(['Cloud question 1']);
      if (reads) expect(new Set(reads.slice(priorReads))).toEqual(new Set([exactTurn]));
      await next();
    });

    check('restartRunning', 'keeps Stop when a replacement computer runner is reading', async ({
      vendor, start, restart, end, stopReplacement, readTurn, agentMessages,
    }) => {
      await start();
      await restart(async () => {
        expect(await readTurn()).toMatchObject({ status: 'in_progress', agentTurnId: expect.any(String) });
      });
      await stopReplacement();
      end({ text: CLOUD_REPLY });
      expect(await readTurn()).toMatchObject({ status: 'cancelled' });
      expect((await agentMessages()).some(row => JSON.stringify(row.content).includes(CLOUD_REPLY))).toBe(false);
      expect(vendor.submissions).toEqual(['Cloud question 1']);
    });

    check('restartEnded', 'keeps the previous answer once and continues after the computer publisher exits', async ({ start, end, reply, restart, next }) => {
      await start();
      end({ text: CLOUD_REPLY });
      await reply(CLOUD_REPLY);
      await restart();
      await reply(CLOUD_REPLY);
      await next();
    });
  });
}

const TOOL = { name: 'Bash', input: { command: 'ls' } };
const OTHER_TOOL = { name: 'Write', input: { filePath: 'other.txt', command: 'rm other.txt' } };
const conversations = Object.values(import.meta.glob<ConversationRecording>('./recordings/*.conversation.json', { eager: true, import: 'default' }));

const refusedToolEnd: Partial<Record<string, (vendor: SimulatedEngine['vendor']) => Promise<void>>> = {
  // SDKResultSuccess.permission_denials carries the denied tool on a successful result.
  Claude: vendor => vendor.replay!([{
    type: 'result', uuid: '$id', session_id: '$conversation', subtype: 'success', is_error: false,
    result: '', stop_reason: 'end_turn', terminal_reason: 'completed',
    permission_denials: [{ tool_name: TOOL.name, tool_use_id: 'denied-tool', tool_input: TOOL.input }],
  }]),
  // App-server TurnStatus and CommandExecutionApprovalDecision: decline can finish normally.
  Codex: vendor => vendor.finishTurn(),
  // OpenCode's permission reply includes feedback, so the model finishes after the rejected tool result.
  OpenCode: vendor => vendor.finishTurn(),
  // Pi's MCP extension returns an error to the model on denial. Its normal assistant stop
  // then carries an answer in the turn_end and agent_end frames (see pi-stop.conversation.json for their shape).
  Pi: async vendor => {
    await vendor.say('The tool was declined.');
    await vendor.finishTurn();
  },
  // MSP advanced.json, approval-abort playback ending at row 44.
  Muse: vendor => vendor.finishTurn(),
};

const checkedFolders: { folder: string; scenario: string }[] = [];

/** One search of all processes for all the cases of this test file; repeated only while one of them is still ending. */
const readProcesses = () => execFileSync('ps', ['-Aww', '-o', 'args='], { encoding: 'utf8', maxBuffer: 1 << 28 });
afterAll(async () => {
  // On Windows the per-case folder check covers folders still held open.
  if (process.platform === 'win32' || checkedFolders.length === 0) return;
  await waitFor(() => {
    const processes = readProcesses();
    expect(checkedFolders.filter(({ folder }) => processes.includes(folder)), 'processes left behind after the end').toEqual([]);
  });
});

/** Names the process that made a private folder; it lies beside the folder. */
const MARKER = '.owner.json';

/** Whether the Agent still works as it was opened: by its launch arguments, or the mode or profile it was given last. */
const keepsOpeningMode = (engine: SimulatedEngine) => {
  const { vendor } = engine;
  const launch = 'readLaunchArguments' in engine && typeof engine.readLaunchArguments === 'function'
    ? JSON.stringify(engine.readLaunchArguments()) : '';
  const mode = 'modeRequests' in vendor && Array.isArray(vendor.modeRequests) ? vendor.modeRequests.at(-1) : undefined;
  const profile = 'readPermissionProfile' in vendor && typeof vendor.readPermissionProfile === 'function'
    ? vendor.readPermissionProfile() : undefined;
  return /"--yolo"|"--permission-mode","auto"|"--approval-mode","yolo"/.test(launch)
    || mode === 'accept-edits' || profile === ':unrestricted' || vendor.prompts.at(-1)?.readOnlyWorkspace === false;
};

/** The folders in the temporary one. Happier's own folder for local connections stays; what is in it must go. */
const readTemporaryFolders = () => {
  const own = basename(getHappierTempRoot());
  return readdirSync(tmpdir(), { withFileTypes: true }).flatMap(entry => !entry.isDirectory() ? []
    : entry.name === own ? readdirSync(join(tmpdir(), own)).filter(name => !name.endsWith(MARKER)) : [entry.name]);
};

/** The shared contract, with a focused Session journey for a route used only from the terminal. */
export const describeEngine = (agent: string, withEngine: WithSimulatedEngine, recording?: VendorRecording,
  withToolOnlyEngine = withEngine, additionalRoute?:
    | { name: string; run(engine: SimulatedEngine, conversation: EngineConversation): Promise<void> }
    | { name: string; withEngine: WithSimulatedEngine }) => describe(agent, () => {
  const terminalJourney = additionalRoute && 'run' in additionalRoute ? additionalRoute : undefined;
  const coreRoute = additionalRoute && 'withEngine' in additionalRoute ? additionalRoute : undefined;
  // These ACP doubles emit an assistant preamble when they receive the prompt.
  const preamble = ['Antigravity', 'Copilot', 'Cursor', 'FX', 'Kiro', 'Oh My Pi'].includes(agent) ? 'Working on it.' : '';
  if (!terminalJourney) it.each(['Session', 'kept Run', 'one-time Run'] as const)('tool, then no last word as a %s', surface => withToolOnlyEngine(async engine => {
    const conversation = surface === 'Session'
      ? await openSession(engine, 'Run true using a tool.')
      : await startRun(engine, 'Run true using a tool.', surface === 'one-time Run' ? { bounded: true } : undefined);
    try {
      await waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await playToolThenNoLastWord(agent, engine.vendor);
      const outcome = await conversation.outcome();
      expect(outcome).toEqual(COMPLETED);
      if (agent === 'Claude' || agent === 'Cursor') {
        expect(observeAppRows(conversation).live().filter(row => row.kind === 'assistant' && row.text.trim())).toEqual([]);
      }
      if (surface === 'one-time Run' && ['OpenCode', 'Pi', 'Claude', 'Cursor'].includes(agent) && 'waitForRunTerminal' in conversation) {
        await conversation.waitForRunTerminal();
        const run = conversation.readRun();
        expect(run?.status).toBe('succeeded');
        expect(run?.inputTurns?.last?.result).toEqual({ kind: 'text', value: '' });
        expect(observeAppRows(conversation).live().filter(row => row.kind === 'assistant' && row.text.trim())).toEqual([]);
      }
    } finally {
      await conversation.dispose();
    }
  }));
  if (!terminalJourney && (agent === 'OpenCode' || agent === 'Pi')) {
    it('tool, then no last word rejects an ordinary missing answer', () => withEngine(async engine => {
      const session = await openSession(engine, 'Check the empty answer.');
      try {
        await waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await playMissingAnswerControl(agent, engine.vendor);
        expect((await session.outcome()).status).toBe('failed');
      } finally {
        await session.dispose();
      }
    }));
  }
  const surfaces = [['Session', openSession], ['background Run', startRun]] as const;
  describe.each(terminalJourney ? surfaces.slice(0, 1) : surfaces)('as a %s', (surface, start) => {
    /** `notApplicable` reports a scenario as skipped with its reason, never as passed. */
    const check = (name: string, act: (engine: SimulatedEngine, notApplicable: (why: string) => never) => Promise<void>, fixture = withEngine) => {
      return it(name, context => fixture(async engine => {
          checkedFolders.push({ folder: engine.cwd, scenario: `${agent}, ${surface}: ${context.task.name}` });
          const folders = readTemporaryFolders();
          readStage = () => ({ running: engine.vendor.running, messages: engine.vendor.prompts.length, stops: engine.vendor.stops,
            folders: readTemporaryFolders().filter(name => !folders.includes(name)) });
          await act(engine, why => context.skip(`doesn't apply: ${why}`));
          await waitFor(() => expect({ running: engine.vendor.running, folders: readTemporaryFolders() },
            'left behind after the end').toEqual({ running: 0, folders }));
        }));
    };
    /** Starts the conversation with one message and waits until the vendor runs it. */
    const scenario = (name: string, act: (engine: SimulatedEngine, conversation: EngineConversation) => Promise<void>,
      whyNot: (engine: SimulatedEngine) => string | false | Promise<string | false> = () => false,
      { input = 'First message', runInSession = false, acpSessionModeId, fixture = withEngine }:
        { input?: string; runInSession?: boolean; acpSessionModeId?: string; fixture?: WithSimulatedEngine } = {}) => check(name, async (engine, notApplicable) => {
      const reason = await whyNot(engine);
      if (reason) return notApplicable(reason);
      const launchEngine = acpSessionModeId === undefined ? engine : { ...engine, acpSessionModeId };
      const conversation = runInSession && surface === 'background Run'
        ? await startRun(launchEngine, input, { attached: createRunParentSession(launchEngine) })
        : await start(launchEngine, input);
      try {
        await waitFor(async () => {
          if (!engine.vendor.prompts.length) throw new Error('The vendor got no message');
        });
        await act(engine, conversation);
        expect(conversation.openAsks, 'questions nobody can answer any more').toBe(0);
      } finally {
        await conversation.dispose();
      }
    }, fixture);

    const coreScenario = (name: string, act: Parameters<typeof scenario>[1]) => {
      scenario(name, act);
      if (coreRoute) scenario(`${coreRoute.name}: ${name}`, act, undefined, { fixture: coreRoute.withEngine });
    };

    const finishWithFixtureAnswer = async (vendor: SimulatedEngine['vendor']) => {
      if (vendor.acp || agent === 'OpenCode' || agent === 'Pi') await vendor.say('The requested work is complete.');
      await vendor.finishTurn();
    };

    if (terminalJourney) {
      scenario(terminalJourney.name, terminalJourney.run);
      return;
    }

    coreScenario('sends the first message with the chosen model and effort and shows the answer', async ({ vendor, model, effort }, conversation) => {
      const rows = observeAppRows(conversation);
      rows.live();
      await vendor.say('Hello from the vendor');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      // Cursor also emits a suffix on finish.
      const expected = [{ kind: 'assistant', text: preamble + 'Hello from the vendor' + (agent === 'Cursor' ? 'Done' : '') }];
      await waitFor(() => expect(rows.live(), 'live App rows').toEqual(expected));
      expect(rows.reopened(), 'reopened App rows').toEqual(expected);
      expect(vendor.prompts).toMatchObject([{ text: expect.stringContaining('First message'), model, effort, conversation: expect.any(String), resumed: null }]);
    });

    scenario('shows the recorded reasoning and answer once and in order', async ({ vendor }, conversation) => {
      const rows = observeAppRows(conversation);
      const thought = { kind: 'thought', text: 'First thought.\n\nSecond thought.' };
      await vendor.replay!(twoThoughts.reasoning);
      await waitFor(() => expect(rows.live(), 'live App rows before the answer').toEqual([thought]));
      await vendor.replay!([...twoThoughts.answer, ...twoThoughts.idle]);
      expect(await conversation.outcome()).toEqual(COMPLETED);
      const expected = [thought, { kind: 'assistant', text: 'Done.' }];
      await waitFor(() => expect(rows.live(), 'live App rows').toEqual(expected));
      expect(rows.reopened(), 'reopened App rows').toEqual(expected);
    }, () => agent === 'OpenCode' ? false : 'the two reasoning paragraphs were recorded on OpenCode V1 only', { input: 'Reason twice and answer.', runInSession: true });

    scenario('shows the provider compaction before the answer', async ({ vendor }, conversation) => {
      const rows = observeAppRows(conversation);
      await vendor.replay!([{
        type: 'system', subtype: 'compact_boundary', uuid: '$id', session_id: '$conversation',
        compact_metadata: { trigger: 'auto', pre_tokens: 220_002, post_tokens: 3_000 },
      }]);
      await vendor.say('Continued after compaction.');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      const expected = [
        { kind: 'compaction', name: 'completed', failed: false },
        { kind: 'assistant', text: 'Continued after compaction.' },
      ];
      await waitFor(() => expect(rows.live(), 'live App rows').toEqual(expected));
      expect(rows.reopened(), 'reopened App rows').toEqual(expected);
    }, () => agent !== 'Claude' ? 'this compact_boundary frame is native to the Claude SDK'
      : surface === 'background Run' && 'standalone Runs have no Session transcript and the attached Claude fixture has no Session hooks');

    scenario('shows a completed tool and a failed tool before the answer', async ({ vendor }, conversation) => {
      const rows = observeAppRows(conversation);
      const acp = agent === 'Gemini' || agent === 'Kilo';
      const name = acp ? 'other' : 'db_query';
      const results = [
        { id: 'c1', failed: false, text: '3 rows', rawOutput: false },
        { id: 'c2', failed: true, text: 'connection refused', rawOutput: false },
        ...(acp ? [
          { id: 'c3', failed: false, text: '4 rows', rawOutput: true },
          { id: 'c4', failed: true, text: 'connection reset', rawOutput: true },
        ] : []),
      ];
      for (const { id, failed, text, rawOutput } of results) {
        if (acp) {
          await vendor.replay!([
            { sessionUpdate: 'tool_call', toolCallId: id, title: 'db_query', kind: 'other', status: 'in_progress', rawInput: { q: 1 } },
            { sessionUpdate: 'tool_call_update', toolCallId: id, status: failed ? 'failed' : 'completed',
              ...(rawOutput ? { rawOutput: text } : {}),
              content: [{ type: 'content', content: { type: 'text', text: rawOutput ? 'secondary content' : text } }] },
          ].map(update => ({ method: 'session/update', params: { sessionId: '$conversation', update } })));
        } else if (agent === 'Pi') {
          await vendor.replay!([
            { type: 'tool_execution_start', toolCallId: id, toolName: name, args: { q: 1 } },
            { type: 'tool_execution_end', toolCallId: id, toolName: name, isError: failed,
              result: { content: [{ type: 'text', text }] } },
          ]);
        } else {
          await vendor.replay!([{ type: 'message.part.updated', properties: { sessionID: '$conversation', part: {
            sessionID: '$conversation', messageID: '$assistant', id, type: 'tool', callID: id, tool: name,
            state: { input: { q: 1 }, time: { start: 1, end: 2 },
              ...(failed ? { status: 'error', error: text } : { status: 'completed', output: text }) },
          } } }]);
        }
      }
      const tools = results.map(({ failed, text }) => ({ kind: 'tool', name, failed, text }));
      await waitFor(() => expect(rows.live(), 'live App tools before the answer').toEqual(tools));
      await vendor.say('The second query failed.');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(COMPLETED);
      const expected = [...tools, { kind: 'assistant', text: 'The second query failed.' }];
      await waitFor(() => expect(rows.live(), 'live App rows').toEqual(expected));
      expect(rows.reopened(), 'reopened App rows').toEqual(expected);
    }, () => agent === 'Pi' || agent === 'OpenCode' || agent === 'Gemini' || agent === 'Kilo'
      ? false : 'tool result frames are recorded for Pi, OpenCode and ACP', { runInSession: true });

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
        const shownEffort = conversation.shownChoice().effort;
        if (surface === 'background Run') expect(shownEffort).toBeNull();
        else expect([null, engine.vendor.prompts[0]!.effort]).toContain(shownEffort);
      } finally {
        await conversation.dispose();
      }
    });

    scenario('asks before allowing a 300 KB tool request', async ({ vendor }, conversation) => {
      // Use the harness's vendor wire adapters with the large-command case from the engine audit.
      const command = "cat > sample.txt <<'END'\n" + 'sample line\n'.repeat(25_000) + 'END';
      const answer = vendor.askForTool({ name: 'Bash', input: { command } });
      await expect(Promise.race([
        waitFor(() => expect(conversation.openAsks).toBe(1)).then(() => 'asked'),
        answer,
      ])).resolves.toBe('asked');
      const pending = JSON.stringify(conversation.pendingAsks);
      expect(pending.includes(JSON.stringify(command).slice(1, -1))).toBe(true);
      await conversation.answer('approved');
      expect(await answer).toBe('allowed');
      await finishWithFixtureAnswer(vendor);
      expect(await conversation.outcome()).toEqual(COMPLETED);
    });

    scenario('asks before allowing a one-line edit sent with both 130 KB file versions', async ({ vendor }, conversation) => {
      // ACP toolCall.content.diff follows the Gemini and Kilo request_permission frames in the engine audit.
      const unchanged = 'sample content\n'.repeat(9_000);
      const oldText = unchanged + 'before\n';
      const newText = unchanged + 'after\n';
      const answer = vendor.askForFileEdit!({ path: '/repo/sample.txt', oldText, newText });
      await expect(Promise.race([
        waitFor(() => expect(conversation.openAsks).toBe(1)).then(() => 'asked'),
        answer,
      ])).resolves.toBe('asked');
      const pending = JSON.stringify(conversation.pendingAsks);
      expect(pending.includes(JSON.stringify(oldText).slice(1, -1))).toBe(true);
      expect(pending.includes(JSON.stringify(newText).slice(1, -1))).toBe(true);
      await conversation.answer('approved');
      expect(await answer).toBe('allowed');
      await finishWithFixtureAnswer(vendor);
      expect(await conversation.outcome()).toEqual(COMPLETED);
    }, ({ vendor }) => vendor.askForFileEdit ? false : 'the vendor does not use the ACP file-diff frame');

    coreScenario('runs a tool the person allows and refuses one the person denies', async ({ vendor }, conversation) => {
      const allowed = vendor.askForTool(TOOL);
      await conversation.answer('approved');
      expect(await allowed).toBe('allowed');
      const denied = vendor.askForTool(TOOL);
      const { requestId, nativeChoice } = await readAnswer(() => ({ requests: conversation.pendingAsks }), 'denied');
      const offeredDecision = conversation.pendingAsks[requestId]?.nativeChoices?.choices
        .find(choice => choice.id === nativeChoice?.choiceId)?.decision;
      await conversation.answer('denied');
      expect(await denied).toBe('refused');
      // Some vendors offer an abort in place of a tool-only denial. In the Session it stops the turn;
      // a background Run that ends without an answer after it counts as stopped.
      if (offeredDecision !== 'abort') await vendor.say('Then I leave it.');
      if (offeredDecision === 'abort' && surface !== 'background Run') await waitFor(() => expect(vendor.stops).toBe(1));
      else await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual(
        offeredDecision === 'abort' ? { ...COMPLETED, status: 'cancelled' } : COMPLETED,
      );
    });

    scenario('settles after the vendor ends a refused tool turn', async ({ vendor }, conversation) => {
      const denied = vendor.askForTool(TOOL);
      await conversation.answer('denied');
      expect(await denied).toBe('refused');
      const end = refusedToolEnd[agent];
      if (end) await end(vendor);
      // ACP PromptResponse.stopReason, from the recorded Grok denial in issue 43.
      else await vendor.replay!([{ id: '$prompt', result: { stopReason: 'cancelled' } }]);
      const outcome = await conversation.outcome();
      const status = surface === 'background Run' && agent !== 'Pi'
        ? 'cancelled' : expect.stringMatching(/^(cancelled|completed)$/);
      expect(outcome).toEqual({ status, reason: '' });
      expect(vendor.stops).toBe(0);
    }, () => agent === 'Custom ACP' ? 'covered with the later approval control in acpStopReason.composed.test.ts' : false);

    scenario('asks only once for a tool the person allows for the whole conversation, and again for another tool', async ({ vendor, grantableTool }, conversation) => {
      const tool = grantableTool ?? TOOL;
      const [first] = await Promise.all([vendor.askForTool(tool), conversation.answer('approved_for_session')]);
      await finishWithFixtureAnswer(vendor);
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
      await finishWithFixtureAnswer(vendor);
      expect(await conversation.outcome()).toEqual(COMPLETED);
    }, engine => engine.grantableTool === null && 'this Agent offers no lasting answer');

    // While the Agent works, what the vendor received decides, never only that the message came through somehow.
    const joinsTurn = async ({ vendor }: SimulatedEngine, conversation: EngineConversation, choice: BusyChoice) => {
      await waitFor(() => expect(conversation.working).toBe(true));
      const sent = conversation.sendWhileBusy('Also this', choice);
      void sent.catch(() => undefined);
      await waitFor(() => expect(vendor.steers).toEqual([expect.stringContaining('Also this')]));
      if (agent === 'OpenCode') {
        await vendor.say('The requested work is complete.');
        await vendor.finishTurn('The additional request is complete.');
      } else {
        await finishWithFixtureAnswer(vendor);
      }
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
      await finishWithFixtureAnswer(vendor);
      await sent;
      expect(await conversation.outcome()).toEqual(COMPLETED);
      expect({ steers: vendor.steers, stops: vendor.stops }).toEqual({ steers: [], stops: 0 });
    };

    scenario('adds a message to the running turn', (engine, conversation) => joinsTurn(engine, conversation, 'add to turn'),
      async engine => !(await canSteer(engine)) && 'this Agent takes nothing into a running turn');

    for (const textOnly of surface === 'Session' ? [false, true] : []) {
      check(`compares an addition with the mode of the running turn (text only: ${textOnly})`, async (engine, notApplicable) => {
        if (!(await canSteer(engine))) return notApplicable('this Agent takes nothing into a running turn');
        const { vendor } = engine;
        const session = await openSession(engine, 'First message', undefined, undefined, undefined, 'yolo');
        try {
          await waitFor(() => expect(vendor.prompts).toHaveLength(1));
          await waitFor(() => expect(session.working).toBe(true));
          await session.choosePermission('read-only');
          // The choice reaches the Agent a moment later; an addition before its answer waits for every Agent.
          await session.updateConfiguration({ permissionMode: 'read-only' });
          const sent = session.sendWhileBusy('Also this', 'add to turn', undefined, undefined, { permissionModes: ['read-only'], textOnly });
          void sent.catch(() => undefined);
          await waitFor(() => expect(vendor.steers.length + session.refusedInputs().length).toBe(1));
          // These work in the new mode at once; the others keep the turn's mode until it ends.
          expect(vendor.steers).toHaveLength(['Antigravity', 'Claude', 'Muse'].includes(agent) ? 1 : 0);
          if (vendor.steers.length) {
            expect(keepsOpeningMode(engine), 'the turn the addition joined').toBe(false);
            // Muse answers for its own profile without asking Happier.
            if (agent !== 'Muse') {
              await sent;
              await vendor.say('Now the addition.');
              const ask = vendor.askForTool(engine.grantableTool ?? { name: 'Bash', input: { command: 'touch made.txt' } });
              void ask.catch(() => undefined);
              expect(await Promise.race([ask, waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked')])).toMatch(/^(asked|refused)$/);
              if (session.openAsks) await session.answer('denied');
            }
          } else {
            expect(session.refusedInputs()).toEqual(['conditional_steer_unavailable']);
          }
          expect(vendor.prompts).toHaveLength(1);
        } finally {
          await session.dispose();
        }
      });
    }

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
      await finishWithFixtureAnswer(vendor);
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

    coreScenario('stops the turn and takes the next message in the same vendor conversation', async ({ vendor }, conversation) => {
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
      const rows = observeAppRows(conversation);
      rows.live();
      await vendor.hitUsageLimit();
      const outcome = await conversation.outcome();
      expect(outcome).toEqual({ status: 'failed', reason: expect.stringMatching(/limit/i) });
      if (surface === 'Session') {
        const expected = [
          ...(preamble ? [{ kind: 'assistant', text: preamble }] : []),
          { kind: 'failure', text: outcome.reason },
        ];
        await waitFor(() => expect(rows.live(), 'live App rows after a failed turn').toEqual(expected));
        expect(rows.reopened(), 'reopened App rows after a failed turn').toEqual(expected);
      }
      await conversation.send('Go on');
      await waitFor(() => expect(vendor.prompts).toHaveLength(2));
      await finishWithFixtureAnswer(vendor);
      expect(await conversation.outcome()).toEqual(COMPLETED);
    });

    for (const ending of ['Stop response', 'usage limit', 'Stop Run'] as const) {
      for (const kind of (surface === 'Session' ? ['Session'] : ['kept Run', 'one-task Run']) as readonly string[]) {
        if (kind === 'Session' && ending === 'Stop Run') continue;
        check(`keeps an unfinished answer after ${ending} in a ${kind}`, async ({ vendor, ...engine }) => {
          const partial = 'This is only the first part of the answer.';
          let streamed = '';
          const attachedStop = kind === 'kept Run' && ending === 'Stop response';
          const conversation = kind === 'Session'
            ? await openSession({ ...engine, vendor }, 'First message')
            : await startRun({ ...engine, vendor }, 'First message', {
              ...(kind === 'one-task Run' ? { bounded: true } : {}),
              ...(attachedStop ? {
                attached: createRunParentSession({ ...engine, vendor }), exposeDrafts: true, ioMode: 'streaming',
              } : {}),
              observeMessage(message) {
                if (message.type === 'model-output') streamed = message.fullText ?? (streamed + (message.textDelta ?? ''));
              },
            });
          try {
            const rows = observeAppRows(conversation);
            await waitFor(() => expect(vendor.prompts).toHaveLength(1));
            await vendor.say(partial);
            await waitFor(() => expect('readRunResponse' in conversation ? streamed : conversation.shown()).toContain(partial));

            if (ending === 'usage limit') await vendor.hitUsageLimit();
            else if (ending === 'Stop Run' && 'readRunResponse' in conversation) await conversation.stopRun();
            else await conversation.stop();

            if ('readRunResponse' in conversation) {
              await waitFor(async () => {
                const { run } = await conversation.readRunResponse();
                const turn = run.inputTurns?.last;
                expect(turn?.state).toMatch(/^(failed|cancelled)$/);
                expect(turn?.result).toEqual({ kind: 'text', value: preamble + partial });
                expect(run.status).not.toBe('succeeded');
              });
              if (!attachedStop) {
                const { runId } = (await conversation.readRunResponse()).run;
                const observed = await observeWorkflowDetachedExecutionRunInput({
                  runId, localInputId: 'input-1', get: conversation.readRunResponse,
                });
                expect(observed.kind).toMatch(ending === 'usage limit' ? /^(failed|needs_attention)$/ : /^(failed|cancelled)$/);
              }
            } else {
              await conversation.outcome();
              expect(conversation.shown()).toContain(partial);
            }
            if (ending === 'Stop response' && kind !== 'one-task Run') {
              const stoppedRows = (visible: AppRow[]) => visible.filter(row =>
                row.kind === 'assistant' && row.text.includes(partial));
              await waitFor(() => expect(stoppedRows(rows.live()), 'live stopped reply').toHaveLength(1));
              expect(stoppedRows(rows.reopened()), 'reopened stopped reply').toHaveLength(1);
            }
            expect(vendor.prompts).toHaveLength(1);
          } finally {
            await conversation.dispose();
          }
        });
      }
    }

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

    for (const { name, cli, input, steps, acpSessionModeId } of conversations.filter(record => record.agent === agent)) {
      scenario(`${name} (conversation recorded with ${agent} ${cli})`, async ({ vendor }, conversation) => {
        try {
          if (acpSessionModeId !== undefined) {
            expect(vendor.prompts[0]?.mode, 'ACP mode at the first prompt').toBe(acpSessionModeId);
          }
          const missing: string[] = [];
          for (const step of steps) {
            await vendor.replay!(step.frames, step.onStop);
            if (step.onStop) {
              await waitFor(() => expect(conversation.working).toBe(true));
              const beforeStop = vendor.stops;
              await conversation.stop();
              await waitFor(() => expect(vendor.stops).toBe(beforeStop + 1));
            }
            if (step.status) expect(await conversation.outcome()).toEqual({ ...COMPLETED, status: step.status });
            if (step.shown) {
              const { shown } = step;
              // What a person reads: the conversation, and the question that waits for them.
              await waitFor(() => expect(conversation.shown() + JSON.stringify(conversation.pendingAsks)).toContain(shown)).catch(() => { missing.push(shown); });
            }
            if (step.approve || step.questionAnswers) {
              await waitFor(() => expect(conversation.openAsks).toBe(1));
              if (step.questionAnswers) await conversation.answerQuestions!(step.questionAnswers);
              else await conversation.answer('approved');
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
      }, undefined, { input, acpSessionModeId });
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
      const failed = await conversation.outcome();
      expect(failed).toEqual({ status: 'failed', reason: expect.stringMatching(/limit/i) });
      await conversation.dispose().catch(() => undefined);
      await waitFor(() => expect(failedCloses, 'the close that had to fail').toBeGreaterThan(0));
      if ('readOutcomes' in conversation) expect(conversation.readOutcomes()).toEqual([failed]);
    });

    scenario('never sends a message twice when its answer is lost', async ({ vendor }, conversation) => {
      await finishWithFixtureAnswer(vendor);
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
        await finishWithFixtureAnswer(vendor);
        expect(await reopened.outcome()).toEqual(COMPLETED);
        expect(vendor.prompts.filter(prompt => prompt.text.includes('Do this once'))).toHaveLength(1);
      } finally {
        await reopened.dispose();
      }
    });

    coreScenario('continues its own vendor conversation, model and effort from what was stored', async ({ vendor, model, effort }, conversation) => {
      await finishWithFixtureAnswer(vendor);
      await conversation.outcome();
      const reopened = await conversation.reopen('Second message');
      try {
        await waitFor(() => expect(vendor.prompts).toHaveLength(2));
        await finishWithFixtureAnswer(vendor);
        expect(await reopened.outcome()).toEqual(COMPLETED);
        expect(vendor.prompts[1]).toMatchObject({ model, effort, resumed: vendor.prompts[0]!.conversation });
      } finally {
        await reopened.dispose();
      }
    });
  });
});
