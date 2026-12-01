import { Buffer } from 'node:buffer';
import {
  AGENT_LAUNCH_OPERATION_RUNTIME_RETIRED,
  AGENT_LAUNCH_TERMINAL_ACCEPTED,
  AGENT_LAUNCH_TERMINAL_READY,
  encodeAgentLaunchTerminalFrame,
} from '@/daemon/agentIsolation/agentLaunchFrame';

const READY_MARKER = Buffer.from(AGENT_LAUNCH_TERMINAL_READY);
const ACCEPTED_MARKER = Buffer.from(AGENT_LAUNCH_TERMINAL_ACCEPTED);
const RETIRED_MARKER = Buffer.from(AGENT_LAUNCH_OPERATION_RUNTIME_RETIRED);

function splitMarkerSuffix(pending: Buffer, marker: Buffer, output: (bytes: Buffer) => void): Buffer {
  // Retain only a possible fragmented marker suffix, never a second log.
  let suffix = Math.min(pending.length, marker.length - 1);
  while (suffix && !pending.subarray(-suffix).equals(marker.subarray(0, suffix))) suffix--;
  const visible = pending.length - suffix;
  if (visible) output(pending.subarray(0, visible));
  return pending.subarray(visible);
}

/** Consumes only the fixed RunAs control markers. All payload bytes stay in the
 * incumbent terminal rings; no marker, frame or selected material enters them. */
export function createTerminalNativeLaunch(
  preamble: Uint8Array,
  write: (data: string) => void,
  options?: Readonly<{ onOperationRuntimeRetired?: () => void }>,
) {
  let phase: 'ready' | 'accepted' | 'running' | 'retired' | 'failed' = 'ready';
  let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let settle!: (accepted: boolean) => void;
  const ready = new Promise<boolean>(resolve => { settle = resolve; });
  const watchRetired = Boolean(options?.onOperationRuntimeRetired);
  const finish = (output?: (bytes: Buffer) => void) => {
    if (phase === 'running' && pending.length) {
      const trailing = pending;
      pending = Buffer.alloc(0);
      output?.(trailing);
      return;
    }
    if (phase === 'ready' || phase === 'accepted') {
      phase = 'failed';
      settle(false);
    }
  };
  return {
    ready, finish,
    consume(bytes: Buffer, output: (bytes: Buffer) => void): void {
      if (phase === 'retired' || phase === 'failed' || (phase === 'running' && !watchRetired)) {
        output(bytes);
        return;
      }
      pending = Buffer.concat([pending, bytes]);
      while (phase === 'ready' || phase === 'accepted' || (phase === 'running' && watchRetired)) {
        const marker = phase === 'ready' ? READY_MARKER : phase === 'accepted' ? ACCEPTED_MARKER : RETIRED_MARKER;
        const position = pending.indexOf(marker);
        if (position < 0) {
          pending = splitMarkerSuffix(pending, marker, output);
          return;
        }
        if (position) output(pending.subarray(0, position));
        pending = pending.subarray(position + marker.length);
        if (phase === 'ready') {
          phase = 'accepted';
          try { write(encodeAgentLaunchTerminalFrame(preamble)); }
          catch { finish(); return; }
        } else if (phase === 'accepted') {
          phase = 'running';
          settle(true);
          if (!watchRetired) {
            if (pending.length) output(pending);
            pending = Buffer.alloc(0);
            return;
          }
        } else {
          phase = 'retired';
          options?.onOperationRuntimeRetired?.();
          if (pending.length) output(pending);
          pending = Buffer.alloc(0);
          return;
        }
      }
    },
  };
}
