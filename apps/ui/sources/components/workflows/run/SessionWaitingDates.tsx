import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createWorkflowRunListRowRoute } from '@/sync/domains/workflows/workflowRunRoute';

import { useWaitingDates } from './useWaitingDates';
import { BotWaitingDateRow } from './WaitingDateRow';

/** This chat's own scheduled dates whose computer is off, each with its ways on: rows under its Automations. */
export const SessionWaitingDates = React.memo(function SessionWaitingDates({ sessionId }: Readonly<{ sessionId: string }>) {
    const presented = useLayoutPresentationActive();
    const { dates, serverId, accountLifetime } = useWaitingDates({ demanded: presented, sessionId });
    const router = useRouter();
    if (serverId === null) return null;
    return <>{dates.map(({ row, waiting }) => {
        if (!row.summary) return null;
        const href = createWorkflowRunListRowRoute(row, serverId, accountLifetime?.scope.accountId);
        return <BotWaitingDateRow key={row.id} summary={row.summary} waiting={waiting} serverId={serverId} accountLifetime={accountLifetime}
            href={href} onPress={() => router.push(href as never)} />;
    })}</>;
});
