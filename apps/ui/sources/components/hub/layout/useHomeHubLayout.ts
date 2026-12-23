import * as React from 'react';
import type { HomeHubLayoutIntent } from '@happier-dev/protocol/home';
import type { UiSurfaceNetworkRequestV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import { isSameWidgetDefinitionV1, widgetCandidateDefinitionV1, flattenWidgetLayoutWidgetsV1, type WidgetLayoutItemV1, type WidgetLayoutGroupV1, type WidgetInstanceV1, type WidgetInputBindingsV1, type WidgetSizeV1 } from '@happier-dev/protocol/widgets';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { readWidgetDescriptor, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { applyHomeHubLayoutIntent, resolveHomeHubLayout, listHiddenHomeSetupSteps, HOME_HUB_BUILTIN_DEFINITIONS, type HomeHubSection, type HomeHubWidgetSection, type ResolvedHomeHubLayout } from './homeHubLayout';
import { useHomeWidgetCandidates } from './useHomeWidgetCandidates';
import { useHomeHubArtifactLayout } from './useHomeHubArtifactLayout';
import { useWidgetInstanceDescriptors } from '@/components/widgets/surface/useWidgetInstanceDescriptor';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { publishPresentationNotice, retirePresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export type HomeHubLayout = Readonly<{
    order: readonly string[];
    items: readonly WidgetLayoutItemV1[];
    sections: readonly HomeHubSection<WidgetCandidate>[];
    available: readonly WidgetCandidate[];
    isDefault: boolean;
    hiddenSetupStepCount: number;
    status: 'loading' | 'ready' | 'error';
    hasSnapshot: boolean;
    preview: boolean;
    errorCode?: string;
    retry: () => Promise<void>;
    canCancelFailedIntent: boolean;
    cancelFailedIntent: () => void;
    move: (id: string, step: -1 | 1) => Promise<void>;
    moveTo: (id: string, position: Extract<HomeHubLayoutIntent, { kind: 'move_to' }>['position']) => Promise<void>;
    /** The same reducer and projection as the saved move; includes mandatory, non-hideable rows. */
    projectMove: (id: string, position: Extract<HomeHubLayoutIntent, { kind: 'move_to' }>['position']) => readonly string[];
    reorder: (orderedIds: readonly string[]) => Promise<void>;
    setHidden: (id: string, hidden: boolean) => Promise<void>;
    setFrameStyle: (id: string, style: 'card' | 'plain' | null) => Promise<void>;
    showHiddenSetupSteps: () => Promise<void>;
    reset: () => Promise<void>;
    /** Adds a copy at the end of Home, or into a group (its empty slot) when `groupId` is given. */
    addInstance: (instance: WidgetInstanceV1, size?: WidgetSizeV1, groupId?: string) => Promise<void>;
    remove: (instanceId: string) => Promise<void>;
    rename: (instanceId: string, displayName?: string) => Promise<void>;
    setInputs: (instanceId: string, bindings: WidgetInputBindingsV1, paths?: string[]) => Promise<void>;
    setSize: (instanceId: string, size: WidgetSizeV1) => Promise<void>;
    /** An HTML copy's network access, through the universal `widgets.item.network.set`. */
    setNetwork: (instanceId: string, network: UiSurfaceNetworkRequestV1) => Promise<void>;
    createGroup: (groupId: string, instanceIds: readonly string[]) => Promise<void>;
    ungroup: (instanceId: string) => Promise<void>;
    setGroup: (instanceId: string, options: Pick<Partial<WidgetLayoutGroupV1>, 'width' | 'dividers'>) => Promise<void>;
    setGroupInputs: (instanceId: string, bindings: WidgetInputBindingsV1) => Promise<void>;
    moveItem: (instanceId: string, toIndex: number, groupId?: string | null) => Promise<void>;
}>;
/** Placed plugin widgets say their title and choices in the plugin's translation; only those plugins' words are read. */
function useSectionsInPluginWords(resolved: ResolvedHomeHubLayout<WidgetCandidate>, enabled: boolean): ResolvedHomeHubLayout<WidgetCandidate> {
    const projection = useAppShellPluginUiProjection(value => value.pluginUiProjection, enabled);
    const localize = usePluginLocalizedTextResolver({ projection, enabled });
    const previous = React.useRef<readonly WidgetCandidate[] | null>(null);
    const localized = React.useMemo(() => {
        const placed = new Map<string, WidgetCandidate>();
        for (const section of resolved.sections) {
            for (const { widget } of section.kind === 'widget' ? [section] : section.kind === 'group' ? section.children : []) {
                if (widget?.surface && !placed.has(widget.key)) placed.set(widget.key, readWidgetDescriptor(projection, widget.surface, localize) ?? widget);
            }
        }
        previous.current = retainKeyedRows(previous.current, [...placed.values()], widget => widget.key);
        return previous.current;
    }, [resolved, projection, localize]);
    return React.useMemo(() => {
        if (localized.length === 0) return resolved;
        const byKey = new Map(localized.map(widget => [widget.key, widget]));
        const inWords = (section: HomeHubWidgetSection<WidgetCandidate>): HomeHubWidgetSection<WidgetCandidate> => {
            const widget = section.widget && byKey.get(section.widget.key);
            return widget ? { ...section, widget } : section;
        };
        return { ...resolved, sections: resolved.sections.map(section => section.kind === 'widget' ? inWords(section)
            : section.kind === 'group' ? { ...section, children: section.children.map(inWords) } : section) };
    }, [resolved, localized]);
}

/** One read-only projection for Home and references to its saved items. */
function useHomeHubLayoutProjection(enabled = true, prepaint = false) {
    const state = useHomeHubArtifactLayout(enabled, prepaint);
    const widgets = useHomeWidgetCandidates(undefined, undefined, enabled);
    const layout = state.layout;
    const scope = useActiveServerAccountScope(undefined, enabled && !prepaint && !state.preview);
    const instances = React.useMemo(() => flattenWidgetLayoutWidgetsV1(layout.items).map(item => item.instance), [layout.items]);
    const descriptors = useWidgetInstanceDescriptors(scope, instances, widgets);
    const layoutWidgets = React.useMemo(() => {
        const next = [...widgets];
        for (const descriptor of descriptors) if (descriptor && !next.some(widget =>
            isSameWidgetDefinitionV1(widgetCandidateDefinitionV1(widget), widgetCandidateDefinitionV1(descriptor)))) next.push(descriptor);
        return next;
    }, [widgets, descriptors]);
    const projected = React.useMemo(() => resolveHomeHubLayout(layout, HOME_HUB_BUILTIN_DEFINITIONS, layoutWidgets), [layout, layoutWidgets]);
    const resolved = useSectionsInPluginWords(projected, enabled);
    return { state, layout, scope, layoutWidgets, resolved };
}

const NO_SECTIONS: readonly HomeHubSection<WidgetCandidate>[] = Object.freeze([]);
const NO_ITEMS: readonly WidgetLayoutItemV1[] = Object.freeze([]);

/** Uses Home's existing Account store; a disabled consumer acquires no layout read. */
export function useHomeHubLayoutReading(enabled = true) {
    const { state, layout, resolved } = useHomeHubLayoutProjection(enabled);
    const hasLiveLayout = state.hasSnapshot && !state.preview;
    return { sections: hasLiveLayout ? resolved.sections : NO_SECTIONS,
        items: hasLiveLayout ? layout.items : NO_ITEMS, status: state.preview ? 'loading' as const : state.status };
}

/** Projection only: acknowledged Account Artifact layout plus stable, unpersisted defaults. */
export function useHomeHubLayout(prepaint = false): HomeHubLayout {
    const { state, layout, scope, layoutWidgets, resolved } = useHomeHubLayoutProjection(true, prepaint);
    const write = state.dispatch;
    const { retry: retryLayout } = state;
    const retry = React.useCallback(() => retryLayout(), [retryLayout]);
    const noticeKey = scope ? `home-layout-write:${serverAccountScopeKeySuffix(scope)}` : null;
    React.useEffect(() => {
        if (noticeKey && state.status === 'ready') retirePresentationNotice(noticeKey);
    }, [noticeKey, state.status]);
    const notifyFailure = React.useCallback(function notifyFailure(error: unknown) {
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!noticeKey || !lifetime?.isCurrent() || !areServerAccountScopesEqual(lifetime.scope, scope)) return;
        publishPresentationNotice({ key: noticeKey, severity: 'error',
            message: resolveActionExecutionErrorMessage(error, t('widgetAdd.saveFailed')),
            // Retry stays with the captured Account queue; a failed Retry restores its dismissed notice.
            undo: { label: t('common.retry'), run: () => { void retryLayout({ rethrow: true }).catch(notifyFailure); } },
        });
    }, [noticeKey, retryLayout, scope]);
    const dispatch = React.useCallback(async (intent: HomeHubLayoutIntent) => {
        try { await write(intent, { rethrow: true }); }
        catch (error) {
            notifyFailure(error);
            throw error;
        }
    }, [notifyFailure, write]);
    return React.useMemo(() => ({
        items: state.hasSnapshot ? resolved.sections.flatMap<WidgetLayoutItemV1>(section => section.kind === 'builtin' ? [] : section.kind === 'group' ? [section.group]
            : [{ kind: 'widget' as const, instance: section.instance, size: section.size, ...(section.frameStyle ? { frameStyle: section.frameStyle } : {}) }]) : [],
        order: state.hasSnapshot ? resolved.order : [], sections: state.hasSnapshot ? resolved.sections : [], available: resolved.available,
        isDefault: layout.order.length === 0 && layout.hidden.length === 0 && layout.items.length === 0 && !layout.sections,
        hiddenSetupStepCount: listHiddenHomeSetupSteps(layout).length,
        status: state.status, hasSnapshot: state.hasSnapshot, preview: state.preview, ...(state.errorCode ? { errorCode: state.errorCode } : {}), retry,
        canCancelFailedIntent: Boolean(state.failedIntent), cancelFailedIntent: state.cancelFailedIntent,
        move: (sectionId, step) => dispatch({ kind: 'move', sectionId, step }),
        moveTo: (sectionId, position) => dispatch({ kind: 'move_to', sectionId, position }),
        projectMove: (sectionId, position) => resolveHomeHubLayout(
            applyHomeHubLayoutIntent(layout, HOME_HUB_BUILTIN_DEFINITIONS, layoutWidgets, { kind: 'move_to', sectionId, position }),
            HOME_HUB_BUILTIN_DEFINITIONS, layoutWidgets).sections.map(section => section.id),
        reorder: sectionIds => dispatch({ kind: 'reorder', sectionIds: [...sectionIds] }),
        setHidden: (sectionId, hidden) => dispatch({ kind: 'visibility', sectionId, hidden }),
        setFrameStyle: (sectionId, frameStyle) => dispatch({ kind: 'frameStyle', sectionId, frameStyle }),
        showHiddenSetupSteps: () => dispatch({ kind: 'restore_setup' }),
        reset: () => dispatch({ kind: 'reset' }),
        addInstance: (instance, size, groupId) => dispatch({ kind: 'widget_add', instance, ...(size ? { size } : {}), ...(groupId ? { groupId } : {}) }),
        remove: instanceId => dispatch({ kind: 'remove', instanceId }),
        rename: (instanceId, displayName) => dispatch({ kind: 'rename', instanceId, displayName: displayName ?? null }),
        setInputs: (instanceId, bindings, paths) => dispatch({ kind: 'widget_inputs', instanceId, bindings, ...(paths ? { paths } : {}) }),
        setSize: (instanceId, size) => dispatch({ kind: 'widget_size', instanceId, size }),
        setNetwork: (instanceId, network) => dispatch({ kind: 'network', instanceId, network }),
        createGroup: (groupId, instanceIds) => dispatch({ kind: 'group_create', groupId, instanceIds: [...instanceIds] }),
        ungroup: instanceId => dispatch({ kind: 'group_ungroup', instanceId }),
        setGroup: (instanceId, options) => dispatch({ kind: 'group_set', instanceId, ...options }),
        setGroupInputs: (instanceId, bindings) => dispatch({ kind: 'group_inputs', instanceId, bindings }),
        moveItem: (instanceId, toIndex, groupId) => dispatch({ kind: 'move', instanceId, toIndex, ...(groupId === undefined ? {} : { groupId }) }),
    }), [dispatch, layout, layoutWidgets, resolved, retry, state.cancelFailedIntent, state.errorCode, state.failedIntent, state.hasSnapshot, state.preview, state.status]);
}
