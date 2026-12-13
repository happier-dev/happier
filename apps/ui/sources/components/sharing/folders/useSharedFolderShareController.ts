import * as React from 'react';
import type { ArtifactSharedFolderGrantsV1 } from '@happier-dev/protocol/artifacts/artifactSharedFolderV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ResourceContributedAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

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
import { useShareViewerProfile } from '../useShareViewerProfile';
import type {
  ShareAccessLevel,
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
const EDITABLE_LEVELS: readonly ShareAccessLevel[] = ['view', 'edit', 'admin'];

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
    case 'failed':
      return {
        code,
        message: t('shareSheet.folders.errors.failed'),
        retryable: true,
      };
  }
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
  input: Readonly<{ scope: ServerAccountScope; folderId: string }>,
) {
  const { scope, folderId } = input;
  const viewerProfile = useShareViewerProfile(scope);
  const [load, setLoad] = React.useState<Load>({ phase: 'loading' });
  const [reloads, setReloads] = React.useState(0);
  const [query, setQuery] = React.useState('');
  const [operations, setOperations] = React.useState(EMPTY_OPERATIONS);
  const [confirmingRemoval, setConfirmingRemoval] = React.useState<
    string | null
  >(null);
  const [notice, setNotice] = React.useState<ShareUiReason | undefined>();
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
  const showKeyPreparation = React.useCallback(function showKeyPreparation(
    outcome: SharedFolderKeyPreparationOutcome,
    key: string,
  ) {
    const retry = outcome.retry;
    setNotice(retry ? {
      code: 'artifact_folder_keys_pending',
      message: t('shareSheet.folders.errors.keysPending'),
      action: {
        label: t('common.retry'),
        onPress: async () => {
          setNotice(undefined);
          const next = await retry();
          if (!mounted.current) return;
          clearKeyProgress(key);
          showKeyPreparation(next, key);
        },
      },
    } : undefined);
  }, [clearKeyProgress]);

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
      setLoad({
        phase: 'ready',
        value: { folder: result.value.folder, grants: result.value.grants },
      });
      // Access is granted; a key the device could not seal yet stays visible with its retry.
      showKeyPreparation(result.value.keyPreparation, key);
    },
    [clearKeyProgress, folderId, scope, showKeyPreparation],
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
        // The one share sheet has no comment level; a comment grant keeps its role and says so.
        const level: ShareGrantRowModel['level'] =
          grant.accessLevel === 'comment'
            ? {
                kind: 'locked',
                value: 'view',
                reason: {
                  code: 'artifact_folder_comment_role',
                  message: t('shareSheet.folders.commentLocked'),
                },
              }
            : {
                kind: 'editable',
                value: grant.accessLevel,
                options: EDITABLE_LEVELS,
              };
        return {
          grant: grant.principal,
          principal,
          level,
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
    explain: setNotice,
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
