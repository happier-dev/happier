import * as React from 'react';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MachineSetupFailureDetailsV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import {
  MachineAdminAccessMutationResultV1Schema,
  type MachineAdminAccessV1,
  type MachinePreauthorizationIssueV1,
} from '@happier-dev/protocol/machines/adminAccessV1';

import type { ActionApprovalContinuation } from '@/components/approvals/actionApprovalContinuation';
import { t } from '@/text';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import {
  createFrontDoorActionExecute,
  type FrontDoorActionExecute,
} from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import { adminAccessEqual, buildAdminAccessSetInput } from './adminPower';
import { useScopedActionRun } from './useScopedActionRun';

/**
 * Saving a new administrator access choice: one `machines.setup.adminAccess.set` with the policy the person saw as
 * its expectation, so a change made elsewhere comes back as a conflict instead of being overwritten. The person's
 * Save is the answer: it asks again only when they set this Action to Ask first. The saved policy then arrives
 * through the pushed metadata.
 */
export type MachineAdminAccessSave =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'saving'; checkingAsk: boolean; approval: ActionApprovalContinuation | null }>
  /** A saved Preauthorized the Machine's sudo still refuses carries the Machine's typed issue for the section. */
  | Readonly<{ kind: 'saved'; preauthorizationIssue?: MachinePreauthorizationIssueV1 }>
  | Readonly<{ kind: 'conflict' }>
  | Readonly<{ kind: 'askNeedsConsole'; command?: string }>
  | Readonly<{ kind: 'withdrawalNeedsConsole'; path?: string }>
  | Readonly<{ kind: 'failed'; code: string; message?: string }>;

const defaultExecute = createFrontDoorActionExecute();

export function useMachineAdminAccessSave(
  input: Readonly<{
    serverId: string;
    machineId: string;
    /** The Action front door; tests pass one built over the real executor with only the Machine RPC substituted. */
    execute?: FrontDoorActionExecute;
  }>,
) {
  const execute = input.execute ?? defaultExecute;
  const { lifetime, run, abort, inFlight } = useScopedActionRun(input.serverId);
  const [save, setSave] = React.useState<MachineAdminAccessSave>({
    kind: 'idle',
  });

  React.useEffect(
    () => () => {
      abort();
      setSave({ kind: 'idle' });
    },
    [input.serverId, input.machineId, lifetime, abort],
  );

  const submit = React.useCallback(
    async (
      saved: MachineAdminAccessV1,
      next: MachineAdminAccessV1,
      metadataVersion: number,
    ) => {
      if (inFlight()) return;
      const actionInput = buildAdminAccessSetInput({
        serverId: input.serverId,
        machineId: input.machineId,
        metadataVersion,
        saved,
        next,
      });
      const checkingAsk = saved.mode === 'ask' && adminAccessEqual(saved, next);
      setSave({ kind: 'saving', checkingAsk, approval: null });
      const result = await run(
        'machines.setup.adminAccess.set',
        actionInput,
        (signal, bound) =>
          execute('machines.setup.adminAccess.set', actionInput, {
            surface: 'ui',
            // Answers the default question only; a saved Ask first still asks.
            presentUserConfirmation: { actionId: 'machines.setup.adminAccess.set' },
            serverId: input.serverId,
            expectedAccountId: bound.scope.accountId,
            signal,
          }),
        (approval) => setSave({ kind: 'saving', checkingAsk, approval }),
      );
      if (!result) return;
      const settled = settleAdminAccessSave(result, next.mode);
      setSave(checkingAsk && settled.kind === 'saved' ? { kind: 'idle' } : settled);
    },
    [execute, inFlight, input.machineId, input.serverId, run],
  );

  const reset = React.useCallback(() => {
    abort();
    setSave({ kind: 'idle' });
  }, [abort]);

  return { save, submit, reset };
}

export function settleAdminAccessSave(result: ActionExecuteResult, requestedMode?: MachineAdminAccessV1['mode']): MachineAdminAccessSave {
  if (!result.ok) {
    const parsed = MachineSetupFailureDetailsV1Schema.safeParse(result.details);
    const failure = parsed.success ? parsed.data.failure : undefined;
    if (failure?.kind === 'native_check_unavailable' && failure.requiredFact === 'managedAskSudoersInstallation')
      return { kind: 'askNeedsConsole', command: failure.remedy };
    if (requestedMode === 'ask' && result.errorCode === 'not_preauthorized')
      return { kind: 'askNeedsConsole' };
    // Declining the confirmation is the person's choice, not a failure to show.
    return result.errorCode === 'approval_canceled' ||
      result.errorCode === 'approval_declined'
      ? { kind: 'idle' }
      : { kind: 'failed', code: result.errorCode,
          message: resolveActionExecutionFailureMessage(result, '') || undefined };
  }
  const parsed = MachineAdminAccessMutationResultV1Schema.safeParse(
    result.result,
  );
  if (!parsed.success) return { kind: 'failed', code: 'action_invalid_output' };
  const answer = parsed.data;
  const effect = 'effect' in answer ? answer.effect : undefined;
  // Preauthorized is saved; the Machine's sudo refusing it is the issue the section explains, not a failed save.
  const issue = 'preauthorizationIssue' in answer && answer.policy.mode === 'preauthorized'
    ? answer.preauthorizationIssue : undefined;
  if (issue && (effect === undefined || (effect.outcome === 'not_applied' && effect.reasonCode === 'not_preauthorized')))
    return { kind: 'saved', preauthorizationIssue: issue };
  if (effect?.outcome === 'not_applied' && effect.failure?.requiredFact === 'managedSudoersWithdrawal')
    return { kind: 'withdrawalNeedsConsole', path: effect.failure.remedy };
  if (effect?.outcome === 'not_applied' && 'policy' in answer && answer.policy.mode === 'ask') {
    if (effect.failure?.requiredFact === 'managedAskSudoersInstallation')
      return { kind: 'askNeedsConsole', command: effect.failure.remedy };
    if (effect.failure?.requiredFact === 'administratorPasswordRejected') return {
      kind: 'failed', code: effect.reasonCode,
      message: t('machineDetailPage.security.admin.passwordRejected', {
        username: answer.policy.administratorUsername, checkAgain: t('machineDetailPage.security.checkAgain'),
      }),
    };
    if (effect.reasonCode === 'not_preauthorized') return { kind: 'askNeedsConsole' };
  }
  if (effect?.outcome === 'not_applied' || effect?.outcome === 'outcome_unknown') {
    const code = effect.outcome === 'not_applied' ? effect.reasonCode : effect.failure?.kind ?? 'action_outcome_unknown';
    return code === 'cancelled' ? { kind: 'idle' }
      : { kind: 'failed', code,
          message: resolveActionExecutionErrorMessage({ code, failure: effect.failure }, '') || undefined };
  }
  if (
    answer.status === 'applied' ||
    answer.status === 'satisfied' ||
    answer.status === 'unchanged'
  )
    return { kind: 'saved' };
  if (answer.status === 'conflict') return { kind: 'conflict' };
  return answer.status === 'cancelled'
    ? { kind: 'idle' }
    : { kind: 'failed', code: answer.status };
}
