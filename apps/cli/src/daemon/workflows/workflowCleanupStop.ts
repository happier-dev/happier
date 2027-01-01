import { abortAutomationRunForAuthoritativeCancellation } from '../automation/automationRunCancellation';

export type WorkflowCleanupStop = Readonly<{
  /** Aborts when the Home ended the Run while a cleanup step was still running. */
  signal: AbortSignal;
  end: () => void;
  registerStep: (controller: AbortController) => () => void;
  stop: (updateId: string) => void;
}>;

/** One claim's live cleanup steps and the transient wakes it already received. */
export function createWorkflowCleanupStop(): WorkflowCleanupStop {
  const running = new Set<AbortController>();
  const received = new Set<string>();
  // The Home can end the claim after the first Stop already aborted its work signal.
  const ended = new AbortController();
  return {
    signal: ended.signal,
    end() {
      if (running.size > 0) ended.abort();
    },
    registerStep(controller: AbortController) {
      running.add(controller);
      return () => { running.delete(controller); };
    },
    stop(updateId: string) {
      if (received.has(updateId)) return;
      received.add(updateId);
      // A parallel cleanup can have several leaves. Each press stops one.
      const current = [...running].findLast(controller => !controller.signal.aborted);
      if (current) abortAutomationRunForAuthoritativeCancellation(current);
    },
  };
}
