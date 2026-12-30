import { readSessionRecordingVisibility } from '@/sync/store/sessionRecordingVisibility';
import { useUnistyles } from 'react-native-unistyles';
import * as React from 'react';
import type { ComposerRefV1} from '@happier-dev/protocol/plugins/ui/composerRef';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { EntityDragItemV1, EntityDragKindV1, EntityDragScopeV1, EntityDropAdmissionV1, EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import { useEntityDragDropRuntime, useEntityDropTargetState, TreeDropOutline,
    type WindowBounds, type WindowPointer } from '@/components/ui/treeDragDrop';
import { useDragSessionCachedRead } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';
import type { MultiTextInputHandle } from '@/components/ui/forms/MultiTextInput';
import { readExternalFileDragPointer, subscribeExternalFileDragPointer } from '@/components/ui/treeDragDrop/externalFileDropAdapter';
import { readMountedComposerPresentationSnapshot, readMountedComposerAttachmentComposition } from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { readComposerSessionSuggestionItems } from '@/sync/domains/input/suggestionSession';
import { storage } from '@/sync/domains/state/storage';
import { readProjectWorkspaceRefs } from '@/sync/store/domains/projectAccountRows';
import { resolveWorkspaceTargetForSession } from '@/sync/domains/session/resolveWorkspaceTargetForSession';
import type { FileSuggestionScope } from '@/sync/domains/input/suggestionFile';
import type { ComposerReferenceSearchHost } from '@/components/autocomplete/composerSuggestionKinds';
import { createLazyDefaultActionExecutor as createDefaultActionExecutor } from '@/sync/ops/actions/lazyDefaultActionExecutor';
import { t } from '@/text';
import { resolveComposerEntityDrop } from './composerEntityDrop';
import { describeComposerPlace } from './composerPlace';
import { describeComposerEntityDropReason } from './composerEntityDropReason';
import { useOptionalWorkspaceNavigation, useWorkspaceRouterFacts, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import { hrefForDestinationRef, resolveDestinationRefFromHref } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { buildRepositoryFileDragItem, resolveWorkspaceDestinationEntityItem } from '@/components/appShell/workspace/workspaceEntitySource';
import { readWorkspaceTabTitle } from '@/components/appShell/workspace/workspaceDropScene';
import { parseSessionPaneUrlState } from '@/components/sessions/panes/url/sessionPaneUrlState';
import { resolveMachineAbsolutePath } from '@/sync/domains/fileSystem/resolveMachineAbsolutePath';
import { EMPTY_PLUGIN_UI_PROJECTION } from '@/sync/domains/plugins/ui/projection';
import { resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';

/** Only this feedback leaf observes carry changes; typing and pointer frames stay separate. */
const selectWorkspaceCatalog = (value: WorkspaceNavigationContextValue | null) => value?.catalog ?? null;

function sameFileSuggestionScope(
    left: FileSuggestionScope | null | undefined,
    right: FileSuggestionScope | null | undefined,
): boolean {
    if (left === right) return true;
    if (!left || !right) return false;
    return left.serverId === right.serverId
        && left.machineId === right.machineId
        && left.rootPath === right.rootPath
        && left.workspace?.workspaceId === right.workspace?.workspaceId
        && left.workspace?.rootPath === right.workspace?.rootPath;
}

const COMPOSER_OUTLINE_STYLE = Object.freeze({ position: 'absolute' as const, top: 0, right: 0, bottom: 0, left: 0, pointerEvents: 'none' as const });

const ComposerDropOutline = React.memo(function ComposerDropOutline(props: Readonly<{ targetId: string }>) {
    const { theme } = useUnistyles();
    const visual = React.useMemo(() => ({ kind: 'outline' as const, targetId: props.targetId }), [props.targetId]);
    return (
        <TreeDropOutline
            visual={visual}
            testID="composer-entity-drop-outline"
            radius={theme.parts.composer.radius}
            weight="container"
            style={COMPOSER_OUTLINE_STYLE}
        />
    );
});

export const ComposerEntityDropTarget = React.memo(function ComposerEntityDropTarget(props: Readonly<{
    id: string;
    scope: EntityDragScopeV1;
    refValue: ComposerRefV1;
    bounds: () => WindowBounds | null;
    /** The composer's whole block (status row and panel): the carried card keeps clear of it. */
    clearBounds?: () => WindowBounds | null;
    presented: boolean;
    editable: boolean;
    inputRef: React.RefObject<Pick<MultiTextInputHandle, 'offsetAtPoint' | 'setDropCaret'> | null>;
    externalFilesActive?: boolean;
    fileScope?: FileSuggestionScope | null;
    referenceHost?: ComposerReferenceSearchHost | null;
    /** The field's own spoken name, for a composer that is one of several in its Session or Workflow. */
    fieldLabel?: string;
    kinds: readonly import('@/components/autocomplete/composerSuggestionKinds').ComposerSuggestionKindId[];
}>): React.ReactElement | null {
    const runtime = useEntityDragDropRuntime();
    const routerFacts = useWorkspaceRouterFacts();
    const optionalCatalog = useOptionalWorkspaceNavigation(selectWorkspaceCatalog);
    const catalog = routerFacts?.catalog ?? optionalCatalog;
    const executorRef = React.useRef<ReturnType<typeof createDefaultActionExecutor> | null>(null);
    const platform = resolvePluginUiClientExecutablePlatform();
    // Carry frames reuse the canonical normalized map; they do not normalize
    // every plugin family or recompile attachment schemas while hovering.
    // Composers without a daemon referenceHost (such as Discussions) fall back to Account-scoped dragSources.
    const accountDragSources = useAppShellPluginUiProjection(
        view => areServerAccountScopesEqual(view.accountLifetime?.scope, props.scope)
            ? view.pluginUiProjection?.dragSourcesById
            : undefined,
        !props.referenceHost && props.presented,
    );
    const dragSources = props.referenceHost?.pluginUiProjection.dragSourcesById
        ?? accountDragSources
        ?? EMPTY_PLUGIN_UI_PROJECTION.dragSourcesById;
    const dropPosition = React.useRef<Readonly<{ pointer: WindowPointer; offset: number }> | null>(null);
    type HoverResolutionCache = Readonly<{
        item: EntityDragItemV1;
        snapshot: unknown;
        attachmentComposition: unknown;
        sessionRow: unknown;
        recordingVisibility: unknown;
        targetSessionRecord: unknown;
        targetSessionListRow: unknown;
        machines: unknown;
        machineListForServer: unknown;
        projectAccountRows: unknown;
        workspace: FileSuggestionScope | null;
        workspaceRefs: unknown;
        atOffset: number | null;
        editable: boolean;
        scopeServerId: string;
        scopeAccountId: string;
        refValue: ComposerRefV1;
        fileScope: FileSuggestionScope | null | undefined;
        referenceHost: ComposerReferenceSearchHost | null | undefined;
        dragSources: typeof dragSources;
        catalog: typeof catalog;
        workspaceTabTarget: unknown;
        itemLabel: string | undefined;
        admission: EntityDropAdmissionV1;
    }>;
    const hoverResolutionCache = React.useRef<HoverResolutionCache | null>(null);
    const current = React.useRef(props);
    current.current = props;
    React.useEffect(() => {
        if (!props.presented && !props.externalFilesActive) return;
        let frame: ReturnType<typeof requestAnimationFrame> | null = null;
        let pending: object | null = null;
        let caretActive = false;
        let stopPointer: (() => void) | null = null;
        const isAdmittedCarryTarget = () => {
            const snapshot = runtime.getSnapshot();
            return snapshot.phase === 'carrying' && snapshot.targetId === props.id && snapshot.admission?.status === 'allowed';
        };
        const readPoint = () => {
            if (isAdmittedCarryTarget()) return runtime.getPointer();
            if (!current.current.externalFilesActive || !current.current.editable || !current.current.presented) return null;
            const point = readExternalFileDragPointer();
            const bounds = current.current.bounds();
            return point && bounds && point.x >= bounds.x && point.x <= bounds.x + bounds.width
                && point.y >= bounds.y && point.y <= bounds.y + bounds.height ? point : null;
        };
        const update = () => {
            pending = null;
            if (!readPoint()) {
                if (frame !== null) cancelAnimationFrame(frame);
                frame = null;
                if (caretActive) {
                    caretActive = false;
                    current.current.inputRef.current?.setDropCaret(null);
                }
                return;
            }
            if (frame !== null) return;
            frame = requestAnimationFrame(() => {
                frame = null;
                const point = readPoint();
                const handle = current.current.inputRef.current;
                if (!point || !handle) return;
                const request = {};
                pending = request;
                void handle.offsetAtPoint(point).then(offset => {
                    if (pending === request && current.current.inputRef.current === handle) {
                        caretActive = offset !== null;
                        handle.setDropCaret(offset);
                    }
                }, () => {
                    if (pending === request && caretActive) {
                        caretActive = false;
                        handle.setDropCaret(null);
                    }
                });
            });
        };
        const syncPointerSubscription = () => {
            const active = isAdmittedCarryTarget();
            if (active && !stopPointer) {
                stopPointer = runtime.subscribePointer(update);
            } else if (!active && stopPointer) {
                stopPointer();
                stopPointer = null;
            }
            update();
        };
        const stopSemantic = runtime.subscribeTarget
            ? runtime.subscribeTarget(props.id, syncPointerSubscription)
            : runtime.subscribe(syncPointerSubscription);
        const stopExternal = props.externalFilesActive ? subscribeExternalFileDragPointer(update) : null;
        syncPointerSubscription();
        return () => {
            pending = null;
            if (frame !== null) cancelAnimationFrame(frame);
            stopSemantic();
            stopPointer?.();
            stopPointer = null;
            stopExternal?.();
            if (caretActive) {
                caretActive = false;
                current.current.inputRef.current?.setDropCaret(null);
            }
        };
    }, [runtime, props.id, props.externalFilesActive, props.editable, props.presented]);
    const contributions = props.referenceHost?.projection.contributionIntrospection?.contributions;
    const acceptedKinds = React.useMemo<readonly EntityDragKindV1[]>(() => {
        // A destination row carries Board, Discussion and Artifact pages as well as Session files;
        // an open Workspace tab resolves through the same canonical destination owner.
        const kinds = new Set<EntityDragKindV1>(['workflow', 'work-board-widget', 'widget-area-instance', 'artifact', 'destination']);
        if (routerFacts) kinds.add('workspace-tab');
        if (props.kinds.includes('session')) kinds.add('session');
        if (props.kinds.includes('file')) kinds.add('repository-file');
        if (props.kinds.includes('composerReference') && contributions) {
            for (const record of contributions) {
                if (record.contribution.kind === 'localId' && record.contribution.family === 'dragSources') {
                    kinds.add(`plugin:${record.contribution.pluginId}/${record.contribution.localId}`);
                }
            }
        }
        for (const key in dragSources) {
            if (!Object.hasOwn(dragSources, key)) continue;
            const source = dragSources[key]!;
            if (source.definition.composerAttachment) kinds.add(`plugin:${source.pluginId}/${source.definition.id}`);
        }
        return [...kinds];
    }, [contributions, dragSources, props.kinds, routerFacts]);
    const cachedBounds = useDragSessionCachedRead(runtime, props.bounds);
    const readClearBounds = React.useCallback(() => current.current.clearBounds?.() ?? null, []);
    const cachedClearBounds = useDragSessionCachedRead(runtime, readClearBounds);
    const preview = React.useMemo(() => ({
        glyph: 'add' as const,
        verb: t('entityDragDrop.composer.mentionHere'),
        target: t('entityDragDrop.composer.target'),
        consequence: t('entityDragDrop.composer.consequence'),
    }), []);
    const isCurrent = () => {
        const activeScope = getActiveServerAccountScope();
        return props.presented && activeScope !== null
            && activeScope.serverId === props.scope.serverId
            && activeScope.accountId === props.scope.accountId;
    };
    const targetRuntimeState = React.useRef({
        props,
        routerFacts,
        catalog,
        dragSources,
        preview,
        isCurrent,
    });
    targetRuntimeState.current = { props, routerFacts, catalog, dragSources, preview, isCurrent };
    const hasClearBounds = Boolean(props.clearBounds);
    const scopeServerId = props.scope.serverId;
    const scopeAccountId = props.scope.accountId;
    // Register with plain data property `acceptedKinds` so mounted composers sit in O(1) staticTargetsByKind
    // instead of scanning on every pointer frame of unrelated drags.
    React.useEffect(() => {
        const stableScope = { serverId: scopeServerId, accountId: scopeAccountId };
        return runtime.registerTarget({
            id: props.id,
            scope: stableScope,
            acceptedKinds,
            getBounds: cachedBounds.read,
            ...(hasClearBounds ? { getClearBounds: cachedClearBounds.read } : {}),
            isCurrent: () => targetRuntimeState.current.isCurrent(),
            measureBounds: async pointer => {
                cachedBounds.invalidate();
                cachedClearBounds.invalidate();
                hoverResolutionCache.current = null;
                dropPosition.current = null;
                if (!pointer) return;
                const offset = await targetRuntimeState.current.props.inputRef.current?.offsetAtPoint(pointer);
                if (typeof offset === 'number') dropPosition.current = { pointer, offset };
            },
            getDestinationKey: () => null,
            listDestinations: () => {
                const { props: { refValue, scope, fieldLabel } } = targetRuntimeState.current;
                const place = describeComposerPlace(refValue, scope, fieldLabel);
                return [{ destination: null, label: t('entityDragDrop.composer.mentionInComposer'), place: place.label, icon: place.icon }];
            },
            resolve: ({ item, pointer }) => {
                const { props: liveProps, routerFacts: liveRouterFacts, catalog: liveCatalog, dragSources: liveDragSources, preview: livePreview, isCurrent: liveIsCurrent } = targetRuntimeState.current;
                const sessionId = liveProps.refValue.kind === 'session' ? liveProps.refValue.sessionId : null;
                const needsItemLabel = item.kind !== 'session' && item.kind !== 'repository-file' && item.kind !== 'plugin' && item.kind !== 'workspace-tab';
                const needsWorkspace = item.kind === 'repository-file' || item.kind === 'destination' || item.kind === 'workspace-tab';
                const workspaceTabTarget = item.kind === 'workspace-tab'
                    ? liveRouterFacts?.read().state.tabs[item.tabId]?.target ?? null
                    : null;
                const atOffset = pointer && dropPosition.current?.pointer.x === pointer.x && dropPosition.current.pointer.y === pointer.y
                    ? dropPosition.current.offset : null;
                const rawSnapshot = readMountedComposerPresentationSnapshot({ scope: liveProps.scope, ref: liveProps.refValue });
                const attachmentComposition = item.kind === 'plugin'
                    ? readMountedComposerAttachmentComposition({ scope: liveProps.scope, ref: liveProps.refValue })
                    : null;
                const resolvedSessionId = item.kind === 'session' ? item.address.sessionId
                    : item.kind === 'workspace-tab' && workspaceTabTarget && workspaceTabTarget.kind === 'session'
                        ? workspaceTabTarget.params.id ?? null
                        : null;
                const storeState = storage.getState();
                const sessionRow = resolvedSessionId
                    ? storeState.sessionListRowsByServerId?.[liveProps.scope.serverId]?.[resolvedSessionId] ?? null
                    : null;
                const recordingVisibility = resolvedSessionId ? readSessionRecordingVisibility() : null;
                const targetSessionRecord = needsWorkspace && !liveProps.fileScope && sessionId
                    ? storeState.sessions[sessionId] ?? null
                    : null;
                const targetSessionListRow = needsWorkspace && !liveProps.fileScope && sessionId
                    ? storeState.sessionListRowsByServerId?.[liveProps.scope.serverId]?.[sessionId] ?? null
                    : null;
                const machines = needsWorkspace && !liveProps.fileScope && sessionId ? storeState.machines : null;
                const machineListForServer = needsWorkspace && !liveProps.fileScope && sessionId
                    ? storeState.machineListByServerId?.[liveProps.scope.serverId] ?? null
                    : null;
                const projectAccountRows = needsWorkspace ? storeState.projectAccountRows : null;
                const itemLabel = needsItemLabel ? runtime.describeSource(runtime.getSnapshot().sourceId ?? '')?.title : undefined;
                const cached = hoverResolutionCache.current;
                const cacheEligible = pointer !== null && item.kind !== 'plugin' && liveIsCurrent();
                const baseCacheMatch = (
                    cacheEligible
                    && cached !== null
                    && cached.item === item
                    && cached.snapshot === rawSnapshot
                    && cached.attachmentComposition === attachmentComposition
                    && cached.sessionRow === sessionRow
                    && cached.recordingVisibility === recordingVisibility
                    && cached.atOffset === atOffset
                    && cached.editable === liveProps.editable
                    && cached.scopeServerId === liveProps.scope.serverId
                    && cached.scopeAccountId === liveProps.scope.accountId
                    && cached.refValue === liveProps.refValue
                    && cached.fileScope === liveProps.fileScope
                    && cached.referenceHost === liveProps.referenceHost
                    && cached.dragSources === liveDragSources
                    && cached.catalog === liveCatalog
                    && cached.workspaceTabTarget === workspaceTabTarget
                    && cached.itemLabel === itemLabel
                );
                if (
                    baseCacheMatch
                    && cached.targetSessionRecord === targetSessionRecord
                    && cached.targetSessionListRow === targetSessionListRow
                    && cached.machines === machines
                    && cached.machineListForServer === machineListForServer
                    && cached.projectAccountRows === projectAccountRows
                ) {
                    return cached.admission;
                }
                const workspace = needsWorkspace
                    ? (liveProps.fileScope ?? (sessionId ? resolveWorkspaceTargetForSession({ serverId: liveProps.scope.serverId, sessionId }) : null))
                    : null;
                const workspaceRefs = needsWorkspace ? readProjectWorkspaceRefs(storeState) : null;
                if (
                    baseCacheMatch
                    && sameFileSuggestionScope(cached.workspace, workspace)
                    && cached.workspaceRefs === workspaceRefs
                ) {
                    hoverResolutionCache.current = {
                        ...cached,
                        targetSessionRecord,
                        targetSessionListRow,
                        machines,
                        machineListForServer,
                        projectAccountRows,
                        workspace,
                        workspaceRefs,
                    };
                    return cached.admission;
                }
                const admission = resolveComposerEntityDrop(item, {
                    scope: liveProps.scope, ref: liveProps.refValue,
                    at: atOffset !== null ? { kind: 'offset', offset: atOffset } : { kind: 'caret' },
                    itemLabel,
                    snapshot: rawSnapshot && !liveProps.editable ? { ...rawSnapshot, state: { ...rawSnapshot.state, editable: false } } : rawSnapshot,
                    sessions: resolvedSessionId ? readComposerSessionSuggestionItems({
                        serverId: liveProps.scope.serverId, currentSessionId: sessionId, candidateSessionId: resolvedSessionId,
                    }, recordingVisibility!) : [],
                    workspace,
                    readWorkspaceRefs: () => workspaceRefs ?? readProjectWorkspaceRefs(storage.getState()),
                    referenceHost: liveProps.referenceHost,
                    platform,
                    dragSources: liveDragSources,
                    isDragSourcesCurrent: liveIsCurrent,
                    attachmentComposition,
                    resolveWorkspaceTab: tabId => {
                        const workspaceNav = liveRouterFacts?.read();
                        if (!workspaceNav || !liveCatalog) return null;
                        const tab = workspaceNav.state.tabs[tabId];
                        if (!tab) return null;
                        const href = hrefForDestinationRef(liveCatalog, tab.target);
                        const resolvedItem = resolveWorkspaceDestinationEntityItem({
                            href, scope: liveProps.scope, catalog: liveCatalog, resolvedRef: tab.target,
                        });
                        if (!resolvedItem) return null;
                        const label = readWorkspaceTabTitle(workspaceNav.state, liveCatalog, tabId, workspaceNav.readDestinationTitles?.()) ?? undefined;
                        return { item: resolvedItem, ...(label ? { label } : {}) };
                    },
                    resolveDestinationFile: href => {
                        if (!liveCatalog) return null;
                        const destination = resolveDestinationRefFromHref(liveCatalog, href);
                        if (!destination || destination.kind !== 'sessionDetails'
                            || (destination.params.serverId && destination.params.serverId !== liveProps.scope.serverId)
                            || (destination.params.accountId && destination.params.accountId !== liveProps.scope.accountId)) return null;
                        const file = parseSessionPaneUrlState(destination.params)?.details;
                        if (file?.kind !== 'file' || !destination.params.id) return null;
                        const targetWorkspace = resolveWorkspaceTargetForSession({ serverId: liveProps.scope.serverId, sessionId: destination.params.id });
                        return targetWorkspace ? buildRepositoryFileDragItem({ scope: liveProps.scope, workspace: targetWorkspace,
                            path: resolveMachineAbsolutePath({ rootPath: targetWorkspace.rootPath, requestPath: file.path }) }) : null;
                    },
                    // Lab ST2: say what releasing does to the message: it travels with it, nothing sends yet.
                    preview: livePreview,
                    reason: describeComposerEntityDropReason,
                });
                hoverResolutionCache.current = cacheEligible ? {
                    item,
                    snapshot: rawSnapshot,
                    attachmentComposition,
                    sessionRow,
                    recordingVisibility,
                    targetSessionRecord,
                    targetSessionListRow,
                    machines,
                    machineListForServer,
                    projectAccountRows,
                    workspace,
                    workspaceRefs,
                    atOffset,
                    editable: liveProps.editable,
                    scopeServerId: liveProps.scope.serverId,
                    scopeAccountId: liveProps.scope.accountId,
                    refValue: liveProps.refValue,
                    fileScope: liveProps.fileScope,
                    referenceHost: liveProps.referenceHost,
                    dragSources: liveDragSources,
                    catalog: liveCatalog,
                    workspaceTabTarget,
                    itemLabel,
                    admission,
                } : null;
                return admission;
            },
            execute: async effect => {
                const { props: liveProps, isCurrent: liveIsCurrent } = targetRuntimeState.current;
                if (!liveIsCurrent()) return { status: 'refused', reason: { code: 'scopeMismatch', message: describeComposerEntityDropReason('scopeMismatch') } };
                const executor = executorRef.current ?? (executorRef.current = createDefaultActionExecutor());
                const result = await executor.execute(effect.actionId as ActionId, effect.input,
                    { surface: 'ui', serverId: liveProps.scope.serverId, expectedAccountId: liveProps.scope.accountId });
                if (result.ok) {
                    const output = result.result as Readonly<{ status?: string }>;
                    if (output.status === 'applied') return { status: 'applied' };
                    return { status: 'refused', reason: { code: output.status ?? 'composerUnavailable', message: describeComposerEntityDropReason(output.status ?? 'composerUnavailable') } };
                }
                return { status: 'refused', reason: { code: result.errorCode ?? 'composerUnavailable', message: describeComposerEntityDropReason(result.errorCode ?? 'composerUnavailable') } } satisfies EntityDropOutcomeV1;
            },
        });
    }, [acceptedKinds, cachedBounds, cachedClearBounds, hasClearBounds, platform, props.id, runtime, scopeAccountId, scopeServerId]);
    const snapshot = useEntityDropTargetState(runtime, props.id);
    // Files carried from the computer light the composer like an admitted in-app carry (lab D3).
    const externalFilesLit = props.externalFilesActive === true && props.editable && props.presented;
    return (snapshot?.phase === 'carrying' && snapshot.admission?.status === 'allowed') || externalFilesLit
        // The outline takes the composer's own corner, so it lies exactly on the panel.
        ? <ComposerDropOutline targetId={props.id} /> : null;
});
