import { entityDragScopesEqualV1, type EntityDragItemV1, type EntityDropAdmissionV1,
    type EntityDropPreviewV1, type EntityDropReasonV1 } from '@happier-dev/protocol/plugins/ui';
import { SetSessionFolderAssignmentRequestSchema } from '@happier-dev/protocol/sessions/organization/mutations';
import { resolveSessionListItemOrganizationEligibility, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildSessionOrganizationServerKey } from '@/sync/domains/session/organization/keys';
import { buildSessionSectionGroupKey, projectSessionFolderPickerRows, resolveSessionSectionDisplayTitle, type SessionSection } from '@/sync/domains/session/organization/sections';
import { SessionOrganizationMoveInputSchema } from '@happier-dev/protocol/actions/sessionOrganizationMoveAction';
import { SessionSpaceMembershipSetInputV1Schema, type SessionSpaceMembershipSetInputV1 } from '@happier-dev/protocol/actions';
import { areAccountSettingsScopesEqual } from '@/sync/domains/settings/scope/accountSettingsScope';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { resolveSessionListDragIntent, resolveSessionListDragTree, type CommitSessionListDragIntentContext,
    type SessionListDragAdmission } from './commitSessionListDragIntent';
import type { SessionListDragIntent } from './_types';
import { buildSessionListTreeRows } from '../drop-resolution/buildSessionListTreeRows';
import { treeRowId } from '../drop-resolution/treeRowId';
import type { SessionListTreeContainerMetadata, SessionListTreeModel, SessionListTreeRowMetadata } from '../drop-resolution/sessionListTreeTypes';
import type { EntityDropSemanticDestination, TreeDropResult } from '@/components/ui/treeDragDrop';
import { buildSessionListDragIntent } from './sessionListDragIntent';
import { resolveSessionListSectionBeforeId, resolveSessionListTreeDropDestination } from '../commit/applySessionListTreeDropOperation';
import { readSessionListItemProjectKey, resolveSessionListPlacementChange } from '../drop-resolution/sessionListDestinationScope';
import { sessionFolderProjectAcceptsSessionV1 } from '@happier-dev/protocol/sessions/organization/folders';

export type SessionListSessionItem = Extract<SessionListIndexItem, { type: 'session' }>;

function sourceRowIdForItem(item: EntityDragItemV1): string | null {
    return item.kind === 'session' ? treeRowId.session(item.address.serverId, item.address.sessionId)
        : item.kind === 'session-folder' ? treeRowId.folder(item.scope.serverId, item.folderId)
            : item.kind === 'session-workspace' ? treeRowId.workspaceRoot(item.workspaceId) : null;
}

export function readSessionListFolderAssignmentDestination(value: unknown): Readonly<{ folderId: string | null }> | null {
    if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'folder-assignment') return null;
    const parsed = SetSessionFolderAssignmentRequestSchema.safeParse('folderId' in value ? { folderId: value.folderId } : {});
    return parsed.success ? parsed.data : null;
}

export function readSessionListSpaceMembershipDestination(value: unknown, sessionId: string): SessionSpaceMembershipSetInputV1 | null {
    if (!value || typeof value !== 'object' || !('kind' in value) || value.kind !== 'space-membership') return null;
    const { kind: _kind, ...input } = value;
    const parsed = SessionSpaceMembershipSetInputV1Schema.safeParse({ ...input, sessionId });
    return parsed.success ? parsed.data : null;
}

