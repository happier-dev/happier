import type { Tx } from "@/storage/inTx";
import { getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/prisma";
import type { Account } from "@prisma/client";

import type { AutomationListItem } from "./automationTypes";

/**
 * Canonical Event source-definition catalog revision owner. Visible changes to
 * the enabled source projection advance the Account revision so watchers
 * re-adopt through their canonical read.
 */
export async function ensureAutomationEventCatalogStateTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    projectionChanged: boolean;
}>): Promise<{ eventSourceDefinitionsRevision: bigint }> {
    return params.tx.automationEventCatalogState.upsert({
        where: { accountId: params.accountId },
        create: {
            accountId: params.accountId,
            eventSourceDefinitionsRevision: params.projectionChanged ? 1n : 0n,
        },
        update: params.projectionChanged
            ? { eventSourceDefinitionsRevision: { increment: 1n } }
            : {},
    });
}

/** An absent catalog has the same revision as an initialized, empty catalog. */
export async function readAutomationEventCatalogRevisionTx(tx: Tx, accountId: string): Promise<bigint> {
    const catalog = await tx.automationEventCatalogState.findUnique({
        where: { accountId },
        select: { eventSourceDefinitionsRevision: true },
    });
    return catalog?.eventSourceDefinitionsRevision ?? 0n;
}

/** Reads the catalog revision and the Account envelope authority from one snapshot statement. */
export async function readAutomationEventCatalogAccountTx(tx: Tx, accountId: string) {
    const prisma = getActivePrismaRuntime();
    const quote = getDbProviderFromEnv(process.env, "postgres") === "mysql" ? "`" : '"';
    const identifier = (name: string) => prisma.raw(`${quote}${name}${quote}`);
    type CatalogAccount = Pick<Account, "publicKey" | "encryptionMode" | "contentPublicKey" | "contentPublicKeySig">
        & { eventSourceDefinitionsRevision: bigint | null };
    const [account] = await tx.$queryRaw<CatalogAccount[]>(prisma.sql`
        SELECT a.${identifier("publicKey")}, a.${identifier("encryptionMode")},
            a.${identifier("contentPublicKey")}, a.${identifier("contentPublicKeySig")},
            c.${identifier("eventSourceDefinitionsRevision")}
        FROM ${identifier("Account")} a
        LEFT JOIN ${identifier("AutomationEventCatalogState")} c ON c.${identifier("accountId")} = a.id
        WHERE a.id = ${accountId}
    `);
    return account ?? null;
}

/** Apply the source and schedule effects of a locked definition's enablement change. */
export async function applyAutomationEnabledTransitionTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    existing: Pick<AutomationListItem, "id" | "enabled" | "triggers">;
    enabled: boolean;
    now: Date;
    /** Other edits in the same definition mutation changed the Event projection. */
    eventProjectionChanged?: boolean;
}>): Promise<void> {
    const { tx, existing } = params;
    if (!existing.enabled && params.enabled
        && existing.triggers.some(trigger => trigger.kind === "pluginEvent" && trigger.enabled && trigger.deletedAt === null
            && trigger.observationTransport === "durablePush")) {
        await tx.automationTrigger.updateMany({
            where: {
                automationId: existing.id,
                kind: "pluginEvent",
                enabled: true,
                deletedAt: null,
                observationTransport: "durablePush",
            },
            data: { observationStartsAt: params.now },
        });
    }

    const eventProjectionChanged = params.eventProjectionChanged === true
        || (existing.enabled !== params.enabled
            && existing.triggers.some(trigger => trigger.kind === "pluginEvent"));
    if (eventProjectionChanged) {
        await ensureAutomationEventCatalogStateTx({
            tx,
            accountId: params.accountId,
            projectionChanged: eventProjectionChanged,
        });
    }

    if (existing.enabled && !params.enabled
        && existing.triggers.some(trigger => trigger.kind === "schedule" && trigger.deletedAt === null)) {
        await tx.automationTrigger.updateMany({
            where: {
                automationId: existing.id,
                kind: "schedule",
                deletedAt: null,
            },
            data: { nextRunAt: null },
        });
    }
}
