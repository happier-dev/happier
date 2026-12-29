import { AutomationEventSourceStatusV1Schema, explainAutomationEventSourceStatusV1, type AutomationEventSourceStatusV1 } from '@happier-dev/protocol/automations/automationEventSourceStatusV1';
import { AutomationEventSourceCatalogStatusSchema, type AutomationEventSourceCatalogStatus, type AutomationTriggerListItem, type AutomationWebhookDeliveryAttentionV1, type AutomationWebhookTerminationReasonV1 } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import { automationEventSourceCatalogScopeKeyV1, type AutomationEventSourceCatalogScopeKeyV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { MACHINE_DELETED_SESSION_LIFECYCLE_REASON } from '@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1';
import { type PluginMachineMaterializationRefV1 } from '@happier-dev/protocol/plugins/availability/materializationRefV1';

import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";

import { portableQueryChunks as automationPortableQueryChunks } from "@/storage/portableQueryChunks";
import type { AutomationTriggerSummarySource } from "./automationTypes";

import { SEP3415_MCP_EVENTS_PLUGIN_ID_V1 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { readSep3415SubscriptionExpiryMs, readStoredSep3415DeliveryAttention, readStoredSep3415SubscriptionMetadata, readStoredSep3415TerminationReason, type Sep3415StoredSubscriptionMetadataV1 } from '@/app/plugins/webhooks/sep3415SubscriptionMetadata';

import { loadAutomationEventContributions } from './automationEventPayloadSchemaProjection';
import { isEnvironmentDeploymentSuccessWatcher } from './automationDeploymentEnvironment';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';

export type AutomationEventStatusProjection = Readonly<{
    payloadSchema?: PluginJsonSchemaV2 | null;
    sourceSetupRequired?: Extract<AutomationTriggerListItem, { kind: 'pluginEvent' }>['sourceSetupRequired'];
    sourceStatus: AutomationEventSourceStatusV1 | null;
    sourceCatalogStatus: AutomationEventSourceCatalogStatus | null;
    webhookRenewalWarning?: NonNullable<Sep3415StoredSubscriptionMetadataV1['warningCode']>;
    webhookDeliveryAttention?: AutomationWebhookDeliveryAttentionV1;
    webhookTerminationReason?: AutomationWebhookTerminationReasonV1;
    webhookSubscriptionExpiresAt?: number;
    durablePushEndpointMaterializationRef: PluginMachineMaterializationRefV1 | null;
}>;

type PluginEventTrigger = AutomationTriggerSummarySource['triggers'][number] & Readonly<{ kind: "pluginEvent" }>;

type CatalogStatusLookup = Readonly<{
    triggerId: string;
    accountId: string;
    eventPluginId: string;
    reporterMachineId: string;
    reporterMachineInstallationId: string;
    reporterMaterializationId: string;
    // Protocol owns the durable scope-key grammar for the canonical scope
    // union; this reader never restates it.
    scopeKey: AutomationEventSourceCatalogScopeKeyV1;
}>;

/**
 * The one reporter identity an Event Automation's current observation can carry:
 * its current watcher for `checkpointedPull`/`socket`, or its current durable-push
 * endpoint target. Resolved once and reused by both summaries.
 */
type CurrentSourceReporter = Pick<
    CatalogStatusLookup,
    "reporterMachineId" | "reporterMachineInstallationId" | "reporterMaterializationId"
>;

function catalogStatusLookupKey(lookup: Omit<CatalogStatusLookup, "triggerId">): string {
    return JSON.stringify([
        lookup.accountId,
        lookup.eventPluginId,
        lookup.reporterMachineId,
        lookup.reporterMachineInstallationId,
        lookup.reporterMaterializationId,
        lookup.scopeKey,
    ]);
}

function sourceStatusFromRow(row: Readonly<{
    triggerId: string;
    automationId: string;
    triggerRevision: number;
    eventPluginId: string;
    eventLocalId: string;
    sourceSelectorId: string;
    reporterMachineId: string;
    reporterMachineInstallationId: string;
    reporterMaterializationId: string;
    reporterSourceCustody: unknown;
    state: "uninitialized" | "baselined" | "observing" | "backingOff" | "attention";
    code: string | null;
    lastObservedAt: Date | null;
    lastDispositionAt: Date | null;
    nextRetryAt: Date | null;
    observedCount: number;
    admittedCount: number;
    skippedCount: number;
    revision: number;
}>): AutomationEventSourceStatusV1 {
    const status = AutomationEventSourceStatusV1Schema.parse({
        automationId: row.automationId,
        triggerId: row.triggerId,
        triggerRevision: row.triggerRevision,
        eventRef: { pluginId: row.eventPluginId, localId: row.eventLocalId },
        sourceSelectorId: row.sourceSelectorId,
        reporterMaterializationRef: {
            machineId: row.reporterMachineId,
            materializationId: row.reporterMaterializationId,
            pluginId: row.eventPluginId,
        },
        reporterSourceCustody: row.reporterSourceCustody,
        // Historical generic failures without a deadline were already parked.
        // Expose that fact without rewriting the row or claiming admission recovered.
        state: row.state === "backingOff" && row.code === "admissionUnavailable" && row.nextRetryAt === null
            ? "attention" : row.state,
        code: row.code,
        lastObservedAt: row.lastObservedAt?.getTime() ?? null,
        lastDispositionAt: row.lastDispositionAt?.getTime() ?? null,
        nextRetryAt: row.nextRetryAt?.getTime() ?? null,
        observedCount: row.observedCount,
        admittedCount: row.admittedCount,
        skippedCount: row.skippedCount,
        revision: row.revision,
    });
    const explanation = explainAutomationEventSourceStatusV1(status.code);
    return explanation === undefined ? status : { ...status, explanation };
}

function catalogStatusFromRow(row: Readonly<{
    observedRevision: bigint;
    adoptedRevision: bigint | null;
    state: "current" | "reconciling" | "reconciliationLate";
    scanStartedAt: Date | null;
    nextRetryAt: Date | null;
}>): AutomationEventSourceCatalogStatus {
    return AutomationEventSourceCatalogStatusSchema.parse({
        observedRevision: row.observedRevision.toString(),
        adoptedRevision: row.adoptedRevision?.toString() ?? null,
        // Retained 0.3 development rows may carry the removed diagnostic
        // threshold's state. Its underlying fact is still reconciliation.
        state: row.state === "reconciliationLate" ? "reconciling" : row.state,
        scanStartedAt: row.scanStartedAt?.getTime() ?? null,
        nextRetryAt: row.nextRetryAt?.getTime() ?? null,
    });
}

function assignedWatcherCatalogLookup(accountId: string, trigger: PluginEventTrigger): CatalogStatusLookup | null {
    // Checkpointed-pull and session-socket triggers both report through one
    // exact assigned watcher materialization; the scope key is the transport.
    if (
        (trigger.observationTransport !== "checkpointedPull"
            && trigger.observationTransport !== "socket")
        || trigger.eventPluginId === null
        || trigger.watcherMachineId === null
        || trigger.watcherMachineInstallationId === null
        || trigger.watcherPluginId !== trigger.eventPluginId
        || trigger.watcherMaterializationId === null
    ) return null;
    return {
        triggerId: trigger.id,
        accountId,
        eventPluginId: trigger.eventPluginId,
        reporterMachineId: trigger.watcherMachineId,
        reporterMachineInstallationId: trigger.watcherMachineInstallationId,
        reporterMaterializationId: trigger.watcherMaterializationId,
        scopeKey: automationEventSourceCatalogScopeKeyV1({ kind: trigger.observationTransport }),
    };
}

/**
 * Batch definition reader for the one current Event source row and catalog status.
 * The persisted catalog key is never exposed: every row is joined back to the
 * current Automation watcher or durable-push endpoint target before it is
 * projected into the list/detail-safe DTO.
 */
export async function loadAutomationEventStatusProjections(params: Readonly<{
    automations: readonly AutomationTriggerSummarySource[];
} & ({ includePayloadSchemas?: true; tx?: never } | { includePayloadSchemas?: never; tx: Tx })
>): Promise<ReadonlyMap<string, AutomationEventStatusProjection>> {
    const reader = params.tx ?? db;
    const projections = new Map<string, AutomationEventStatusProjection>();
    const eventEntries = params.automations.flatMap((automation) => automation.triggers.flatMap((trigger) => {
        projections.set(trigger.id, {
            sourceStatus: null,
            sourceCatalogStatus: null,
            durablePushEndpointMaterializationRef: null,
        });
        return trigger.kind === "pluginEvent"
            ? [{ automation, trigger: trigger as PluginEventTrigger }]
            : [];
    }));
    if (eventEntries.length === 0) return projections;
    const eventEntryByTriggerId = new Map(eventEntries.map((entry) => [entry.trigger.id, entry]));
    const durablePushEntries = eventEntries.flatMap(({ automation, trigger }) => {
        if (
            trigger.observationTransport !== "durablePush"
            || trigger.eventPluginId === null
            || trigger.webhookEndpointId === null
        ) return [];
        return [{
            automation,
            trigger,
            eventPluginId: trigger.eventPluginId,
            webhookEndpointId: trigger.webhookEndpointId,
        }];
    });

    const insideTx = params.tx !== undefined;
    const collectBatches = async <TItem, TResult>(
        chunks: readonly (readonly TItem[])[],
        readChunk: (chunk: readonly TItem[]) => Promise<readonly TResult[]>,
    ): Promise<TResult[]> => {
        if (chunks.length === 0) return [];
        if (insideTx) {
            const out: TResult[] = [];
            for (const chunk of chunks) out.push(...await readChunk(chunk));
            return out;
        }
        return (await Promise.all(chunks.map(readChunk))).flat();
    };

    const linkedDeploymentWatchers = eventEntries.flatMap(({ automation, trigger }) =>
        automation.deploymentEnvironmentId && trigger.watcherMachineId !== null && isEnvironmentDeploymentSuccessWatcher(trigger)
            ? [{ environmentId: automation.deploymentEnvironmentId, triggerId: trigger.id, machineId: trigger.watcherMachineId }]
            : []);
    const readEnvironmentControllers = () => collectBatches(
        automationPortableQueryChunks({
            values: [...new Set(linkedDeploymentWatchers.map(({ environmentId }) => environmentId))],
            bindingsPerValue: 1,
        }),
        (chunk) => reader.deploymentEnvironment.findMany({
            where: { id: { in: [...chunk] }, deletedAt: null },
            select: { id: true, controllerMachineId: true },
        }),
    );

    const readSourceStatusRows = () => collectBatches(
        automationPortableQueryChunks({
            values: eventEntries.map(({ trigger }) => trigger.id),
            bindingsPerValue: 1,
        }),
        (chunk) => reader.automationEventSourceStatus.findMany({
            where: { triggerId: { in: [...chunk] } },
            select: {
                triggerId: true,
                triggerRevision: true,
                eventPluginId: true,
                eventLocalId: true,
                sourceSelectorId: true,
                reporterMachineId: true,
                reporterMachineInstallationId: true,
                reporterMaterializationId: true,
                reporterSourceCustody: true,
                state: true,
                code: true,
                lastObservedAt: true,
                lastDispositionAt: true,
                nextRetryAt: true,
                observedCount: true,
                admittedCount: true,
                skippedCount: true,
                revision: true,
            },
        }),
    );

    // Deduplicate identical (accountId, eventPluginId, webhookEndpointId) lookups
    // so N triggers sharing one durable-push webhook endpoint emit 1 OR predicate.
    const uniqueDurablePushEndpoints = new Map<string, Readonly<{
        accountId: string;
        eventPluginId: string;
        webhookEndpointId: string;
    }>>();
    for (const entry of durablePushEntries) {
        const key = `${entry.automation.accountId}\u0000${entry.eventPluginId}\u0000${entry.webhookEndpointId}`;
        if (!uniqueDurablePushEndpoints.has(key)) {
            uniqueDurablePushEndpoints.set(key, {
                accountId: entry.automation.accountId,
                eventPluginId: entry.eventPluginId,
                webhookEndpointId: entry.webhookEndpointId,
            });
        }
    }
    const readDurablePushEndpoints = () => uniqueDurablePushEndpoints.size === 0
        ? Promise.resolve([])
        : collectBatches(
            automationPortableQueryChunks({
                values: [...uniqueDurablePushEndpoints.values()],
                bindingsPerValue: 4,
            }),
            (chunk) => reader.pluginWebhookEndpoint.findMany({
                where: {
                    OR: chunk.map(({ accountId, eventPluginId, webhookEndpointId }) => ({
                        id: webhookEndpointId,
                        accountId,
                        pluginId: eventPluginId,
                        releasedAt: null,
                    })),
                },
                select: {
                    id: true,
                    accountId: true,
                    pluginId: true,
                    targetMachineId: true,
                    targetMachineInstallationId: true,
                    targetMaterializationId: true,
                    routingPolicy: true,
                },
            }),
        );

    let prefetchedSourceStatusRows: Awaited<ReturnType<typeof readSourceStatusRows>> | undefined;
    let durablePushEndpoints: Awaited<ReturnType<typeof readDurablePushEndpoints>> = [];
    if (insideTx) {
        // Interactive Prisma transactions must execute queries sequentially.
        prefetchedSourceStatusRows = await readSourceStatusRows();
        durablePushEndpoints = await readDurablePushEndpoints();
    } else if (durablePushEntries.length > 0) {
        [prefetchedSourceStatusRows, durablePushEndpoints] = await Promise.all([
            readSourceStatusRows(),
            readDurablePushEndpoints(),
        ]);
    }

    const now = Date.now();
    const endpointById = new Map(durablePushEndpoints.map((endpoint) => [endpoint.id, endpoint]));
    const catalogLookups = new Map<string, Omit<CatalogStatusLookup, "triggerId">>();
    const catalogLookupKeysByTriggerId = new Map<string, string>();
    const currentReporterByTriggerId = new Map<string, CurrentSourceReporter>();
    const webhookHealthByTrigger = new Map<string, Pick<AutomationEventStatusProjection, "webhookRenewalWarning" | "webhookDeliveryAttention" | "webhookTerminationReason" | "webhookSubscriptionExpiresAt">>();
    const durablePushEndpointMaterializationRefByTriggerId = new Map<
        string,
        PluginMachineMaterializationRefV1
    >();
    const registerCatalogLookup = (lookup: CatalogStatusLookup): void => {
        const key = catalogStatusLookupKey(lookup);
        catalogLookups.set(key, lookup);
        catalogLookupKeysByTriggerId.set(lookup.triggerId, key);
        currentReporterByTriggerId.set(lookup.triggerId, {
            reporterMachineId: lookup.reporterMachineId,
            reporterMachineInstallationId: lookup.reporterMachineInstallationId,
            reporterMaterializationId: lookup.reporterMaterializationId,
        });
    };
    for (const { automation, trigger } of eventEntries) {
        const assignedWatcher = assignedWatcherCatalogLookup(automation.accountId, trigger);
        if (assignedWatcher !== null) {
            registerCatalogLookup(assignedWatcher);
            continue;
        }
        if (
            trigger.observationTransport !== "durablePush"
            || trigger.webhookEndpointId === null
            || trigger.eventPluginId === null
        ) continue;
        const endpoint = endpointById.get(trigger.webhookEndpointId);
        if (
            endpoint === undefined
            || endpoint.accountId !== automation.accountId
            || endpoint.pluginId !== trigger.eventPluginId
        ) continue;
        if (endpoint.pluginId === SEP3415_MCP_EVENTS_PLUGIN_ID_V1) {
            const subscription = readStoredSep3415SubscriptionMetadata(endpoint.routingPolicy);
            const webhookRenewalWarning = subscription?.warningCode;
            const expiry = subscription?.expiresAt === undefined
                ? undefined
                : readSep3415SubscriptionExpiryMs(subscription.expiresAt);
            // A lapsed grant can still be renewed. Keep the expiry-derived status out of the stored delivery policy.
            const storedAttention = readStoredSep3415DeliveryAttention(endpoint.routingPolicy);
            const lapsed = expiry !== undefined && expiry <= now;
            const webhookDeliveryAttention = lapsed && (storedAttention === undefined || storedAttention === "historyGap")
                ? "terminated" : storedAttention;
            if (webhookRenewalWarning || webhookDeliveryAttention) {
                webhookHealthByTrigger.set(trigger.id, {
                    webhookRenewalWarning,
                    webhookDeliveryAttention,
                    webhookTerminationReason: webhookDeliveryAttention === "terminated"
                        ? readStoredSep3415TerminationReason(endpoint.routingPolicy) : undefined,
                    ...(webhookRenewalWarning && expiry !== undefined ? { webhookSubscriptionExpiresAt: expiry } : {}),
                });
            }
        }
        if (
            endpoint.targetMachineId === null
            || endpoint.targetMachineInstallationId === null
            || endpoint.targetMaterializationId === null
        ) continue;
        const durablePush: CatalogStatusLookup = {
            triggerId: trigger.id,
            accountId: automation.accountId,
            eventPluginId: trigger.eventPluginId,
            reporterMachineId: endpoint.targetMachineId,
            reporterMachineInstallationId: endpoint.targetMachineInstallationId,
            reporterMaterializationId: endpoint.targetMaterializationId,
            scopeKey: automationEventSourceCatalogScopeKeyV1({
                kind: "durablePush",
                webhookEndpointId: endpoint.id,
            }),
        };
        durablePushEndpointMaterializationRefByTriggerId.set(trigger.id, {
            machineId: endpoint.targetMachineId,
            materializationId: endpoint.targetMaterializationId,
            pluginId: endpoint.pluginId,
        });
        registerCatalogLookup(durablePush);
    }

    const readEventContributions = () => params.includePayloadSchemas
        ? loadAutomationEventContributions(eventEntries.flatMap(({ automation, trigger }) => {
            const reporter = currentReporterByTriggerId.get(trigger.id);
            if (!reporter || trigger.eventPluginId === null || trigger.eventLocalId === null || trigger.sourceContractVersion === null) return [];
            return [{ triggerId: trigger.id, accountId: automation.accountId, pluginId: trigger.eventPluginId,
                eventLocalId: trigger.eventLocalId, sourceContractVersion: trigger.sourceContractVersion,
                machineId: reporter.reporterMachineId, machineInstallationId: reporter.reporterMachineInstallationId,
                materializationId: reporter.reporterMaterializationId }];
        }))
        : Promise.resolve(null);

    const readCatalogRows = () => catalogLookups.size === 0
        ? Promise.resolve([])
        : collectBatches(
            automationPortableQueryChunks({
                values: [...catalogLookups.values()],
                bindingsPerValue: 6,
            }),
            (chunk) => reader.automationEventSourceCatalogStatus.findMany({
                where: {
                    OR: chunk.map((lookup) => ({
                        accountId: lookup.accountId,
                        eventPluginId: lookup.eventPluginId,
                        reporterMachineId: lookup.reporterMachineId,
                        reporterMachineInstallationId: lookup.reporterMachineInstallationId,
                        reporterMaterializationId: lookup.reporterMaterializationId,
                        scopeKey: lookup.scopeKey,
                    })),
                },
                select: {
                    accountId: true,
                    eventPluginId: true,
                    reporterMachineId: true,
                    reporterMachineInstallationId: true,
                    reporterMaterializationId: true,
                    scopeKey: true,
                    observedRevision: true,
                    adoptedRevision: true,
                    state: true,
                    scanStartedAt: true,
                    nextRetryAt: true,
                },
            }),
        );

    let sourceStatusRows: Awaited<ReturnType<typeof readSourceStatusRows>>;
    let eventContributions: Awaited<ReturnType<typeof readEventContributions>> = null;
    let catalogRows: Awaited<ReturnType<typeof readCatalogRows>>;
    let environmentControllers: Awaited<ReturnType<typeof readEnvironmentControllers>>;
    if (insideTx) {
        sourceStatusRows = prefetchedSourceStatusRows ?? await readSourceStatusRows();
        catalogRows = await readCatalogRows();
        environmentControllers = await readEnvironmentControllers();
    } else {
        [sourceStatusRows, eventContributions, catalogRows, environmentControllers] = await Promise.all([
            prefetchedSourceStatusRows ?? readSourceStatusRows(),
            readEventContributions(),
            readCatalogRows(),
            readEnvironmentControllers(),
        ]);
    }

    const controllerByEnvironment = new Map(environmentControllers.map(row => [row.id, row.controllerMachineId]));
    const movedWatcherIds = new Set(linkedDeploymentWatchers.flatMap(({ environmentId, triggerId, machineId }) => {
        const controller = controllerByEnvironment.get(environmentId);
        return controller !== undefined && controller !== machineId ? [triggerId] : [];
    }));

    // The retained summary row keeps whichever reporter wrote it last. The
    // status writer only accepts the Automation's current watcher or current
    // durable-push endpoint target, so a row whose reporter no longer matches
    // the resolved current one belongs to a reporter that can no longer
    // observe or report at all. Presenting its last `observing` state would
    // claim a settled observer is still healthy, so it is not projected.
    const sourceStatusByTriggerId = new Map<string, AutomationEventSourceStatusV1>();
    const currentStatusRows = sourceStatusRows.flatMap((row) => {
        const entry = eventEntryByTriggerId.get(row.triggerId);
        const currentReporter = currentReporterByTriggerId.get(row.triggerId);
        return !entry
            || entry.trigger.eventPluginId !== row.eventPluginId
            || entry.trigger.eventLocalId !== row.eventLocalId
            || entry.trigger.sourceSelectorId !== row.sourceSelectorId
            || entry.trigger.revision !== row.triggerRevision
            || currentReporter === undefined
            || currentReporter.reporterMachineId !== row.reporterMachineId
            || currentReporter.reporterMachineInstallationId !== row.reporterMachineInstallationId
            || currentReporter.reporterMaterializationId !== row.reporterMaterializationId
            ? [] : [{ row, entry }];
    });
    // A computer that is gone for good reports nothing more, so its last word would stand forever.
    const goneMachineIds = new Set((await collectBatches(
        automationPortableQueryChunks({
            values: [...new Set(currentStatusRows.map(({ row }) => row.reporterMachineId))],
            bindingsPerValue: 1,
            fixedBindings: 1,
        }),
        (chunk) => reader.machine.findMany({
            where: { id: { in: [...chunk] }, OR: [{ revokedAt: { not: null } }, { managedResource: { is: { allocation: "confirmed-absent" } } }] },
            select: { id: true },
        }),
    )).map(({ id }) => id));
    for (const { row, entry } of currentStatusRows) {
        sourceStatusByTriggerId.set(row.triggerId, sourceStatusFromRow({
            ...row,
            ...(goneMachineIds.has(row.reporterMachineId)
                ? { state: "attention" as const, code: MACHINE_DELETED_SESSION_LIFECYCLE_REASON, nextRetryAt: null } : {}),
            automationId: entry.automation.id,
            triggerRevision: row.triggerRevision,
            reporterSourceCustody: row.reporterSourceCustody,
        }));
    }
    const catalogStatusByLookupKey = new Map<string, AutomationEventSourceCatalogStatus>();
    for (const row of catalogRows) {
        catalogStatusByLookupKey.set(catalogStatusLookupKey({
            accountId: row.accountId,
            eventPluginId: row.eventPluginId,
            reporterMachineId: row.reporterMachineId,
            reporterMachineInstallationId: row.reporterMachineInstallationId,
            reporterMaterializationId: row.reporterMaterializationId,
            scopeKey: row.scopeKey as CatalogStatusLookup["scopeKey"],
        }), catalogStatusFromRow(row));
    }

    for (const { trigger } of eventEntries) {
        const current = projections.get(trigger.id);
        if (current === undefined) continue;
        const catalogLookupKey = catalogLookupKeysByTriggerId.get(trigger.id);
        const needsSetup = movedWatcherIds.has(trigger.id);
        projections.set(trigger.id, {
            ...webhookHealthByTrigger.get(trigger.id),
            ...(eventContributions ? { payloadSchema: eventContributions.get(trigger.id)?.payloadSchema ?? null } : {}),
            ...(needsSetup ? { sourceSetupRequired: 'deploymentControllerChanged' } : {}),
            sourceStatus: needsSetup ? null : sourceStatusByTriggerId.get(trigger.id) ?? null,
            sourceCatalogStatus: needsSetup || catalogLookupKey === undefined
                ? null
                : catalogStatusByLookupKey.get(catalogLookupKey) ?? null,
            durablePushEndpointMaterializationRef:
                durablePushEndpointMaterializationRefByTriggerId.get(trigger.id) ?? null,
        });
    }
    return projections;
}
