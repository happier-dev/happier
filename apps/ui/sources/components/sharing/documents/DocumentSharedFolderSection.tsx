import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ArtifactSharedFolderV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import type { ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { showSharedFolderShareSheet } from '@/components/sharing/folders/showSharedFolderShareSheet';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import {
  createArtifactSharedFolder,
  listArtifactSharedFolders,
  placeArtifactInSharedFolder,
  previewArtifactSharedFolderPlacement,
  readArtifactSharedFolderPlacement,
} from '@/sync/api/artifacts/apiArtifactSharedFolders';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

export type DocumentSharedFolderSectionProps = Readonly<{
  scope: ServerAccountScope;
  artifactId: string;
  editable: boolean;
  projectKey?: string;
}>;

function accessLevelLabel(access: ResourceContributedAccessLevelV1): string {
  switch (access) {
    case 'view': return t('shareSheet.folders.levels.canView');
    case 'comment': return t('shareSheet.folders.levels.canComment');
    case 'edit': return t('shareSheet.folders.levels.canEdit');
    case 'admin': return t('shareSheet.folders.levels.admin');
  }
}

/**
 * Shared-folder placement & inherited-access visibility for one Artifact (Plan B UB5):
 * - Readers see `Via <folder>` without move controls.
 * - Owners preview placement before moving, confirm named access loss when any person loses
 *   inherited access, commit changed-pair E2EE keys, and get a one-step Undo back to the prior folder.
 * - Owners make the first shared folder here, and open the folder's own share sheet ("Change on folder").
 */
export function DocumentSharedFolderSection(
  props: DocumentSharedFolderSectionProps,
): React.ReactElement | null {
  const { scope, artifactId, editable, projectKey } = props;
  const { serverId, accountId } = scope;
  const [loaded, setLoaded] = React.useState(false);
  const [available, setAvailable] = React.useState(true);
  const [currentFolder, setCurrentFolder] = React.useState<ArtifactSharedFolderV1 | null>(null);
  const [folders, setFolders] = React.useState<readonly ArtifactSharedFolderV1[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [undoFolderId, setUndoFolderId] = React.useState<string | null | undefined>(undefined);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    const requestScope: ServerAccountScope = { serverId, accountId };
    const controller = new AbortController();
    let cancelled = false;
    setLoaded(false);
    setErrorMessage(null);
    void Promise.all([
      readArtifactSharedFolderPlacement(requestScope, artifactId, controller.signal),
      editable ? listArtifactSharedFolders(requestScope, projectKey ? { projectKey } : undefined, controller.signal) : Promise.resolve(null),
    ]).then(([placement, listed]) => {
      if (cancelled) return;
      if (!placement.ok) {
        if (placement.code === 'unavailable' || placement.code === 'artifact_folder_not_found') {
          setAvailable(false);
        } else {
          setErrorMessage(t('common.error'));
        }
        setLoaded(true);
        return;
      }
      setAvailable(true);
      setCurrentFolder(placement.value.folder);
      if (listed?.ok) setFolders(listed.value);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [accountId, artifactId, editable, projectKey, serverId]);

  const moveTo = React.useCallback(
    async (targetFolderId: string | null, options?: Readonly<{ skipPreview?: boolean }>) => {
      if (busy) return;
      setBusy(true);
      setErrorMessage(null);
      const previousFolderId = currentFolder?.id ?? null;
      try {
        if (!options?.skipPreview) {
          const preview = await previewArtifactSharedFolderPlacement(scope, artifactId, targetFolderId);
          if (!preview.ok) {
            setErrorMessage(t('common.error'));
            return;
          }
          const affectedPeople = [
            ...preview.value.accessLost.map((person) => person.displayName?.trim() || person.accountId),
            ...(preview.value.accessDowngraded ?? []).map((person) => {
              const name = person.displayName?.trim() || person.accountId;
              return `${name} (${accessLevelLabel(person.fromAccess)} → ${accessLevelLabel(person.toAccess)})`;
            }),
          ];
          if (affectedPeople.length > 0) {
            const names = affectedPeople.join(', ');
            const confirmed = await Modal.confirm(
              currentFolder
                ? t('shareSheet.folders.moveOut.title', { name: currentFolder.name })
                : t('common.confirm'),
              t('shareSheet.folders.moveOut.message'),
              {
                destructive: true,
                confirmText: t('shareSheet.folders.moveOut.confirm'),
                facts: [{ label: t('shareSheet.folders.moveOut.loses'), value: names }],
              },
            );
            if (!confirmed) return;
          }
        }
        const placed = await placeArtifactInSharedFolder(scope, artifactId, targetFolderId);
        if (!placed.ok) {
          setErrorMessage(t('common.error'));
          return;
        }
        setCurrentFolder(placed.value.folder);
        setUndoFolderId(options?.skipPreview ? undefined : previousFolderId);
        if (placed.value.keyPreparation.failedArtifactIds.length > 0) {
          setErrorMessage(t('common.error'));
        }
      } finally {
        setBusy(false);
      }
    },
    [artifactId, busy, currentFolder, scope],
  );

  const createFolder = React.useCallback(async () => {
    if (busy) return;
    const name = (await Modal.prompt(t('shareSheet.folders.newFolderTitle'), t('shareSheet.folders.newFolderMessage'), {
      placeholder: t('shareSheet.folders.namePlaceholder'),
      confirmText: t('shareSheet.folders.create'),
    }))?.trim();
    if (!name) return;
    setBusy(true);
    setErrorMessage(null);
    const created = await createArtifactSharedFolder(scope, { name, ...(projectKey ? { projectKey } : {}) });
    setBusy(false);
    if (!created.ok) {
      setErrorMessage(t('shareSheet.folders.errors.failed'));
      return;
    }
    setFolders((previous) => [...previous, created.value]);
    await moveTo(created.value.id);
  }, [busy, moveTo, projectKey, scope]);

  const canManageCurrent = currentFolder?.access === 'owner' || currentFolder?.access === 'admin';
  const openCurrentFolderSharing = React.useCallback((event?: unknown) => {
    if (!currentFolder) return;
    const anchor = resolvePressTriggerAnchor(event);
    showSharedFolderShareSheet({
      scope,
      folder: currentFolder,
      ...(anchor ? { anchor } : {}),
      onFolderChanged: (folder) => setCurrentFolder((previous) => (previous?.id === folder.id ? folder : previous)),
    });
  }, [currentFolder, scope]);

  if (!loaded || !available) return null;
  if (!editable) {
    if (!currentFolder) return null;
    return (
      <ItemGroup testID="document-shared-folder.section">
        <Item
          testID="document-shared-folder.via"
          title={t('shareSheet.folders.via', { name: currentFolder.name })}
          mode="info"
          showChevron={false}
        />
      </ItemGroup>
    );
  }

  const destinations = folders.filter((folder) => folder.id !== currentFolder?.id);
  return (
    <ItemGroup title={t('shareSheet.folders.section')} testID="document-shared-folder.section">
      {currentFolder ? (
        <Item
          testID="document-shared-folder.current"
          title={t('shareSheet.folders.via', { name: currentFolder.name })}
          showChevron={false}
          rightElement={
            <View style={styles.actions}>
              {canManageCurrent ? (
                <RoundButton
                  display="inverted"
                  size="small"
                  title={t('shareSheet.folders.changeOnFolder')}
                  testID="document-shared-folder.change-on-folder"
                  disabled={busy}
                  onPress={openCurrentFolderSharing}
                />
              ) : null}
              <RoundButton
                display="inverted"
                size="small"
                title={t('common.remove')}
                testID="document-shared-folder.remove"
                disabled={busy}
                onPress={() => void moveTo(null)}
              />
            </View>
          }
        />
      ) : null}
      {destinations.map((folder) => (
        <Item
          key={folder.id}
          testID={`document-shared-folder.option.${folder.id}`}
          title={folder.name}
          disabled={busy}
          showChevron={false}
          onPress={() => void moveTo(folder.id)}
        />
      ))}
      <Item
        testID="document-shared-folder.create"
        title={t('shareSheet.folders.newFolder')}
        showChevron={false}
        disabled={busy}
        onPress={() => void createFolder()}
      />
      {undoFolderId !== undefined ? (
        <View style={styles.undoRow}>
          <RoundButton
            display="secondary"
            size="normal"
            title={t('common.undo')}
            testID="document-shared-folder.undo"
            disabled={busy}
            onPress={() => void moveTo(undoFolderId, { skipPreview: true })}
          />
        </View>
      ) : null}
      {errorMessage ? (
        <SurfaceStateCard
          kind="error"
          size="line"
          testID="document-shared-folder.error"
          title={errorMessage}
        />
      ) : null}
    </ItemGroup>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  undoRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s8,
  },
}));
