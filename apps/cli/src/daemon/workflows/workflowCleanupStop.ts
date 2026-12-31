import { abortAutomationRunForAuthoritativeCancellation } from '../automation/automationRunCancellation';

/** One claim's live cleanup steps and the transient wakes it already received. */
export function createWorkflowCleanupStop() {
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

export type WorkflowCleanupStop = ReturnType<typeof createWorkflowCleanupStop>;
