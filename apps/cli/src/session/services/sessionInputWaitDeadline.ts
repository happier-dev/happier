import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { mergeAbortSignals } from '@happier-dev/protocol/abortSignal';

export function openSessionInputWaitDeadline(deadlineMs: number, callerSignal: AbortSignal | undefined) {
  const deadline = new AbortController();
  const stop = armDeadlineTimer(deadlineMs, () => deadline.abort());
  const { signal, dispose } = mergeAbortSignals([callerSignal, deadline.signal]);
  return {
    signal,
    expired: () => deadline.signal.aborted,
    dispose: () => { stop(); dispose(); },
  };
}
