import { buildPluginDomainAccountChangeEntityId } from "@happier-dev/protocol/changes/pluginDomain";

import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { afterTx, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";

/**
 * Publish a domain-scoped webhook change marker for one Account and plugin.
 * The marker carries only the plugin-domain identity; it never carries webhook
 * delivery content or credential material.
 */
export async function markPluginWebhookAccountChangedInTxV1(
    tx: Tx,
    params: Readonly<{ accountId: string; pluginId: string }>,
): ReturnType<typeof markAccountChanged> {
    const hint = { pluginDomain: "webhook" as const, pluginId: params.pluginId };
    return await markAccountChanged(tx, {
        accountId: params.accountId,
        kind: "pluginDomain",
        entityId: buildPluginDomainAccountChangeEntityId(hint),
        hint,
    });
}

/**
 * Canonical batched publisher for webhook plugin-domain Account changes across
 * multiple Accounts/plugins in one transaction. Shares the single Account seq
 * + AccountChange write path for both shared-route updates and retention sweeps.
 */
export async function markPluginWebhookAccountsChangedBatchInTxV1(
    tx: Tx,
    changedPluginsByAccount: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<void> {
    if (changedPluginsByAccount.size === 0) return;

    const entries: Array<{ accountId: string; pluginIds: string[] }> = [];
    let totalChanges = 0;
    for (const accountId of [...changedPluginsByAccount.keys()].sort((left, right) => left.localeCompare(right))) {
        const pluginIds = [...changedPluginsByAccount.get(accountId)!].sort((left, right) => left.localeCompare(right));
        if (pluginIds.length === 0) continue;
        entries.push({ accountId, pluginIds });
        totalChanges += pluginIds.length;
    }
    if (totalChanges === 0) return;

    const supportsBatchAccountChange = typeof (tx as { accountChange?: { deleteMany?: unknown; createMany?: unknown } }).accountChange?.deleteMany === "function"
        && typeof (tx as { accountChange?: { createMany?: unknown } }).accountChange?.createMany === "function"
        && typeof (tx as { account?: { updateMany?: unknown; findMany?: unknown } }).account?.updateMany === "function";

    if (totalChanges === 1 || !supportsBatchAccountChange) {
        for (const { accountId, pluginIds } of entries) {
            for (const pluginId of pluginIds) {
                await markPluginWebhookAccountChangedInTxV1(tx, { accountId, pluginId });
            }
        }
        return;
    }

    const [
        { enqueueAccountChangePublication },
        { eventRouter },
        { buildAccountChangeWakeUpdate },
    ] = await Promise.all([
        import("@/app/changes/markAccountChanged"),
        import("@/app/events/connectionEventRouter"),
        import("@/app/events/eventPayloadBuilders"),
    ]);
    const changedAccountIds = entries.map((entry) => entry.accountId);
    enqueueAccountChangePublication(tx, changedAccountIds, async (transaction) => {
        const changedAt = new Date();
        const accountsByCount = new Map<number, string[]>();
        for (const { accountId, pluginIds } of entries) {
            const count = pluginIds.length;
            let group = accountsByCount.get(count);
            if (!group) {
                group = [];
                accountsByCount.set(count, group);
            }
            group.push(accountId);
        }

        for (const [count, ids] of accountsByCount) {
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 10 })) {
                const updated = await transaction.account.updateMany({
                    where: { id: { in: [...chunk] } },
                    data: { seq: { increment: count } },
                });
                if (updated.count !== chunk.length) {
                    throw new Error("markPluginWebhookAccountsChangedBatchInTxV1: every changed Account must exist");
                }
            }
        }

        const seqByAccountId = new Map<string, number>();
        for (const chunk of portableQueryChunks({ values: changedAccountIds, bindingsPerValue: 1, fixedBindings: 10 })) {
            const rows = await transaction.account.findMany({
                where: { id: { in: [...chunk] } },
                select: { id: true, seq: true },
            });
            for (const row of rows) seqByAccountId.set(row.id, row.seq);
        }

        const identities: Array<{ accountId: string; kind: string; entityId: string }> = [];
        const createRows: Array<{
            accountId: string;
            kind: string;
            entityId: string;
            cursor: number;
            changedAt: Date;
            hint: { pluginDomain: "webhook"; pluginId: string };
        }> = [];
        const wakes: Array<{
            accountId: string;
            fromCursor: number;
            cursor: number;
            entityIds: string[];
            rows: Array<{ cursor: number; kind: "pluginDomain"; entityId: string; changedAt: Date; hint: { pluginDomain: "webhook"; pluginId: string } }>;
        }> = [];

        for (const { accountId, pluginIds } of entries) {
            const finalSeq = seqByAccountId.get(accountId);
            if (finalSeq === undefined) {
                throw new Error("markPluginWebhookAccountsChangedBatchInTxV1: failed to read Account cursor");
            }
            let cursor = finalSeq - pluginIds.length;
            const fromCursor = cursor + 1;
            const entityIds: string[] = [];
            const accountRows: Array<{ cursor: number; kind: "pluginDomain"; entityId: string; changedAt: Date; hint: { pluginDomain: "webhook"; pluginId: string } }> = [];
            for (const pluginId of pluginIds) {
                cursor += 1;
                const hint = { pluginDomain: "webhook" as const, pluginId };
                const entityId = buildPluginDomainAccountChangeEntityId(hint);
                identities.push({ accountId, kind: "pluginDomain", entityId });
                createRows.push({ accountId, kind: "pluginDomain", entityId, cursor, changedAt, hint });
                entityIds.push(entityId);
                accountRows.push({ cursor, kind: "pluginDomain", entityId, changedAt, hint });
            }
            wakes.push({ accountId, fromCursor, cursor, entityIds, rows: accountRows });
        }

        for (const chunk of portableQueryChunks({ values: identities, bindingsPerValue: 3, fixedBindings: 10 })) {
            await transaction.accountChange.deleteMany({ where: { OR: [...chunk] } });
        }
        for (const chunk of portableQueryChunks({ values: createRows, bindingsPerValue: 6, fixedBindings: 10 })) {
            await transaction.accountChange.createMany({ data: [...chunk] });
        }

        afterTx(transaction, () => {
            for (const wake of wakes) {
                eventRouter.emitUpdate({
                    userId: wake.accountId,
                    accountChangeFromCursor: wake.fromCursor,
                    accountChangeRows: wake.rows,
                    payload: buildAccountChangeWakeUpdate(wake.cursor, randomKeyNaked(12), {
                        changeKinds: ["pluginDomain"],
                        entityIds: wake.entityIds,
                    }),
                    recipientFilter: { type: "account-stored-content-v3" },
                });
            }
        });
    });
}

