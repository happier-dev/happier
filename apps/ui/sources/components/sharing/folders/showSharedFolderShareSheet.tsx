import * as React from 'react';
import type { ArtifactSharedFolderV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { ShareSheet } from '@happier-dev/plugin-ui/components';

import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { CustomModalInjectedProps } from '@/modal/types';
import {
  listArtifactSharedFolders,
  reparentArtifactSharedFolder,
} from '@/sync/api/artifacts/apiArtifactSharedFolders';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { presentShareSheet, type ShareSheetAnchor } from '../presentShareSheet';
import type { ShareSheetAdapter, ShareUiError } from '../shareSheetTypes';
import {
  presentSharedFolderFailure,
  useSharedFolderShareController,
} from './useSharedFolderShareController';

function createSharedFolderShareAdapter(): ShareSheetAdapter {
  return {
    namespace: 'shared-folder-share',
    title: t('shareSheet.folders.title'),
    description: t('shareSheet.folders.description'),
    footnote: t('shareSheet.folders.footnote'),
    levels: {
      view: {
        label: t('shareSheet.folders.levels.canView'),
        help: t('shareSheet.folders.help.view'),
      },
      comment: {
        label: t('shareSheet.folders.levels.canComment'),
        help: t('shareSheet.folders.help.comment'),
      },
      edit: {
        label: t('shareSheet.folders.levels.canEdit'),
        help: t('shareSheet.folders.help.edit'),
      },
      admin: {
        label: t('shareSheet.folders.levels.admin'),
        help: t('shareSheet.folders.help.admin'),
      },
    },
    notes: [
      t('shareSheet.folders.notes.higherWins'),
      t('shareSheet.folders.notes.sealed'),
    ],
  };
}

const MANAGEABLE_DESTINATION = new Set<ArtifactSharedFolderV1['access']>([
  'owner',
  'admin',
  'edit',
]);

/** Where the folder sits: the top level or another shared folder the person can add to. The server refuses cycles. */
function SharedFolderParentSection(
  props: Readonly<{
    scope: ServerAccountScope;
    folder: ArtifactSharedFolderV1;
    onMoved: (folder: ArtifactSharedFolderV1) => void;
  }>,
): React.ReactElement | null {
  const { scope, folder, onMoved } = props;
  const [folders, setFolders] = React.useState<
    readonly ArtifactSharedFolderV1[] | null
  >(null);
  const [busy, setBusy] = React.useState(false);
  const [issue, setIssue] = React.useState<ShareUiError | null>(null);
  React.useEffect(() => {
    const controller = new AbortController();
    void listArtifactSharedFolders(
      scope,
      folder.projectKey ? { projectKey: folder.projectKey } : undefined,
      controller.signal,
    ).then((result) => {
      if (!controller.signal.aborted) setFolders(result.ok ? result.value : []);
    });
    return () => controller.abort();
  }, [folder.projectKey, scope]);
  const destinations = (folders ?? []).filter(
    (entry) =>
      entry.id !== folder.id && MANAGEABLE_DESTINATION.has(entry.access),
  );
  if (
    folders === null ||
    (destinations.length === 0 && folder.parentId === null)
  )
    return null;
  const moveTo = async (parentId: string | null) => {
    if (busy || parentId === folder.parentId) return;
    setBusy(true);
    setIssue(null);
    try {
      const result = await reparentArtifactSharedFolder(
        scope,
        folder.id,
        parentId,
      );
      if (!result.ok) {
        setIssue(presentSharedFolderFailure(result.code));
        return;
      }
      onMoved(result.value.folder);
      if (result.value.keyPreparation.failedArtifactIds.length > 0) {
        setIssue({
          code: 'artifact_folder_keys_pending',
          message: t('shareSheet.folders.errors.keysPending'),
          retryable: false,
        });
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <ItemGroup
      title={t('shareSheet.folders.inside')}
      testID="shared-folder-share.parent"
    >
      <Item
        testID="shared-folder-share.parent.top"
        title={t('shareSheet.folders.topLevel')}
        showChevron={false}
        selected={folder.parentId === null}
        disabled={busy}
        onPress={() => void moveTo(null)}
      />
      {destinations.map((entry) => (
        <Item
          key={entry.id}
          testID={`shared-folder-share.parent.${entry.id}`}
          title={entry.name}
          showChevron={false}
          selected={folder.parentId === entry.id}
          disabled={busy}
          onPress={() => void moveTo(entry.id)}
        />
      ))}
      {issue ? (
        <SurfaceStateCard
          kind="error"
          size="line"
          testID="shared-folder-share.parent.error"
          title={issue.message}
        />
      ) : null}
    </ItemGroup>
  );
}

export type SharedFolderShareSheetProps = Readonly<{
  scope: ServerAccountScope;
  folderId: string;
  onRequestClose?: () => void;
  onFolderChanged?: (folder: ArtifactSharedFolderV1) => void;
}>;

/** The one share sheet for a shared folder: its audience reaches everything in it, now and later. */
export function SharedFolderShareSheet(
  props: SharedFolderShareSheetProps,
): React.ReactElement {
  const share = useSharedFolderShareController({
    scope: props.scope,
    folderId: props.folderId,
  });
  const [adapter] = React.useState(createSharedFolderShareAdapter);
  const { replaceFolder } = share;
  const onFolderChanged = props.onFolderChanged;
  const moved = React.useCallback(
    (folder: ArtifactSharedFolderV1) => {
      replaceFolder(folder);
      onFolderChanged?.(folder);
    },
    [onFolderChanged, replaceFolder],
  );
  return (
    <>
      {share.issue ? (
        <SurfaceStateCard
          kind="error"
          size="line"
          testID="shared-folder-share.error"
          title={share.issue.message}
          action={
            share.issue.retryable
              ? { label: t('common.retry'), onPress: share.reload }
              : undefined
          }
        />
      ) : null}
      {share.preparingKeys.total > 0 ? (
        <SurfaceStateCard
          kind="loading"
          size="line"
          testID="shared-folder-share.sealing"
          title={t('shareSheet.folders.preparingKeys', share.preparingKeys)}
        />
      ) : null}
      {share.notice ? (
        <SurfaceStateCard
          kind="empty"
          size="line"
          testID="shared-folder-share.notice"
          title={share.notice.message}
          action={share.notice.action}
        />
      ) : null}
      <ShareSheet
        host={SHARE_SHEET_HOST}
        model={share.model}
        actions={share.actions}
        adapter={adapter}
        presentation="full"
        onRequestClose={props.onRequestClose}
        testID="shared-folder-share"
      />
      {share.folder && share.model.editable ? (
        <SharedFolderParentSection
          scope={props.scope}
          folder={share.folder}
          onMoved={moved}
        />
      ) : null}
    </>
  );
}

type SharedFolderShareModalProps = CustomModalInjectedProps &
  Omit<SharedFolderShareSheetProps, 'onRequestClose'>;

function SharedFolderShareModal(
  props: SharedFolderShareModalProps,
): React.ReactElement {
  const { onClose, setChrome: _setChrome, ...sheet } = props;
  return <SharedFolderShareSheet {...sheet} onRequestClose={onClose} />;
}

/** Opens the folder's share sheet, hung from the control that opened it on wide layouts. */
export function showSharedFolderShareSheet(
  params: Readonly<{
    scope: ServerAccountScope;
    folder: Pick<ArtifactSharedFolderV1, 'id' | 'name'>;
    anchor?: ShareSheetAnchor;
    onFolderChanged?: (folder: ArtifactSharedFolderV1) => void;
  }>,
): string {
  return presentShareSheet({
    component: SharedFolderShareModal,
    props: {
      scope: params.scope,
      folderId: params.folder.id,
      ...(params.onFolderChanged
        ? { onFolderChanged: params.onFolderChanged }
        : {}),
    },
    title: t('shareSheet.documents.shareTitle', { name: params.folder.name }),
    subtitle: t('shareSheet.folders.section'),
    testID: 'shared-folder-share-modal',
    ...(params.anchor ? { anchor: params.anchor } : {}),
  });
}
