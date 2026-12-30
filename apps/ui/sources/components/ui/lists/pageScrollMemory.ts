import type { DestinationRef } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { sameDestinationRef, type WorkspaceState } from '@/components/appShell/workspace/workspaceState';

const tabs = new Map<string, Map<DestinationRef, number>>();

function address(offsets: ReadonlyMap<DestinationRef, number>, target: DestinationRef): DestinationRef {
    for (const known of offsets.keys()) if (sameDestinationRef(known, target)) return known;
    return target;
}

export function openPageScrollMemory(tabId: string, target: DestinationRef) {
    let offsets = tabs.get(tabId);
    if (!offsets) tabs.set(tabId, offsets = new Map());
    const key = address(offsets, target);
    const tabOffsets = offsets;
    return {
        offset: tabOffsets.get(key),
        // Closing the tab detaches this map even when Back reopens the same tab ID.
        save: (offset: number) => tabOffsets.set(key, offset),
    };
}

export function forgetPageScroll(tabId: string, target: DestinationRef): void {
    // Zero also tells a reused scroll view that this address is a fresh visit.
    const offsets = tabs.get(tabId);
    if (offsets) offsets.set(address(offsets, target), 0);
}

export function forgetClosedTabScroll(before: WorkspaceState, after: WorkspaceState): void {
    if (before.tabs === after.tabs) return;
    for (const tabId of tabs.keys()) {
        if (before.tabs[tabId] && !after.tabs[tabId]) tabs.delete(tabId);
    }
}
