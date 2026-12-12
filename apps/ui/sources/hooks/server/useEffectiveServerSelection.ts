import * as React from 'react';

import { readHomeViewSelectionSettings, subscribeHomeViewSelectionSettings } from '@/hooks/server/useHomeViewSelectionSettings';
import { listServerProfiles, subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';
import { readUsableHomeServerIds, subscribeUsableHomeServerIds } from '@/sync/domains/scope/usableHomeServerIds';
import {
    listServerProfileScopeIds,
    normalizeServerSelectionSettingsForProfileScopeIds,
} from '@/sync/domains/server/selection/serverSelectionProfileScopeIds';
import {
    getActiveServerSnapshot,
    subscribeActiveServer,
} from '@/sync/domains/server/serverRuntime';
import {
    getEffectiveServerSelectionFromRawSettings,
    resolveActiveServerSelectionFromRawSettings,
} from '@/sync/domains/server/selection/serverSelectionResolution';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import type {
    EffectiveServerSelection,
    ResolvedActiveServerSelection,
} from '@/sync/domains/server/selection/serverSelectionTypes';

type ActiveServerSelectionSource = Readonly<{
    activeServerId: string;
    availableServerIds: ReadonlyArray<string>;
    serverProfiles: ReadonlyArray<ReturnType<typeof listServerProfiles>[number]>;
}>;

const emptyActiveServerSelectionSource: ActiveServerSelectionSource = Object.freeze({
    activeServerId: '',
    availableServerIds: Object.freeze([]),
    serverProfiles: Object.freeze([]),
});

let lastActiveServerSelectionSource: ActiveServerSelectionSource | null = null;
let lastActiveServerSelectionSourceKey = '';

function getActiveServerSelectionSourceSnapshot(): ActiveServerSelectionSource {
    let activeServerId = '';
    try {
        activeServerId = getActiveServerSnapshot().serverId;
    } catch {
        activeServerId = '';
    }

    const serverProfiles = listServerProfiles();
    const availableServerIds = listServerProfileScopeIds(serverProfiles);
    const profileKey = serverProfiles
        .map((profile) => `${profile.id}\u0001${profile.serverIdentityId ?? ''}\u0001${(profile.legacyServerIds ?? []).join('\u0002')}`)
        .join('\u0000');
    const key = `${activeServerId}\u0000${availableServerIds.join('\u0000')}\u0000${profileKey}`;
    if (lastActiveServerSelectionSource && lastActiveServerSelectionSourceKey === key) {
        return lastActiveServerSelectionSource;
    }

    if (!activeServerId && availableServerIds.length === 0) {
        lastActiveServerSelectionSource = emptyActiveServerSelectionSource;
        lastActiveServerSelectionSourceKey = key;
        return emptyActiveServerSelectionSource;
    }

    const source: ActiveServerSelectionSource = {
        activeServerId,
        availableServerIds,
        serverProfiles,
    };
    lastActiveServerSelectionSource = source;
    lastActiveServerSelectionSourceKey = key;
    return source;
}

type ServerSelectionSnapshot = Readonly<{
    settings: ReturnType<typeof readHomeViewSelectionSettings>;
    activeServer: ActiveServerSelectionSource;
    usableServerIds: readonly string[] | null;
    effective: EffectiveServerSelection;
    resolved: ResolvedActiveServerSelection;
}>;

let lastServerSelection: ServerSelectionSnapshot | null = null;
let currentSnapshot: ServerSelectionSnapshot | null = null;
let stopUpstream: (() => void) | null = null;
const effectiveListeners = new Set<() => void>();
const resolvedListeners = new Set<() => void>();

/**
 * The effective and resolved Home selection, derived once per change of its inputs (the Home-view
 * selection, the active server and its profiles, the usable Homes) and shared by every reader. A
 * Session screen mounts hundreds of feature decisions that each read this selection; one shared
 * upstream subscription recomputes it once per upstream event and notifies only the readers whose
 * derived projection changed.
 */
function computeEffectiveServerSelectionSnapshot(): ServerSelectionSnapshot {
    const settings = readHomeViewSelectionSettings();
    const activeServer = getActiveServerSelectionSourceSnapshot();
    const usableServerIds = readUsableHomeServerIds();
    const last = lastServerSelection;
    if (last && last.settings === settings && last.activeServer === activeServer && last.usableServerIds === usableServerIds) {
        return last;
    }
    const normalized = normalizeServerSelectionSettingsForProfileScopeIds(settings, activeServer.serverProfiles);
    const inputs = {
        activeServerId: activeServer.activeServerId,
        availableServerIds: activeServer.availableServerIds,
        settings: normalized,
        usableServerIds,
    };
    const effective = retainDeep(last?.effective, getEffectiveServerSelectionFromRawSettings(inputs));
    const resolved = retainDeep(last?.resolved, resolveActiveServerSelectionFromRawSettings(inputs));
    lastServerSelection = {
        settings,
        activeServer,
        usableServerIds,
        effective,
        resolved,
    };
    return lastServerSelection;
}

function readServerSelectionSnapshot(): ServerSelectionSnapshot {
    if (stopUpstream !== null && currentSnapshot !== null) {
        return currentSnapshot;
    }
    return computeEffectiveServerSelectionSnapshot();
}

function handleUpstreamChange(): void {
    const previous = currentSnapshot;
    const next = computeEffectiveServerSelectionSnapshot();
    currentSnapshot = next;
    const effectiveChanged = !previous || previous.effective !== next.effective;
    const resolvedChanged = !previous || previous.resolved !== next.resolved;
    if (effectiveChanged) {
        for (const listener of [...effectiveListeners]) listener();
    }
    if (resolvedChanged) {
        for (const listener of [...resolvedListeners]) listener();
    }
}

function ensureUpstreamSubscription(): void {
    if (stopUpstream !== null) return;
    const stops: Array<() => void> = [];
    try {
        stops.push(subscribeHomeViewSelectionSettings(handleUpstreamChange));
        stops.push(subscribeActiveServer(handleUpstreamChange));
        stops.push(subscribeServerProfiles(handleUpstreamChange));
        stops.push(subscribeUsableHomeServerIds(handleUpstreamChange));
    } catch (error) {
        for (const stop of stops) stop();
        throw error;
    }
    stopUpstream = () => {
        for (const stop of stops) stop();
    };
    currentSnapshot = computeEffectiveServerSelectionSnapshot();
}

function releaseUpstreamSubscriptionIfUnused(): void {
    if (effectiveListeners.size > 0 || resolvedListeners.size > 0) return;
    if (stopUpstream !== null) {
        const stop = stopUpstream;
        stopUpstream = null;
        currentSnapshot = null;
        stop();
    }
}

function subscribeEffectiveServerSelection(listener: () => void): () => void {
    ensureUpstreamSubscription();
    effectiveListeners.add(listener);
    return () => {
        effectiveListeners.delete(listener);
        releaseUpstreamSubscriptionIfUnused();
    };
}

function subscribeResolvedServerSelection(listener: () => void): () => void {
    ensureUpstreamSubscription();
    resolvedListeners.add(listener);
    return () => {
        resolvedListeners.delete(listener);
        releaseUpstreamSubscriptionIfUnused();
    };
}

function readEffectiveServerSelectionSnapshot(): EffectiveServerSelection {
    return readServerSelectionSnapshot().effective;
}

function readResolvedServerSelectionSnapshot(): ResolvedActiveServerSelection {
    return readServerSelectionSnapshot().resolved;
}

export function useResolvedActiveServerSelection(): ResolvedActiveServerSelection {
    return React.useSyncExternalStore(
        subscribeResolvedServerSelection,
        readResolvedServerSelectionSnapshot,
        readResolvedServerSelectionSnapshot,
    );
}

export function useEffectiveServerSelection(): EffectiveServerSelection {
    return React.useSyncExternalStore(
        subscribeEffectiveServerSelection,
        readEffectiveServerSelectionSnapshot,
        readEffectiveServerSelectionSnapshot,
    );
}
