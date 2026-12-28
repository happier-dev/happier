import { acquireAccountChangePublicationLocksInTx, markAccountProjectionChanges } from "@/app/changes/markAccountChanged";
import { TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { acquireAccountSessionOwnerMetadataFencesInTx, type AccountAdmissionIntent } from "@/app/encryption/accountSessionOwnerMetadataFence";
import {
    buildHomeGovernanceChangeHintV1,
    HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
    type HomeGovernanceChangeFacetV1,
} from "@happier-dev/protocol/changes";

import { ACTIVE_HOME_OWNER_WHERE } from "./homeCapabilities";

export async function readHomeGovernanceChangeAccountIdsInTx(
    tx: Tx,
    options?: Readonly<{
        excludeAccountIds?: readonly string[];
        audience?: "administrators" | "all_active_accounts" | "owners";
        accountIds?: readonly string[];
    }>,
): Promise<readonly string[]> {
    const excluded = new Set(options?.excludeAccountIds ?? []);
    const roleFilter = options?.audience === "owners"
        ? ACTIVE_HOME_OWNER_WHERE
        : options?.audience === "all_active_accounts"
            ? {}
            : { homeRole: { in: ["owner", "admin"] as ("owner" | "admin")[] } };
    if (!options?.accountIds) {
        const viewers = await tx.account.findMany({
            where: { status: "active", ...roleFilter },
            select: { id: true },
        });
        return viewers.map(viewer => viewer.id).filter(accountId => !excluded.has(accountId));
    }
    const uniqueAccountIds = [...new Set(options.accountIds)];
    if (uniqueAccountIds.length === 0) return [];
    const viewerIds: string[] = [];
    for (const idChunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const viewers = await tx.account.findMany({
            where: { status: "active", ...roleFilter, id: { in: [...idChunk] } },
            select: { id: true },
        });
        for (const viewer of viewers) {
            if (!excluded.has(viewer.id)) viewerIds.push(viewer.id);
        }
    }
    return viewerIds;
}

/** Role and owner mutations admit their complete Home projection before domain work. */
export async function acquireHomeGovernanceAdmissionInTx(
    tx: Tx,
    input: Readonly<{
        accountIds: readonly string[];
        intent: AccountAdmissionIntent;
        audience?: "administrators" | "all_active_accounts";
    }>,
): Promise<void> {
    const accountIds = [...input.accountIds, ...await readHomeGovernanceChangeAccountIdsInTx(tx, { audience: input.audience })];
    await acquireAccountSessionOwnerMetadataFencesInTx(tx, accountIds, input.intent);
    const captured = new Set(accountIds);
    if ((await readHomeGovernanceChangeAccountIdsInTx(tx, { audience: input.audience })).some(accountId => !captured.has(accountId))) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
}

/**
 * Wakes every Account that can currently see Home Administration after a
 * governance mutation.
 *
 * The audience is the active viewers of the affected projection. Home Compute
 * requires owner authority. A demoted or suspended Account still refreshes
 * through the `self` change its lifecycle transition already published.
 *
 * `excludeAccountIds` exists because `markAccountChanged` allocates a cursor by
 * incrementing `Account.seq` once per call. An Account the same transaction has
 * already marked — typically the mutation's target — must not be incremented a
 * second time here, so callers pass the IDs they already published.
 *
 * The audience is the Home's administrator set, which is small by construction;
 * this is a bounded fanout over that set, not a broadcast to every Account.
 */
export async function publishHomeGovernanceChangedInTx(
    tx: Tx,
    options: Readonly<{
        facet: HomeGovernanceChangeFacetV1;
        excludeAccountIds?: readonly string[];
        audience?: "administrators" | "all_active_accounts";
    }>,
): Promise<number> {
    const audience = options.facet === "compute" ? "owners" : options.audience;
    const capturedAccountIds = await readHomeGovernanceChangeAccountIdsInTx(tx, { ...options, audience });
    if (capturedAccountIds.length === 0) return 0;
    // ReadCommitted callers may capture a viewer just before that Account is
    // retired, demoted or erased. Fence the captured audience and recheck its
    // current eligibility before the strict cursor allocator sees these IDs.
    await acquireAccountChangePublicationLocksInTx(tx, capturedAccountIds, { includeSingleAccount: true });
    const viewers = await readHomeGovernanceChangeAccountIdsInTx(tx, { ...options, audience, accountIds: capturedAccountIds });

    return (await markAccountProjectionChanges(tx, "account",
        new Map([[HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1, viewers]]),
        buildHomeGovernanceChangeHintV1(options.facet),
    )).length;
}
