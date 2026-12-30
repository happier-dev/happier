import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Button, EmptyState, ErrorState, Icon, Item, ItemGroup, List, LoadingState, Stack, Text, usePluginSurfaceActivity } from '@happier-dev/plugin-ui';
import { useProjectFolderAudienceGroupNames } from '@happier-dev/plugin-ui/advanced';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 as folderActions, isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type { PluginUiActionResultFor, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { withoutRepoBuildHistory } from '../../artifacts/designRepoBuildSource.js';
import { DesignCreateFolderSheet } from './DesignCreateFolderSheet.js';
import { errorText } from './designNativeActions.js';
import { say } from '../designText.js';
import { designCount } from './designCatalog.js';

type Folder = PluginUiActionResultFor<typeof folderActions.list>['folders'][number];
type Artifacts = PluginUiActionResultFor<'artifact.list'>;
type FolderRead = Readonly<{ folders: readonly Folder[]; pending: boolean; issue?: string }>;
type ArtifactRead = Readonly<{ folderId: string; page?: Artifacts; pending: boolean; issue?: string }>;
const folderKey = (folder: Folder) => folder.id;
const artifactKey = (artifact: Artifacts['items'][number]) => artifact.artifactId;

/** A Project's shared folders consume the admitted server summary; opening one reads its Artifacts on demand. */
export function ProjectSharedFoldersSection({ hostApi, projectKey, onOpenWork }: Readonly<{
  hostApi: PluginUiHostApi;
  projectKey: string;
  onOpenWork(artifactId: string): void;
}>) {
  const { active } = usePluginSurfaceActivity();
  const [folders, setFolders] = useState<FolderRead>({ folders: [], pending: true });
  const audienceGrants = useMemo(() => folders.folders.flatMap(folder => folder.summary?.audience ?? []), [folders.folders]);
  const groupNames = useProjectFolderAudienceGroupNames(audienceGrants);
  const [attempt, reload] = useReducer((value: number) => value + 1, 0);
  const [selected, setSelected] = useState<string>();
  const [artifacts, setArtifacts] = useState<ArtifactRead>();
  const artifactRequest = useRef<AbortSignal | null>(null);
  const [artifactAttempt, reloadArtifacts] = useReducer((value: number) => value + 1, 0);
  const [creating, setCreating] = useState(false);
  const [issue, setIssue] = useState<string>();

  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    setFolders(previous => ({ ...previous, pending: true, issue: undefined }));
    void hostApi.executeAction(folderActions.list, { projectKey, includeSummary: '1' }, { signal: request.signal })
      .then(result => {
        if (!request.signal.aborted) setFolders({ folders: result.folders, pending: false });
      })
      .catch(async (error: unknown) => {
        const issue = await errorText(hostApi, error, say('plugins.design.ui.sharedFoldersCouldNotBe', 'Shared folders could not be listed.'), request.signal);
        if (!request.signal.aborted) setFolders({ folders: [], pending: false, issue });
      });
    return () => request.abort();
  }, [active, attempt, hostApi, projectKey]);

  useEffect(() => {
    if (!active || !selected) return;
    const request = new AbortController();
    artifactRequest.current = request.signal;
    setArtifacts({ folderId: selected, pending: true });
    void hostApi.executeAction('artifact.list', { sharedFolderId: selected }, { signal: request.signal })
      .then(withoutRepoBuildHistory)
      .then(page => {
        if (!request.signal.aborted) setArtifacts({ folderId: selected, page, pending: false });
      })
      .catch(async (error: unknown) => {
        const issue = await errorText(hostApi, error, say('plugins.design.ui.theFoldersArtifactsCouldNot', 'The folder’s Artifacts could not be listed.'), request.signal);
        if (!request.signal.aborted) setArtifacts({ folderId: selected, pending: false, issue });
      });
    return () => request.abort();
  }, [active, artifactAttempt, hostApi, selected]);

  const create = async (name: string) => {
    const result = await hostApi.executeAction(folderActions.create, { projectKey, name });
    // The mounted host presents its approval receipt and owns continuation; no folder exists to refresh yet.
    if (isPluginActionApprovalRequestCreated(result)) return;
    reload();
  };
  const loadMore = async () => {
    const cursor = artifacts?.page?.nextCursor;
    const signal = artifactRequest.current;
    if (!active || !selected || !cursor || artifacts.pending || !signal || signal.aborted) return;
    const folderId = selected;
    setArtifacts(previous => previous?.folderId === folderId ? { ...previous, pending: true, issue: undefined } : previous);
    try {
      const page = withoutRepoBuildHistory(await hostApi.executeAction('artifact.list', { sharedFolderId: folderId, cursor }, { signal }));
      if (signal.aborted) return;
      setArtifacts(previous => previous?.folderId === folderId ? { folderId, pending: false,
        page: { ...page, items: [...(previous.page?.items ?? []), ...page.items] } } : previous);
    } catch (error) {
      const issue = await errorText(hostApi, error, say('plugins.design.ui.theFoldersArtifactsCouldNot', 'The folder’s Artifacts could not be listed.'), signal);
      if (signal.aborted) return;
      setArtifacts(previous => previous?.folderId === folderId ? { ...previous, pending: false, issue } : previous);
    }
  };
  const openResource = useCallback((resource: Parameters<PluginUiHostApi['openResource']>[0]) => {
    setIssue(undefined);
    void hostApi.openResource(resource).catch(async (error: unknown) => setIssue(await errorText(hostApi, error, say('plugins.design.ui.theItemCouldNotBe', 'The item could not be opened.'))));
  }, [hostApi]);
  const renderFolder = useCallback((folder: Folder) => {
    const audience = folder.summary?.audience.map(row => row.principal.kind === 'group'
      ? groupNames.get(row.principal.groupId) : row.display.name ?? row.display.username)
      .filter(Boolean).join(', ');
    const subtitle = folder.summary
      ? [designCount(folder.summary.itemCount, 'item'), audience && say('plugins.design.ui.sharedWithNames', 'shared with {names}', { names: audience })].filter(Boolean).join(' · ')
      : undefined;
    return <Item title={folder.name} subtitle={subtitle} icon={<Icon name="folder" />} showChevron onPress={() => setSelected(folder.id)} />;
  }, [groupNames]);
  const renderArtifact = useCallback((artifact: Artifacts['items'][number]) => (
    <Item title={typeof artifact.header.title === 'string' ? artifact.header.title : say('plugins.design.ui.untitledArtifact', 'Untitled Artifact')} showChevron
      onPress={() => artifact.header.kind === DESIGN_WORK_ARTIFACT_KIND_V1
        ? onOpenWork(artifact.artifactId)
        : openResource({ kind: 'artifact', artifactId: artifact.artifactId })} />
  ), [onOpenWork, openResource]);
  const folder = folders.folders.find(entry => entry.id === selected);
  const current = artifacts?.folderId === selected ? artifacts : undefined;

  return <Stack gap="small">
    <ItemGroup title={say('plugins.design.ui.sharedFolders', 'Shared folders')}
      description={say('plugins.design.ui.yourFoldersSharedHere', 'Your folders, shared with people in this Project. Items inside reach everyone the folder reaches.')}
      action={<Button title={say('plugins.design.ui.newSharedFolder', 'New shared folder')} size="small" variant="plain" icon={<Icon name="folder" size="small" />} onPress={() => setCreating(true)} />}>
      <List accessibilityLabel={say('plugins.design.ui.sharedFolders', 'Shared folders')} items={folders.folders} keyForItem={folderKey} renderItem={renderFolder} />
      {folders.issue ? <ErrorState layout="line" title={say('plugins.design.ui.sharedFoldersCouldNotBeListed', 'Shared folders could not be listed')} description={folders.issue} onRetry={reload} />
        : folders.pending ? <LoadingState layout="line" title={say('plugins.design.ui.loadingSharedFolders', 'Loading shared folders')} />
          : folders.folders.length === 0 ? <EmptyState layout="line" title={say('plugins.design.ui.noSharedFoldersYet', 'No shared folders yet')} /> : null}
    </ItemGroup>
    {folder ? <ItemGroup title={folder.name} action={<Button title={say('plugins.design.ui.share', 'Share')} size="small" variant="plain"
      onPress={() => openResource({ kind: 'artifact_shared_folder', presentation: 'share', folder: { id: folder.id, name: folder.name } })} />}>
      {current?.page ? <>
        <List accessibilityLabel={say('plugins.design.ui.folderArtifacts', 'Folder Artifacts')} items={current.page.items} keyForItem={artifactKey} renderItem={renderArtifact} />
        {current.page.items.length === 0 ? <EmptyState layout="line" title={say('plugins.design.ui.noArtifactsInThisFolder', 'No Artifacts in this folder')} /> : null}
        {current.page.nextCursor ? <Button title={say('plugins.design.ui.showMore', 'Show more')} size="small" variant="plain" busy={current.pending} disabled={current.pending} onPress={() => void loadMore()} /> : null}
        {current.page.sharedFolder?.coverage === 'partial' ? <Text variant="meta" tone="secondary" value={say('plugins.design.ui.someArtifactsCouldNotBe', 'Some Artifacts could not be listed.')} /> : null}
      </> : current?.issue ? null : <LoadingState layout="line" title={say('plugins.design.ui.loadingArtifacts', 'Loading Artifacts')} />}
      {current?.issue ? <ErrorState layout="line" title={say('plugins.design.ui.theFoldersArtifactsCouldNotBe', 'The folder’s Artifacts could not be listed')} description={current.issue} onRetry={reloadArtifacts} /> : null}
    </ItemGroup> : null}
    {issue ? <Text variant="meta" tone="danger" value={issue} /> : null}
    {creating ? <DesignCreateFolderSheet onClose={() => setCreating(false)} onCreate={create} /> : null}
  </Stack>;
}
