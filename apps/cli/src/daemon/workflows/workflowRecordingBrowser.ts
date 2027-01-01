import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';

type AutomaticBrowser = NonNullable<NonNullable<ActionExecutorContext['browserRequestRulesRun']>['automaticBrowser']>;
const recordingBrowsers = new Map<string, Readonly<{ runId: string; accountId: string; browser: AutomaticBrowser }>>();

/** The test owns this Browser until settlement, including an Open executed by its approval. */
export function retainWorkflowRecordingBrowser(sessionId: string, runId: string, accountId: string, browser: AutomaticBrowser) {
  const scope = { runId, accountId, browser };
  recordingBrowsers.set(sessionId, scope);
  return () => {
    if (recordingBrowsers.get(sessionId) === scope) recordingBrowsers.delete(sessionId);
  };
}

export function readApprovedWorkflowRecordingBrowser(context: ActionExecutorContext, browserSessionId: string, commandId: string) {
  const origin = context.approvedActionReplay?.origin;
  if (origin?.caller.kind !== 'workflowRun' || context.actionRequestId !== commandId) return undefined;
  const scope = recordingBrowsers.get(browserSessionId);
  return scope?.runId === origin.caller.runId && scope.accountId === origin.accountId ? scope.browser : undefined;
}
