import { BrowserAutomationErrorCodeV1Schema } from '../../../browser/automation/errors.js';
import { BrowserAutomationActionResultV1Schema, type BrowserCheckOutcomeV1 } from '../../../browser/automation/v1.js';
import { sameStrictJsonValue } from '../../../json/sameStrictJsonValue.js';
import {
  projectReviewBeforeAfterV1, type ReviewBeforeAfterReadV1, type ReviewBeforeAfterUnavailableV1,
} from '../../../reviews/reviewBeforeAfterV1.js';
import { containsTranscriptSecretMask } from '../../../sessions/messages/transcriptBodySemanticProjection.js';
import {
  normalizeReviewTryItStepAddressV1, type ReviewTryItComparisonLinkV1, type ReviewTryItReportV1,
} from '../../../reviews/reviewTryItV1.js';
import {
  WorkflowInvocationGetResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema,
} from '../../../workflows/actionsV1.js';
import { isWorkflowNotSetUpCodeV1, WORKFLOW_NOT_SET_UP } from '../../../workflows/workflowOperationErrorCodeV1.js';
import type { WorkflowInvocationDetailV1, WorkflowInvocationFilmV1 } from '../../../workflows/workflowProgressV1.js';
import { readReviewComparisonOmissionV1, reviewComparisonBlockIdV1 } from '../../../workflows/workflowReviewCaptureV1.js';
import { BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 } from '../../actionIdsBrowser.js';
import { WORKFLOW_RUN_GET_ACTION_ID_V1, type ActionId } from '../../actionIds.js';
import type { ActionExecuteFailure, ActionExecuteResult } from '../../actionExecutionResult.js';

