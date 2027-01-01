import * as React from 'react';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { buildWidgetAreaActionInputV1, PluginUiWidgetAreaResultV1Schema, pluginUiWidgetAreaOperationHasOutwardEffectV1 } from '@happier-dev/protocol/plugins/ui';
import { WidgetSurfaceRefV1Schema, WidgetSurfaceReadV1Schema, readWidgetActionSurfaceV1, type WidgetAreaPresetV1, type WidgetAreaPresetUndoV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import type { WidgetSurfaceContext } from '@/components/widgets/surface/widgetSurfaceSetup';
import { widgetProvidedContext } from '@/components/widgets/surface/widgetSurfaceSetup';
import { usePluginSurfaceFocusEligibilitySignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { readAdmittedWidgetAreaLayout, type WidgetAreaPort } from './useWidgetAreaLayout';
import { createWidgetAreaSelectionReadHandoff, useWidgetAreaLayoutSelectionOwner } from './widgetAreaLayoutSelection';
import { widgetAreaLayoutBaseSurface, type WidgetAreaLayoutSelectionOwner } from '@/sync/domains/widgets/widgetAreaLayoutSelection';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

/** A core page supplies defaults and context, while the existing Account area owner keeps its edits. */
export function useCorePageWidgetAreaBinding<C extends WidgetSurfaceContext>(input: Readonly<{
    serverId: string; pageId: string; area: string; preset?: WidgetAreaPresetV1; presets?: readonly WidgetAreaPresetV1[]; context: C;
    /** A qualified destination supplies the lifetime already admitted by its route. */
    authority?: ServerAccountScopeLifetime | null;
    /** Route intent is admitted before the first read, never applied as a later visual selection. */
    initialLayoutId?: string | null;
    /** A route may record the acknowledged selection; it is not another selected-layout owner. */
    onSelectLayout?: (layoutId: string) => void;
}>): Readonly<{
    surface: WidgetSurfaceRefV1 | null; port: WidgetAreaPort | null; context: C;
    pendingLayoutWrites(): Promise<readonly ActionExecuteResult[]> | null;
    resetPreset(target?: WidgetSurfaceRefV1): Promise<ActionExecuteResult>;
    undoReset(capture: WidgetAreaPresetUndoV1): Promise<ActionExecuteResult>;
    listLayouts(): Promise<ActionExecuteResult>;
    createLayout(layoutId: string, name: string): Promise<ActionExecuteResult>;
    selectLayout(layoutId: string, callerContext?: ActionExecutorContext): Promise<ActionExecuteResult>;
    executeLayoutAction(actionId: Extract<ActionId, `widgets.area.layout.${string}`>, args: unknown, callerContext?: ActionExecutorContext): Promise<ActionExecuteResult>;
}> {
    const activeLifetime = useActiveServerAccountScopeLifetime(input.authority === undefined);
    const lifetime = input.authority === undefined ? activeLifetime : input.authority;
    const viewer = lifetime?.scope ?? null;
    const [selected, setSelected] = React.useState<Readonly<{ serverId: string; accountId: string; pageId: string; area: string; layoutId?: string; routeLayoutId?: string | null }> | null>(null);
    const layoutId = selected && viewer && areServerProfileIdentifiersEquivalent(selected.serverId, viewer.serverId) && selected.accountId === viewer.accountId
        && selected?.pageId === input.pageId && selected.area === input.area && selected.routeLayoutId === input.initialLayoutId
        ? selected.layoutId : input.initialLayoutId ?? input.preset?.id ?? input.presets?.[0]?.id;
    const surface = React.useMemo((): WidgetSurfaceRefV1 | null => {
        if (!lifetime?.isCurrent() || !selectActiveServerAccountScopeForServer(viewer, input.serverId)) return null;
        return WidgetSurfaceRefV1Schema.parse({ serverId: lifetime.scope.serverId, accountId: lifetime.scope.accountId,
            owner: { kind: 'corePage', pageId: input.pageId, area: input.area, ...(layoutId ? { layoutId } : {}) } });
    }, [input.area, input.pageId, layoutId, input.serverId, lifetime, viewer]);
    const layoutWrites = React.useMemo(() => new Set<Promise<ActionExecuteResult>>(), [surface]);
    const bindingIdentity = React.useMemo(() => ({}), [input.context, input.onSelectLayout, input.preset, input.presets, surface]);
    const liveBinding = React.useRef(bindingIdentity);
    liveBinding.current = bindingIdentity;
    // Changing layouts retires its data binding, never the mounted page's layout inventory or next selection.
    const selectionIdentity = React.useMemo(() => ({}), [input.serverId, input.pageId, input.area, lifetime]);
    const liveSelection = React.useRef(selectionIdentity);
    liveSelection.current = selectionIdentity;
    const [readHandoff] = React.useState(() => createWidgetAreaSelectionReadHandoff<ActionExecuteResult>());
    const handoffBinding = React.useMemo(() => ({}), [input.context, input.preset, input.presets, lifetime]);
    const inFront = usePluginSurfaceFocusEligibilitySignal();
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; readHandoff.cancel(); }; }, [readHandoff]);
    const binding = React.useMemo(() => {
        const isCurrent = () => mounted.current && liveBinding.current === bindingIdentity && lifetime?.isCurrent() === true;
        const isSelectionCurrent = () => mounted.current && liveSelection.current === selectionIdentity && lifetime?.isCurrent() === true;
        const failed = () => ({ ok: false as const, errorCode: 'widget_area_scope_retired', error: 'widget_area_scope_retired' });
        const trackLayoutWrite = <T extends ActionExecuteResult>(operation: Promise<T>): Promise<T> => {
            const settled = operation.finally(() => layoutWrites.delete(settled));
            layoutWrites.add(settled);
            return settled;
        };
        const presets = input.presets ?? (input.preset ? [input.preset] : undefined);
        const resolvePresets = (target: WidgetSurfaceRefV1) => surface && areServerProfileIdentifiersEquivalent(target.serverId, surface.serverId) && target.accountId === surface.accountId
            && target.owner.kind === 'corePage' && target.owner.pageId === input.pageId && target.owner.area === input.area
            ? presets ?? [] : undefined;
        const execute = async (actionId: ActionId, args: unknown, signal?: AbortSignal, context: WidgetSurfaceContext = input.context, current = isCurrent, callerContext?: ActionExecutorContext) => {
            if (!surface || !lifetime || !current() || signal?.aborted) return failed();
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            if (!current() || signal?.aborted) return failed();
            const target = readWidgetActionSurfaceV1(args) ?? surface;
            return createDefaultActionExecutor({ resolveWidgetAreaPresets: resolvePresets, widgetAreaIsCurrent: current }).execute(actionId, args, {
                ...(callerContext ?? { surface: 'ui', actionCaller: { kind: 'host' } }), serverId: lifetime.scope.serverId,
                expectedAccountId: lifetime.scope.accountId, signal, widgetAreaContext: { surface: target, values: widgetProvidedContext(context) },
            });
        };
        const executeLayoutAction = (actionId: Extract<ActionId, `widgets.area.layout.${string}`>, args: unknown, callerContext?: ActionExecutorContext) =>
            execute(actionId, args, callerContext?.signal, input.context, isSelectionCurrent, callerContext);
        /** Leaving a deleted view names no other one: the page then shows its first view. */
        const shownView = (target: WidgetSurfaceRefV1): WidgetSurfaceRefV1 => {
            const defaultId = input.preset?.id ?? input.presets?.[0]?.id;
            return target.owner.kind === 'corePage' && !target.owner.layoutId && defaultId
                ? { ...target, owner: { ...target.owner, layoutId: defaultId } } : target;
        };
        const select = (requested: WidgetSurfaceRefV1) => {
            const target = shownView(requested);
            if (target.owner.kind !== 'corePage') return;
            setSelected({ serverId: target.serverId, accountId: target.accountId,
                pageId: input.pageId, area: input.area, layoutId: target.owner.layoutId, routeLayoutId: input.initialLayoutId });
            const chosen = requested.owner.kind === 'corePage' && !!requested.owner.layoutId;
            // Leaving a deleted view must not steer the address of another page or window on top.
            if (target.owner.layoutId && (chosen || inFront.get())) input.onSelectLayout?.(target.owner.layoutId);
        };
        const executeAreaOperation: WidgetAreaPort['execute'] = async (operation, signal, admitted) => {
            if (!surface) return failed();
            const target = admitted?.surface ?? surface;
            if (!sameStrictJsonValue(widgetAreaLayoutBaseSurface(target), widgetAreaLayoutBaseSurface(surface)))
                return { ok: false, errorCode: 'widget_area_owner_mismatch', error: 'widget_area_owner_mismatch' };
            // An admitted edit keeps its captured target through page-context changes;
            // reads still belong to the exact binding that requested them.
            const current = admitted && pluginUiWidgetAreaOperationHasOutwardEffectV1(operation) ? isSelectionCurrent : isCurrent;
            const offered = operation.actionId === 'widgets.item.list' && (admitted?.context ?? input.context) === input.context
                ? readHandoff.take(target, handoffBinding, signal) : null;
            const args = buildWidgetAreaActionInputV1(operation, target);
            const caller = admitted?.callerContext;
            const result = await offered ?? (caller?.executeOrdinaryChildAction
                ? await caller.executeOrdinaryChildAction(operation.actionId, args, {
                    serverId: target.serverId, expectedAccountId: target.accountId, signal,
                    execute: (actionId, input, context) => execute(actionId, input, signal, admitted?.context, current, context),
                })
                : await execute(operation.actionId, args, signal, admitted?.context, current, caller));
            if ((!current() || signal?.aborted) && !(result.ok && pluginUiWidgetAreaOperationHasOutwardEffectV1(operation))) return failed();
            // An address can name a deleted view. On a plain Account the read reports any 404 this way, a proxy's too.
            if (!admitted && operation.actionId === 'widgets.item.list' && !result.ok && result.errorCode === 'widget_area_not_found')
                select(widgetAreaLayoutBaseSurface(surface));
            const parsed = PluginUiWidgetAreaResultV1Schema.safeParse(result);
            return parsed.success ? parsed.data : { ok: false, errorCode: 'invalid_widget_area_result', error: 'invalid_widget_area_result' };
        };
        const port: WidgetAreaPort | null = surface && lifetime ? { surface, presets,
            ...(input.authority === undefined ? {} : { accountLifetime: lifetime }), execute: (operation, signal, admitted) => {
                const pending = executeAreaOperation(operation, signal, admitted);
                return pluginUiWidgetAreaOperationHasOutwardEffectV1(operation) ? trackLayoutWrite(pending) : pending;
            } } : null;
        const selectionOwner: WidgetAreaLayoutSelectionOwner | null = surface ? { surface, isCurrent: isSelectionCurrent, providedContext: widgetProvidedContext(input.context),
            read: (target, signal) => {
                const destination = shownView(target);
                const admission = readAdmittedWidgetAreaLayout(destination, input.context, lifetime, presets);
                if (admission) {
                    readHandoff.cancel();
                    return Promise.resolve({ ok: true, result: admission.read });
                }
                return readHandoff.offer(destination, handoffBinding, signal, readSignal =>
                    execute('widgets.item.list', { surface: destination }, readSignal, input.context, isSelectionCurrent));
            },
            select,
        } : null;
        const resetPreset = async (target = surface) => {
            const read = await execute('widgets.item.list', { surface: target });
            const parsed = read.ok ? WidgetSurfaceReadV1Schema.safeParse(read.result) : null;
            return parsed?.success ? execute('widgets.area.layout.reset', { surface: target, expectedRevision: parsed.data.revision ?? null }) : read;
        };
        return { selectionOwner, port,
            // Capture only writes already started on this binding when a copy is requested.
            pendingLayoutWrites: () => layoutWrites.size ? Promise.all(layoutWrites) : null,
            resetPreset: (target?: WidgetSurfaceRefV1) => trackLayoutWrite(resetPreset(target)),
            listLayouts: () => executeLayoutAction('widgets.area.layout.list', { surface }),
            createLayout: (layoutId: string, name: string) => executeLayoutAction('widgets.area.layout.create', { surface, layoutId, name, fromSurface: surface }),
            selectLayout: async (layoutId: string, callerContext?: ActionExecutorContext) => {
                if (!surface || surface.owner.kind !== 'corePage') return failed();
                return executeLayoutAction('widgets.area.layout.select', { surface: { ...surface, owner: { ...surface.owner, layoutId } } }, callerContext);
            },
            executeLayoutAction,
            undoReset: (capture: WidgetAreaPresetUndoV1) => trackLayoutWrite(executeLayoutAction('widgets.area.layout.undo', { capture })) };
    }, [bindingIdentity, inFront, handoffBinding, readHandoff, selectionIdentity, input.area, input.authority, input.context, input.initialLayoutId, input.onSelectLayout, input.pageId, input.preset, input.presets, layoutWrites, lifetime, surface]);
    const currentLayoutAction = React.useRef(binding.executeLayoutAction);
    currentLayoutAction.current = binding.executeLayoutAction;
    // The inventory addresses the base area across selected views. Keep its executor
    // stable while each invocation still uses the latest admitted binding and scope.
    const executeLayoutAction = React.useCallback<typeof binding.executeLayoutAction>(
        (actionId, args, callerContext) => currentLayoutAction.current(actionId, args, callerContext), [input.preset, input.presets]);
    useWidgetAreaLayoutSelectionOwner(binding.selectionOwner);
    return React.useMemo(() => {
        const { selectionOwner: _selectionOwner, ...operations } = binding;
        return { ...operations, executeLayoutAction, surface, context: input.context };
    }, [binding, executeLayoutAction, input.context, surface]);
}
