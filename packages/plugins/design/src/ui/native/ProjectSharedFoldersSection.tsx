import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Button, EmptyState, ErrorState, Item, ItemGroup, List, LoadingState, Stack, Text, usePluginSurfaceActivity } from '@happier-dev/plugin-ui';
import { useProjectFolderAudienceGroupNames } from '@happier-dev/plugin-ui/advanced';
import { SHARED_ARTIFACT_FOLDER_ACTION_IDS_V1 as folderActions, isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import type { PluginUiActionResultFor, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DesignCreateFolderSheet } from './DesignCreateFolderSheet.js';
import { errorText } from './designNativeActions.js';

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
      .catch((error: unknown) => {
        if (!request.signal.aborted) setFolders({ folders: [], pending: false,
          issue: errorText(error, 'Shared folders could not be listed.') });
      });
    return () => request.abort();
  }, [active, attempt, hostApi, projectKey]);

  useEffect(() => {
    if (!active || !selected) return;
    const request = new AbortController();
    artifactRequest.current = request.signal;
    setArtifacts({ folderId: selected, pending: true });
    void hostApi.executeAction('artifact.list', { sharedFolderId: selected }, { signal: request.signal })
      .then(page => {
        if (!request.signal.aborted) setArtifacts({ folderId: selected, page, pending: false });
      })
      .catch((error: unknown) => {
        if (!request.signal.aborted) setArtifacts({ folderId: selected, pending: false,
          issue: errorText(error, 'The folder’s Artifacts could not be listed.') });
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
      const page = await hostApi.executeAction('artifact.list', { sharedFolderId: folderId, cursor }, { signal });
      if (signal.aborted) return;
      setArtifacts(previous => previous?.folderId === folderId ? { folderId, pending: false,
        page: { ...page, items: [...(previous.page?.items ?? []), ...page.items] } } : previous);
    } catch (error) {
      if (signal.aborted) return;
      setArtifacts(previous => previous?.folderId === folderId ? { ...previous, pending: false,
        issue: errorText(error, 'The folder’s Artifacts could not be listed.') } : previous);
    }
  };
  const openResource = useCallback((resource: Parameters<PluginUiHostApi['openResource']>[0]) => {
    setIssue(undefined);
    void hostApi.openResource(resource).catch((error: unknown) => setIssue(errorText(error, 'The item could not be opened.')));
  }, [hostApi]);
  const renderFolder = useCallback((folder: Folder) => {
    const audience = folder.summary?.audience.map(row => row.principal.kind === 'group'
      ? groupNames.get(row.principal.groupId) : row.display.name ?? row.display.username)
      .filter(Boolean).join(', ');
    const subtitle = folder.summary ? `${folder.summary.itemCount} ${folder.summary.itemCount === 1 ? 'item' : 'items'}${audience ? ` · ${audience}` : ''}` : undefined;
    return <Item title={folder.name} subtitle={subtitle} showChevron onPress={() => setSelected(folder.id)} />;
  }, [groupNames]);
  const renderArtifact = useCallback((artifact: Artifacts['items'][number]) => (
    <Item title={typeof artifact.header.title === 'string' ? artifact.header.title : 'Untitled Artifact'} showChevron
      onPress={() => artifact.header.kind === DESIGN_WORK_ARTIFACT_KIND_V1
        ? onOpenWork(artifact.artifactId)
        : openResource({ kind: 'artifact', artifactId: artifact.artifactId })} />
  ), [onOpenWork, openResource]);
  const folder = folders.folders.find(entry => entry.id === selected);
  const current = artifacts?.folderId === selected ? artifacts : undefined;

  return <Stack gap="small">
    <ItemGroup title="Shared folders" action={<Button title="New shared folder" size="small" variant="plain" onPress={() => setCreating(true)} />}>
      <List accessibilityLabel="Shared folders" items={folders.folders} keyForItem={folderKey} renderItem={renderFolder} />
      {folders.issue ? <ErrorState layout="line" title="Shared folders could not be listed" description={folders.issue} onRetry={reload} />
        : folders.pending ? <LoadingState layout="line" title="Loading shared folders" />
          : folders.folders.length === 0 ? <EmptyState layout="line" title="No shared folders yet" /> : null}
    </ItemGroup>
    {folder ? <ItemGroup title={folder.name} action={<Button title="Share" size="small" variant="plain"
      onPress={() => openResource({ kind: 'artifact_shared_folder', presentation: 'share', folder: { id: folder.id, name: folder.name } })} />}>
      {current?.page ? <>
        <List accessibilityLabel="Folder Artifacts" items={current.page.items} keyForItem={artifactKey} renderItem={renderArtifact} />
        {current.page.items.length === 0 ? <EmptyState layout="line" title="No Artifacts in this folder" /> : null}
        {current.page.nextCursor ? <Button title="Show more" size="small" variant="plain" busy={current.pending} disabled={current.pending} onPress={() => void loadMore()} /> : null}
        {current.page.sharedFolder?.coverage === 'partial' ? <Text variant="meta" tone="secondary" value="Some Artifacts could not be listed." /> : null}
      </> : current?.issue ? null : <LoadingState layout="line" title="Loading Artifacts" />}
      {current?.issue ? <ErrorState layout="line" title="The folder’s Artifacts could not be listed" description={current.issue} onRetry={reloadArtifacts} /> : null}
    </ItemGroup> : null}
    {issue ? <Text variant="meta" tone="danger" value={issue} /> : null}
    {creating ? <DesignCreateFolderSheet onClose={() => setCreating(false)} onCreate={create} /> : null}
  </Stack>;
}
