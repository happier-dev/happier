import type { startAutomationWorker } from './automationWorker';

/**
 * Starts a worker and resumes it, as the first Machine connection does in the daemon.
 * The caller passes the starter, so a test that loads the worker after its mocks keeps its own copy.
 */
export function startConnectedAutomationWorker(
  start: typeof startAutomationWorker,
  params: Parameters<typeof startAutomationWorker>[0],
): ReturnType<typeof startAutomationWorker> {
  const worker = start(params);
  void Promise.resolve(worker.resume()).catch(() => undefined);
  return worker;
}
