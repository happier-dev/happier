import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { AutomationSubjectV1Schema, AutomationSubjectContextV1Schema } from '../automations/automationSubjectV1.js';
import { ActionAutomationTriggerReferenceV1Schema, AutomationActionConsentTriggerSchema } from '../automations/automationActionTriggerV1.js';
import { ApprovalDecisionV2Schema } from './approvalRequestV1.js';
import { ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1, ActionAutomationNoticeV1Schema, type ActionExecuteFailure } from '../actions/actionExecutionResult.js';

const id = () => z.string().check(z.minLength(1));
const triggerRef = () => AutomationActionConsentTriggerSchema.shape.consentFor.shape;

/** Exact reviewed admission facts. A trigger id is scoped to its Automation row. */
export const ApprovalAutomaticSelectedTriggerV1Schema = lazyZodSchema(() => z.strictObject({
  ...ActionAutomationTriggerReferenceV1Schema.shape, subject: z.optional(AutomationSubjectV1Schema),
}));
export type ApprovalAutomaticSelectedTriggerV1 = z.infer<typeof ApprovalAutomaticSelectedTriggerV1Schema>;

/** Presentation facts from the admitted consent comparison; operands stay with Workflow reads. */
export const ActionAutomationConsentReviewV1Schema = lazyZodSchema(() => z.strictObject({
  reason: z.enum(['steps', 'match']),
  changedSteps: z.optional(z.array(z.strictObject({ sourceKey: id(), blockId: id() }))),
}));
export type ActionAutomationConsentReviewV1 = z.infer<typeof ActionAutomationConsentReviewV1Schema>;

export const ActionAutomationConsentV1Schema = lazyZodSchema(() => z.strictObject({
  ...triggerRef(), decision: z.enum(['pending', 'allow', 'skip']),
  actorConsent: z.optional(ActionAutomationTriggerReferenceV1Schema),
  review: z.optional(ActionAutomationConsentReviewV1Schema),
}));
export type ActionAutomationConsentV1 = z.infer<typeof ActionAutomationConsentV1Schema>;

export const ActionAutomationRunV1Schema = lazyZodSchema(() => z.strictObject({ ...triggerRef(), runId: id() }));
export type ActionAutomationRunV1 = z.infer<typeof ActionAutomationRunV1Schema>;

export const ActionAutomationResultV1Schema = lazyZodSchema(() => z.strictObject({
  ...ActionAutomationRunV1Schema.shape, outcome: z.enum(['passed', 'failed', 'canceled', 'unavailable']),
  resultId: z.optional(id()), reason: z.optional(id()),
}));
export type ActionAutomationResultV1 = z.infer<typeof ActionAutomationResultV1Schema>;

export function buildApprovalAutomaticCheckRefusal(results: readonly ActionAutomationResultV1[]): ActionExecuteFailure {
  const message = results.flatMap(result => result.outcome !== 'passed' && result.reason ? [result.reason] : []).join('\n');
  return { ok: false, effectAttempted: false,
    errorCode: 'action_interception_rejected', error: 'action_interception_rejected', details: { message } };
}

function triggerPairKey(ref: Readonly<{ automationId: string; triggerId: string }>): string {
  return `${ref.automationId.length}:${ref.automationId}:${ref.triggerId}`;
}

export function actionAutomationTriggerKeyV1(ref: Readonly<{ automationId: string; triggerId: string }>): string {
  return JSON.stringify([ref.automationId, ref.triggerId]);
}

