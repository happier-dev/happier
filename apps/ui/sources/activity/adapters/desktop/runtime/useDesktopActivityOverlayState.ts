import * as React from 'react';

import { isDesktopHost } from '@/utils/platform/desktopHost';
import { retainDeep, retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';

import {
    getDesktopActivityOverlayWindowState,
    listenDesktopActivityOverlayWindowState,
    type DesktopActivityOverlayWindowStatePayload,
} from './desktopActivityOverlayBridge';
import { isDesktopActivityOverlayWindowContext } from './isDesktopActivityOverlayWindowContext';

type Model = DesktopActivityOverlayWindowStatePayload['model'];
type ModelLeaf<K extends string> = K extends keyof Model ? Model[K] : null;
export type DesktopActivityOverlayFields = Readonly<{
    visible: boolean;
    word: Model['collapsed'];
    faces: ModelLeaf<'faces'>;
    attention: ModelLeaf<'attention'>;
    listDetail: Model['expanded'];
    blockingCard: boolean;
    conversation: ModelLeaf<'conversation'>;
    availability: DesktopActivityOverlayWindowStatePayload['availability'];
    policy: DesktopActivityOverlayWindowStatePayload['policy'];
    placementDiagnostics: DesktopActivityOverlayWindowStatePayload['placementDiagnostics'];
    frame: DesktopActivityOverlayWindowStatePayload['frame'];
    screenOrigin: NonNullable<DesktopActivityOverlayWindowStatePayload['frame']>['screenOrigin'];
}>;

export function reconcileDesktopActivityOverlayState(
    previous: DesktopActivityOverlayWindowStatePayload | null,
    next: DesktopActivityOverlayWindowStatePayload,
): DesktopActivityOverlayWindowStatePayload {
    if (!previous) return next;
    const faces = retainDeep(previous.model.faces, {
        ...next.model.faces,
        faces: retainKeyedRows(previous.model.faces.faces, next.model.faces.faces, sessionAddressKey),
    });
    // generatedAt is a builder stamp, not a rendered fact or publication trigger.
    const model = retainDeep(previous.model, { ...next.model, faces, generatedAt: previous.model.generatedAt });
    return retainDeep(previous, { ...next, model: model === previous.model ? model : { ...model, generatedAt: next.model.generatedAt } });
}

function modelLeaf<K extends string>(model: Model, key: K): ModelLeaf<K> {
    return (key in model ? (model as unknown as Record<string, unknown>)[key] : null) as ModelLeaf<K>;
}

function field<K extends keyof DesktopActivityOverlayFields>(state: DesktopActivityOverlayWindowStatePayload | null, key: K): DesktopActivityOverlayFields[K] | null {
    if (!state) return null;
    switch (key) {
        case 'visible': return state.visible as DesktopActivityOverlayFields[K];
        case 'word': return state.model.collapsed as DesktopActivityOverlayFields[K];
        case 'faces': return modelLeaf(state.model, 'faces') as DesktopActivityOverlayFields[K];
        case 'attention': return modelLeaf(state.model, 'attention') as DesktopActivityOverlayFields[K];
        case 'listDetail': return state.model.expanded as DesktopActivityOverlayFields[K];
        case 'blockingCard':
            return (state.model.expanded.cards ?? []).some(
                card => card.kind === 'permission_request' || card.kind === 'user_question',
            ) as DesktopActivityOverlayFields[K];
        case 'conversation': return modelLeaf(state.model, 'conversation') as DesktopActivityOverlayFields[K];
        case 'availability': return state.availability as DesktopActivityOverlayFields[K];
        case 'policy': return state.policy as DesktopActivityOverlayFields[K];
        case 'placementDiagnostics': return state.placementDiagnostics as DesktopActivityOverlayFields[K];
        case 'frame': return state.frame as DesktopActivityOverlayFields[K];
        case 'screenOrigin': return state.frame?.screenOrigin as DesktopActivityOverlayFields[K];
    }
}

let snapshot: DesktopActivityOverlayWindowStatePayload | null = null;
const subscribers = new Map<keyof DesktopActivityOverlayFields | 'all', Set<() => void>>();
let stopObservation: (() => void) | null = null;

function publish(payload: DesktopActivityOverlayWindowStatePayload): void {
    const previous = snapshot;
    const next = reconcileDesktopActivityOverlayState(previous, payload);
    if (next === previous) return;
    snapshot = next;
    for (const [key, listeners] of subscribers) {
        if (key === 'all' || field(previous, key) !== field(next, key)) {
            for (const listener of listeners) listener();
        }
    }
}

function observe(): () => void {
    let disposed = false;
    let unlisten: (() => void) | null = null;
    let stateEventVersion = 0;
    const read = async () => {
        const readEventVersion = stateEventVersion;
        try {
            const payload = await getDesktopActivityOverlayWindowState();
            if (!disposed && payload && readEventVersion === stateEventVersion) publish(payload);
        } catch { /* The host availability owner presents an unavailable role. */ }
    };
    const initialRead = read();
    void listenDesktopActivityOverlayWindowState(payload => {
        if (disposed || !payload || !('model' in payload)) return;
        stateEventVersion += 1;
        publish(payload);
    }).then(async dispose => {
        if (disposed) { dispose(); return; }
        unlisten = dispose;
        await initialRead;
        // Skip the gap catch-up IPC when a live native push already superseded initial state.
        if (!disposed && stateEventVersion === 0) await read();
    }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
}

function subscribe(key: keyof DesktopActivityOverlayFields | 'all', listener: () => void): () => void {
    if (!isDesktopHost() || !isDesktopActivityOverlayWindowContext()) return () => {};
    let listeners = subscribers.get(key);
    if (!listeners) { listeners = new Set(); subscribers.set(key, listeners); }
    listeners.add(listener);
    if (!stopObservation) stopObservation = observe();
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) subscribers.delete(key);
        if (subscribers.size === 0) {
            stopObservation?.();
            stopObservation = null;
            snapshot = null;
        }
    };
}

