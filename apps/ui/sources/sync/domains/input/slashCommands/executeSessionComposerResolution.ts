import type { BackendTargetRefV2Input } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createActionExecuteFailureError, type ActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { SIDE_QUESTION_START_ACTION_ID, type ActionId } from '@happier-dev/protocol/actions/actionIds';

import { openSessionSideQuestionFromComposer, startSessionSideQuestion } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionActions';
import type { SessionSideQuestionPresentation } from '@/sync/domains/session/subagents/sideQuestions/sessionSideQuestionUiState';

import type { SessionComposerSendResolution } from './resolveSessionComposerSend';
import type { ExecutionRunLauncherDraftSeed } from '@/components/sessions/runs/launcher/prepareExecutionRunLauncherDraft';
import { reviewQaStartSeed } from '@/components/reviews/reviewQaStartSeed';

import { buildExecutionRunActionDraftInputForUi } from '@/sync/domains/actions/buildExecutionRunActionDraftInputForUi';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { resolveSessionGoalFailurePresentation } from '@/sync/ops/sessionGoalOperationFailure';
import type { SessionGoalMutationRequest } from '@/sync/ops/sessionGoals';
import { t } from '@/text';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type SessionComposerActionExecutor = Readonly<{
  execute: (actionId: ActionId, input: unknown, ctx?: ActionExecutorContext) => Promise<ActionExecuteResult>;
}>;

export type SessionGoalOperationResult =
  | { ok: true }
  | { ok: false; error: string; errorCode?: string };

type SetSessionGoal = (
  sessionId: string,
  request: Pick<SessionGoalMutationRequest, 'objective' | 'status' | 'resumeInactiveWithInitialGoal'>,
) => Promise<SessionGoalOperationResult>;

type ClearSessionGoal = (sessionId: string) => Promise<SessionGoalOperationResult>;

type SessionComposerTextSnapshot = Readonly<{
  sessionId: string;
  accountScope?: ServerAccountScope | null;
  text: string;
}>;

function showGoalOperationFailure(
  result: SessionGoalOperationResult,
  modalAlert: (title: string, message: string) => void,
  options?: Readonly<{ statusOnly?: boolean }>,
): void {
  if (result.ok) return;
  const presentation = resolveSessionGoalFailurePresentation(result, options);
  modalAlert(presentation.title, presentation.message);
}

function restorePreviousComposerSnapshot(
  args: Readonly<{
    sessionId: string;
    previousMessage?: string | null;
    setMessage: (text: string) => void;
    restoreDraft?: (text: string) => void;
    restoreComposerSnapshotIfCurrentValueMatches?: (
      snapshot: SessionComposerTextSnapshot,
      expectedCurrentValue: string,
    ) => boolean;
    restoreComposerSnapshot?: (snapshot: SessionComposerTextSnapshot) => void;
  }>,
  previousMessageOverride?: string | null,
): void {
  const previousMessage = previousMessageOverride ?? args.previousMessage ?? null;
  if (!previousMessage) return;
  if (args.restoreComposerSnapshotIfCurrentValueMatches) {
    args.restoreComposerSnapshotIfCurrentValueMatches({
      sessionId: args.sessionId,
      text: previousMessage,
    }, '');
    return;
  }
  if (args.restoreComposerSnapshot) {
    args.restoreComposerSnapshot({
      sessionId: args.sessionId,
      text: previousMessage,
    });
    return;
  }
  args.setMessage(previousMessage);
  args.restoreDraft?.(previousMessage);
}

function clearAcceptedComposer(args: Readonly<{
  setMessage: (text: string) => void;
  clearDraft: () => void;
  clearTransientInputState?: () => void;
  clearSemanticDraftValues?: () => void;
}>): void {
  args.setMessage('');
  args.clearDraft();
  args.clearSemanticDraftValues?.();
  args.clearTransientInputState?.();
}