/** Pending progress lives on the existing Approval; Run progress remains on its Run. */
export const ApprovalAutomaticChecksV1Schema = lazyZodSchema(() => z.strictObject({
  phase: z.enum(['consent', 'checking', 'override', 'passed', 'refused']),
  humanApprovalRequired: z.boolean(), humanDecision: z.optional(ApprovalDecisionV2Schema),
  subjects: z.array(AutomationSubjectContextV1Schema),
  selectionStatus: z.enum(['ready', 'unavailable']), notices: z.array(ActionAutomationNoticeV1Schema),
  selected: z.array(ApprovalAutomaticSelectedTriggerV1Schema),
  consents: z.array(ActionAutomationConsentV1Schema), runs: z.array(ActionAutomationRunV1Schema),
  results: z.array(ActionAutomationResultV1Schema),
}).check(z.superRefine((value, ctx) => {
  const selected = new Set<string>();
  for (const row of value.selected) selected.add(triggerPairKey(row));
  if (selected.size !== value.selected.length) ctx.addIssue({ code: 'custom', path: ['selected'], message: 'Selected trigger references must be distinct' });
  const consentKeys = new Set<string>();
  let consentsInvalid = false;
  for (const consent of value.consents) {
    const key = triggerPairKey(consent);
    if (consentKeys.has(key) || !selected.has(key)) consentsInvalid = true;
    consentKeys.add(key);
  }
  if (consentsInvalid) ctx.addIssue({ code: 'custom', path: ['consents'], message: 'References must belong to distinct selected triggers' });
  const runs = new Map<string, string>();
  let runsInvalid = false;
  for (const run of value.runs) {
    const key = triggerPairKey(run);
    if (runs.has(key) || !selected.has(key)) runsInvalid = true;
    runs.set(key, run.runId);
  }
  if (runsInvalid) ctx.addIssue({ code: 'custom', path: ['runs'], message: 'References must belong to distinct selected triggers' });
  if (value.consents.some(consent => consent.actorConsent && (consent.decision === 'skip'
    || consent.actorConsent.consentFor?.automationId !== consent.automationId
    || consent.actorConsent.consentFor?.triggerId !== consent.triggerId))) {
    ctx.addIssue({ code: 'custom', path: ['consents'], message: 'Saved actor consent must belong to the allowed shared trigger' });
  }
  const resultKeys = new Set<string>();
  let resultsInvalid = false;
  for (const result of value.results) {
    const key = triggerPairKey(result);
    if (resultKeys.has(key) || runs.get(key) !== result.runId) resultsInvalid = true;
    resultKeys.add(key);
  }
  if (resultsInvalid) {
    ctx.addIssue({ code: 'custom', path: ['results'], message: 'Results must belong to the recorded Runs' });
  }
  if (value.humanDecision && value.humanDecision.kind !== 'approve') {
    ctx.addIssue({ code: 'custom', path: ['humanDecision'], message: 'The retained human fact must be approval' });
  }
  if ((value.phase === 'checking' || value.phase === 'passed') && value.humanApprovalRequired && !value.humanDecision) {
    ctx.addIssue({ code: 'custom', path: ['humanDecision'], message: 'Checks cannot precede the required human decision' });
  }
  if ((value.phase === 'checking' || value.phase === 'passed') && value.consents.some(consent => consent.decision === 'pending')) {
    ctx.addIssue({ code: 'custom', path: ['consents'], message: 'Unanswered consent cannot advance the Action' });
  }
  if (value.phase === 'passed'
    && !value.notices.some(notice => notice.code === 'action_automations_not_checked' && notice.reason === ACTION_AUTOMATION_MATCHING_UNAVAILABLE_V1)) {
    const skippedConsents = new Set<string>();
    for (const consent of value.consents) {
      if (consent.decision === 'skip') skippedConsents.add(triggerPairKey(consent));
    }
    const skippedNotices = new Set<string>();
    for (const notice of value.notices) {
      if (notice.code === 'action_automation_skipped') skippedNotices.add(triggerPairKey(notice));
    }
    for (const selection of value.selected) {
      if (selection.phase !== 'before' || selection.mode === 'notify') continue;
      const key = triggerPairKey(selection);
      if (!skippedConsents.has(key) && !skippedNotices.has(key) && !resultKeys.has(key)) {
        ctx.addIssue({ code: 'custom', path: ['results'], message: 'A completed wait requires its recorded result' });
        break;
      }
    }
  }
})));
export type ApprovalAutomaticChecksV1 = z.infer<typeof ApprovalAutomaticChecksV1Schema>;

/**
 * Only a person's review admits the approved Action's own host effects. A
 * check-only pass, or an answer from the person's settings, admits execution
 * alone, live and on durable replay.
 */
export function isApprovalPersonReviewedV1(request: Readonly<{
  decision?: Pick<z.infer<typeof ApprovalDecisionV2Schema>, 'decidedVia'>;
  automaticChecks?: Readonly<{ humanApprovalRequired: boolean;
    humanDecision?: Pick<z.infer<typeof ApprovalDecisionV2Schema>, 'decidedVia'> }> | undefined;
}>): boolean {
  return request.automaticChecks?.humanApprovalRequired !== false
    && request.decision?.decidedVia !== 'settings' && request.automaticChecks?.humanDecision?.decidedVia !== 'settings';
}

/** The person who said yes, when one did. An automatic check or an Agent that answers names nobody. */
export function readApprovingPersonV1(request: Readonly<{
  decision?: z.infer<typeof ApprovalDecisionV2Schema>;
  automaticChecks?: Readonly<{ humanDecision?: z.infer<typeof ApprovalDecisionV2Schema> }>;
}>): Readonly<{ accountId: string }> | undefined {
  const decision = request.automaticChecks ? request.automaticChecks.humanDecision : request.decision;
  return decision?.kind === 'approve' && decision.authority === 'present_user' && decision.decidingAccountId
    ? { accountId: decision.decidingAccountId } : undefined;
}

/** A check-only pass is execution admission, never a forged person decision. */
export function isApprovalRequestExecutionApproved(request: Readonly<{
  decision?: Readonly<{ kind: string }>;
  automaticChecks?: Readonly<{ phase: string; humanApprovalRequired: boolean; humanDecision?: Readonly<{ kind: string }> }>;
}>): boolean {
  if (!request.automaticChecks) return request.decision?.kind === 'approve';
  return request.automaticChecks.phase === 'passed'
    && (!request.automaticChecks.humanApprovalRequired || request.automaticChecks.humanDecision?.kind === 'approve');
}

/** Approved target-Action receipts remain claimable until execution starts. */
export function isApprovedTargetActionUnclaimed(
  request: Parameters<typeof isApprovalRequestExecutionApproved>[0] & Readonly<{ status: string; execution?: unknown }>,
): boolean {
  return request.status === 'approved' && request.execution === undefined && isApprovalRequestExecutionApproved(request);
}
