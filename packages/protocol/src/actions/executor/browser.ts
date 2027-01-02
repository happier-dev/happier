import {
  ACTION_ID_FAMILIES_V1,
  RuntimeActionIdV1Schema,
  type RuntimeActionIdV1,
} from '../actionIds.js';
import { BROWSER_BRIDGE_CAPTURE_TO_TARGET_ACTION_ID } from '../actionIdsBrowser.js';
import type { ActionExecutorContext, RuntimeActionDispatchArgs } from './types.js';
import { resolveHostStampedAuthority } from '../invocationAuthority.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { BrowserCommandDispatchResultV1AnswerSchema } from '../../browser/control/v1.js';
import { BrowserAutomationActionRequestV1Schema, BrowserAutomationActionResultV1Schema, BrowserReviewedClickPayloadV1Schema,
  type BrowserAutomationActionInputV1, type BrowserAutomationActionResultV1 } from '../../browser/automation/v1.js';
import { BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS } from '../specs/browser.js';
import type { ActionExecuteResult } from '../actionExecutionResult.js';
import { isActionExecuteFailure, readActionFailureCauseV1 } from '../actionExecutionResult.js';

export const BROWSER_RUNTIME_ACTION_IDS = [
  ...ACTION_ID_FAMILIES_V1.browser_control,
  ...ACTION_ID_FAMILIES_V1.browser_diagnostics,
  ...ACTION_ID_FAMILIES_V1.browser_context,
  ...ACTION_ID_FAMILIES_V1.browser_automation,
  ...ACTION_ID_FAMILIES_V1.browser_recording,
] as const satisfies readonly RuntimeActionIdV1[];

export type BrowserRuntimeActionId = (typeof BROWSER_RUNTIME_ACTION_IDS)[number];

const BROWSER_RUNTIME_ACTION_ID_SET: ReadonlySet<RuntimeActionIdV1> = new Set(BROWSER_RUNTIME_ACTION_IDS);

export function isBrowserRuntimeActionId(actionId: RuntimeActionIdV1): actionId is BrowserRuntimeActionId {
  return BROWSER_RUNTIME_ACTION_ID_SET.has(actionId);
}

