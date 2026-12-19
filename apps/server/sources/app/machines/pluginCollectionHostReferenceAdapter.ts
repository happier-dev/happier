import type {
    PluginCollectionHostReferenceAdapter,
    PluginCollectionHostReferenceResolution,
} from "@/app/plugins/data/collections/hostReferences";
import type { Tx } from "@/storage/inTx";

import {
    readMachineAvailabilityStateInTx,
    readMachineAvailabilityStatesInTx,
    type MachineAvailabilityState,
} from "./machineStateGuards";

const AVAILABLE = Object.freeze({ status: "available" as const });
const TOMBSTONE = Object.freeze({ status: "tombstone" as const });
const UNAVAILABLE = Object.freeze({ status: "unavailable" as const });

function mapMachineAvailabilityState(state: MachineAvailabilityState): PluginCollectionHostReferenceResolution {
    if (state === "available") return AVAILABLE;
    if (state === "revoked" || state === "replaced") return TOMBSTONE;
    return UNAVAILABLE;
}

/**
 * Machine-owned Account identity/availability adapter for Data host relations.
 * It exposes no Machine mutation authority and deliberately hides replacement ids.
 */
export const machinePluginCollectionHostReferenceAdapter = Object.freeze({
    hostKind: "machine",
    async resolveInTx(input) {
        const state = await readMachineAvailabilityStateInTx({
            tx: input.tx,
            accountId: input.accountId,
            machineId: input.targetId,
        });
        return mapMachineAvailabilityState(state);
    },
} satisfies PluginCollectionHostReferenceAdapter);

/** Set-oriented companion to `machinePluginCollectionHostReferenceAdapter.resolveInTx`. */
export async function resolveMachineHostReferencesInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    targetIds: readonly string[];
}>): Promise<ReadonlyMap<string, PluginCollectionHostReferenceResolution>> {
    const states = await readMachineAvailabilityStatesInTx({
        tx: input.tx,
        accountId: input.accountId,
        machineIds: input.targetIds,
    });
    const results = new Map<string, PluginCollectionHostReferenceResolution>();
    for (const [id, state] of states) {
        results.set(id, mapMachineAvailabilityState(state));
    }
    return results;
}
