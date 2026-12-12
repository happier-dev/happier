import type { ChildProcess } from 'node:child_process';
import { closeStdioWhenCommandExits } from '@happier-dev/cli-common/process';

export function createPluginAuthorAbortError(signal: AbortSignal): Error & { code: 'ABORT_ERR' } {
  const reason = signal.reason;
  if (reason instanceof Error && reason.name === 'AbortError' && (reason as { code?: unknown }).code === 'ABORT_ERR') {
    return reason as Error & { code: 'ABORT_ERR' };
  }
  return Object.assign(
    new Error('The operation was aborted', reason !== undefined ? { cause: reason } : undefined),
    { name: 'AbortError', code: 'ABORT_ERR' as const },
  );
}

export function throwIfPluginAuthorAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createPluginAuthorAbortError(signal);
  }
}

export type PluginAuthorChildAbortController = Readonly<{
  readonly aborted: boolean;
  onError: (error: Error, settleError: (err: Error) => void) => void;
  onClose: (settleNormal: () => void, settleAborted: (err: Error & { code: 'ABORT_ERR' }) => void) => void;
}>;

/**
 * Coordinates AbortSignal cancellation for plugin authoring child processes.
 * Waits for both child exit/close and process-tree termination before settling,
 * preventing orphan descendants and temp-directory cleanup races.
 */
export function attachPluginAuthorChildAbort(
  child: ChildProcess,
  signal?: AbortSignal,
  options: Readonly<{ onAbortBeforeKill?: () => void }> = {},
): PluginAuthorChildAbortController {
  closeStdioWhenCommandExits(child);

  let settled = false;
  let closed = false;
  let terminating = false;
  let terminationStarted = false;
  let aborted = false;
  let complete: (() => void) | undefined;

  const finish = () => {
    if (settled || !closed || terminating || !complete) return;
    settled = true;
    complete();
  };

  const onAbort = () => {
    aborted = true;
    options.onAbortBeforeKill?.();
    if (terminationStarted || closed) return;
    terminationStarted = true;
    terminating = true;
    void import('@/processes/terminate/terminateProcessTree')
      .then(({ terminateProcessTree }) => terminateProcessTree(child))
      .catch(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try { child.kill('SIGKILL'); } catch {}
        }
      })
      .finally(() => {
        terminating = false;
        finish();
      });
  };

  if (signal) {
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  }

  return {
    get aborted() {
      return aborted || Boolean(signal?.aborted);
    },
    onError(error, settleError) {
      signal?.removeEventListener('abort', onAbort);
      if (aborted || signal?.aborted) {
        closed = true;
        complete = () => settleError(createPluginAuthorAbortError(signal!));
        finish();
        return;
      }
      if (settled) return;
      settled = true;
      settleError(error);
    },
    onClose(settleNormal, settleAborted) {
      closed = true;
      signal?.removeEventListener('abort', onAbort);
      complete = () => {
        if (aborted || signal?.aborted) {
          settleAborted(createPluginAuthorAbortError(signal!));
          return;
        }
        settleNormal();
      };
      finish();
    },
  };
}
