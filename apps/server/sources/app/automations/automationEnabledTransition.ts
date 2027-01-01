import { readAutomationEventFilterPolicyV1 } from '@happier-dev/protocol/automations/event';
import { homeViewCheckStartsSubjectKind } from './homeViewCheckTrigger';
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/prisma";
import type { Account } from "@prisma/client";

import { markAccountProjectionChanges } from "@/app/changes/markAccountChanged";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { appendAutomationTriggerDispositionsInTx, eventOccurrenceDispositionId } from './automationTriggerDispositionStore';
import { automationListItemSelect } from "./automationPersistenceSelect";
import { projectAutomationPullRequestWatches } from "./automationPullRequestWatch";
import { markSharedWorkflowTriggerSummariesChangedInTx, publishAutomationMutationsBatchInTx,
    type AutomationMutationPublicationEntry } from "./automationSharedWorkflowSummaries";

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

/** Batched sibling for multi-Account Event source catalog bumps: 1 updateMany in steady state instead of N upserts. */
export async function incrementAutomationEventCatalogRevisionsTx(
    tx: Tx,
    accountIds: readonly string[],
): Promise<void> {
    const uniqueAccountIds = [...new Set(accountIds)].sort();
    if (uniqueAccountIds.length === 0) return;
    if (uniqueAccountIds.length === 1) {
        await ensureAutomationEventCatalogStateTx({
            tx,
            accountId: uniqueAccountIds[0]!,
            projectionChanged: true,
        });
        return;
    }
    for (const chunk of portableQueryChunks({ values: uniqueAccountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const chunkIds = [...chunk];
        const updated = await tx.automationEventCatalogState.updateMany({
            where: { accountId: { in: chunkIds } },
            data: { eventSourceDefinitionsRevision: { increment: 1n } },
        });
        if (updated.count === chunkIds.length) continue;
        const existingRows = await tx.automationEventCatalogState.findMany({
            where: { accountId: { in: chunkIds } },
            select: { accountId: true },
        });
        const existingIds = new Set(existingRows.map((row) => row.accountId));
        const missingIds = chunkIds.filter((accountId) => !existingIds.has(accountId));
        if (missingIds.length === 0) continue;
        for (const insertChunk of portableQueryChunks({ values: missingIds, bindingsPerValue: 2 })) {
            await tx.automationEventCatalogState.createMany({
                data: insertChunk.map((accountId) => ({
                    accountId,
                    eventSourceDefinitionsRevision: 1n,
                })),
            });
        }
    }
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

function usesCheckpointedPullEnableTime(
    workflowDefinitionId: string | null | undefined,
    trigger: Pick<AutomationListItem["triggers"][number], "observationTransport" | "eventPluginId" | "eventLocalId">,
): boolean {
    return trigger.observationTransport === "checkpointedPull"
        && trigger.eventPluginId !== null && trigger.eventLocalId !== null
        && readAutomationEventFilterPolicyV1(workflowDefinitionId, {
            pluginId: trigger.eventPluginId, localId: trigger.eventLocalId,
        }) === "activePullRequest";
}

export function startAutomationEventObservationWindow(
    workflowDefinitionId: string | null | undefined,
    trigger: Parameters<typeof usesCheckpointedPullEnableTime>[1],
    now: Date,
): { observationStartsAt?: Date; checkpointedPullStartsAt?: Date } {
    if (trigger.observationTransport === "durablePush") return { observationStartsAt: now };
    if (usesCheckpointedPullEnableTime(workflowDefinitionId, trigger)) return { checkpointedPullStartsAt: now };
    return {};
}

/** Apply the source and schedule effects of a locked definition's enablement change. */
export async function applyAutomationEnabledTransitionTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    existing: Pick<AutomationListItem, "id" | "enabled" | "triggers"> & Partial<Pick<AutomationListItem, "workflowDefinitionId">>;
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

    if (!existing.enabled && params.enabled) {
        const pullTriggerIds = existing.triggers.filter(trigger => trigger.kind === "pluginEvent"
            && trigger.enabled && trigger.deletedAt === null
            && usesCheckpointedPullEnableTime(existing.workflowDefinitionId, trigger)).map(trigger => trigger.id);
        for (const ids of portableQueryChunks({ values: pullTriggerIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            await tx.automationTrigger.updateMany({
                where: { automationId: existing.id, id: { in: [...ids] }, enabled: true, deletedAt: null,
                    observationTransport: "checkpointedPull" },
                data: { checkpointedPullStartsAt: params.now },
            });
        }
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
            data: { nextRunAt: null,
                ...(existing.triggers.some(trigger => trigger.subjectKind === homeViewCheckStartsSubjectKind)
                    ? { subjectKind: null, subjectKey: null } : {}) },
        });
    }
}

type WebhookPermissionTrigger = Readonly<{
    accountId: string;
    endpointId: string;
    automationId: string;
    triggerId: string;
    refusal?: Readonly<{ triggerRevision: number; occurrenceKey: string; reasonCode: string }>;
}>;

/** Switch off the Event triggers whose signed webhook permissions are being withdrawn. */
export async function disableWebhookPermissionTriggersInTx(tx: Tx, bindings: readonly WebhookPermissionTrigger[]): Promise<void> {
    if (bindings.length === 0) return;
    const automationIds = [...new Set(bindings.map(binding => binding.automationId))];
    const accountIds = [...new Set(bindings.map(binding => binding.accountId))].sort();
    const triggerIds = [...new Set(bindings.map(binding => binding.triggerId))];
    await acquireWorkflowPublicationLocksInTx(tx, {
        accountId: accountIds[0]!, additionalAccountIds: accountIds.slice(1), automationIds, triggerIds,
    }, { intent: "content" });
    const permitted = new Map(bindings.map(binding =>
        [JSON.stringify([binding.accountId, binding.endpointId, binding.automationId, binding.triggerId]), binding]));
    const refused = new Map<string, Parameters<typeof appendAutomationTriggerDispositionsInTx>[1]['entries'][number][]>();
    const disabledIds: string[] = [];
    const now = new Date();
    type Publication = Pick<AutomationMutationPublicationEntry, 'previous' | 'current'>;
    const updates: Array<Publication & { id: string; accountId: string; environmentId: string | null;
        enabled: boolean; shared: boolean }> = [];
    for (const ids of portableQueryChunks({ values: automationIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.automation.findMany({
            where: { id: { in: [...ids] }, deletedAt: null },
            select: automationListItemSelect,
        });
        type Row = typeof rows[number];
        for (const row of rows) {
            const previous = projectAutomationPullRequestWatches<Row['triggers'][number], Row>(row);
            const triggers = previous.triggers.map(trigger => {
                if (!trigger.enabled || trigger.kind !== 'pluginEvent' || !trigger.webhookEndpointId) return trigger;
                const binding = permitted.get(JSON.stringify([row.accountId, trigger.webhookEndpointId, row.id, trigger.id]));
                if (!binding || (binding.refusal && binding.refusal.triggerRevision !== trigger.revision)) return trigger;
                if (binding.refusal) {
                    const { occurrenceKey, reasonCode } = binding.refusal;
                    const entries = refused.get(row.accountId) ?? [];
                    entries.push({ automationId: row.id, triggerId: trigger.id, disposition: 'source_unavailable', reasonCode,
                        id: eventOccurrenceDispositionId({ triggerId: trigger.id, occurrenceKey }) });
                    refused.set(row.accountId, entries);
                }
                disabledIds.push(trigger.id);
                return { ...trigger, enabled: false, updatedAt: now };
            });
            if (triggers.every((trigger, index) => trigger === previous.triggers[index])) continue;
            updates.push({
                id: row.id, accountId: row.accountId, environmentId: row.deploymentEnvironmentId, enabled: row.enabled,
                shared: row.workflowDefinitionId !== null,
                previous, current: { ...previous, triggers },
            });
        }
    }
    for (const [accountId, entries] of refused) {
        await appendAutomationTriggerDispositionsInTx(tx, { accountId, observedAt: now, entries });
    }
    if (!disabledIds.length) return;
    // The trigger content is still the person's definition, sealed to its existing revision.
    // The route transition removes the signed permission. Re-enabling supplies a new one.
    for (const ids of portableQueryChunks({ values: disabledIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        await tx.automationTrigger.updateMany({
            where: { id: { in: [...ids] }, deletedAt: null, enabled: true },
            data: { enabled: false, nextRunAt: null, updatedAt: now },
        });
    }
    await incrementAutomationEventCatalogRevisionsTx(tx, updates.filter(row => row.enabled).map(row => row.accountId));
    await markSharedWorkflowTriggerSummariesChangedInTx(tx, updates.filter(row => row.shared).map(row => row.id));

    const groups = new Map<string | null, typeof updates>();
    for (const row of updates) {
        const group = groups.get(row.environmentId);
        if (group) group.push(row);
        else groups.set(row.environmentId, [row]);
    }
    const publications: AutomationMutationPublicationEntry[] = [];
    for (const [environmentId, rows] of groups) {
        rows.sort((a, b) => a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        const recipients = new Map(rows.map(row => [row.id, [row.accountId]]));
        const cursors = await markAccountProjectionChanges(tx, 'automation', recipients, { deploymentSavedCheckEnvironmentId: environmentId });
        for (const [index, { previous, current }] of rows.entries()) {
            publications.push({ previous, current, ownerCursor: cursors[index]! });
        }
    }
    await publishAutomationMutationsBatchInTx(tx, publications);
}
