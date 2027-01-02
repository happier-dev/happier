import { isDeepStrictEqual } from "node:util";

import { AutomationEventSourceStatusReportV1Schema, automationEventSourceCatalogScopeKeyV1, type AutomationEventSourceStatusReportV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { isAutomationEventSourceHistoryGapCodeV1 } from '@happier-dev/protocol/automations/automationEventSourceStatusV1';
import { PluginSourceCustodyV1Schema, pluginSourceCustodyV1Equal, type PluginSourceCustodyV1 } from '@happier-dev/protocol/plugins/runtime/sourceCustody';

import { publishAutomationSourceStatusChangeTx } from "@/app/automations/automationChangePublisher";
import { resolveCurrentPluginDeclarationTx, type CurrentPluginDeclarationV1 } from "@/app/plugins/availability/currentDeclaration";
import { type DeclarationIntentIdentity } from "@/app/plugins/availability/declarationReadRows";
import { beforeAccountChangePublication, markAccountChanged } from "@/app/changes/markAccountChanged";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { isPrismaErrorCode } from "@/storage/prisma";

import {
    assertCurrentAutomationEventCallerMaterializationTx,
    readCurrentAutomationEventDurablePushEndpointTargetTxV1,
    readCurrentAutomationEventDurablePushWebhookContributionV1,
    resolveCurrentAutomationEventContributionFromManifest,
    acceptsAutomationEventDurablePushWebhookContributionV1,
    AutomationEventCurrentnessError,
    type AutomationEventCallerV1,
    type CurrentAutomationEventContributionV1,
} from "./automationEventCurrentness";

import { appendAutomationTriggerDispositionsInTx } from "./automationTriggerDispositionStore";

import { readAutomationEventCatalogRevisionTx } from "./automationEnabledTransition";

const MAX_DATABASE_INT = 2_147_483_647;

export type AutomationEventSourceStatusCallerV1 = AutomationEventCallerV1;

export class AutomationEventSourceStatusReportError extends Error {
    readonly code:
        | "caller_materialization_not_current"
        | "event_contribution_not_current"
        | "definition_not_current"
        | "observation_target_changed"
        | "catalog_revision_ahead"
        | "catalog_revision_not_current"
        | "durable_push_endpoint_context_unavailable"
        | "status_counter_exhausted"
        | "invalid_timestamp";

    constructor(code: AutomationEventSourceStatusReportError["code"]) {
        super(code);
        this.name = "AutomationEventSourceStatusReportError";
        this.code = code;
    }
}

function fail(code: AutomationEventSourceStatusReportError["code"]): never {
    throw new AutomationEventSourceStatusReportError(code);
}

function toNullableDate(value: number | null): Date | null {
    if (value === null) return null;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) fail("invalid_timestamp");
    return date;
}

function addBoundedCounter(current: number, delta: number): number {
    if (current > MAX_DATABASE_INT - delta) fail("status_counter_exhausted");
    return current + delta;
}

function sameReporterSourceCustody(stored: unknown, current: PluginSourceCustodyV1): boolean {
    // JSON storage and HTTP admission can produce different object prototypes.
    // Custody equality belongs to its protocol owner, including nested variants.
    const parsed = PluginSourceCustodyV1Schema.safeParse(stored);
    return parsed.success && pluginSourceCustodyV1Equal(parsed.data, current);
}

async function markAutomationSourceStatusChangedTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    caller: AutomationEventSourceStatusCallerV1;
    admittedMaterializationRevision: bigint | null;
}>): Promise<void> {
    // A replacement may retire the reporter between admission and publication.
    beforeAccountChangePublication(params.tx, [params.accountId], async tx => {
        if (await readPluginMaterializationRevision(tx, params.caller.machineId) !== params.admittedMaterializationRevision) {
            throw new TransactionReplayRequiredError("automation-event-source-status-materialization-changed");
        }
    });
    await publishAutomationSourceStatusChangeTx(params.tx, params.accountId);
}

async function assertCurrentCallerMaterialization(params: Readonly<{
    tx: Tx;
    accountId: string;
    serverIdentityId: string;
    caller: AutomationEventSourceStatusCallerV1;
}>): Promise<Readonly<{
    version: string;
    pluginMaterializationRevision: bigint | null;
    declarationIntent?: DeclarationIntentIdentity;
}>> {
    try {
        return await assertCurrentAutomationEventCallerMaterializationTx(params);
    } catch (error) {
        if (error instanceof AutomationEventCurrentnessError) fail(error.code);
        throw error;
    }
}