/** Semantic Space filing keeps hierarchy untouched and executes the shared membership Action. */
export function resolveSessionListSpaceMembershipDrop(params: Readonly<{
    item: EntityDragItemV1;
    input: SessionSpaceMembershipSetInputV1;
    context: CommitSessionListDragIntentContext;
    preview: (spaceName: string, operation: SessionSpaceMembershipSetInputV1['operation']) => EntityDropPreviewV1;
    reason: (code: string) => EntityDropReasonV1;
}>): EntityDropAdmissionV1 {
    const refuse = (code: string): EntityDropAdmissionV1 => ({ status: 'refused', reason: params.reason(code) });
    if (!params.context.scope || !entityDragScopesEqualV1(params.item.scope, params.context.scope)) return refuse('scope-mismatch');
    if (params.item.kind !== 'session' || params.item.address.serverId !== params.item.scope.serverId
        || params.item.address.sessionId !== params.input.sessionId) return refuse('unsupported-item');
    if (!params.context.latestItems.some(item => item.type === 'session' && item.serverId === params.item.scope.serverId
        && item.sessionId === params.input.sessionId)) return refuse('source-missing');
    const target = params.context.spaceMembershipTargets?.find(candidate => candidate.spaceId === params.input.spaceId
        && areAccountSettingsScopesEqual(candidate.spaceSettingsTarget, params.input.spaceSettingsTarget));
    if (!target) return refuse('unavailable');
    // Adding to the space the Session is already in (the one being viewed, or one whose tag it holds) changes nothing.
    if (params.input.operation === 'add') {
        const heldTagIds = params.context.sessionTagIdsBySessionKey?.[sessionAddressKey({
            serverId: params.item.scope.serverId, sessionId: params.input.sessionId })] ?? [];
        if (params.input.spaceId === params.context.spaceMembershipSourceSpaceId
            || target.memberTags?.some(tag => tag.serverId === params.item.scope.serverId && heldTagIds.includes(tag.tagId))) {
            return refuse('already-placed');
        }
    }
    return { status: 'allowed', effect: { actionId: 'session.space_membership.set', input: params.input,
        preview: params.preview(target.name, params.input.operation) } };
}

function readFolderAssignmentSource(item: EntityDragItemV1, context: CommitSessionListDragIntentContext) {
    if (item.kind !== 'session' || item.address.serverId !== item.scope.serverId) return null;
    const { serverId, sessionId } = item.address;
    const source = context.latestTree?.rowMetadataById.get(treeRowId.session(serverId, sessionId))?.item
        ?? context.latestItems.find(candidate => candidate.type === 'session'
            && candidate.serverId === serverId && candidate.sessionId === sessionId);
    return source?.type === 'session' && resolveSessionListItemOrganizationEligibility(source, {
        foldersFeatureEnabled: context.isFolderOrganizationEnabled?.(serverId) === true,
    }).canUseSessionFolders ? source : null;
}

function folderAssignmentTargets(item: EntityDragItemV1, context: CommitSessionListDragIntentContext) {
    const source = readFolderAssignmentSource(item, context);
    if (!source) return [];
    const rows = projectSessionFolderPickerRows(context.sessionSections ?? [], item.scope.serverId, {
        projectKey: readSessionListItemProjectKey(source), workspace: source.workspace,
    });
    return [{ folderId: null, title: '', depth: 0 }, ...rows];
}

/** Session assignment is semantic inventory; it does not add invisible tree geometry. */
export function resolveSessionListFolderAssignmentDrop(params: Readonly<{
    item: EntityDragItemV1;
    folderId: string | null;
    context: CommitSessionListDragIntentContext;
    /** The selection the carried Session belongs to; a menu files the one row it was opened on. */
    carriedSessions?: readonly SessionListSessionItem[];
    preview: (folderName: string | null, sessions: number) => EntityDropPreviewV1;
    reason: (code: string) => EntityDropReasonV1;
}>): EntityDropAdmissionV1 {
    const refuse = (code: string): EntityDropAdmissionV1 => ({ status: 'refused', reason: params.reason(code) });
    if (!params.context.scope || !entityDragScopesEqualV1(params.item.scope, params.context.scope)) return refuse('scope-mismatch');
    if (params.item.kind !== 'session') return refuse('unsupported-item');
    const source = readFolderAssignmentSource(params.item, params.context);
    if (!source) return refuse('unavailable');
    const { folderId } = params;
    const admitted = admitSessionToFolder(source, params.item.scope.serverId, folderId, params.context);
    if ('refusal' in admitted && admitted.refusal !== 'no-change') return refuse(admitted.refusal);
    const initialFolderTitle = 'refusal' in admitted ? undefined : admitted.folderTitle;
    const selection = admitSelectionToFolder(params.item.address.sessionId, params.carriedSessions, params.item.scope.serverId,
        folderId, params.context, initialFolderTitle);
    if ('refusal' in selection) return refuse(selection.refusal);
    return { status: 'allowed', effect: { actionId: 'session.folder.set', input: {
        sessionIds: [...selection.sessionIds], folderId,
    }, preview: params.preview(selection.folderTitle, selection.sessionIds.length) } };
}

