import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { SelectionListOption, SelectionListSectionDescriptor } from '@happier-dev/plugin-ui/components';
import { getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { presentArtifactSharedFolderGrantLevelV1, type ArtifactSharedFolderPersonV1, type ArtifactSharedFolderPlacementV1, type ArtifactSharedFolderV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';

import { useResourceGrantGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { presentSharePrincipal } from '../sharePrincipalPresentation';
import { SHARE_SHEET_HOST } from '../shareSheetHost';
import type { ShareUiError } from '../shareSheetTypes';
import { retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { InlineAddExpander } from '@/components/ui/forms/InlineAddExpander';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { sharedFolderGrantLevel } from '../resourceGrantLevels';
import { sharedFolderKeyPreparationOption, showSharedFolderShareSheet, type SharedFolderShareRequest } from '@/components/sharing/folders/showSharedFolderShareSheet';
import { confirmSharedFolderAccessChange, presentSharedFolderDestinations, presentSharedFolderFailure, presentSharedFolderListFailure, useSharedFolderKeyPreparationNotice, useSharedFolderMoveNotice } from '@/components/sharing/folders/useSharedFolderShareController';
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
  /** A kind never shared by name reaches nobody through a folder, so it is only taken out of one. */
  kind?: string | null;
  editable: boolean;
  /** The Home told the document's owner that a folder gives other people access. With no folder named, it is one the owner can't open. */
  hasInheritedAudience?: boolean;
  onRemovedFromSharedFolder?(): void;
  reloadGrants?(signal: AbortSignal): Promise<void>;
  /** Where a new folder starts; every folder the person can use stays a destination. */
  projectKey?: string;
  /** The sheet this section stands in shows the folder in its own place: nothing opens a dialog over a panel. A section
   * on a page has no such sheet, so the folder's opens from it. */
  openFolderSharing?(request: SharedFolderShareRequest): void;
}>;

/**
 * The share sheet's "Shared folder" section: placement & inherited-access visibility for one Artifact (Plan B UB5),
 * as rows of the sheet's own list so they share its edge and rhythm:
 * - Readers see `Via <folder>` without move controls.
 * - Owners preview placement before moving, confirm named access loss when any person loses
 *   inherited access, see who gains access in that preview or in the notice after the move, commit changed-pair E2EE keys, and get a one-step Undo back to the prior folder.
 * - A document whose folder its owner can no longer open says so, without a name, and can still be taken out.
 * - Owners make the first shared folder here, and open the folder's own share sheet ("Change on folder").
 */
export function useDocumentSharedFolderSections(props: DocumentSharedFolderSectionProps) {
  const { scope, artifactId, editable, onRemovedFromSharedFolder, reloadGrants, projectKey, openFolderSharing = showSharedFolderShareSheet } = props;
  const offersFolders = getArtifactKindPolicyV1(props.kind).peopleSharingAllowed;
  const { theme } = useUnistyles();
  const { serverId, accountId } = scope;
  const placementKey = JSON.stringify([serverId, accountId, artifactId]);
  const [placement, setPlacement] = React.useState<Readonly<
    ({ key: string; status: 'ready' } & ArtifactSharedFolderPlacementV1)
    | { key: string; status: 'unavailable' }
    | { key: string; status: 'failed'; folder: ArtifactSharedFolderV1 | null; issue: ShareUiError }
  > | null>(null);
  const currentPlacement = placement?.key === placementKey ? placement : null;
  const currentFolder = currentPlacement && currentPlacement.status !== 'unavailable' ? currentPlacement.folder : null;
  const folderHidden = editable && props.hasInheritedAudience === true && currentPlacement?.status === 'ready' && currentFolder === null;
  const audience = currentPlacement?.status === 'ready' ? currentPlacement.inheritedAudience : undefined;
  // Opening a sealed group name can request the Account's keys. This sheet only needs its placement read.
  const plainGroupGrants = React.useMemo(() => audience?.flatMap(folder => folder.grants.filter(({ groupName }) =>
    groupName?.kind === 'available' && groupName.label.content.t === 'plain',
  )) ?? [], [audience]);
  const groupNames = useResourceGrantGroupDisplayNames({ scope, grants: plainGroupGrants });
  const [folders, setFolders] = React.useState<Readonly<{
    items: readonly ArtifactSharedFolderV1[];
    failure?: ArtifactSharedFolderFailure;
  }> | null>(null);
  const [destinationAttempt, retryDestinations] = React.useReducer((attempt: number) => attempt + 1, 0);
  const [busy, setBusy] = React.useState(false);
  const [namingFolder, setNamingFolder] = React.useState(false);
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);
  const { notice: keyPreparationNotice, showKeyPreparation } = useSharedFolderKeyPreparationNotice();
  const noticeKey = `document-shared-folder:${placementKey}`;
  const showMoveNotice = useSharedFolderMoveNotice(noticeKey);

  const placementRead = React.useRef<{ key: string; controller: AbortController | null } | null>(null);
  const readPlacement = React.useCallback((refreshGrants?: (signal: AbortSignal) => Promise<void>) => {
    const request = placementRead.current;
    if (request?.key !== placementKey) return;
    request.controller?.abort();
    const controller = new AbortController();
    request.controller = controller;
    void readArtifactSharedFolderPlacement({ serverId, accountId }, artifactId, controller.signal).then(async (placement) => {
      if (controller.signal.aborted) return;
      if (refreshGrants) await refreshGrants(controller.signal);
      if (controller.signal.aborted) return;
      if (!placement.ok) {
        if (placement.code === 'unavailable' || placement.code === 'artifact_folder_not_found') {
          setPlacement({ key: placementKey, status: 'unavailable' });
        } else {
          const issue = presentSharedFolderFailure(placement.code);
          setPlacement((previous) => ({
            key: placementKey,
            status: 'failed',
            folder: issue.retryable && previous?.key === placementKey && previous.status !== 'unavailable' ? previous.folder : null,
            issue,
          }));
        }
        return;
      }
      setPlacement({ key: placementKey, status: 'ready', ...placement.value });
    });
  }, [accountId, artifactId, placementKey, serverId]);

  React.useEffect(() => {
    const request: NonNullable<typeof placementRead.current> = { key: placementKey, controller: null };
    placementRead.current = request;
    setNamingFolder(false);
    setErrorMessage(null);
    showKeyPreparation();
    readPlacement();
    return () => {
      placementRead.current = null;
      request.controller?.abort();
    };
  }, [placementKey, readPlacement, showKeyPreparation]);

  React.useEffect(() => {
    setFolders(null);
  }, [accountId, editable, serverId]);

  React.useEffect(() => {
    if (!editable) return;
    const requestScope: ServerAccountScope = { serverId, accountId };
    const controller = new AbortController();
    void listArtifactSharedFolders(requestScope, undefined, controller.signal).then((listed) => {
      if (controller.signal.aborted) return;
      setFolders((previous) => listed.ok ? { items: listed.value } : { items: previous?.items ?? [], failure: listed });
    });
    return () => controller.abort();
  }, [accountId, destinationAttempt, editable, serverId]);

  const moveTo = React.useCallback(
    async function move(targetFolderId: string | null, undoing?: Readonly<{ restores: readonly string[] }>) {
      if (busy) return;
      retirePresentationNotice(noticeKey);
      setBusy(true);
      setErrorMessage(null);
      try {
        const preview = await previewArtifactSharedFolderPlacement(scope, artifactId, targetFolderId);
        if (!preview.ok) {
          setErrorMessage(presentSharedFolderFailure(preview.code).message);
          return;
        }
        const gained = preview.value.accessGained ?? [];
        const lost = preview.value.accessLost;
        const previousFolderId = preview.value.currentFolderId;
        const previousFolderName = currentFolder && currentFolder.id === previousFolderId
          ? currentFolder.name
          : folders?.items.find(folder => folder.id === previousFolderId)?.name;
        if (!await confirmSharedFolderAccessChange(previousFolderName, preview.value)) return;
        const placed = await placeArtifactInSharedFolder(scope, artifactId, targetFolderId,
          { shownAccountIds: undoing ? undoing.restores : gained.map((person) => person.accountId) });
        if (!placed.ok) {
          setErrorMessage(presentSharedFolderFailure(placed.code).message);
          return;
        }
        const destination = placed.value.folder;
        const request = placementRead.current;
        if (request?.key === placementKey) {
          request.controller?.abort();
          setPlacement({ key: placementKey, status: 'ready', folder: destination, inheritedAudience: placed.value.inheritedAudience });
          if (targetFolderId === null) onRemovedFromSharedFolder?.();
        }
        showKeyPreparation(placed.value.keyPreparation, undefined, placed.value.accessWaiting);
        if (!undoing) showMoveNotice({
          name: destination?.name ?? previousFolderName ?? t('shareSheet.folders.section'),
          movedInto: destination !== null,
          gained: placed.value.accessGained,
          ...(previousFolderId === undefined ? {} : {
            undo: () => void move(previousFolderId, { restores: lost.map((person) => person.accountId) }),
          }),
        });
      } finally {
        setBusy(false);
      }
    },
    [artifactId, busy, currentFolder, folders, noticeKey, onRemovedFromSharedFolder, placementKey, scope, showKeyPreparation, showMoveNotice],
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
    const refreshDocumentSharing = () => readPlacement(reloadGrants);
    openFolderSharing({
      scope,
      folder: currentFolder,
      ...(anchor ? { anchor } : {}),
      onFolderChanged: () => {
        refreshDocumentSharing();
        // A folder that moved changes the path of every folder inside it.
        retryDestinations();
      },
      onClosed: refreshDocumentSharing,
    });
  }, [currentFolder, openFolderSharing, readPlacement, reloadGrants, scope]);

  const sharedFolderTitle = t('shareSheet.folders.section');
  const folderMark = React.useCallback(() => <Icon name="folder" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />,
    [theme.colors.text.secondary]);
  const createFolderMark = React.useCallback(() => <Icon name="folder-plus" size={ICON_SIZE.lg} color={theme.colors.text.secondary} />,
    [theme.colors.text.secondary]);
  const sections = React.useMemo((): readonly SelectionListSectionDescriptor[] => {
    if (!currentPlacement || currentPlacement.status === 'unavailable') return NO_SECTIONS;
    const inherited: SelectionListOption[] = audience?.flatMap(({ folderId, folderName, grants }) => grants.map(grant => {
      const principal = presentSharePrincipal({ ref: grant.principal, viewerAccountId: accountId,
        name: grant.principal.kind === 'group' ? groupNames.get(grant.principal.groupId) : grant.display.name,
        username: grant.display.username });
      const role = sharedFolderGrantLevel(presentArtifactSharedFolderGrantLevelV1(grant.accessLevel)).label;
      const subtitle = t('shareSheet.folders.via', { name: folderName });
      const testID = `document-shared-folder.inherited.${folderId}.${principal.key}`;
      return { id: `shared-folder-inherited:${folderId}:${principal.key}`, testID, label: principal.displayName,
        subtitle, subtitleLines: 2, accessibilityLabel: `${principal.accessibilityLabel}, ${subtitle}, ${role}`,
        icon: () => <SHARE_SHEET_HOST.PrincipalVisual principal={principal} testID={`${testID}.avatar`} />,
        rightAccessory: () => <SHARE_SHEET_HOST.SecondaryText>{role}</SHARE_SHEET_HOST.SecondaryText> };
    })) ?? [];
    const placementIssue = currentPlacement.status === 'failed' ? currentPlacement.issue : null;
    const placementErrors: SelectionListOption[] = placementIssue ? [{
      id: 'shared-folder-placement-error', label: placementIssue.message, disabled: true,
      content: <SurfaceStateCard kind="error" size="line" testID="document-shared-folder.error" title={placementIssue.message}
        action={placementIssue.retryable ? { label: t('common.retry'), onPress: () => readPlacement() } : undefined} />,
    }] : [];
    if (!editable) {
      if (!currentFolder) {
        return placementIssue ? [{ kind: 'static', id: 'shared-folder', options: placementErrors }] : NO_SECTIONS;
      }
      return [{ kind: 'static', id: 'shared-folder', options: [{ id: 'shared-folder-via', testID: 'document-shared-folder.via',
        label: t('shareSheet.folders.via', { name: currentFolder.name }), icon: folderMark, disabled: true }, ...inherited, ...placementErrors] }];
    }
    if (folders === null || (!offersFolders && !currentFolder && !folderHidden)) return NO_SECTIONS;
    const destinations = offersFolders ? folders.items.filter((folder) => folder.id !== currentFolder?.id) : [];
    const listFailure = !errorMessage && !placementIssue && folders.failure
      ? presentSharedFolderListFailure(folders.failure.code) : null;
    const issue = errorMessage ?? listFailure?.message;
    const options: SelectionListOption[] = [
      ...(currentFolder || folderHidden ? [{ id: 'shared-folder-current', testID: 'document-shared-folder.current',
        label: currentFolder ? t('shareSheet.folders.via', { name: currentFolder.name }) : t('shareSheet.folders.viaHidden'), icon: folderMark, rightAccessoryOutsidePressable: true,
        rightAccessory: () => <RoundButton display="inverted" size="small" title={t('common.remove')}
          testID="document-shared-folder.remove" disabled={busy} onPress={() => void moveTo(null)} /> }] : []),
      ...inherited,
      ...presentSharedFolderDestinations(destinations, folders.items).map(({ folder, label }): SelectionListOption => ({
        id: `shared-folder-option:${folder.id}`, testID: `document-shared-folder.option.${folder.id}`, label, icon: folderMark,
        disabled: busy, onSelect: () => void moveTo(folder.id) })),
      ...(!currentFolder && !folderHidden ? [{ id: 'shared-folder-create', testID: 'document-shared-folder.create', label: t('shareSheet.folders.newFolder'),
        icon: createFolderMark, disabled: busy, disclosure: true, onSelect: () => setNamingFolder((open) => !open),
        // The name is asked under the row: nothing opens a dialog over a panel (owner, 2026-11-01).
        ...(namingFolder ? { expandedContentVisibility: 'always' as const, expandedContentInset: 'text' as const,
          expandedContent: () => <NewSharedFolderName busy={busy} onCancel={() => setNamingFolder(false)}
            onCreate={(name) => void createFolder(name)} /> } : {}) }] : []),
      ...placementErrors,
      ...(issue ? [{ id: 'shared-folder-error', label: issue, disabled: true,
        content: <SurfaceStateCard kind="error" size="line"
          testID={placementIssue ? 'document-shared-folder.operation-error' : 'document-shared-folder.error'} title={issue}
          action={listFailure?.retryable ? { label: t('common.retry'), onPress: retryDestinations } : undefined} /> }] : []),
      ...(!busy && keyPreparationNotice ? [sharedFolderKeyPreparationOption(
        keyPreparationNotice, 'document-shared-folder.keys-pending',
      )] : []),
    ];
    return [{ kind: 'static', id: 'shared-folder', title: sharedFolderTitle, options,
      // Its own sharing opens from the section's head, the way a section names its one destination.
      ...(currentFolder && canManageCurrent ? { action: { label: t('shareSheet.folders.changeOnFolder'),
        testID: 'document-shared-folder.change-on-folder', onPress: openCurrentFolderSharing } } : {}) }];
  }, [accountId, audience, busy, canManageCurrent, createFolder, createFolderMark, currentFolder, currentPlacement, editable, errorMessage, folderHidden, folderMark, folders, groupNames, keyPreparationNotice, moveTo, namingFolder, offersFolders,
    openCurrentFolderSharing, readPlacement, retryDestinations, sharedFolderTitle]);
  return { sections, confirmedOutsideSharedFolder: currentPlacement?.status === 'unavailable'
    || currentPlacement?.status === 'ready' && currentFolder === null };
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