const subscribeAll = (listener: () => void) => subscribe('all', listener);
const readSnapshot = () => snapshot;
const emptySnapshot = () => null;
const falseSnapshot = () => false;

const fieldSubscribers = new Map<keyof DesktopActivityOverlayFields, (listener: () => void) => () => void>();
const fieldReaders = new Map<keyof DesktopActivityOverlayFields, () => DesktopActivityOverlayFields[keyof DesktopActivityOverlayFields] | null>();
const fieldPresentReaders = new Map<keyof DesktopActivityOverlayFields, () => boolean>();

function getFieldSubscriber(key: keyof DesktopActivityOverlayFields) {
    let fn = fieldSubscribers.get(key);
    if (!fn) {
        fn = (listener: () => void) => subscribe(key, listener);
        fieldSubscribers.set(key, fn);
    }
    return fn;
}

function getFieldReader<K extends keyof DesktopActivityOverlayFields>(key: K): () => DesktopActivityOverlayFields[K] | null {
    let fn = fieldReaders.get(key);
    if (!fn) {
        fn = () => field(snapshot, key);
        fieldReaders.set(key, fn);
    }
    return fn as () => DesktopActivityOverlayFields[K] | null;
}

function getFieldPresentReader(key: keyof DesktopActivityOverlayFields): () => boolean {
    let fn = fieldPresentReaders.get(key);
    if (!fn) {
        fn = () => field(snapshot, key) != null;
        fieldPresentReaders.set(key, fn);
    }
    return fn;
}

export function useDesktopActivityOverlayState(): DesktopActivityOverlayWindowStatePayload | null {
    return React.useSyncExternalStore(subscribeAll, readSnapshot, emptySnapshot);
}

export function useDesktopActivityOverlayField<K extends keyof DesktopActivityOverlayFields>(key: K): DesktopActivityOverlayFields[K] | null {
    return React.useSyncExternalStore(getFieldSubscriber(key), getFieldReader(key), emptySnapshot);
}

/**
 * Whether a field is present, for an owner that only decides layout from it (the island shows the pinned
 * panel's leaf); the leaf subscribes to the field's content itself, so its changes never render that owner.
 */
export function useDesktopActivityOverlayFieldPresent(key: keyof DesktopActivityOverlayFields): boolean {
    return React.useSyncExternalStore(getFieldSubscriber(key), getFieldPresentReader(key), falseSnapshot);
}
