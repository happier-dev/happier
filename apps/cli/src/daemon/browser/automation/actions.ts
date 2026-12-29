import { BrowserAutomationActionResultV1Schema, BrowserAutomationTimelineEntryV1Schema, isBrowserAutomationMutatingActionKind } from '@happier-dev/protocol/browser/automation/v1';
import { redactBrowserAutomationActionResultDetails, redactBrowserAutomationTimelineDetails } from '@happier-dev/protocol/browser/automation/redaction';
import type { BrowserAutomationActionResultV1, BrowserAutomationActionStatusV1, BrowserAutomationTimelineEntryV1 } from '@happier-dev/protocol';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';

import type { BrowserAutomationAdapter, BrowserAutomationAdapterExecutionContext, BrowserAutomationAdapterExecuteResult, BrowserAutomationExecutionRequest } from './adapters/types';

export type BrowserAutomationActionOutcome = Readonly<{
  result: BrowserAutomationActionResultV1;
  timelineEntry: BrowserAutomationTimelineEntryV1;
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
  if (hasPrivateInteractionContent(request) || request.dialogResponse
    || request.actionKind === 'type' || request.actionKind === 'setValue'
    || request.actionKind === 'upload') return undefined;
  const { targetLabel: _label, url, ...parameters } = request.payload;
  if (request.actionKind === 'check') {
    const payload = redactTranscriptSecrets(redactBrowserAutomationActionResultDetails(parameters));
    if (JSON.stringify(payload) !== JSON.stringify(parameters)) return undefined;
    const parsed = StrictJsonValueSchema.safeParse({ ...request, payload });
    return parsed.success ? parsed.data : undefined;
  }
  if (request.actionKind === 'navigate') {
    // Even an ordinary word in a reset URL path can be a credential.
    const destination = typeof url === 'string' ? URL.parse(url) : null;
    return destination && (destination.protocol === 'https:' || destination.protocol === 'http:')
      ? { url: destination.origin } : undefined;
  }
  const parsed = StrictJsonValueSchema.safeParse(redactTranscriptSecrets(
    redactBrowserAutomationTimelineDetails(parameters),
  ));
  return parsed.success ? parsed.data : undefined;
}

function targetSummaryFor(request: BrowserAutomationExecutionRequest): Record<string, unknown> {
  if (hasPrivateInteractionContent(request)) return { actionKind: request.actionKind };
  return redactDetails({
    actionKind: request.actionKind,
    ...(request.payload && typeof request.payload === 'object' ? request.payload : {}),
  });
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
    const { status, errorCode, fidelity, trustedInput, interruptionCompletion } = adapterResult;
    adapterResult = {
      status: status === 'succeeded' ? 'failed' : status,
      errorCode: status === 'succeeded' ? 'stale_navigation' : errorCode,
      fidelity,
      trustedInput,
      interruptionCompletion,
    };
  }

  const status: BrowserAutomationActionStatusV1 = adapterResult.status;
  const { check, ...resultSummary } = redactDetails(adapterResult.resultSummary, { preserveLocatorValues: true });
  const timelineResultSummary = hasPrivateInteractionContent(input.request) ? {} : redactDetails(adapterResult.resultSummary);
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

  return { result, timelineEntry, ...(adapterResult.interruptionCompletion ? { interruptionCompletion: adapterResult.interruptionCompletion } : {}) };
}
