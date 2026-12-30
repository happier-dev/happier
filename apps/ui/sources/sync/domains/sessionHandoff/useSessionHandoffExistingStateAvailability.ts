import * as React from 'react';
import { SessionHandoffCapabilityV3Schema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { storage, useServerScopedMachine } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeCredentialChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { resolveSessionHandoffRuntimeConfig } from './sessionHandoffRuntimeConfig';

type PeerCapabilityCacheEntry = Readonly<{
    serverId: string | null;
    daemonStateVersion: number | null;
    available: boolean;
}>;

const peerCapabilityCache = new Map<string, PeerCapabilityCacheEntry>();
const peerCapabilityInFlight = new Map<string, Promise<boolean | null>>();
let unsubscribeCredentialChange: (() => void) | null = null;

function teardownCredentialChangeSubscriptionIfEmpty(): void {
    if (peerCapabilityCache.size > 0 || !unsubscribeCredentialChange) return;
    unsubscribeCredentialChange();
    unsubscribeCredentialChange = null;
}

function ensureCredentialChangeSubscription(): void {
    if (unsubscribeCredentialChange) return;
    unsubscribeCredentialChange = subscribeHomeCredentialChange((event, { accountLeft }) => {
        if (!accountLeft) return;
        for (const [key, entry] of [...peerCapabilityCache]) {
            if (entry.serverId !== null && !areServerProfileIdentifiersEquivalent(entry.serverId, event.serverId)) continue;
            peerCapabilityCache.delete(key);
        }
        teardownCredentialChangeSubscriptionIfEmpty();
    });
}

const selectMachineDaemonStateVersion = (machine: Machine | null): number | null =>
    machine?.daemonStateVersion ?? null;

function buildPeerKey(accountId: string, serverId: string | null, machineId: string): string {
    return `${accountId}\0${serverId ?? ''}\0${machineId}`;
}

function buildCapabilityKey(peerKey: string, daemonStateVersion: number | null): string {
    return `${peerKey}\0${daemonStateVersion ?? ''}`;
}

function readCachedPeerCapability(peerKey: string, daemonStateVersion: number | null): boolean | undefined {
    const entry = peerCapabilityCache.get(peerKey);
    return entry && entry.daemonStateVersion === daemonStateVersion ? entry.available : undefined;
}

function probeExistingStatePeerCapability(
    serverId: string | null,
    machineId: string,
    peerKey: string,
    daemonStateVersion: number | null,
): Promise<boolean | null> {
    const cached = readCachedPeerCapability(peerKey, daemonStateVersion);
    if (cached !== undefined) return Promise.resolve(cached);

    const inFlightKey = buildCapabilityKey(peerKey, daemonStateVersion);
    const existing = peerCapabilityInFlight.get(inFlightKey);
    if (existing) return existing;

    const request = (async (): Promise<boolean | null> => {
        try {
            const raw = await machineRpcWithServerScope<unknown, Record<string, never>>({
                serverId,
                machineId,
                method: RPC_METHODS.DAEMON_SESSION_HANDOFF_CAPABILITY_V3_GET,
                payload: {},
                timeoutMs: resolveSessionHandoffRuntimeConfig().machineRpcPollTimeoutMs,
            });
            const parsed = SessionHandoffCapabilityV3Schema.safeParse(raw);
            return parsed.success ? parsed.data.existingState : null;
        } catch {
            return null;
        }
    })().then((available) => {
        if (available === null) return null;
        const current = peerCapabilityCache.get(peerKey);
        const supersededByNewerVersion = current !== undefined
            && typeof current.daemonStateVersion === 'number'
            && typeof daemonStateVersion === 'number'
            && current.daemonStateVersion > daemonStateVersion;
        if (!supersededByNewerVersion) {
            peerCapabilityCache.set(peerKey, { serverId, daemonStateVersion, available });
            ensureCredentialChangeSubscription();
        }
        return available;
    }).finally(() => {
        if (peerCapabilityInFlight.get(inFlightKey) === request) {
            peerCapabilityInFlight.delete(inFlightKey);
        }
    });

    peerCapabilityInFlight.set(inFlightKey, request);
    return request;
}

export function resetSessionHandoffExistingStateAvailabilityCacheForTests(): void {
    peerCapabilityCache.clear();
    peerCapabilityInFlight.clear();
    unsubscribeCredentialChange?.();
    unsubscribeCredentialChange = null;
}

function useExistingStatePeerCapability(serverId: string | null, machineId: string | null, otherMachineId: string | null): boolean | null {
    const accountId = storage((state) => state.profile?.id ?? '');
    const daemonStateVersion = useServerScopedMachine(serverId, machineId, selectMachineDaemonStateVersion);
    const peerKey = machineId ? buildPeerKey(accountId, serverId, machineId) : null;
    const capabilityKey = peerKey ? buildCapabilityKey(peerKey, daemonStateVersion) : null;
    const cached = peerKey ? readCachedPeerCapability(peerKey, daemonStateVersion) : undefined;
    const [result, setResult] = React.useState<Readonly<{
        capabilityKey: string;
        available: boolean;
    }> | null>(() => (capabilityKey && cached !== undefined ? { capabilityKey, available: cached } : null));
    React.useEffect(() => {
        if (!machineId || !peerKey || !capabilityKey) {
            setResult(null);
            return;
        }
        const existing = readCachedPeerCapability(peerKey, daemonStateVersion);
        if (existing !== undefined) {
            setResult((prev) => (prev?.capabilityKey === capabilityKey && prev.available === existing
                ? prev
                : { capabilityKey, available: existing }));
            return;
        }
        let cancelled = false;
        void probeExistingStatePeerCapability(serverId, machineId, peerKey, daemonStateVersion).then((available) => {
            if (!cancelled) setResult({ capabilityKey, available: available ?? false });
        });
        return () => { cancelled = true; };
    }, [serverId, machineId, peerKey, capabilityKey, daemonStateVersion, otherMachineId]);
    if (!capabilityKey) return null;
    if (cached !== undefined) return cached;
    return result?.capabilityKey === capabilityKey ? result.available : null;
}

/** A picker-only read. The daemon independently admits both peers before mutation. */
export function useSessionHandoffExistingStateAvailability(input: Readonly<{
    serverId: string | null;
    sourceMachineId: string | null;
    targetMachineId: string | null;
}>): 'checking' | 'available' | 'unavailable' {
    const { serverId, sourceMachineId, targetMachineId } = input;
    const selectedPeer = sourceMachineId && targetMachineId && sourceMachineId !== targetMachineId;
    const source = useExistingStatePeerCapability(serverId, selectedPeer ? sourceMachineId : null, targetMachineId);
    const target = useExistingStatePeerCapability(serverId, selectedPeer ? targetMachineId : null, sourceMachineId);
    if (source === null || target === null) return 'checking';
    return source && target ? 'available' : 'unavailable';
}
