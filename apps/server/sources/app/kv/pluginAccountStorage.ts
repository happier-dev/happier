import { assertPluginAccountStorageEnvelopeForModeV1, PLUGIN_ACCOUNT_STORAGE_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1, PluginAccountStorageEnvelopeV1Schema, type PluginAccountStorageEnvelopeV1 } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';

import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { inReadSnapshot, inTx, type Tx } from "@/storage/inTx";

import { buildPluginAccountStoragePhysicalKey } from "./accountScopedKv";
import {
    mutateReservedAccountScopedKvRowInTx,
    readReservedAccountScopedKvRowInSnapshot,
    readReservedAccountScopedKvRowMutationConflict,
    type ReservedAccountScopedKvRowDomain,
    type ReservedAccountScopedKvRowMutationResult,
    type ReservedAccountScopedKvRowMutationInTxResult,
    type ReservedAccountScopedKvRowReadResult,
} from "./reservedAccountScopedKvRow";

export type PluginAccountStorageReadResult =
    ReservedAccountScopedKvRowReadResult<PluginAccountStorageEnvelopeV1>;

export type PluginAccountStorageMutation = Readonly<{
    accountId: string;
    pluginId: string;
    /** `absent` names a never-created row; a tombstone needs its revision. */
    expectedRevision: number | "absent";
    /** `null` creates a versioned tombstone without returning old content. */
    envelope: PluginAccountStorageEnvelopeV1 | null;
}>;

export type PluginAccountStorageMutationResult = ReservedAccountScopedKvRowMutationResult;

/**
 * Account KV's own semantics: its envelope grammar and the Account-mode rule
 * for that grammar. Account existence, encryption currentness, the transition
 * fence, revision compare-and-set, and stored-row re-validation belong to the
 * reserved Account-scoped row owner and are not restated here.
 */
function parsePluginAccountStorageEnvelope(value: unknown): PluginAccountStorageEnvelopeV1 | null {
    const parsed = PluginAccountStorageEnvelopeV1Schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

export const pluginAccountStorageDomain: ReservedAccountScopedKvRowDomain<PluginAccountStorageEnvelopeV1> =
    Object.freeze({
        label: "Plugin Account KV",
        // Account KV publishes one envelope grammar: its ciphertext bound is
        // part of the stored shape, so reads and candidates share it.
        parseStoredEnvelope: parsePluginAccountStorageEnvelope,
        parseCandidateEnvelope: parsePluginAccountStorageEnvelope,
        assertEnvelopeForMode: (envelope, mode) => {
            assertPluginAccountStorageEnvelopeForModeV1(envelope, mode);
        },
        readAccountScopedCiphertext: envelope => envelope.t === "encrypted"
            ? { kind: PLUGIN_ACCOUNT_STORAGE_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1, ciphertext: envelope.c }
            : null,
    });

/**
 * The one server owner for a plugin's Account-KV row. It intentionally moves
 * whole opaque envelopes only; logical-key transactions stay in the bound host
 * adapter, so E2EE never introduces server-visible logical data or a second
 * per-key persistence owner.
 */
export async function readPluginAccountStorageInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; pluginId: string }>,
): Promise<PluginAccountStorageReadResult> {
    return await readReservedAccountScopedKvRowInSnapshot(tx, {
        accountId: input.accountId,
        physicalKey: buildPluginAccountStoragePhysicalKey(input.pluginId),
        domain: pluginAccountStorageDomain,
    });
}

export async function readPluginAccountStorage(
    input: Readonly<{ accountId: string; pluginId: string }>,
): Promise<PluginAccountStorageReadResult> {
    return await inReadSnapshot(tx => readPluginAccountStorageInTx(tx, input), { singleStatementRead: true });
}

export function markPluginAccountStorageChanged(tx: Tx, accountId: string, pluginId: string) {
    const hint = {
        pluginDomain: "dataKv" as const,
        pluginId,
        full: true as const,
    };
    return markAccountChanged(tx, {
        accountId,
        kind: "pluginDomain",
        entityId: buildPluginDomainAccountChangeEntityId(hint),
        hint,
    });
}

export async function mutatePluginAccountStorageInTx(
    tx: Tx,
    input: PluginAccountStorageMutation,
): Promise<ReservedAccountScopedKvRowMutationInTxResult> {
    return await mutateReservedAccountScopedKvRowInTx(tx, {
        accountId: input.accountId,
        physicalKey: buildPluginAccountStoragePhysicalKey(input.pluginId),
        expectedRevision: input.expectedRevision,
        envelope: input.envelope,
        domain: pluginAccountStorageDomain,
        markChanged: ({ tx: changeTx }) => markPluginAccountStorageChanged(changeTx, input.accountId, input.pluginId),
    });
}

export async function mutatePluginAccountStorage(
    input: PluginAccountStorageMutation,
): Promise<PluginAccountStorageMutationResult> {
    try {
        return await inTx(async (tx) => await mutatePluginAccountStorageInTx(tx, input));
    } catch (error) {
        const conflict = await readReservedAccountScopedKvRowMutationConflict(error);
        if (conflict) return conflict;
        throw error;
    }
}
