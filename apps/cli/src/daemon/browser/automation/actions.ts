import { BrowserAutomationActionResultV1Schema, BrowserAutomationTimelineEntryV1Schema, BrowserCheckPayloadV1Schema, isBrowserAutomationMutatingActionKind, readBrowserPrintablePressKey, voiceBrowserAutomationOperandsV1Schema } from '@happier-dev/protocol/browser/automation/v1';
import { redactBrowserAutomationActionResultDetails, redactBrowserAutomationTimelineDetails } from '@happier-dev/protocol/browser/automation/redaction';
import type { BrowserAutomationActionResultV1, BrowserAutomationActionStatusV1, BrowserAutomationTimelineEntryV1 } from '@happier-dev/protocol';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { ReviewTryItActionV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import type { BrowserCheckExpectationV1, BrowserCheckOutcomeV1 } from '@happier-dev/protocol/browser/automation/v1';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';

import { readBrowserNamedKeyCode } from './adapters/namedKeys';
import type { BrowserAutomationAdapter, BrowserAutomationAdapterExecutionContext, BrowserAutomationAdapterExecuteResult, BrowserAutomationExecutionRequest } from './adapters/types';

export type BrowserAutomationReviewCheck = Pick<BrowserCheckOutcomeV1, 'met'>
  & Partial<Pick<BrowserCheckOutcomeV1, 'expected' | 'observed' | 'reason'>>
  & { kind?: BrowserCheckExpectationV1['kind'] };

export type BrowserAutomationActionOutcome = Readonly<{
  result: BrowserAutomationActionResultV1;
  timelineEntry: BrowserAutomationTimelineEntryV1;
  protectedOperand?: true;
  protectedFieldLocator?: string;
  interruptionCompletion?: 'stopped' | 'uncertain';
}>;

function redactDetails(
  value: Readonly<Record<string, unknown>> | undefined,
  options: Readonly<{ preserveLocatorValues?: boolean }> = {},
): Record<string, unknown> {
  if (!value) return {};
  const redacted = options.preserveLocatorValues
    ? redactBrowserAutomationActionResultDetails(value)
    : redactBrowserAutomationTimelineDetails(value);
  return redacted && typeof redacted === 'object' && !Array.isArray(redacted)
    ? (redacted as Record<string, unknown>)
    : {};
}

function hasPrivateInteractionContent(request: BrowserAutomationExecutionRequest): boolean {
  return request.actionKind === 'clipboardRead' || request.actionKind === 'clipboardCut' || request.actionKind === 'clipboardWrite'
    || request.actionKind === 'answerDialog' || request.actionKind === 'download'
    || request.actionKind === 'getInteractionState'
    || (request.actionKind === 'upload' && typeof request.payload.chooserId === 'string');
}

export function readBrowserAutomationReviewInput(request: BrowserAutomationExecutionRequest) {
  return readBrowserAutomationReviewEvidence(request).input;
}

export function readBrowserAutomationReviewEvidence(
  request: BrowserAutomationExecutionRequest,
  protectedOperand?: true,
  protectedFieldLocator?: string,
): Pick<ReviewTryItActionV1, 'input' | 'withheldOperand'> {
  const withhold = (operand: unknown): NonNullable<ReviewTryItActionV1['withheldOperand']> => {
    if (!protectedOperand && redactTranscriptSecrets(operand) === operand) return { protection: 'unobserved' };
    const locator = protectedOperand && protectedFieldLocator && redactTranscriptSecrets(protectedFieldLocator) === protectedFieldLocator
      && (request.actionKind === 'press' || typeof operand !== 'string' || operand.length === 0 || !protectedFieldLocator.includes(operand))
      ? protectedFieldLocator : undefined;
    return { protection: 'protected', ...(locator ? { locator } : {}) };
  };
  if (hasPrivateInteractionContent(request) || request.dialogResponse
    || request.actionKind === 'upload') return {};
  if (request.actionKind === 'type' || request.actionKind === 'setValue') {
    return { withheldOperand: withhold(request.actionKind === 'type' ? request.payload.text : request.payload.value) };
  }
  // The host adds the label and the form review to its own call; a repeated step gets its own.
  const { targetLabel: _label, reviewForm: _reviewForm, url, ...parameters } = request.payload;
  if (request.actionKind === 'press') {
    const key = readBrowserPrintablePressKey(parameters);
    if (key !== undefined) return { withheldOperand: withhold(key) };
  }
  if (request.actionKind === 'check') {
    const parsedCheck = BrowserCheckPayloadV1Schema.safeParse(parameters);
    const expect = parsedCheck.success ? parsedCheck.data.expect : undefined;
    if (protectedOperand || expect && 'value' in expect && redactTranscriptSecrets(expect.value) !== expect.value) {
      return { withheldOperand: { protection: 'protected' } };
    }
    if (expect?.kind === 'value' || expect?.kind === 'url') {
      return { withheldOperand: withhold(expect.value) };
    }
    return readReplayableRequest(request, parameters);
  }
  if (request.actionKind === 'navigate') {
    // Even an ordinary word in a reset URL path can be a credential.
    const destination = typeof url === 'string' ? URL.parse(url) : null;
    if (!destination || (destination.protocol !== 'https:' && destination.protocol !== 'http:')) return {};
    return destination.href === `${destination.origin}/` ? readReplayableRequest(request, { url: destination.href })
      : { input: { url: destination.origin }, withheldOperand: withhold(url) };
  }
  if (request.actionKind === 'select') return { withheldOperand: withhold(request.payload.value) };
  return isPlainStep(request.actionKind, parameters) ? readReplayableRequest(request, parameters) : {};
}

/** Whether a step holds only what its kind reads. Any other field, such as a reviewed form, may hold what was entered. */
function isPlainStep(actionKind: BrowserAutomationExecutionRequest['actionKind'], payload: Readonly<Record<string, unknown>>): boolean {
  if (typeof payload.key === 'string' && [...payload.key].length > 1 && readBrowserNamedKeyCode(payload.key) === undefined) return false;
  switch (actionKind) {
    case 'reload': case 'goBack': case 'goForward': return Object.keys(payload).length === 0;
    case 'click': return voiceBrowserAutomationOperandsV1Schema('tap').safeParse({ payload }).success;
    case 'snapshot': case 'semanticSnapshot': case 'queryElements': case 'waitFor': case 'tap': case 'hover': case 'focus':
    case 'press': case 'scroll': case 'drag': return voiceBrowserAutomationOperandsV1Schema(actionKind).safeParse({ payload }).success;
    default: return false;
  }
}

/** A saved test repeats the whole call. Page text, including in locators, is evidence; a call that may hold a secret is left out. */
function readReplayableRequest(request: BrowserAutomationExecutionRequest,
  parameters: Readonly<Record<string, unknown>>): Pick<ReviewTryItActionV1, 'input'> {
  const payload = redactTranscriptSecrets(redactBrowserAutomationActionResultDetails(parameters));
  if (JSON.stringify(payload) !== JSON.stringify(parameters)) return {};
  const parsed = StrictJsonValueSchema.safeParse({ ...request, payload });
  return parsed.success ? { input: parsed.data } : {};
}

function targetSummaryFor(request: BrowserAutomationExecutionRequest): Record<string, unknown> {
  if (hasPrivateInteractionContent(request)) return { actionKind: request.actionKind };
  const { key, ...payload } = request.payload;
  const printable = request.actionKind === 'press' && readBrowserPrintablePressKey(request.payload) !== undefined;
  return redactDetails({ actionKind: request.actionKind, ...payload, ...(printable || key === undefined ? {} : { key }) });
}

export async function executeBrowserAutomationAction(input: Readonly<{
  request: BrowserAutomationExecutionRequest;
  adapter: BrowserAutomationAdapter;
  controlEpoch: number;
  navigationGenerationBefore: number;
  navigationGenerationAfter?: number;
  getNavigationGenerationAfter?: () => number;
  now?: () => number;
  executionContext?: BrowserAutomationAdapterExecutionContext;
  generateTimelineEntryId: () => string;
}>): Promise<BrowserAutomationActionOutcome> {
  const now = input.now ?? (() => Date.now());
  const queuedAtMs = now();
  const startedAtMs = now();
  let adapterResult: BrowserAutomationAdapterExecuteResult;
  try { adapterResult = await input.adapter.execute(input.request, input.executionContext); }
  catch { adapterResult = { status: input.executionContext?.signal?.aborted ? 'canceled' : 'failed', fidelity: 'unavailable', trustedInput: false,
    errorCode: input.executionContext?.signal?.aborted ? 'user_canceled' : 'runtime_unavailable', interruptionCompletion: 'uncertain' }; }
  const finishedAtMs = now();
  const durationMs = Math.max(0, finishedAtMs - startedAtMs);

  const navigationGenerationBefore = input.navigationGenerationBefore;
  const mutating = isBrowserAutomationMutatingActionKind(input.request.actionKind);
  const navigationGenerationAfter = input.getNavigationGenerationAfter?.() ?? (mutating
    ? input.navigationGenerationAfter ?? navigationGenerationBefore
    : navigationGenerationBefore);

  // A page can change while a read awaits Chromium. Keep its data out of both the reply and the timeline.
  const requestedGeneration = input.request.navigationGeneration;
  if (!mutating && requestedGeneration !== undefined && navigationGenerationBefore !== navigationGenerationAfter) {
    const { status, errorCode, fidelity, trustedInput, interruptionCompletion, protectedOperand } = adapterResult;
    adapterResult = {
      status: status === 'succeeded' ? 'failed' : status,
      errorCode: status === 'succeeded' ? 'stale_navigation' : errorCode,
      fidelity,
      trustedInput,
      interruptionCompletion,
      protectedOperand,
    };
  }

  const status: BrowserAutomationActionStatusV1 = adapterResult.status;
  // Whoever reads the result learns that the step may have had its effect, also when nobody interrupted it.
  const uncertainty = mutating && status !== 'succeeded' && adapterResult.interruptionCompletion === 'uncertain'
    ? { completion: 'uncertain' } : {};
  const { check, ...summary } = redactDetails(adapterResult.resultSummary, { preserveLocatorValues: true });
  const resultSummary = { ...summary, ...uncertainty };
  const timelineResultSummary = { ...(hasPrivateInteractionContent(input.request) ? {} : redactDetails(adapterResult.resultSummary)), ...uncertainty };
  const diagnostics = redactDetails(adapterResult.diagnostics);

  const result = BrowserAutomationActionResultV1Schema.parse({
    v: 1,
    automationRequestId: input.request.automationRequestId,
    status,
    durationMs,
    adapterKind: input.adapter.adapterKind,
    fidelity: adapterResult.fidelity,
    trustedInput: adapterResult.trustedInput,
    navigationGenerationBefore,
    navigationGenerationAfter,
    controlEpochBefore: input.controlEpoch,
    controlEpochAfter: input.controlEpoch,
    ...(adapterResult.errorCode ? { errorCode: adapterResult.errorCode } : {}),
    diagnostics,
    resultSummary,
    ...(input.request.actionKind === 'check' && status === 'succeeded' ? { check } : {}),
    ...(adapterResult.interactionResult ? { interactionResult: adapterResult.interactionResult } : {}),
  });

  const timelineEntry = BrowserAutomationTimelineEntryV1Schema.parse({
    v: 1,
    timelineEntryId: input.generateTimelineEntryId(),
    automationRequestId: input.request.automationRequestId,
    browserSessionId: input.request.browserSessionId,
    viewId: input.request.viewId,
    actionKind: input.request.actionKind,
    requesterKind: input.request.requestedBy,
    status,
    adapterKind: input.adapter.adapterKind,
    fidelity: adapterResult.fidelity,
    trustedInput: adapterResult.trustedInput,
    queuedAtMs,
    startedAtMs,
    finishedAtMs,
    durationMs,
    navigationGenerationBefore,
    navigationGenerationAfter,
    controlEpochBefore: input.controlEpoch,
    controlEpochAfter: input.controlEpoch,
    targetSummary: targetSummaryFor(input.request),
    resultSummary: timelineResultSummary,
    ...(adapterResult.errorCode ? { reasonCode: adapterResult.errorCode } : {}),
  });

  return {
    result, timelineEntry,
    ...(adapterResult.interruptionCompletion ? { interruptionCompletion: adapterResult.interruptionCompletion } : {}),
    ...(adapterResult.protectedOperand ? { protectedOperand: true } : {}),
    ...(adapterResult.protectedFieldLocator ? { protectedFieldLocator: adapterResult.protectedFieldLocator } : {}),
  };
}