function assertCurrentEventContribution(params: Readonly<{
    eventLocalId: string;
    sourceContractVersion: number;
    declaration: CurrentPluginDeclarationV1;
}>): Readonly<{
    supportsCheckpointedPull: boolean;
    supportsSocket: boolean;
    event: CurrentAutomationEventContributionV1;
}> {
    const { eventLocalId, sourceContractVersion } = params;
    const manifest = params.declaration.manifest;
    let event;
    try {
        event = resolveCurrentAutomationEventContributionFromManifest({ manifest, eventLocalId, sourceContractVersion });
    } catch (error) {
        if (error instanceof AutomationEventCurrentnessError) fail(error.code);
        throw error;
    }
    return {
        supportsCheckpointedPull: event.automation.source.supportedObservationTransports
            .includes("checkpointedPull"),
        supportsSocket: event.automation.source.supportedObservationTransports
            .includes("socket"),
        event,
    };
}

function assertCurrentCatalogScopeSupports(params: Readonly<{
    transport: "checkpointedPull" | "socket";
    declaration: CurrentPluginDeclarationV1;
}>): void {
    const supported = params.declaration.manifest.contributes.events.some((event) => (
        event.kind === "event"
        && event.automation?.eligible === true
        && event.automation.source.supportedObservationTransports.includes(params.transport)
    ));
    if (!supported) fail("event_contribution_not_current");
}

async function assertCurrentDurablePushCatalogScope(params: Readonly<{
    tx: Tx;
    accountId: string;
    caller: AutomationEventSourceStatusCallerV1;
    callerVersion: string;
    webhookEndpointId: string;
    declaration: CurrentPluginDeclarationV1;
}>): Promise<void> {
    const endpoint = await readCurrentAutomationEventDurablePushEndpointTargetTxV1({
        tx: params.tx,
        accountId: params.accountId,
        webhookEndpointId: params.webhookEndpointId,
        caller: params.caller,
        callerVersion: params.callerVersion,
        purpose: "observation",
    });
    if (endpoint === null) fail("observation_target_changed");

    const manifest = params.declaration.manifest;
    const supported = manifest.contributes.events.some((event) => {
        if (event.kind !== "event") return false;
        const { automation } = event;
        if (automation?.eligible !== true) return false;
        return acceptsAutomationEventDurablePushWebhookContributionV1(
            { ...event, automation, webhooks: manifest.contributes.webhooks },
            endpoint.webhookContribution,
        );
    });
    if (!supported) fail("event_contribution_not_current");
}

function sourceTargetMatchesCaller(
    trigger: Readonly<{
        watcherMachineId: string | null;
        watcherMachineInstallationId: string | null;
        watcherPluginId: string | null;
        watcherMaterializationId: string | null;
    }>,
    caller: AutomationEventSourceStatusCallerV1,
): boolean {
    return trigger.watcherMachineId === caller.machineId
        && trigger.watcherMachineInstallationId === caller.machineInstallationId
        && trigger.watcherPluginId === caller.pluginId
        && trigger.watcherMaterializationId === caller.materializationId;
}

type SourceStatusParams = Readonly<{
    tx: Tx;
    accountId: string;
    caller: AutomationEventSourceStatusCallerV1;
    callerVersion: string;
    admittedMaterializationRevision: bigint | null;
    input: Extract<AutomationEventSourceStatusReportV1, { kind: "source" }>;
    declaration: CurrentPluginDeclarationV1;
}>;

const existingSourceStatusSelect = {
    eventPluginId: true,
    eventLocalId: true,
    sourceSelectorId: true,
    triggerRevision: true,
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
} as const;

