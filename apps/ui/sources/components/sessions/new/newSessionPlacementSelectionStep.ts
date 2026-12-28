import type { PluginUiSessionPlacementCandidateV1, PluginUiSessionPlacementProjectQueryV1 } from '@happier-dev/protocol/plugins/ui';
import type { SelectionListSectionDescriptor, SelectionListStep } from '@/components/ui/selectionList';
import { SELECTION_LIST_VIRTUALIZATION_THRESHOLD } from '@/components/ui/selectionList/_constants';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import type { SessionPlacementCandidateRow } from './serverStartDraftCandidateSelection';

type PlacementSelectionParams = Readonly<{
    rows: readonly SessionPlacementCandidateRow[];
    onSelect: (candidate: PluginUiSessionPlacementCandidateV1) => void;
}>;

/** The saved-project choices, as one section: the picker below and the folder chip's picker both list them. */
export function createNewSessionPlacementCandidatesSection(
    params: PlacementSelectionParams & Readonly<{ title?: string }>,
): Extract<SelectionListSectionDescriptor, { kind: 'static' }> {
    return {
        kind: 'static',
        id: 'new-session-seeded-placement-candidates',
        ...(params.title ? { title: params.title } : {}),
        options: params.rows.map((row) => ({
            id: `new-session-seeded-placement:${row.index}`,
            label: row.title,
            ...(row.subtitle ? { subtitle: row.subtitle } : {}),
            // Machine and folder both tell projects apart: line 2 wraps instead of cutting either off.
            subtitleLines: 2,
            onSelect: () => params.onSelect(row.candidate),
        })),
    };
}

/** The saved-project choices used by preparation before authoring. */
export function createNewSessionPlacementSelectionStep(params: PlacementSelectionParams): SelectionListStep {
    return {
        id: 'new-session-seeded-placement-root',
        title: t('newSession.selectWorkingDirectoryTitle'),
        sections: [createNewSessionPlacementCandidatesSection(params)],
    };
}

/** Shared by the standalone picker and the New Session folder popover. */
export function createSavedProjectPlacementSection(params: Readonly<{
    query: PluginUiSessionPlacementProjectQueryV1;
    scope: ServerAccountScope;
    onSelect: PlacementSelectionParams['onSelect'];
    onEmpty?: () => void;
    /** Offers to clone the queried repository from any page. */
    onClone?: () => void;
    title?: string;
}>, pageRequest?: Readonly<{ offset: number; search: string }>): SelectionListSectionDescriptor {
    const offset = pageRequest?.offset ?? 0;
    return {
        kind: 'dynamic',
        id: `new-session-saved-projects:${offset}`,
        resolverKey: JSON.stringify([params.scope, params.query, pageRequest?.search]),
        title: params.title,
        debounceMs: 0,
        retryLabel: t('common.retry'),
        async resolve(input, signal) {
            const search = pageRequest?.search ?? input;
            const [
                { getStorage },
                { readCurrentProjectAccountRows },
                { listProjectPlacementPage },
                { readSessionPlacementCandidateRows },
            ] = await Promise.all([
                import('@/sync/domains/state/storageStore'),
                import('@/sync/domains/workspaces/projectAccountRows'),
                import('@/sync/ops/actions/listProjects'),
                import('./useSessionPlacementCandidateRows'),
            ]);
            if (signal.aborted) return { options: [] };
            const storage = getStorage();
            const held = readCurrentProjectAccountRows(storage.getState());
            const rows = held?.status === 'ready' && areServerAccountScopesEqual(held.scope, params.scope)
                ? held : await (await getSyncSingleton().projectAccountRowsOwnerFor(params.scope))?.read(signal);
            if (signal.aborted) return { options: [] };
            if (!rows || !areServerAccountScopesEqual(rows.scope, params.scope)
                || !areServerAccountScopesEqual(storage.getState().profileScope, params.scope)) {
                throw new Error('Project Account is unavailable');
            }
            const page = listProjectPlacementPage({
                serverId: params.scope.serverId,
                offset,
                limit: SELECTION_LIST_VIRTUALIZATION_THRESHOLD,
                search,
                ...(params.query.kind === 'repository'
                    ? { repository: params.query.repository } : { sourceWorkspaceId: params.query.sourceWorkspaceId }),
            }, rows);
            const candidates = page.items.flatMap((item): PluginUiSessionPlacementCandidateV1[] => item.machineId === undefined ? [] : [{
                projectKey: item.projectKey, serverId: item.serverId, machineId: item.machineId, rootPath: item.rootPath,
                ...(typeof item.label === 'string' ? { label: item.label } : {}), reachable: item.reachable === true,
                // Placement carries the entries available to the picker. The Worktree picker reads live SCM separately.
                worktrees: item.worktrees ?? [],
            }]);
            const { options: candidatesOptions } = createNewSessionPlacementCandidatesSection({
                rows: readSessionPlacementCandidateRows(candidates), onSelect: params.onSelect,
            });
            const options = params.onClone && params.query.kind === 'repository' ? [...candidatesOptions, {
                id: 'new-session-saved-projects-clone', label: t('projects.identity.addClone'),
                subtitle: params.query.repository.repository, onSelect: params.onClone,
            }] : candidatesOptions;
            const next = page.nextOffset;
            if (offset === 0 && !search.trim() && next === undefined && !page.truncated && options.length === 0) {
                params.onEmpty?.();
            }
            return { options: next === undefined ? options : [...options, {
                id: `new-session-saved-projects-more:${next}`,
                label: t('common.more'),
                searchText: search,
                openStep: {
                    id: `new-session-saved-projects:${next}`,
                    title: params.title ?? t('newSession.selectWorkingDirectoryTitle'),
                    disableInputFilter: true,
                    sections: [createSavedProjectPlacementSection(params, { offset: next, search })],
                },
            }] };
        },
    };
}
