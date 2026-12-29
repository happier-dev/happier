import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type {
    EntityDragItemV1,
    EntityDragScopeV1,
    EntityDropAdmissionV1,
    EntityDropEffectV1,
    EntityDropOutcomeV1,
    PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';
import * as React from 'react';
import { useSessionListAttentionActivity } from './useSessionListAttentionInteraction';

import {
    createEntityDragGestureAdapter,
    useEntityDragDropRuntime,
    type EntityDragDropRuntime,
    type EntityDropResolveContext,
    type TreeDropVisualGeometry,
    type TreeInstructionVisual,
    type WindowBounds,
    type WindowPointer,
} from '@/components/ui/treeDragDrop';
import { projectActionOutcome } from './dropPreview/sessionListActionOutcome';
export { projectActionOutcome } from './dropPreview/sessionListActionOutcome';
import { resolvePutUnderEligibility } from '@/components/sessions/work/putUnderCandidates';
import { readSessionRelationRecord, selectSessionRelationRecords } from '@/components/sessions/work/reportSubtree';
import { getStorage } from '@/sync/domains/state/storage';
import { readSessionPresentationRecord, readSessionPresentationInputDisplay, readSessionPresentationInputSource, type SessionRelationRecord } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import {
    loadSessionManagerEligibility,
    type SessionManagerEligibilitySnapshot,
} from '@/sync/ops/relations/sessionManagerEligibility';
import { useServerCredentialAccountScopeBindings, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { SessionOrganizationMutationScope } from '@/sync/ops/sessionOrganization';
import { t } from '@/text';
import { parseToken } from '@/utils/auth/parseToken';
import { getSessionCarriedLine, getSessionName } from '@/utils/sessions/sessionUtils';
import { readSessionPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { AgentIcon } from '@/agents/registry/AgentIcon';

import { resolveSessionListDragTree, type CommitSessionListDragIntentContext } from './drag/commitSessionListDragIntent';
import type { SessionListDragIntent, SessionListDragSnapshot, SessionListFolderAssignmentDestination, SessionListSpaceMembershipDestination } from './drag/_types';
import { listSessionListEntityDropDestinations, readSessionListFolderAssignmentDestination, resolveSessionListFolderAssignmentDrop,
    readSessionListSpaceMembershipDestination, resolveSessionListSpaceMembershipDrop, resolveSessionListEntityDrop,
    type SessionListDropPlacement, type SessionListSessionItem } from './drag/resolveSessionListEntityDrop';
import {
    createSessionListOrganizationActionAdapter,
    registerMountedSessionListOrganizationAction,
} from './drag/sessionListOrganizationAction';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { buildSessionListDragSnapshot } from './drag/sessionListDragSnapshot';
import { buildSessionListDragSourceId } from './drop-resolution/treeRowId';
import { buildSessionListDragIntent } from './drag/sessionListDragIntent';
import type { SessionListTreeRowMetadata } from './drop-resolution/sessionListTreeTypes';
import {
    describeSessionListDropPreview,
    describeSessionListDropReason,
    describeSessionListPlacementPreview,
    describeSessionListRefusedPutUnder,
    SESSION_LIST_NO_TARGET_CODE,
} from './dropPreview/sessionListDropPresentation';
import type { UseSessionInlineDragResolvedDrop } from './useSessionInlineDrag';
import type { SessionSpaceDrop } from './search/SessionSpaceTabDropZone';

/**
 * The Session list's binding to the ONE entity drag owner (`components/ui/treeDragDrop`).
 *
 * The list is one source-scoped mounted collection: its pointer geometry (tree thirds and
 * container zones) selects a semantic intent, the Session domain resolver admits it, and the owner's
 * canonical relation, Section and organization Actions execute it. A row carry
 * is a source the list registers for exactly as long as it is carried. Feedback leaves read the
 * owner's snapshot; only refusal-free targets draw a line or outline.
 */

export type SessionListBaseCommitContext = Omit<CommitSessionListDragIntentContext, 'scope' | 'resolvePutSessionUnder'>;

type SessionListHeader = Extract<SessionListIndexItem, { type: 'header' }>;
type ReadProjectTitle = UseSessionListEntityDragDropInput['readProjectTitle'];

export type UseSessionListEntityDragDropInput = Readonly<{
    /** Existing view/filter scope, excluding live row arrivals and status. */
    presentationScopeKey?: string;
    /** The list's pointer geometry strategy (tree thirds, container zones) for the current snapshot. */
    resolvePointerGeometry: (pointer: WindowPointer | null) => UseSessionInlineDragResolvedDrop;
    getCommitContext: (mutationScope?: SessionOrganizationMutationScope) => SessionListBaseCommitContext;
    /** The rows selected now; a carry that starts on one of them takes the whole selection. */
    getSelectedSessions?: () => readonly SessionListSessionItem[];
    /** The name a Project's heading shows; its list row can still wait for it. */
    readProjectTitle?: (header: SessionListHeader) => string | undefined;
    getListBounds: () => WindowBounds | null;
    getSourceBounds?: (rowId: string) => WindowBounds | null;
    resolveKeyboardGeometry?: (visual: TreeInstructionVisual) => TreeDropVisualGeometry;
    onDropGeometry?: (geometry: TreeDropVisualGeometry) => void;
    /** Release held presentation positions before the admitted effect publishes its mutation. */
    onCarryDispatched?: () => void;
    onCarryRetired?: () => void;
}>;

export type SessionListCarry = Readonly<{
    sourceId: string;
    move: (pointer: WindowPointer | null) => TreeDropVisualGeometry;
    /** Keyboard/chooser: stage a semantic destination (the same intent pointer geometry produces). */
    choose: (destination: SessionListDragIntent | SessionListFolderAssignmentDestination | SessionListSpaceMembershipDestination) => void;
    /** Settles with the drop's outcome, or `null` when nothing was released. */
    end: (success: boolean, pointer: WindowPointer | null) => Promise<EntityDropOutcomeV1 | null>;
    release: () => Promise<EntityDropOutcomeV1 | null>;
    cancel: () => void;
}>;

const NO_GEOMETRY: TreeDropVisualGeometry = Object.freeze({ kind: 'none' });
const NO_SESSIONS: readonly SessionListSessionItem[] = Object.freeze([]);
const ACCEPTED_KINDS = Object.freeze(['session', 'session-folder', 'session-workspace'] as const);

function sessionsRecord(serverId: string | null): Readonly<Record<string, SessionRelationRecord>> {
    const state = getStorage().getState();
    return selectSessionRelationRecords(state.sessions, serverId, state.sessionListRowsByServerId);
}

function sessionRelationRecord(sessionId: string, serverId: string | null): SessionRelationRecord | undefined {
    const state = getStorage().getState();
    return readSessionRelationRecord(state.sessions, sessionId, serverId, state.sessionListRowsByServerId);
}

function rowName(metadata: SessionListTreeRowMetadata | undefined, readProjectTitle: ReadProjectTitle): string {
    if (!metadata) return '';
    if (metadata.kind === 'session' && metadata.sessionId) {
        const session = sessionRelationRecord(metadata.sessionId, metadata.serverId);
        return session ? getSessionName(readSessionPresentationInputDisplay(session), metadata.serverId) : metadata.sessionId;
    }
    const item = metadata.item;
    if (item.type !== 'header') return '';
    return (item.headerKind === 'project' ? readProjectTitle?.(item) : undefined) ?? item.title;
}

function itemForSnapshot(snapshot: SessionListDragSnapshot, scope: EntityDragScopeV1): EntityDragItemV1 | null {
    const metadata = snapshot.source.treeSource.metadata as SessionListTreeRowMetadata;
    if (metadata.serverId && metadata.serverId !== scope.serverId) return null;
    if (metadata.kind === 'session' && metadata.sessionId && metadata.serverId) {
        return { kind: 'session', scope, address: { serverId: metadata.serverId, sessionId: metadata.sessionId } };
    }
    if (metadata.kind === 'folder' && metadata.folderId) return { kind: 'session-folder', scope, folderId: metadata.folderId };
    if (metadata.kind === 'workspace-root') {
        try {
            const tuple = JSON.parse(metadata.rowId) as unknown[];
            const workspaceId = typeof tuple[1] === 'string' ? tuple[1] : '';
            return workspaceId ? { kind: 'session-workspace', scope, workspaceId } : null;
        } catch {
            return null;
        }
    }
    return null;
}

/** Keyboard and chooser destinations carry the same semantic intent the pointer geometry produces. */
export function readSessionListDestinationIntent(destination: PluginUiJsonValueV1 | null | undefined, scope: EntityDragScopeV1): SessionListDragIntent | null {
    if (!destination || typeof destination !== 'object' || Array.isArray(destination)) return null;
    const value = destination as Readonly<Record<string, unknown>>;
    if (typeof value.sourceRowId !== 'string' || typeof value.instructionKind !== 'string') return null;
    const text = (key: string) => (typeof value[key] === 'string' ? value[key] as string : null);
    const blockedReason = text('blockedReason');
    return {
        scope,
        sourceRowId: value.sourceRowId,
        sourceKind: value.sourceKind as SessionListDragIntent['sourceKind'],
        instructionKind: value.instructionKind as SessionListDragIntent['instructionKind'],
        ...(value.instructionKind === 'blocked' && blockedReason ? { blockedReason } : {}),
        targetRowId: text('targetRowId'),
        containerId: text('containerId'),
        parentRowId: text('parentRowId'),
        depth: typeof value.depth === 'number' ? value.depth : null,
        edge: value.edge === 'top' || value.edge === 'bottom' ? value.edge : null,
        sourceSnapshotSignature: `keyboard:${value.sourceRowId}`,
    };
}

function previewForFolderAssignment(folderName: string | null, sessions = 1) {
    return folderName === null ? describeSessionListDropPreview({ kind: 'project', sessions })
        : describeSessionListDropPreview({ kind: 'folder', folderName, sessions });
}

function previewForSpaceMembership(spaceName: string, operation: SessionListSpaceMembershipDestination['operation']) {
    return describeSessionListDropPreview({ kind: 'space-membership', spaceName, operation });
}

function previewForPlacement(placement: SessionListDropPlacement, readProjectTitle: ReadProjectTitle) {
    return describeSessionListPlacementPreview(placement, row => rowName(row, readProjectTitle));
}

export function useSessionListEntityDragDrop(input: UseSessionListEntityDragDropInput): Readonly<{
    runtime: EntityDragDropRuntime;
    targetId: string;
    spaceDrop: SessionSpaceDrop;
    beginCarry: (snapshot: SessionListDragSnapshot, mode: 'pointer' | 'keyboard') => SessionListCarry | null;
    prepareSource: (request: SessionListDragSnapshot | Readonly<{ sourceRowId: string }>) => Readonly<{ sourceId: string; scope: EntityDragScopeV1; dispose: () => void }> | null;
}> {
    const setAttentionMoveHeld = useSessionListAttentionActivity();
    const runtime = useEntityDragDropRuntime();
    const targetId = `session-list:${React.useId()}`;
    const latestItems = input.getCommitContext().latestItems;
    const serverIdsCacheRef = React.useRef<Readonly<{ items: readonly SessionListIndexItem[]; serverIds: readonly string[] }> | null>(null);
    let uniqueServerIds: readonly string[];
    if (serverIdsCacheRef.current && serverIdsCacheRef.current.items === latestItems) {
        uniqueServerIds = serverIdsCacheRef.current.serverIds;
    } else {
        const seen = new Set<string>();
        const collected: string[] = [];
        for (let i = 0; i < latestItems.length; i += 1) {
            const sid = latestItems[i]!.serverId;
            if (sid && !seen.has(sid)) {
                seen.add(sid);
                collected.push(sid);
            }
        }
        uniqueServerIds = collected;
        serverIdsCacheRef.current = { items: latestItems, serverIds: uniqueServerIds };
    }
    const bindings = useServerCredentialAccountScopeBindings(uniqueServerIds);
    const bindingsRef = React.useRef(bindings);
    bindingsRef.current = bindings;
    const inputRef = React.useRef(input);
    inputRef.current = input;
    const factsRef = React.useRef<SessionManagerEligibilitySnapshot | null>(null);
    const [destinationKeysRef] = React.useState(() => ({ current: new WeakMap<EntityDropEffectV1, string | null>() }));
    const pointerVisualRef = React.useRef<TreeDropVisualGeometry>(NO_GEOMETRY);
    /** The topology the current carry started from (pointer or keyboard). */
    const carriedSnapshotRef = React.useRef<SessionListDragSnapshot | null>(null);
    /** The selection the current carry took with it; a row menu's one-row move never sets it. */
    const carriedSessionsRef = React.useRef<readonly SessionListSessionItem[]>(NO_SESSIONS);
    const sourceRef = React.useRef<Readonly<{ sourceId: string; scope: EntityDragScopeV1; dispose: () => void }> | null>(null);
    // The invocation supplies its captured credential lifetime, never the focused Home.
    const { executeCaptured: executeMountedAction } = useMountedActionExecution(null);
    const bindingForScope = React.useCallback((scope: EntityDragScopeV1): ServerCredentialAccountScopeBinding | null => {
        const binding = bindingsRef.current.get(scope.serverId);
        return binding?.accountId === scope.accountId && binding.isCurrent() ? binding : null;
    }, []);

    const buildContext = React.useCallback((current: EntityDragScopeV1, mutationScope?: SessionOrganizationMutationScope): CommitSessionListDragIntentContext | null => {
        if (!bindingForScope(current)) return null;
        return {
            ...inputRef.current.getCommitContext(mutationScope),
            scope: current,
            resolvePutSessionUnder: ({ serverId, sessionId, managerSessionId }) => {
                const state = getStorage().getState();
                const pair = {
                    [sessionId]: readSessionRelationRecord(state.sessions, sessionId, current.serverId, state.sessionListRowsByServerId),
                    [managerSessionId]: readSessionRelationRecord(state.sessions, managerSessionId, current.serverId, state.sessionListRowsByServerId),
                };
                const verdict = resolvePutUnderEligibility(pair, sessionId, managerSessionId, factsRef.current, {
                    serverId,
                    accountId: current.accountId,
                });
                return verdict.allowed ? { allowed: true, expectedManagerSessionId: verdict.expectedManagerSessionId } : { allowed: false, reason: verdict.reason };
            },
        };
    }, [bindingForScope]);

    // The mounted list answers `session.organization.move` for menus, keyboard and agents alike.
    const buildActionContext = React.useCallback((mutationScope: SessionOrganizationMutationScope) => {
        const accountId = parseToken(mutationScope.credentials.token);
        const binding = [...bindingsRef.current.values()].find(candidate => candidate.accountId === accountId
            && (mutationScope.serverId === candidate.serverId || mutationScope.serverIdAliases.includes(candidate.serverId)));
        return binding ? buildContext(binding.scope, mutationScope) : null;
    }, [buildContext]);
    React.useEffect(() => registerMountedSessionListOrganizationAction(createSessionListOrganizationActionAdapter(buildActionContext)), [buildActionContext]);

    const resolve = React.useCallback((context: EntityDropResolveContext): EntityDropAdmissionV1 => {
        if (context.input === 'keyboard') inputRef.current.onDropGeometry?.(NO_GEOMETRY);
        const current = context.item.scope;
        const refuse = (code: string): EntityDropAdmissionV1 => ({ status: 'refused', reason: describeSessionListDropReason(code) });
        const commitContext = buildContext(current);
        if (!commitContext) return refuse('scope-mismatch');
        let intent: SessionListDragIntent | null;
        let geometry: TreeDropVisualGeometry = NO_GEOMETRY;
        if (context.input === 'pointer') {
            const snapshot = carriedSnapshotRef.current;
            if (!snapshot) return refuse('source-missing');
            const resolved = inputRef.current.resolvePointerGeometry(context.pointer);
            const instruction = resolved.result.instruction;
            if (instruction.kind === 'idle') {
                return refuse(SESSION_LIST_NO_TARGET_CODE);
            }
            if (instruction.kind === 'blocked') {
                // Over its own place there is nothing to say; any other structural block says why.
                return refuse(instruction.reason === 'same-position' || instruction.reason === 'no-target'
                    ? SESSION_LIST_NO_TARGET_CODE
                    : resolved.result.sessionListBlockReason ?? instruction.reason);
            }
            geometry = resolved.geometry;
            intent = buildSessionListDragIntent({
                result: resolved.result,
                sourceRowId: snapshot.source.sourceRowId,
                sourceKind: snapshot.source.kind,
                snapshotSignature: snapshot.signature,
                scope: current,
            });
        } else {
            const membership = context.item.kind === 'session'
                ? readSessionListSpaceMembershipDestination(context.destination, context.item.address.sessionId) : null;
            if (membership) {
                const admission = resolveSessionListSpaceMembershipDrop({ item: context.item, input: membership,
                    context: commitContext, preview: previewForSpaceMembership, reason: describeSessionListDropReason });
                if (admission.status === 'allowed') destinationKeysRef.current.set(admission.effect, JSON.stringify(membership));
                return admission;
            }
            const assignment = readSessionListFolderAssignmentDestination(context.destination);
            if (assignment) {
                const admission = resolveSessionListFolderAssignmentDrop({ item: context.item, folderId: assignment.folderId,
                    context: commitContext, carriedSessions: carriedSessionsRef.current, preview: previewForFolderAssignment, reason: describeSessionListDropReason });
                if (admission.status === 'allowed') destinationKeysRef.current.set(admission.effect,
                    JSON.stringify(['folder-assignment', assignment.folderId]));
                return admission;
            }
            intent = readSessionListDestinationIntent(context.destination, current);
        }
        if (!intent || intent.instructionKind === 'idle') return refuse(SESSION_LIST_NO_TARGET_CODE);
        let destinationKey: string | null = null;
        const admission = resolveSessionListEntityDrop({
            item: context.item,
            intent,
            context: commitContext,
            carriedSessions: carriedSessionsRef.current,
            preview: (placement, admitted) => {
                destinationKey = admitted.destinationKey;
                if (context.input === 'keyboard') {
                    const visual: TreeInstructionVisual = admitted.effect === 'manager'
                        ? { kind: 'outline', targetId: admitted.lead.rowId } : admitted.result.visual;
                    inputRef.current.onDropGeometry?.(inputRef.current.resolveKeyboardGeometry?.(visual) ?? NO_GEOMETRY);
                }
                return previewForPlacement(placement, inputRef.current.readProjectTitle);
            },
            refusedPreview: ({ intent, target }) => intent.instructionKind === 'nest-into' && target?.kind === 'session'
                ? describeSessionListRefusedPutUnder(rowName(target, undefined)) : undefined,
            reason: describeSessionListDropReason,
        });
        if (admission.status === 'allowed') destinationKeysRef.current.set(admission.effect, destinationKey);
        // Refusals light nothing: only an admitted place draws its line or outline.
        if (context.input === 'pointer') pointerVisualRef.current = admission.status === 'allowed' ? geometry : NO_GEOMETRY;
        return admission;
    }, [buildContext]);

    const execute = React.useCallback(async (effect: EntityDropEffectV1, context: EntityDropResolveContext): Promise<EntityDropOutcomeV1> => {
        const binding = bindingForScope(context.item.scope);
        if (!binding) return { status: 'refused', reason: describeSessionListDropReason('scope-mismatch') };
        const result = await executeMountedAction(binding, effect.actionId as ActionId, effect.input);
        return projectActionOutcome(effect.actionId, result);
    }, [bindingForScope, executeMountedAction]);

    React.useEffect(() => {
        return runtime.registerTarget({
            id: targetId,
            scopeMode: 'source',
            acceptedKinds: ACCEPTED_KINDS,
            // Pointer geometry is list-local. A retained pane's bounds cannot take another list's carry.
            getBounds: () => carriedSnapshotRef.current ? inputRef.current.getListBounds() : null,
            listDestinations: (item, query) => {
                const context = buildContext(item.scope);
                return context ? listSessionListEntityDropDestinations({ item, context,
                    preview: placement => previewForPlacement(placement, inputRef.current.readProjectTitle),
                    folderPreview: previewForFolderAssignment, spacePreview: previewForSpaceMembership,
                    folderPlacementOnly: query?.purpose === 'folder-placement' }) : [];
            },
            resolve: context => {
                if (context.input !== 'pointer') return resolve(context);
                pointerVisualRef.current = NO_GEOMETRY;
                const admission = resolve(context);
                inputRef.current.onDropGeometry?.(pointerVisualRef.current);
                return admission;
            },
            getDestinationKey: (_context, admission) => destinationKeysRef.current.get(admission.effect) ?? null,
            execute,
        });
    }, [buildContext, execute, resolve, runtime, targetId]);

    const prepareSource = React.useCallback((request: SessionListDragSnapshot | Readonly<{ sourceRowId: string }>) => {
        if (runtime.getSnapshot().phase === 'pending') return null;
        sourceRef.current?.dispose();
        const context = inputRef.current.getCommitContext();
        const sourceRowId = 'source' in request ? request.source.sourceRowId : request.sourceRowId;
        const tree = 'source' in request ? null : resolveSessionListDragTree(context);
        const treeRow = tree?.rowMetadataById.get(sourceRowId);
        const semanticRow = treeRow?.item.type === 'session' ? treeRow.item : tree?.unrootedSessionsByRowId.get(sourceRowId);
        const serverId = 'source' in request ? request.source.treeSource.metadata.serverId
            : semanticRow?.serverId ?? treeRow?.serverId;
        const binding = serverId ? bindingsRef.current.get(serverId) : null;
        if (!binding?.isCurrent()) return null;
        const current = binding.scope;
        const snapshot = 'source' in request ? request : semanticRow || !tree ? null : buildSessionListDragSnapshot({
            tree, viewItems: tree.items, sessionDragKey: sourceRowId,
            foldersFeatureEnabled: context.isFolderOrganizationEnabled?.(current.serverId) === true,
        });
        const item: EntityDragItemV1 | null = semanticRow
            ? { kind: 'session', scope: current, address: { serverId: current.serverId, sessionId: semanticRow.sessionId } }
            : snapshot ? itemForSnapshot(snapshot, current) : null;
        if (!item) return null;
        const sourceId = buildSessionListDragSourceId(current, sourceRowId);
        let live = true;
        carriedSnapshotRef.current = snapshot;
        const sourceMetadata = snapshot?.source.treeSource.metadata as SessionListTreeRowMetadata | undefined;
        const retireSource = runtime.registerSource({
            id: sourceId,
            scope: current,
            getItem: () => item,
            isCurrent: () => {
                if (!live || !binding.isCurrent() || !bindingForScope(current)) return false;
                const baseContext = inputRef.current.getCommitContext();
                if (!sourceMetadata && item.kind === 'session') return baseContext.latestItems.some(candidate => candidate.type === 'session'
                    && candidate.serverId === item.address.serverId && candidate.sessionId === item.address.sessionId);
                if (!sourceMetadata) return false;
                const row = resolveSessionListDragTree(baseContext).rowMetadataById.get(sourceMetadata.rowId);
                return row?.kind === sourceMetadata.kind && row.serverId === sourceMetadata.serverId;
            },
            describe: () => {
                const session = item.kind === 'session' ? sessionRelationRecord(item.address.sessionId, item.address.serverId) : undefined;
                const display = session ? readSessionPresentationInputDisplay(session) : undefined;
                const record = session ? readSessionPresentationRecord(session) : undefined;
                const source = session ? readSessionPresentationInputSource(session) : undefined;
                const title = sourceMetadata ? rowName(sourceMetadata, inputRef.current.readProjectTitle)
                    : display ? getSessionName(display, current.serverId) : semanticRow?.sessionId ?? '';
                if (!title) return null;
                // A Session carries its mark and its state line, as the lab's carried card does.
                const subtitle = record ? getSessionCarriedLine(record, current.serverId, source) : null;
                const agentId = display ? readSessionPresentationAgentId(display) : null;
                return { title, ...(subtitle ? { subtitle } : {}),
                    ...(agentId ? { renderMark: (size: number) => React.createElement(AgentIcon, { agentId, size }) } : {}) };
            },
            getBounds: () => inputRef.current.getSourceBounds?.(sourceRowId) ?? null,
        });
        const abort = new AbortController();
        factsRef.current?.dispose();
        factsRef.current = null;
        if (item.kind === 'session') {
            const candidateSessionIds = Object.values(sessionsRecord(item.address.serverId))
                .map(readSessionPresentationRecord)
                .filter((session) => session.id !== item.address.sessionId)
                .map((session) => session.id);
            void loadSessionManagerEligibility({ serverId: item.address.serverId, sessionId: item.address.sessionId,
                candidateSessionIds, signal: abort.signal }).then((facts) => {
                if (abort.signal.aborted || carriedSnapshotRef.current !== snapshot) { facts?.dispose(); return; }
                factsRef.current = facts;
                runtime.refresh();
            });
        }
        let unsubscribe = () => {};
        let retirement: Readonly<{ dispose(): void }> | undefined;
        const source = { sourceId, scope: current, dispose: () => {
            if (!live) return;
            live = false;
            unsubscribe();
            retirement?.dispose();
            abort.abort();
            if (carriedSnapshotRef.current === snapshot) {
                carriedSnapshotRef.current = null;
                carriedSessionsRef.current = NO_SESSIONS;
                factsRef.current?.dispose();
                factsRef.current = null;
                pointerVisualRef.current = NO_GEOMETRY;
                inputRef.current.onDropGeometry?.(NO_GEOMETRY);
                inputRef.current.onCarryRetired?.();
            }
            if (sourceRef.current === source) sourceRef.current = null;
            setAttentionMoveHeld(false);
            retireSource();
        } };
        sourceRef.current = source;
        setAttentionMoveHeld(true);
        retirement = binding.onRetire(source.dispose);
        let engaged = false;
        unsubscribe = (runtime.subscribePhase ?? runtime.subscribe)(() => {
            const state = runtime.getSnapshot();
            if (state.sourceId === sourceId && (state.phase === 'carrying' || state.phase === 'pending')) {
                engaged = true;
                // The entity owner publishes pending before executing the effect. Follow live
                // placement from this point, but keep the captured source alive until settlement.
                if (state.phase === 'pending') inputRef.current.onCarryDispatched?.();
            }
            else if (engaged) source.dispose();
        });
        return source;
    }, [buildContext, runtime, setAttentionMoveHeld]);

    // A person's new view must not paint or operate the previous scope's carry.
    React.useLayoutEffect(() => () => sourceRef.current?.dispose(), [runtime, input.presentationScopeKey]);
    // Current list membership is read through the source descriptor, including while the pointer is still.
    // Stay idle when no carry is active so streaming/idle Session List commits do not schedule or run refresh().
    const activeCarryCommitToken = runtime.getSnapshot().phase === 'carrying' ? {} : null;
    React.useEffect(() => {
        if (runtime.getSnapshot().phase !== 'carrying') return;
        runtime.refresh();
    }, [runtime, activeCarryCommitToken]);

    const beginCarry = React.useCallback((snapshot: SessionListDragSnapshot, mode: 'pointer' | 'keyboard'): SessionListCarry | null => {
        const source = prepareSource(snapshot);
        if (!source) return null;
        const { serverId, sessionId } = snapshot.source.treeSource.metadata;
        const selected = inputRef.current.getSelectedSessions?.() ?? NO_SESSIONS;
        carriedSessionsRef.current = selected.some(row => row.serverId === serverId && row.sessionId === sessionId)
            ? selected : NO_SESSIONS;
        const carry = runtime.begin(source.sourceId, mode);
        if (!carry) { source.dispose(); return null; }
        const adapter = createEntityDragGestureAdapter(carry);
        const end: SessionListCarry['end'] = async (success, pointer) => {
            inputRef.current.onDropGeometry?.(NO_GEOMETRY);
            // A late refusal or an unknown result stays on the source row's line (lab ST4), not in an alert.
            const outcome = await adapter.end(success, pointer);
            source.dispose();
            return outcome;
        };
        if (mode === 'keyboard' && targetId) carry.choose(targetId);
        return {
            sourceId: source.sourceId,
            move: (pointer) => {
                adapter.update(pointer);
                return runtime.getSnapshot().targetId === targetId ? pointerVisualRef.current : NO_GEOMETRY;
            },
            choose: (destination) => {
                if (!targetId) return;
                if ('kind' in destination) {
                    carry.choose(targetId, destination);
                    return;
                }
                const { scope: _scope, ...semantic } = destination;
                carry.choose(targetId, semantic as unknown as PluginUiJsonValueV1);
            },
            end,
            release: () => end(true, null),
            cancel: () => adapter.cancel(),
        };
    }, [prepareSource, runtime, targetId]);

    // A space tab in the column's strip admits a carried Session through this owner's Add to space: the same
    // admission and mounted Action the row menu's Add to space performs, never a second write path.
    const spaceDrop = React.useMemo(() => ({
        resolve: (context: EntityDropResolveContext, spaceId: string): EntityDropAdmissionV1 => {
            const target = inputRef.current.getCommitContext().spaceMembershipTargets?.find(candidate => candidate.spaceId === spaceId);
            if (!target) return { status: 'refused', reason: describeSessionListDropReason('unavailable') };
            return resolve({ ...context, input: 'chooser', pointer: null,
                destination: { kind: 'space-membership', operation: 'add', spaceId, spaceSettingsTarget: target.spaceSettingsTarget } });
        },
        execute,
    }), [execute, resolve]);

    // Row callbacks depend on this binding. Unchanged list refreshes must not
    // invalidate every mounted row merely by allocating a new binding object.
    return React.useMemo(() => ({ runtime, targetId, beginCarry, prepareSource, spaceDrop }),
        [runtime, targetId, beginCarry, prepareSource, spaceDrop]);
}
