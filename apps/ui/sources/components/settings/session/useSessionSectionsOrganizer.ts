import * as React from 'react';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { resolveAnchoredListMoveV1 } from '@happier-dev/protocol/actions/anchoredListOrderV1';
import type { EntityDragScopeV1 } from '@happier-dev/protocol/plugins/ui';

import {
  confirmSessionFolderArchive,
  confirmSessionSectionRemoval,
  createSessionFolderWithPrompt,
  presentSessionFolderWriteFailure,
  presentSessionSectionArchiveOutcome,
  requestSessionSectionName,
} from '@/components/sessions/organization/sessionSectionEditing';
import {
  entityReorderPreview,
  entityReorderRefused,
  useEntityReorderAction,
  type EntityFlatReorderBinding,
} from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import {
  buildSessionSectionGroupKey,
  projectSessionFolderSubtreeMembership,
  resolveSessionSectionDisplayTitle,
  type SessionSection,
} from '@/sync/domains/session/organization/sections';
import { buildSessionOrganizationListViewState, readSessionFolderDirectMemberCount } from '@/sync/domains/session/organization/viewState';
import {
  archiveSessionSection,
  writeSessionSectionDefinition,
} from '@/sync/ops/sessionOrganization/sessionOrganizationMutationOwner';
import { requireSessionOrganizationMutationScope } from '@/sync/ops/sessionOrganization/requireSessionOrganizationMutationScope';
import {
  useActiveServerAccountScope,
  useSessionOrganizationProjection,
} from '@/sync/store/hooks';
import { t } from '@/text';

export type SessionSectionsOrganizerRow = Readonly<{
  sectionId: string;
  title: string;
  icon: string | null;
  locked: boolean;
  /** Complete membership only; omitted while unproven (unknown is not zero). */
  memberCount?: number;
}>;

const EMPTY_ROWS: readonly SessionSectionsOrganizerRow[] = Object.freeze([]);

/** The selected Home's Account sections in their order, as Settings names them. Read only. */
export function useSessionSectionRows() {
  const scope = useActiveServerAccountScope();
  const serverId = scope?.serverId ?? null;
  const projection = useSessionOrganizationProjection(serverId);
  const viewState = React.useMemo(
    () =>
      buildSessionOrganizationListViewState({
        serverId: serverId ?? '',
        projection,
      }),
    [projection, serverId],
  );
  const folders = viewState.sections;
  const sections = React.useMemo(() => folders.filter(folder => !folder.parentId && !folder.project), [folders]);
  const memberKeysByFolder = viewState.sectionMemberSessionKeysBySectionKey;
  const membershipComplete = serverId
    ? viewState.sectionMembershipCompleteByServerId[serverId] === true
    : false;
  const rows = React.useMemo((): readonly SessionSectionsOrganizerRow[] => {
    if (!serverId) return EMPTY_ROWS;
    const membership = membershipComplete ? projectSessionFolderSubtreeMembership(folders, memberKeysByFolder, null) : null;
    return sections.map((section) => ({
      sectionId: section.address.sectionId,
      title: resolveSessionSectionDisplayTitle(section.display),
      icon: section.display.status === 'available' ? section.display.value.icon : null,
      locked: section.display.status !== 'available',
      ...(membership ? { memberCount: membership.get(buildSessionSectionGroupKey(section.address))?.count ?? 0 } : {}),
    }));
  }, [folders, memberKeysByFolder, membershipComplete, sections, serverId]);

  return { scope, serverId, sections, rows, viewState };
}

/**
 * Settings → Sessions → Sections: the rows above and every section Action a person can take on a
 * definition (create, rename, icon, reorder, archive all, remove). Each write is the same section
 * Action the list and agents use; this owns no section state of its own.
 */
