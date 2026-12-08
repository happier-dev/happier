import * as React from 'react';

import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { listServerProfiles, resolveServerProfileScopeId, resolveServerProfileScopeIdForIdentifier, subscribeServerProfiles } from '@/sync/domains/server/serverProfiles';

import { resolveServerCredentialAccountScope } from './serverCredentialAccountScope';

/**
 * The saved Homes this device can actually use: those it holds a credential for, read through the
 * one credential owner (`resolveServerCredentialAccountScope` → `bound`). A pre-saved Happier Cloud
 * profile has no credential until the person signs in, so it is not one of them. This is a derived,
 * in-memory projection, never persisted. A credential event refreshes its own Home. A profile
 * insertion or address change also reads its credential, including during credential-first adoption.
 * `null` until the first read settles (callers then treat it as unknown, not as "none").
 */
let snapshot: readonly string[] | null = null;
let started = false;
const listeners = new Set<() => void>();
const entries = new Map<string, { serverUrl: string; bound: boolean | undefined }>();

function sameIds(left: readonly string[] | null, right: readonly string[]): boolean {
    return left !== null && left.length === right.length && left.every((id, index) => id === right[index]);
}

function publish(): void {
    const usable: string[] = [];
    for (const [id, entry] of entries) {
        if (snapshot === null && entry.bound === undefined) return;
        if (entry.bound) usable.push(id);
    }
    usable.sort();
    if (sameIds(snapshot, usable)) return;
    snapshot = usable;
    for (const listener of [...listeners]) listener();
}

async function refreshHome(id: string, serverUrl: string): Promise<void> {
    const previous = entries.get(id);
    const entry = { serverUrl, bound: previous?.serverUrl === serverUrl ? previous.bound : undefined };
    entries.set(id, entry);
    try {
        entry.bound = (await resolveServerCredentialAccountScope(id)).kind === 'bound';
    } catch {
        entry.bound = false;
    }
    if (entries.get(id) === entry) publish();
}

function reconcileProfiles(): void {
    const profiles = new Map<string, string>();
    for (const profile of listServerProfiles()) {
        const id = resolveServerProfileScopeId(profile);
        if (id) profiles.set(id, profile.serverUrl);
    }
    for (const id of entries.keys()) {
        if (!profiles.has(id)) entries.delete(id);
    }
    for (const [id, serverUrl] of profiles) {
        if (entries.get(id)?.serverUrl !== serverUrl) void refreshHome(id, serverUrl);
    }
    void Promise.resolve().then(publish);
}

function ensureStarted(): void {
    if (started) return;
    started = true;
    subscribeHomeCredentialChange(({ serverId }) => {
        const id = resolveServerProfileScopeIdForIdentifier(serverId);
        const entry = entries.get(id);
        if (entry) void refreshHome(id, entry.serverUrl);
    });
    subscribeServerProfiles(reconcileProfiles);
    reconcileProfiles();
}

/** The Homes this device can use, or null while not yet known. */
export function readUsableHomeServerIds(): readonly string[] | null {
    ensureStarted();
    return snapshot;
}

export function subscribeUsableHomeServerIds(listener: () => void): () => void {
    ensureStarted();
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

export function useUsableHomeServerIds(): readonly string[] | null {
    return React.useSyncExternalStore(subscribeUsableHomeServerIds, readUsableHomeServerIds, readUsableHomeServerIds);
}
