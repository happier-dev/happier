import * as React from 'react';
import {
  ARTIFACT_SHARED_FOLDER_GRANT_CHOICES_V1,
  presentArtifactSharedFolderGrantLevelV1,
  type ArtifactSharedFolderGrantsV1,
  type ArtifactSharedFolderV1,
  type ArtifactSharedFolderPersonV1,
  type ArtifactSharedFolderPlacementPreviewV1Schema,
} from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { hasResourceAccessLevelV1, type ResourceAccessLevelV1, type ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

import type { z } from 'zod/mini';
import { Modal } from '@/modal';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { sessionAccessSubjectKey } from '@/components/sessions/access/projectSessionAccessEditorSnapshot';
import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import {
  readArtifactSharedFolderGrants,
  removeArtifactSharedFolderGrant,
  setArtifactSharedFolderGrant,
  type ArtifactSharedFolderFailureCode,
  type SharedFolderKeyPreparationOutcome,
  type SharedFolderKeyPreparationProgress,
} from '@/sync/api/artifacts/apiArtifactSharedFolders';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { presentSharePrincipal } from '../sharePrincipalPresentation';
import { sharedFolderGrantLevel } from '../resourceGrantLevels';
import { useShareViewerProfile } from '../useShareViewerProfile';
import type {
  ShareGrantRowModel,
  ShareOperationModel,
  ShareSheetActions,
  ShareSheetModel,
  ShareUiError,
  ShareUiReason,
} from '../shareSheetTypes';

const NO_TEAMS: readonly [] = [];
const IDLE: ShareOperationModel = { kind: 'idle' };
const EMPTY_OPERATIONS: Readonly<Record<string, ShareOperationModel>> = {};

function canMoveIntoSharedFolder(folder: ArtifactSharedFolderV1): boolean {
  return hasResourceAccessLevelV1(folder.access, 'edit');
}

export function canRestoreSharedFolderPlacement(
  folderId: string | null | undefined,
  folder: ArtifactSharedFolderV1 | undefined,
): folderId is string | null {
  return folderId !== undefined && (folder === undefined || canMoveIntoSharedFolder(folder));
}

/** Use readable ancestors to distinguish writable destinations with the same leaf name. */
export function presentSharedFolderDestinations(
  destinations: readonly ArtifactSharedFolderV1[],
  folders: readonly ArtifactSharedFolderV1[],
  movingFolder?: ArtifactSharedFolderV1,
) {
  const foldersById = new Map(folders.map(folder => [folder.id, folder]));
  if (movingFolder) foldersById.set(movingFolder.id, movingFolder);
  const readAncestors = (folder: ArtifactSharedFolderV1) => {
    const ancestors: ArtifactSharedFolderV1[] = [];
    const visited = new Set([folder.id]);
    let parent = folder.parentId === null ? undefined : foldersById.get(folder.parentId);
    while (parent && !visited.has(parent.id)) {
      ancestors.push(parent);
      visited.add(parent.id);
      parent = parent.parentId === null ? undefined : foldersById.get(parent.parentId);
    }
    return ancestors;
  };
  const eligible = destinations.filter(canMoveIntoSharedFolder).flatMap(folder => {
    if (folder.id === movingFolder?.id) return [];
    const ancestors = movingFolder ? readAncestors(folder) : undefined;
    if (ancestors?.some(ancestor => ancestor.id === movingFolder?.id)) return [];
    return [{ folder, ancestors }];
  });
  const nameCounts = new Map<string, number>();
  for (const { folder } of eligible) nameCounts.set(folder.name, (nameCounts.get(folder.name) ?? 0) + 1);
  return eligible.map(({ folder, ancestors }) => {
    if (nameCounts.get(folder.name) === 1) return { folder, label: folder.name };
    const names = (ancestors ?? readAncestors(folder)).map(parent => parent.name).reverse();
    names.push(folder.name);
    return { folder, label: names.join(' / ') };
  });
}

/** One sentence per typed folder refusal; the API owner keeps the codes. */
export function presentSharedFolderFailure(
  code: ArtifactSharedFolderFailureCode,
): ShareUiError {
  switch (code) {
    case 'artifact_folder_cycle':
      return {
        code,
        message: t('shareSheet.folders.errors.cycle'),
        retryable: false,
      };
    case 'artifact_folder_access_forbidden':
    case 'artifact_folder_owner_grant_invalid':
      return {
        code,
        message: t('shareSheet.folders.errors.forbidden'),
        retryable: false,
      };
    case 'artifact_folder_item_sharing_restricted':
      return {
        code,
        message: t('shareSheet.folders.errors.itemSharingRestricted'),
        retryable: false,
      };
    case 'artifact_folder_not_found':
      return {
        code,
        message: t('shareSheet.folders.errors.notFound'),
        retryable: false,
      };
    case 'artifact_folder_subject_not_found':
    case 'artifact_folder_subject_ineligible':
      return {
        code,
        message: t('shareSheet.folders.errors.subjectUnavailable'),
        retryable: false,
      };
    case 'unavailable':
      return {
        code,
        message: t('shareSheet.documents.errors.unavailable'),
        retryable: false,
      };
    case 'action_account_scope_changed':
      return {
        code,
        message: t('connectedServices.accountScopeMismatchTitle'),
        retryable: false,
      };
    case 'failed':
      return {
        code,
        message: t('shareSheet.folders.errors.failed'),
        retryable: true,
      };
    default:
      return { code, message: t('shareSheet.folders.errors.failed'), retryable: false };
  }
}

/** The folders to choose from couldn't be read: nothing was changed, so an unknown failure speaks of loading. */
export function presentSharedFolderListFailure(code: ArtifactSharedFolderFailureCode): ShareUiError {
  const failure = presentSharedFolderFailure(code);
  return failure.code === 'failed' ? { ...failure, message: t('shareSheet.folders.errors.listFailed') } : failure;
}

const nameSharedFolderPerson = (person: ArtifactSharedFolderPersonV1) => person.displayName?.trim() || person.accountId;
export const listSharedFolderPeople = (people: readonly ArtifactSharedFolderPersonV1[] = []) =>
  people.map(nameSharedFolderPerson).join(', ');
/** One row per person in the question before a move. */
const showSharedFolderPeople = (people: readonly ArtifactSharedFolderPersonV1[] = [], detail?: string) =>
  people.map(person => ({ id: person.accountId, name: nameSharedFolderPerson(person), ...(detail ? { detail } : {}) }));
/** Names the people the Home lists for a folder although the owner hasn't shared it with them. */
const explainWaitingPeople = (people: readonly ArtifactSharedFolderPersonV1[] = []): string[] =>
  people.length ? [t('shareSheet.folders.errors.keysWaitingFor', { people: listSharedFolderPeople(people) })] : [];

export function confirmSharedFolderAccessChange(
  previousName: string | undefined,
  preview: Omit<z.infer<typeof ArtifactSharedFolderPlacementPreviewV1Schema>, 'currentFolderId'>,
): Promise<boolean> {
  const losses = [
    // Only the folder changes, so whoever loses everything had it through the folder alone.
    ...showSharedFolderPeople(preview.accessLost, t('shareSheet.folders.moveOut.viaFolder')),
    ...(preview.accessDowngraded ?? []).flatMap(person => {
      const from = presentArtifactSharedFolderGrantLevelV1(person.fromAccess);
      const to = presentArtifactSharedFolderGrantLevelV1(person.toAccess);
      return from === to ? [] : [
        { id: person.accountId, name: nameSharedFolderPerson(person), detail: `${sharedFolderGrantLevel(from).label} → ${sharedFolderGrantLevel(to).label}` },
      ];
    }),
  ];
  if (!preview.losesAccess && losses.length === 0) return Promise.resolve(true);
  // The Home counts a person whose access drops as one who keeps some; they are named once, with what they lose.
  const retained = preview.accessRetained?.filter(person => !losses.some(loss => loss.id === person.accountId)) ?? [];
  return Modal.confirm(
    previousName ? t('shareSheet.folders.moveOut.title', { name: previousName }) : t('shareSheet.folders.moveOut.titleHidden'),
    // Who can't open it at the new place yet is said there after the move, where the item can be shared with them.
    t('shareSheet.folders.moveOut.message'),
    {
      destructive: true,
      confirmText: t('shareSheet.folders.moveOut.confirm'),
      people: [
        ...(losses.length ? [{ label: t('shareSheet.folders.moveOut.loses'), people: losses }] : []),
        ...(preview.accessGained?.length ? [{ label: t('shareSheet.folders.moveOut.gains'), people: showSharedFolderPeople(preview.accessGained) }] : []),
        ...(retained.length ? [{ label: t('shareSheet.folders.moveOut.retains'), people: showSharedFolderPeople(retained) }] : []),
      ],
      note: t('shareSheet.folders.moveOut.takesEffect'),
    },
  );
}

export function useSharedFolderMoveNotice(key: string) {
  const active = React.useRef<string | null>(null);
  React.useEffect(() => {
    active.current = key;
    return () => {
      active.current = null;
      retirePresentationNotice(key);
    };
  }, [key]);
  return React.useCallback((input: Readonly<{
    name: string; movedInto: boolean; gained?: readonly ArtifactSharedFolderPersonV1[]; undo?: () => void;
  }>) => {
    if (active.current !== key) return;
    const { name, movedInto, gained, undo } = input;
    publishPresentationNotice({
      key,
      severity: 'info',
      message: [t(movedInto ? 'shareSheet.folders.movedInto' : 'shareSheet.folders.movedOut', { name }),
        ...(gained?.length ? [t('shareSheet.folders.gained', { people: listSharedFolderPeople(gained) })] : [])].join(' · '),
      emphasis: name,
      ...(undo ? { undo: { label: t('common.undo'), run: undo } } : {}),
    });
  }, [key]);
}

type PendingKeyPreparation = Readonly<{
  outcome: SharedFolderKeyPreparationOutcome;
  onRetried: (() => void) | undefined;
  waiting: readonly string[];
  retrying?: true;
}>;

type KeyPreparationNotice = PendingKeyPreparation | { reason: ShareUiReason };

/** A failed delivery can be tried again. An item that waits needs its owner, so nothing here can finish it. */
function readPendingKeyPreparation(outcome: SharedFolderKeyPreparationOutcome | undefined, onRetried: (() => void) | undefined, waiting: readonly string[]):
  KeyPreparationNotice | undefined {
  if (outcome?.failedArtifactIds.length) return { outcome, onRetried, waiting };
  const message = waiting[0] ?? (outcome?.waitingArtifactIds?.length ? t('shareSheet.folders.errors.keysWaiting') : undefined);
  return message ? { reason: { code: 'artifact_folder_keys_waiting', message } } : undefined;
}

/** Present delivery recovery for a folder mutation that already committed. */
export function useSharedFolderKeyPreparationNotice() {
  // Placements use the unkeyed notice. Grant deliveries belong to the principal whose write produced them.
  const [pendingByPrincipal, setPendingByPrincipal] = React.useState<ReadonlyMap<string | undefined, KeyPreparationNotice>>(() => new Map());
  const explain = React.useCallback((reason: ShareUiReason) => {
    setPendingByPrincipal(current => new Map(current).set(undefined, { reason }));
  }, []);
  const showKeyPreparation = React.useCallback((outcome?: SharedFolderKeyPreparationOutcome, onRetried?: () => void,
    waiting?: readonly ArtifactSharedFolderPersonV1[], grant?: Readonly<{ key: string; removed: boolean }>) => {
    const pending = readPendingKeyPreparation(outcome, onRetried, explainWaitingPeople(waiting));
    const key = grant?.key;
    setPendingByPrincipal(current => {
      const next = new Map(current);
      next.delete(undefined);
      if (pending || grant?.removed) next.delete(key);
      if (pending) next.set(key, pending);
      return next;
    });
  }, []);
  const notice = React.useMemo<ShareUiReason | undefined>(() => {
    const entries = [...pendingByPrincipal].reverse();
    const active = entries.find(([key, pending]) => key === undefined || !('reason' in pending)) ?? entries[0];
    if (!active) return undefined;
    const [key, pending] = active;
    if ('reason' in pending) return pending.reason;
    if (pending.retrying) return undefined;
    const retry = pending.outcome.retry;
    return {
      code: 'artifact_folder_keys_pending',
      message: [t('shareSheet.folders.errors.keysPending'), ...pending.waiting].join(' '),
      ...(retry ? { action: {
        label: t('common.retry'),
        onPress: async () => {
          const retrying = { ...pending, retrying: true } as const;
          setPendingByPrincipal(current => new Map(current).set(key, retrying));
          const outcome = await retry();
          pending.onRetried?.();
          setPendingByPrincipal(current => {
            if (current.get(key) !== retrying) return current;
            const next = new Map(current);
            const remaining = readPendingKeyPreparation(outcome, pending.onRetried, pending.waiting);
            if (remaining) next.set(key, remaining);
            else next.delete(key);
            return next;
          });
        },
      } } : {}),
    };
  }, [pendingByPrincipal]);
  return { notice, showKeyPreparation, explain };
}

type Intent = Readonly<{
  principal: PrincipalRefV1;
  level: ResourceContributedAccessLevelV1 | null;
}>;
type Load = Readonly<
  | { phase: 'loading' }
  | { phase: 'ready'; value: ArtifactSharedFolderGrantsV1 }
  | { phase: 'error'; issue: ShareUiError }
>;

/**
 * The folder's audience on the one share sheet: every write goes through the shared-folder API owner, which also
 * seals changed-pair keys for the items the server named. The server decides who may manage the folder.
 */
export function useSharedFolderShareController(
  input: Readonly<{ scope: ServerAccountScope; folderId: string; onFolderChanged?: () => void }>,
) {
  const { scope, folderId, onFolderChanged } = input;
  const viewerProfile = useShareViewerProfile(scope);
  const [load, setLoad] = React.useState<Load>({ phase: 'loading' });
  const [reloads, setReloads] = React.useState(0);
  const [query, setQuery] = React.useState('');
  const [operations, setOperations] = React.useState(EMPTY_OPERATIONS);
  const [confirmingRemoval, setConfirmingRemoval] = React.useState<
    string | null
  >(null);
  const { notice, showKeyPreparation, explain } = useSharedFolderKeyPreparationNotice();
  const [keyProgress, setKeyProgress] = React.useState<Readonly<Record<string, SharedFolderKeyPreparationProgress>>>({});
  const lastIntent = React.useRef(new Map<string, Intent>());
  const mounted = React.useRef(true);
  React.useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  React.useEffect(() => {
    const controller = new AbortController();
    setLoad({ phase: 'loading' });
    void readArtifactSharedFolderGrants(
      scope,
      folderId,
      controller.signal,
    ).then((result) => {
      if (controller.signal.aborted) return;
      setLoad(
        result.ok
          ? { phase: 'ready', value: result.value }
          : { phase: 'error', issue: presentSharedFolderFailure(result.code) },
      );
    });
    return () => controller.abort();
  }, [folderId, reloads, scope.accountId, scope.serverId]);

  const folder = load.phase === 'ready' ? load.value.folder : null;
  const editable =
    folder !== null && (folder.access === 'owner' || folder.access === 'admin');
  const revision = load.phase === 'ready' ? load.value.grants.length : 0;
  const directory = useSessionAccessDirectory({
    scope,
    availability: 'available',
    contextTeams: NO_TEAMS,
    operations,
    revision,
    enabled: editable,
  });

  const clearKeyProgress = React.useCallback((key: string) => {
    setKeyProgress((previous) => {
      if (!previous[key]) return previous;
      const { [key]: _done, ...next } = previous;
      return next;
    });
  }, []);
  const mutate = React.useCallback(
    async (intent: Intent) => {
      const key = sessionAccessSubjectKey(intent.principal);
      lastIntent.current.set(key, intent);
      setOperations((previous) => ({
        ...previous,
        [key]: { kind: intent.level ? 'saving' : 'removing' },
      }));
      const result = intent.level
        ? await setArtifactSharedFolderGrant(scope, folderId, {
            principal: intent.principal,
            accessLevel: intent.level,
          }, {
            onProgress: (progress) => {
              if (mounted.current) setKeyProgress((previous) => ({ ...previous, [key]: progress }));
            },
          })
        : await removeArtifactSharedFolderGrant(scope, folderId, {
            principal: intent.principal,
          });
      if (result.ok) onFolderChanged?.();
      if (!mounted.current) return;
      clearKeyProgress(key);
      if (!result.ok) {
        setOperations((previous) => ({
          ...previous,
          [key]: {
            kind: 'error',
            error: presentSharedFolderFailure(result.code),
          },
        }));
        return;
      }
      lastIntent.current.delete(key);
      setOperations((previous) => {
        const { [key]: _done, ...next } = previous;
        return next;
      });
      const { folder: savedFolder, grants: savedGrants } = result.value;
      const savedGrant = savedGrants.find((grant) => sessionAccessSubjectKey(grant.principal) === key);
      setLoad((current) => {
        if (current.phase !== 'ready' || !current.value.folder) return current;
        if (!savedFolder) return { phase: 'ready', value: { folder: null, grants: [] } };
        const { folder, grants } = current.value;
        const nextGrants = [...grants];
        const index = grants.findIndex((grant) => sessionAccessSubjectKey(grant.principal) === key);
        if (index === -1) {
          if (savedGrant) nextGrants.push(savedGrant);
        } else if (savedGrant) {
          nextGrants[index] = savedGrant;
        } else {
          nextGrants.splice(index, 1);
        }
        // A grant can reduce our access to this folder. Its snapshot cannot restore access or replace the folder's placement.
        const nextFolder = hasResourceAccessLevelV1(savedFolder.access, folder.access)
          ? folder
          : { ...folder, access: savedFolder.access };
        return { phase: 'ready', value: { folder: nextFolder, grants: nextGrants } };
      });
      // Access is granted; a key the device could not seal yet stays visible with its retry.
      showKeyPreparation(result.value.keyPreparation, () => {
        if (mounted.current) clearKeyProgress(key);
      }, undefined, { key, removed: intent.level === null });
    },
    [clearKeyProgress, folderId, onFolderChanged, scope, showKeyPreparation],
  );

  const grants = React.useMemo<readonly ShareGrantRowModel[]>(() => {
    if (load.phase !== 'ready') return [];
    const ownerAccountId = load.value.folder?.ownerAccountId;
    return load.value.grants
      .filter(
        (grant) =>
          !(
            grant.principal.kind === 'account' &&
            grant.principal.accountId === ownerAccountId
          ),
      )
      .map((grant) => {
        const principal = presentSharePrincipal({
          ref: grant.principal,
          name: grant.display.name,
          username: grant.display.username,
          viewerAccountId: scope.accountId,
          profile:
            grant.principal.kind === 'account' &&
            grant.principal.accountId === scope.accountId
              ? viewerProfile
              : null,
        });
        return {
          grant: grant.principal,
          principal,
          level: {
            kind: 'editable',
            value: presentArtifactSharedFolderGrantLevelV1(grant.accessLevel),
            options: ARTIFACT_SHARED_FOLDER_GRANT_CHOICES_V1,
          },
          removal:
            principal.key === confirmingRemoval
              ? { kind: 'confirming', consequences: [] }
              : { kind: 'allowed' },
          operation: operations[principal.key] ?? IDLE,
        };
      });
  }, [confirmingRemoval, load, operations, scope.accountId, viewerProfile]);

  const ownerRef: PrincipalRefV1 | null = folder
    ? { kind: 'account', accountId: folder.ownerAccountId }
    : null;
  const model: ShareSheetModel = {
    revision,
    editable,
    stale: false,
    owner: ownerRef
      ? {
          principal: presentSharePrincipal({
            ref: ownerRef,
            viewerAccountId: scope.accountId,
            profile:
              folder?.ownerAccountId === scope.accountId ? viewerProfile : null,
          }),
        }
      : null,
    grants,
    directory: { query, sections: directory.sections },
  };
  const actions: ShareSheetActions = {
    setQuery,
    retryDirectory: directory.retry,
    loadMore: directory.loadMore,
    addPrincipal: (principal) => {
      if (editable) void mutate({ principal, level: 'view' });
    },
    retryMutation: (principal) => {
      const intent = lastIntent.current.get(sessionAccessSubjectKey(principal));
      if (intent) void mutate(intent);
    },
    setAccessLevel: (principal, level) => {
      if (editable) void mutate({ principal, level });
    },
    requestRemove: (principal) => {
      if (editable) setConfirmingRemoval(sessionAccessSubjectKey(principal));
    },
    confirmRemove: (principal) => {
      if (!editable || confirmingRemoval !== sessionAccessSubjectKey(principal))
        return;
      setConfirmingRemoval(null);
      void mutate({ principal, level: null });
    },
    cancelRemove: (principal) => {
      if (confirmingRemoval === sessionAccessSubjectKey(principal))
        setConfirmingRemoval(null);
    },
    explain,
  };
  const preparingKeys = Object.values(keyProgress).reduce(
    (sum, batch) => ({ completed: sum.completed + batch.completed, total: sum.total + batch.total }),
    { completed: 0, total: 0 },
  );
  return {
    model,
    preparingKeys,
    actions,
    folder,
    loading: load.phase === 'loading',
    issue: load.phase === 'error' ? load.issue : undefined,
    notice,
    reload: () => setReloads((value) => value + 1),
    replaceFolder: (
      next: NonNullable<ArtifactSharedFolderGrantsV1['folder']>,
    ) =>
      setLoad((current) =>
        current.phase === 'ready'
          ? { phase: 'ready', value: { ...current.value, folder: next } }
          : current,
      ),
  };
}
