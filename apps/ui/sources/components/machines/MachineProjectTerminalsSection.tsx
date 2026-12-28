import * as React from 'react';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { ProjectRowsStaleLine } from '@/components/projects/ProjectOpenResolution';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useWorkspaceRefs } from '@/sync/domains/state/storage';
import { useProjectAccountRows } from '@/sync/domains/workspaces/projectAccountRows';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveProjectRoutePathForSurface } from '@/components/workspaceCockpit/project/projectCockpitState';
import { resolveWorkspaceRefDisplayName } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { useProjectTerminalScope } from '@/components/projects/detail/projectTerminalScope';
import { buildProjectPaneScopeId } from '@/components/projects/detail/projectPaneScope';
import { t } from '@/text';

/** Machine detail projects accepted requester checkouts; it never admits a directory itself. */
export function MachineProjectTerminalsSection(props: Readonly<{ machineId: string; serverId: string }>) {
    const refs = useWorkspaceRefs();
    const router = useRouter();
    const staleAt = useProjectAccountRows(rows => rows?.status === 'error' ? rows.lastReadyAtMs ?? null : undefined);
    const roots = refs.filter(ref => ref.machineId === props.machineId
        && areServerProfileIdentifiersEquivalent(ref.serverId, props.serverId));
    if (!roots.length) return <SurfaceStateCard testID="machine-project-terminals-empty" kind="empty"
        title={t('machineDetailPage.workHere.terminalsEmpty')}
        action={{ label: t('teams.join.setupPage.emptyOpenProject'), onPress: () => router.push('/projects/open' as never) }} />;
    // Terminals are records to browse: flat on the page, never a card (DESIGN "browse flat").
    return <ItemGroup surface="none" title={t('settings.terminal')}>
        {staleAt !== undefined ? <ProjectRowsStaleLine testID="machine-project-terminals-stale" asOf={staleAt} /> : null}
        {roots.map(ref => <MachineProjectTerminalRow key={ref.id} workspaceRef={ref} />)}
    </ItemGroup>;
}

function MachineProjectTerminalRow({ workspaceRef }: Readonly<{ workspaceRef: WorkspaceRefV1 }>) {
    const router = useRouter();
    const address = React.useMemo(() => workspaceAddressFromRefV2(workspaceRef), [workspaceRef]);
    const admitted = useProjectTerminalScope(buildProjectPaneScopeId(workspaceRef.id, workspaceRef.serverId), address);
    return <Item testID={`machine-project-terminal-${workspaceRef.id}`}
        title={resolveWorkspaceRefDisplayName(workspaceRef)} subtitle={workspaceRef.rootPath} disabled={!admitted}
        onPress={admitted ? () => {
            if (!admitted.lifetime.isCurrent()) return;
            router.push(resolveProjectRoutePathForSurface({ workspaceRefId: admitted.workspace.workspaceId,
                serverId: admitted.workspace.serverId, surface: 'terminal', routeParams: { right: 'terminal' } }) as never);
        } : undefined} />;
}
