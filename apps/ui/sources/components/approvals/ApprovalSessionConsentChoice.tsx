import * as React from 'react';

import { allowsBrowserStepsV1, COMPUTER_TARGET_SELECT_ACTION_ID, EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1, isBrowserStepActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { readSessionApprovalConsentActionIdV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentPolicyV1';
import { isDiscussionTaskReturnApproval, type ApprovalExecutionV1, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { isRequesterAppSessionAccessV1, isTargetApproval } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import { projectEffectiveEnvironmentApprovalScopeV1, type ActionApprovalScopeV1 } from '@happier-dev/protocol/actions/actionSettings';
import type { SessionApprovalConsentModeChangeV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';

import { useSessionConsentScopeName } from '@/components/sessions/permissions/SessionAllowedActionsSection';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { useSessionApprovalConsents } from '@/hooks/approvals/useSessionApprovalConsents';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { readChannelAnswerApproval } from '@/components/sessions/channelAnswers/channelAnswerModel';
import { t } from '@/text';

import { readApprovalAutomaticChecksForRequest } from './ApprovalAutomaticChecks';
import { readApprovalAutomaticChecksDecision } from './approvalAutomaticChecksDecision';

/** What happens the next time this Action asks in this Session. */
export type ApprovalSessionConsentChoiceValue = 'ask' | 'scoped' | 'always';

type SetRow = (
  change: SessionApprovalConsentModeChangeV1,
) => Promise<Readonly<{ ok: boolean }>>;

export type ApprovalSessionConsentChoiceInput = Readonly<{
  /** Resets the choice when the review moves to another request. */
  requestKey: string;
  /** The request's policy id when a Session row can change its Ask (`readSessionApprovalConsentActionIdV1`), else null. */
  actionId: string | null;
  /** The Session the agent asked from, when this viewer owns it; otherwise no row is offered. */
  address: SessionAddress | null;
  /** The Machine or Environment admission scoped this request to: the "On {Machine}" rung. */
  scope: ActionApprovalScopeV1 | null;
}>;

export type ApprovalSessionConsentChoice = Readonly<{
  offered: boolean;
  value: ApprovalSessionConsentChoiceValue;
  choose: (value: ApprovalSessionConsentChoiceValue) => void;
  /**
   * One yes covers the Browser's steps in this Session. For a step "Always" is the answer unless the person changes it;
   * attaching their own tabs stays "Ask again" until they choose. A yes to the Agent's choice on a computer covers
   * every window and screen there, not only the one on this request. Answering a helper reaches every helper of the Session.
   */
  covers: 'action' | 'browser_steps' | 'browser_tabs' | 'computer_targets' | 'helper_answers';
  /** Saves the chosen rung with an Approve, or null when nothing is chosen. Never rejects: a failed save still lets the call be approved once. */
  saveChoice: () => Promise<void> | null;
  saveFailed: boolean;
  ready: boolean;
  scope: ActionApprovalScopeV1 | null;
  serverId: string | null;
}>;

/**
 * The save that goes with an answer the Home accepted, for the approval's page and its card alike: only an Approve
 * whose Action did not fail saves. Call it from the decision's `onExecution`, before reporting the answer, because the
 * place it was given in may close with that report.
 */
export function saveConsentWithAnswer(
  choice: Pick<ApprovalSessionConsentChoice, 'saveChoice'>,
  decision: 'approve' | 'reject' | 'cancel',
  execution: Pick<ApprovalExecutionV1, 'ok'> | null,
): Promise<void> | null {
  return decision === 'approve' && execution?.ok !== false ? choice.saveChoice() : null;
}

/** The approval sheet's "Next time in this Session" choice, written through the Session's consent owner. */
export function useApprovalSessionConsentChoice(
  input: ApprovalSessionConsentChoiceInput,
): ApprovalSessionConsentChoice {
  const offered = input.actionId !== null && input.address !== null;
  const { setRow, ready } = useSessionApprovalConsents(
    offered ? input.address : null,
  );
  return useApprovalSessionConsentChoiceState({
    ...input,
    offered,
    setRow,
    ready,
  });
}

/**
 * The choice one request offers: an agent's ask from a Session this viewer owns, for an Action a Session row can
 * change. Built-in and contributed target-Action requests alike: a contributed Action keys on its qualified id.
 * The approval's page and its card in the Session both read it here.
 */
export function useApprovalRequestSessionConsentChoice(input: Readonly<{
  artifactId: string;
  request: ApprovalRequest | TargetActionApprovalRequestV1 | null;
  serverId: string | null | undefined;
  askingSessionId: string | null | undefined;
  viewerOwnsSession: boolean;
}>): ApprovalSessionConsentChoice {
  const { request, serverId, askingSessionId, viewerOwnsSession } = input;
  const builtInV2 = request && 'v' in request && !('kind' in request) && request.v === 2 ? request : null;
  const actionId = React.useMemo(() => request
    && !(builtInV2 && isRequesterAppSessionAccessV1(builtInV2))
    // A Task's result is read before each Post, so "Always" would promise what the Home refuses.
    && !(builtInV2 && isDiscussionTaskReturnApproval(builtInV2))
    // Which answers may go out by themselves is a sentence the person allows on its own question.
    && readChannelAnswerApproval(request) === null
    && (request.createdBy.surface === 'agent' || request.createdBy.surface === 'session_agent')
    ? readSessionApprovalConsentActionIdV1(request) : null, [builtInV2, request]);
  const checks = readApprovalAutomaticChecksForRequest(request && 'kind' in request ? request : builtInV2);
  // Automatic checks put their own question here; an answer to it says nothing about the next time.
  const answersChecks = Boolean(readApprovalAutomaticChecksDecision(checks));
  const address = React.useMemo(() => serverId && askingSessionId && viewerOwnsSession && !answersChecks
    ? { serverId, sessionId: askingSessionId } : null, [answersChecks, askingSessionId, serverId, viewerOwnsSession]);
  const target = request && isTargetApproval(request) ? request : null;
  const environment = target?.environmentApprovalScope;
  const artifact = target?.artifactApprovalScope;
  const scope = React.useMemo(() => environment ? projectEffectiveEnvironmentApprovalScopeV1(environment)
    : artifact ?? builtInV2?.approvalScope ?? null, [artifact, builtInV2?.approvalScope, environment]);
  return useApprovalSessionConsentChoice({
    requestKey: input.artifactId,
    actionId,
    address,
    scope,
  });
}

/** The choice and its save, over the consent owner's writer. */
export function useApprovalSessionConsentChoiceState(
  input: ApprovalSessionConsentChoiceInput &
    Readonly<{
      offered: boolean;
      setRow: SetRow;
      ready: boolean;
    }>,
): ApprovalSessionConsentChoice {
  const { requestKey, actionId, scope, setRow } = input;
  const [chosen, setChosen] = React.useState<Readonly<{
    key: string;
    value: ApprovalSessionConsentChoiceValue;
  }> | null>(null);
  const covers = actionId === COMPUTER_TARGET_SELECT_ACTION_ID ? 'computer_targets'
    : actionId === EXECUTION_RUN_PERMISSION_RESPOND_ACTION_ID_V1 ? 'helper_answers'
    : actionId === null || !allowsBrowserStepsV1(actionId) ? 'action'
    : isBrowserStepActionIdV1(actionId) ? 'browser_steps' : 'browser_tabs';
  const [failedKey, setFailedKey] = React.useState<string | null>(null);
  const value =
    chosen?.key === requestKey && (chosen.value !== 'scoped' || scope)
      ? chosen.value
      : covers === 'browser_steps' ? 'always' : 'ask';
  const choose = React.useCallback(
    (next: ApprovalSessionConsentChoiceValue) => {
      setChosen({ key: requestKey, value: next });
    },
    [requestKey],
  );
  const saveChoice = React.useCallback(() => {
    // Nothing chosen: nothing to save after the approval.
    if (!input.offered || actionId === null || value === 'ask') return null;
    setFailedKey(null);
    return setRow({
      actionId,
      audience: 'agent',
      ...(value === 'scoped' && scope ? { scope } : {}),
      mode: 'allowed',
    }).then(
      (result) => { if (!result.ok) setFailedKey(requestKey); },
      () => setFailedKey(requestKey),
    );
  }, [actionId, input.offered, requestKey, scope, setRow, value]);
  const saveFailed = failedKey === requestKey;
  const serverId = input.address?.serverId ?? null;
  // One stable controller per change, so the review's decide callback is not rebuilt on every render.
  return React.useMemo(
    () => ({ offered: input.offered, covers, value, choose, saveChoice, saveFailed, ready: input.ready, scope, serverId }),
    [covers, choose, input.offered, input.ready, saveChoice, saveFailed, scope, serverId, value],
  );
}

/**
 * "Next time in this Session": Ask again | On {Machine} | Always, with what the chosen rung means. It sits
 * right above the decision; Approve saves the choice; Reject saves nothing.
 */
export function ApprovalSessionConsentRow(
  props: Readonly<{
    choice: ApprovalSessionConsentChoice;
    /** The request is still waiting for this person's answer. */
    open: boolean;
    agentLabel: string | null;
    actionTitle: string;
    disabled?: boolean;
    /** Inside the request's card it is a field of that card, not a page's row sheet. */
    onCard?: boolean;
  }>,
) {
  const { choice } = props;
  const targetName = useSessionConsentScopeName(choice.serverId, choice.scope);
  const agent =
    props.agentLabel ??
    t('sessionRemotePermissionGrants.consent.agentFallback');
  const options = React.useMemo(
    () => [
      {
        id: 'ask' as const,
        label: t('sessionRemotePermissionGrants.consent.askAgain'),
        description: t(
          'sessionRemotePermissionGrants.consent.askAgainDescription',
          { agent },
        ),
      },
      ...(targetName !== null
        ? [
            {
              id: 'scoped' as const,
              label: t('sessionRemotePermissionGrants.consent.onTarget', {
                target: targetName,
              }),
              description: choice.covers === 'computer_targets'
                ? t('sessionRemotePermissionGrants.consent.computerTargetsOnTargetDescription', { agent, target: targetName })
                : t(
                  'sessionRemotePermissionGrants.consent.onTargetDescription',
                  { agent, action: props.actionTitle, target: targetName },
                ),
            },
          ]
        : []),
      {
        id: 'always' as const,
        label: t('sessionRemotePermissionGrants.consent.always'),
        description: choice.covers === 'browser_steps'
          ? t('sessionRemotePermissionGrants.consent.browserStepsDescription', { agent })
          : choice.covers === 'browser_tabs'
          ? t('sessionRemotePermissionGrants.consent.browserTabsDescription', { agent })
          : choice.covers === 'computer_targets'
          ? t('sessionRemotePermissionGrants.consent.computerTargetsDescription', { agent })
          : choice.covers === 'helper_answers'
          ? t('sessionRemotePermissionGrants.consent.helperAnswersDescription', { agent })
          : t(
            'sessionRemotePermissionGrants.consent.alwaysDescription',
            { agent, action: props.actionTitle },
          ),
      },
    ],
    [agent, choice.covers, props.actionTitle, targetName],
  );
  if (!choice.offered || (!props.open && !choice.saveFailed)) return null;
  const choiceField = props.open ? (
    <SegmentedChoiceItem
      testID="approvals.session-consent"
      testIDPrefix="approvals.session-consent"
      title={t('sessionRemotePermissionGrants.consent.nextTime')}
      options={options}
      value={choice.value}
      onChange={choice.choose}
      disabled={props.disabled || !choice.ready}
      accessoryLayout="adaptive"
      presentation={props.onCard ? 'flow' : 'item'}
    />
  ) : null;
  const saveFailure = choice.saveFailed ? (
    <SurfaceFreshnessLine
      testID="approvals.session-consent-failed"
      tone="warning"
      reason={t('sessionRemotePermissionGrants.consent.approvedOnce')}
    />
  ) : null;
  if (props.onCard) return <>{choiceField}{saveFailure}</>;
  return (
    // Once answered, only the failure line stays: it stands on the page, not on a row sheet.
    <ItemGroup surface={props.open ? undefined : 'none'}>
      {choiceField}
      {saveFailure}
    </ItemGroup>
  );
}