export async function executeSessionComposerResolution(args: Readonly<{
  resolved: SessionComposerSendResolution;
  sessionId: string;
  accountLifetime?: ServerAccountScopeLifetime | null;
  accountScope?: ServerAccountScope | null;
  agentId: string;
  backendTarget?: BackendTargetRefV2Input | null;
  permissionMode: string | null;
  actionExecutor: SessionComposerActionExecutor;
  previousMessage?: string | null;
  isSideQuestionRunning?: (runId: string) => boolean;
  sideQuestionAskEdit?: Readonly<{ current: SessionSideQuestionPresentation | null }>;

  setMessage: (text: string) => void;
  clearDraft: () => void;
  clearTransientInputState?: () => void;
  clearSemanticDraftValues?: () => void;
  restoreDraft?: (text: string) => void;
  restoreComposerSnapshotIfCurrentValueMatches?: (
    snapshot: SessionComposerTextSnapshot,
    expectedCurrentValue: string,
  ) => boolean;
  restoreComposerSnapshot?: (snapshot: SessionComposerTextSnapshot) => void;
  trackMessageSent: () => void;
  navigateToRuns: () => void;
  openExecutionRunDraft?: (seed: ExecutionRunLauncherDraftSeed) => void;
  openGoalControls?: () => void;
  setSessionGoal?: SetSessionGoal;
  clearSessionGoal?: ClearSessionGoal;
  throwOnActionRefusal?: boolean;
  modalAlert: (title: string, message: string) => void;
}>): Promise<boolean> {
  const accountScope = args.accountLifetime
    ? (args.accountLifetime.isCurrent() ? args.accountLifetime.scope : null)
    : args.accountScope ?? null;
  const isAccountCurrent = () => args.accountLifetime
    ? args.accountLifetime.isCurrent()
    : accountScope !== null;
  const ctx: ActionExecutorContext = {
    defaultSessionId: args.sessionId,
    surface: 'ui',
    placement: 'slash_command',
    ...(accountScope ? {
      serverId: accountScope.serverId,
      expectedAccountId: accountScope.accountId,
    } : {}),
  };

  const throwActionRefusal = (result: ActionExecuteFailure, message: string): never => {
    throw Object.assign(createActionExecuteFailureError(result), { message });
  };
  const reportActionRefusal = (result: ActionExecuteResult, title: string, message: string): void => {
    if (args.throwOnActionRefusal && !result.ok) throwActionRefusal(result, message);
    args.modalAlert(title, message);
  };

  if (args.resolved.kind === 'goal') {
    if (args.resolved.command === 'open' || args.resolved.command === 'status') {
      clearAcceptedComposer(args);
      if (args.openGoalControls) {
        args.openGoalControls();
      } else {
        args.modalAlert(t('session.workState.unsupportedTitle'), t('session.workState.unsupportedMessage'));
      }
      return true;
    }

    if (args.resolved.command === 'set') {
      if (!args.setSessionGoal) {
        args.modalAlert(t('session.workState.unsupportedTitle'), t('session.workState.unsupportedMessage'));
        return true;
      }
      args.setMessage('');
      args.clearDraft();
      const result = await args.setSessionGoal(args.sessionId, { objective: args.resolved.objective, resumeInactiveWithInitialGoal: false });
      if (!result.ok) {
        restorePreviousComposerSnapshot(args);
        showGoalOperationFailure(result, args.modalAlert);
        return true;
      }
      args.clearSemanticDraftValues?.();
      args.clearTransientInputState?.();
      return true;
    }

    if (args.resolved.command === 'pause' || args.resolved.command === 'resume' || args.resolved.command === 'complete') {
      if (!args.setSessionGoal) {
        args.modalAlert(t('session.workState.unsupportedTitle'), t('session.workState.unsupportedMessage'));
        return true;
      }
      args.setMessage('');
      args.clearDraft();
      const result = await args.setSessionGoal(args.sessionId, {
        status: args.resolved.command === 'pause'
          ? 'paused'
          : args.resolved.command === 'complete'
            ? 'complete'
            : 'active',
      });
      if (!result.ok) {
        restorePreviousComposerSnapshot(args);
        showGoalOperationFailure(result, args.modalAlert, { statusOnly: true });
      } else {
        args.clearSemanticDraftValues?.();
        args.clearTransientInputState?.();
      }
      return true;
    }

    if (args.resolved.command === 'clear') {
      if (!args.clearSessionGoal) {
        args.modalAlert(t('session.workState.unsupportedTitle'), t('session.workState.unsupportedMessage'));
        return true;
      }
      args.setMessage('');
      args.clearDraft();
      const result = await args.clearSessionGoal(args.sessionId);
      if (!result.ok) {
        restorePreviousComposerSnapshot(args);
        showGoalOperationFailure(result, args.modalAlert);
      } else {
        args.clearSemanticDraftValues?.();
        args.clearTransientInputState?.();
      }
      return true;
    }
  }

  if (args.resolved.kind !== 'action') return false;

  const actionId = args.resolved.actionId;
  const rest = args.resolved.rest;

  if (actionId === SIDE_QUESTION_START_ACTION_ID) {
    if (!accountScope) return true;
    const target = { scope: accountScope, sessionId: args.sessionId };
    const question = rest.trim();
    if (!question) {
      clearAcceptedComposer(args);
      openSessionSideQuestionFromComposer(target, args.sideQuestionAskEdit
        ? { isCurrent: isAccountCurrent, editedAsk: args.sideQuestionAskEdit }
        : undefined);
      return true;
    }

    args.setMessage('');
    args.clearDraft();
    const outcome = await startSessionSideQuestion(target, question, args.actionExecutor, {
      context: ctx,
      isCurrent: isAccountCurrent,
      isRunRunning: args.isSideQuestionRunning,
    });
    if (outcome.kind === 'retired' || !isAccountCurrent()) return true;
    if (outcome.kind === 'refused') {
      if (args.throwOnActionRefusal) {
        const message = resolveActionExecutionFailureMessage(outcome.failure, t('common.error'));
        throwActionRefusal(outcome.failure, message ?? t('common.error'));
      }
      restorePreviousComposerSnapshot(args);
      return true;
    }

    args.clearSemanticDraftValues?.();
    args.clearTransientInputState?.();
    if (outcome.stopPrevious) {
      const stopped = await outcome.stopPrevious;
      if (isAccountCurrent()) {
        const error = resolveActionExecutionFailureMessage(stopped, t('common.error'));
        if (error) args.modalAlert(t('common.error'), error);
      }
    }
    return true;
  }

  if (actionId === 'session.fork') {
    args.setMessage('');
    args.clearDraft();
    const result = await args.actionExecutor.execute('session.fork', { sessionId: args.sessionId }, ctx);
    const error = resolveActionExecutionFailureMessage(result, t('common.error'));
    if (error) {
      restorePreviousComposerSnapshot(args);
      reportActionRefusal(result, t('common.error'), error);
      return true;
    }
    args.clearSemanticDraftValues?.();
    args.clearTransientInputState?.();
    return true;
  }

  if (actionId === 'ui.voice_global.reset') {
    const previousMessage = args.previousMessage ?? null;
    args.setMessage('');
    args.clearDraft();
    const reset = await args.actionExecutor.execute('ui.voice_global.reset', {}, ctx);
    const resetError = resolveActionExecutionFailureMessage(reset, 'Failed to reset voice');
    if (resetError) {
      restorePreviousComposerSnapshot(args, previousMessage);
      reportActionRefusal(reset, 'Error', resetError);
      return true;
    }
    args.clearSemanticDraftValues?.();
    args.clearTransientInputState?.();
    return true;
  }

  if (actionId === 'execution.run.list') {
    clearAcceptedComposer(args);
    args.navigateToRuns();
    return true;
  }

  if (actionId === 'ui.pet.choose') {
    const result = await args.actionExecutor.execute('ui.pet.choose', {}, ctx);
    const error = resolveActionExecutionFailureMessage(result, t('common.error'));
    if (error) { reportActionRefusal(result, t('common.error'), error); return true; }
    clearAcceptedComposer(args);
    return true;
  }

  if (actionId === 'review.start') {
    const instructions = rest.trim();
    const qa = args.resolved.reviewMode === 'qa';
    if (qa || instructions.length === 0) {
      if (!accountScope || !isAccountCurrent() || !args.openExecutionRunDraft) return false;
      if (qa) {
        const seed = reviewQaStartSeed({ scope: accountScope, sessionId: args.sessionId, instructions });
        args.openExecutionRunDraft(seed.sessionId === null ? seed : { ...seed, appendInstructions: true });
      } else {
        args.openExecutionRunDraft({ scope: accountScope, sessionId: args.sessionId, actionId: 'review.start' });
      }
      // The launcher shares the Session draft; consume only the parent composer's command.
      args.setMessage('');
      return true;
    }

    const previousMessage = args.previousMessage ?? null;
    args.setMessage('');
    args.clearDraft();
    const input = buildExecutionRunActionDraftInputForUi({
      actionId: 'review.start' as any,
      sessionId: args.sessionId,
      defaultBackendTarget: args.backendTarget ?? null,
      defaultBackendId: args.agentId,
      instructions,
    });
    if (!Array.isArray(input.reviewers) || input.reviewers.length === 0) {
      input.reviewers = [{ kind: 'engine', engineId: args.agentId }];
    }

    const started = await args.actionExecutor.execute(
      'review.start',
      input,
      ctx,
    );

    const startError = resolveActionExecutionFailureMessage(started, 'Failed to start execution run');
    if (startError) {
      restorePreviousComposerSnapshot(args, previousMessage);
      reportActionRefusal(started, 'Error', startError);
      return true;
    }
    args.clearSemanticDraftValues?.();
    args.clearTransientInputState?.();
    args.trackMessageSent();
    return true;
  }

  if (actionId === 'subagents.plan.start' || actionId === 'subagents.delegate.start' || actionId === 'voice_agent.start') {
    const instructions = rest.trim();
    // The Run form has plan/delegate intents only; a bare /h.voice reaches the Action, whose
    // admission names the missing instructions.
    if (instructions.length === 0 && actionId !== 'voice_agent.start') {
      if (!accountScope || !isAccountCurrent() || !args.openExecutionRunDraft) return false;
      clearAcceptedComposer(args);
      args.openExecutionRunDraft?.({ scope: accountScope, sessionId: args.sessionId, actionId });
      return true;
    }

    const previousMessage = args.previousMessage ?? null;
    args.setMessage('');
    args.clearDraft();

    const started = await args.actionExecutor.execute(
      actionId,
      buildExecutionRunActionDraftInputForUi({
        actionId,
        sessionId: args.sessionId,
        defaultBackendTarget: args.backendTarget ?? null,
        defaultBackendId: args.agentId,
        instructions,
      }),
      ctx,
    );

    const startError = resolveActionExecutionFailureMessage(started, 'Failed to start execution run');
    if (startError) {
      restorePreviousComposerSnapshot(args, previousMessage);
      reportActionRefusal(started, 'Error', startError);
      return true;
    }
    args.clearSemanticDraftValues?.();
    args.clearTransientInputState?.();
    args.trackMessageSent();
    return true;
  }

  return false;
}
