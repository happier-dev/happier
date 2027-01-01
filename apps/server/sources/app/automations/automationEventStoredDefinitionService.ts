import { createHash } from "node:crypto";

import { AutomationEventSourcesListInputV1Schema, type AutomationEventAdmitDefinitionSelectorV1, type AutomationEventCheckpointRetirementCandidateV1, type AutomationEventSourcesListInputV1 } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import { readAutomationEventFilterPolicyV1, AutomationEventStoredDefinitionProjectionV1Schema, AutomationEventStoredDefinitionsReadResultV1Schema, type AutomationEventStoredDefinitionsReadResultV1, type AutomationEventDeclarationReleaseV1 } from '@happier-dev/protocol/automations/event';
import { PluginWebhookInvocationReferenceV1Schema, type PluginWebhookInvocationReferenceV1 } from '@happier-dev/protocol/plugins/webhooks/deliveryV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { parseAutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1 } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { deriveAccountEncryptionCurrentnessFromRow } from "@/app/encryption/accountContentKeyAdmission";
import { listCurrentPluginWebhookEndpointTargetsTxV1, type CurrentPluginWebhookEndpointTargetV1 } from "@/app/plugins/webhooks/endpointStore";
import { validateCurrentPluginWebhookInvocationReferenceTxV1 } from "@/app/plugins/webhooks/claimStore";
import { readCurrentServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import {
    assertCurrentAutomationEventCallerMaterializationTx,
    readCurrentAutomationEventDurablePushEndpointTargetTxV1,
    resolveCurrentAutomationEventContributionsTx,
    acceptsAutomationEventDurablePushWebhookContributionV1,
    AutomationEventCurrentnessError,
    type AutomationEventCallerV1,
} from "./automationEventCurrentness";
import {
    readAutomationTriggerDefinitionBinding,
    validateAutomationTriggerDefinitionEnvelopeOuterForMode,
} from "./automationStoredContentRead";
import { readAutomationEventCatalogAccountTx } from "./automationEnabledTransition";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export type AutomationEventStoredDefinitionsReadCallerV1 = AutomationEventCallerV1;

export class AutomationEventStoredDefinitionsReadError extends Error {
    readonly code:
        | "caller_materialization_not_current"
        | "event_contribution_not_current"
        | "account_content_unavailable"
        | "definition_content_unavailable"
        | "durable_push_endpoint_context_unavailable";

    constructor(code: AutomationEventStoredDefinitionsReadError["code"]) {
        super(code);
        this.name = "AutomationEventStoredDefinitionsReadError";
        this.code = code;
    }
}

function fail(code: AutomationEventStoredDefinitionsReadError["code"]): never {
    throw new AutomationEventStoredDefinitionsReadError(code);
}

type StoredDefinitionCursor = Readonly<{
    v: 1;
    scope: string;
    revision: string;
    lastTriggerId: string;
}>;

const durableObservationWhere = {
    observationTransport: "durablePush" as const,
    webhookEndpointId: { not: null },
    observationStartsAt: { not: null },
};

function isManagedPreviewWebhookEndpoint(endpoint: CurrentPluginWebhookEndpointTargetV1): boolean {
    return endpoint.managedRepositoryHook === true;
}

function isCanonicalUnsignedRevision(value: unknown): value is string {
    return typeof value === "string" && /^(?:0|[1-9][0-9]*)$/u.test(value);
}

function scopeFingerprint(params: Readonly<{
    accountId: string;
    caller: AutomationEventStoredDefinitionsReadCallerV1;
    eventDeclarationRelease: AutomationEventDeclarationReleaseV1;
    input: Pick<AutomationEventSourcesListInputV1, "transport">;
    durablePushEndpoints?: readonly CurrentPluginWebhookEndpointTargetV1[];
}>): string {
    return createHash("sha256")
        .update(createCanonicalJsonSigningInput({
            accountId: params.accountId,
            caller: params.caller,
            eventDeclarationRelease: params.eventDeclarationRelease,
            transport: params.input.transport,
            durablePushEndpoints: params.input.transport.kind === "durablePush"
                ? params.durablePushEndpoints?.map((endpoint) => ({
                    webhookEndpointId: endpoint.webhookEndpointId,
                    revision: endpoint.revision,
                })) ?? []
                : null,
        }), "utf8")
        .digest("base64url");
}

function encodeCursor(cursor: StoredDefinitionCursor): string {
    return encodeBase64(textEncoder.encode(JSON.stringify(cursor)), "base64url");
}

function decodeCursor(cursor: string): StoredDefinitionCursor | null {
    try {
        const bytes = decodeBase64(cursor, "base64url");
        if (encodeBase64(bytes, "base64url") !== cursor) return null;
        const value: unknown = JSON.parse(textDecoder.decode(bytes));
        if (!value || typeof value !== "object" || Array.isArray(value)) return null;
        const record = value as Readonly<Record<string, unknown>>;
        if (
            Object.keys(record).length !== 4
            || record.v !== 1
            || typeof record.scope !== "string"
            || !isCanonicalUnsignedRevision(record.revision)
            || typeof record.lastTriggerId !== "string"
            || record.lastTriggerId.length === 0
        ) return null;
        const parsed: StoredDefinitionCursor = {
            v: 1,
            scope: record.scope,
            revision: record.revision,
            lastTriggerId: record.lastTriggerId,
        };
        return encodeCursor(parsed) === cursor ? parsed : null;
    } catch {
        return null;
    }
}

const activeEventDefinition = {
    automation: { enabled: true, deletedAt: null },
    enabled: true,
    deletedAt: null,
    kind: "pluginEvent",
} as const;

const machineEventTransports = ["socket", "checkpointedPull"] as const;

export async function listAssignedAutomationSourceOwnerIds(
    tx: Pick<Tx, "automationTrigger">,
    assignment: Readonly<{ machineId: string; machineInstallationId: string }>,
): Promise<readonly string[]> {
    const rows = await tx.automationTrigger.findMany({
        where: {
            ...activeEventDefinition,
            observationTransport: { in: [...machineEventTransports] },
            watcherMachineId: assignment.machineId,
            watcherMachineInstallationId: assignment.machineInstallationId,
        },
        select: { automation: { select: { accountId: true } } },
        distinct: ["automationId"],
    });
    return rows.map(({ automation }) => automation.accountId);
}

export async function listAssignedAutomationSourceMachinesForAccount(
    tx: Pick<Tx, "automationTrigger">,
    accountId: string,
): Promise<string[]> {
    const rows = await tx.automationTrigger.findMany({
        where: {
            ...activeEventDefinition,
            automation: { ...activeEventDefinition.automation, accountId },
            observationTransport: { in: [...machineEventTransports] },
            watcherMachineId: { not: null },
        },
        select: { watcherMachineId: true },
        distinct: ["watcherMachineId"],
    });
    return rows.flatMap(row => row.watcherMachineId === null ? [] : [row.watcherMachineId]);
}

function activeEventDefinitionWhere(params: Readonly<{
    accountId: string;
    caller: AutomationEventStoredDefinitionsReadCallerV1;
}>) {
    return {
        ...activeEventDefinition,
        automation: { ...activeEventDefinition.automation, accountId: params.accountId },
        eventPluginId: params.caller.pluginId,
    };
}

function assignedEventWatcherWhere(caller: AutomationEventStoredDefinitionsReadCallerV1) {
    return {
        watcherMachineId: caller.machineId,
        watcherMachineInstallationId: caller.machineInstallationId,
        watcherPluginId: caller.pluginId,
        watcherMaterializationId: caller.materializationId,
    };
}

export function readAssignedAutomationSourceTargets(definition: Readonly<{
    enabled: boolean;
    deletedAt?: Date | null;
    triggers: readonly Readonly<{
        kind: string; enabled: boolean; deletedAt: Date | null;
        observationTransport?: string | null;
        watcherMachineId?: string | null;
        watcherMachineInstallationId?: string | null;
    }>[];
}> | null): ReadonlyMap<string, string> {
    const targets = new Map<string, string>();
    if (!definition?.enabled || definition.deletedAt) return targets;
    for (const trigger of definition.triggers) {
        if (trigger.kind === "pluginEvent" && trigger.enabled && trigger.deletedAt === null
            && machineEventTransports.some(transport => transport === trigger.observationTransport)
            && trigger.watcherMachineId && trigger.watcherMachineInstallationId) {
            targets.set(JSON.stringify([trigger.watcherMachineId, trigger.watcherMachineInstallationId]), trigger.watcherMachineId);
        }
    }
    return targets;
}

function exactEventDefinitionWhere(definition: AutomationEventAdmitDefinitionSelectorV1) {
    return { id: definition.triggerId, automationId: definition.automationId,
        revision: definition.triggerRevision, sourceSelectorId: definition.sourceSelectorId };
}

function eventDefinitionWhere(params: Readonly<{
    accountId: string;
    caller: AutomationEventStoredDefinitionsReadCallerV1;
    input: Pick<AutomationEventSourcesListInputV1, "transport" | "definition">;
    previewEnvironmentId?: string;
    admittedPreviewCreate?: boolean;
    durablePushEndpointIds?: string[];
    lastTriggerId?: string;
}>) {
    const active = activeEventDefinitionWhere(params);
    const base = {
        ...active,
        ...(params.previewEnvironmentId === undefined ? {} : {
            automation: { ...active.automation, deploymentEnvironmentId: params.previewEnvironmentId,
                deploymentPreviewRole: 'preview_admission' as const },
        }),
        ...(params.lastTriggerId === undefined ? {} : { id: { gt: params.lastTriggerId } }),
        ...(params.input.definition === undefined ? {} : exactEventDefinitionWhere(params.input.definition)),
    };
    if (params.input.transport.kind === "checkpointedPull"
        || params.input.transport.kind === "socket") {
        // A signed Create can read the requester's enrolled Source after its controller moves.
        const watcher = params.previewEnvironmentId !== undefined && params.admittedPreviewCreate
            ? { watcherPluginId: params.caller.pluginId, watcherMachineId: { not: null },
                watcherMachineInstallationId: { not: null }, watcherMaterializationId: { not: null } }
            : assignedEventWatcherWhere(params.caller);
        if (params.previewEnvironmentId !== undefined && params.input.transport.kind === "checkpointedPull") {
            return {
                ...base,
                eventLocalId: GITHUB_MANAGED_PREVIEW_EVENT_LOCAL_ID_V1,
                OR: [
                    { observationTransport: "checkpointedPull" as const, ...watcher },
                    durableObservationWhere,
                ],
            };
        }
        return {
            ...base,
            observationTransport: params.input.transport.kind,
            ...watcher,
        };
    }
    return {
        ...base,
        observationTransport: "durablePush" as const,
        webhookEndpointId: { in: params.durablePushEndpointIds ?? [] },
    };
}

/** Checks the same enabled trigger and assigned observer as the Event catalog.
 * The definition contents and daemon-local occurrence never cross this read.
 */
export async function isActiveAutomationEventWatcherDefinitionTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    caller: AutomationEventStoredDefinitionsReadCallerV1;
    callerVersion: string;
    selector: AutomationEventAdmitDefinitionSelectorV1;
    previewEnvironmentId?: string;
    admittedPreviewCreate?: boolean;
}>): Promise<boolean> {
    const trigger = await params.tx.automationTrigger.findFirst({
        where: params.previewEnvironmentId === undefined ? {
            ...activeEventDefinitionWhere(params),
            ...exactEventDefinitionWhere(params.selector),
            OR: [
                { observationTransport: "checkpointedPull", ...assignedEventWatcherWhere(params.caller) },
                durableObservationWhere,
            ],
        } : eventDefinitionWhere({ ...params,
            input: { transport: { kind: "checkpointedPull" }, definition: params.selector },
        }),
        select: { observationTransport: true, webhookEndpointId: true },
    });
    if (trigger?.observationTransport === "checkpointedPull") return true;
    if (!trigger?.webhookEndpointId) return false;
    const endpoint = await readCurrentAutomationEventDurablePushEndpointTargetTxV1({
        ...params,
        webhookEndpointId: trigger.webhookEndpointId,
        purpose: "observation",
    });
    return endpoint !== null && (params.previewEnvironmentId === undefined || isManagedPreviewWebhookEndpoint(endpoint));
}

