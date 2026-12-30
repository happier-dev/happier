import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import {
    EntityDragItemV1Schema, EntityDropOutcomeV1Schema,
    entityDragKindV1, entityDragScopesEqualV1,
    type EntityDragItemV1, type EntityDragKindV1, type EntityDropAdmissionV1, type EntityDropOutcomeV1,
} from '@happier-dev/protocol/plugins/ui/entityDragDrop';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { isFiniteRect } from './geometry/treeDropCoordinateSpace';
import { ENTITY_DROP_UNCHANGED_CODES } from './entityDropNoChange';
import type {
    EntityDragDropRuntime, EntityDragDropSnapshot, EntityDragSource, EntityDropOccluder, EntityDropTarget,
    EntityDragInput, EntityDragCarry, EntityDropDestination, EntityDragSourceDescription,
} from './entityDragDropTypes';
import type { WindowBounds, WindowPointer } from './treeDragDropTypes';

const IDLE: EntityDragDropSnapshot = Object.freeze({ phase: 'idle', item: null, sourceId: null, targetId: null, destinationKey: null, admission: null, outcome: null });

/** Mounted realm owner; no persistence and no global target materialization. */
export function createEntityDragDropRuntime(options: Readonly<{
    /** Host localization of lifecycle failures; domain refusals already carry their own message. */
    describeReason?: (code: string) => string;
}> = {}): EntityDragDropRuntime {
    const sources = new Map<string, EntityDragSource>();
    const targets = new Map<string, EntityDropTarget>();
    const occluders = new Map<string, EntityDropOccluder>();
    const staticTargetsByKind = new Map<string, Set<EntityDropTarget>>();
    const dynamicTargets = new Set<EntityDropTarget>();
    const targetKindIndex = new Map<EntityDropTarget, readonly string[] | null>();
    const indexTarget = (target: EntityDropTarget) => {
        const descriptor = Object.getOwnPropertyDescriptor(target, 'acceptedKinds');
        if (!descriptor || descriptor.get !== undefined) {
            dynamicTargets.add(target);
            targetKindIndex.set(target, null);
            return;
        }
        const kinds = Array.from(target.acceptedKinds);
        targetKindIndex.set(target, kinds);
        for (let i = 0; i < kinds.length; i += 1) {
            const kind = kinds[i]!;
            let bucket = staticTargetsByKind.get(kind);
            if (!bucket) {
                bucket = new Set();
                staticTargetsByKind.set(kind, bucket);
            }
            bucket.add(target);
        }
    };
    const unindexTarget = (target: EntityDropTarget) => {
        const kinds = targetKindIndex.get(target);
        if (kinds === undefined) return;
        targetKindIndex.delete(target);
        if (kinds === null) {
            dynamicTargets.delete(target);
            return;
        }
        for (let i = 0; i < kinds.length; i += 1) {
            const kind = kinds[i]!;
            const bucket = staticTargetsByKind.get(kind);
            if (!bucket) continue;
            bucket.delete(target);
            if (bucket.size === 0) staticTargetsByKind.delete(kind);
        }
    };
    const listeners = new Set<() => void>();
    const snapshotListeners = new Set<() => void>();
    const phaseListeners = new Set<() => void>();
    const destinationListeners = new Set<() => void>();
    const destinationListenersByKind = new Map<string, Set<() => void>>();
    const sourceListeners = new Map<string, Set<() => void>>();
    const targetListeners = new Map<string, Set<() => void>>();
    const pointerListeners = new Set<() => void>();
    let listenersSnapshot: (() => void)[] | null = null;
    let snapshotListenersSnapshot: (() => void)[] | null = null;
    let phaseListenersSnapshot: (() => void)[] | null = null;
    let destinationListenersSnapshot: (() => void)[] | null = null;
    let pointerListenersSnapshot: (() => void)[] | null = null;
    let snapshot = IDLE;
    let pointer: WindowPointer | null = null;
    type Carry = {
        source: EntityDragSource;
        item: EntityDragItemV1;
        itemKind: EntityDragKindV1;
        /** Read once with the item: offered only to a target that does not accept `item`'s kind. */
        enclosing: Readonly<{ item: EntityDragItemV1; kind: EntityDragKindV1 }> | null;
        input: EntityDragInput;
        selected: EntityDropTarget | null;
        destination: PluginUiJsonValueV1 | null;
        dispatched: boolean;
        releasePromise?: Promise<EntityDropOutcomeV1 | null>;
    };
    let carry: Carry | null = null;
    // The source registration can retire on acknowledgement. Its return feedback lasts only until
    // the existing cancel/new-begin boundary; it grants no dispatch or registration authority.
    let sourceFeedback: Readonly<{ sourceId: string; description: EntityDragSourceDescription | null; bounds: WindowBounds | null }> | null = null;
    // Pointer frames refresh only the source's geometry (its line can scroll under the carry); its
    // identity is read when the carry begins and at release, not once per frame.
    const captureSourceFeedback = (source: EntityDragSource, describe = true) => {
        const bounds = source.getBounds?.() ?? null;
        const retained = !describe && sourceFeedback?.sourceId === source.id;
        const validBounds = bounds && isFiniteRect(bounds) && bounds.width > 0 && bounds.height > 0 ? bounds : null;
        if (retained) {
            const prev = sourceFeedback!.bounds;
            if (!validBounds || (prev && prev.x === validBounds.x && prev.y === validBounds.y
                && prev.width === validBounds.width && prev.height === validBounds.height)) {
                return;
            }
        }
        sourceFeedback = {
            sourceId: source.id,
            description: retained ? sourceFeedback!.description : source.describe?.() ?? null,
            bounds: validBounds ? { ...validBounds } : sourceFeedback?.sourceId === source.id ? sourceFeedback.bounds : null,
        };
    };
    const isRefusedPointerFeedback = () => snapshot.phase === 'settled' && snapshot.outcome?.status === 'refused' && pointer !== null;

    const reason = (code: string) => ({ code, message: options.describeReason?.(code) ?? code });
    const refused = (code: string): EntityDropAdmissionV1 => ({ status: 'refused', reason: reason(code) });
    const notifyKeyed = (map: Map<string, Set<() => void>>, key: string) => {
        const set = map.get(key);
        if (!set || set.size === 0) return;
        if (set.size === 1) {
            for (const fn of set) fn();
            return;
        }
        const list = Array.from(set);
        for (let i = 0; i < list.length; i++) list[i]!();
    };
    const subscribeKeyed = (map: Map<string, Set<() => void>>, key: string, listener: () => void) => {
        let set = map.get(key);
        if (!set) {
            set = new Set();
            map.set(key, set);
        }
        set.add(listener);
        return () => {
            const current = map.get(key);
            if (!current) return;
            current.delete(listener);
            if (current.size === 0) map.delete(key);
        };
    };
    const notify = () => {
        if (listeners.size === 0) return;
        const snapshotList = listenersSnapshot ?? (listenersSnapshot = Array.from(listeners));
        for (let i = 0; i < snapshotList.length; i++) snapshotList[i]!();
    };
    const notifySnapshotListeners = () => {
        if (snapshotListeners.size === 0) return;
        const list = snapshotListenersSnapshot ?? (snapshotListenersSnapshot = Array.from(snapshotListeners));
        for (let i = 0; i < list.length; i++) list[i]!();
    };
    const notifyPhaseListeners = () => {
        if (phaseListeners.size === 0) return;
        const list = phaseListenersSnapshot ?? (phaseListenersSnapshot = Array.from(phaseListeners));
        for (let i = 0; i < list.length; i++) list[i]!();
    };
    const notifyDestinationListeners = (kinds?: readonly string[]) => {
        if (destinationListeners.size > 0) {
            const list = destinationListenersSnapshot ?? (destinationListenersSnapshot = Array.from(destinationListeners));
            for (let i = 0; i < list.length; i++) list[i]!();
        }
        if (destinationListenersByKind.size === 0) return;
        if (kinds === undefined) {
            for (const key of Array.from(destinationListenersByKind.keys())) {
                notifyKeyed(destinationListenersByKind, key);
            }
            return;
        }
        for (let i = 0; i < kinds.length; i++) {
            notifyKeyed(destinationListenersByKind, kinds[i]!);
        }
    };
    const readTargetKinds = (target: EntityDropTarget): readonly string[] | undefined => {
        try { return target.acceptedKinds; } catch { return undefined; }
    };
    const setPointer = (next: WindowPointer | null) => {
        if (pointer?.x === next?.x && pointer?.y === next?.y) return;
        pointer = next;
        if (pointerListeners.size === 0) return;
        const snapshotList = pointerListenersSnapshot ?? (pointerListenersSnapshot = Array.from(pointerListeners));
        for (let i = 0; i < snapshotList.length; i++) snapshotList[i]!();
    };
    const publish = (next: EntityDragDropSnapshot) => {
        // Only semantic feedback changes wake rows/targets. Geometry/pointer frames have a separate channel.
        const sameAdmission = snapshot.admission === next.admission
            || (snapshot.admission !== null && next.admission !== null
                && snapshot.admission.status === next.admission.status
                && sameStrictJsonValue(snapshot.admission, next.admission));
        if (snapshot.phase === next.phase && snapshot.sourceId === next.sourceId
            && snapshot.targetId === next.targetId && snapshot.item === next.item
            && snapshot.destinationKey === next.destinationKey
            && sameAdmission
            && snapshot.outcome === next.outcome) return false;
        const previous = snapshot;
        snapshot = next;
        notifySnapshotListeners();
        if (previous.phase !== next.phase || previous.sourceId !== next.sourceId
            || previous.item !== next.item || previous.outcome !== next.outcome) {
            notifyPhaseListeners();
        }
        if (previous.sourceId !== null) notifyKeyed(sourceListeners, previous.sourceId);
        if (next.sourceId !== null && next.sourceId !== previous.sourceId) notifyKeyed(sourceListeners, next.sourceId);
        if (previous.targetId !== null) notifyKeyed(targetListeners, previous.targetId);
        if (next.targetId !== null && next.targetId !== previous.targetId) notifyKeyed(targetListeners, next.targetId);
        notify();
        return true;
    };
    const cancel = (reason?: string) => {
        // Native dragend follows a delivered drop while the selected target may still be answering.
        if (reason === 'dragend' && (carry?.releasePromise || snapshot.phase === 'settled')) return;
        if (carry?.dispatched || snapshot.phase === 'pending') {
            // A dispatched effect is the effect owner's to settle, so an ordinary cancel (a drag ending after
            // its drop) never rewrites it. Escape and realm teardown are the person or realm retiring the
            // feedback itself: a slow or never-answering owner must not pin the card and the dimmed source.
            if (reason !== 'escape' && reason !== 'realm-unmount') return;
        }
        carry = null;
        sourceFeedback = null;
        setPointer(null);
        publish(IDLE);
    };
    const retireFeedback = () => {
        sourceFeedback = null;
        setPointer(null);
        if (snapshot.phase === 'pending') {
            // Scope retirement hides feedback, not the already-dispatched owner's outcome.
            publish({ ...IDLE, phase: 'pending' });
        } else cancel('retired');
    };
    const parseSourceItem = (source: EntityDragSource, value: unknown): EntityDragItemV1 | null => {
        const parsed = EntityDragItemV1Schema.safeParse(value);
        return parsed.success && entityDragScopesEqualV1(parsed.data.scope, source.scope) ? parsed.data : null;
    };
    const readItem = (source: EntityDragSource): EntityDragItemV1 | null => {
        if (!source.isCurrent()) return null;
        return parseSourceItem(source, source.getItem());
    };
    const readEnclosingItem = (source: EntityDragSource, itemKind: EntityDragKindV1): Carry['enclosing'] => {
        if (!source.getEnclosingItem) return null;
        let enclosing: EntityDragItemV1 | null;
        try { enclosing = parseSourceItem(source, source.getEnclosingItem()); } catch { return null; }
        const kind = enclosing && entityDragKindV1(enclosing);
        return enclosing && kind && kind !== itemKind ? { item: enclosing, kind } : null;
    };
    const startCarry = (source: EntityDragSource, item: EntityDragItemV1, input: EntityDragInput): Carry => {
        const itemKind = entityDragKindV1(item);
        return { source, item, itemKind, enclosing: readEnclosingItem(source, itemKind), input, selected: null, destination: null, dispatched: false };
    };
    const sourceCurrent = (active: Carry) => {
        if (sources.get(active.source.id) !== active.source || !active.source.isCurrent()) return false;
        try {
            // `active.item` already passed `EntityDragItemV1Schema.safeParse` and scope verification at `start()`.
            // If `getItem()` still matches `active.item` structurally, no per-frame Zod re-parse is needed.
            const currentItem = active.source.getItem();
            return currentItem === active.item || sameStrictJsonValue(currentItem, active.item);
        } catch { return false; }
    };
    const targetCurrent = (target: EntityDropTarget) => {
        try { return targets.get(target.id) === target && target.isCurrent?.() !== false; } catch { return false; }
    };
    const accepts = (target: EntityDropTarget, item: EntityDragItemV1) => target.acceptedKinds.includes(entityDragKindV1(item));
    /** The identity this target is offered: the carried item, else the enclosing row when only that is accepted. */
    const itemFor = (active: Carry, target: EntityDropTarget): EntityDragItemV1 | null => {
        const kinds = target.acceptedKinds;
        if (kinds.includes(active.itemKind)) return active.item;
        return active.enclosing && kinds.includes(active.enclosing.kind) ? active.enclosing.item : null;
    };
    const forEachCandidateTarget = (active: Carry, visit: (target: EntityDropTarget) => void) => {
        const primary = staticTargetsByKind.get(active.itemKind);
        if (primary) {
            for (const target of primary) visit(target);
        }
        if (active.enclosing) {
            const enclosing = staticTargetsByKind.get(active.enclosing.kind);
            if (enclosing) {
                for (const target of enclosing) {
                    if (primary?.has(target)) continue;
                    visit(target);
                }
            }
        }
        for (const target of dynamicTargets) visit(target);
    };
    const matchesScope = (target: EntityDropTarget, item: EntityDragItemV1) => target.scopeMode === 'source'
        || entityDragScopesEqualV1(item.scope, target.scope);
    const resolve = (active: Carry, target: EntityDropTarget, hitBounds?: WindowBounds, resolvedItem?: EntityDragItemV1 | null, preverified = false): EntityDropAdmissionV1 => {
        if (!preverified && !targetCurrent(target)) return refused('target-retired');
        const item = resolvedItem ?? itemFor(active, target) ?? active.item;
        if (!matchesScope(target, item)) return refused('scope-mismatch');
        if (!preverified && !accepts(target, item)) return refused('kind-not-accepted');
        try {
            const parent = target.parentId === undefined ? undefined : targets.get(target.parentId);
            return target.resolve({
                item, pointer: active.input === 'pointer' ? pointer : null,
                ...(hitBounds ? { hitBounds } : {}),
                destination: active.destination, input: active.input,
                parentTargetInput: parent && targetCurrent(parent) && matchesScope(parent, item) ? parent.input ?? null : null,
            });
        } catch { return refused('admission-unavailable'); }
    };
    const depth = (target: EntityDropTarget) => {
        let parentId = target.parentId;
        if (!parentId || parentId === target.id) return 0;
        const nextParentId = targets.get(parentId)?.parentId;
        if (!nextParentId || nextParentId === target.id || nextParentId === parentId) return 1;
        const seen = new Set<string>([target.id, parentId]);
        let value = 1;
        parentId = nextParentId;
        while (parentId && !seen.has(parentId)) {
            seen.add(parentId);
            value += 1;
            parentId = targets.get(parentId)?.parentId;
        }
        return value;
    };
    const readTargetLayer = (target: EntityDropTarget): number => {
        try {
            const value = target.getLayer ? target.getLayer() : target.layer;
            return typeof value === 'number' && Number.isFinite(value) ? value : 0;
        } catch { return 0; }
    };
    const readOccluderOrder = (occluder: EntityDropOccluder): number => {
        try {
            const value = occluder.getOrder ? occluder.getOrder() : occluder.order;
            return typeof value === 'number' && Number.isFinite(value) ? value : 0;
        } catch { return 0; }
    };
    const hitTarget = (active: Carry): { target: EntityDropTarget; bounds: WindowBounds; item: EntityDragItemV1 } | null => {
        const currentPointer = pointer;
        if (!currentPointer) return null;
        let topOccluderOrder = -Infinity;
        if (occluders.size > 0) {
            for (const occluder of occluders.values()) {
                try {
                    if (occluder.isCurrent?.() === false) continue;
                    const occluderBounds = occluder.getBounds();
                    if (!occluderBounds || !isFiniteRect(occluderBounds)
                        || occluderBounds.width <= 0 || occluderBounds.height <= 0) continue;
                    if (currentPointer.x < occluderBounds.x || currentPointer.x > occluderBounds.x + occluderBounds.width
                        || currentPointer.y < occluderBounds.y || currentPointer.y > occluderBounds.y + occluderBounds.height) continue;
                    const order = readOccluderOrder(occluder);
                    if (order > topOccluderOrder) topOccluderOrder = order;
                } catch { /* ignore unreadable occluder */ }
            }
        }
        let selected: { target: EntityDropTarget; bounds: WindowBounds; item: EntityDragItemV1 } | null = null;
        let selectedLayer = -Infinity;
        let selectedDepth = -1;
        let selectedArea = Infinity;
        let selectedCapturesKind = false;
        const testCandidate = (target: EntityDropTarget, item: EntityDragItemV1, itemKind: EntityDragKindV1) => {
            const targetLayer = readTargetLayer(target);
            if (targetLayer < topOccluderOrder) return;
            if (selected !== null && targetLayer < selectedLayer) return;
            try {
                if (target.isCurrent?.() === false) return;
            } catch { return; }
            // A target whose geometry cannot be read is not under the pointer; it cannot wedge the carry.
            let inside = false;
            let bounds: WindowBounds | null = null;
            try {
                bounds = target.getBounds();
                inside = !!bounds && isFiniteRect(bounds) && bounds.width > 0 && bounds.height > 0
                    && currentPointer.x >= bounds.x && currentPointer.x <= bounds.x + bounds.width
                    && currentPointer.y >= bounds.y && currentPointer.y <= bounds.y + bounds.height
                    && target.containsPointer?.(currentPointer, bounds) !== false;
            } catch { inside = false; }
            if (!inside || !bounds) return;
            const targetDepth = target.parentId === undefined ? 0 : depth(target);
            const area = bounds.width * bounds.height;
            const capturesKind = target.captureKinds?.includes(itemKind) === true;
            // Higher stacking layer always wins first; within the same layer, a refused inner target
            // or declared kind owner still owns the event. Never fall through to a permissive parent.
            const beatsSelected = selected === null
                || targetLayer > selectedLayer
                || (targetLayer === selectedLayer && (
                    (capturesKind && !selectedCapturesKind)
                    || (capturesKind === selectedCapturesKind
                        && (targetDepth > selectedDepth || (targetDepth === selectedDepth && area < selectedArea)))
                ));
            if (beatsSelected) {
                selected = { target, bounds, item };
                selectedLayer = targetLayer;
                selectedDepth = targetDepth;
                selectedArea = area;
                selectedCapturesKind = capturesKind;
            }
        };
        const primary = staticTargetsByKind.get(active.itemKind);
        if (primary) {
            for (const target of primary) testCandidate(target, active.item, active.itemKind);
        }
        if (active.enclosing) {
            const enclosingBucket = staticTargetsByKind.get(active.enclosing.kind);
            if (enclosingBucket) {
                for (const target of enclosingBucket) {
                    if (primary?.has(target)) continue;
                    testCandidate(target, active.enclosing.item, active.enclosing.kind);
                }
            }
        }
        if (dynamicTargets.size > 0) {
            for (const target of dynamicTargets) {
                let item: EntityDragItemV1 | null = null;
                try { item = itemFor(active, target); } catch { item = null; }
                if (!item) continue;
                testCandidate(target, item, item === active.item ? active.itemKind : active.enclosing!.kind);
            }
        }
        return selected as { target: EntityDropTarget; bounds: WindowBounds; item: EntityDragItemV1 } | null;
    };
    const refresh = (notifyDestinations = false) => {
        const active = carry;
        if (!active || active.dispatched) {
            if (notifyDestinations) notifyDestinationListeners();
            return;
        }
        if (!sourceCurrent(active)) { cancel('source-retired'); return; }
        const hit = active.input === 'pointer' ? hitTarget(active) : null;
        const target = active.input === 'pointer' ? hit?.target ?? null : active.selected;
        if (!hit && target && !targetCurrent(target)) { cancel('target-retired'); return; }
        active.selected = target;
        const resolvedItem = hit ? hit.item : target ? itemFor(active, target) : null;
        const admission = target ? resolve(active, target, hit?.bounds, resolvedItem, hit !== null) : null;
        if (carry !== active) return;
        const destinationKey = target && admission?.status === 'allowed'
            ? target.getDestinationKey ? target.getDestinationKey({ item: resolvedItem ?? active.item,
                pointer: active.input === 'pointer' ? pointer : null, destination: active.destination,
                input: active.input }, admission) : target.id
            : null;
        const nextTargetId = target?.id ?? null;
        const sameCarryingAdmission = snapshot.admission === admission
            || (snapshot.admission !== null && admission !== null
                && snapshot.admission.status === admission.status
                && sameStrictJsonValue(snapshot.admission, admission));
        const published = (snapshot.phase === 'carrying' && snapshot.sourceId === active.source.id
            && snapshot.targetId === nextTargetId && snapshot.item === active.item
            && snapshot.destinationKey === destinationKey && sameCarryingAdmission && snapshot.outcome === null)
            ? false
            : publish({ phase: 'carrying', item: active.item, sourceId: active.source.id,
                targetId: nextTargetId, destinationKey, admission, outcome: null });
        if (notifyDestinations) {
            notifyDestinationListeners();
            if (!published) {
                // A chooser has no selected target yet; current destination admission can still change.
                notify();
            }
        }
    };
    const retireTargetFeedback = () => {
        // A mounted pointer source owns its carry, not the place currently under it.
        // Target mounting/replacement re-selects and revalidates that place; it cannot
        // take the held pointer away. Semantic choices and dispatched feedback keep
        // their existing retirement boundary.
        if (carry?.input === 'pointer' && !carry.dispatched) refresh();
        else retireFeedback();
    };
    const matchingMeasurementTargets = (active: Carry) => {
        if (active.input !== 'pointer') return [];
        const matched: EntityDropTarget[] = [];
        const primary = staticTargetsByKind.get(active.itemKind);
        if (primary) {
            for (const target of primary) {
                if (target.measureBounds && targetCurrent(target) && matchesScope(target, active.item)) matched.push(target);
            }
        }
        if (active.enclosing) {
            const enclosingBucket = staticTargetsByKind.get(active.enclosing.kind);
            if (enclosingBucket) {
                for (const target of enclosingBucket) {
                    if (primary?.has(target)) continue;
                    if (target.measureBounds && targetCurrent(target) && matchesScope(target, active.enclosing.item)) matched.push(target);
                }
            }
        }
        if (dynamicTargets.size > 0) {
            for (const target of dynamicTargets) {
                if (!target.measureBounds || !targetCurrent(target)) continue;
                const item = itemFor(active, target);
                if (item !== null && matchesScope(target, item)) matched.push(target);
            }
        }
        return matched;
    };
    const refreshMeasurements = async () => {
        const active = carry;
        if (!active || active.input !== 'pointer' || active.dispatched || active.releasePromise) return;
        try { await Promise.all(matchingMeasurementTargets(active).map(target => target.measureBounds!(pointer))); }
        catch { if (carry === active) cancel('target-geometry-unavailable'); return; }
        if (carry === active) refresh();
    };
    const move = (next: WindowPointer | null) => {
        if (!carry || carry.dispatched || carry.releasePromise) return;
        carry.input = 'pointer';
        carry.destination = null;
        captureSourceFeedback(carry.source, false);
        setPointer(next && Number.isFinite(next.x) && Number.isFinite(next.y) ? next : null);
        refresh();
    };
    const choose = (targetId: string, destination?: PluginUiJsonValueV1) => {
        if (!carry || carry.dispatched || carry.releasePromise) return;
        if (carry.input === 'pointer') carry.input = 'keyboard';
        carry.selected = targets.get(targetId) ?? null;
        carry.destination = destination ?? null;
        setPointer(null);
        refresh();
    };
    const pendingAdmission = () => snapshot.admission?.status === 'refused'
        ? carry?.selected?.waitForAdmission?.(snapshot.admission) : undefined;
    const finishRelease = async (active: Carry): Promise<EntityDropOutcomeV1 | null> => {
        const releasePreview = active.input === 'pointer' && snapshot.admission?.status === 'allowed' ? snapshot : null;
        const releaseTarget = active.selected;
        captureSourceFeedback(active.source);
        const pending = pendingAdmission();
        if (pending) {
            await pending;
            if (carry !== active) return null;
        }
        const measuredTargets = matchingMeasurementTargets(active);
        if (measuredTargets.length > 0) {
            try { await Promise.all(measuredTargets.map(target => target.measureBounds!(pointer))); }
            catch {
                if (carry !== active) return null;
                const outcome: EntityDropOutcomeV1 = { status: 'refused', reason: reason('target-geometry-unavailable') };
                carry = null;
                publish({ ...snapshot, phase: 'settled', outcome });
                return outcome;
            }
        }
        if (carry !== active) return null;
        captureSourceFeedback(active.source);
        refresh();
        if (carry !== active) return null;
        const target = active.selected;
        const admission = snapshot.admission;
        if (pending && target !== releaseTarget) { cancel('target-retired'); return null; }
        // A retired domain/Account must not retain its old release cue. Geometry loss
        // under a still-current target is different from loss of that target's authority.
        if (!target && releaseTarget?.isCurrent?.() === false) { cancel('target-retired'); return null; }
        // A final remeasurement can remove an allowed release cue. Retain its feedback
        // with an explicit refusal; a drop that never had that cue remains quiet.
        if (releasePreview && (!target || !admission
            || (admission.status === 'refused' && admission.reason.code === 'no-target'))) {
            const outcome: EntityDropOutcomeV1 = { status: 'refused', reason: reason('target-missing') };
            carry = null;
            publish({ ...releasePreview, phase: 'settled', outcome });
            return outcome;
        }
        if (!target || !admission) { cancel(); return null; }
        if (active.input === 'pointer' && target.measureBounds && !measuredTargets.includes(target)) { cancel(); return null; }
        // Resolvers may observe retirement while reading current domain state.
        if (!sourceCurrent(active) || !readItem(active.source) || !targetCurrent(target)) { cancel(); return null; }
        // An uncued empty place is cancellation. Losing an already-admitted release cue above
        // remains an explicit target-missing refusal, including release-time geometry loss.
        if (admission.status === 'refused' && admission.reason.code === 'no-target') { cancel('no-target'); return null; }
        if (admission.status === 'refused') {
            const outcome: EntityDropOutcomeV1 = { status: 'refused', reason: admission.reason };
            carry = null;
            publish({ ...snapshot, phase: 'settled', outcome });
            return outcome;
        }
        // Dispatch is the commitment boundary. From here only the effect owner settles the outcome.
        active.dispatched = true;
        publish({ ...snapshot, phase: 'pending' });
        let outcome: EntityDropOutcomeV1;
        try {
            const parsed = EntityDropOutcomeV1Schema.safeParse(await target.execute(admission.effect, {
                item: itemFor(active, target) ?? active.item, pointer: active.input === 'pointer' ? pointer : null,
                destination: active.destination, input: active.input,
            }));
            outcome = parsed.success ? parsed.data : { status: 'unknown', reason: reason('invalid-effect-outcome') };
        } catch {
            outcome = { status: 'unknown', reason: reason('effect-outcome-unknown') };
        }
        // Escape or realm teardown retired this carry while its owner was still answering: the outcome
        // belongs to the release promise alone and must not repaint over whatever feedback follows.
        if (carry !== active) return outcome;
        if (snapshot.item) captureSourceFeedback(active.source);
        carry = null;
        // The release promise keeps the real outcome, but a retired realm must not
        // display the previous scope's potentially domain-specific reason text.
        publish(snapshot.item ? { ...snapshot, phase: 'settled', outcome } : IDLE);
        return outcome;
    };
    const release = (): Promise<EntityDropOutcomeV1 | null> => {
        const active = carry;
        if (!active || active.dispatched) return Promise.resolve(null);
        if (!active.releasePromise) {
            // Whatever a target or source does while the release reads them, an undispatched carry ends here.
            active.releasePromise = finishRelease(active).catch(() => {
                if (carry === active && !active.dispatched) cancel('release-failed');
                return null;
            });
        }
        return active.releasePromise;
    };
    const start = (sourceId: string, input: EntityDragInput): EntityDragCarry | null => {
        if (snapshot.phase === 'pending') return null;
        cancel();
        const source = sources.get(sourceId);
        const item = source && readItem(source);
        if (!source || !item) return null;
        const active = startCarry(source, item, input);
        carry = active;
        captureSourceFeedback(source);
        publish({ phase: 'carrying', item, sourceId, targetId: null, destinationKey: null, admission: null, outcome: null });
        // A transient object reference fences delayed native callbacks; no durable gesture identity.
        return {
            move: next => { if (carry === active) move(next); },
            choose: (targetId, destination) => { if (carry === active) choose(targetId, destination); },
            release: () => carry === active ? release() : Promise.resolve(null),
            cancel: reason => { if (carry === active) cancel(reason); },
        };
    };
    return {
        registerSource: source => {
            const snapshotBefore = snapshot;
            if (snapshot.sourceId === source.id) retireFeedback();
            sources.set(source.id, source);
            if (snapshot === snapshotBefore) notifyKeyed(sourceListeners, source.id);
            notify();
            return () => {
                if (sources.get(source.id) !== source) return;
                sources.delete(source.id);
                const beforeRetire = snapshot;
                if (snapshot.sourceId === source.id && !isRefusedPointerFeedback()) retireFeedback();
                if (snapshot === beforeRetire) notifyKeyed(sourceListeners, source.id);
                notify();
            };
        },
        describeSource: sourceId => {
            const source = sources.get(sourceId);
            if (source) {
                if (carry && carry.source === source && sourceCurrent(carry)) return source.describe?.() ?? null;
                return readItem(source) ? source.describe?.() ?? null : null;
            }
            return isRefusedPointerFeedback() && sourceFeedback?.sourceId === sourceId ? sourceFeedback.description : null;
        },
        getSourceBounds: sourceId => sourceFeedback?.sourceId === sourceId ? sourceFeedback.bounds : null,
        getTargetClearBounds: targetId => targets.get(targetId)?.getClearBounds?.() ?? null,
        registerTarget: target => {
            const snapshotBefore = snapshot;
            const wasSelected = snapshot.targetId === target.id;
            const previousTarget = targets.get(target.id);
            if (previousTarget) unindexTarget(previousTarget);
            targets.set(target.id, target);
            indexTarget(target);
            if (wasSelected) retireTargetFeedback();
            else refresh();
            if (snapshot === snapshotBefore) notifyKeyed(targetListeners, target.id);
            notifyDestinationListeners(readTargetKinds(target));
            notify();
            return () => {
                if (targets.get(target.id) !== target) return;
                const retiredKinds = readTargetKinds(target);
                targets.delete(target.id);
                unindexTarget(target);
                const beforeRetire = snapshot;
                if (snapshot.targetId === target.id) retireTargetFeedback();
                if (snapshot === beforeRetire) notifyKeyed(targetListeners, target.id);
                notifyDestinationListeners(retiredKinds);
                notify();
            };
        },
        registerOccluder: occluder => {
            occluders.set(occluder.id, occluder);
            if (carry?.input === 'pointer' && !carry.dispatched) refresh();
            return () => {
                if (occluders.get(occluder.id) !== occluder) return;
                occluders.delete(occluder.id);
                if (carry?.input === 'pointer' && !carry.dispatched) refresh();
            };
        },
        begin: (sourceId, input = 'pointer') => start(sourceId, input),
        move, choose, release, hasPendingAdmission: () => pendingAdmission() !== undefined,
        cancel, refresh: () => refresh(true), refreshMeasurements,
        autoscroll: () => {
            refresh();
            if (carry && !carry.dispatched && pointer && snapshot.admission?.status === 'allowed') carry.selected?.autoscroll?.(pointer);
        },
        getDestinations: (sourceId, query) => {
            const source = sources.get(sourceId);
            const item = source && readItem(source);
            if (!source || !item) return [];
            const active = startCarry(source, item, 'chooser');
            const candidates: EntityDropTarget[] = [];
            forEachCandidateTarget(active, target => {
                if ((!query || target.id === query.targetId) && targetCurrent(target) && itemFor(active, target) !== null) candidates.push(target);
            });
            return candidates
                .flatMap((target): EntityDropDestination[] => {
                    const offered = itemFor(active, target)!;
                    if (!target.listDestinations || !matchesScope(target, offered)) {
                        return [{ targetId: target.id, admission: resolve(active, target) }];
                    }
                    return target.listDestinations(offered, query).map(destination => ({
                        ...destination, targetId: target.id,
                        admission: resolve({ ...active, destination: destination.destination }, target),
                    }));
                }).filter(destination => destination.admission.status !== 'refused'
                    || !ENTITY_DROP_UNCHANGED_CODES.has(destination.admission.reason.code));
        },
        perform: async (sourceId, targetId, destination, input = 'chooser') => {
            if (carry) return null;
            const active = start(sourceId, input);
            if (!active) return null;
            active.choose(targetId, destination);
            return active.release();
        },
        getSnapshot: () => snapshot,
        subscribe: listener => {
            listeners.add(listener);
            listenersSnapshot = null;
            return () => { if (listeners.delete(listener)) listenersSnapshot = null; };
        },
        subscribeSource: (sourceId, listener) => subscribeKeyed(sourceListeners, sourceId, listener),
        subscribeTarget: (targetId, listener) => subscribeKeyed(targetListeners, targetId, listener),
        subscribePhase: listener => {
            phaseListeners.add(listener);
            phaseListenersSnapshot = null;
            return () => { if (phaseListeners.delete(listener)) phaseListenersSnapshot = null; };
        },
        subscribeSnapshot: listener => {
            snapshotListeners.add(listener);
            snapshotListenersSnapshot = null;
            return () => { if (snapshotListeners.delete(listener)) snapshotListenersSnapshot = null; };
        },
        subscribeDestinations: (listener, kind) => {
            if (kind !== undefined) return subscribeKeyed(destinationListenersByKind, kind, listener);
            destinationListeners.add(listener);
            destinationListenersSnapshot = null;
            return () => { if (destinationListeners.delete(listener)) destinationListenersSnapshot = null; };
        },
        getPointer: () => pointer,
        getCarryInput: () => carry?.input ?? null,
        subscribePointer: listener => {
            pointerListeners.add(listener);
            pointerListenersSnapshot = null;
            return () => { if (pointerListeners.delete(listener)) pointerListenersSnapshot = null; };
        },
    };
}
