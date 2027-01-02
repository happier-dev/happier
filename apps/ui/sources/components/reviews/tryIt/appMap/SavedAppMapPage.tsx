import * as React from 'react';
import { APP_FEATURE_PAGE_FOLDER } from '@happier-dev/protocol/qa/appFeaturePageV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useIsFocused, useLocalSearchParams, useNavigation, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { readProjectRouteStringParam } from '@/components/projects/detail/projectRouteState';
import { useAddressedWorkspaceRefResolutionById } from '@/components/projects/detail/useWorkspaceRefById';
import { ProjectOpenResolutionPage } from '@/components/projects/ProjectOpenResolution';
import { resolveWorkspaceRefDisplayName } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { RouteBarTitle } from '@/components/ui/layout/RouteBarTitle';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { buildWorkspaceCacheKey, workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { t } from '@/text';
import { safeRouterBack } from '@/utils/navigation/safeRouterBack';
import { useUnsavedDraftNavigationGuard } from '@/utils/navigation/useUnsavedDraftNavigationGuard';
import { leafFolderName } from '@/utils/path/pathUtils';

import type { AppFeaturePictureChoice } from './appMapDraft';
import type { AppMapItem } from './AppMapPicture';
import { AppMapPictureSheet, pictureSheetChrome } from './AppMapPictureSheet';
import { AppMapProposal } from './AppMapProposal';
import { createAppMapProposal, effectiveAppMapEdits, type ExistingAppFeaturePage } from './appMapProposal';
import { AppMapReadWarning, appMapReadIssue } from './AppMapReadWarning';
import { useAppMapEdits } from './useAppMapEdits';
import { useAppMapKeep } from './useAppMapKeep';
import { useAppMapWriter } from './useAppMapWriter';
import { useExistingAppFeaturePages } from './useExistingAppFeaturePages';

const NO_PAGES: readonly ExistingAppFeaturePage[] = [];
const NO_EDITS = () => [];
const SAVED = 'saved';

/** `/projects/app-map?workspaceRefId=&feature=`: the pages a project has of its app, opened in the editor that made them. */
export function SavedAppMapPage(): React.ReactElement {
    const params = useLocalSearchParams<Record<string, string | string[]>>();
    const feature = readProjectRouteStringParam(params.feature);
    const project = useAddressedWorkspaceRefResolutionById(readProjectRouteStringParam(params.workspaceRefId) ?? '', readProjectRouteStringParam(params.serverId));
    const ref = project.kind === 'resolved' ? project.ref : null;
    // What is corrected here isn't kept yet, so a credential that is only checked again closes nothing.
    const { displayBinding } = useServerCredentialAccountScopeDisplayBinding(ref?.serverId);
    if (!ref) return <ProjectOpenResolutionPage resolution={project} />;
    if (!displayBinding) return <Waiting appName={nameOf(ref)} />;
    return <SavedAppMap key={`${displayBinding.scope.accountId}:${ref.serverId}:${ref.id}`} workspaceRef={ref} lifetime={displayBinding} feature={feature} />;
}

const nameOf = (ref: WorkspaceRefV1) => leafFolderName(ref.rootPath) || resolveWorkspaceRefDisplayName(ref);

/** The page before its map is there. */
function Waiting({ appName, children }: Readonly<{ appName: string; children?: React.ReactNode }>) {
    const title = t('appMap.canDo', { app: appName });
    return <>
        <RouteBarTitle title={title} />
        <ItemList pageColumn="wide" testID="app-map:waiting">
            <PageHeader title={title} testID="app-map:header" />
            <PageContentColumn>{children ?? <SurfaceStateCard testID="app-map:loading" kind="loading" size="line" title={t('common.loading')} />}</PageContentColumn>
        </ItemList>
    </>;
}

function SavedAppMap({ feature, lifetime, workspaceRef }: Readonly<{ workspaceRef: WorkspaceRefV1; lifetime: ServerAccountScopeLifetime; feature: string | null }>) {
    const router = useRouter();
    const navigation = useNavigation();
    const project = workspaceScopeFromProject(workspaceRef, workspaceRef.rootPath);
    // The Project list is read again now and then; the same folder is not a new one.
    const scope = React.useMemo(() => project, [buildWorkspaceCacheKey(project)]); // eslint-disable-line react-hooks/exhaustive-deps
    const appName = nameOf(workspaceRef);
    const [attempt, setAttempt] = React.useState(0);
    const again = useEventCallback(() => setAttempt(count => count + 1));
    const { unread, writer } = useAppMapWriter({ lifetime, scope, active: useIsFocused(), attempt });
    // Read once for the whole visit: what is corrected here is compared with what stood in the project when it was opened.
    const existing = useExistingAppFeaturePages({ scope, active: true, attempt });
    const pages = existing?.state === 'ready' ? existing.pages : NO_PAGES;
    const issue = appMapReadIssue(existing);
    const canKeep = existing?.state === 'ready';

    const { edits, edit, discard } = useAppMapEdits({ noticeKey: `app-map:${workspaceRef.id}`, initial: NO_EDITS });
    const proposal = React.useMemo(() => createAppMapProposal({ existing: pages, discoveries: [], edits }), [edits, pages]);
    const items = React.useMemo((): AppMapItem[] => proposal.features.map(({ joined, page }) => ({ page, joined: joined !== undefined,
        picture: page.picture ? { kind: 'workspace', scope, filePath: `${APP_FEATURE_PAGE_FOLDER}/${page.picture.file}` } : null })), [proposal.features, scope]);
    const { changes, keep, outcome } = useAppMapKeep({ lifetime, scope, writer, canKeep, appName, pages, proposal, items, onReadAgain: again });

    const openPicture = useEventCallback((name: string) => {
        const item = items.find(({ page }) => page.name === name);
        if (!item?.picture) return;
        Modal.show({ component: AppMapPictureSheet, chrome: pictureSheetChrome(item.page.title), props: { title: item.page.title, words: item.page.worksWhen,
            options: [{ key: SAVED, choice: undefined, source: item.picture }], current: SAVED, writer,
            // Only its recording had other moments, so a picture that is left out comes back by taking that back.
            onUse: (choice: AppFeaturePictureChoice | null | undefined) => { if (choice === null) edit({ kind: 'picture', name, cover: null }, { text: t('appMap.noPicture') }); } } });
    });
    const leave = useEventCallback(() => safeRouterBack({ router, fallbackHref: `/projects/${encodeURIComponent(workspaceRef.id)}?serverId=${encodeURIComponent(workspaceRef.serverId)}` }));
    const { requestLeave } = useUnsavedDraftNavigationGuard({ navigation, isDirty: !outcome && (canKeep ? changes : effectiveAppMapEdits(edits).length > 0),
        onDiscard: discard, onLeave: leave, tag: 'SavedAppMapPage.beforeRemove' });

    if (outcome) return <>{outcome}</>;
    if (existing === null) return <Waiting appName={appName} />;
    if (existing.state !== 'ready') return <Waiting appName={appName}><AppMapReadWarning testID="app-map:unread" issue={issue ?? {}} onRetry={again} /></Waiting>;
    return <AppMapProposal appName={appName} items={items} writer={writer} changes={changes} saved={{ startWith: feature, onReadAgain: again }} stopped={null}
        readIssue={unread ? undefined : issue} unread={unread ? again : null} enterFrom={null} onEdit={edit} onOpenPicture={openPicture} onKeep={keep} onLeave={requestLeave} />;
}
