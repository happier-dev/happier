import * as React from 'react';
import {
  buildTaskAddressKeyV1,
  InternalTaskMutationOutputSchema,
  InternalTaskPrepareOutputSchema,
  InternalTaskReadOutputSchema,
} from '@happier-dev/protocol/actions/internalTaskActions';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { TaskAccessGrantRowV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import {
  hasResourceAccessLevelV1,
  type ResourceCallerAccessV1,
} from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { itemShareAudienceOfV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { sessionAccessSubjectKey } from '@/components/sessions/access/projectSessionAccessEditorSnapshot';
import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import { useResourceGrantGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { recordItemShare } from '@/sync/ops/teams/shareRecordTransport';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { Modal } from '@/modal';
import { t } from '@/text';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { presentSharePrincipal, sharePrincipalKey } from '../sharePrincipalPresentation';
import { useShareViewerProfile } from '../useShareViewerProfile';
import type {
  ShareGrantRowModel,
  ShareOperationModel,
  ShareSheetActions,
  ShareSheetModel,
  ShareUiError,
  ShareUiReason,
} from '../shareSheetTypes';
import { parseTaskAccessRoster } from './taskJobAccess';
import type {
  createTaskShareAdapter,
  TaskShareDisclosure,
  TaskShareRecipientState,
  TaskShareSnapshot,
} from './taskShareAdapter';
import { failureCode, presentTaskShareFailure } from './taskShareFailure';

type TaskShareLevel = keyof ReturnType<typeof createTaskShareAdapter>['levels'];
type TaskShareRow = ShareGrantRowModel<TaskShareLevel>;

type Mutation =
  | Readonly<{
      kind: 'set';
      principal: PrincipalRefV1;
      accessLevel: TaskShareLevel;
    }>
  | Readonly<{ kind: 'remove'; principal: PrincipalRefV1 }>;
type Roster = Readonly<{
  ownerAccountId: string;
  ownerDisplayName?: string | null;
  access: ResourceCallerAccessV1 | null;
  grants: readonly TaskAccessGrantRowV1[];
}>;
type TaskRead = { todo: TaskShareDisclosure } | { issue: ShareUiError };
type State = Readonly<{
  phase: 'initial' | 'ready' | 'error';
  roster: Roster | null;
  taskRead: TaskRead | null;
  issue?: ShareUiError;
  operations: Readonly<Record<string, ShareOperationModel>>;
  pendingRemovals: Readonly<Record<string, Readonly<{ row: TaskAccessGrantRowV1; error: ShareUiError }>>>;
  confirmingRemoval: string | null;
}>;

const IDLE: ShareOperationModel = { kind: 'idle' };
const NO_TEAM_CONTEXTS: readonly [] = [];
const NO_GRANTS: readonly TaskAccessGrantRowV1[] = [];

/**
 * The task adapter's controller: one owner-qualified task's grants, read and written only through
 * the `tasks.internal.*` Actions. Every acknowledged roster replaces the last one, so the sheet never
 * shows a guess. Protocol projects the common disclosure from the admitted Task read.
 */
export function useTaskShareController(
  input: Readonly<{
    taskId: string;
    ownerAccountId: string;
    scope: ServerAccountScope;
    onAccessChanged?: () => void;
  }>,
): Readonly<{
  model: ShareSheetModel<TaskShareRow>;
  actions: ShareSheetActions<TaskShareLevel>;
  disclosure: TaskShareSnapshot | null;
  editTitle?: () => void;
  /** The viewer's own name, which the people directory leaves out. */
  viewerName?: ReadonlyMap<string, string>;
  encrypted: boolean;
  readiness: ReadonlyMap<string, TaskShareRecipientState>;
  sendKeys?: () => void;
  sendingKeys: boolean;
  issue?: ShareUiError;
  notice?: ShareUiReason;
  loading: boolean;
  retryContent(): void;
}> {
  const { taskId, ownerAccountId, scope, onAccessChanged } = input;
  const viewerProfile = useShareViewerProfile(scope);
  const viewerName = React.useMemo(() => {
    const name = viewerProfile ? formatAccountDisplayName(viewerProfile) : null;
    return name === null ? undefined : new Map([[sharePrincipalKey({ kind: 'account', accountId: scope.accountId }), name]]);
  }, [scope.accountId, viewerProfile]);
  const encryptionMode = useAccountEncryptionMode();
  const identity = `${scope.serverId}:${scope.accountId}:${ownerAccountId}:${taskId}`;
  const [execute] = React.useState(() => createFrontDoorActionExecute());
  const [state, setState] = React.useState<State>({
    phase: 'initial',
    roster: null,
    taskRead: null,
    operations: {},
    pendingRemovals: {},
    confirmingRemoval: null,
  });
  const { taskRead } = state;
  const task = taskRead && 'todo' in taskRead ? taskRead.todo : null;
  const [query, setQuery] = React.useState('');
  const [notice, setNotice] = React.useState<ShareUiReason | undefined>();
  const [revision, setRevision] = React.useState(0);
  const [sendingKeys, setSendingKeys] = React.useState(false);
  const [lastMutation] = React.useState(() => ({ current: new Map<string, Mutation>() }));
  const current = React.useRef<string | null>(identity);
  current.current = identity;
  React.useEffect(() => {
    current.current = identity;
    return () => {
      if (current.current === identity) current.current = null;
    };
  }, [identity]);
  const context = React.useMemo(
    () => ({
      surface: 'ui' as const,
      serverId: scope.serverId,
      expectedAccountId: scope.accountId,
    }),
    [scope.serverId, scope.accountId],
  );
  const address = React.useMemo(
    () => ({ taskId, ownerAccountId }),
    [taskId, ownerAccountId],
  );
  const actionScope = React.useMemo(
    () => ({ serverId: scope.serverId, accountId: scope.accountId }),
    [scope.serverId, scope.accountId],
  );

  const applyAccess = React.useCallback((result: ActionExecuteResult | null, key?: string) => {
    const access = parseTaskAccessRoster(result);
    setState((previous) => {
      const operations = key
        ? (({ [key]: _settled, ...rest }) => rest)(previous.operations)
        : previous.operations;
      if (access.kind === 'ready') {
        if (access.roster.access === null) {
          lastMutation.current.clear();
          return {
            phase: 'ready',
            roster: null,
            taskRead: null,
            operations: {},
            pendingRemovals: {},
            confirmingRemoval: null,
            issue: presentTaskShareFailure('task_access_revoked'),
          };
        }
        const pendingRemovals = { ...previous.pendingRemovals };
        if (key) {
          const partial = access.roster.pieceRemoval;
          const row = pendingRemovals[key]?.row ?? previous.roster?.grants.find(
            grant => sessionAccessSubjectKey(grant.principal) === key,
          );
          if (partial && row) {
            const message = [
              partial.remaining ? t('shareSheet.tasks.errors.piecesStillShared', { count: partial.remaining }) : '',
              partial.unchecked ? t('shareSheet.tasks.errors.piecesUnchecked', { count: partial.unchecked }) : '',
              partial.inventoryUnavailable ? t('shareSheet.tasks.errors.failed') : '',
            ].filter(Boolean).join(' ');
            const error = { code: 'task_access_failed', message, retryable: true };
            pendingRemovals[key] = { row, error };
            return {
              ...previous,
              phase: 'ready',
              issue: undefined,
              roster: access.roster,
              pendingRemovals,
              operations: { ...operations, [key]: { kind: 'error', error } },
            };
          }
          delete pendingRemovals[key];
          lastMutation.current.delete(key);
        }
        return {
          ...previous,
          phase: 'ready',
          operations,
          pendingRemovals,
          issue: undefined,
          roster: {
            ownerAccountId: access.roster.ownerAccountId,
            ownerDisplayName: access.roster.ownerDisplayName,
            access: access.roster.access,
            grants: access.roster.grants,
          },
        };
      }
      const error = presentTaskShareFailure(access.reason);
      return key
        ? {
            ...previous,
            operations: { ...operations, [key]: { kind: 'error', error } },
          }
        : { ...previous, phase: 'error', issue: error };
    });
  }, []);

  const readTask = React.useCallback(async (): Promise<TaskRead> => {
    const read = await execute('tasks.internal.read', { ...address, sharePreview: true }, context).catch(() => null);
    const parsed = read?.ok ? InternalTaskReadOutputSchema.safeParse(read.result) : null;
    if (parsed?.success && parsed.data.status === 'applied') {
      const { todo, sharePreviewGroup } = parsed.data;
      return { todo: { ...todo, sharePreviewGroup } };
    }
    const code = failureCode(read, parsed?.success ? parsed.data : null);
    return { issue: code === 'task_access_forbidden'
      ? { code, message: t('shareSheet.tasks.errors.noAccess'), retryable: false }
      : presentTaskShareFailure(code) };
  }, [address, context, execute]);

  const applyTaskRead = React.useCallback((next: TaskRead) => {
    if (current.current !== identity) return;
    setState(previous => previous.issue?.code === 'task_access_revoked'
      ? previous
      : { ...previous, taskRead: next });
  }, [identity]);

  const load = React.useCallback(async () => {
    const [grants, read] = await Promise.all([
      execute('tasks.internal.grants', address, context).catch(() => null),
      readTask(),
    ]);
    if (current.current !== identity) return;
    applyAccess(grants);
    applyTaskRead(read);
  }, [address, applyAccess, applyTaskRead, context, execute, identity, readTask]);
  React.useEffect(() => {
    void load();
  }, [load]);

  const applyTaskReceipt = React.useCallback(({ title, version, updatedAt }: TaskShareSnapshot) => {
    if (current.current !== identity) return;
    setState(previous => {
      if (!previous.taskRead || !('todo' in previous.taskRead)) return previous;
      const { todo } = previous.taskRead;
      if (version !== undefined && todo.version !== undefined && version < todo.version) return previous;
      // The title and version come from the write receipt; the rest still comes from the preview read.
      return { ...previous, taskRead: { todo: { ...todo, title, version, updatedAt } } };
    });
  }, [identity]);

  const editTitle = React.useCallback(() => {
    if (!task) return;
    void Modal.prompt(t('shareSheet.tasks.editTitle.title'), undefined, {
      defaultValue: task.title,
      confirmText: t('common.save'),
      beforeConfirm: async (value) => {
        if (current.current !== identity) throw new Error('task_access_revoked');
        const title = value.trim();
        if (!title) throw new Error('title_required');
        if (title === task.title) return;

        const result = await execute.confirmed(
          'tasks.internal.edit',
          { scope: actionScope, ...address, expectedVersion: task.version, fields: { title } },
          context,
        );
        const parsed = result.ok ? InternalTaskMutationOutputSchema.safeParse(result.result) : null;
        if (parsed?.success && parsed.data.status === 'applied') {
          applyTaskReceipt(parsed.data.todo);
          return;
        }
        if (parsed?.success && parsed.data.status === 'uncertain') {
          applyTaskRead(await readTask());
          throw new Error('uncertain');
        }
        const code = failureCode(result, parsed?.success ? parsed.data : null);
        if (code === 'task_not_found') {
          // The Home gives this one answer for "gone" and "you may no longer edit it"; the read tells which.
          const next = await readTask();
          void load();
          throw new Error('todo' in next ? 'task_access_forbidden' : code);
        }
        throw new Error(code);
      },
      describeFailure: (error) => {
        switch (error instanceof Error ? error.message : undefined) {
          case 'title_required': return t('shareSheet.tasks.editTitle.required');
          case 'task_access_forbidden':
          case 'task_access_revoked': return t('errors.permissionDenied');
          case 'task_not_found': return t('shareSheet.tasks.errors.notFound');
          case 'task_version_conflict': return t('shareSheet.tasks.editTitle.conflict');
          case 'uncertain': return t('sessionBoard.mutation.outcomeUnknown');
          default: return t('shareSheet.tasks.editTitle.failed');
        }
      },
    });
  }, [actionScope, address, applyTaskRead, applyTaskReceipt, context, execute, identity, load, readTask, task]);

  const mutate = React.useCallback(
    async (mutation: Mutation) => {
      const key = sessionAccessSubjectKey(mutation.principal);
      lastMutation.current.set(key, mutation);
      setState((previous) => ({
        ...previous,
        confirmingRemoval: null,
        operations: {
          ...previous.operations,
          [key]: { kind: mutation.kind === 'remove' ? 'removing' : 'saving' },
        },
      }));
      if (mutation.kind === 'remove') {
        const result = await execute('tasks.internal.unshare', {
          scope: actionScope, ...address, principal: mutation.principal,
        }, context).catch(() => null);
        if (current.current !== identity) return;
        applyAccess(result, key);
      } else {
        const result = await execute(
          'tasks.internal.share',
          {
            scope: actionScope,
            ...address,
            principal: mutation.principal,
            accessLevel: mutation.accessLevel,
          },
          context,
        ).catch(() => null);
        if (current.current !== identity) return;
        const parsed = result?.ok
          ? InternalTaskMutationOutputSchema.safeParse(result.result)
          : null;
        if (parsed?.success && parsed.data.status === 'applied') {
          applyTaskReceipt(parsed.data.todo);
          const grants = await execute('tasks.internal.grants', address, context).catch(() => null);
          if (current.current !== identity) return;
          applyAccess(grants, key);
        } else {
          const error = presentTaskShareFailure(
            failureCode(
              result,
              parsed?.success
                ? (parsed.data as { status: string; reason?: string })
                : null,
            ),
          );
          setState((previous) => ({
            ...previous,
            operations: {
              ...previous.operations,
              [key]: { kind: 'error', error },
            },
          }));
        }
      }
      onAccessChanged?.();
      setRevision((value) => value + 1);
    },
    [actionScope, address, applyAccess, applyTaskReceipt, context, execute, identity, onAccessChanged],
  );

  const roster = state.roster;
  const isOwner = roster?.access === 'owner';
  const editable = isOwner || roster?.access === 'admin';
  const canAdd = editable && task !== null;
  const canEditTitle = task !== null && hasResourceAccessLevelV1(roster?.access ?? null, 'edit');
  const issue = state.issue ?? (taskRead && 'issue' in taskRead ? taskRead.issue : undefined);
  const grants = roster?.grants ?? NO_GRANTS;
  const groupDisplayNames = useResourceGrantGroupDisplayNames({ scope, grants });
  const readiness = React.useMemo<ReadonlyMap<string, TaskShareRecipientState>>(
    () => new Map(grants.flatMap(row => row.readiness === undefined ? []
      : [[sessionAccessSubjectKey(row.principal), row.readiness] as const])),
    [grants],
  );
  const rows = React.useMemo<readonly TaskShareRow[]>(
    () => {
      const shown = new Map(grants.map(row => [sessionAccessSubjectKey(row.principal), row]));
      for (const [key, pending] of Object.entries(state.pendingRemovals)) {
        if (!shown.has(key)) shown.set(key, pending.row);
      }
      return [...shown.values()].map((row) => {
        const principal = presentSharePrincipal({
          ref: row.principal,
          name: row.principal.kind === 'group' ? groupDisplayNames.get(row.principal.groupId) ?? null : row.display.name,
          username: row.display.username,
          viewerAccountId: scope.accountId,
          profile:
            row.principal.kind === 'account' &&
            row.principal.accountId === scope.accountId
              ? viewerProfile
              : null,
        });
        const pending = state.pendingRemovals[principal.key];
        const value = row.accessLevel === 'admin' ? 'edit' : row.accessLevel;
        const operation = state.operations[principal.key] ?? IDLE;
        if (pending) return {
          grant: row.principal,
          principal,
          level: { kind: 'locked', value, reason: pending.error },
          removal: { kind: 'blocked', reason: pending.error },
          operation,
        };
        return {
          grant: row.principal,
          principal,
          level: { kind: 'editable', value, options: ['view', 'edit'] },
          removal:
            state.confirmingRemoval === principal.key
              ? {
                  kind: 'confirming',
                  consequences: [
                    row.principal.kind === 'account'
                      ? t('shareSheet.removeLosesPerson', {
                          name: principal.displayName,
                        })
                      : t('shareSheet.removeLosesMembers', {
                          name: principal.displayName,
                        }),
                  ],
                }
              : { kind: 'allowed' },
          operation,
        };
      });
    },
    [
      grants,
      groupDisplayNames,
      state.operations,
      state.pendingRemovals,
      state.confirmingRemoval,
      scope.accountId,
      viewerProfile,
    ],
  );
  const owner =
    roster
      ? {
          principal: presentSharePrincipal({
            ref: { kind: 'account', accountId: roster.ownerAccountId },
            name: roster.ownerDisplayName,
            profile: roster.ownerAccountId === scope.accountId ? viewerProfile : null,
            viewerAccountId: scope.accountId,
          }),
        }
      : null;
  const directory = useSessionAccessDirectory({
    scope,
    availability: 'available',
    contextTeams: NO_TEAM_CONTEXTS,
    operations: state.operations,
    revision,
    enabled: canAdd,
  });

  const sendKeys = React.useCallback(async () => {
    setSendingKeys(true);
    // The person sees whom the sheet lists and sends them the keys, so their own record names exactly those first.
    const result = await recordItemShare(actionScope, 'task', {
      id: buildTaskAddressKeyV1(address),
      audience: itemShareAudienceOfV1(grants.map((row) => row.principal)),
    })
      .then(() =>
        execute(
          'tasks.internal.prepare',
          { scope: actionScope, ...address },
          context,
        ),
      )
      .catch(() => null);
    if (current.current !== identity) return;
    const parsed = result?.ok
      ? InternalTaskPrepareOutputSchema.safeParse(result.result)
      : null;
    if (parsed?.success && parsed.data.status === 'prepared') {
      const grants = await execute('tasks.internal.grants', address, context).catch(
        () => null,
      );
      if (current.current !== identity) return;
      applyAccess(grants);
      setNotice(undefined);
    } else {
      setNotice(presentTaskShareFailure(failureCode(result)));
    }
    setSendingKeys(false);
  }, [actionScope, address, applyAccess, context, execute, grants, identity]);

  const actions = React.useMemo<ShareSheetActions<TaskShareLevel>>(
    () => ({
      setQuery,
      retryDirectory: directory.retry,
      loadMore: directory.loadMore,
      addPrincipal: (principal) => {
        void mutate({ kind: 'set', principal, accessLevel: 'view' });
      },
      retryMutation: (grant) => {
        const mutation = lastMutation.current.get(
          sessionAccessSubjectKey(grant),
        );
        if (mutation) void mutate(mutation);
      },
      setAccessLevel: (grant, accessLevel) => {
        void mutate({ kind: 'set', principal: grant, accessLevel });
      },
      requestRemove: (grant) => {
        const key = sessionAccessSubjectKey(grant);
        if (
          editable &&
          grants.some((row) => sessionAccessSubjectKey(row.principal) === key)
        ) {
          setState((previous) => ({ ...previous, confirmingRemoval: key }));
        }
      },
      confirmRemove: (grant) => {
        if (
          editable &&
          state.confirmingRemoval === sessionAccessSubjectKey(grant)
        )
          void mutate({ kind: 'remove', principal: grant });
      },
      cancelRemove: (grant) => {
        setState((previous) =>
          previous.confirmingRemoval === sessionAccessSubjectKey(grant)
            ? { ...previous, confirmingRemoval: null }
            : previous,
        );
      },
      explain: setNotice,
    }),
    [
      directory.loadMore,
      directory.retry,
      editable,
      grants,
      mutate,
      state.confirmingRemoval,
    ],
  );

  return {
    model: {
      revision,
      editable,
      stale: state.phase === 'error' && roster !== null,
      owner,
      grants: rows,
      directory: { query, sections: canAdd ? directory.sections : [] },
    },
    actions,
    disclosure: task,
    ...(canEditTitle ? { editTitle } : {}),
    ...(viewerName ? { viewerName } : {}),
    encrypted: isOwner ? encryptionMode === 'e2ee' : false,
    readiness,
    ...(editable && encryptionMode === 'e2ee' && grants.length > 0
      ? {
          sendKeys: () => {
            void sendKeys();
          },
        }
      : {}),
    sendingKeys,
    ...(issue ? { issue } : {}),
    ...(notice ? { notice } : {}),
    loading: state.phase === 'initial',
    retryContent: () => {
      void load();
    },
  };
}