export function useSessionSectionsOrganizer() {
  const { scope, serverId, sections, rows, viewState } = useSessionSectionRows();
  const latest = React.useRef({ serverId, rows, sections, viewState });
  latest.current = { serverId, rows, sections, viewState };
  const run = React.useCallback(
    async (mutation: (serverId: string) => Promise<void>) => {
      const current = latest.current.serverId;
      if (!current) return;
      try {
        await mutation(current);
      } catch (error) {
        presentSessionFolderWriteFailure(error);
      }
    },
    [],
  );
  const write = React.useCallback(
    async (
      serverIdForWrite: string,
      actionId: Parameters<typeof writeSessionSectionDefinition>[0]['actionId'],
      input: Readonly<Record<string, unknown>>,
    ) => {
      await writeSessionSectionDefinition({
        scope: await requireSessionOrganizationMutationScope(serverIdForWrite),
        actionId,
        input,
      });
    },
    [],
  );
  const create = React.useCallback(
    () =>
      run(async (home) => {
        const scope = await requireSessionOrganizationMutationScope(home);
        await createSessionFolderWithPrompt(name => writeSessionSectionDefinition({
          scope, actionId: 'session.folders.create', input: { name },
        }));
      }),
    [run],
  );
  const rename = React.useCallback(
    (sectionId: string) =>
      run(async (home) => {
        const row = latest.current.rows.find(candidate => candidate.sectionId === sectionId);
        if (!row || row.locked) return;
        await requestSessionSectionName(row.title, 'section', name =>
          write(home, 'session.folders.update', { folderId: sectionId, name }),
        );
      }),
    [run, write],
  );
  const changeIcon = React.useCallback(
    (sectionId: string, icon: string) =>
      run(async (home) => {
        await write(home, 'session.folders.update', { folderId: sectionId, icon });
      }),
    [run, write],
  );
  const remove = React.useCallback(
    (sectionId: string) =>
      run(async (home) => {
        const row = latest.current.rows.find(candidate => candidate.sectionId === sectionId);
        if (!row) return;
        const section: SessionSection | undefined =
          latest.current.sections.find(
            (candidate) => candidate.address.sectionId === sectionId,
          );
        const { viewState } = latest.current;
        const count = section ? readSessionFolderDirectMemberCount(viewState, section.address) : undefined;
        const scope = await requireSessionOrganizationMutationScope(home);
        await confirmSessionSectionRemoval(row.title, section, viewState.sections, count, async () => {
          await writeSessionSectionDefinition({ scope, actionId: 'session.folders.delete', input: { folderId: sectionId } });
        });
      }),
    [run],
  );
  const archiveSection = React.useCallback(async (sectionId: string) => {
    await run(async (home) => {
      const { rows, viewState } = latest.current;
      const row = rows.find(candidate => candidate.sectionId === sectionId);
      if (!row) return;
      const scope = await requireSessionOrganizationMutationScope(home);
      const section = { address: { serverId: home, sectionId }, viewState };
      if (!await confirmSessionFolderArchive(row.memberCount, section)) return;
      presentSessionSectionArchiveOutcome(await archiveSessionSection({ scope, sectionId }));
    });
  }, [run]);
  const [, archive] = useHappyAction(archiveSection);

  const dragScope = React.useMemo(
    (): EntityDragScopeV1 | null =>
      scope ? { serverId: scope.serverId, accountId: scope.accountId } : null,
    [scope?.accountId, scope?.serverId],
  );
  const executeReorder = useEntityReorderAction(dragScope);
  const reorder = React.useMemo((): EntityFlatReorderBinding => {
    const items = rows.map((row) => ({ id: row.sectionId, title: row.title }));
    const ids = items.map((item) => item.id);
    return {
      scope: dragScope,
      kind: 'session-folder',
      items,
      getItem: (id) =>
        dragScope && ids.includes(id)
          ? { kind: 'session-folder', scope: dragScope, folderId: id }
          : null,
      getSourceId: (item) =>
        item.kind === 'session-folder' ? item.folderId : null,
      resolve: (sectionId, position) => {
        const moved = resolveAnchoredListMoveV1(ids, sectionId, position);
        if (!moved || moved.every((id, index) => id === ids[index])) {
          return entityReorderRefused(
            ids.includes(sectionId) ? 'same-position' : 'reorder_target_gone',
          );
        }
        return {
          status: 'allowed',
          effect: {
            actionId: 'session.folders.reorder',
            input: {
              folderId: sectionId,
              beforeFolderId: moved[moved.indexOf(sectionId) + 1] ?? null,
            },
            preview: entityReorderPreview(position, items),
          },
        };
      },
      execute: executeReorder,
    };
  }, [dragScope, executeReorder, rows]);

  return {
    serverId,
    sections: rows,
    reorder,
    create,
    rename,
    changeIcon,
    remove,
    archive,
  };
}
