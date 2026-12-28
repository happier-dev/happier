import { tailLiveToolOutput } from '@happier-dev/protocol/activity/liveToolOutput';
import { parseMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';

import { resolveLiveSnapshotIntervalMs, type ReadStreamEnvironment } from './streamedTranscriptWriter/env.js';

export type LiveToolOutputPolicy = Readonly<{
  /** The rhythm of live transcript updates. */
  intervalMs: number;
  /** Masks a registered secret, including one the shown end cuts or the command hasn't finished printing. */
  redact: (text: string) => string;
}>;

export function createLiveToolOutputPolicy(
  readEnvironment: ReadStreamEnvironment,
  redact: LiveToolOutputPolicy['redact'],
): LiveToolOutputPolicy {
  return { intervalMs: resolveLiveSnapshotIntervalMs(undefined, readEnvironment), redact };
}

export const DEFAULT_LIVE_TOOL_OUTPUT_POLICY = createLiveToolOutputPolicy(() => undefined, text => text);

type LiveCall = { sentAtMs: number; sendLater?: () => void; timer?: ReturnType<typeof setTimeout> };

/**
 * Joins the output updates of running tools: the first is sent at once, the next ones as one send
 * per interval carrying the newest snapshot. Nothing is sent once the call has settled.
 */
export function createLiveToolOutputJoiner() {
  const calls = new Map<string, LiveCall>();
  return {
    /** True: send this update now. False: `sendLater` runs when it is due, unless a newer one replaces it. */
    offer(callKey: string, intervalMs: number, sendLater: () => void): boolean {
      const now = Date.now();
      const call = calls.get(callKey);
      if (!call || (!call.timer && now - call.sentAtMs >= intervalMs)) {
        calls.set(callKey, { sentAtMs: now });
        return true;
      }
      call.sendLater = sendLater;
      call.timer ??= setTimeout(() => {
        const send = call.sendLater;
        call.timer = undefined;
        call.sendLater = undefined;
        call.sentAtMs = Date.now();
        send?.();
      }, Math.min(intervalMs, Math.max(0, call.sentAtMs + intervalMs - now)));
      call.timer.unref?.();
      return false;
    },
    isRunning: (callKey: string): boolean => calls.has(callKey),
    settle(callKey: string): void {
      clearTimeout(calls.get(callKey)?.timer);
      calls.delete(callKey);
    },
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether progress carries output, which can arrive often, rather than only a status or its input. */
export function carriesLiveToolOutput(progress: unknown): boolean {
  return isRecord(progress) && Array.isArray(progress.content) && progress.content.length > 0;
}

function buildProjectedToolInput(
  snapshot: Readonly<Record<string, unknown>>,
  toolName: string,
  redact: LiveToolOutputPolicy['redact'],
): unknown {
  const effectiveRawInput = snapshot.rawInput;
  const args: Record<string, unknown> = isRecord(effectiveRawInput)
    ? { ...effectiveRawInput }
    : Array.isArray(effectiveRawInput)
      ? { items: effectiveRawInput }
      : typeof effectiveRawInput === 'string'
        ? { value: effectiveRawInput }
        : {};
  const existingAcp = isRecord(args._acp) ? args._acp : {};
  const acp: Record<string, unknown> = { ...existingAcp };

  for (const key of ['title', 'kind', 'status'] as const) {
    acp[key] = typeof snapshot[key] === 'string' && snapshot[key].length > 0
      ? snapshot[key]
      : null;
  }
  acp.rawInput = Object.hasOwn(snapshot, 'rawInput') ? snapshot.rawInput : null;
  const locations = Array.isArray(snapshot.locations) ? snapshot.locations : null;
  acp.locations = locations;
  if (!parseMcpToolWireNameV1(toolName)) args.locations = locations ?? [];
  acp.content = Array.isArray(snapshot.content)
    ? snapshot.content.map((item: unknown) => isRecord(item) && item.type === 'text' && typeof item.text === 'string'
      ? { ...item, text: redact(tailLiveToolOutput(item.text)) } : item)
    : null;
  args._acp = acp;
  return args;
}

/** One running tool's full live snapshot, as a Session and a Run show it. It is never stored. */
export function projectLiveToolSnapshot(
  progress: unknown,
  turnId: string | undefined,
  redact: LiveToolOutputPolicy['redact'],
): Readonly<{ toolName: string; input: unknown; meta: Record<string, unknown> }> | null {
  if (!isRecord(progress) || typeof progress.toolName !== 'string' || progress.toolName.length === 0) return null;
  return {
    toolName: progress.toolName,
    input: buildProjectedToolInput(progress, progress.toolName, redact),
    meta: {
      source: 'runtime',
      runtimeEventKind: 'tool-progress',
      ...(turnId ? { runtimeTurnId: turnId } : {}),
      runtimeToolSnapshotV1: { v: 1, mode: 'full' },
    },
  };
}