/** Every Session a folder files with the carried one: the whole selection, or the first reason one of them cannot go. */
function admitSelectionToFolder(carriedSessionId: string, carriedSessions: readonly SessionListSessionItem[] | undefined, serverId: string,
    folderId: string | null, context: CommitSessionListDragIntentContext, initialFolderTitle: string | null | undefined):
    Readonly<{ refusal: string }> | Readonly<{ sessionIds: readonly string[]; folderTitle: string | null }> {
    const sessionIds = initialFolderTitle === undefined ? [] : [carriedSessionId];
    let folderTitle = initialFolderTitle ?? null;
    for (const session of carriedSessions ?? []) {
        if (session.serverId === serverId && (session.sessionId === carriedSessionId || sessionIds.includes(session.sessionId))) continue;
        if (!resolveSessionListItemOrganizationEligibility(session, {
            foldersFeatureEnabled: context.isFolderOrganizationEnabled?.(session.serverId ?? null) === true,
        }).canUseSessionFolders) return { refusal: 'unavailable' };
        const admitted = admitSessionToFolder(session, serverId, folderId, context);
        if ('refusal' in admitted) {
            if (admitted.refusal !== 'no-change') return admitted;
            continue;
        }
        if (sessionIds.length === 0) folderTitle = admitted.folderTitle;
        sessionIds.push(session.sessionId);
    }
    return sessionIds.length > 0 ? { sessionIds, folderTitle } : { refusal: 'no-change' };
}

/** Whether one Session may be filed in this folder (`null`: in none), and why not. */
function admitSessionToFolder(source: SessionListSessionItem, serverId: string, folderId: string | null,
    context: CommitSessionListDragIntentContext): Readonly<{ refusal: string }> | Readonly<{ folderTitle: string | null }> {
    if (source.serverId !== serverId) return { refusal: 'scope-mismatch' };
    if ((source.folderId ?? null) === folderId) return { refusal: 'no-change' };
    if (folderId === null) return { folderTitle: null };
    const { sessionSectionsByFolderKey, sessionSections } = context;
    const folder = sessionSectionsByFolderKey
        ? sessionSectionsByFolderKey.get(buildSessionOrganizationServerKey(serverId, folderId))
        : sessionSections?.find(section => section.address.serverId === serverId && section.address.sectionId === folderId);
    if (!folder) return { refusal: 'unavailable' };
    if (folder.projectLockedReason) return { refusal: folder.projectLockedReason };
    if (folder.display.status !== 'available') return { refusal: 'unavailable' };
    if (!sessionFolderProjectAcceptsSessionV1(folder.project ?? null, {
        projectKey: readSessionListItemProjectKey(source), workspace: source.workspace,
    }, folder.projectKey)) return { refusal: 'folder_project_mismatch' };
    return { folderTitle: resolveSessionSectionDisplayTitle(folder.display) };
}

/** What a drop does, in rows: the effect is built from it and the preview words it, so they cannot disagree. */
export type SessionListDropPlacement =
    | Readonly<{ kind: 'put-under'; lead: SessionListTreeRowMetadata }>
    | Readonly<{ kind: 'membership'; source: SessionListTreeRowMetadata; folderId: string | null; folder: SessionListTreeRowMetadata | null;
        /** The Sessions this files: the carried one and the rest of its selection. Empty for a carried folder. */
        sessionIds: readonly string[] }>
    | Readonly<{ kind: 'order'; edge: 'above' | 'below'; sibling: SessionListTreeRowMetadata | null }>;

