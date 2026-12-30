import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import { createExecutionRunCodedError } from './errors';
import { createProcessTreeStopper } from '@/processes/terminate/terminateProcessTree';
import { logger } from '@/ui/logger';

export function isExecutionRunControllerCurrent(args: Readonly<{
  runId: string;
  controller: ExecutionRunController;
  controllers: ReadonlyMap<string, ExecutionRunController>;
}>): boolean {
  return !args.controller.cancelled && args.controllers.get(args.runId) === args.controller;
}

export function requestExecutionRunOwnedProcessStop(args: Readonly<{
  runId: string;
  controller: ExecutionRunController;
  controllers: Map<string, ExecutionRunController>;
}>): Promise<void> | undefined {
  const { runId, controller, controllers } = args;
  const stop = controller.kind === 'backend'
    ? controller.backend.stopOwnedProcesses
    : controller.nativeProcessOwner?.custody.requestStop;
  if (!stop) return;
  const owner = controller.ownedProcessStop ??= createProcessTreeStopper(async () => {
    await controller.terminalMarkerWritePromise?.catch(() => undefined);
    await stop();
  });
  const current = owner.currentAttempt;
  const attempt = current ?? owner.stop();
  if (!current) void attempt.catch(() => {
    logger.warnLocalFile('[EXECUTION RUN] Agent process exit could not be verified', { runId });
  });
  if (controller.settlementPromise) {
    void Promise.all([attempt, controller.settlementPromise]).then(() => {
      if (controllers.get(runId) === controller) controllers.delete(runId);
    }, () => undefined);
  }
  return attempt;
}

/**
 * Ends this occurrence's Session input. An input Home has not confirmed settles as `unknown`,
 * so work held behind it is let go instead of waiting for Home.
 */
export async function releaseExecutionRunSessionInput(controller: ExecutionRunController): Promise<void> {
  const release = controller.releaseSessionInputAttachment;
  controller.releaseSessionInputAttachment = undefined;
  try {
    await release?.();
  } catch {
    // Retirement is best effort; the terminal waiter still has to settle.
  }
}

export function abortExecutionRunReportPublication(publication: AbortController): void {
  publication.abort(createActionExecuteFailureError({ ok: false, errorCode: 'cancelled', error: 'cancelled' }));
}

export function cancelExecutionRunController(controller: ExecutionRunController): void {
  controller.cancelled = true;
  controller.stopReportPublication?.();
}

export async function settleExecutionRunController(args: Readonly<{
  runId: string;
  controller: ExecutionRunController;
  controllers: Map<string, ExecutionRunController>;
  failure?: Error;
}>): Promise<void> {
  if (args.controller.cancelled) args.controller.stopReportPublication?.();
  if (!args.controller.settlementPromise) {
    args.controller.settlementPromise = (async () => {
      try {
        // Persist terminal cleanup custody before backend disposal asks the
        // daemon to release the materialized root. This prevents a late marker
        // write from recreating an already-cleared cleanup receipt.
        await args.controller.terminalMarkerWritePromise;
      } catch {
        // Marker writes are best effort; the terminal waiter still has to settle.
      }
      const processStop = requestExecutionRunOwnedProcessStop(args);
      if (args.controller.kind === 'backend') {
        args.controller.heldChildJobs?.close();
        args.controller.currentInputPermissionRequestStore?.releaseResponseTarget();
        const liveInterventionRetired = args.failure ?? createExecutionRunCodedError(
          'execution_run_not_allowed',
          'Execution run is no longer running',
        );
        const activeLiveIntervention = args.controller.activeLiveIntervention;
        args.controller.activeLiveIntervention = undefined;
        const queuedLiveInterventions = args.controller.admittedLiveInterventions.splice(0);
        args.controller.admittedLiveInterventionsSignal?.resolve();
        args.controller.admittedLiveInterventionsSignal = null;
        const unsettledLiveInterventions = new Set([
          ...(activeLiveIntervention ? [activeLiveIntervention] : []),
          ...queuedLiveInterventions,
        ]);
        for (const pending of unsettledLiveInterventions) {
          try {
            pending.reject(liveInterventionRetired);
          } catch {
            // A caller callback cannot block controller retirement.
          }
        }
      }
      // Both controller families retire their occurrence before provider
      // cleanup. Backend registrations also carry target input custody.
      await releaseExecutionRunSessionInput(args.controller);
      if (args.controller.kind === 'backend') {
        const { controller, runId } = args;
        const { backend } = controller;
        controller.settleToolTranscript?.(args.failure ? 'failed' : 'cancelled');
        // Keep the exact permission binding available to its cleanup. A delayed
        // Home write cannot hold provider disposal or terminal waiters open.
        void Promise.resolve()
          .then(() => backend.abortPendingPermissionRequests?.('Execution run settled'))
          .catch(() => logger.warnLocalFile('[EXECUTION RUN] Could not retire pending permissions', { runId }))
          .finally(() => { controller.currentInputPermissionRequestStore = undefined; });
        void Promise.resolve()
          .then(async () => await backend.dispose())
          .catch(() => undefined);
      }
      // An owned Agent must exit before the Run can be run again.
      // An exit that can't be verified keeps the controller, and Stop can try again.
      const agentExited = processStop ? await processStop.then(() => true, () => false) : true;
      if (agentExited && args.controllers.get(args.runId) === args.controller) {
        args.controllers.delete(args.runId);
      }
      args.controller.resolveTerminal();
    })();
  }
  await args.controller.settlementPromise;
}
