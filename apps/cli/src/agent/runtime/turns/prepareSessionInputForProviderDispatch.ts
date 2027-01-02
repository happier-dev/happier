import { DESIGN_EXPLORE_INTENT, DESIGN_MIX_ATTACHMENT_ID, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { AutomaticFixRoundsDecision } from '@/api/session/sessionClient';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { isPluginError, type PluginError } from '@happier-dev/cli-common/plugins/errors';
import { RunnerDaemonPluginServicesPreparationCauseV1Schema, type RunnerDaemonPluginServicesPreparationCauseV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { HAPPIER_WORKING_WITH_HELPERS_V1 } from '@happier-dev/protocol/prompts/systemPromptBaseV1';
import { renderSessionInputContextPromptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { projectSessionInputReferencesV1 } from '@happier-dev/protocol/sessions/messages/sessionInputReferenceProjectionV1';
import type { SessionAttachmentDescriptorV1 } from '@happier-dev/protocol/messages/structured/sessionAttachmentsInputV1';
import { formatFileReviewNoteV1 } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import type { ComposerAttachmentValueV1, ComposerAttachmentResolveRequestV1, ComposerAttachmentResolveResultV1, PluginContributionIdentityV1, ProviderBoundModelRef } from '@happier-dev/protocol';
import { randomUUID } from 'node:crypto';
import { UsagePromptCompositionSchema, type UsagePromptComposition, type UsagePromptCompositionComponent } from '@happier-dev/protocol/usage/coach/usagePromptComposition';
import { createPromptCompositionScope, type PromptCompositionScope } from '@/agent/prompting/promptComposition';
import { logger } from '@/ui/logger';
import { projectNativeAgentSessionHostServiceError } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionBoundaryError';
import { renderRunFollowNotice } from '@/agent/runtime/session/follow/sessionFollowNotice';
import type { SessionFollowPreparedContext } from '@/agent/runtime/session/follow/sessionFollowContextReconciler';
import { claimedPendingInputOriginal } from '@/api/types';
import { normalizePermissionModeQueuedPromptLocalIds, type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from '@/agent/runtime/permissions/queuedPrompt';
import { SessionInputDispatchAdmissionError } from '@/api/session/sessionInputDispatchAdmissionError';
import type { SessionClientInteractionApi } from '@/api/session/client/transport/sessionClientInteractionApi';
import { isAbortLikeError } from '@/agent/runtime/lifecycle/classifyAbortLikeError';
import { COMPOSER_REQUESTER_ACCOUNT_UNAVAILABLE } from '@/plugins/runtime/lifecycle/contributions/composerRequesterAccount';
import { DiscussionAttachmentPreparationError, type DiscussionAttachmentDispatchInput,
  type DiscussionAttachmentDispatchResult } from '@/discussions/materializeDiscussionInputAttachments';
import {
  resolveStructuredInputProviderDispatchContext,
  StructuredInputComposerReferenceUnavailableError,
  StructuredInputSessionMediaProjectionError,
  StructuredInputMentionResolutionError,
  StructuredInputComposerAttachmentResolutionError,
  StructuredInputComposerAttachmentUnavailableError,
  type StructuredInputCatalogReaders,
  type StructuredInputComposerAttachmentResolver,
  type StructuredInputComposerReferenceResolver,
  type StructuredInputProviderDispatchContext,
} from './resolveStructuredInputProviderContext';

export type ComposerAttachmentDispatchResolver = (input: Readonly<{
  sessionId: string;
  attachment: PluginContributionIdentityV1;
  request: ComposerAttachmentResolveRequestV1<ComposerAttachmentValueV1>;
  signal: AbortSignal;
}>) => Promise<ComposerAttachmentResolveResultV1>;

export function projectSessionComposerAttachmentDispatchInput(
  input: Parameters<StructuredInputComposerAttachmentResolver['resolve']>[0],
  sessionId: string,
): Parameters<ComposerAttachmentDispatchResolver>[0] {
  const request = 'scope' in input.request
    ? (() => {
        if (input.request.scope.kind !== 'session' || input.request.scope.sessionId !== sessionId) {
          throw new StructuredInputComposerAttachmentUnavailableError();
        }
        return Object.freeze({
          sessionId,
          localId: input.request.localId,
          attachments: input.request.attachments,
        });
      })()
    : input.request;
  return Object.freeze({
    sessionId,
    attachment: input.attachment,
    request,
    signal: input.signal,
  });
}

export function bindSessionComposerAttachmentDispatchResolver(
  attachmentResolver: ComposerAttachmentDispatchResolver,
  sessionId: string,
): StructuredInputComposerAttachmentResolver['resolve'] {
  return async (request: Parameters<StructuredInputComposerAttachmentResolver['resolve']>[0]) => {
    try {
      return await attachmentResolver(projectSessionComposerAttachmentDispatchInput(request, sessionId));
    } catch (cause) {
      const error = projectNativeAgentSessionHostServiceError(cause);
      if (isAbortLikeError(error) || error instanceof StructuredInputComposerAttachmentResolutionError) throw error;
      throw new StructuredInputComposerAttachmentResolutionError(
        'composer_attachment_resolution_failed',
        isPluginError(error) && error.retryable,
        'Composer attachment resolver failed before provider dispatch',
        readComposerPreparationCause(error),
      );
    }
  };
}

export function isStructuredInputPreparationPending(error: unknown): boolean {
  return error !== null && typeof error === 'object' && 'status' in error && error.status === 'preparation_pending';
}

const designMixAttachmentKey = buildQualifiedPluginContributionKey({
  pluginId: DESIGN_PLUGIN_ID,
  localId: DESIGN_MIX_ATTACHMENT_ID,
});

async function attachAutomaticFixRounds(
  input: Parameters<ComposerAttachmentDispatchResolver>[0],
  result: ComposerAttachmentResolveResultV1,
  readDecision: SessionInputDispatchServices['readAutomaticFixRounds'],
): Promise<ComposerAttachmentResolveResultV1> {
  if (buildQualifiedPluginContributionKey(input.attachment) !== designMixAttachmentKey) return result;
  const exploreInstanceIds = new Set(input.request.attachments
    .filter(({ value }) => value !== null && typeof value === 'object' && 'intent' in value && value.intent === DESIGN_EXPLORE_INTENT)
    .map(({ instanceId }) => instanceId));
  type ResolvedAttachment = ComposerAttachmentResolveResultV1['attachments'][number];
  const needsRepairSetting = (attachment: ResolvedAttachment): attachment is Extract<ResolvedAttachment, { status: 'ready' }> =>
    attachment.status === 'ready' && !!attachment.instruction && !exploreInstanceIds.has(attachment.instanceId);
  if (!result.attachments.some(needsRepairSetting)) return result;

  const decision = await readDecision?.();
  const limit = decision?.status === 'available' ? decision.value.maxRounds ?? 'no limit' : "couldn't be read";
  return {
    attachments: result.attachments.map(attachment =>
      needsRepairSetting(attachment)
        ? { ...attachment, instruction: `${attachment.instruction}\n\nautomaticFixRounds: ${limit}` }
        : attachment),
  };
}

export type SessionInputDispatchServices = Readonly<{
  sessionId?: string;
  /** The Session's transform for Happier-authored prompt text (slash commands kept inert); never applied to the user's text. */
  inertHappierText?: (text: string) => string;
  uploadWorkspace?: string;
  reconcileSessionInputForProviderDispatch?: SessionClientInteractionApi['reconcileSessionInputForProviderDispatch'];
  materializeDiscussionAttachmentsForDispatch?: (input: DiscussionAttachmentDispatchInput) => Promise<DiscussionAttachmentDispatchResult>;
  catalogs?: StructuredInputCatalogReaders;
  resolveComposerReference?: StructuredInputComposerReferenceResolver['resolve'];
  resolveComposerAttachmentForDispatch?: ComposerAttachmentDispatchResolver;
  readAutomaticFixRounds?: () => Promise<AutomaticFixRoundsDecision>;
  /** The current system prompt, when its delivery is witnessed by the caller. */
  sessionSystemPrompt?: string;
  /** Only exact host-plan fragments actually injected into this dispatch. */
  injectedPromptComponents?: readonly UsagePromptCompositionComponent[];
  retainPromptComposition?: (composition: UsagePromptComposition) => Promise<void>;
  /** Ephemeral identity of the complete dispatched host request, never a quality measurement. */
  modelRequest?: Readonly<{ scope: PromptCompositionScope; startupInstructions: string; toolSelection?: unknown;
    selection?: ProviderBoundModelRef; readSelection?: () => ProviderBoundModelRef }>;
}>;

function readComposerPreparationCause(error: unknown): RunnerDaemonPluginServicesPreparationCauseV1 | undefined {
  const details = isPluginError(error) ? error.details : undefined;
  const retained = RunnerDaemonPluginServicesPreparationCauseV1Schema.safeParse(
    details && typeof details === 'object' && 'cause' in details ? details.cause
      : error instanceof Error ? Object.getOwnPropertyDescriptor(error, 'preparationCause')?.value : undefined,
  );
  if (retained.success) return retained.data;
  const projected = RunnerDaemonPluginServicesPreparationCauseV1Schema.safeParse({
    code: projectActionFailureCauseV1(error).errorCode, stage: 'dispatch',
  });
  return projected.success ? projected.data : undefined;
}

function isComposerRequesterAccountUnavailable(error: unknown): error is PluginError {
  return isPluginError(error) && error.code === COMPOSER_REQUESTER_ACCOUNT_UNAVAILABLE.code;
}

/** Resolve one message's current reference context once for budgeting and final dispatch. */
export async function resolveSessionInputForProviderDispatch(input: Readonly<{
  prompt: PermissionModeQueuedPrompt;
  signal: AbortSignal;
  localId: string | null;
  services?: SessionInputDispatchServices;
}>): Promise<StructuredInputProviderDispatchContext> {
  const services = input.services;
  const sessionId = services?.sessionId;
  const attachmentResolver = services?.resolveComposerAttachmentForDispatch;
  let structuredInput = input.prompt.structuredInput;
  let discussionAttachments: readonly SessionAttachmentDescriptorV1[] | undefined;
  if (input.prompt.discussionAddressing) {
    const materialize = services?.materializeDiscussionAttachmentsForDispatch;
    if (!materialize || !input.localId || sessionId !== input.prompt.discussionAddressing.participantSessionId) {
      throw new DiscussionAttachmentPreparationError();
    }
    try {
      const materialized = await materialize({ addressing: input.prompt.discussionAddressing,
        localId: input.localId, signal: input.signal });
      if (materialized) {
        discussionAttachments = materialized.attachments;
        const images = materialized.structuredInput?.imageInputs;
        if (images?.length) structuredInput = { ...structuredInput, v: 1,
          imageInputs: [...structuredInput?.imageInputs ?? [], ...images] };
      }
    } catch (error) {
      if (isAbortLikeError(error) || error instanceof DiscussionAttachmentPreparationError
        || error instanceof SessionInputDispatchAdmissionError) throw error;
      throw new DiscussionAttachmentPreparationError();
    }
  }
  return await resolveStructuredInputProviderDispatchContext({
    structuredInput,
    attachments: input.prompt.attachments,
    discussionAttachments,
    uploadWorkspace: services?.uploadWorkspace,
    sessionMedia: input.prompt.sessionMedia,
    catalogs: services?.catalogs,
    signal: input.signal,
    ...(services?.resolveComposerReference ? { composerReferences: {
      resolve: async request => {
        try {
          return await services.resolveComposerReference!(request);
        } catch (cause) {
          const error = projectNativeAgentSessionHostServiceError(cause);
          if (isAbortLikeError(error)
            || error instanceof StructuredInputComposerReferenceUnavailableError) throw error;
          throw new StructuredInputComposerReferenceUnavailableError(
            isPluginError(error) ? error.retryable : true, readComposerPreparationCause(error),
          );
        }
      },
      signal: input.signal,
    } } : {}),
    ...(attachmentResolver && sessionId && input.localId ? { composerAttachments: {
      scope: { kind: 'session' as const, sessionId },
      localId: input.localId,
      signal: input.signal,
      resolve: bindSessionComposerAttachmentDispatchResolver(async dispatchInput =>
        attachAutomaticFixRounds(dispatchInput, await attachmentResolver(dispatchInput), services?.readAutomaticFixRounds), sessionId),
    } } : {}),
  });
}

export type SessionInputProviderPromptInput = Readonly<{
  prompt: PermissionModeQueuedPrompt;
  transformedUserText: string;
  providerNativeCommand: boolean;
  resolvedContext: StructuredInputProviderDispatchContext;
  sessionSystemPrompt?: string;
  inertHappierText?: (text: string) => string;
}>;

/** The actual required frame, shared by replay fitting and final provider dispatch. */
export function renderSessionInputProviderPrompt(input: SessionInputProviderPromptInput,
  optionalContext: Pick<Parameters<typeof renderSessionInputContextPromptV1>[0], 'sessionFollowUpdates' | 'workerUpdates' | 'orderHeldReportsByFinish' | 'userTextPlacement'>
    & Pick<SessionFollowPreparedContext, 'collectedFollowPromptEntries'> & {
    runFollowDeliveries?: PermissionModeQueuedPrompt['followDeliveries'];
  } = {}): string {
  const context = input.resolvedContext;
  const collectedFollowEntries = optionalContext.collectedFollowPromptEntries ?? [];
  const collectedInputIds = input.prompt.collectedSessionMessages
    ? new Set(input.prompt.collectedSessionMessages.map(message => message.localId)) : undefined;
  const collectedFollowUpdates = collectedFollowEntries.length
    ? new Set(collectedFollowEntries.map(entry => entry.update)) : undefined;
  const collectedWorkerUpdates = collectedFollowEntries.length
    ? new Set(collectedFollowEntries.map(entry => entry.workerUpdate)) : undefined;
  const rendered = renderSessionInputContextPromptV1({
    ...(input.providerNativeCommand ? {} : {
      provenanceBlock: input.prompt.inputContextBlock,
      inputProvenance: input.prompt.inputProvenance,
    }),
    returnedAnswer: input.prompt.returnedAnswer,
    ...context.promptContext,
    ...(input.prompt.forgeEvidence ? { forgeEvidence: input.prompt.forgeEvidence } : {}),
    ...optionalContext,
    sessionFollowUpdates: collectedFollowUpdates
      ? optionalContext.sessionFollowUpdates?.filter(update => !collectedFollowUpdates.has(update))
      : optionalContext.sessionFollowUpdates,
    workerUpdates: collectedWorkerUpdates
      ? optionalContext.workerUpdates?.filter(update => !collectedWorkerUpdates.has(update))
      : optionalContext.workerUpdates,
    returnedAnswers: [...input.prompt.returnedAnswerContext ?? [],
      ...(input.prompt.returnedAnswer ? [{ reply: input.prompt.returnedAnswer,
        text: projectSessionInputReferencesV1({ text: input.transformedUserText, references: context.promptContext.references }).text }] : [])],
    transformedUserText: input.prompt.returnedAnswer ? '' : input.transformedUserText,
    ...(input.inertHappierText ? { inertHappierText: input.inertHappierText } : {}),
    ...(input.providerNativeCommand ? { userTextPlacement: 'beforeContext' as const }
      : input.prompt.discussionAddressing ? { userTextPlacement: 'alreadyRendered' as const } : {}),
  });
  const runFollowNotices = (optionalContext.runFollowDeliveries ?? []).flatMap(({ localInputId, delivery }) =>
    collectedInputIds?.has(localInputId) ? [] : [renderRunFollowNotice(delivery)]);
  // Keep primary slash/native command grammar untouched in queue custody.
  // Informational review facts join only the final actual provider input.
  const reviewNoteText = input.providerNativeCommand ? ''
    : (input.prompt.fileReviewNoteContext ?? []).map(({ note }) =>
      `<happier_review_note>${JSON.stringify({ text: formatFileReviewNoteV1(note, 'agent') })
        .replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')}</happier_review_note>`).join('\n\n');
  const collectedSessionMessages = (input.prompt.collectedSessionMessages ?? []).map(message => {
    if (message.kind === 'message') return renderSessionInputContextPromptV1({
      provenanceBlock: message.inputContextBlock,
      inputProvenance: message.inputProvenance,
      transformedUserText: message.text,
      inertHappierText: input.inertHappierText,
    });
    const fragments = collectedFollowEntries.filter(entry => entry.localInputId === message.localId);
    const followText = renderSessionInputContextPromptV1({
      sessionFollowUpdates: fragments.flatMap(entry => entry.update ? [entry.update] : []),
      workerUpdates: fragments.flatMap(entry => entry.workerUpdate ? [entry.workerUpdate] : []),
      transformedUserText: '',
      inertHappierText: input.inertHappierText,
    });
    const runNotice = optionalContext.runFollowDeliveries?.find(delivery => delivery.localInputId === message.localId);
    return [followText, runNotice ? renderRunFollowNotice(runNotice.delivery) : ''].filter(Boolean).join('\n');
  }).filter(Boolean).join('\n\n');
  const skillInstructions = context.indexedSkillInstructions?.length
    ? ['The user selected these Happier skill instructions for this request.', ...context.indexedSkillInstructions].join('\n\n')
    : '';
  const preferences = input.prompt.workStartPreferencesV1;
  const bigWork = preferences?.bigWork === 'show_plan_first'
    ? input.sessionSystemPrompt?.includes(HAPPIER_WORKING_WITH_HELPERS_V1)
      ? 'For big work, the user wants to see the plan first. Do small work yourself as usual.'
      : 'For big work, enter Plan mode before you start. Show the plan and wait for the person to start it. Do small work yourself as usual.'
    : '';
  const saveAsTasks = preferences?.saveAsTasks === 'only_when_i_ask'
    ? 'Offer or save Tasks only when the person asks.'
    : preferences?.saveAsTasks === 'always'
      ? 'When delegating a saved plan step, pass its existing Task ID as taskId to subagents.delegate.start.'
      : '';
  const workStart = input.providerNativeCommand || (!bigWork && !saveAsTasks) ? ''
    : ['Work-start choices for this request:', bigWork, saveAsTasks,
      'Follow an explicit choice in this request wherever the corresponding setting is not fixed.',
      ...(preferences?.fixedBigWork ? ['Big work is fixed.'] : []),
      ...(preferences?.fixedSaveAsTasks ? ['Save as tasks is fixed.'] : []),
    ].filter(Boolean).join(' ');
  return [[collectedSessionMessages, rendered, input.inertHappierText?.(skillInstructions) ?? skillInstructions, reviewNoteText, workStart]
    .filter(Boolean).join('\n\n'), ...runFollowNotices].filter(Boolean).join('\n');
}

/** The shared final host preparation boundary for normal input and in-flight steer. */
export async function prepareSessionInputForProviderDispatch(input: Readonly<{
  prompt: PermissionModeQueuedPrompt;
  mode?: Pick<PermissionModeQueuedPromptMode, 'providerPromptAlreadyResolved'>;
  transformedUserText: string;
  providerNativeCommand: boolean;
  signal: AbortSignal;
  localId: string | null;
  services?: SessionInputDispatchServices;
  /** A context resolved by this same owner before replay-seed fitting. */
  resolvedContext?: StructuredInputProviderDispatchContext;
}>) {
  const services = input.services;
  const sessionId = services?.sessionId;
  const compositionScope = createPromptCompositionScope();
  let finalPrompt = '';
  const context = input.resolvedContext ?? await resolveSessionInputForProviderDispatch(input);
  const renderBasePrompt = (optionalContext: Parameters<typeof renderSessionInputProviderPrompt>[1] = {}) =>
    renderSessionInputProviderPrompt({ ...input, resolvedContext: context,
      sessionSystemPrompt: services?.sessionSystemPrompt,
      ...(services?.inertHappierText ? { inertHappierText: services.inertHappierText } : {}) }, optionalContext);
  const requiredPrompt = renderBasePrompt();
  finalPrompt = requiredPrompt;
  const renderPrompt = (optionalContext: Parameters<typeof renderSessionInputProviderPrompt>[1] = {},
    prepareLiveWork?: (readUsedOptionalUtf8Bytes: () => number) => string | undefined) => {
    const rendered = renderBasePrompt(optionalContext);
    const liveWork = prepareLiveWork?.(() => Buffer.byteLength(rendered, 'utf8') - Buffer.byteLength(requiredPrompt, 'utf8'));
    finalPrompt = liveWork ? `${rendered}\n\n${liveWork}` : rendered;
    return finalPrompt;
  };
  const readComposition = (observation: Readonly<{
    deliveryKind: UsagePromptComposition['deliveryKind']; observedAtMs: number; turnId: string | null;
  }>): UsagePromptComposition | null => {
    if (!sessionId) return null;
    const injected = services?.injectedPromptComponents ?? [];
    const request = services?.modelRequest;
    const selection = request?.readSelection?.() ?? request?.selection;
    const requestIdentity = request && selection ? request.scope.identifyRequest(JSON.stringify([
      finalPrompt, context.structuredInput ? normalizeStrictJsonValue(context.structuredInput) : null,
      request.startupInstructions, request.toolSelection ?? null,
    ]), selection) : undefined;
    return UsagePromptCompositionSchema.parse({ v: 1, evidenceId: randomUUID(), sessionId,
      inputId: input.localId, ...observation, boundary: 'host_pre_dispatch', coverage: 'host_only',
      components: [compositionScope.measure('dispatch-payload', finalPrompt, 'other', 'user',
        injected.length ? 'known' : 'none'), ...injected],
      nativePrefix: null, contextWindowTokens: null, ...(requestIdentity ? { requestIdentity } : {}) });
  };
  const retainComposition = async (observation: Parameters<typeof readComposition>[0]): Promise<void> => {
    if (!services?.retainPromptComposition) return;
    try {
      const composition = readComposition(observation);
      if (composition) await services.retainPromptComposition(composition);
    }
    catch { logger.debug('[Usage composition] Session detail retention unavailable'); }
  };
  // The host queues Plan continuation from the running turn's admission. Its
  // synthetic input ID has no Pending original and its requester is already resolved.
  const reusesTurnAdmission = input.mode?.providerPromptAlreadyResolved === true && !input.prompt.hostContextOnly;
  return {
    reusesTurnAdmission,
    async assertAdmission(selectedLocalIds?: readonly string[]): Promise<string | null> {
      // Context-only input has its own host admission boundary. Every durable
      // protected input must re-enter Pending after arbitrary-duration prompt
      // preparation: materialization into the local queue is custody, not a
      // grant to dispatch an input that has since been discarded.
      if (reusesTurnAdmission || input.prompt.hostContextOnly
        || (!input.prompt.discussionAddressing && !input.prompt.causalPermissionAuthority)) return null;
      const reconcile = services?.reconcileSessionInputForProviderDispatch;
      const localIds = selectedLocalIds ?? normalizePermissionModeQueuedPromptLocalIds(input.prompt);
      if (!reconcile || localIds.length === 0) throw new SessionInputDispatchAdmissionError('outcomeUnknown');
      for (const localId of localIds) {
        let status: Awaited<ReturnType<typeof reconcile>>;
        try {
          const claimedOriginal = input.prompt[claimedPendingInputOriginal]?.find(original => original.localId === localId);
          status = await reconcile({
            localId,
            ...(claimedOriginal ? { claimedOriginal } : {}),
            ...(input.prompt.discussionAddressing ? { discussionAddressing: input.prompt.discussionAddressing } : {}),
            signal: input.signal,
          });
        } catch (error) {
          if (error instanceof SessionInputDispatchAdmissionError || isAbortLikeError(error)) throw error;
          throw new SessionInputDispatchAdmissionError('outcomeUnknown', { cause: error });
        }
        if (status === 'withdrawn') return localId;
        if (status !== 'admitted') throw new SessionInputDispatchAdmissionError(status, { localId });
      }
      return null;
    },
    readComposition,
    retainComposition,
    renderPrompt,
    requiredPrompt,
    requiredProviderContextForBudget: context.structuredInput
      ? `${requiredPrompt}\n${JSON.stringify(context.structuredInput)}`
      : requiredPrompt,
    structuredInput: context.structuredInput ? normalizeStrictJsonValue(context.structuredInput) : undefined,
  };
}

export function readStructuredInputPreparationFailure(error: unknown): Readonly<{ code: string; message: string; retryable: boolean; preparationCause?: RunnerDaemonPluginServicesPreparationCauseV1 }> | null {
  if (isComposerRequesterAccountUnavailable(error)) {
    const preparationCause = readComposerPreparationCause(error);
    return { code: error.code, message: COMPOSER_REQUESTER_ACCOUNT_UNAVAILABLE.message, retryable: error.retryable,
      ...(preparationCause ? { preparationCause } : {}) };
  }
  if (error instanceof DiscussionAttachmentPreparationError) return { code: error.code, message: error.message, retryable: error.retryable };
  if (error instanceof SessionInputDispatchAdmissionError) return { code: error.code, message: error.message, retryable: error.retryable };
  if (error instanceof StructuredInputComposerAttachmentResolutionError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(error.preparationCause ? { preparationCause: error.preparationCause } : {}),
    };
  }
  if (error instanceof StructuredInputComposerReferenceUnavailableError) {
    return {
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      ...(error.preparationCause ? { preparationCause: error.preparationCause } : {}),
    };
  }
  if (error instanceof StructuredInputSessionMediaProjectionError) {
    return {
      code: error.code,
      message: error.message,
      retryable: false,
    };
  }
  if (error instanceof StructuredInputMentionResolutionError) {
    return {
      code: error.code,
      message: error.message,
      retryable: false,
    };
  }
  return null;
}