function describePlacement(params: Readonly<{
    tree: SessionListTreeModel;
    source: SessionListTreeRowMetadata;
    container: SessionListTreeContainerMetadata;
    beforeRowId: string | null;
    afterRowId: string | null;
}>): SessionListDropPlacement {
    const { tree, source, container } = params;
    const change = resolveSessionListPlacementChange(source, container);
    if (change.kind === 'membership') {
        return { kind: 'membership', source, folderId: change.folderId, sessionIds: source.sessionId ? [source.sessionId] : [],
            folder: change.folderId === null ? null : tree.rowMetadataById.get(container.containerId) ?? null };
    }
    const siblingId = params.beforeRowId ?? params.afterRowId;
    return { kind: 'order', edge: params.afterRowId && !params.beforeRowId ? 'below' : 'above',
        sibling: siblingId ? tree.rowMetadataById.get(siblingId) ?? null : null };
}

const treesWithCollapsedFolders = new WeakMap<SessionListTreeModel, Readonly<{
    sections: CommitSessionListDragIntentContext['sessionSections']; tree: SessionListTreeModel }>>();

/** A folder can move into a folder the list has folded away, so its places include those rows too. */
function resolveEntityDropTree(item: EntityDragItemV1, context: CommitSessionListDragIntentContext): SessionListTreeModel {
    const visible = resolveSessionListDragTree(context);
    const sections = context.sessionSections;
    if (item.kind !== 'session-folder' || !sections?.length) return visible;
    const cached = treesWithCollapsedFolders.get(visible);
    if (cached?.sections === sections) return cached.tree;
    const shown = new Set([...visible.rowMetadataById.values()].flatMap(row => row.kind === 'folder' ? [row.rowId] : []));
    const foldedByParent = new Map<string, SessionSection[]>();
    for (const section of sections) {
        const { serverId, sectionId } = section.address;
        if (!section.parentId || shown.has(treeRowId.folder(serverId, sectionId))) continue;
        const parent = treeRowId.folder(serverId, section.parentId);
        foldedByParent.set(parent, [...foldedByParent.get(parent) ?? [], section]);
    }
    const withFolded = (header: SessionListIndexItem): SessionListIndexItem[] => {
        if (header.type !== 'header' || header.headerKind !== 'folder' || !header.serverId || !header.folderId) return [header];
        const { serverId, folderDepth } = header;
        return [header, ...(foldedByParent.get(treeRowId.folder(serverId, header.folderId)) ?? []).flatMap(section => withFolded({
            ...header, folderId: section.address.sectionId, title: resolveSessionSectionDisplayTitle(section.display),
            groupKey: buildSessionSectionGroupKey(section.address), folderDepth: (folderDepth ?? 0) + 1, folderWorkspace: section.project ?? null,
        }))];
    };
    const tree = foldedByParent.size
        ? { ...buildSessionListTreeRows({ items: visible.items.flatMap(withFolded) }), items: visible.items } : visible;
    treesWithCollapsedFolders.set(visible, { sections, tree });
    return tree;
}

