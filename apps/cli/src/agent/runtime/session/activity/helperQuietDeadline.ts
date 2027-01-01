import { win32 } from 'node:path';

import { extractShellCommand, stripShellCommandPreludeForDisplay } from '@happier-dev/protocol/activity/shellCommand';
import { workerDeliverableResultMaxLengthV1, type WorkerQuietFactsV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { tokenizeShellWords } from '@happier-dev/protocol/tools/shellWords';
import { isShellToolNameAlias } from '@happier-dev/protocol/tools/v2/aliases';
import type { AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';

export const DEFAULT_TELL_LEAD_WHEN_QUIET_AFTER_MS = 10 * 60_000;

type TurnEvent<Event = AgentSessionRuntimeEvent> = Event extends AgentSessionRuntimeEvent
  ? Omit<Event, 'sessionId' | 'sequence'> : never;
export type HelperQuietEvidence = Readonly<{
  lastProgressAtMs: number;
  elapsedMs: number;
  command?: Readonly<{ name: string; elapsedMs: number }>;
}>;

/** "npm test": the program and its subcommand. Paths, options and other arguments stay with the helper. */
function readQuietCommandName(toolName: string, input: unknown): string | null {
  if (!isShellToolNameAlias(toolName)) return null;
  const command = extractShellCommand(input);
  const [executable, subcommand] = command ? tokenizeShellWords(stripShellCommandPreludeForDisplay(command)) ?? [] : [];
  const basename = executable ? win32.basename(executable) : '';
  if (!/^[\w.-]+$/u.test(basename)) return toolName;
  return subcommand && /^[a-z][a-z:-]*$/u.test(subcommand) ? `${basename} ${subcommand}` : basename;
}

/** One deadline on an opted-in runtime's active turn. Provider presence and reasoning do not advance it. */
export function createHelperQuietDeadline(input: Readonly<{
  intervalMs: number;
  now: () => number;
  onQuiet: (evidence: HelperQuietEvidence) => void;
}>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let active: { turnId: string; progressAt: number; dueAt: number; notified: boolean } | undefined;
  let waitingForAnswer = false;
  let waitingForRecovery = false;
  const commands = new Map<string, { startedAtMs: number; name: string }>();

  function clearTimer(): void {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  }

  function expire(): void {
    timer = undefined;
    if (!active || active.notified || waitingForAnswer || waitingForRecovery) return;
    if (input.now() < active.dueAt) {
      arm();
      return;
    }
    active.notified = true;
    const now = input.now();
    const command = commands.values().next().value;
    input.onQuiet({ lastProgressAtMs: active.progressAt, elapsedMs: now - active.progressAt,
      ...(command ? { command: { name: command.name, elapsedMs: now - command.startedAtMs } } : {}) });
  }

  function arm(): void {
    if (timer !== undefined || !active || active.notified || waitingForAnswer || waitingForRecovery) return;
    // Node truncates longer delays to 1 ms. The active turn still owns the original deadline.
    timer = setTimeout(expire, Math.min(2_147_483_647, Math.max(0, active.dueAt - input.now())));
    timer.unref?.();
  }

  function stop(): void {
    clearTimer();
    active = undefined;
    commands.clear();
  }

  function start(turnId: string): void {
    if (active?.turnId === turnId) return;
    stop();
    const now = input.now();
    active = { turnId, progressAt: now, dueAt: now + input.intervalMs, notified: false };
    arm();
  }

  function progress(): void {
    if (!active) return;
    const now = input.now();
    active.progressAt = now;
    active.dueAt = now + input.intervalMs;
    active.notified = false;
    // A running timer finds the later deadline when it fires; text arrives far more often than that.
    arm();
  }

  function changeWait(kind: 'answer' | 'recovery', waiting: boolean): void {
    const wasWaiting = waitingForAnswer || waitingForRecovery;
    if (kind === 'answer') waitingForAnswer = waiting;
    else waitingForRecovery = waiting;
    const stillWaiting = waitingForAnswer || waitingForRecovery;
    if (!active || wasWaiting === stillWaiting) return;
    if (stillWaiting) clearTimer();
    else {
      active.dueAt = input.now() + input.intervalMs;
      arm();
    }
  }

  return {
    start, stop, changeWait,
    isTrackingTurn: (turnId: string) => active?.turnId === turnId,
    observe(event: TurnEvent): void {
      if (event.kind === 'runtime-ended') {
        stop();
        return;
      }
      if (event.kind === 'turn-start') {
        start(event.turnId);
        return;
      }
      if (!active || !('turnId' in event) || event.turnId !== active.turnId) return;
      if (event.kind === 'turn-complete' || event.kind === 'turn-cancelled' || event.kind === 'turn-failed') {
        stop();
      } else if (event.kind === 'tool-call') {
        const name = readQuietCommandName(event.toolName, event.input);
        if (name && !commands.has(event.toolCallId)) commands.set(event.toolCallId, { startedAtMs: input.now(), name });
      } else if (event.kind === 'tool-result') {
        commands.delete(event.toolCallId);
        progress();
      } else if (event.kind === 'file-edit'
        || (event.kind === 'message-delta' && event.channel === 'assistant' && event.text.trim())
        || (event.kind === 'transcript-message-committed' && event.role === 'assistant' && event.text.trim())) {
        progress();
      }
    },
  };
}

/** The same evidence for the person's card, which says it in the person's language. */
export function projectHelperQuietFacts({ elapsedMs, command }: HelperQuietEvidence): WorkerQuietFactsV1 {
  return { elapsedMs, ...(command ? { command } : {}) };
}

export function formatHelperQuietForLead(evidence: HelperQuietEvidence): string {
  const seconds = Math.floor(evidence.elapsedMs / 1000);
  const elapsed = new Intl.NumberFormat('en', { style: 'unit', unit: 'second', unitDisplay: 'long' });
  const quiet = `No material progress for ${elapsed.format(seconds)}.`;
  if (!evidence.command) return quiet;
  const prefix = `${quiet} Command `;
  const suffix = ` is still running after ${elapsed.format(Math.floor(evidence.command.elapsedMs / 1000))}.`;
  const availableLength = workerDeliverableResultMaxLengthV1() - prefix.length - suffix.length;
  const command = JSON.stringify(evidence.command.name);
  const label = command.length <= availableLength ? command : `${command.slice(0, availableLength - 2)}…"`;
  return prefix + label + suffix;
}
