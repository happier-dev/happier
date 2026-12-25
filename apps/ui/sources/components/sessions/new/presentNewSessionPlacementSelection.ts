import type { PluginUiSessionPlacementCandidateV1, PluginUiSessionPlacementProjectQueryV1 } from '@happier-dev/protocol/plugins/ui';
import { SelectionList, SELECTION_LIST_MODAL_MAX_HEIGHT, resolveSelectionListModalHeightBehavior } from '@/components/ui/selectionList';
import type { PopoverAnchor } from '@/components/ui/popover';
import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import { t } from '@/text';
import { createNewSessionPlacementSelectionStep, createSavedProjectPlacementSection } from './newSessionPlacementSelectionStep';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { openProjectCloneDraft, showProjectOpenDialog } from '@/components/projects/activation/projectOpenPresentation';
import { readSessionPlacementCandidateRows } from './useSessionPlacementCandidateRows';

/** No-invoke presentation of New Session's existing saved-project picker. */
export function presentNewSessionPlacementSelection(
    source: readonly PluginUiSessionPlacementCandidateV1[] | Readonly<{
        query: PluginUiSessionPlacementProjectQueryV1;
        lifetime: ServerAccountScopeLifetime;
        onEmpty?: () => void;
    }>,
    anchor?: PopoverAnchor,
) {
    const deferred = createDeferredOnce<PluginUiSessionPlacementCandidateV1 | null>();
    let modalId = '';
    let closed = false;
    const settle = (candidate: PluginUiSessionPlacementCandidateV1 | null) => {
        if (closed) return;
        closed = true;
        deferred.resolve(candidate);
        if (modalId) Modal.hide(modalId);
    };
    const close = () => settle(null);
    // A repository with no checkout yet is cloned here, and the new checkout answers the picker.
    const projectSource = 'query' in source ? source : null;
    const repositoryQuery = projectSource?.query.kind === 'repository' ? projectSource.query : null;
    const cloneRepository = projectSource && repositoryQuery ? () => {
        const { deployment, repository } = repositoryQuery.repository;
        openProjectCloneDraft(
            route => showProjectOpenDialog(route, ({ workspace }) => settle({
                projectKey: { id: workspace.workspaceId }, serverId: workspace.serverId,
                machineId: 'machineId' in workspace ? workspace.machineId : workspace.controller.machineId,
                rootPath: workspace.rootPath, reachable: true, worktrees: [],
            })),
            projectSource.lifetime.scope.serverId, `${deployment}/${repository}`, projectSource.lifetime,
        );
    } : undefined;
    modalId = Modal.show({
        component: SelectionList,
        props: {
            rootStep: 'query' in source ? {
                id: 'new-session-saved-project-placement',
                title: t('newSession.selectWorkingDirectoryTitle'),
                inputPlaceholder: t('common.search'),
                sections: [createSavedProjectPlacementSection({ query: source.query, scope: source.lifetime.scope, onSelect: settle,
                    ...(cloneRepository ? { onClone: cloneRepository } : {}),
                    ...(source.onEmpty === undefined ? {} : { onEmpty: () => { source.onEmpty?.(); close(); } }),
                })],
            } : createNewSessionPlacementSelectionStep({ rows: readSessionPlacementCandidateRows(source), onSelect: settle }),
            onSelect: () => {},
            onRequestClose: close,
            selectedOptionId: null,
            maxHeight: SELECTION_LIST_MODAL_MAX_HEIGHT,
            heightBehavior: resolveSelectionListModalHeightBehavior(),
        },
        chrome: createAnchoredPickerChrome({ title: t('newSession.selectWorkingDirectoryTitle'), anchor }),
        onRequestClose: close,
        onHostUnmount: close,
        closeOnBackdrop: true,
    });
    if (!modalId) close();
    else if (closed) Modal.hide(modalId);
    return { result: deferred.promise, close };
}