/** Current semantic places, including denied applicable rows. The resolver alone admits them. */
export function listSessionListEntityDropDestinations(params: Readonly<{
    item: EntityDragItemV1;
    context: CommitSessionListDragIntentContext;
    preview: (placement: SessionListDropPlacement) => EntityDropPreviewV1;
    folderPreview: (folderName: string | null) => EntityDropPreviewV1;
    folderPlacementOnly?: boolean;
    spacePreview?: (spaceName: string, operation: SessionSpaceMembershipSetInputV1['operation']) => EntityDropPreviewV1;
}>): readonly EntityDropSemanticDestination[] {
    const { item, context } = params;
    if (!context.scope || !entityDragScopesEqualV1(item.scope, context.scope)) return [];
    const destinations: EntityDropSemanticDestination[] = folderAssignmentTargets(item, context).map(target => ({
        destination: { kind: 'folder-assignment', folderId: target.folderId, ...(target.depth ? { depth: target.depth } : {}) },
        label: params.folderPreview(target.folderId === null ? null : target.title).verb,
    }));
    if (params.folderPlacementOnly && item.kind === 'session') return destinations;
    if (item.kind === 'session' && item.address.serverId === item.scope.serverId) {
        for (const target of context.spaceMembershipTargets ?? []) {
            destinations.push({ destination: { kind: 'space-membership', operation: 'add',
                spaceId: target.spaceId, spaceSettingsTarget: target.spaceSettingsTarget },
            label: params.spacePreview?.(target.name, 'add').verb ?? target.name });
            const sourceSpaceId = context.spaceMembershipSourceSpaceId;
            if (sourceSpaceId && sourceSpaceId !== target.spaceId) {
                destinations.push({ destination: { kind: 'space-membership', operation: 'move', sourceSpaceId,
                    spaceId: target.spaceId, spaceSettingsTarget: target.spaceSettingsTarget },
                label: params.spacePreview?.(target.name, 'move').verb ?? target.name });
            }
        }
    }
    const tree = resolveEntityDropTree(item, context);
    const sourceRowId = sourceRowIdForItem(item);
    const source = (sourceRowId ? tree.rowMetadataById.get(sourceRowId) : null)
        ?? (item.kind === 'session' ? [...tree.rowMetadataById.values()].find(row => row.kind === 'session'
            && row.serverId === item.address.serverId && row.sessionId === item.address.sessionId) : null);
    if (!source || source.serverId !== item.scope.serverId) return destinations;
    const append = (result: TreeDropResult, target: SessionListTreeRowMetadata | null) => {
        const { instruction } = result;
        if (instruction.kind === 'blocked' || instruction.kind === 'idle') return;
        const container = tree.containerMetadataById.get(instruction.containerId);
        const placement: SessionListDropPlacement | null = instruction.kind === 'nest-into' && target?.kind === 'session'
            ? { kind: 'put-under', lead: target }
            : container ? describePlacement({ tree, source, container,
                beforeRowId: instruction.kind === 'reorder-before' ? instruction.targetId : null,
                afterRowId: instruction.kind === 'reorder-after' ? instruction.targetId : null }) : null;
        if (!placement) return;
        const intent = buildSessionListDragIntent({ result, sourceRowId: source.rowId,
            sourceKind: source.kind === 'session' ? 'leaf' : 'container', snapshotSignature: '' });
        const { scope: _scope, sourceSnapshotSignature: _signature, ...destination } = intent;
        destinations.push({ destination: { ...destination, ...(target?.folderDepth ? { depth: target.folderDepth } : {}) },
            label: params.preview(placement).verb });
    };
    for (const target of tree.rowMetadataById.values()) {
        if (target.rowId === source.rowId || target.serverId !== item.scope.serverId
            || (params.folderPlacementOnly && target.kind !== 'folder')) continue;
        const sameOrganization = source.kind === 'workspace-root'
            ? target.kind === 'workspace-root' && target.containerId === source.containerId
            : target.kind !== 'workspace-root';
        if (!params.folderPlacementOnly && sameOrganization) {
            for (const edge of ['top', 'bottom'] as const) {
                append({ instruction: { kind: edge === 'top' ? 'reorder-before' : 'reorder-after',
                    targetId: target.rowId, containerId: target.containerId, parentId: target.parentRowId,
                    depth: target.folderDepth },
                    visual: { kind: 'line', targetId: target.rowId, edge, depth: target.folderDepth } }, target);
            }
        }
        if (target.kind === 'folder' || (source.kind === 'session' && (target.kind === 'session' || target.kind === 'workspace-root'))) {
            append({ instruction: { kind: 'nest-into', targetId: target.rowId,
                containerId: target.childContainerId ?? target.containerId,
                parentId: target.rowId, depth: target.folderDepth + 1 },
                visual: { kind: 'outline', targetId: target.rowId } }, target);
        }
    }
    const root = source.kind !== 'workspace-root' ? tree.containerMetadataById.get(source.rootId) : null;
    if (root && source.kind !== 'session') append({ instruction: { kind: 'move-to-root', containerId: root.containerId,
        rootId: root.rootId, depth: root.depth }, visual: { kind: 'none' } }, tree.rowMetadataById.get(root.rootId) ?? null);
    return destinations;
}

