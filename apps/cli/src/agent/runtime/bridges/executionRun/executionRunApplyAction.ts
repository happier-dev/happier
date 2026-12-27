import { randomUUID } from 'node:crypto';
import { logger } from '@/ui/logger';

import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol';
import { buildBackendTargetKeyV2, readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { refreshReviewNewRoundCostConsentV1, resolveReviewCostConsentDefaultV1, type ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';
import { readReviewProfileCostConsent } from '@/agent/executionRuns/profiles/review/costConsent';
import { ReviewFollowUpInputSchema } from '@happier-dev/protocol/reviews/reviewFollowUp';
import { ReviewNativeNewRoundInputV1Schema, resolveReviewRunContinuityV1 } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { REVIEW_NEW_ROUND_ACTION_ID_V1, isReviewRunStartActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { ReviewTriageOverlaySchema } from '@happier-dev/protocol/messages/structured/reviewFindingsV1';
import { isExecutionRunActive } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { carryActionFailureDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { readReviewEngineRunSelectionV1 } from '@happier-dev/protocol/actions/executor/review/engineRunSelection';
import { changeReviewReviewersV1, reviewReviewerIdForSelectionV1, ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';

import type { ACPMessageData, ACPProvider } from '@/api/session/sessionMessageTypes';
import {
  resolveExecutionRunIntentProfile,
  resolveExecutionRunIntentProfileFromCatalog,
  resolveExecutionRunProfileContributionDescriptor,
  resolveExecutionRunProfileSelectionForAgent,
  type ExecutionRunProfileContributionCatalog,
} from '@/agent/executionRuns/profiles/intentRegistry';
import { VoiceAgentError, type VoiceAgentManager } from '@/agent/voice/agent/VoiceAgentManager';
import { normalizeVoiceAgentTurnError } from '@/agent/voice/agent/voiceAgentTurnError';
import { resolveExecutionRunRuntimeBackendTarget } from './backendTargets';
import { buildExecutionRunProfileStartParams } from './profileStart';
import { projectExecutionRunPublicState } from './publicState';
import type {
  ExecutionRunActionParams,
  ExecutionRunActionResult,
  ExecutionRunManagerStartParams,
  ExecutionRunStartResult,
  ExecutionRunState,
} from './executionRunTypes';
import type { ExecutionRunController } from '@/agent/executionRuns/controllers/types';
import type { ReviewRunCommentService } from '@/agent/executionRuns/profiles/review/reviewComments';
import { readEffectiveReviewFindings } from '@/agent/reviews/normalize/readEffectiveReviewFindings';
import { readRetainedReviewFindings } from '@/agent/reviews/normalize/readRetainedReviewFindings';
import { projectExecutionRunError, readExecutionRunErrorCode, readExecutionRunErrorMessage } from './errors';
import { resolveRetainedExecutionRunStartOptions } from './resolveExecutionRunResumeBackendOptions';

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

type ApplyExecutionRunActionArgs = Readonly<{
  runId: string;
  params: ExecutionRunActionParams;
  runs: Map<string, ExecutionRunState>;
  controllers: ReadonlyMap<string, ExecutionRunController>;
  voiceAgentManager: VoiceAgentManager;
  startRun: (params: ExecutionRunManagerStartParams) => Promise<ExecutionRunStartResult>;
  enqueueCommittedAcp?: (
    provider: ACPProvider,
    body: ACPMessageData,
    opts: {
      localId: string;
      meta?: Record<string, unknown>;
      provenance: Readonly<{ kind: 'non_dependent'; source: 'external' }>;
    },
  ) => Promise<Readonly<{ persisted: boolean; delivered: boolean }>>;
  parentProvider: ACPProvider;
  onVoiceAgentWelcomed?: (runId: string, welcomedEpoch: number) => Promise<void> | void;
  profileCatalog?: ExecutionRunProfileContributionCatalog;
  causalPermissionAuthority?: SessionInputCausalPermissionAuthorityV1;
  effectiveCallerPermissionMode?: string;
  reviewComments?: ReviewRunCommentService;
  readPaidAutomaticWork?: () => Promise<AccountSettings['paidAutomaticWorkV1'] | undefined>;
  reviewRoundCapture?: Parameters<ReviewRunCommentService['prepareNewRound']>[1];
  reviewRoundCustody?: import('./executionRunTypes').ExecutionRunReviewRoundCustody;
  promoteRun?: (runId: string) => Promise<ExecutionRunActionResult>;
  applyReviewNarrationAction?: (actionId: 'review.walkthrough' | 'review.explain_findings', input: unknown) => Promise<ExecutionRunActionResult>;
}>;

function projectActionFailure(
  error: unknown,
  runId: string,
  fallbackCode = 'execution_run_failed',
): ExecutionRunActionResult {
  if (error instanceof VoiceAgentError) {
    if (error.code === 'VOICE_AGENT_BUSY') {
      return { ok: false, errorCode: 'execution_run_busy', error: readExecutionRunErrorMessage(error) };
    }
    if (error.code === 'VOICE_AGENT_NOT_FOUND') {
      return { ok: false, errorCode: 'execution_run_not_found', error: readExecutionRunErrorMessage(error) };
    }
  }

  const failure = projectExecutionRunError(normalizeVoiceAgentTurnError(error), { runId });
  const { runtimeIssueV1, uxDiagnostic } = failure;
  return {
    ok: false,
    errorCode: failure.code === 'execution_run_failed' ? fallbackCode : failure.code,
    error: failure.message,
    ...(runtimeIssueV1 || uxDiagnostic ? {
      details: { ...(runtimeIssueV1 ? { runtimeIssueV1 } : {}), ...(uxDiagnostic ? { uxDiagnostic } : {}) },
    } : {}),
  };
}

/** What a Review Run keeps when another Agent or model reads its next round: everything but the engine it ran on. */
function readRetainedReviewLaunch(retained: ReturnType<typeof resolveRetainedExecutionRunStartOptions>) {
  const { runnerAgentTarget: _runner, modelId: _modelId, modelSelection: _model, modelSelectionSource: _source, teamCredentialModel: _team,
    sessionConfigOptionOverrides: _options, connectedServices: _connections, secretReferenceOverlay: _secrets, acpSessionModeId: _mode,
    runtimeDescriptorV1: _descriptor, allowedTools: _allowed, unlistedTools: _unlisted, profileId: _profile, profileSourceCustody: _custody,
    ...launch } = retained;
  return launch;
}

export async function applyExecutionRunAction(args: ApplyExecutionRunActionArgs): Promise<ExecutionRunActionResult> {
  try {
    return await dispatchExecutionRunAction(args);
  } catch (error) {
    return projectActionFailure(error, args.runId);
  }
}

async function dispatchExecutionRunAction(args: ApplyExecutionRunActionArgs): Promise<ExecutionRunActionResult> {
  const run = args.runs.get(args.runId);
  if (args.params.actionId === 'review.triage') {
    // A finding's decision lives only in its ReviewComment; the run's result is not rewritten.
    if (!ReviewTriageOverlaySchema.safeParse(args.params.input ?? {}).success) {
      return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid triage overlay' };
    }
    if (!args.reviewComments) return { ok: false, errorCode: 'review_comment_persistence_unavailable', error: 'ReviewComment persistence is unavailable' };
    const retainedPayload = run ? readRetainedReviewFindings(run) : null;
    return await args.reviewComments.triage(args.runId, args.params.input, retainedPayload?.findings);
  }
  if (!run) return { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' };

  if (args.params.actionId === 'review.walkthrough' || args.params.actionId === 'review.explain_findings') {
    return args.applyReviewNarrationAction
      ? await args.applyReviewNarrationAction(args.params.actionId, args.params.input)
      : { ok: false, errorCode: 'execution_run_host_action_unavailable', error: 'Review narration host services are unavailable' };
  }

  if (run.intent === 'review' && isReviewRunStartActionIdV1(args.params.actionId)) {
    // This stays runtime-owned because follow-up orchestration needs the live run and
    // startRun/retention plumbing, not just a pure profile transform.
    const current = projectExecutionRunPublicState(run, args.controllers.get(args.runId) ?? null);
    if (isExecutionRunActive(current) || current.lifecycle?.state === 'recovering') {
      return { ok: false, errorCode: 'execution_run_busy', error: 'The review is still running or retiring' };
    }
    const newRound = args.params.actionId === REVIEW_NEW_ROUND_ACTION_ID_V1
      ? ReviewNativeNewRoundInputV1Schema.safeParse(args.params.input ?? {}) : null;
    if (newRound && !newRound.success) {
      return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid new-round input' };
    }
    const continuity = resolveReviewRunContinuityV1(current, newRound?.success
      // Another Agent or model never continues what the previous one held.
      ? { kind: 'new_round', fresh: newRound.data.fresh || newRound.data.reviewer !== undefined } : { kind: 'follow_up' });
    if (!continuity.ok) return continuity;
    const continueRetained = continuity.continuity === 'continues' && !continuity.savedWork;
    const retainedStartContext = {
      ...(run.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: run.requesterWorkAttributionV1 } : {}),
      ...(run.admittedAccountId !== undefined ? { admittedAccountId: run.admittedAccountId } : {}),
      ...(run.admittedWithoutAccount ? { admittedWithoutAccount: run.admittedWithoutAccount } : {}),
      // Follow-up turns consume the live admission of the Run they continue.
      ...(run.installedReviewCustody ? { installedReviewCustody: run.installedReviewCustody } : {}),
      ...(run.requesterReviewPorts ? { requesterReviewPorts: run.requesterReviewPorts } : {}),
      ...(run.roleId ? { roleId: run.roleId } : {}),
    };

    if (newRound?.success) {
      const { reviewer } = newRound.data;
      const selection = reviewer && readReviewEngineRunSelectionV1(reviewer.engineId, reviewer);
      const changedTarget = selection && resolveExecutionRunRuntimeBackendTarget(selection.backendTarget);
      const changedSelection = selection && changedTarget ? { ...selection, backendTarget: changedTarget } : undefined;
      if (reviewer && !changedSelection) return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid reviewer' };
      let paidSelection: ReviewEngineListItem | undefined;
      try {
        // The changed reviewer brings its own answer to what it costs.
        const selected = args.profileCatalog && !reviewer ? resolveExecutionRunProfileSelectionForAgent(args.profileCatalog, {
          intent: 'review', agentId: run.backendId, profileId: run.profileId, profileSourceCustody: run.profileSourceCustody,
        }) : null;
        const profile = selected && args.profileCatalog ? resolveExecutionRunProfileContributionDescriptor(args.profileCatalog, selected.profileId) : null;
        const costConsent = readReviewProfileCostConsent(profile);
        if (costConsent) paidSelection = {
          engineId: run.backendId, value: buildBackendTargetKeyV2(readBackendTargetRefV2(run.backendTarget)),
          label: profile ? resolvePluginLocalizedStringV2Text(profile.title) : run.backendId, enabled: true,
          capabilities: { structuredNarration: false }, costConsent, ...(selected ? { profileId: selected.profileId } : {}),
        };
      } catch (error) {
        return projectActionFailure(error, args.runId, 'invalid_input');
      }
      if (!args.reviewComments) return { ok: false, errorCode: 'review_record_unavailable', error: 'Review records are unavailable' };
      const consent = newRound.data.costConsent ?? (paidSelection
        ? resolveReviewCostConsentDefaultV1(undefined, await args.readPaidAutomaticWork?.()) : undefined);
      const changedInput = reviewer && { ...changeReviewReviewersV1(ReviewStartInputSchema.parse(run.intentInput),
        { [reviewReviewerIdForSelectionV1(0)]: reviewer }),
        engineId: reviewer.engineId, engines: { [reviewer.engineId]: reviewer.options ?? {} } };
      const round = { ...run, ...(changedInput ? { intentInput: changedInput } : {}), requesterReviewPorts: undefined, ...args.reviewRoundCustody };
      let preparedReview: Awaited<ReturnType<ReviewRunCommentService['prepareNewRound']>>;
      try { preparedReview = await args.reviewComments.prepareNewRound(round, args.reviewRoundCapture, newRound.data.scope); }
      catch (error) {
        return readActionFailureEnvelope(error) ?? projectActionFailure(error, args.runId, 'action_failed');
      }
      const { reviewInput, linkRun, ...prepared } = preparedReview;
      let started: ExecutionRunStartResult;
      try {
        const { reviewRetryFromRunId: _previousRetry, savedReviewDocument: _savedReviewDocument, ...roundInput } = paidSelection
          ? refreshReviewNewRoundCostConsentV1(reviewInput, paidSelection, consent)
          : readRecord(round.intentInput);
        const retained = resolveRetainedExecutionRunStartOptions(run);
        const retainedStart = changedSelection ? readRetainedReviewLaunch(retained) : retained;
        const previousInput = run.intentInput && typeof run.intentInput === 'object' ? run.intentInput : {};
        const previousRoundContext = {
          reviewRound: 'reviewRound' in previousInput ? previousInput.reviewRound : null,
          reviewFindings: newRound.data.fresh ? null : readRetainedReviewFindings(run),
        };
        started = await args.startRun({ ...retainedStart, ...retainedStartContext,
          requesterWorkAttributionV1: round.requesterWorkAttributionV1,
          admittedAccountId: round.admittedAccountId,
          admittedWithoutAccount: round.admittedWithoutAccount,
          installedReviewCustody: round.installedReviewCustody,
          requesterReviewPorts: round.requesterReviewPorts,
          sessionId: run.sessionId, intent: 'review', backendTarget: run.backendTarget,
          ...changedSelection,
          ...(reviewer?.profileId ? { profileId: reviewer.profileId, profileSourceCustody: reviewer.profileSourceCustody } : {}),
          instructions: run.instructions,
          ...(newRound.data.scope === 'new_commits' && prepared.scmReviewScope
            ? { preparedReviewScmScope: prepared.scmReviewScope } : {}),
          intentInput: { ...roundInput,
            ...prepared, previousRoundContext, reviewRoundSettlement: 'execution',
            ...(continuity.savedWork ? { reviewRetryFromRunId: run.runId } : {}) },
          ...(run.runtimeSettings?.accountSettings ? { accountSettings: run.runtimeSettings.accountSettings } : {}),
          ...(run.display ? { display: run.display } : {}),
          permissionMode: args.effectiveCallerPermissionMode ?? run.permissionMode,
          approvalProfileId: run.approvalProfileId ?? null,
          approvalProfileTeamOrGroupDerived: run.approvalProfileTeamOrGroupDerived === true,
          ...(args.causalPermissionAuthority ? { causalPermissionAuthority: args.causalPermissionAuthority } : {}),
          retentionPolicy: run.retentionPolicy, runClass: run.runClass, ioMode: run.ioMode,
          ...(continueRetained ? (run.resumeHandle ? { resumeHandle: run.resumeHandle } : {}) : { resumeHandle: null }),
          parentRunId: run.runId,
        });
      } catch (error) {
        try { await args.reviewComments.failUnstartedRound(prepared.reviewRound, round,
          { errorCode: readExecutionRunErrorCode(error) ?? 'action_failed', error: readExecutionRunErrorMessage(error) }); }
        catch (cleanupError) {
          logger.debug('[execution-run] Failed to settle an unstarted review round', {
            errorCode: readExecutionRunErrorCode(cleanupError) ?? 'action_failed',
          });
        }
        return projectActionFailure(error, args.runId, 'action_failed');
      }
      try { await linkRun?.(started.runId); }
      catch (error) {
        logger.debug('[execution-run] Failed to link the admitted review round', {
          errorCode: readExecutionRunErrorCode(error) ?? 'action_failed',
        });
      }
      return { ok: true, result: { ...started, reviewRound: prepared.reviewRound,
        ...(prepared.comparisonId ? { comparisonId: prepared.comparisonId } : {}) } };
    }

    const parsed = ReviewFollowUpInputSchema.safeParse(args.params.input ?? {});
    if (!parsed.success) {
      return { ok: false, errorCode: 'execution_run_invalid_action_input', error: 'Invalid follow-up input' };
    }

    const existingPayload = readEffectiveReviewFindings(run, args.runs);
    if (!existingPayload) {
      return { ok: false, errorCode: 'execution_run_action_not_supported', error: 'Not a review run' };
    }

    const threadId = parsed.data.threadId ?? `review_thread_${randomUUID()}`;
    let started: ExecutionRunStartResult;
    try { started = await args.startRun({ ...retainedStartContext,
      sessionId: run.sessionId,
      intent: 'review',
      backendTarget: run.backendTarget,
      ...(run.runtimeSettings?.accountSettings ? { accountSettings: run.runtimeSettings.accountSettings } : {}),
      instructions: run.instructions,
      intentInput: {
        kind: 'review_follow_up.v1',
        parentRunRef: existingPayload.runRef,
        threadId,
        findingIds: parsed.data.findingIds,
        ...(parsed.data.replyToQuestionId ? { replyToQuestionId: parsed.data.replyToQuestionId } : {}),
        messageMarkdown: parsed.data.messageMarkdown,
        summary: existingPayload.summary,
        overviewMarkdown: existingPayload.overviewMarkdown,
        findings: existingPayload.findings,
        questions: existingPayload.questions,
        assumptions: existingPayload.assumptions,
      },
      ...(run.display ? { display: run.display } : {}),
      permissionMode: args.effectiveCallerPermissionMode ?? run.permissionMode,
      approvalProfileId: run.approvalProfileId ?? null,
      approvalProfileTeamOrGroupDerived: run.approvalProfileTeamOrGroupDerived === true,
      ...(args.causalPermissionAuthority
        ? { causalPermissionAuthority: args.causalPermissionAuthority }
        : {}),
      retentionPolicy: 'resumable',
      runClass: 'bounded',
      ioMode: 'streaming',
      resumeHandle: run.resumeHandle,
      ...(run.profileId ? { profileId: run.profileId } : {}),
      parentRunId: run.runId,
    }); } catch (error) {
      if (readExecutionRunErrorCode(error) !== 'execution_run_busy') throw error;
      return { ok: false, errorCode: 'execution_run_busy', error: 'The reviewer is processing another input' };
    }

    return { ok: true, result: { threadId, ...started } };
  }

  if (run.intent === 'voice_agent') {
    // Voice commit/welcome remain runtime-owned orchestration because they require the live
    // VoiceAgentManager and controller identity. The profile controls visibility; the runtime
    // owns the imperative side effects.
    const actionId = String(args.params.actionId ?? '').trim();
    if (actionId === 'voice_agent.commit') {
      const ctrl = args.controllers.get(args.runId);
      if (!ctrl || ctrl.kind !== 'voice_agent') {
        return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
      }
      const maxChars = (() => {
        const v: any = args.params.input ?? null;
        const raw = Number(v?.maxChars ?? 0);
        return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : undefined;
      })();
      const committed = await args.voiceAgentManager.commit({
        voiceAgentId: ctrl.voiceAgentId,
        ...(maxChars ? { maxChars } : {}),
        ...(args.causalPermissionAuthority
          ? { causalPermissionAuthority: args.causalPermissionAuthority }
          : {}),
      });
      const updatedResumeHandle = run.retentionPolicy === 'resumable' ? args.voiceAgentManager.getResumeHandle(ctrl.voiceAgentId) : null;
      if (updatedResumeHandle && run.retentionPolicy === 'resumable') {
        const latest = args.runs.get(args.runId) ?? null;
        if (latest && latest.status === 'running') {
          args.runs.set(args.runId, { ...latest, resumeHandle: updatedResumeHandle });
        }
      }
      return { ok: true, result: { commitText: committed.commitText } };
    }
    if (actionId === 'voice_agent.welcome') {
      const ctrl = args.controllers.get(args.runId);
      if (!ctrl || ctrl.kind !== 'voice_agent') {
        return { ok: false, errorCode: 'execution_run_not_allowed', error: 'Not running' };
      }
      const welcomeText = (() => {
        const input = args.params.input;
        const raw: unknown = input && typeof input === 'object' ? Reflect.get(input, 'welcomeText') : undefined;
        return typeof raw === 'string' ? raw : undefined;
      })();
      const welcomed = await args.voiceAgentManager.welcome({
        voiceAgentId: ctrl.voiceAgentId,
        ...(welcomeText !== undefined ? { welcomeText } : {}),
        ...(args.causalPermissionAuthority
          ? { causalPermissionAuthority: args.causalPermissionAuthority }
          : {}),
      });
      await args.onVoiceAgentWelcomed?.(args.runId, ctrl.transcript.epoch);
      return { ok: true, result: { assistantText: welcomed.assistantText,
        ...(welcomed.preparedInstructionsFor ? { preparedInstructionsFor: welcomed.preparedInstructionsFor } : {}) } };
    }
  }

  const profile = args.profileCatalog
    ? resolveExecutionRunIntentProfileFromCatalog(
        args.profileCatalog,
        run.intent,
        run.profileId,
        run.profileSourceCustody,
      )
    : resolveExecutionRunIntentProfile(run.intent);
  const availableActionIds = profile.listAvailableActionIds?.({
    start: buildExecutionRunProfileStartParams(run),
    structuredMeta: run.structuredMeta ?? null,
    controllerKind: args.controllers.get(args.runId)?.kind ?? null,
  }) ?? [];
  if (!availableActionIds.includes(args.params.actionId)) {
    return { ok: false, errorCode: 'execution_run_action_not_supported', error: 'Action is not available for this run' };
  }
  if (!profile.applyAction) {
    return { ok: false, errorCode: 'execution_run_action_not_supported', error: 'Unsupported action' };
  }

  const acted = profile.applyAction({
    start: buildExecutionRunProfileStartParams(run),
    actionId: args.params.actionId,
    input: args.params.input,
    structuredMeta: run.structuredMeta ?? null,
    caller: args.params.caller,
  });

  if (!acted.ok) {
    return carryActionFailureDiagnostic(
      readActionFailureEnvelope(acted) ?? { ok: false, errorCode: acted.errorCode, error: acted.error },
      acted,
    );
  }

  if (acted.promoteRun) {
    return args.promoteRun
      ? await args.promoteRun(args.runId)
      : { ok: false, errorCode: 'execution_run_host_action_unavailable', error: 'Run promotion is unavailable' };
  }

  args.runs.set(args.runId, {
    ...run,
    ...(acted.updatedStructuredMeta ? { structuredMeta: acted.updatedStructuredMeta } : {}),
    ...(typeof acted.updatedToolResultOutput !== 'undefined' ? { latestToolResult: acted.updatedToolResultOutput } : {}),
  });

  const toolResultBody: ACPMessageData = {
    type: 'tool-result',
    callId: run.callId,
    output: acted.updatedToolResultOutput ?? { ok: true, actionId: args.params.actionId },
    id: randomUUID(),
  };

  if (!args.enqueueCommittedAcp) {
    return {
      ok: false,
      errorCode: 'execution_run_transcript_custody_unavailable',
      error: 'Durable execution-run transcript custody is unavailable',
    };
  }
  try {
    const admission = await args.enqueueCommittedAcp(args.parentProvider, toolResultBody, {
      localId: randomUUID(),
      ...(acted.updatedToolResultMeta ? { meta: acted.updatedToolResultMeta } : {}),
      provenance: { kind: 'non_dependent', source: 'external' },
    });
    if (!admission.persisted) {
      return {
        ok: false,
        errorCode: 'execution_run_transcript_custody_unavailable',
        error: 'Durable execution-run transcript custody is unavailable',
      };
    }
  } catch {
    return {
      ok: false,
      errorCode: 'execution_run_transcript_custody_unavailable',
      error: 'Durable execution-run transcript custody is unavailable',
    };
  }

  return { ok: true, updatedToolResult: acted.updatedToolResultOutput ?? { ok: true } };
}
