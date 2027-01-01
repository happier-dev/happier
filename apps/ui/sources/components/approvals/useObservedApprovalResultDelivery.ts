import { useEffect, useState } from 'react';
import { hasDeferredApprovalSessionResult, hasDeferredTargetApprovalSessionResult } from '@happier-dev/protocol/actions/executor/approvalResults';
import { APPROVAL_RESULT_LOCAL_ID_PREFIX, type ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { isTargetApproval } from '@happier-dev/protocol/approvals/resolveApprovalExecutor';
import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { SessionInputAdmissionResultV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { parseSessionMessageDeliveryResolutionV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';

import { readSessionMessageByLocalId } from '@/sync/api/session/readSessionMessageByLocalId';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { serverFetch } from '@/sync/http/client';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';

function readAskingSessionId(request: ApprovalRequest | TargetActionApprovalRequestV1 | null): string | null {
  if (!request) return null;
  if (isTargetApproval(request)) {
    return hasDeferredTargetApprovalSessionResult(request) ? request.executionOriginV1.caller.sessionId : null;
  }
  return hasDeferredApprovalSessionResult(request) ? request.executionOriginV1.caller.sessionId : null;
}

type AcceptedDelivery = Extract<SessionInputAdmissionResultV1, { status: 'accepted' }>;

/** The approval records admission. The asking Session owns what happened after a person resumed it. */
export function useObservedApprovalResultDelivery(
  artifactId: string,
  request: ApprovalRequest | TargetActionApprovalRequestV1 | null,
  serverId: string | null | undefined,
  delivery: SessionInputAdmissionResultV1 | undefined,
): SessionInputAdmissionResultV1 | undefined {
  const cause = delivery?.status === 'held' ? delivery.failureCause : undefined;
  const localId = delivery?.status === 'held' && cause && 'errorCode' in cause && cause.errorCode === 'held_by_person'
    && delivery.localId === `${APPROVAL_RESULT_LOCAL_ID_PREFIX}${artifactId}` ? delivery.localId : null;
  const sessionId = localId ? readAskingSessionId(request) : null;
  const { binding } = useServerCredentialAccountScopeBinding(sessionId ? serverId : null);
  const [observed, setObserved] = useState<{
    binding: ServerCredentialAccountScopeBinding;
    sessionId: string;
    delivery: AcceptedDelivery;
  } | null>(null);
  const accepted = observed && observed.binding === binding && observed.sessionId === sessionId
    && observed.delivery.localId === localId ? observed.delivery : undefined;

  useEffect(() => {
    if (!binding || !sessionId || !localId || accepted) return;
    const controller = new AbortController();
    const retirement = binding.onRetire(() => controller.abort());
    const refresh = async () => {
      if (controller.signal.aborted) return;
      try {
        const arrived = await runWithServerRequestAuthorityForServerAccountScope({
          scope: binding.scope, activeRequest: serverFetch,
        }, async ({ request }) => {
          const response = await readSessionMessageByLocalId(request, sessionId, localId, controller.signal);
          if (!response.ok) return false;
          const message = readRecord(readRecord(await response.json()).message);
          if (message.localId !== localId || message.messageRole !== 'user'
            || message.notDelivered || message.inputDeliveryIssue) return false;
          return parseSessionMessageDeliveryResolutionV1(message.deliveryResolution)?.kind === 'provider_accepted'
            || (typeof message.acceptedTurnId === 'string' && message.acceptedTurnId.length > 0);
        });
        if (arrived && !controller.signal.aborted) {
          setObserved({ binding, sessionId, delivery: { status: 'accepted', localId } });
        }
      } catch {
        // An unavailable read leaves the stored receipt visible until a Home change or reconnect.
      }
    };
    const unsubscribe = subscribeHomeAccountChange(event => {
      if (event.source === 'connected' || event.source === 'snapshot'
        || (event.changeKinds?.includes('session') && event.entityIds?.includes(sessionId))) void refresh();
    }, { serverIds: [binding.serverId], reconnect: 'refresh' });
    void refresh();
    return () => {
      unsubscribe();
      retirement.dispose();
      controller.abort();
    };
  }, [accepted, binding, localId, sessionId]);

  return accepted ?? delivery;
}
