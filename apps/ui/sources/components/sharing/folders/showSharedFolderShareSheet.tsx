import * as React from 'react';
import type { ArtifactSharedFolderV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import { ShareSheet, type SelectionListOption, type SelectionListSectionDescriptor } from '@happier-dev/plugin-ui/components';

import { retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { CustomModalInjectedProps } from '@/modal/types';
import {
  listArtifactSharedFolders,
  previewArtifactSharedFolderReparent,
  reparentArtifactSharedFolder,
} from '@/sync/api/artifacts/apiArtifactSharedFolders';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { presentShareSheet, type ShareSheetAnchor } from '../presentShareSheet';
import { sharedFolderGrantLevel } from '../resourceGrantLevels';
import type { ShareSheetAdapter, ShareUiError, ShareUiReason } from '../shareSheetTypes';
import {
  confirmSharedFolderAccessChange,
  listSharedFolderPeople,
  presentSharedFolderDestinations,
  presentSharedFolderFailure,
  presentSharedFolderListFailure,
  useSharedFolderKeyPreparationNotice,
  useSharedFolderMoveNotice,
  useSharedFolderShareController,
} from './useSharedFolderShareController';

export function sharedFolderKeyPreparationOption(notice: ShareUiReason, id: string): SelectionListOption {
  const { action, message } = notice;
  if (!action) return { id, testID: id, label: message, labelLines: 0, disabled: true };
  return {
    id,
    testID: `${id}-action`,
    label: action.label,
    subtitle: message,
    subtitleLines: 0,
    onSelect: () => { void action.onPress(); },
  };
}

function createSharedFolderShareAdapter(): ShareSheetAdapter {
  return {
    namespace: 'shared-folder-share',
    title: t('shareSheet.folders.title'),
    composition: 'people',
    summary: [{ icon: 'info', text: t('shareSheet.folders.description') }],
    levels: {
      view: sharedFolderGrantLevel('view'),
      edit: sharedFolderGrantLevel('edit'),
      admin: sharedFolderGrantLevel('admin'),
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
function useSharedFolderParentSection(
  props: Readonly<{
    scope: ServerAccountScope;
    folder: ArtifactSharedFolderV1 | null;
    onMoved: (folder: ArtifactSharedFolderV1) => void;
  }>,
): SelectionListSectionDescriptor | undefined {
  const { scope, folder, onMoved } = props;
  const { accountId, serverId } = scope;
  const editable = folder !== null;
  const [listing, setListing] = React.useState<Readonly<{
    folders: readonly ArtifactSharedFolderV1[];
    issue?: ShareUiError;
  }> | null>(null);
  const [destinationAttempt, retryDestinations] = React.useReducer((attempt: number) => attempt + 1, 0);
  const [busy, setBusy] = React.useState(false);
  const [issue, setIssue] = React.useState<ShareUiError | null>(null);
  const [gained, setGained] = React.useState('');
  const noticeKey = `shared-folder-parent:${JSON.stringify([serverId, accountId, folder?.id])}`;
  const showMoveNotice = useSharedFolderMoveNotice(noticeKey);
  const { notice: keyPreparationNotice, showKeyPreparation } = useSharedFolderKeyPreparationNotice();
  React.useEffect(() => {
    if (!editable) {
      setListing(null);
      setBusy(false);
      setIssue(null);
      return;
    }
    const controller = new AbortController();
    void listArtifactSharedFolders(
      { accountId, serverId },
      undefined,
      controller.signal,
    ).then((result) => {
      if (controller.signal.aborted) return;
      setListing(result.ok ? { folders: result.value } : { folders: [], issue: presentSharedFolderListFailure(result.code) });
    });
    return () => controller.abort();
  }, [accountId, destinationAttempt, editable, serverId]);
  if (!folder || !listing) return;
  const { folders, issue: listIssue } = listing;
  const destinations = folders.filter(
    (entry) =>
      entry.id !== folder.id && MANAGEABLE_DESTINATION.has(entry.access),
  );
  if (destinations.length === 0 && folder.parentId === null && !listIssue) return;
  const moveTo = async (parentId: string | null, undoing?: Readonly<{ restores: readonly string[] }>) => {
    if (busy || (!undoing && parentId === folder.parentId)) return;
    retirePresentationNotice(noticeKey);
    setBusy(true);
    setIssue(null);
    setGained('');
    try {
      const preview = await previewArtifactSharedFolderReparent(scope, folder.id, parentId);
      if (!preview.ok) {
        setIssue(presentSharedFolderFailure(preview.code));
        return;
      }
      const previousParent = preview.value.currentFolderId;
      const previousName = folders.find(entry => entry.id === previousParent)?.name;
      if (!await confirmSharedFolderAccessChange(previousName, preview.value)) return;
      const result = await reparentArtifactSharedFolder(scope, folder.id, parentId, undoing ? { shownAccountIds: undoing.restores } : undefined);
      if (!result.ok) {
        setIssue(presentSharedFolderFailure(result.code));
        return;
      }
      onMoved(result.value.folder);
      setGained(listSharedFolderPeople(result.value.accessGained));
      showKeyPreparation(result.value.keyPreparation, undefined, result.value.accessWaiting);
      const subject = folders.find(entry => entry.id === (result.value.folder.parentId ?? previousParent));
      if (!undoing) showMoveNotice({
        name: subject?.name ?? t('shareSheet.folders.section'),
        movedInto: result.value.folder.parentId !== null,
        gained: result.value.accessGained,
        ...(previousParent === undefined ? {} : {
          undo: () => void moveTo(previousParent, { restores: preview.value.accessLost.map(person => person.accountId) }),
        }),
      });
    } finally {
      setBusy(false);
    }
  };
  return {
    kind: 'static',
    id: 'shared-folder-share.parent',
    title: t('shareSheet.folders.inside'),
    options: [
      {
        id: 'folder-parent:top',
        testID: 'shared-folder-share.parent.top',
        label: t('shareSheet.folders.topLevel'),
        selected: folder.parentId === null,
        disabled: busy,
        onSelect: () => void moveTo(null),
      },
      ...presentSharedFolderDestinations(destinations, folders).map(({ folder: entry, label }) => ({
        id: `folder-parent:destination:${entry.id}`,
        testID: `shared-folder-share.parent.${entry.id}`,
        label,
        selected: folder.parentId === entry.id,
        disabled: busy,
        onSelect: () => void moveTo(entry.id),
      })),
      ...(listIssue ? [{
        id: 'folder-parent:list-error',
        label: listIssue.message,
        disabled: true,
        content: <SurfaceStateCard kind="error" size="line" testID="shared-folder-share.parent.list-error" title={listIssue.message}
          action={listIssue.retryable ? { label: t('common.retry'), onPress: retryDestinations } : undefined} />,
      }] : []),
      ...(issue ? [{
        id: 'folder-parent:error',
        label: issue.message,
        disabled: true,
        content: <SurfaceStateCard kind="error" size="line" testID="shared-folder-share.parent.error" title={issue.message} />,
      }] : []),
      ...(gained ? [{ id: 'folder-parent:gained', testID: 'shared-folder-share.parent.gained',
        label: t('shareSheet.folders.gained', { people: gained }), labelLines: 0, disabled: true } satisfies SelectionListOption] : []),
      ...(!busy && keyPreparationNotice ? [sharedFolderKeyPreparationOption(
        keyPreparationNotice, 'shared-folder-share.parent.keys-pending',
      )] : []),
    ],
  };
}

export type SharedFolderShareSheetProps = Readonly<{
  scope: ServerAccountScope;
  folderId: string;
  onRequestClose?: () => void;
  onFolderChanged?: () => void;
}>;

/** The one share sheet for a shared folder: its audience reaches everything in it, now and later. */
export function SharedFolderShareSheet(
  props: SharedFolderShareSheetProps,
): React.ReactElement {
  const { onFolderChanged } = props;
  const share = useSharedFolderShareController({
    scope: props.scope,
    folderId: props.folderId,
    onFolderChanged,
  });
  const [baseAdapter] = React.useState(createSharedFolderShareAdapter);
  const { replaceFolder } = share;
  const moved = React.useCallback(
    (folder: ArtifactSharedFolderV1) => {
      replaceFolder(folder);
      onFolderChanged?.();
    },
    [onFolderChanged, replaceFolder],
  );
  const parentSection = useSharedFolderParentSection({
    scope: props.scope,
    folder: share.model.editable ? share.folder : null,
    onMoved: moved,
  });
  const adapter: ShareSheetAdapter = parentSection
    ? { ...baseAdapter, sections: () => ({ trailing: [parentSection] }) }
    : baseAdapter;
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
        <SurfaceStateCard kind="empty" size="line" testID="shared-folder-share.notice"
          title={share.notice.message} action={share.notice.action} />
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

export type SharedFolderShareRequest = Readonly<{
  scope: ServerAccountScope;
  folder: Pick<ArtifactSharedFolderV1, 'id' | 'name'>;
  /** The control it was opened from. */
  anchor?: ShareSheetAnchor;
  onFolderChanged?: () => void;
  onClosed?: () => void;
}>;

/** What the folder's sheet is about, whether it stands alone or takes the place of an item's sheet. */
export function sharedFolderShareHead(folder: SharedFolderShareRequest['folder']) {
  return {
    title: t('shareSheet.documents.shareTitle', { name: folder.name }),
    subtitle: t('shareSheet.folders.section'),
  };
}

/** Opens the folder's share sheet, hung from the control that opened it on wide layouts. */
export function showSharedFolderShareSheet(params: SharedFolderShareRequest): string {
  return presentShareSheet({
    component: SharedFolderShareModal,
    props: {
      scope: params.scope,
      folderId: params.folder.id,
      ...(params.onFolderChanged
        ? { onFolderChanged: params.onFolderChanged }
        : {}),
    },
    ...sharedFolderShareHead(params.folder),
    testID: 'shared-folder-share-modal',
    onDismissRequest: params.onClosed,
    ...(params.anchor ? { anchor: params.anchor } : {}),
  });
}
