import * as React from 'react';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { QualifiedConnectedAccountPurposeV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeIdentity';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { projectSessionSpawnNewRefusalFailureV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { readSessionStartOwnAccountRecoveryV1 } from '@happier-dev/protocol/sessions/creation/sessionStartConnectedServicesV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { executeWithInPlaceApprovalReview } from '@/components/approvals/executeWithInPlaceApprovalReview';
import { useSessionStartMachineTarget } from '@/components/sessions/model/useSessionStartMachineTarget';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createUiSessionSpawnUserAttemptId } from '@/sync/domains/session/spawn/spawnSessionNonce';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isCrewMemberFolderMissing, readSessionSpawnFailureTechnicalDetails, readSessionSpawnNewFailure, resolveSessionSpawnNewActionFailureMessage,
    resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { executeSessionSpawnNewAction, type SessionSpawnNewActionResult, type StrictSessionSpawnNewInput } from '@/sync/ops/actions/sessionSpawnNewAction';
import { t } from '@/text';
import { alertActionFailure, readSafeFailureDetails } from '@/utils/errors/alertActionFailure';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * Starts a row of this Session's Crew using its saved Role and Setup. The lead supplies the fallback place.
 * A row whose saved account can't be used offers the person's own for this one start.
 * A row without the folder it needs leads to its own Setup through `onOpenSetup`.
 * When they have none for it either, `onAccountMissing` says so on the row. `null` while this Session's Machine cannot
 * take a start.
 */
export function useStartCrewMember(sessionId: string, serverId: string | null,
    onAccountMissing?: (crewRowId: string, purpose: QualifiedConnectedAccountPurposeV1) => void,
    onOpenSetup?: (crewRowId: string) => void): ((crewRowId: string) => void) | null {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const { target } = useSessionStartMachineTarget(sessionId, serverId);
    const router = useRouter();
    // A start whose outcome is still unknown is asked again unchanged under the same identity, never as a second Session.
    const attempts = React.useRef(new Map<string, Readonly<{
        creationKey: ReturnType<typeof SessionCreationKeyV1Schema.parse>;
        useOwnAccountForPurpose?: StrictSessionSpawnNewInput['useOwnAccountForPurpose'];
    }>>());
    const routeKey = binding ? serverAccountScopedResourceKey(binding.scope, sessionId) : null;
    const open = React.useRef(routeKey);
    React.useLayoutEffect(() => {
        open.current = routeKey;
        return () => { open.current = null; };
    }, [routeKey]);

    const start = useEventCallback(async (crewRowId: string, ownAccountPurpose?: StrictSessionSpawnNewInput['useOwnAccountForPurpose']): Promise<void> => {
        if (!binding || !target || routeKey === null) return;
        const { scope } = binding;
        const attemptKey = serverAccountScopedResourceKey(scope, sessionId, crewRowId);
        const isCurrent = () => open.current === routeKey && binding.isCurrent();
        const attempt = attempts.current.get(attemptKey) ?? {
            creationKey: SessionCreationKeyV1Schema.parse(createUiSessionSpawnUserAttemptId()),
            ...(ownAccountPurpose ? { useOwnAccountForPurpose: ownAccountPurpose } : {}),
        };
        attempts.current.set(attemptKey, attempt);
        let dismissed = false;
        let result: SessionSpawnNewActionResult;
        try {
            result = await executeWithInPlaceApprovalReview({
                actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
                onDismissed: () => { dismissed = true; },
                execute: (executor, signal) => executeSessionSpawnNewAction({
                    ...attempt, crewRowId, manager: { sessionId },
                }, { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId, actionRequestId: attempt.creationKey, signal }, executor),
            });
        } catch (error) {
            if (!dismissed && isCurrent()) Modal.alert(t('session.startFailure.title'), resolveActionExecutionFailureMessage(error, t('common.requestFailed')) ?? undefined);
            return;
        }
        const ownPurpose = attempt.useOwnAccountForPurpose;
        if (!result.ok && ownPurpose && onAccountMissing && result.errorCode === 'connected_services_default_unavailable') {
            // Refused before anything was created.
            attempts.current.delete(attemptKey);
            if (!dismissed && isCurrent()) onAccountMissing(crewRowId, ownPurpose);
            return;
        }
        if (result.ok ? result.result.type !== 'pending' : readSessionSpawnNewFailure(result) !== null) attempts.current.delete(attemptKey);
        if (dismissed || !isCurrent()) return;
        if (!result.ok) {
            const message = resolveSessionSpawnNewActionFailureMessage(result, 'details', { crewRow: true });
            const recoveryPurpose = readSessionStartOwnAccountRecoveryV1(result.details);
            if (!recoveryPurpose) return alertActionFailure({ title: t('session.startFailure.title'), reason: message, code: result.errorCode,
                requestId: result.requestId, failureCause: result.failureCause, context: {
                    ...readSafeFailureDetails(result.details), ...readSessionSpawnFailureTechnicalDetails(result),
                }, ...(onOpenSetup && isCrewMemberFolderMissing(result)
                    ? { recovery: { label: t('crews.openSetup'), onPress: () => onOpenSetup(crewRowId) } } : {}) });
            if (!await Modal.confirm(t('session.startFailure.title'), message, { confirmText: t('newSession.startAs.useOwnAccount') })) return;
            // Refused before anything was created, so the start on another account is a new one.
            attempts.current.delete(attemptKey);
            if (isCurrent()) return start(crewRowId, recoveryPurpose);
            return;
        }
        if (result.result.type === 'pending') {
            return alertActionFailure({ title: t('newSession.launchStillPendingTitle'),
                reason: resolveSessionSpawnNewResultFailureMessage(result.result, undefined, 'details'), code: 'pending' });
        }
        if (result.result.type === 'error') {
            const failure = projectSessionSpawnNewRefusalFailureV1(result.result);
            return alertActionFailure({ title: t('session.startFailure.title'),
                reason: resolveSessionSpawnNewResultFailureMessage(result.result, undefined, 'details'),
                code: failure.errorCode, failureCause: failure.failureCause,
                context: readSessionSpawnFailureTechnicalDetails(result.result) });
        }
        // It waits for its first message, so it opens, unless the person already went elsewhere.
        router.push(buildScopedSessionRouteHref({ sessionId: result.result.sessionId, serverId: scope.serverId }) as never);
    });
    const startRow = React.useCallback((crewRowId: string) => {
        fireAndForget(start(crewRowId), { tag: 'useStartCrewMember' });
    }, [start]);
    return binding && target ? startRow : null;
}