/**
 * The Event catalog owns retirement truth; a provider may only present a
 * bounded persisted checkpoint identity and later apply its incumbent row CAS.
 * A disabled Automation/trigger retains continuity. Deleted/absent triggers
 * retire independently of immutable historical Run causes.
 */
function shouldRetireCheckpoint(params: Readonly<{
    candidate: AutomationEventCheckpointRetirementCandidateV1;
    caller: AutomationEventStoredDefinitionsReadCallerV1;
    trigger: Readonly<{
        id: string;
        automationId: string;
        revision: number;
        enabled: boolean;
        deletedAt: Date | null;
        kind: string;
        eventPluginId: string | null;
        eventLocalId: string | null;
        sourceSelectorId: string | null;
        sourceContractVersion: number | null;
        automation: Readonly<{ enabled: boolean; deletedAt: Date | null }>;
    }> | undefined;
}>): boolean {
    const { trigger, candidate } = params;
    if (trigger === undefined) return true;
    if (trigger.deletedAt !== null || trigger.automation.deletedAt !== null) {
        return true;
    }
    const disabled = !trigger.automation.enabled || !trigger.enabled;
    // Pausing raises the trigger's own revision, so a disabled one is recognized without it.
    const identityMatches = trigger.automationId === candidate.automationId
        && (disabled || trigger.revision === candidate.triggerRevision)
        && trigger.kind === "pluginEvent"
        && trigger.eventPluginId === params.caller.pluginId
        && trigger.eventLocalId === candidate.eventRef.localId
        && trigger.sourceSelectorId === candidate.sourceSelectorId
        && trigger.sourceContractVersion === candidate.sourceContractVersion;
    return !identityMatches;
}

async function classifyCheckpointRetirementsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    caller: AutomationEventStoredDefinitionsReadCallerV1;
    candidates: readonly AutomationEventCheckpointRetirementCandidateV1[];
}>): Promise<readonly AutomationEventCheckpointRetirementCandidateV1[]> {
    if (params.candidates.some((candidate) => candidate.eventRef.pluginId !== params.caller.pluginId)) {
        fail("event_contribution_not_current");
    }
    if (params.candidates.length === 0) return [];
    const uniqueTriggerIds = [...new Set(params.candidates.map((candidate) => candidate.triggerId))];
    const triggersById = new Map<string, {
        id: string;
        automationId: string;
        revision: number;
        enabled: boolean;
        deletedAt: Date | null;
        kind: string;
        eventPluginId: string | null;
        eventLocalId: string | null;
        sourceSelectorId: string | null;
        sourceContractVersion: number | null;
        automation: { enabled: boolean; deletedAt: Date | null };
    }>();
    for (const ids of portableQueryChunks({ values: uniqueTriggerIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const chunkTriggers = await params.tx.automationTrigger.findMany({
            where: {
                id: { in: [...ids] },
                automation: { accountId: params.accountId },
            },
            select: {
                id: true,
                automationId: true,
                revision: true,
                enabled: true,
                deletedAt: true,
                kind: true,
                eventPluginId: true,
                eventLocalId: true,
                sourceSelectorId: true,
                sourceContractVersion: true,
                automation: { select: { enabled: true, deletedAt: true } },
            },
        });
        for (const trigger of chunkTriggers) triggersById.set(trigger.id, trigger);
    }
    return params.candidates.filter((candidate) => shouldRetireCheckpoint({
        candidate,
        caller: params.caller,
        trigger: triggersById.get(candidate.triggerId),
    }));
}

function webhookInvocationTargetsCaller(
    reference: PluginWebhookInvocationReferenceV1,
    caller: AutomationEventStoredDefinitionsReadCallerV1,
): boolean {
    return reference.target.materialization.pluginId === caller.pluginId
        && reference.target.materialization.machineId === caller.machineId
        && reference.target.machineInstallationId === caller.machineInstallationId
        && reference.target.materialization.materializationId === caller.materializationId;
}

function exactCurrentDurableEndpointMatchesInvocation(
    endpoint: CurrentPluginWebhookEndpointTargetV1 | null,
    reference: PluginWebhookInvocationReferenceV1,
): endpoint is CurrentPluginWebhookEndpointTargetV1 {
    return endpoint !== null
        && endpoint.webhookEndpointId === reference.endpoint.webhookEndpointId
        && endpoint.revision === reference.endpoint.revision
        && endpoint.webhookContribution.pluginId
            === reference.endpoint.webhookContribution.pluginId
        && endpoint.webhookContribution.localId
            === reference.endpoint.webhookContribution.localId;
}

/**
 * Canonical, caller-scoped private source-definition read. It never projects
 * plaintext to a plugin: it returns only the mode-tagged stored envelope for
 * the admitted Source and leaves unsealing to the Account crypto owner.
 */
export async function readAutomationEventStoredDefinitionsV1(params: Readonly<{
    accountId: string;
    caller: AutomationEventStoredDefinitionsReadCallerV1;
    input: unknown;
    previewEnvironmentId?: string;
    admittedPreviewCreate?: boolean;
    webhookInvocationReference?: unknown;
}>): Promise<AutomationEventStoredDefinitionsReadResultV1> {
    const input = AutomationEventSourcesListInputV1Schema.parse(params.input);
    const parsedWebhookInvocationReference = params.webhookInvocationReference === undefined
        ? null
        : PluginWebhookInvocationReferenceV1Schema.safeParse(params.webhookInvocationReference);
    if (parsedWebhookInvocationReference !== null && !parsedWebhookInvocationReference.success) {
        fail("durable_push_endpoint_context_unavailable");
    }
    const webhookInvocationReference = parsedWebhookInvocationReference?.data;
    if (webhookInvocationReference !== undefined && input.transport.kind !== "durablePush") {
        fail("durable_push_endpoint_context_unavailable");
    }
    const serverIdentityId = await readCurrentServerIdentityId();
    if (serverIdentityId === null) fail("caller_materialization_not_current");

    return await inReadSnapshot(async (tx) => {
        const { version: callerVersion, eventDeclarationRelease, declarationIntent: callerDeclarationIntent } =
            await assertCurrentAutomationEventCallerMaterializationTx({
                tx,
                accountId: params.accountId,
                serverIdentityId,
                caller: params.caller,
            });

        const listCallerEndpoints = (webhookEndpointIds?: string[]) => listCurrentPluginWebhookEndpointTargetsTxV1({
            tx,
            accountId: params.accountId,
            purpose: "observation",
            target: {
                pluginId: params.caller.pluginId,
                machineId: params.caller.machineId,
                machineInstallationId: params.caller.machineInstallationId,
                materializationId: params.caller.materializationId,
                version: callerVersion,
            },
            webhookEndpointIds,
        });
        let durablePushEndpoints: readonly CurrentPluginWebhookEndpointTargetV1[] = [];
        if (input.transport.kind === "durablePush") {
            if (webhookInvocationReference !== undefined) {
                const invocation = await validateCurrentPluginWebhookInvocationReferenceTxV1({
                    tx,
                    accountId: params.accountId,
                    reference: webhookInvocationReference,
                    serverIdentityId,
                });
                if (
                    invocation.kind !== "ready"
                    || !webhookInvocationTargetsCaller(webhookInvocationReference, params.caller)
                ) fail("durable_push_endpoint_context_unavailable");
                const endpoint = await readCurrentAutomationEventDurablePushEndpointTargetTxV1({
                    tx,
                    accountId: params.accountId,
                    webhookEndpointId: webhookInvocationReference.endpoint.webhookEndpointId,
                    caller: params.caller,
                    callerVersion,
                });
                if (!exactCurrentDurableEndpointMatchesInvocation(endpoint, webhookInvocationReference)) {
                    fail("durable_push_endpoint_context_unavailable");
                }
                durablePushEndpoints = [endpoint];
            } else {
                durablePushEndpoints = await listCallerEndpoints();
            }
        }

        // Read the Account mode, catalog revision and envelopes from the same committed snapshot.
        const account = await readAutomationEventCatalogAccountTx(tx, params.accountId);
        if (account === null) fail("account_content_unavailable");
        const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
        if (currentness.status !== "ready") fail("account_content_unavailable");

        const revision = (account.eventSourceDefinitionsRevision ?? 0n).toString();
        const scope = scopeFingerprint({
            accountId: params.accountId,
            caller: params.caller,
            eventDeclarationRelease,
            input,
            ...(input.transport.kind === "durablePush"
                ? { durablePushEndpoints }
                : {}),
        });

        // Retirement is meaningful only for the revision whose complete source
        // set the observer already adopted. Unlike an ordinary source refresh,
        // a stale retirement request must not fall through to a fresh page: it
        // carries no deletion subset for the provider's Collection CAS.
        if (
            input.checkpointRetirementCandidates !== undefined
            && input.knownRevision !== revision
        ) {
            return AutomationEventStoredDefinitionsReadResultV1Schema.parse({
                kind: "cursorStale",
                currentRevision: revision,
            });
        }
        if (input.cursor === undefined && input.knownRevision === revision) {
            const checkpointRetirements = input.checkpointRetirementCandidates === undefined
                ? undefined
                : await classifyCheckpointRetirementsTx({
                    tx,
                    accountId: params.accountId,
                    caller: params.caller,
                    candidates: input.checkpointRetirementCandidates,
                });
            return AutomationEventStoredDefinitionsReadResultV1Schema.parse({
                kind: "unchanged",
                revision,
                eventDeclarationRelease,
                scope,
                ...(checkpointRetirements === undefined ? {} : { checkpointRetirements }),
            });
        }

        let lastTriggerId: string | undefined;
        if (input.cursor !== undefined) {
            const cursor = decodeCursor(input.cursor);
            if (
                cursor === null
                || cursor.scope !== scope
                || cursor.revision !== revision
            ) {
                return AutomationEventStoredDefinitionsReadResultV1Schema.parse({
                    kind: "cursorStale",
                    currentRevision: revision,
                });
            }
            lastTriggerId = cursor.lastTriggerId;
        }

        const rows = await tx.automationTrigger.findMany({
            where: eventDefinitionWhere({
                accountId: params.accountId,
                caller: params.caller,
                input,
                ...(params.previewEnvironmentId === undefined ? {} : {
                    previewEnvironmentId: params.previewEnvironmentId,
                    ...(params.admittedPreviewCreate ? { admittedPreviewCreate: true } : {}),
                }),
                ...(input.transport.kind === "durablePush"
                    ? { durablePushEndpointIds: durablePushEndpoints.map((endpoint) => endpoint.webhookEndpointId) }
                    : {}),
                ...(lastTriggerId === undefined ? {} : { lastTriggerId }),
            }),
            orderBy: [
                { id: "asc" },
                { eventPluginId: "asc" },
                { eventLocalId: "asc" },
            ],
            take: input.pageSize + 1,
            select: {
                id: true,
                automationId: true,
                revision: true,
                eventPluginId: true,
                eventLocalId: true,
                sourceSelectorId: true,
                sourceContractVersion: true,
                observationTransport: true,
                webhookEndpointId: true,
                observationStartsAt: true,
                checkpointedPullStartsAt: true,
                watcherMachineId: true,
                watcherMachineInstallationId: true,
                watcherPluginId: true,
                watcherMaterializationId: true,
                definitionEnvelope: true,
                automation: { select: { templateCiphertext: true, templateVersion: true, workflowDefinitionId: true,
                    deploymentEnvironmentId: true, deploymentPreviewRole: true } },
            },
        });
        const pageRows = rows.slice(0, input.pageSize);
        const finitePreviewRead = params.previewEnvironmentId !== undefined && input.transport.kind === "checkpointedPull";
        if (finitePreviewRead) {
            const endpointIds = [...new Set(pageRows.flatMap((row) => row.observationTransport === "durablePush" && row.webhookEndpointId !== null
                ? [row.webhookEndpointId]
                : []))];
            if (endpointIds.length > 0) {
                durablePushEndpoints = (await listCallerEndpoints(endpointIds)).filter(isManagedPreviewWebhookEndpoint);
            }
        }
        const durablePushEndpointsById = new Map(
            durablePushEndpoints.map((endpoint) => [endpoint.webhookEndpointId, endpoint]),
        );
        const readableRows = finitePreviewRead ? pageRows.filter((row) => row.observationTransport !== "durablePush"
            || (row.webhookEndpointId !== null && durablePushEndpointsById.has(row.webhookEndpointId))) : pageRows;
        const skipMissingEvents = input.definition === undefined
            && params.previewEnvironmentId === undefined && input.transport.kind !== "durablePush";
        const contributions = await resolveCurrentAutomationEventContributionsTx({
            tx,
            accountId: params.caller.materializationAccountId ?? params.accountId,
            pluginId: params.caller.pluginId,
            version: callerVersion,
            machineId: params.caller.machineId,
            machineInstallationId: params.caller.machineInstallationId,
            skipMissingEvents,
            ...(callerDeclarationIntent
                ? { prefetchedIntents: new Map([[params.caller.pluginId, callerDeclarationIntent]]) }
                : {}),
            definitions: readableRows.map((row) => {
                if (row.eventLocalId === null || row.sourceContractVersion === null) {
                    fail("event_contribution_not_current");
                }
                return {
                    eventLocalId: row.eventLocalId,
                    sourceContractVersion: row.sourceContractVersion,
                };
            }),
        });

        const definitions = readableRows.flatMap((row) => {
            if (
                row.eventPluginId !== params.caller.pluginId
                || row.eventLocalId === null
                || row.sourceSelectorId === null
                || row.sourceContractVersion === null
                || row.definitionEnvelope === null
            ) fail("event_contribution_not_current");
            const contribution = contributions.get(row.eventLocalId);
            if (!contribution && skipMissingEvents) return [];
            if (!contribution || !contribution.payloadSchema) fail("event_contribution_not_current");
            const eventRef = { pluginId: params.caller.pluginId, localId: row.eventLocalId };
            const filterPolicy = readAutomationEventFilterPolicyV1(row.automation.workflowDefinitionId, eventRef);
            const selectedTransport = finitePreviewRead ? row.observationTransport : input.transport.kind;
            const observationTransport = selectedTransport === "checkpointedPull"
                ? (() => {
                    if (
                        row.observationTransport !== "checkpointedPull"
                        || row.watcherMachineId === null
                        || row.watcherMaterializationId === null
                    ) fail("event_contribution_not_current");
                    return {
                        kind: "checkpointedPull" as const,
                        ...(filterPolicy && row.checkpointedPullStartsAt !== null
                            ? { observationStartsAt: row.checkpointedPullStartsAt.getTime() } : {}),
                        watcherMaterializationRef: {
                            pluginId: params.caller.pluginId,
                            machineId: row.watcherMachineId,
                            materializationId: row.watcherMaterializationId,
                        },
                    };
                })()
                : selectedTransport === "socket"
                    ? (() => {
                        if (
                            row.observationTransport !== "socket"
                            || row.watcherMachineId === null
                            || row.watcherMaterializationId === null
                        ) fail("event_contribution_not_current");
                        return {
                            kind: "socket" as const,
                            watcherMaterializationRef: {
                                pluginId: params.caller.pluginId,
                                machineId: row.watcherMachineId,
                                materializationId: row.watcherMaterializationId,
                            },
                        };
                    })()
                    : (() => {
                    const endpoint = row.webhookEndpointId === null
                        ? null
                        : durablePushEndpointsById.get(row.webhookEndpointId) ?? null;
                    if (
                        row.observationTransport !== "durablePush"
                        || endpoint === null
                        || !acceptsAutomationEventDurablePushWebhookContributionV1(contribution, endpoint.webhookContribution)
                        || row.observationStartsAt === null
                        || row.watcherMachineId !== null
                        || row.watcherMachineInstallationId !== null
                        || row.watcherPluginId !== null
                        || row.watcherMaterializationId !== null
                    ) fail("event_contribution_not_current");
                    return {
                        kind: "durablePush" as const,
                        webhookEndpointId: endpoint.webhookEndpointId,
                        endpointMaterializationRef: {
                            pluginId: params.caller.pluginId,
                            machineId: params.caller.machineId,
                            materializationId: params.caller.materializationId,
                        },
                        observationStartsAt: row.observationStartsAt.getTime(),
                    };
                })();
            const binding = readAutomationTriggerDefinitionBinding({
                automationId: row.automationId,
                triggerId: row.id,
                triggerRevision: row.revision,
                triggerKind: "pluginEvent",
                triggerEventPluginId: row.eventPluginId,
                triggerEventLocalId: row.eventLocalId,
                triggerSourceSelectorId: row.sourceSelectorId,
            });
            if (binding === null) fail("definition_content_unavailable");
            const envelope = validateAutomationTriggerDefinitionEnvelopeOuterForMode({
                raw: row.definitionEnvelope,
                mode: currentness.currentness.encryptionMode,
                binding,
            });
            if (envelope.kind !== "available") fail("definition_content_unavailable");
            const observationOnly = parseAutomationObservationOnlyDefinitionV1(row.automation.templateCiphertext);
            if (observationOnly && observationOnly.templateVersion !== row.automation.templateVersion) fail("definition_content_unavailable");
            return [AutomationEventStoredDefinitionProjectionV1Schema.parse({
                ...(observationOnly ? { observationOnly: { kind: "observationOnly" } } : {}),
                ...(row.automation.deploymentPreviewRole === 'preview_admission' && row.automation.deploymentEnvironmentId
                    ? { deploymentPreview: { serverId: serverIdentityId, environmentId: row.automation.deploymentEnvironmentId } } : {}),
                automationId: row.automationId,
                triggerId: row.id,
                triggerRevision: row.revision,
                eventRef,
                ...(filterPolicy ? { filterPolicy } : {}),
                sourceSelectorId: row.sourceSelectorId,
                sourceContractVersion: row.sourceContractVersion,
                observationTransport,
                ...(observationTransport.kind === "durablePush"
                    && durablePushEndpointsById.get(observationTransport.webhookEndpointId)?.managedRepositoryHook
                    ? { managedRepositoryHook: true } : {}),
                storedDefinitionEnvelope: envelope.envelope,
                payloadSchema: contribution.payloadSchema,
                subjectServerId: serverIdentityId,
                subjectProjections: contribution.automation.subjects,
                subjectKinds: contribution.subjectKinds,
            })];
        });
        const finalRow = pageRows.at(-1);
        return AutomationEventStoredDefinitionsReadResultV1Schema.parse({
            kind: "page",
            revision,
            eventDeclarationRelease,
            scope,
            definitions,
            nextCursor: rows.length > input.pageSize && finalRow
                ? encodeCursor({
                    v: 1,
                    scope,
                    revision,
                    lastTriggerId: finalRow.id,
                })
                : null,
        });
    }, { transactionClass: "automation-event-definition-read" }).catch((error: unknown) => {
        if (error instanceof AutomationEventCurrentnessError) fail(error.code);
        throw error;
    });
}