type ExecuteChild = (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;
type Scope = WorkflowInvocationDetailV1['progress']['invocationPath']['scope'];

export async function readReviewBeforeAfterRunV1(
  report: ReviewTryItReportV1, link: ReviewTryItComparisonLinkV1,
  executeHostChildForCurrentContext: ExecuteChild,
): Promise<ActionExecuteResult> {
  const { runId } = link;
  const unavailableRun = (failure: ActionExecuteFailure): ActionExecuteResult => {
    if (failure.errorCode !== 'run_not_found' && failure.errorCode !== 'run_access_denied') return failure;
    return { ok: true, result: projectReviewBeforeAfterV1(report, { kind: 'unavailable', reason: 'run_not_found' }) };
  };
  const opened = await executeHostChildForCurrentContext(WORKFLOW_RUN_GET_ACTION_ID_V1, { runId, includeUsage: false });
  if (!opened.ok) return unavailableRun(opened);
  const { run, authoredDefinition, acceptedContext, checkpoint } = WorkflowRunGetResultV1Schema.parse(opened.result);
  const base = { url: link.baseUrl, revision: null, run: { id: run.id, state: run.state } };
  const authored = new Map<string, { scope: Scope; setupId?: string }>();
  let scoped = false;
  for (const block of authoredDefinition.blocks) {
    if (block.kind !== 'parallel') {
      authored.set(block.id, { scope: [] });
      continue;
    }
    scoped = true;
    for (const branch of block.branches) {
      const scope: Scope = [{ kind: 'branch', blockId: block.id, branchId: branch.id }];
      const setupId = branch.blocks.find(member => member.kind === 'group' && member.purpose === 'setup')?.id;
      for (const member of branch.blocks) authored.set(member.id, { scope, setupId });
    }
  }

  const invocationId = checkpoint?.rootRecordId;
  const invocations = new Map<string, WorkflowInvocationDetailV1 | null>();
  let film: WorkflowInvocationFilmV1 | undefined;
  let setupFailure = !scoped && isWorkflowNotSetUpCodeV1(run.errorCode);
  if (invocationId) {
    const root = await executeHostChildForCurrentContext('workflow.run.invocations.get', { runId, invocationId });
    if (!root.ok) {
      if (root.errorCode !== 'invocation_not_found') return unavailableRun(root);
    } else {
      const evidence = WorkflowInvocationGetResultV1Schema.parse(root.result);
      film = evidence.film;
      setupFailure ||= !scoped && isWorkflowNotSetUpCodeV1(evidence.invocation.progress.reason?.code);
    }
    let cursor: string | undefined;
    do {
      const children = await executeHostChildForCurrentContext('workflow.run.invocations.list', {
        runId, ...(scoped ? {} : { parentRecordId: invocationId }), includeContent: true,
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (!children.ok) return unavailableRun(children);
      const page = WorkflowInvocationListResultV1Schema.parse(children.result);
      for (const detail of page.invocationDetails ?? []) {
        const { blockId, scope } = detail.progress.invocationPath;
        const expected = authored.get(blockId);
        if (expected && detail.index.lifecycle !== 'superseded' && sameStrictJsonValue(scope, expected.scope)) {
          invocations.set(blockId, invocations.has(blockId) ? null : detail);
        }
      }
      cursor = page.nextCursor;
    } while (cursor !== undefined);
  }

  const reached = report.steps.flatMap<{
    address: ReturnType<typeof normalizeReviewTryItStepAddressV1>;
    requestIds: string[];
    reason?: ReviewBeforeAfterUnavailableV1['reason'];
    beforeCheck?: ReviewBeforeAfterReadV1['steps'][number]['beforeCheck'];
  }>(step => {
    const address = normalizeReviewTryItStepAddressV1(step);
    const omitted = readReviewComparisonOmissionV1(acceptedContext.inputs, address);
    if (omitted) return [{ address, requestIds: [], reason: omitted }];
    const blocks = step.actions.flatMap((action, index) => {
      const id = reviewComparisonBlockIdV1(address, index);
      const block = authored.get(id);
      return block ? [{ id, setupId: block.setupId, action }] : [];
    });
    if (!blocks.length) return [];

    const requestIds: string[] = [];
    let reason: ReviewBeforeAfterUnavailableV1['reason'] | undefined;
    let protectedCheck = step.actions.some(action => action.actionId === BROWSER_AUTOMATION_CHECK_ACTION_ID_V1
      && action.withheldOperand?.protection === 'protected');
    let deciding: { check: BrowserCheckOutcomeV1; withheld: boolean; requestId?: string } | undefined;
    for (const { id, setupId, action } of blocks) {
      if (setupId && isWorkflowNotSetUpCodeV1(invocations.get(setupId)?.progress.reason?.code)) {
        reason = WORKFLOW_NOT_SET_UP;
      }
      const progress = invocations.get(id)?.progress;
      const requestId = progress?.execution?.kind === 'action' ? progress.execution.actionRequestId : undefined;
      if (requestId !== undefined) requestIds.push(requestId);
      const attemptReason = BrowserAutomationErrorCodeV1Schema.safeParse(progress?.reason?.code);
      if (attemptReason.success) reason = attemptReason.data;
      if (action.actionId !== BROWSER_AUTOMATION_CHECK_ACTION_ID_V1 || progress?.result === undefined) continue;
      const result = BrowserAutomationActionResultV1Schema.safeParse(progress.result);
      if (!result.success || result.data.status !== 'succeeded' || !result.data.check) continue;
      const { check } = result.data;
      protectedCheck ||= check.reason === 'protected element'
        || containsTranscriptSecretMask(check.expected) || containsTranscriptSecretMask(check.observed);
      // The first unmet check decides. While all checks are met, keep the latest one.
      if (deciding?.check.met !== false) deciding = { check, withheld: action.withheldOperand !== undefined, requestId };
    }
    // The picture is the last request's: the one the deciding check looked at.
    const decidedBy = deciding?.requestId;
    if (decidedBy !== undefined) requestIds.push(...requestIds.splice(requestIds.indexOf(decidedBy), 1));
    if (!deciding || protectedCheck || deciding.withheld) return [{ address, requestIds, reason }];
    const { met, observed } = deciding.check;
    return [{ address, requestIds, reason, beforeCheck: { met, observed } }];
  });
  return { ok: true, result: projectReviewBeforeAfterV1(report, {
    base, invocationId, film, reached, ...(setupFailure ? { setupFailure: WORKFLOW_NOT_SET_UP } : {}),
  }) };
}