/**
 * Credential custody belongs to a route, which may be shared by more than
 * one Account endpoint. Resolve the bounded affected Accounts in the same
 * transaction instead of giving credential readers a second change owner.
 */
export async function markPluginWebhookRoutesAccountsChangedInTxV1(
    tx: Tx,
    routeIds: readonly string[],
): Promise<void> {
    const uniqueRouteIds = [...new Set(routeIds)];
    if (uniqueRouteIds.length === 0) return;
    const changedPluginsByAccount = new Map<string, Set<string>>();
    for (const ids of portableQueryChunks({ values: uniqueRouteIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const endpoints = await tx.pluginWebhookEndpoint.findMany({
            where: { routeId: { in: [...ids] } },
            select: { accountId: true, pluginId: true },
        });
        for (const endpoint of endpoints) {
            if (endpoint.accountId === null || endpoint.pluginId === null) continue;
            let plugins = changedPluginsByAccount.get(endpoint.accountId);
            if (!plugins) {
                plugins = new Set();
                changedPluginsByAccount.set(endpoint.accountId, plugins);
            }
            plugins.add(endpoint.pluginId);
        }
    }
    await markPluginWebhookAccountsChangedBatchInTxV1(tx, changedPluginsByAccount);
}

export async function markPluginWebhookRouteAccountsChangedInTxV1(
    tx: Tx,
    routeId: string,
): Promise<void> {
    await markPluginWebhookRoutesAccountsChangedInTxV1(tx, [routeId]);
}
