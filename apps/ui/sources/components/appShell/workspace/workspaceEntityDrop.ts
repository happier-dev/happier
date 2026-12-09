import type { EntityDragItemV1, EntityDragKindV1, EntityDragScopeV1, EntityDropEffectV1, EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { entityDragScopesEqualV1 } from '@happier-dev/protocol/plugins/ui/entityDragDrop';
import { hrefForDestinationRef, resolveDestinationRefFromHref, type CompactAppDestination, type DestinationRef } from '../destinations/compactAppDestinationCatalog';
import type { SplitCanvasDropTarget } from '../splitCanvas/model/splitCanvasTypes';
import type { WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { createWorkspaceDestinationSplit } from './workspaceSplit';
import { isWorkspaceSingletonDestination, workspaceDestinationNavigationIdentity } from './workspaceDestinationPolicy';
import { sameDestinationRef } from './workspaceState';
import { resolveWorkspaceTabCanvasDrop, resolveWorkspaceTabStripDrop } from './workspaceDropOperations';
import { buildWorkspaceFileLink } from '@/utils/url/sessionFileDeepLink';
import { isSafeWorkspaceFilePath, type WorkspaceFileOpenInput } from '@happier-dev/protocol/actions/workspaceActionFamily';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { t } from '@/text';
import type { PaneDropAdmission } from '../splitCanvas/presentation/paneDropPresentation';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { buildSessionDetailsHref } from '@/components/sessions/panes/url/sessionPaneUrlState';

export const WORKSPACE_ENTITY_KINDS: readonly EntityDragKindV1[] = [
    'workspace-tab', 'session', 'workflow', 'destination', 'repository-file', 'artifact', 'session-board-item',
];

type WorkspaceEntityDestinationInput = Readonly<{
    scope: EntityDragScopeV1;
    catalog: readonly CompactAppDestination[];
    workspaceRefs: readonly WorkspaceRefV1[];
}>;

function resolveWorkspaceEntityFile(item: EntityDragItemV1, input: Readonly<{
    scope: EntityDragScopeV1;
    workspaceRefs: readonly WorkspaceRefV1[];
}>): WorkspaceFileOpenInput | null {
    if (item.kind !== 'repository-file' || item.entryKind === 'directory' || !item.workspaceId
        || !entityDragScopesEqualV1(item.scope, input.scope)) return null;
    const resolution = resolveWorkspaceRefById(input.workspaceRefs, item.workspaceId, item.scope.serverId);
    if (resolution.kind !== 'resolved') return null;
    const ref = resolution.ref;
    const scope = workspaceScopeFromProject(ref, ref.rootPath);
    if (scope.machineId !== item.machineId) return null;
    const path = resolvePathRelativeToRoot({ path: item.path, root: scope.rootPath, preservePathSpelling: true }) ?? item.path;
    if (!isSafeWorkspaceFilePath(path)) return null;
    return { target: { kind: 'project', workspaceRefId: ref.id, serverId: scope.serverId,
        ...(scope.workspace ? {} : { machineId: scope.machineId }), rootPath: scope.rootPath }, path };
}

/** Destination catalog and persisted WorkspaceRefs remain the only href authorities. */
const SESSION_IDENTITY_PARAMS: ReadonlySet<string> = new Set(['id', 'serverId', 'accountId']);
const PROJECT_DEFAULT_PARAMS: ReadonlySet<string> = new Set(['workspaceRefId', 'serverId', 'accountId', 'pageId', 'activeRootPath', 'worktreeId']);

function existingTabRequiresRetarget(
    existingTarget: DestinationRef | undefined,
    incomingTarget: DestinationRef,
    catalog: readonly CompactAppDestination[],
    scope: EntityDragScopeV1,
): boolean {
    if (!existingTarget) return false;
    const existingHref = hrefForDestinationRef(catalog, existingTarget);
    const normalizedExisting = existingHref ? resolveDestinationRefFromHref(catalog, existingHref) : existingTarget;
    if (!normalizedExisting || sameDestinationRef(normalizedExisting, incomingTarget)) return false;
    if (isWorkspaceSingletonDestination(catalog, incomingTarget)) return true;
    if (workspaceDestinationNavigationIdentity(incomingTarget, catalog, scope) !== null) return true;
    if (incomingTarget.kind === 'project') {
        const isDefault = (incomingTarget.params.pageId ?? 'overview') === 'overview'
            && Object.keys(incomingTarget.params).every(key => PROJECT_DEFAULT_PARAMS.has(key));
        return !isDefault;
    }
    if (incomingTarget.kind === 'session') {
        return Object.keys(incomingTarget.params).some(key => !SESSION_IDENTITY_PARAMS.has(key));
    }
    return false;
}

function resolveWorkspaceEntityDestination(item: EntityDragItemV1, input: WorkspaceEntityDestinationInput): Readonly<{
    href: string;
    ref: DestinationRef;
    file: WorkspaceFileOpenInput | null;
}> | null {
    if (!entityDragScopesEqualV1(item.scope, input.scope)) return null;
    let href: string | null = null;
    if (item.kind === 'destination') href = item.href;
    if (item.kind === 'session') href = hrefForDestinationRef(input.catalog, {
        kind: 'session', params: { id: item.address.sessionId, serverId: item.address.serverId, accountId: item.scope.accountId },
    });
    if (item.kind === 'workflow') href = hrefForDestinationRef(input.catalog, {
        kind: 'workflow', params: { id: item.workflowId },
    });
    if (item.kind === 'artifact') href = artifactViewRoute(item.artifactId);
    if (item.kind === 'session-board-item') href = buildSessionDetailsHref({
        ...item.address,
        details: { kind: 'board', focusTarget: { kind: 'item', itemId: item.itemId } },
    });
    const file = resolveWorkspaceEntityFile(item, input);
    if (file) href = buildWorkspaceFileLink(file);
    if (!href) return null;
    const ref = resolveDestinationRefFromHref(input.catalog, href);
    if (!ref || (ref.params.serverId && !areServerProfileIdentifiersEquivalent(ref.params.serverId, input.scope.serverId))
        || (ref.params.accountId && ref.params.accountId !== input.scope.accountId)) return null;
    if (ref.kind === 'project' && !file) {
        if (resolveWorkspaceRefById(input.workspaceRefs, ref.params.workspaceRefId, input.scope.serverId).kind !== 'resolved') return null;
    }
    const canonicalHref = hrefForDestinationRef(input.catalog, ref);
    return canonicalHref ? { href: canonicalHref, ref, file } : null;
}

export function resolveWorkspaceEntityHref(item: EntityDragItemV1, input: WorkspaceEntityDestinationInput): string | null {
    return resolveWorkspaceEntityDestination(item, input)?.href ?? null;
}

export function resolveWorkspaceEntityDrop(input: Readonly<{
    workspace: WorkspaceNavigationContextValue;
    scope: EntityDragScopeV1;
    item: EntityDragItemV1;
    target: SplitCanvasDropTarget;
    beforeTabId?: string | null;
    availableSizePx?: number;
    minimumExistingSizePx?: number;
    catalog: readonly CompactAppDestination[];
    workspaceRefs: readonly WorkspaceRefV1[];
}>): PaneDropAdmission {
    const refuse = (code: string): PaneDropAdmission => ({ status: 'refused', reason: { code } });
    const { workspace, item, target, scope } = input;
    if (!workspace.active || workspace.phone || !entityDragScopesEqualV1(item.scope, scope)) return refuse('workspace_scope_unavailable');
    const group = workspace.state.groups[target.leafId];
    if (!group || (workspace.state.maximizedGroupId && workspace.state.maximizedGroupId !== group.id)) return refuse('workspace_group_unavailable');
    let effect: Omit<EntityDropEffectV1, 'preview'>;
    let previewIndex = 0;
    const previewId = () => {
        let id: string;
        do { id = `__drop-preview__:${++previewIndex}`; } while (workspace.state.tabs[id] || workspace.state.groups[id]);
        return id;
    };
    if (item.kind === 'workspace-tab') {
        const source = Object.values(workspace.state.groups).find(candidate => candidate.tabIds.includes(item.tabId));
        if (!source || !workspace.state.tabs[item.tabId]) return refuse('workspace_tab_not_found');
        if (target.placement === 'center') {
            const action = input.beforeTabId === undefined
                ? resolveWorkspaceTabCanvasDrop(workspace.state, { tabId: item.tabId, target, createId: previewId })
                : resolveWorkspaceTabStripDrop(workspace.state, { tabId: item.tabId, groupId: group.id, beforeTabId: input.beforeTabId })[0];
            if (!action) return refuse('workspace_tab_already_here');
            effect = { actionId: source.id === group.id ? 'workspace.tabs.reorder' : 'workspace.tabs.move',
                input: source.id === group.id ? { tabId: item.tabId, beforeTabId: input.beforeTabId ?? null }
                    : { tabId: item.tabId, targetGroupId: group.id, beforeTabId: input.beforeTabId ?? null } };
        } else {
            if (!resolveWorkspaceTabCanvasDrop(workspace.state, { target, tabId: item.tabId,
                    availableSizePx: input.availableSizePx, minimumExistingSizePx: input.minimumExistingSizePx,
                    createId: previewId })) return refuse(source.id === group.id && source.tabIds.length === 1
                        ? 'workspace_tab_cannot_split_own_pane' : 'workspace_split_unavailable');
            effect = { actionId: 'workspace.split', input: { tabId: item.tabId, groupId: group.id, direction: target.placement } };
        }
    } else {
        const destination = resolveWorkspaceEntityDestination(item, input);
        if (!destination) return refuse('workspace_destination_unavailable');
        const { href, ref: destinationRef, file } = destination;
        const existing = workspace.findOpenHref?.(href);
        if (existing) {
            const retarget = Boolean(file) || existingTabRequiresRetarget(
                workspace.state.tabs[existing.tabId]?.target,
                destinationRef,
                input.catalog,
                scope,
            );
            if (target.placement === 'center') {
                if (!retarget) return { status: 'allowed', effect: { actionId: 'workspace.tabs.activate', input: { tabId: existing.tabId } } };
            } else {
                const move = resolveWorkspaceEntityDrop({ ...input, item: { kind: 'workspace-tab', scope, tabId: existing.tabId } });
                if (!retarget || move.status !== 'allowed') return move;
            }
            // A retained checkout, singleton app-page subpath, or addressed sub-destination still has to open the dropped target.
        } else if (target.placement !== 'center') {
            const destination = resolveDestinationRefFromHref(input.catalog, href);
            if (input.availableSizePx === undefined || input.minimumExistingSizePx === undefined
                || !destination || !createWorkspaceDestinationSplit(workspace.state, {
                    groupId: group.id, tab: { id: previewId(), target: destination, pinned: false, preview: false },
                    direction: target.placement, availableSizePx: input.availableSizePx,
                    minimumExistingSizePx: input.minimumExistingSizePx, createId: previewId,
                })) return refuse('workspace_split_unavailable');
        }
        const mode = target.placement === 'center' ? 'newTab'
            : ({ left: 'splitLeft', right: 'splitRight', up: 'splitUp', down: 'splitDown' } as const)[target.placement];
        effect = { actionId: 'workspace.tabs.open', input: { ...(file ? { file } : { href }), groupId: group.id, mode,
            beforeTabId: input.beforeTabId ?? null, reuseExisting: true } };
    }
    return { status: 'allowed', effect };
}

/** The UI Action executor retains Account custody, policy and the mounted workspace adapter. */
export async function executeWorkspaceEntityDrop(effect: EntityDropEffectV1, scope: EntityDragScopeV1): Promise<EntityDropOutcomeV1> {
    const { isWorkspaceActionId } = await import('@happier-dev/protocol/actions/workspaceActionFamily');
    if (!isWorkspaceActionId(effect.actionId)) return { status: 'refused', reason: { code: 'unsupported_action', message: t('common.unavailable') } };
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    try {
        const result = await createDefaultActionExecutor().execute(effect.actionId, effect.input, {
            surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId,
            authority: 'present_user', actionCaller: { kind: 'host' },
        });
        if (result.ok) return { status: 'applied' };
        return { status: result.errorCode === 'outcome_unknown' || result.errorCode === 'approval_execution_outcome_unknown'
            || result.errorCode === 'server_unreachable' ? 'unknown' : 'refused',
            reason: { code: result.errorCode, message: result.error || t('common.unavailable') } };
    } catch {
        return { status: 'unknown', reason: { code: 'workspace_outcome_unknown', message: t('common.unavailable') } };
    }
}
