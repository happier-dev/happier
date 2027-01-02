import * as React from 'react';
import type { SavedAnalyticsViewV1 } from '@happier-dev/database-protocol/v1';

import { Modal } from '@/modal';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { readDeploymentTestGoalChecks } from './deploymentTestGoalChecks';
import type { DeploymentVersionView } from './deploymentVersionViews';
import type { GoalCheck } from './GoalCheckLine';
import { deploymentTestCheckGoal, openDeploymentTestCheck } from './openDeploymentTestCheck';
import { readDeploymentEventProductViews } from './readDeploymentEventProductViews';

const ACCOUNT_INLINE = { scope: 'account_inline' } as const;

/** The check on what a decided test looked for. Null while it isn't known, and when a chart can't count the same thing. */
export function useDeploymentTestGoalCheck(lifetime: ServerAccountScopeLifetime, version: DeploymentVersionView, goalTitle: string | null, visible: boolean,
    /** Reads what a new check begins with, once somebody opens it. */
    readBegin?: () => Promise<Parameters<typeof openDeploymentTestCheck>[3]>): GoalCheck | null {
    const { environmentId, mainGoal, mayChange } = version;
    const goal = React.useMemo(() => mainGoal && mayChange ? deploymentTestCheckGoal(mainGoal, {
        serverId: getServerProfileById(lifetime.scope.serverId)?.serverIdentityId ?? lifetime.scope.serverId, environmentId, title: goalTitle, nowMs: Date.now(),
    }) : null, [environmentId, goalTitle, lifetime, mainGoal, mayChange]);
    const { sets, status } = useWorkflowTriggerSets(goal === null ? null : ACCOUNT_INLINE, lifetime, { demanded: visible });
    const [views, setViews] = React.useState<readonly SavedAnalyticsViewV1[] | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        if (goal === null || !visible) return;
        const request = new AbortController();
        readDeploymentEventProductViews(lifetime, request.signal).then((next) => { if (!request.signal.aborted) setViews(next); }, () => { if (!request.signal.aborted) setViews(null); });
        return () => request.abort();
    }, [attempt, goal, lifetime, visible]);
    const onOpen = React.useCallback(() => {
        if (goal === null) return;
        fireAndForget(Promise.resolve(readBegin?.()).then((begin) => openDeploymentTestCheck(lifetime, version, goal, begin)).then((result) => {
            if (result.status === 'refused') Modal.alert(t('visitorVersions.tellMe'), t('visitorVersions.unavailable'));
            // The first opening saves the chart that the check reads.
            else setAttempt((current) => current + 1);
        }));
    }, [goal, lifetime, readBegin, version]);
    return React.useMemo(() => {
        if (goal === null || views === null || status !== 'ready') return null;
        const on = readDeploymentTestGoalChecks(views, sets, goal, environmentId).find((check) => check.enabled) ?? null;
        return { goal: goal.title, counts: goal.presentation.measure === 'uniqueActors' ? 'people' : 'events', on, onOpen };
    }, [environmentId, goal, onOpen, sets, status, views]);
}