async function assertCurrentSourceStatusTarget(params: SourceStatusParams) {
    const trigger = await params.tx.automationTrigger.findFirst({
        where: {
            id: params.input.triggerId,
            automationId: params.input.automationId,
            automation: { accountId: params.accountId, enabled: true, deletedAt: null },
        },
        select: {
            enabled: true,
            deletedAt: true,
            revision: true,
            kind: true,
            eventPluginId: true,
            eventLocalId: true,
            sourceSelectorId: true,
            sourceContractVersion: true,
            observationTransport: true,
            webhookEndpointId: true,
            watcherMachineId: true,
            watcherMachineInstallationId: true,
            watcherPluginId: true,
            watcherMaterializationId: true,
            eventSourceStatus: { select: existingSourceStatusSelect },
        },
    });
    if (
        !trigger
        || !trigger.enabled
        || trigger.deletedAt
        || trigger.kind !== "pluginEvent"
        || trigger.revision !== params.input.triggerRevision
        || trigger.eventPluginId !== params.input.eventRef.pluginId
        || trigger.eventLocalId !== params.input.eventRef.localId
        || trigger.sourceSelectorId !== params.input.sourceSelectorId
        || trigger.sourceContractVersion === null
        || params.input.eventRef.pluginId !== params.caller.pluginId
    ) fail("definition_not_current");

    const eventContribution = assertCurrentEventContribution({
        eventLocalId: params.input.eventRef.localId,
        sourceContractVersion: trigger.sourceContractVersion,
        declaration: params.declaration,
    });

    if (trigger.observationTransport === "durablePush") {
        if (trigger.webhookEndpointId === null) fail("definition_not_current");
        if (!readCurrentAutomationEventDurablePushWebhookContributionV1(eventContribution.event)) {
            fail("event_contribution_not_current");
        }
        const endpoint = await readCurrentAutomationEventDurablePushEndpointTargetTxV1({
            tx: params.tx,
            accountId: params.accountId,
            webhookEndpointId: trigger.webhookEndpointId,
            caller: params.caller,
            callerVersion: params.callerVersion,
            purpose: "observation",
        });
        if (
            endpoint === null
            || !acceptsAutomationEventDurablePushWebhookContributionV1(
                eventContribution.event,
                endpoint.webhookContribution,
            )
        ) fail("observation_target_changed");
    } else {
        const requiredSupport = trigger.observationTransport === "socket"
            ? eventContribution.supportsSocket
            : eventContribution.supportsCheckpointedPull;
        if (!requiredSupport) {
            fail("event_contribution_not_current");
        }
        if (
            (trigger.observationTransport !== "checkpointedPull"
                && trigger.observationTransport !== "socket")
            || !sourceTargetMatchesCaller(trigger, params.caller)
        ) fail("observation_target_changed");
    }

    return trigger.eventSourceStatus;
}

async function reportSourceStatus(params: SourceStatusParams): Promise<void> {
    const existing = await assertCurrentSourceStatusTarget(params);
    const key = { triggerId: params.input.triggerId };
    const currentRevisionStatus = existing?.triggerRevision === params.input.triggerRevision
        ? existing
        : null;
    // A restarted observer reports current health without knowing what history was missed.
    // The existing Catch up baseline is what settles a gap for this trigger revision.
    const currentCode = currentRevisionStatus?.code;
    const retainedHistoryGapCode = isAutomationEventSourceHistoryGapCodeV1(currentCode)
        && !(params.input.state === "baselined" && params.input.code === "none")
        ? currentCode : null;
    const semanticValues = {
        eventPluginId: params.input.eventRef.pluginId,
        eventLocalId: params.input.eventRef.localId,
        sourceSelectorId: params.input.sourceSelectorId,
        triggerRevision: params.input.triggerRevision,
        reporterMachineId: params.caller.machineId,
        reporterMachineInstallationId: params.caller.machineInstallationId,
        reporterMaterializationId: params.caller.materializationId,
        reporterSourceCustody: params.caller.sourceCustody,
        state: retainedHistoryGapCode !== null ? "attention" : params.input.state,
        code: retainedHistoryGapCode ?? (params.input.code === "none" ? null : params.input.code),
        lastObservedAt: params.input.lastObservedAt === undefined
            ? currentRevisionStatus?.lastObservedAt ?? null
            : toNullableDate(params.input.lastObservedAt),
        lastDispositionAt: params.input.lastDispositionAt === undefined
            ? currentRevisionStatus?.lastDispositionAt ?? null
            : toNullableDate(params.input.lastDispositionAt),
        nextRetryAt: toNullableDate(params.input.nextRetryAt),
        observedCount: addBoundedCounter(
            currentRevisionStatus?.observedCount ?? 0,
            params.input.observedDelta,
        ),
        admittedCount: addBoundedCounter(
            currentRevisionStatus?.admittedCount ?? 0,
            params.input.admittedDelta,
        ),
        skippedCount: addBoundedCounter(
            currentRevisionStatus?.skippedCount ?? 0,
            params.input.skippedDelta,
        ),
    };
    const { revision, reporterSourceCustody: existingCustody, ...existingValues } = existing ?? {};
    const { reporterSourceCustody, ...semanticFacts } = semanticValues;
    // A receipt has no independent freshness clock. Keep currentness admission
    // above, but advance its projection only when a source fact actually changes.
    if (existing && sameReporterSourceCustody(existingCustody, reporterSourceCustody)
        && isDeepStrictEqual(existingValues, semanticFacts)) return;
    const values = { ...semanticValues, revision: addBoundedCounter(revision ?? 0, 1) };
    if (existing) {
        const updated = await params.tx.automationEventSourceStatus.updateMany({
            where: { ...key, revision: existing.revision, triggerRevision: existing.triggerRevision },
            data: values,
        });
        if (updated.count !== 1) throw new TransactionReplayRequiredError("automation-event-source-status-conflict");
    } else {
        try {
            await params.tx.automationEventSourceStatus.create({ data: { ...key, ...values } });
        } catch (error) {
            if (isPrismaErrorCode(error, "P2002")) throw new TransactionReplayRequiredError("automation-event-source-status-conflict");
            throw error;
        }
    }
    const gapObservedAt = params.input.code === 'observation_gap' ? params.input.lastObservedAt : undefined;
    if (gapObservedAt != null || ((params.input.code === 'observation_gap' || params.input.code === 'watcher_error')
        && currentRevisionStatus?.code !== params.input.code)) {
        await appendAutomationTriggerDispositionsInTx(params.tx, {
            accountId: params.accountId,
            observedAt: gapObservedAt == null ? new Date() : new Date(gapObservedAt),
            sourceMachineId: params.caller.machineId,
            entries: [{ automationId: params.input.automationId, triggerId: params.input.triggerId,
                // Without the revision: a report sent again after the trigger was edited is about the same gap.
                ...(gapObservedAt == null ? {} : { id: `gap:${params.input.triggerId}:${gapObservedAt}` }),
                disposition: 'source_unavailable', reasonCode: params.input.code }],
        });
    }
    await markAutomationSourceStatusChangedTx(params);
}

