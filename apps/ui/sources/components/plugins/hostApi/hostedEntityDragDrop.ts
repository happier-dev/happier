import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    PluginUiReadEntityDragItemRequestV1Schema,
    PluginUiUpdateEntityDragDropRequestV1Schema,
    PluginUiWatchEntityDragDropRequestV1Schema,
    type EntityDragItemV1,
    type EntityDropOutcomeV1,
    type PluginUiEntityDropDestinationV1,
    type PluginUiJsonValueV1,
} from '@happier-dev/protocol/plugins/ui';
import { entityHostedPointerToWindow, entityHostedRectToWindow } from '@/components/ui/treeDragDrop/geometry/entityDragCoordinateSpace';
import type { WindowBounds } from '@/components/ui/treeDragDrop/treeDragDropTypes';
import type { EntityDragCarry, EntityDropDestination } from '@/components/ui/treeDragDrop/entityDragDropTypes';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import type { PluginEntityDragDropBinding, PluginEntityDragSourceMount, PluginEntityDropTargetMount } from '../surfaces/entityDragDrop/pluginEntityDragDropBinding';
import { createPluginSurfaceHostApiError, type PluginSurfaceHostApiHandlers } from '../surfaces/createPluginSurfaceHostApi';

/** What a hosted page may read of a place. The App's own mark stays here, and the place's name becomes its group. */
const hostedDestination = ({ targetId, destination, label, group, place, admission }: EntityDropDestination): PluginUiEntityDropDestinationV1 => {
    const heading = group ?? place;
    return { targetId, admission, ...(destination !== undefined ? { destination } : {}), ...(label !== undefined ? { label } : {}),
        ...(heading ? { group: heading } : {}) };
};

