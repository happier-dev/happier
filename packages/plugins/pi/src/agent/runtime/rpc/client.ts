import {
  redactBugReportSensitiveText,
  trimBugReportTextToMaxBytes,
} from '@happier-dev/plugin-sdk';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import { createJsonStreamCommandClient, type PluginProtocolClientHandle } from '@happier-dev/plugin-sdk/exec/protocol-clients';

import type { PiRpcCommandWithoutId, PiRpcResponse } from './types.js';

type PiJsonStreamRpcClientParams = Readonly<{
  handle: Pick<PluginProtocolClientHandle<'jsonStream'>, 'client' | 'dispose'>
    & Partial<Pick<PluginProtocolClientHandle<'jsonStream'>, 'wait'>>;
  isOpeningSession?: () => boolean;
  onEvent?: (record: Readonly<Record<string, unknown>>) => void;
}>;

type PiRpcResponseTimeout = number | Readonly<{
  afterMs: number;
  deferWhile: () => boolean;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readResponse(record: Readonly<Record<string, unknown>>): PiRpcResponse | null {
  return record.type === 'response' ? record as PiRpcResponse : null;
}

export type PiJsonStreamRpcClient = Readonly<{
  /** `null`: only the answer, the end of the process or disposal settles the command. */
  send(command: PiRpcCommandWithoutId, timeout?: PiRpcResponseTimeout | null): Promise<PiRpcResponse>;
  write(record: JsonValue): Promise<void>;
  onExit(listener: (result: PiJsonStreamRpcExit) => void): () => void;
  dispose(): Promise<void>;
}>;

export type PiJsonStreamRpcExit = Readonly<{
  exitCode: number | null;
  signal: string | null;
  error: PiRpcProcessExitError;
}>;

type StartupStderr = Readonly<{ stderrTail: string; stderrTruncated: boolean }>;

export class PiRpcProcessExitError extends Error {
  readonly code = 'pi_rpc_unexpected_exit';
  readonly #startupStderr: StartupStderr | undefined;

  constructor(message: string, startupStderr?: StartupStderr) {
    super(message);
    this.name = 'PiRpcProcessExitError';
    this.#startupStderr = startupStderr;
  }

  readStartupStderr(): StartupStderr | undefined {
    return this.#startupStderr;
  }
}

export class PiRpcNegativeAcknowledgementError extends Error {
  readonly kind = 'negative_acknowledgement';

  constructor(message: string, readonly terminalDisposition?: 'busy' | 'requiresOwnTurn') {
    super(message);
    this.name = 'PiRpcNegativeAcknowledgementError';
  }
}

const MAX_PI_PROCESS_STDERR_PREVIEW_BYTES = 2_000;

function createPiProcessExit(result: PluginProcessResult, openingSession: boolean): PiJsonStreamRpcExit {
  const observed = result.termination.observed;
  const exitCode = observed.kind === 'exit' ? observed.exitCode : null;
  const signal = observed.kind === 'signal' ? observed.signal : null;
  const failedDiagnosticCode = observed.kind === 'failed'
    ? trimBugReportTextToMaxBytes(
      redactBugReportSensitiveText(observed.diagnostic.code),
      256,
    )
    : null;
  const failedDiagnosticMessage = observed.kind === 'failed' && observed.diagnostic.message
    ? trimBugReportTextToMaxBytes(
      redactBugReportSensitiveText(observed.diagnostic.message),
      MAX_PI_PROCESS_STDERR_PREVIEW_BYTES,
    )
    : null;
  const terminalDescription = observed.kind === 'exit'
    ? `exited with exit code ${observed.exitCode}`
    : observed.kind === 'signal'
      ? `terminated by signal ${observed.signal}`
      : `failed (${failedDiagnosticCode})${failedDiagnosticMessage ? `: ${failedDiagnosticMessage}` : ''}`;
  const decodedStderr = new TextDecoder().decode(result.stderr).trim();
  const redactedStderr = decodedStderr.length > 0
    ? redactBugReportSensitiveText(decodedStderr)
    : '';
  const stderrPreview = trimBugReportTextToMaxBytes(
    redactedStderr,
    MAX_PI_PROCESS_STDERR_PREVIEW_BYTES,
  ).trim();
  const stderrWasLocallyTruncated = new TextEncoder().encode(redactedStderr).byteLength
    > MAX_PI_PROCESS_STDERR_PREVIEW_BYTES;
  const stderrDescription = stderrPreview.length > 0
    ? `; stderr preview${result.stderrTruncated || stderrWasLocallyTruncated ? ' (truncated)' : ''}: ${stderrPreview}`
    : '';
  const startupTail = openingSession && result.termination.requestedBy.kind === 'none'
    ? redactedStderr
    : undefined;
  return Object.freeze({
    exitCode,
    signal,
    error: new PiRpcProcessExitError(
      `Pi RPC process ${terminalDescription}${stderrDescription}`,
      startupTail === undefined ? undefined : {
        stderrTail: startupTail,
        stderrTruncated: result.stderrTruncated,
      },
    ),
  });
}

export function createPiJsonStreamRpcClient(params: PiJsonStreamRpcClientParams): PiJsonStreamRpcClient {
  const exitListeners = new Set<(result: PiJsonStreamRpcExit) => void>();
  let terminal: PiJsonStreamRpcExit | null = null;
  const commands = createJsonStreamCommandClient({
    handle: params.handle,
    readExitError(result) {
      terminal = createPiProcessExit(result, params.isOpeningSession?.() === true);
      return terminal.error;
    },
    onExit() {
      if (!terminal) return;
      const listeners = [...exitListeners];
      exitListeners.clear();
      for (const listener of listeners) {
        try {
          listener(terminal);
        } catch {
          // One runtime listener cannot prevent pending request settlement.
        }
      }
    },
    ...(params.onEvent ? { onEvent: params.onEvent } : {}),
  });

  return {
    async send(command, responseTimeout = 30_000) {
      if (!params.handle.wait && responseTimeout === null) responseTimeout = 30_000;
      const value = await commands.request(command, responseTimeout === null ? undefined : {
        afterMs: typeof responseTimeout === 'number' ? responseTimeout : responseTimeout.afterMs,
        errorMessage: `Pi ${command.type} command timed out`,
        ...(typeof responseTimeout === 'number' ? {} : { deferWhile: responseTimeout.deferWhile }),
      });
      const response = isRecord(value) ? readResponse(value) : null;
      if (!response) throw new Error('Pi RPC returned an invalid response');
      if (!response.success) {
        const disposition = !params.handle.wait && isRecord(response.data) ? response.data.disposition : undefined;
        throw new PiRpcNegativeAcknowledgementError(
          response.error ?? 'Pi RPC command failed',
          disposition === 'busy' || disposition === 'requiresOwnTurn' ? disposition : undefined,
        );
      }
      return response;
    },
    async write(record) {
      await params.handle.client.write(record);
    },
    onExit(listener) {
      let active = true;
      if (terminal) {
        void Promise.resolve().then(() => {
          if (!active) return;
          try {
            listener(terminal!);
          } catch {
            // Late listeners receive the same isolation as live listeners.
          }
        });
      } else {
        const guardedListener = (result: PiJsonStreamRpcExit) => {
          if (active) listener(result);
        };
        exitListeners.add(guardedListener);
        return () => {
          active = false;
          exitListeners.delete(guardedListener);
        };
      }
      return () => {
        active = false;
      };
    },
    async dispose() {
      await commands.dispose();
      await params.handle.dispose();
    },
  };
}
