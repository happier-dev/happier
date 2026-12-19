import type {
    PluginCollectionHostReferenceAdapter,
    PluginCollectionHostReferenceResolution,
} from "@/app/plugins/data/collections/hostReferences";
import type { Tx } from "@/storage/inTx";

import {
    resolveQualifiedConnectedAccountHostReferenceInTx,
    resolveQualifiedConnectedAccountHostReferencesInTx,
} from "./credentialRepository";

/**
 * Connected Accounts retain their own opaque row identity and visibility
 * rules. Data receives only the typed availability result and gains neither
 * credential contents nor a Connected Account capability.
 */
export const connectedAccountPluginCollectionHostReferenceAdapter = Object.freeze({
    hostKind: "connectedAccount",
    async resolveInTx({ tx, accountId, targetId }) {
        return await resolveQualifiedConnectedAccountHostReferenceInTx(
            tx,
            { accountId, targetId },
        );
    },
} satisfies PluginCollectionHostReferenceAdapter);

/** Set-oriented companion to `connectedAccountPluginCollectionHostReferenceAdapter.resolveInTx`. */
export async function resolveConnectedAccountHostReferencesInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    targetIds: readonly string[];
}>): Promise<ReadonlyMap<string, PluginCollectionHostReferenceResolution>> {
    return await resolveQualifiedConnectedAccountHostReferencesInTx(
        input.tx,
        { accountId: input.accountId, targetIds: input.targetIds },
    );
}