type CatalogStatusParams = Readonly<{
    tx: Tx;
    accountId: string;
    caller: AutomationEventSourceStatusCallerV1;
    callerVersion: string;
    admittedMaterializationRevision: bigint | null;
    input: Extract<AutomationEventSourceStatusReportV1, { kind: "catalogReconciliation" }>;
    declaration: CurrentPluginDeclarationV1;
}>;

async function reportCatalogStatus(params: CatalogStatusParams): Promise<void> {
    // Protocol owns the durable scope-key grammar for the canonical scope
    // union; this reporter only proves the scope is current.
    const scopeKey = automationEventSourceCatalogScopeKeyV1(params.input.scope);
    if (params.input.scope.kind === "checkpointedPull") {
        assertCurrentCatalogScopeSupports({ declaration: params.declaration, transport: "checkpointedPull" });
    } else if (params.input.scope.kind === "socket") {
        assertCurrentCatalogScopeSupports({ declaration: params.declaration, transport: "socket" });
    } else {
        await assertCurrentDurablePushCatalogScope({
            tx: params.tx,
            accountId: params.accountId,
            caller: params.caller,
            callerVersion: params.callerVersion,
            webhookEndpointId: params.input.scope.webhookEndpointId,
            declaration: params.declaration,
        });
    }
    const key = {
        accountId: params.accountId,
        eventPluginId: params.caller.pluginId,
        // Materialization ids are Machine-local (including daemon-selected ids).
        reporterMachineId: params.caller.machineId,
        reporterMaterializationId: params.caller.materializationId,
        scopeKey,
    };
    const [currentRevision, existing] = await Promise.all([
        readAutomationEventCatalogRevisionTx(params.tx, params.accountId),
        params.tx.automationEventSourceCatalogStatus.findUnique({
            where: {
                accountId_eventPluginId_reporterMachineId_reporterMaterializationId_scopeKey:
                    key,
            },
            select: {
                reporterMachineId: true,
                reporterMachineInstallationId: true,
                reporterSourceCustody: true,
                observedRevision: true,
                adoptedRevision: true,
                state: true,
                scanStartedAt: true,
                nextRetryAt: true,
                revision: true,
            },
        }),
    ]);
    const observedRevision = BigInt(params.input.observedRevision);
    const adoptedRevision = params.input.adoptedRevision === null
        ? null
        : BigInt(params.input.adoptedRevision);
    if (observedRevision > currentRevision || (adoptedRevision !== null && adoptedRevision > currentRevision)) {
        fail("catalog_revision_ahead");
    }
    if (params.input.state === "current" && observedRevision !== currentRevision) {
        fail("catalog_revision_not_current");
    }
    const semanticValues = {
        reporterMachineId: params.caller.machineId,
        reporterMachineInstallationId: params.caller.machineInstallationId,
        reporterSourceCustody: params.caller.sourceCustody,
        observedRevision,
        adoptedRevision,
        state: params.input.state,
        scanStartedAt: toNullableDate(params.input.scanStartedAt),
        nextRetryAt: toNullableDate(params.input.nextRetryAt),
    };
    if (
        existing
        && existing.reporterMachineId === semanticValues.reporterMachineId
        && existing.reporterMachineInstallationId === semanticValues.reporterMachineInstallationId
        && sameReporterSourceCustody(existing.reporterSourceCustody, semanticValues.reporterSourceCustody)
        && existing.observedRevision === semanticValues.observedRevision
        && existing.adoptedRevision === semanticValues.adoptedRevision
        && existing.state === semanticValues.state
        && existing.nextRetryAt?.getTime() === semanticValues.nextRetryAt?.getTime()
    ) return;
    const values = {
        ...semanticValues,
        reportedAt: new Date(),
        revision: addBoundedCounter(existing?.revision ?? 0, 1),
    };
    if (existing) {
        const updated = await params.tx.automationEventSourceCatalogStatus.updateMany({
            where: { ...key, revision: existing.revision },
            data: values,
        });
        if (updated.count !== 1) throw new TransactionReplayRequiredError("automation-event-source-status-conflict");
    } else {
        try {
            await params.tx.automationEventSourceCatalogStatus.create({ data: { ...key, ...values } });
        } catch (error) {
            if (isPrismaErrorCode(error, "P2002")) throw new TransactionReplayRequiredError("automation-event-source-status-conflict");
            throw error;
        }
    }
    await markAutomationSourceStatusChangedTx(params);
}

