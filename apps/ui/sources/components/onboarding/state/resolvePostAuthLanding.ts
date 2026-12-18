import type { Href } from 'expo-router';

import { resolveTerminalConnectPostAuthResume } from '@/auth/terminal/terminalConnectContinuation';
import { cancelFirstArrivalStep, runStepMove } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { beginHomeMachineArrival, readHomeArrival, setHomeArrivalMotionPending } from '@/components/hub/homeArrival';
import { tryAdmitInternalRouteHref } from '@/utils/path/routeUtils';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import type { AuthApproveOutcome } from '@/auth/flows/approve';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/** A sign-in route that Home replaces hands over through the step stage. Welcome stays in front instead (`homeArrival`). */
export function revealFirstArrivalHome(layer: string, commit: () => void): void {
    if (readHomeArrival().phase !== 'none') {
        commit();
        return;
    }
    setHomeArrivalMotionPending(true);
    runStepMove({
        kind: 'home', layer, commit,
        onSettled: () => setHomeArrivalMotionPending(false),
    });
}

/**
 * Apply the destination selected by the auth operation or its continuation owner.
 * Return URLs are only read for navigation because their opaque values may contain credentials.
 */
export function resolvePostAuthLanding(input: Readonly<{
    replace: (href: Href) => void;
    teamContinuation?: string;
    continuation?: Href;
    returnTo?: string | null;
    resumePendingTerminal?: boolean;
    revealHome?: (href: '/') => void;
    terminalApproval?: Readonly<{ result: AuthApproveOutcome; scope: ServerAccountScopeLifetime | null }>;
}>): void {
    let target: Href | null = null;
    if (input.teamContinuation) target = tryAdmitInternalRouteHref(input.teamContinuation);
    if (target === null && input.continuation !== undefined) target = input.continuation;
    if (target === null && typeof input.returnTo === 'string') target = tryAdmitInternalRouteHref(input.returnTo);
    if (target && target !== '/') {
        cancelFirstArrivalStep();
        input.replace(target);
        return;
    }
    if (input.resumePendingTerminal) {
        const terminal = resolveTerminalConnectPostAuthResume();
        if (terminal) {
            cancelFirstArrivalStep();
            // The root can wait for scope hydration using its existing Account subscription.
            input.replace(terminal.kind === 'ready' ? terminal.href : '/');
            return;
        }
    }
    revealFirstArrivalHome('workflow', () => {
        const approval = input.terminalApproval;
        if (approval?.scope?.isCurrent()) {
            if (approval.result.machineId) beginHomeMachineArrival({ machineId: approval.result.machineId, scope: approval.scope });
            if (approval.result.status === 'approved_without_team_access') {
                publishPresentationNotice({
                    key: 'terminal-connect-team-access',
                    severity: 'warning',
                    message: t('terminal.connectedStep.restrictedTeamAccessUnavailable'),
                });
            }
        }
        (input.revealHome ?? input.replace)('/');
    });
}
