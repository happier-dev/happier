import * as React from 'react';
import { isHistoricalPublishApprovalRequestV2, type ApprovalRequest, type CurrentApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { resolveAppApprovalResultPublicationRouteV1 } from '@happier-dev/protocol/actions/executor/approvalOrigins';
import { isTargetApproval } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { canSendApprovalResultAgainV1 } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import type { SessionInputAdmissionResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { useApprovalAnswerInFlight } from '@/sync/domains/artifacts/approvalsDecidingHere';
import { isMachineReplaced } from '@/sync/domains/machines/identity/machineIdentityTypes';
import { isMachineRevoked } from '@/sync/domains/machines/identity/resolveReplacementAwareMachineRpcTarget';
import { useServerScopedMachineRecords } from '@/sync/store/hooks';
import { t } from '@/text';
import { isApprovalAnswerUnrecorded } from './approvalLeftBehind';
import { useObservedApprovalResultDelivery } from './useObservedApprovalResultDelivery';
import { alertApprovalFailure, type useApprovalDecisionHandler } from '@/components/tools/shell/approvals/useApprovalDecisionHandler';

function readRecordedDecision(request: ApprovalRequest | TargetActionApprovalRequestV1): 'approve' | 'reject' | 'cancel' {
  if (request.status === 'canceled' || 'execution' in request && request.execution?.ok === false
    && request.execution.errorCode === 'approval_canceled') return 'cancel';
  return request.status === 'rejected' ? 'reject' : 'approve';
}

/**
 * The required asking computer. A signed request from this Account can follow its Session to another computer.
 */
function readOnlyDestinationMachineId(request: CurrentApprovalRequest | TargetActionApprovalRequestV1 | null): string | undefined {
  const origin = request && (isTargetApproval(request) || request.v === 2) ? request.executionOriginV1 : undefined;
  const route = origin && resolveAppApprovalResultPublicationRouteV1(origin);
  return route?.isAskingComputer ? route.machineId : undefined;
}

/**
 * Sends a finished request's recorded answer to the asking Session once more, for the page and the card. It repeats
 * the recorded decision through the ordinary decision Action, whose owner decides who may and never runs the Action again.
 */
export function useApprovalResultResend(params: Readonly<{
  artifactId: string;
  request: ApprovalRequest | TargetActionApprovalRequestV1 | null;
  /** The Home that holds the request and lists its computers. */
  serverId: string | null | undefined;
  /** The newest receipt this view knows; the stored record may still be catching up. */
  delivery: SessionInputAdmissionResultV1 | undefined;
  /** The viewer may decide this request here. */
  allowed: boolean;
  decide: ReturnType<typeof useApprovalDecisionHandler>;
}>): Readonly<{
  delivery: SessionInputAdmissionResultV1 | undefined;
  /** Finished, and nothing says whether the waiting Session was told: the App that answered may have been closed first. */
  unrecorded: boolean; resent: boolean; sending: boolean; sendAgain: (() => void) | null;
  /** Why no later send can arrive: the asking computer was removed or replaced. Offline and unknown ones stay sendable. */
  computerGone: string | null;
}> {
  const { artifactId, request: storedRequest, serverId, decide } = params;
  const request = storedRequest && !isTargetApproval(storedRequest) && isHistoricalPublishApprovalRequestV2(storedRequest)
    ? null : storedRequest;
  const [sending, setSending] = React.useState(false);
  const [receipt, setReceipt] = React.useState<Readonly<{ artifactId: string; delivery: SessionInputAdmissionResultV1 }> | null>(null);
  const inFlight = React.useRef(false);
  const resumedDecline = React.useRef<string | null>(null);
  const resent = receipt?.artifactId === artifactId ? receipt.delivery : undefined;
  // A recorded arrival stands, whatever a later copy of the same answer was told.
  const arrived = params.delivery !== undefined && !canSendApprovalResultAgainV1(params.delivery);
  const delivery = useObservedApprovalResultDelivery(artifactId, request, serverId,
    arrived ? params.delivery : resent ?? params.delivery);
  const decidingHere = useApprovalAnswerInFlight(artifactId) !== undefined;
  const unrecorded = delivery === undefined && !decidingHere && request !== null && isApprovalAnswerUnrecorded(request);
  const undelivered = unrecorded || canSendApprovalResultAgainV1(delivery);
  const machineId = undelivered ? readOnlyDestinationMachineId(request) : undefined;
  const [machine] = useServerScopedMachineRecords(React.useMemo(
    () => machineId ? [{ serverId, machineId }] : [], [machineId, serverId]));
  const computerGone = !machine ? null : isMachineReplaced(machine) ? t('machine.replacedMachine')
    : isMachineRevoked(machine) ? t('machine.removedMachine') : null;
  const send = React.useCallback(async () => {
    if (!request || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      await decide(readRecordedDecision(request), {
        onExecution: (_execution, next) => { if (next) setReceipt({ artifactId, delivery: next }); },
      });
    } catch (error) {
      alertApprovalFailure(error);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [artifactId, decide, request]);
  const canSend = request !== null && params.allowed && undelivered && !computerGone;
  // Only a Decline whose App closed before recording anything resumes by itself. A recorded failure waits for the person's press.
  React.useEffect(() => {
    if (!canSend || !unrecorded || request?.status !== 'rejected' || resumedDecline.current === artifactId) return;
    resumedDecline.current = artifactId;
    void send();
  }, [artifactId, canSend, unrecorded, request?.status, send]);
  return { delivery, unrecorded, resent: resent !== undefined, sending, computerGone,
    sendAgain: canSend ? () => { void send(); } : null };
}
