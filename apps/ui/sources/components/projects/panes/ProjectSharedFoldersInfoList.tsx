import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { ArtifactSharedFolderListResponseV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { VirtualizedItemList } from '@/components/ui/lists/VirtualizedItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useResourceGrantGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { showSharedFolderShareSheet } from '@/components/sharing/folders/showSharedFolderShareSheet';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { useProjectSharedFolders } from './useProjectSharedFolders';

type Folder = ArtifactSharedFolderListResponseV1['folders'][number];
const folderKey = (folder: Folder) => folder.id;

/** One Project-info scroller: the existing facts/availability followed by virtualized folder summaries. */
export function ProjectSharedFoldersInfoList(props: Readonly<{
    serverId: string;
    projectKey: string | null;
    children: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const { scope, folders, pending, failure, reload } = useProjectSharedFolders(props.serverId, props.projectKey);
    const audience = React.useMemo(() => folders.flatMap(folder => folder.summary?.audience ?? []), [folders]);
    const groupNames = useResourceGrantGroupDisplayNames({ scope, grants: audience });
    const rowPresentation = React.useMemo(() => ({ groupNames, viewerAccountId: scope?.accountId }), [groupNames, scope?.accountId]);
    const renderFolder = React.useCallback(({ item, index }: Readonly<{ item: Folder; index: number }>) => {
        const summary = item.summary;
        const names = summary ? [item.ownerAccountId === scope?.accountId ? t('shareSheet.you') : t('shareSheet.owner'),
            ...summary.audience.map(row => presentSharePrincipal({ ref: row.principal,
                name: row.principal.kind === 'group' ? groupNames.get(row.principal.groupId) : row.display.name,
                username: row.display.username, viewerAccountId: scope?.accountId,
            }).displayName)] : [];
        return <ItemGroup header="none" surface="none" virtualizedSegment={{ first: index === 0, last: index === folders.length - 1 }}>
            <Item testID={`project-shared-folder.${item.id}`} title={item.name} subtitleLines={0}
                onPress={scope ? event => showSharedFolderShareSheet({
                    scope, folder: item, anchor: resolvePressTriggerAnchor(event), onFolderChanged: reload,
                }) : undefined}
                {...(summary ? { subtitle: `${t('promptLibrary.folderUsageCount', { count: summary.itemCount })} · ${names.join(', ')}` } : {})} />
        </ItemGroup>;
    }, [folders.length, groupNames, reload, scope]);
    return <VirtualizedItemList testID="project-details-workspace-info" data={folders} keyExtractor={folderKey}
        renderItem={renderFolder} extraData={rowPresentation} contentContainerStyle={{ paddingTop: theme.space.s12 }}
        ListHeaderComponent={<>
            {props.children}
            <ItemGroup testID="project-shared-folders" title={t('shareSheet.folders.title')} surface="none"
                action={<SectionActionButton testID="project-shared-folders.refresh" title={t('common.refresh')}
                    onPress={reload} disabled={pending} />}>
                {failure ? <SurfaceStateCard testID="project-shared-folders.error" kind="error" size="line"
                    title={resolveActionExecutionFailureMessage(failure, t('errors.operationFailed')) ?? t('errors.operationFailed')}
                    action={{ label: t('common.retry'), onPress: reload }} />
                    : folders.length === 0 ? <SurfaceStateCard size="line" kind={pending ? 'loading' : 'empty'}
                        title={pending ? t('common.loading') : t('promptLibrary.foldersEmptyTitle')} /> : null}
            </ItemGroup>
        </>} />;
}