/** Non-content Session routing, shared by sealed transport and Home admission. */
export function projectExternalActionBrowserSessionIdV1(actionId: string, input: unknown): string | undefined {
  const action = RuntimeActionIdV1Schema.safeParse(actionId);
  if (!action.success || !isBrowserRuntimeActionId(action.data)
    || !input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const record = input as Readonly<Record<string, unknown>>;
  const sessionId = action.data === BROWSER_BRIDGE_CAPTURE_TO_TARGET_ACTION_ID ? record.sessionId : record.browserSessionId;
  return typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : undefined;
}

/**
 * The step stopped at a form. Once that is certain, nothing was sent: whoever asked learns which form stopped it and the call that asks about it. What its fields
 * hold is only for the person's question. An Agent's question reads the form itself. For Voice in a shared tab the App
 * asks with this very form, so it keeps the values; a step the share allows reaches the Machine as the person's own.
 */
function stoppedBeforeForm(details: BrowserAutomationActionResultV1, context: ActionExecutorContext): ActionExecuteResult | null {
  const sent = details.interactionResult;
  if (sent?.kind !== 'form' || !sent.locator) return null;
  const { form, locator } = sent;
  if (details.resultSummary.completion === 'uncertain') {
    // What the page did is unknown, so there is no draft to ask about: whoever asked looks at the page first.
    const { interactionResult: _stopped, ...unconfirmed } = details;
    return { ok: false, errorCode: 'outcome_unknown',
      error: `The browser could not confirm whether this step sent the form with ${JSON.stringify(form.control)}. Look at the page before you try again.`,
      details: unconfirmed };
  }
  const forPerson = isBrowserStepOfPresentPerson(context) || (context.approvedActionReplay?.origin?.surface ?? context.surface) === 'voice';
  return { ok: false, errorCode: 'policy_denied',
    error: `This step would send a form with ${JSON.stringify(form.control)}. Nothing was sent. `
      + (details.resultSummary.matched === true ? 'What the step entered stays in the page; do not enter it again. ' : '')
      + `To send it, call browser.automation.click for the same page with this payload: ${JSON.stringify({ reviewedClick: { locator } })}`,
    details: forPerson ? details : { ...details, interactionResult: { ...sent, form: { ...form, fields: form.fields.map(({ label }) => ({ label, value: null })) } } } };
}

/** A present person asked for this step, also once their own yes to it is carried out. */
export function isBrowserStepOfPresentPerson(context: ActionExecutorContext): boolean {
  return (context.approvedActionReplay?.origin?.authority ?? resolveHostStampedAuthority(context)) === 'present_user';
}

/** Steps that can make a page send its form. Filling a field counts too: some pages send on input or change. */
const FORM_SENDING_ACTIONS: ReadonlySet<string> = new Set<BrowserRuntimeActionId>([
  'browser.automation.tap', 'browser.automation.press', 'browser.automation.type', 'browser.automation.setValue',
  'browser.automation.select', 'browser.automation.upload', 'browser.automation.drag',
]);

/**
 * The one place that says when a step stops at a form instead of sending it: when a yes to the step (its own
 * approval, or the tab shared with Voice) let it run, since that yes showed no form. A person's own step and an Agent
 * whose steps aren't asked about send as before; `reviewedClick` sends the form a person saw.
 */
function withFormReview(args: RuntimeActionDispatchArgs<BrowserRuntimeActionId>): unknown {
  if (!FORM_SENDING_ACTIONS.has(args.actionId)
    || args.context.shareConsentGranted !== true
      && (!args.context.approvedActionReplay?.artifactId || isBrowserStepOfPresentPerson(args.context))) return args.input;
  const request = BrowserAutomationActionRequestV1Schema.parse(args.input);
  return { ...request, payload: { ...request.payload, reviewForm: true } };
}

/** Reads the page for a step that is about to be asked about. Only what a read takes goes along, not the step's dialog answer. */
async function readForReview(args: RuntimeActionDispatchArgs<BrowserRuntimeActionId>, request: BrowserAutomationActionInputV1,
  payload: BrowserAutomationActionInputV1['payload']): Promise<unknown> {
  const requestId = `${request.automationRequestId}:review`;
  const result = await executeBrowserRuntimeAction({
    actionId: 'browser.automation.queryElements',
    input: {
      v: request.v,
      automationRequestId: requestId,
      browserSessionId: request.browserSessionId,
      viewId: request.viewId,
      navigationGeneration: request.navigationGeneration,
      requestedBy: request.requestedBy,
      requesterRef: request.requesterRef,
      actionKind: 'queryElements',
      payload,
      timeoutMs: request.timeoutMs,
    },
    context: { ...args.context, actionRequestId: requestId },
    runtimeActionExecute: args.runtimeActionExecute,
  });
  args.context.signal?.throwIfAborted();
  return result;
}

/** Before an Ask for ordinary input, read the form the Browser already recognizes, without dispatching input. */
export async function readBrowserFormBeforeInputApproval(
  args: RuntimeActionDispatchArgs<'browser.automation.tap' | 'browser.automation.press'>,
): Promise<ActionExecuteResult | null> {
  const request = BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS[args.actionId].parse(args.input);
  const result = await readForReview(args, request, { ...request.payload, reviewForm: request.actionKind });
  const inspected = BrowserAutomationActionResultV1Schema.safeParse(result);
  if (inspected.success) {
    const details = inspected.data;
    const stopped = stoppedBeforeForm(details, args.context);
    if (stopped) return stopped;
    // Nothing is sent by this step, or the computer is older and can't tell: the ordinary question follows.
    if (details.status === 'succeeded' || details.errorCode === 'unsupported_action') return null;
    if (details.errorCode) return { ok: false, errorCode: details.errorCode, error: details.errorCode, details };
  }
  return isActionExecuteFailure(result) ? result : { ok: false, errorCode: 'runtime_unavailable', error: 'runtime_unavailable' };
}

export async function prepareBrowserReviewedClick(
  args: RuntimeActionDispatchArgs<BrowserRuntimeActionId>,
): Promise<{ input: unknown } | ActionExecuteResult | null> {
  if (!('reviewedClick' in readRecord(readRecord(args.input).payload))) return null;
  const request = BrowserAutomationActionRequestV1Schema.parse(args.input);
  const click = BrowserReviewedClickPayloadV1Schema.safeParse(request.payload);
  if (!click.success) return { ok: false, errorCode: 'invalid_parameters', error: 'Provide the Send button for review.' };
  const locator = click.data.reviewedClick.locator;
  const result = await readForReview(args, request, { locator, form: true });
  if (isActionExecuteFailure(result)) return result;
  const inspected = BrowserAutomationActionResultV1Schema.safeParse(result);
  if (inspected.success) {
    const { interactionResult, resultSummary, errorCode } = inspected.data;
    const formReviewId = resultSummary.formReviewId;
    if (inspected.data.status === 'succeeded' && interactionResult?.kind === 'form'
      && typeof formReviewId === 'string' && formReviewId) {
      return { input: { ...request, payload: { reviewedClick: { locator, form: interactionResult.form, formReviewId } } } };
    }
    if (errorCode) return { ok: false, errorCode, error: errorCode };
  }
  return { ok: false, errorCode: 'runtime_unavailable', error: 'Could not read the form for approval.' };
}

function isClickWithoutFormOrField(input: unknown): boolean {
  const click = readRecord(readRecord(readRecord(input).payload).reviewedClick);
  return typeof click.locator === 'string' && click.form === undefined && click.field === undefined;
}

export async function executeBrowserRuntimeAction(args: RuntimeActionDispatchArgs<BrowserRuntimeActionId>): Promise<unknown> {
  let input = withFormReview(args);
  if (args.actionId === 'browser.automation.click' && isClickWithoutFormOrField(input)) {
    // Nobody is asked about this click, so nothing has read its form yet.
    const prepared = await prepareBrowserReviewedClick(args);
    if (prepared && 'ok' in prepared) return prepared;
    if (prepared) input = prepared.input;
  }
  const result = await args.runtimeActionExecute({
    actionId: args.actionId,
    input,
    context: args.context,
  });
  // Control transports return the Browser protocol outcome. Project its failure
  // once here so every Action caller and durable approval records the same result.
  const command = BrowserCommandDispatchResultV1AnswerSchema.safeParse(result);
  if (command.success && command.data.status === 'failed') {
    const cause = command.data.error.navigationFailure;
    return { ok: false, errorCode: command.data.error.code, error: command.data.error.message, details: command.data,
      failureCause: readActionFailureCauseV1({
        phase: args.actionId, errorClass: 'Error', errorCode: command.data.error.code, httpStatus: null,
        ...(cause?.kind === 'network' ? { nativeErrorCode: cause.errorText } : {}),
        ...(cause?.kind === 'download' ? { nativeErrorReason: 'navigation_download' } : {}),
        ...(cause?.kind === 'timeout' ? { nativeErrorReason: 'navigation_timeout' } : {}),
      }) };
  }
  if (args.actionId === 'browser.automation.click') {
    const automation = BrowserAutomationActionResultV1Schema.safeParse(result);
    if (automation.success && automation.data.errorCode === 'reviewed_form_changed') {
      return { ok: false, errorCode: automation.data.errorCode,
        error: 'The form changed since it was shown for approval. Nothing was sent. Read the form again and ask before sending.',
        details: automation.data };
    }
  }
  if (FORM_SENDING_ACTIONS.has(args.actionId)) {
    const automation = BrowserAutomationActionResultV1Schema.safeParse(result);
    const stopped = automation.success ? stoppedBeforeForm(automation.data, args.context) : null;
    if (stopped) return stopped;
  }
  return result;
}