/** Host-owned retirement handles and local coordinates; target selection belongs only to E01. */
export function createHostedEntityDragDropHandlers(input: Readonly<{
    binding: PluginEntityDragDropBinding;
    isCurrent: () => boolean;
    readSessionItem: () => EntityDragItemV1 | null;
    mentionInComposer?: (sourceId: string, signal: AbortSignal) => Promise<EntityDropOutcomeV1 | null>;
}>): Readonly<{ handlers: PluginSurfaceHostApiHandlers; dispose: () => void }> {
    const mounts = new Map<string, Readonly<{ id: string; dispose: () => void; source?: PluginEntityDragSourceMount; sourceKind?: import('@happier-dev/protocol/plugins/ui').EntityDragKindV1; target?: PluginEntityDropTargetMount; layout?: { bounds: WindowBounds; viewport: { width: number; height: number } } }>>();
    let frameBounds: WindowBounds | null = null;
    let readFrameBounds: (() => Promise<WindowBounds | null>) | undefined;
    let carry: EntityDragCarry | null = null;
    let disposed = false;
    let pendingCommands: Promise<void> = Promise.resolve();
    const operations = new Set<Readonly<{ command: 'mount' | 'begin' | 'pointer'; mountId?: string; cancellation: AbortController }>>();
    const current = () => !disposed && input.isCurrent();
    const measure = async () => { frameBounds = await readFrameBounds?.() ?? null; };
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        for (const operation of operations) operation.cancellation.abort();
        carry?.cancel('hosted-surface-retired');
        carry = null;
        for (const mount of mounts.values()) mount.dispose();
        mounts.clear();
    };
    return {
        dispose,
        handlers: {
            watchEntityDragDrop: (request, options) => {
                if (!current() || !options?.entityDragDropSubscription) return createPluginSurfaceHostApiError('unavailable');
                const record = request.payload && typeof request.payload === 'object' && !Array.isArray(request.payload) ? request.payload : {};
                const payload = { ...record };
                Reflect.deleteProperty(payload, 'subscriptionId');
                const parsed = PluginUiWatchEntityDragDropRequestV1Schema.safeParse(payload);
                if (!parsed.success) return createPluginSurfaceHostApiError('invalid_payload');
                const mounted = mounts.get(parsed.data.mountId);
                const owner = mounted?.source ?? mounted?.target;
                if (!owner?.isCurrent()) return createPluginSurfaceHostApiError('unavailable');
                let lastPublished: PluginUiJsonValueV1 | null = null;
                const publish = () => {
                    const valid = current() && owner.isCurrent();
                    const snapshot = input.binding.runtime.getSnapshot();
                    const own = valid && (mounted?.source ? snapshot.sourceId === owner.id : snapshot.targetId === owner.id);
                    const nextState = {
                        current: valid,
                        phase: own ? snapshot.phase : 'idle' as const,
                        admission: own ? snapshot.admission : null,
                        outcome: own ? snapshot.outcome : null,
                        destinations: valid && mounted?.source ? input.binding.runtime.getDestinations(owner.id).map(hostedDestination) : [],
                    };
                    if (lastPublished !== null && sameStrictJsonValue(lastPublished, nextState)) return;
                    lastPublished = nextState;
                    options.entityDragDropSubscription?.publish(nextState);
                };
                const runtime = input.binding.runtime;
                const unsubscribe = mounted?.target && runtime.subscribeTarget
                    ? runtime.subscribeTarget(owner.id, publish)
                    : mounted?.source && runtime.subscribeSource && runtime.subscribeDestinations
                        ? (() => {
                            const stopSource = runtime.subscribeSource!(owner.id, publish);
                            const stopDestinations = runtime.subscribeDestinations!(publish, mounted.sourceKind);
                            return () => { stopSource(); stopDestinations(); };
                        })()
                        : runtime.subscribe(publish);
                options.entityDragDropSubscription.retain(unsubscribe);
                publish();
                return {};
            },
            readEntityDragItem: request => {
                if (!current()) return createPluginSurfaceHostApiError('unavailable');
                if (!PluginUiReadEntityDragItemRequestV1Schema.safeParse(request.payload).success) return createPluginSurfaceHostApiError('invalid_payload');
                return input.readSessionItem();
            },
            updateEntityDragDrop: (request, options): PluginUiJsonValueV1 | Promise<PluginUiJsonValueV1> => {
                if (!current()) return createPluginSurfaceHostApiError('unavailable');
                const immediate = PluginUiUpdateEntityDragDropRequestV1Schema.safeParse(request.payload);
                if (!immediate.success) return createPluginSurfaceHostApiError('invalid_payload');
                const command = immediate.data;
                // Explicit cancellation/retirement interrupts a release still measuring. A normal
                // browser dragend follows its already-delivered drop and waits for that settlement.
                if (immediate.success && immediate.data.kind === 'cancel' && immediate.data.reason !== 'gesture-end') {
                    const source = command.kind === 'cancel' && command.mountId ? mounts.get(command.mountId)?.source : undefined;
                    const scoped = command.kind === 'cancel' && command.mountId !== undefined;
                    for (const operation of operations) if (operation.command !== 'mount' && (!scoped || operation.mountId === command.mountId)) operation.cancellation.abort();
                    if (scoped && (!source?.isCurrent() || input.binding.runtime.getSnapshot().sourceId !== source.id)) return { accepted: false };
                    // The iframe's Escape does not bubble to the realm listener. Retire
                    // its feedback through the runtime's explicit-user cancellation path.
                    carry?.cancel('escape');
                    carry = null;
                    input.binding.runtime.cancel('escape');
                    // The issued effect settles on its original promise. A new gesture
                    // must not wait behind that retired gesture's command tail.
                    pendingCommands = Promise.resolve();
                    return { accepted: current() };
                }
                if (immediate.success && immediate.data.kind === 'unmount') {
                    for (const operation of operations) if (operation.mountId === immediate.data.mountId) operation.cancellation.abort();
                    mounts.get(immediate.data.mountId)?.dispose();
                    mounts.delete(immediate.data.mountId);
                    return { accepted: current() };
                }
                const operation = { command: (immediate.data.kind === 'mountSource' || immediate.data.kind === 'mountTarget' || immediate.data.kind === 'layout') ? 'mount' as const : immediate.data.kind === 'begin' ? 'begin' as const : 'pointer' as const,
                    ...(immediate.success && 'mountId' in immediate.data ? { mountId: immediate.data.mountId } : {}), cancellation: new AbortController() };
                operations.add(operation);
                const cancellation = mergeAbortSignals([operation.cancellation.signal, options?.signal]);
                let releaseDemand: (() => void) | undefined;
                let demandMounted = false;
                const result = pendingCommands.then(async (): Promise<PluginUiJsonValueV1> => {
                if (!current()) return createPluginSurfaceHostApiError('unavailable');
                if (operation.cancellation.signal.aborted || options?.signal?.aborted) return { accepted: false };
                if (command.kind === 'cancel') {
                    const source = command.mountId ? mounts.get(command.mountId)?.source : undefined;
                    if (command.mountId && (!source?.isCurrent() || input.binding.runtime.getSnapshot().sourceId !== source.id)) return { accepted: false };
                    carry?.cancel('hosted-pointer-cancel');
                    carry = null;
                    return { accepted: true };
                }
                if (command.kind === 'unmount') {
                    mounts.get(command.mountId)?.dispose();
                    mounts.delete(command.mountId);
                    return { accepted: true };
                }
                if (command.kind === 'mountSource') {
                    releaseDemand = input.binding.demandSource(command.sourceId);
                    if (!await input.binding.waitForSourceRegistration(command.sourceId, cancellation.signal)) return { accepted: false };
                    mounts.get(command.mountId)?.dispose();
                    mounts.delete(command.mountId);
                    const source = input.binding.mountSource(command);
                    if (!source) return { accepted: false };
                    const sourceKind = `plugin:${request.surface.pluginId}/${command.sourceId}` as import('@happier-dev/protocol/plugins/ui').EntityDragKindV1;
                    mounts.set(command.mountId, { id: source.id, dispose: () => { source.dispose(); releaseDemand?.(); }, source, sourceKind });
                    demandMounted = true;
                    return { accepted: true };
                }
                if (command.kind === 'destinations') {
                    const source = mounts.get(command.mountId)?.source;
                    if (!source?.isCurrent()) return { accepted: false };
                    const description = input.binding.runtime.describeSource(source.id);
                    return { accepted: true, destinations: input.binding.runtime.getDestinations(source.id).map(hostedDestination), description: description ? {
                        title: description.title,
                        ...(description.subtitle !== undefined ? { subtitle: description.subtitle } : {}),
                    } : null };
                }
                if (command.kind === 'mentionInComposer') {
                    const source = mounts.get(command.mountId)?.source;
                    if (!source?.isCurrent() || !input.mentionInComposer) return { accepted: false };
                    const outcome = await input.mentionInComposer(source.id, cancellation.signal);
                    return { accepted: true, outcome };
                }
                if (command.kind === 'choose') {
                    const source = mounts.get(command.mountId)?.source;
                    if (!carry || !source?.isCurrent() || input.binding.runtime.getSnapshot().sourceId !== source.id) return { accepted: false };
                    carry.choose(command.targetId, command.destination);
                    return { accepted: input.binding.runtime.getSnapshot().phase === 'carrying' };
                }
                if (command.kind === 'commit') {
                    const source = mounts.get(command.mountId)?.source;
                    if (!carry || !source?.isCurrent() || input.binding.runtime.getSnapshot().sourceId !== source.id) return { accepted: false };
                    const active = carry;
                    const outcome = await active.release();
                    if (carry === active) carry = null;
                    return { accepted: outcome !== null, outcome };
                }
                if (command.kind === 'perform') {
                    const source = mounts.get(command.mountId)?.source;
                    if (!source?.isCurrent()) return { accepted: false };
                    const outcome = await input.binding.runtime.perform(source.id, command.targetId, command.destination);
                    return { accepted: outcome !== null, outcome };
                }
                if (command.kind === 'begin' && command.input === 'keyboard') {
                    carry = mounts.get(command.mountId)?.source?.begin('keyboard') ?? null;
                    return { accepted: carry !== null };
                }
                readFrameBounds = options?.getHostedFrameBounds ?? readFrameBounds;
                if (!readFrameBounds) return createPluginSurfaceHostApiError('unavailable', ['hosted-drag-measurement-unavailable']);
                if (command.kind === 'mountTarget') {
                    releaseDemand = input.binding.demandTarget(command.targetId);
                    if (!await input.binding.waitForTargetRegistration(command.targetId, cancellation.signal)) return { accepted: false };
                    mounts.get(command.mountId)?.dispose();
                    mounts.delete(command.mountId);
                    await measure();
                    if (!current() || operation.cancellation.signal.aborted || options?.signal?.aborted) return { accepted: false };
                    const layout = { bounds: command.bounds, viewport: command.viewport };
                    const target = input.binding.mountTarget({ ...command, parentId: command.parentId ? input.binding.runtimeMountId(command.parentId) : undefined, refreshBounds: measure,
                        getBounds: () => {
                            if (!frameBounds) return null;
                            const viewport = { bounds: frameBounds, localWidth: layout.viewport.width, localHeight: layout.viewport.height };
                            return entityHostedRectToWindow(layout.bounds, viewport);
                        } });
                    if (!target) return { accepted: false };
                    mounts.set(command.mountId, { id: target.id, dispose: () => { target.dispose(); releaseDemand?.(); }, target, layout });
                    demandMounted = true;
                    return { accepted: true };
                }
                if (command.kind === 'layout') {
                    const layout = mounts.get(command.mountId)?.layout;
                    if (!layout) return { accepted: false };
                    layout.bounds = command.bounds;
                    layout.viewport = command.viewport;
                    await measure();
                    if (!current() || operation.cancellation.signal.aborted || options?.signal?.aborted) return { accepted: false };
                    input.binding.runtime.refresh();
                    return { accepted: true };
                }
                const existingCarry = carry;
                const sourceIdBeforeMeasure = input.binding.runtime.getSnapshot().sourceId;
                if (command.kind !== 'move' || frameBounds === null) {
                    await measure();
                }
                if (!current() || operation.cancellation.signal.aborted || options?.signal?.aborted) return { accepted: false };
                const pointer = frameBounds ? entityHostedPointerToWindow(command.pointer, {
                    bounds: frameBounds, localWidth: command.viewport.width, localHeight: command.viewport.height,
                }) : null;
                if (!pointer) return { accepted: false };
                if (command.kind === 'begin') {
                    carry = mounts.get(command.mountId)?.source?.begin() ?? null;
                    carry?.move(pointer);
                    return { accepted: carry !== null };
                }
                if (carry !== existingCarry || input.binding.runtime.getSnapshot().sourceId !== sourceIdBeforeMeasure) return { accepted: false };
                if (command.kind === 'move') {
                    if (carry) carry.move(pointer);
                    else input.binding.runtime.move(pointer);
                    return { accepted: input.binding.runtime.getSnapshot().phase === 'carrying' };
                }
                if (carry) carry.move(pointer);
                else input.binding.runtime.move(pointer);
                const active = carry;
                const outcome = active ? await active.release() : await input.binding.runtime.release();
                if (carry === active) carry = null;
                return { accepted: outcome !== null, outcome };
                });
                void result.finally(() => { if (!demandMounted) releaseDemand?.(); }).catch(() => {});
                pendingCommands = result.then(() => { operations.delete(operation); cancellation.dispose(); }, () => { operations.delete(operation); cancellation.dispose(); });
                return result;
            },
        },
    };
}
