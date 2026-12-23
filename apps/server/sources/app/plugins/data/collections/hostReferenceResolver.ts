import {
    artifactPluginCollectionHostReferenceAdapter,
    resolveArtifactHostReferencesInTx,
} from "@/app/artifacts/artifactHostReference";
import {
    connectedAccountPluginCollectionHostReferenceAdapter,
    resolveConnectedAccountHostReferencesInTx,
} from "@/app/api/routes/connect/qualifiedConnectedAccounts/pluginCollectionHostReferenceAdapter";
import {
    machinePluginCollectionHostReferenceAdapter,
    resolveMachineHostReferencesInTx,
} from "@/app/machines/pluginCollectionHostReferenceAdapter";
import {
    messagePluginCollectionHostReferenceAdapter,
    resolveMessageHostReferencesInTx,
    resolveSessionHostReferenceForAuthenticationInTx,
    resolveSessionHostReferencesForAuthenticationInTx,
    sessionPluginCollectionHostReferenceAdapter,
} from "@/app/session/pluginCollectionHostReferenceAdapter";
import type { SessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication";
import type { Tx } from "@/storage/inTx";

import { accountPluginCollectionHostReferenceAdapter } from "./accountHostReference";
import {
    createPluginCollectionHostReferenceResolver,
    type PluginCollectionHostReferenceKind,
    type PluginCollectionHostReferenceAdapters,
} from "./hostReferences";

/**
 * The server mutation owner resolves host identities in its own transaction.
 * Domain adapters remain the only readers of their public Account-scoped
 * identities; absent domain adapters fail closed in the shared resolver.
 */
export const pluginCollectionHostReferenceResolver = createPluginCollectionHostReferenceResolver({
    account: accountPluginCollectionHostReferenceAdapter,
    machine: machinePluginCollectionHostReferenceAdapter,
    session: sessionPluginCollectionHostReferenceAdapter,
    message: messagePluginCollectionHostReferenceAdapter,
    artifact: artifactPluginCollectionHostReferenceAdapter,
    connectedAccount: connectedAccountPluginCollectionHostReferenceAdapter,
} satisfies PluginCollectionHostReferenceAdapters);

/** Request-bound resolver: only the Session domain varies because its Team access is credential-qualified. */
export async function resolvePluginCollectionHostReferenceForAuthenticationInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    hostKind: PluginCollectionHostReferenceKind;
    targetId: string;
    authentication: SessionAccessAuthentication;
}>) {
    if (input.hostKind === "session") {
        return await resolveSessionHostReferenceForAuthenticationInTx({
            tx: input.tx,
            accountId: input.accountId,
            targetId: input.targetId,
            authentication: input.authentication,
        });
    }
    return await pluginCollectionHostReferenceResolver.resolveInTx(input);
}

/** Batched request-bound resolver across host-reference kinds without Promise.all inside Prisma tx. */
export async function resolvePluginCollectionHostReferencesForAuthenticationInTx(input: Readonly<{
    tx: Tx;
    accountId: string;
    references: readonly Readonly<{
        hostKind: PluginCollectionHostReferenceKind;
        targetId: string;
    }>[];
    authentication: SessionAccessAuthentication;
}>): Promise<ReadonlyMap<string, Awaited<ReturnType<typeof resolvePluginCollectionHostReferenceForAuthenticationInTx>>>> {
    const results = new Map<string, Awaited<ReturnType<typeof resolvePluginCollectionHostReferenceForAuthenticationInTx>>>();
    if (input.references.length === 0) return results;
    const idsByKind = new Map<PluginCollectionHostReferenceKind, Set<string>>();
    for (const ref of input.references) {
        const set = idsByKind.get(ref.hostKind);
        if (set) set.add(ref.targetId);
        else idsByKind.set(ref.hostKind, new Set([ref.targetId]));
    }
    const keyOf = (hostKind: PluginCollectionHostReferenceKind, targetId: string) => `${hostKind}:${targetId}`;
    for (const [hostKind, idSet] of idsByKind) {
        const targetIds = [...idSet];
        if (hostKind === "session") {
            const resolved = await resolveSessionHostReferencesForAuthenticationInTx({
                tx: input.tx,
                accountId: input.accountId,
                targetIds,
                authentication: input.authentication,
            });
            for (const targetId of targetIds) {
                results.set(keyOf(hostKind, targetId), resolved.get(targetId) ?? { status: "unavailable" });
            }
        } else if (hostKind === "message") {
            const resolved = await resolveMessageHostReferencesInTx({
                tx: input.tx,
                accountId: input.accountId,
                targetIds,
            });
            for (const targetId of targetIds) {
                results.set(keyOf(hostKind, targetId), resolved.get(targetId) ?? { status: "unavailable" });
            }
        } else if (hostKind === "artifact") {
            const resolved = await resolveArtifactHostReferencesInTx({
                tx: input.tx,
                accountId: input.accountId,
                targetIds,
            });
            for (const targetId of targetIds) {
                results.set(keyOf(hostKind, targetId), resolved.get(targetId) ?? { status: "unavailable" });
            }
        } else if (hostKind === "machine") {
            const resolved = await resolveMachineHostReferencesInTx({
                tx: input.tx,
                accountId: input.accountId,
                targetIds,
            });
            for (const targetId of targetIds) {
                results.set(keyOf(hostKind, targetId), resolved.get(targetId) ?? { status: "unavailable" });
            }
        } else if (hostKind === "connectedAccount") {
            const resolved = await resolveConnectedAccountHostReferencesInTx({
                tx: input.tx,
                accountId: input.accountId,
                targetIds,
            });
            for (const targetId of targetIds) {
                results.set(keyOf(hostKind, targetId), resolved.get(targetId) ?? { status: "unavailable" });
            }
        } else {
            for (const targetId of targetIds) {
                const resolved = await pluginCollectionHostReferenceResolver.resolveInTx({
                    tx: input.tx,
                    accountId: input.accountId,
                    hostKind,
                    targetId,
                });
                results.set(keyOf(hostKind, targetId), resolved);
            }
        }
    }
    return results;
}