async function readPluginMaterializationRevision(tx: Tx, machineId: string): Promise<bigint | null> {
    const machine = await tx.machine.findUnique({ where: { id: machineId }, select: { pluginMaterializationRevision: true } });
    return machine?.pluginMaterializationRevision ?? null;
}

/** Sole writer for Automation-owned source and watcher-catalog summaries. */
export async function reportAutomationEventSourceStatusV1(params: Readonly<{
    accountId: string;
    caller: AutomationEventSourceStatusCallerV1;
    input: unknown;
}>): Promise<Record<string, never>> {
    const input = AutomationEventSourceStatusReportV1Schema.parse(params.input);
    const serverIdentityId = await getOrCreateServerIdentityId(process.env);
    await inTx(async (tx) => {
        // Materialization replacement deletes this reporter's status rows in the same transaction
        // that advances this revision. Capture it from the admitted Machine read so publication
        // can refuse to recreate a row the replacement already removed without a second read.
        const caller = await assertCurrentCallerMaterialization({
            tx,
            accountId: params.accountId,
            serverIdentityId,
            caller: params.caller,
        });
        const admittedMaterializationRevision = caller.pluginMaterializationRevision;
        const declarationRef = { accountId: params.caller.materializationAccountId ?? params.accountId, pluginId: params.caller.pluginId,
            version: caller.version, machineId: params.caller.machineId,
            machineInstallationId: params.caller.machineInstallationId };
        const declaration = await resolveCurrentPluginDeclarationTx({
            tx,
            ...declarationRef,
            ...(caller.declarationIntent
                ? { prefetchedIntents: new Map([[params.caller.pluginId, caller.declarationIntent]]) }
                : {}),
        });
        if (!declaration) fail("event_contribution_not_current");
        if (input.kind === "source") {
            await reportSourceStatus({
                tx,
                accountId: params.accountId,
                caller: params.caller,
                callerVersion: caller.version,
                admittedMaterializationRevision,
                input,
                declaration,
            });
            return;
        }
        await reportCatalogStatus({
            tx,
            accountId: params.accountId,
            caller: params.caller,
            callerVersion: caller.version,
            admittedMaterializationRevision,
            input,
            declaration,
        });
    }, {
        // Revision CAS preserves concurrent deltas; the publication revision comparison
        // prevents recreating status retired by materialization replacement.
        isolationLevel: "ReadCommitted",
        transactionClass: "automation-event-source-status-report",
    });
    return {};
}
