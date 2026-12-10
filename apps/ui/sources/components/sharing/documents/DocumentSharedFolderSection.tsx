import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ArtifactSharedFolderV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import {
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

/**
 * Shared-folder placement & inherited-access visibility for one Artifact (Plan B UB5):
 * - Readers see `Via <folder>` without move controls.
 * - Owners preview placement before moving, confirm named access loss when any person loses
 *   inherited access, commit changed-pair E2EE keys, and get a one-step Undo back to the prior folder.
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
          if (preview.value.accessLost.length > 0) {
            const names = preview.value.accessLost
              .map((person) => person.displayName?.trim() || person.accountId)
              .join(', ');
            const confirmed = await Modal.confirm(
              t('common.confirm'),
              `${names}`,
              { destructive: true },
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
    [artifactId, busy, currentFolder?.id, scope],
  );

  if (!loaded || !available) return null;
  if (!editable) {
    if (!currentFolder) return null;
    return (
      <ItemGroup testID="document-shared-folder.section">
        <Item
          testID="document-shared-folder.via"
          title={currentFolder.name}
          detail="Via"
          mode="info"
          showChevron={false}
        />
      </ItemGroup>
    );
  }

  const destinations = folders.filter((folder) => folder.id !== currentFolder?.id);
  if (!currentFolder && destinations.length === 0 && undoFolderId === undefined && !errorMessage) {
    return null;
  }
  return (
    <ItemGroup testID="document-shared-folder.section">
      {currentFolder ? (
        <Item
          testID="document-shared-folder.current"
          title={currentFolder.name}
          detail="Via"
          showChevron={false}
          rightElement={
            <RoundButton
              display="secondary"
              size="normal"
              title={t('common.remove')}
              testID="document-shared-folder.remove"
              disabled={busy}
              onPress={() => void moveTo(null)}
            />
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
  undoRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s8,
  },
}));
