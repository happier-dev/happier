import * as React from 'react';
import { projectSessionOrganizationFolderTreeV1 } from '@happier-dev/protocol/sessions/organization/folders';

import { WorkspaceRouteEntry } from '@/components/appShell/workspace/createWorkspaceRouteEntry';
import { DestinationBodyLoading } from '@/components/appShell/workspace/DestinationBodyLoading';
import { Stack, useIsPresented, useLocalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SessionWorkView } from '@/components/sessions/work/SessionWorkView';
import { useFolderWorkSourcesOwner } from '@/components/sessions/work/sessionWorkSources';
import { Text } from '@/components/ui/text/Text';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { buildScopedSessionRouteHref, readSessionRouteServerId } from '@/hooks/session/sessionRouteServerScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { useAccountInventoryDemand, useSessionOrganizationProjection } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { fetchAndApplySessionOrganizationSnapshot } from '@/sync/ops/sessionOrganization/fetchSessionOrganizationSnapshot';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';

function useFolderHomeDemand(binding: ServerAccountScopeLifetime | undefined, presented: boolean) {
    const activeServerId = useActiveServerSnapshot().serverId;
    const activeHome = !!binding && areServerProfileIdentifiersEquivalent(activeServerId, binding.scope.serverId);
    useAccountInventoryDemand(['sessions'], presented && activeHome, binding ?? null);
    const [failure, setFailure] = React.useState<ServerAccountScopeLifetime | null>(null);
    React.useEffect(() => {
        if (!presented || activeHome || !binding?.isCurrent()) return;
        const { serverId } = binding.scope;
        const lifetime = new AbortController();
        const retirement = binding.onRetire(() => lifetime.abort());
        async function refresh(sessionIds?: readonly string[]) {
            if (lifetime.signal.aborted || !binding?.isCurrent()) return;
            try {
                const account = await captureLazyActionAccountContext(serverId, lifetime.signal, undefined, binding.scope);
                try {
                    let received = false;
                    await fetchAndApplySessionOrganizationSnapshot({
                        credentials: account.credentials, serverId: account.serverId, requestAtEndpoint: account.request,
                        request: sessionIds
                            ? { includeFolders: false, includeTags: false, includeLabels: false, assignmentSessionIds: [...sessionIds] }
                            : { includeFolders: true, includeTags: false, includeLabels: false, includeAllFolderAssignments: true },
                        shouldContinue: () => !lifetime.signal.aborted && binding.isCurrent(),
                        onSnapshotReceived: () => { received = true; },
                    });
                    if (!sessionIds && !lifetime.signal.aborted) setFailure(received ? null : binding);
                } finally {
                    account.dispose();
                }
            } catch {
                if (!sessionIds && !lifetime.signal.aborted) setFailure(binding);
            }
        }
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (event.sessionFolderChanges && event.sessionFolderChanges !== 'all') {
                void refresh(event.sessionFolderChanges);
            } else if (event.sessionFolderChanges === 'all' || event.source === 'connected' || !event.entityIds
                || (event.changeKinds?.includes('account') && event.sessionListQueryAffects !== false)) {
                void refresh();
            }
        }, { serverIds: [serverId], sessionListRows: true });
        void refresh();
        return () => { lifetime.abort(); retirement.dispose(); unsubscribe(); };
    }, [activeHome, binding, presented]);
    return failure === binding;
}

function FolderWorkRoute({ serverId, folderId }: Readonly<{ serverId: string; folderId: string }>) {
    const router = useRouter();
    const presented = useIsPresented();
    const organization = useSessionOrganizationProjection(serverId);
    const folders = organization?.foldersById;
    const section = React.useMemo(() => folders ? projectSessionOrganizationFolderTreeV1(Object.values(folders)).get(folderId) : undefined,
        [folderId, folders]);
    const assignments = organization?.folderAssignmentsBySessionId;
    const sessionIds = React.useMemo(() => Object.entries(assignments ?? {}).flatMap(([sessionId, assignedFolderId]) =>
        assignedFolderId === folderId ? [sessionId] : []), [assignments, folderId]);
    const sources = useFolderWorkSourcesOwner(serverId, sessionIds, presented);
    const failed = useFolderHomeDemand(sources.operationBinding, presented);
    const openSession = React.useCallback((sessionId: string) => {
        if (sources.operationBinding?.isCurrent()) router.push(buildScopedSessionRouteHref({ serverId, sessionId }));
    }, [router, serverId, sources.operationBinding]);
    if (!sources.operationBinding?.isCurrent() || !organization?.folderAssignmentsComplete) {
        return failed ? <Text>{t('sessionsList.unavailableSection')}</Text> : <DestinationBodyLoading routeServerId={serverId} />;
    }
    const display = section && (section.parentId || section.project) ? section.displayState : null;
    if (!display || display.status !== 'available') {
        return <Text>{t('sessionsList.unavailableSection')}</Text>;
    }
    return <>
        {/* The page heads itself: on a phone its own head carries the way back. */}
        <Stack.Screen options={{ title: display.value.name, headerShown: false }} />
        <SessionWorkView key={sources.operationBinding.scope.accountId} folder={{ folderId, name: display.value.name, workspace: section?.project, sources, onOpenSession: openSession }} />
    </>;
}

export function WorkspaceRouteBody() {
    const params = useLocalSearchParams<{ folderId?: string; serverId?: string }>();
    const { folderId } = params;
    const home = readSessionRouteServerId(params);
    if (!home || typeof folderId !== 'string' || !folderId.trim()) {
        return <Text>{t('sessionsList.unavailableSection')}</Text>;
    }
    return <FolderWorkRoute key={JSON.stringify([home, folderId])} serverId={home} folderId={folderId} />;
}

export default function RouteEntry() {
    return <WorkspaceRouteEntry Body={WorkspaceRouteBody} />;
}
