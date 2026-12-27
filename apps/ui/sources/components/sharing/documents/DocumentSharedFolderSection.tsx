import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { SelectionListOption, SelectionListSectionDescriptor } from '@happier-dev/plugin-ui/components';
import type { ArtifactSharedFolderPersonV1, ArtifactSharedFolderV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import type { ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { InlineAddExpander } from '@/components/ui/forms/InlineAddExpander';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Modal } from '@/modal';
import { sharedFolderKeyPreparationOption, showSharedFolderShareSheet } from '@/components/sharing/folders/showSharedFolderShareSheet';
import { explainWaitingPeople, listSharedFolderPeople, presentSharedFolderFailure, useSharedFolderKeyPreparationNotice } from '@/components/sharing/folders/useSharedFolderShareController';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import {
  createArtifactSharedFolder,
  listArtifactSharedFolders,
  placeArtifactInSharedFolder,
  previewArtifactSharedFolderPlacement,
  readArtifactSharedFolderPlacement,
  type ArtifactSharedFolderFailure,
} from '@/sync/api/artifacts/apiArtifactSharedFolders';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

export type DocumentSharedFolderSectionProps = Readonly<{
  scope: ServerAccountScope;
  artifactId: string;
  editable: boolean;
  /** Where a new folder starts; every folder the person can use stays a destination. */
  projectKey?: string;
}>;

function accessLevelLabel(access: ResourceContributedAccessLevelV1): string {
  switch (access) {
    case 'view': return t('shareSheet.levels.canView');
    case 'comment': return t('shareSheet.folders.levels.canComment');
    case 'edit': return t('shareSheet.folders.levels.canEdit');
    case 'admin': return t('shareSheet.folders.levels.admin');
  }
}

const personName = (person: ArtifactSharedFolderPersonV1) => listSharedFolderPeople([person]);

/**
 * The share sheet's "Shared folder" section: placement & inherited-access visibility for one Artifact (Plan B UB5),
 * as rows of the sheet's own list so they share its edge and rhythm:
 * - Readers see `Via <folder>` without move controls.
 * - Owners preview placement before moving, confirm named access loss when any person loses
 *   inherited access, see who gains access in that preview or in the notice after the move, commit changed-pair E2EE keys, and get a one-step Undo back to the prior folder.
 * - Owners make the first shared folder here, and open the folder's own share sheet ("Change on folder").
 */
export function useDocumentSharedFolderSections(
  props: DocumentSharedFolderSectionProps,
): readonly SelectionListSectionDescriptor[] {
  const { scope, artifactId, editable, projectKey } = props;
  const { theme } = useUnistyles();
  const { serverId, accountId } = scope;
  const [loaded, setLoaded] = React.useState(false);
  const [available, setAvailable] = React.useState(true);
  const [currentFolder, setCurrentFolder] = React.useState<ArtifactSharedFolderV1 | null>(null);
  const [folders, setFolders] = React.useState<Readonly<{
    items: readonly ArtifactSharedFolderV1[];
    failure?: ArtifactSharedFolderFailure;
  }> | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [namingFolder, setNamingFolder] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const { notice: keyPreparationNotice, showKeyPreparation } = useSharedFolderKeyPreparationNotice();
  const noticeKey = `document-shared-folder:${JSON.stringify([serverId, accountId, artifactId])}`;
  const activeNoticeKey = React.useRef<string | null>(null);
  React.useEffect(() => {
    activeNoticeKey.current = noticeKey;
    return () => {
      activeNoticeKey.current = null;
      retirePresentationNotice(noticeKey);
    };
  }, [noticeKey]);

  React.useEffect(() => {
    const requestScope: ServerAccountScope = { serverId, accountId };
    const controller = new AbortController();
    setLoaded(false);
    setNamingFolder(false);
    setErrorMessage(null);
    showKeyPreparation();
    void readArtifactSharedFolderPlacement(requestScope, artifactId, controller.signal).then((placement) => {
      if (controller.signal.aborted) return;
      if (!placement.ok) {
        if (placement.code === 'unavailable' || placement.code === 'artifact_folder_not_found') {
          setAvailable(false);
        } else {
          setErrorMessage(presentSharedFolderFailure(placement.code).message);
        }
        setLoaded(true);
        return;
      }
      setAvailable(true);
      setCurrentFolder(placement.value.folder);
      setLoaded(true);
    });
    return () => controller.abort();
  }, [accountId, artifactId, serverId, showKeyPreparation]);

  React.useEffect(() => {
    setFolders(null);
    if (!editable) return;
    const requestScope: ServerAccountScope = { serverId, accountId };
    const controller = new AbortController();
    void listArtifactSharedFolders(requestScope, undefined, controller.signal).then((listed) => {
      if (controller.signal.aborted) return;
      setFolders(listed.ok ? { items: listed.value } : { items: [], failure: listed });
    });
    return () => controller.abort();
  }, [accountId, editable, serverId]);

  const moveTo = React.useCallback(
    async function move(targetFolderId: string | null, undoing?: Readonly<{ restores: readonly string[] }>) {
      if (busy) return;
      retirePresentationNotice(noticeKey);
      setBusy(true);
      setErrorMessage(null);
      const previousFolderId = currentFolder?.id ?? null;
      let gained: readonly ArtifactSharedFolderPersonV1[] = [];
      let lost: readonly ArtifactSharedFolderPersonV1[] = [];
      try {
        if (!undoing) {
          const preview = await previewArtifactSharedFolderPlacement(scope, artifactId, targetFolderId);
          if (!preview.ok) {
            setErrorMessage(presentSharedFolderFailure(preview.code).message);
            return;
          }
          gained = preview.value.accessGained ?? [];
          lost = preview.value.accessLost;
          const affectedPeople = [
            ...lost.map(personName),
            ...(preview.value.accessDowngraded ?? []).map((person) => {
              return `${personName(person)} (${accessLevelLabel(person.fromAccess)} → ${accessLevelLabel(person.toAccess)})`;
            }),
          ];
          if (affectedPeople.length > 0) {
            const names = affectedPeople.join(', ');
            const retainedPeople = (preview.value.accessRetained ?? []).map(personName);
            const confirmed = await Modal.confirm(
              currentFolder
                ? t('shareSheet.folders.moveOut.title', { name: currentFolder.name })
                : t('common.confirm'),
              [t('shareSheet.folders.moveOut.message'), ...explainWaitingPeople(preview.value.accessWaiting)].join(' '),
              {
                destructive: true,
                confirmText: t('shareSheet.folders.moveOut.confirm'),
                facts: [
                  { label: t('shareSheet.folders.moveOut.loses'), value: names },
                  ...(gained.length > 0 ? [{ label: t('shareSheet.folders.moveOut.gains'), value: listSharedFolderPeople(gained) }] : []),
                  ...(retainedPeople.length > 0 ? [{ label: t('shareSheet.folders.moveOut.retains'), value: retainedPeople.join(', ') }] : []),
                ],
              },
            );
            if (!confirmed) return;
          }
        }
        const placed = await placeArtifactInSharedFolder(scope, artifactId, targetFolderId,
          { shownAccountIds: undoing ? undoing.restores : gained.map((person) => person.accountId) });
        if (!placed.ok) {
          setErrorMessage(presentSharedFolderFailure(placed.code).message);
          return;
        }
        const destination = placed.value.folder;
        setCurrentFolder(destination);
        showKeyPreparation(placed.value.keyPreparation, undefined, placed.value.accessWaiting);
        if (!undoing && activeNoticeKey.current === noticeKey) {
          const subject = destination ?? currentFolder;
          if (subject) publishPresentationNotice({
            key: noticeKey,
            severity: 'info',
            message: [t(destination ? 'shareSheet.folders.movedInto' : 'shareSheet.folders.movedOut', { name: subject.name }),
              ...(gained.length > 0 ? [t('shareSheet.folders.gained', { people: listSharedFolderPeople(gained) })] : [])].join(' · '),
            emphasis: subject.name,
            undo: { label: t('common.undo'), run: () => void move(previousFolderId, { restores: lost.map((person) => person.accountId) }) },
          });
        }
      } finally {
        setBusy(false);
      }
    },
    [artifactId, busy, currentFolder, noticeKey, scope, showKeyPreparation],
  );

  const createFolder = React.useCallback(async (name: string) => {
    if (busy) return;
    setBusy(true);
    setErrorMessage(null);
    const created = await createArtifactSharedFolder(scope, { name, ...(projectKey ? { projectKey } : {}) });
    setBusy(false);
    if (!created.ok) {
      setErrorMessage(presentSharedFolderFailure(created.code).message);
      return;
    }
    setNamingFolder(false);
    setFolders((previous) => ({ ...previous, items: [...(previous?.items ?? []), created.value] }));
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

  const sharedFolderTitle = t('shareSheet.folders.section');
  const folderMark = React.useCallback(() => <Icon name="folder" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />,
    [theme.colors.text.secondary]);
  const createFolderMark = React.useCallback(() => <Icon name="folder-plus" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />,
    [theme.colors.text.secondary]);
  return React.useMemo((): readonly SelectionListSectionDescriptor[] => {
    if (!loaded || !available) return NO_SECTIONS;
    if (!editable) {
      if (!currentFolder) return NO_SECTIONS;
      return [{ kind: 'static', id: 'shared-folder', options: [{ id: 'shared-folder-via', testID: 'document-shared-folder.via',
        label: t('shareSheet.folders.via', { name: currentFolder.name }), icon: folderMark, disabled: true }] }];
    }
    if (folders === null) return NO_SECTIONS;
    const destinations = folders.items.filter((folder) => folder.id !== currentFolder?.id);
    const listFailure = folders.failure?.code;
    const issue = errorMessage ?? (listFailure === 'failed'
      ? t('files.repositoryFolderLoadFailed')
      : listFailure ? presentSharedFolderFailure(listFailure).message : null);
    const options: SelectionListOption[] = [
      ...(currentFolder ? [{ id: 'shared-folder-current', testID: 'document-shared-folder.current',
        label: t('shareSheet.folders.via', { name: currentFolder.name }), icon: folderMark, rightAccessoryOutsidePressable: true,
        rightAccessory: () => <RoundButton display="inverted" size="small" title={t('common.remove')}
          testID="document-shared-folder.remove" disabled={busy} onPress={() => void moveTo(null)} /> }] : []),
      ...destinations.map((folder): SelectionListOption => ({ id: `shared-folder-option:${folder.id}`,
        testID: `document-shared-folder.option.${folder.id}`, label: folder.name, icon: folderMark,
        disabled: busy, onSelect: () => void moveTo(folder.id) })),
      ...(!currentFolder ? [{ id: 'shared-folder-create', testID: 'document-shared-folder.create', label: t('shareSheet.folders.newFolder'),
        icon: createFolderMark, disabled: busy, disclosure: true, onSelect: () => setNamingFolder((open) => !open),
        // The name is asked under the row: nothing opens a dialog over a panel (owner, 2026-11-01).
        ...(namingFolder ? { expandedContentVisibility: 'always' as const, expandedContentInset: 'text' as const,
          expandedContent: () => <NewSharedFolderName busy={busy} onCancel={() => setNamingFolder(false)}
            onCreate={(name) => void createFolder(name)} /> } : {}) }] : []),
      ...(issue ? [{ id: 'shared-folder-error', label: issue, disabled: true,
        content: <SurfaceStateCard kind="error" size="line" testID="document-shared-folder.error" title={issue} /> }] : []),
      ...(!busy && keyPreparationNotice ? [sharedFolderKeyPreparationOption(
        keyPreparationNotice, 'document-shared-folder.keys-pending',
      )] : []),
    ];
    return [{ kind: 'static', id: 'shared-folder', title: sharedFolderTitle, options,
      // Its own sharing opens from the section's head, the way a section names its one destination.
      ...(currentFolder && canManageCurrent ? { action: { label: t('shareSheet.folders.changeOnFolder'),
        testID: 'document-shared-folder.change-on-folder', onPress: () => openCurrentFolderSharing() } } : {}) }];
  }, [available, busy, canManageCurrent, createFolder, createFolderMark, currentFolder, editable, errorMessage, folderMark, folders, keyPreparationNotice, loaded, moveTo, namingFolder,
    openCurrentFolderSharing, sharedFolderTitle]);
}

const NO_INSET = { paddingHorizontal: 0, paddingTop: 0 } as const;

/** The new folder's name under its row; a refusal keeps what was typed. */
function NewSharedFolderName(props: Readonly<{ busy: boolean; onCreate: (name: string) => void; onCancel: () => void }>) {
  const [draft, setDraft] = React.useState('');
  const name = draft.trim();
  const create = () => {
    if (name && !props.busy) props.onCreate(name);
  };
  return <InlineAddExpander isOpen trigger={null} title={t('shareSheet.folders.newFolderTitle')} helpText={t('shareSheet.folders.newFolderMessage')}
    onOpenChange={props.onCancel} onCancel={props.onCancel} onSave={create} saveDisabled={!name} saving={props.busy}
    saveLabel={t('shareSheet.folders.create')} cancelLabel={t('common.cancel')} expandedContainerStyle={NO_INSET}
    saveTestID="document-shared-folder.create.save" cancelTestID="document-shared-folder.create.cancel">
    <FieldTextInput testID="document-shared-folder.create.name" accessibilityLabel={t('shareSheet.folders.newFolderTitle')}
      placeholder={t('shareSheet.folders.namePlaceholder')} value={draft} onChangeText={setDraft} autoFocus editable={!props.busy}
      onSubmitEditing={create} />
  </InlineAddExpander>;
}

const NO_SECTIONS: readonly SelectionListSectionDescriptor[] = Object.freeze([]);