/** Qualified item admission for pointer, chooser and keyboard targets. Presentation localizes the verdict. */
export function resolveSessionListEntityDrop(params: Readonly<{
    item: EntityDragItemV1;
    intent: SessionListDragIntent;
    context: CommitSessionListDragIntentContext;
    /** The selection the carried Session belongs to. A folder takes all of it or none, so no Session is left behind silently. */
    carriedSessions?: readonly SessionListSessionItem[];
    preview: (placement: SessionListDropPlacement, admission: Extract<SessionListDragAdmission, { ok: true }>) => EntityDropPreviewV1;
    refusedPreview?: (input: Readonly<{ intent: SessionListDragIntent; target: SessionListTreeRowMetadata | null;
        reason: EntityDropReasonV1 }>) => EntityDropPreviewV1 | undefined;
    reason: (code: string) => EntityDropReasonV1;
}>): EntityDropAdmissionV1 {
    const { item, context } = params;
    const refuse = (code: string, target: SessionListTreeRowMetadata | null = null): EntityDropAdmissionV1 => {
        const reason = params.reason(code);
        const preview = params.refusedPreview?.({ intent: params.intent, target, reason });
        return { status: 'refused', reason, ...(preview ? { preview } : {}) };
    };
    if (!context.scope || !entityDragScopesEqualV1(item.scope, context.scope)) return refuse('scope-mismatch');
    const tree = resolveEntityDropTree(item, context);
    const sourceRowId = sourceRowIdForItem(item);
    const source = tree.rowMetadataById.get(params.intent.sourceRowId);
    if (!sourceRowId || (params.intent.sourceRowId !== sourceRowId && !(item.kind === 'session'
        && source?.kind === 'session' && source.serverId === item.address.serverId && source.sessionId === item.address.sessionId))) return refuse('unsupported-item');
    if (params.intent.instructionKind === 'blocked') return refuse(params.intent.blockedReason ?? 'blocked-intent');
    const intent = { ...params.intent, scope: item.scope };
    const currentContext = { ...context, latestTree: tree };
    const admission = resolveSessionListDragIntent({ intent, context: currentContext });
    if (!admission.ok) return refuse(admission.relationReason ?? admission.reason,
        intent.targetRowId ? tree.rowMetadataById.get(intent.targetRowId) ?? null : null);
    if (admission.effect === 'manager') {
        if (!context.resolvePutSessionUnder || admission.expectedManagerSessionId === undefined) return refuse('unavailable');
        return { status: 'allowed', effect: { actionId: 'session.manager.set', input: {
            sessionId: admission.source.sessionId!, managerSessionId: admission.lead.sessionId!,
            expectedManagerSessionId: admission.expectedManagerSessionId,
        }, preview: params.preview({ kind: 'put-under', lead: admission.lead }, admission) } };
    }
    const destination = resolveSessionListTreeDropDestination(admission);
    if (!destination) return refuse('unavailable');
    const moved = admission.source.metadata;
    let placement = describePlacement({ ...destination, tree: admission.tree, source: moved });
    if (placement.kind === 'membership' && moved.kind === 'session') {
        const selection = admitSelectionToFolder(moved.sessionId!, params.carriedSessions, item.scope.serverId, placement.folderId, currentContext, null);
        if ('refusal' in selection) return refuse(selection.refusal);
        placement = { ...placement, sessionIds: selection.sessionIds };
    }
    const preview = params.preview(placement, admission);
    if (moved.kind === 'folder') {
        return placement.kind === 'membership'
            ? { status: 'allowed', effect: { actionId: 'session.folders.update', input: {
                folderId: moved.folderId!, parentId: placement.folderId }, preview } }
            : { status: 'allowed', effect: { actionId: 'session.folders.reorder', input: {
                folderId: moved.folderId!, beforeFolderId: resolveSessionListSectionBeforeId({ ...admission, destination, context }) }, preview } };
    }
    if (placement.kind === 'membership') {
        return { status: 'allowed', effect: { actionId: 'session.folder.set', input: {
            sessionIds: [...placement.sessionIds], folderId: placement.folderId }, preview } };
    }
    const { sourceSnapshotSignature: _signature, ...semanticInput } = intent;
    const parsed = SessionOrganizationMoveInputSchema.safeParse(semanticInput);
    if (!parsed.success) return refuse('invalid_parameters');
    return { status: 'allowed', effect: { actionId: 'session.organization.move', input: parsed.data,
        preview } };
}
