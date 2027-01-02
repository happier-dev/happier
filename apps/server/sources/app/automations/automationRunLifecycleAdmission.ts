import { AutomationRunLifecycleOccurrenceEvidenceV1Schema, type AutomationRunLifecycleTrigger, type AutomationRunLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationRunLifecycle';
import { parseAutomationStoredWorkflowDefinitionRecipeV2, type AutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { inReadSnapshot, type Tx } from "@/storage/inTx";
import { db } from "@/storage/db";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getDbProviderFromEnv } from "@/storage/prisma";
import {
    readWorkflowRunLifecycleExecutionSourceIdsInTx,
    resolveReadableWorkflowRunAccountsInTx,
    resolveWorkflowRunLifecycleSourceAccessInTx,
    workflowRunLifecycleSourceSelect,
} from "@/app/workflows/workflowRunAccess";
import { readWorkflowRunInvocationAttentionInTx, workflowRunFailureUnseen } from "@/app/workflows/workflowRunAttention";
import { AUTOMATION_RUN_NON_TERMINAL_STATES, AUTOMATION_RUN_TERMINAL_STATES } from "./automationTypes";
import { AutomationValidationError } from "./automationValidation";
import { automationRunCauseSelect } from "./automationPersistenceSelect";
import { admitAutomationRunsTx } from "./automationRunAdmissionService";
import type { AutomationPresetPoolSelection } from './automationPresetPoolSelection';
import { choosesComputerAtAdmission, resolveAutomationPresetPoolSelections } from './automationPresetPoolSelection';
import type { MachineDaemonPresenceSource } from '@/app/machines/machineDaemonPresence';
import { decodeAutomationRunLifecycleConfiguration } from "./automationRunLifecycleConfigurationCodec";
import {
    isAutomationOriginRunPublisherTx,
    readAutomationLifecycleOriginRunIdTx,
    readAutomationOriginTriggerIdsTx,
    readAutomationRunOriginTriggerIdsByRunIdTx,
} from "./automationTriggerCauseChain";

type LifecycleTriggerRow = Readonly<{
    id: string;
    automationId: string;
    revision: number;
    runLifecycleConfigurationJson: string | null;
}>;

type WorkflowLifecycleWatcherRow = LifecycleTriggerRow & Readonly<{
    sourceRunId: string | null;
    automation: Readonly<{ accountId: string }>;
}>;
export type WorkflowLifecyclePoolSelections = ReadonlyMap<string, ReadonlyMap<string, AutomationPresetPoolSelection>>;

const workflowLifecycleWatcherSelect = {
    id: true,
    automationId: true,
    revision: true,
    sourceRunId: true,
    runLifecycleConfigurationJson: true,
    automation: { select: { accountId: true } },
} as const;

async function reserveAndAdmitLifecycleMatchesTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
    matches: readonly Readonly<{
        row: LifecycleTriggerRow;
        evidence: AutomationRunLifecycleOccurrenceEvidenceV1;
    }>[];
}>) {
    if (params.matches.length === 0) return [];
    const reservedIds = new Set<string>();
    const idsByRevision = new Map<number, string[]>();
    for (const match of params.matches) {
        const ids = idsByRevision.get(match.row.revision);
        if (ids) ids.push(match.row.id);
        else idsByRevision.set(match.row.revision, [match.row.id]);
    }
    const supportsUpdateManyAndReturn = getDbProviderFromEnv(process.env, "postgres") !== "mysql";
    if (supportsUpdateManyAndReturn && idsByRevision.size > 1) {
        for (const chunk of portableQueryChunks({ values: params.matches, bindingsPerValue: 2, fixedBindings: 4 })) {
            const updated = await params.tx.automationTrigger.updateManyAndReturn({
                where: {
                    enabled: true,
                    deletedAt: null,
                    remainingOccurrences: 1,
                    OR: chunk.map((match) => ({ id: match.row.id, revision: match.row.revision })),
                },
                data: { remainingOccurrences: 0 },
                select: { id: true },
            });
            for (const row of updated) reservedIds.add(row.id);
        }
    } else {
        for (const [revision, ids] of idsByRevision) {
            if (supportsUpdateManyAndReturn) {
                for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 4 })) {
                    const updated = await params.tx.automationTrigger.updateManyAndReturn({
                        where: {
                            id: { in: [...chunk] },
                            revision,
                            enabled: true,
                            deletedAt: null,
                            remainingOccurrences: 1,
                        },
                        data: { remainingOccurrences: 0 },
                        select: { id: true },
                    });
                    for (const row of updated) reservedIds.add(row.id);
                }
            } else {
                for (const id of ids) {
                    const update = await params.tx.automationTrigger.updateMany({
                        where: {
                            id,
                            revision,
                            enabled: true,
                            deletedAt: null,
                            remainingOccurrences: 1,
                        },
                        data: { remainingOccurrences: 0 },
                    });
                    if (update.count === 1) reservedIds.add(id);
                }
            }
        }
    }
    const reserved = params.matches.filter(match => reservedIds.has(match.row.id));
    if (reserved.length === 0) return [];
    const results = await admitAutomationRunsTx({
        tx: params.tx,
        accountId: params.accountId,
        ...(params.presetPoolSelections ? { presetPoolSelections: params.presetPoolSelections } : {}),
        admissions: reserved.map(({ row, evidence }) => ({
            automationId: row.automationId,
            now: new Date(evidence.occurredAt),
            cause: AutomationRunCauseSchema.parse({
                kind: "trigger",
                triggerKind: "runLifecycle",
                triggerId: row.id,
                triggerRevision: row.revision,
                occurredAt: evidence.occurredAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: row.id, evidence }),
                evidence: {
                    source: evidence.source,
                    condition: evidence.condition,
                    sourceRevision: evidence.sourceRevision,
                    ...(evidence.originRunId !== undefined ? { originRunId: evidence.originRunId } : {}),
                },
            }),
        })),
    });
    const out = [];
    const ineligibleByRevision = new Map<number, string[]>();
    for (let i = 0; i < reserved.length; i += 1) {
        const { row } = reserved[i]!;
        const result = results[i]!;
        if (result.kind === "ineligible") {
            const ids = ineligibleByRevision.get(row.revision);
            if (ids) ids.push(row.id);
            else ineligibleByRevision.set(row.revision, [row.id]);
        }
        out.push({ triggerId: row.id, result });
    }
    if (ineligibleByRevision.size > 1) {
        const ineligibleEntries: Array<Readonly<{ id: string; revision: number }>> = [];
        for (const [revision, ids] of ineligibleByRevision) {
            for (const id of ids) ineligibleEntries.push({ id, revision });
        }
        for (const chunk of portableQueryChunks({ values: ineligibleEntries, bindingsPerValue: 2, fixedBindings: 2 })) {
            await params.tx.automationTrigger.updateMany({
                where: {
                    remainingOccurrences: 0,
                    OR: chunk.map((entry) => ({ id: entry.id, revision: entry.revision })),
                },
                data: { remainingOccurrences: 1 },
            });
        }
    } else {
        for (const [revision, ids] of ineligibleByRevision) {
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 3 })) {
                await params.tx.automationTrigger.updateMany({
                    where: { id: { in: [...chunk] }, revision, remainingOccurrences: 0 },
                    data: { remainingOccurrences: 1 },
                });
            }
        }
    }
    return out;
}

/** Registration uses the source's existing Account access owner, never the target's placement. */
export async function validateAutomationRunLifecycleSourceTx(tx: Tx, accountId: string, definition: AutomationRunLifecycleTrigger): Promise<void> {
    if (definition.source.kind === "workflow_run") {
        if (!await resolveWorkflowRunLifecycleSourceAccessInTx(tx, { actorAccountId: accountId, runId: definition.source.runId })) {
            throw new AutomationValidationError("source_unavailable");
        }
        // CRUD publication admission already locks this source Run before registration.
        // Catch-up therefore sees the prior retained fact or the completed transition.
        return;
    }
    if (definition.condition !== "terminal") throw new AutomationValidationError("unsupported_condition");
    const machine = await tx.machine.findFirst({ where: { id: definition.source.machineId, accountId, revokedAt: null,
        replacedByMachineId: null }, select: { id: true } });
    if (!machine) throw new AutomationValidationError("source_unavailable");
    if (definition.source.sessionId && !await tx.session.findFirst({ where: { id: definition.source.sessionId, accountId }, select: { id: true } })) {
        throw new AutomationValidationError("source_unavailable");
    }
}

/** Consumes exactly one persisted source budget through the incumbent occurrence/admission owner. */
async function admitRunLifecycleOccurrenceTx(tx: Tx, accountId: string, occurrence: AutomationRunLifecycleOccurrenceEvidenceV1,
    automationId?: string, presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>) {
    const evidence = AutomationRunLifecycleOccurrenceEvidenceV1Schema.parse(occurrence);
    const rows = await tx.automationTrigger.findMany({ where: { kind: "runLifecycle", sourceRunId: evidence.source.runId,
        ...(automationId ? { automationId } : {}),
        sourceRunMachineId: evidence.source.kind === "execution_run" ? evidence.source.machineId : null,
        enabled: true, deletedAt: null, remainingOccurrences: 1,
        automation: { accountId, enabled: true, deletedAt: null } },
        select: { id: true, automationId: true, revision: true, runLifecycleConfigurationJson: true }, orderBy: { id: "asc" } });
    if (rows.length === 0) return [];
    const originRunId = await readAutomationLifecycleOriginRunIdTx(tx, evidence);
    const originTriggerIds = await readAutomationOriginTriggerIdsTx(tx, evidence, originRunId ?? undefined);
    const canonicalSource = createCanonicalJsonSigningInput(evidence.source);
    const matches: Array<{ row: LifecycleTriggerRow; definition: AutomationRunLifecycleTrigger; evidence: AutomationRunLifecycleOccurrenceEvidenceV1 }> = [];
    for (const row of rows) {
        if (originTriggerIds.has(row.id)) continue;
        const definition = decodeAutomationRunLifecycleConfiguration(row);
        if (definition.condition !== evidence.condition
            || createCanonicalJsonSigningInput(definition.source) !== canonicalSource) continue;
        matches.push({ row, definition, evidence });
    }
    if (matches.length === 0) return [];
    await validateAutomationRunLifecycleSourceTx(tx, accountId, matches[0]!.definition);
    return reserveAndAdmitLifecycleMatchesTx({ tx, accountId, matches, presetPoolSelections });
}

/** Broad candidate read for pool placement; write-TX matching remains authoritative. */
export async function readExecutionRunLifecycleCandidateAutomationIds(params: Readonly<{
    accountId: string; machineId: string; runId: string;
}>): Promise<string[]> {
    const rows = await db.automationTrigger.findMany({ where: { kind: 'runLifecycle',
        sourceRunId: params.runId, sourceRunMachineId: params.machineId,
        enabled: true, deletedAt: null, remainingOccurrences: 1,
        automation: { accountId: params.accountId, enabled: true, deletedAt: null } },
        select: { automationId: true }, orderBy: { id: 'asc' } });
    return [...new Set(rows.map(row => row.automationId))];
}

/** Shared set-based admission for workflow_run watchers (live transition and catch-up). */
async function admitWorkflowRunLifecycleWatchersTx(
    tx: Tx,
    watchers: readonly WorkflowLifecycleWatcherRow[],
    presetPoolSelections?: WorkflowLifecyclePoolSelections,
): Promise<void> {
    if (watchers.length === 0) return;
    const watchersByRunId = new Map<string, WorkflowLifecycleWatcherRow[]>();
    for (const row of watchers) {
        if (!row.sourceRunId) continue;
        const list = watchersByRunId.get(row.sourceRunId);
        if (list) list.push(row);
        else watchersByRunId.set(row.sourceRunId, [row]);
    }
    const sourceRunIds = [...watchersByRunId.keys()];
    if (sourceRunIds.length === 0) return;

    const sourceRunSelect = {
        id: true,
        ...workflowRunLifecycleSourceSelect,
        state: true,
        revision: true,
        updatedAt: true,
        finishedAt: true,
        attentionSeenFailureAt: true,
        ...automationRunCauseSelect,
    } as const;

    const loadedSources = [];
    if (sourceRunIds.length === 1) {
        const single = await tx.automationRun.findUnique({
            where: { id: sourceRunIds[0]! },
            select: sourceRunSelect,
        });
        if (single) loadedSources.push(single);
    } else {
        for (const chunk of portableQueryChunks({ values: sourceRunIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            loadedSources.push(...await tx.automationRun.findMany({
                where: { id: { in: [...chunk] } },
                select: sourceRunSelect,
            }));
        }
    }
    const custodySources = loadedSources.filter(source => source.workflowCustodyState !== null);
    if (custodySources.length === 0) return;

    const decodedByTriggerId = new Map<string, AutomationRunLifecycleTrigger>();
    const sourcesNeedingAttention = new Set<string>();
    for (const source of custodySources) {
        if (source.state === "cancelled") continue;
        for (const row of watchersByRunId.get(source.id) ?? []) {
            let definition = decodedByTriggerId.get(row.id);
            if (!definition) {
                definition = decodeAutomationRunLifecycleConfiguration(row);
                decodedByTriggerId.set(row.id, definition);
            }
            if (definition.condition !== "terminal") {
                sourcesNeedingAttention.add(source.id);
            }
        }
    }
    const nonCancelledIds = [...sourcesNeedingAttention];
    const attentionRunIds = nonCancelledIds.length > 0
        ? await readWorkflowRunInvocationAttentionInTx(tx, nonCancelledIds)
        : new Set<string>();

    const eligibleSources = custodySources.filter(source =>
        AUTOMATION_RUN_TERMINAL_STATES.some(state => state === source.state)
        || (source.state !== "cancelled" && attentionRunIds.has(source.id)),
    );
    if (eligibleSources.length === 0) return;

    const watcherAccountIdsByRunId = new Map<string, Set<string>>();
    for (const source of eligibleSources) {
        const accounts = new Set<string>();
        for (const row of watchersByRunId.get(source.id) ?? []) accounts.add(row.automation.accountId);
        watcherAccountIdsByRunId.set(source.id, accounts);
    }
    const readableAccountsByRunId = await resolveReadableWorkflowRunAccountsInTx(
        tx,
        eligibleSources,
        watcherAccountIdsByRunId,
    );

    const authorizedSources = eligibleSources.filter(source => (readableAccountsByRunId.get(source.id)?.size ?? 0) > 0);
    if (authorizedSources.length === 0) return;

    const executionSourceIds = await readWorkflowRunLifecycleExecutionSourceIdsInTx(tx, authorizedSources);
    if (executionSourceIds.size === 0) return;
    const executionSources = authorizedSources.filter(source => executionSourceIds.has(source.id));
    const originTriggerIdsByRunId = await readAutomationRunOriginTriggerIdsByRunIdTx(
        tx,
        executionSources.map(source => source.id),
        executionSources,
    );

    const matchesByAccount = new Map<string, Array<{ row: LifecycleTriggerRow; evidence: AutomationRunLifecycleOccurrenceEvidenceV1 }>>();
    for (const source of executionSources) {
        const readableAccounts = readableAccountsByRunId.get(source.id);
        if (!readableAccounts || readableAccounts.size === 0) continue;
        const terminal = AUTOMATION_RUN_TERMINAL_STATES.some(state => state === source.state);
        const invocationAttention = source.state !== "cancelled" && attentionRunIds.has(source.id);
        const baseSource = { kind: "workflow_run", runId: source.id } as const;
        const occurredAt = source.updatedAt.getTime();
        const originTriggerIds = originTriggerIdsByRunId.get(source.id) ?? new Set<string>();
        let terminalEvidence: AutomationRunLifecycleOccurrenceEvidenceV1 | undefined;
        let attentionEvidence: AutomationRunLifecycleOccurrenceEvidenceV1 | undefined;

        for (const row of watchersByRunId.get(source.id) ?? []) {
            const accountId = row.automation.accountId;
            if (!readableAccounts.has(accountId)) continue;
            if (originTriggerIds.has(row.id)) continue;
            const definition = decodedByTriggerId.get(row.id) ?? decodeAutomationRunLifecycleConfiguration(row);
            const attention = invocationAttention || workflowRunFailureUnseen(source, accountId);
            if (definition.condition === "terminal" ? !terminal : !attention) continue;
            if (definition.source.kind !== "workflow_run" || definition.source.runId !== source.id) continue;
            let evidence = definition.condition === "terminal" ? terminalEvidence : attentionEvidence;
            if (evidence === undefined) {
                evidence = AutomationRunLifecycleOccurrenceEvidenceV1Schema.parse({
                    v: 1,
                    kind: "runLifecycle",
                    source: baseSource,
                    condition: definition.condition,
                    sourceRevision: source.revision,
                    occurredAt,
                });
                if (definition.condition === "terminal") terminalEvidence = evidence;
                else attentionEvidence = evidence;
            }
            const list = matchesByAccount.get(accountId);
            if (list) list.push({ row, evidence });
            else matchesByAccount.set(accountId, [{ row, evidence }]);
        }
    }

    for (const [accountId, matches] of matchesByAccount) {
        await reserveAndAdmitLifecycleMatchesTx({ tx, accountId, matches,
            presetPoolSelections: presetPoolSelections?.get(accountId) });
    }
}

/** Prepare readable watcher targets before a workflow write; the write transaction still matches the retained fact. */
export async function prepareWorkflowRunLifecyclePoolSelections({ runId, ...presence }: Readonly<{
    runId: string;
}> & MachineDaemonPresenceSource): Promise<WorkflowLifecyclePoolSelections> {
    // Fast-path outside inReadSnapshot: one single-statement read avoids opening a
    // RepeatableRead transaction on every workflow invocation fact and transition
    // when zero runLifecycle watchers exist for this Run.
    const candidateRows = await db.automationTrigger.findMany({
        where: {
            kind: 'runLifecycle',
            sourceRunId: runId,
            sourceRunMachineId: null,
            deletedAt: null,
            enabled: true,
            remainingOccurrences: 1,
            automation: { enabled: true, deletedAt: null },
        },
        select: {
            ...workflowLifecycleWatcherSelect,
            automation: { select: { accountId: true, templateCiphertext: true } },
        },
        orderBy: { id: 'asc' },
    });
    if (candidateRows.length === 0) return new Map();

    const watchers = await inReadSnapshot(async tx => {
        const source = await tx.automationRun.findUnique({
            where: { id: runId },
            select: {
                id: true,
                accountId: true,
                workflowCustodyState: true,
                sourceArtifactId: true,
                visibleTeamId: true,
            },
        });
        if (!source || source.workflowCustodyState === null) return [];
        const readable = (await resolveReadableWorkflowRunAccountsInTx(tx, [source],
            new Map([[source.id, new Set(candidateRows.map(row => row.automation.accountId))]]))).get(source.id);
        return candidateRows.filter(row => readable?.has(row.automation.accountId));
    });
    const requestsByAccount = new Map<string, Array<{
        automationId: string;
        requestKey: string;
        executionRecipe?: AutomationStoredWorkflowDefinitionRecipeV2;
        hasPresetTarget: boolean;
    }>>();
    for (const watcher of watchers) {
        const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(watcher.automation.templateCiphertext);
        const executionRecipe = parsed.kind === 'available' ? parsed.recipe : undefined;
        const requests = requestsByAccount.get(watcher.automation.accountId) ?? [];
        requests.push({
            automationId: watcher.automationId,
            requestKey: `${watcher.id}:${runId}`,
            ...(executionRecipe ? { executionRecipe } : {}),
            hasPresetTarget: executionRecipe !== undefined && choosesComputerAtAdmission(executionRecipe),
        });
        requestsByAccount.set(watcher.automation.accountId, requests);
    }
    const selections = new Map<string, ReadonlyMap<string, AutomationPresetPoolSelection>>();
    const pendingResolutions: Array<Promise<readonly [string, ReadonlyMap<string, AutomationPresetPoolSelection>]>> = [];
    for (const [accountId, requests] of requestsByAccount) {
        const presetRequests = requests.filter(request => request.hasPresetTarget);
        if (presetRequests.length === 0) {
            selections.set(accountId, new Map());
            continue;
        }
        pendingResolutions.push(
            resolveAutomationPresetPoolSelections({
                accountId,
                requests: presetRequests.map(({ automationId, requestKey, executionRecipe }) => ({
                    automationId,
                    requestKey,
                    ...(executionRecipe ? { executionRecipe } : {}),
                })),
                ...presence,
            }).then((resolved) => [accountId, resolved] as const),
        );
    }
    if (pendingResolutions.length > 0) {
        for (const [accountId, resolved] of await Promise.all(pendingResolutions)) {
            selections.set(accountId, resolved);
        }
    }
    return selections;
}

/** The same for every open Run on a computer that is about to be lost for good. */
export async function prepareMachineRunsEndPoolSelections({ machineId, ...presence }: Readonly<{
    machineId: string;
}> & MachineDaemonPresenceSource): Promise<WorkflowLifecyclePoolSelections> {
    const runIds = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite'
        ? (await db.automationRun.findMany({
            where: { state: { in: [...AUTOMATION_RUN_NON_TERMINAL_STATES] }, assignments: { some: { machineId } } },
            select: { id: true },
        })).map(({ id }) => id)
        : (await db.automationRunAssignment.findMany({ where: { machineId,
            run: { state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } } }, select: { runId: true } })).map(({ runId }) => runId);
    const merged = new Map<string, ReadonlyMap<string, AutomationPresetPoolSelection>>();
    for (const runId of runIds) {
        for (const [accountId, selections] of await prepareWorkflowRunLifecyclePoolSelections({ runId, ...presence })) {
            merged.set(accountId, new Map([...merged.get(accountId) ?? [], ...selections]));
        }
    }
    return merged;
}

/** FIN transition and registration catch-up both re-read the same retained facts and attention predicate. */
export async function admitWorkflowRunLifecycleAutomationRunsTx(tx: Tx, runId: string, automationId?: string,
    presetPoolSelections?: WorkflowLifecyclePoolSelections): Promise<void> {
    const watchers = await tx.automationTrigger.findMany({
        where: {
            kind: "runLifecycle",
            sourceRunId: runId,
            ...(automationId ? { automationId } : {}),
            sourceRunMachineId: null,
            deletedAt: null,
            enabled: true,
            remainingOccurrences: 1,
            automation: { enabled: true, deletedAt: null },
        },
        select: workflowLifecycleWatcherSelect,
        orderBy: { id: "asc" },
    });
    await admitWorkflowRunLifecycleWatchersTx(tx, watchers, presetPoolSelections);
}

/** Only the authenticated exact Machine publisher supplies execution-owner terminal evidence. */
export async function admitExecutionRunLifecycleAutomationRunsTx(params: Readonly<{
    tx: Tx; accountId: string; machineId: string; occurrence: AutomationRunLifecycleOccurrenceEvidenceV1;
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
}>) {
    const occurrence = AutomationRunLifecycleOccurrenceEvidenceV1Schema.parse(params.occurrence);
    if (occurrence.source.kind !== "execution_run" || occurrence.source.machineId !== params.machineId || occurrence.condition !== "terminal") {
        throw new AutomationValidationError("source_unavailable");
    }
    if (occurrence.originRunId !== undefined && !await isAutomationOriginRunPublisherTx(params.tx,
        { accountId: params.accountId, machineId: params.machineId, runId: occurrence.originRunId })) {
        throw new AutomationValidationError("source_unavailable");
    }
    return admitRunLifecycleOccurrenceTx(params.tx, params.accountId, occurrence, undefined, params.presetPoolSelections);
}

/** CRUD calls this after persistence in its transaction; it cannot miss an already satisfied FIN source. */
export async function catchUpAutomationRunLifecycleSourcesTx(tx: Tx, automationId: string,
    presetPoolSelections?: WorkflowLifecyclePoolSelections): Promise<void> {
    const watchers = await tx.automationTrigger.findMany({
        where: {
            automationId,
            kind: "runLifecycle",
            deletedAt: null,
            enabled: true,
            sourceRunMachineId: null,
            sourceRunId: { not: null },
            remainingOccurrences: 1,
            automation: { enabled: true, deletedAt: null },
        },
        select: workflowLifecycleWatcherSelect,
        orderBy: { id: "asc" },
    });
    await admitWorkflowRunLifecycleWatchersTx(tx, watchers, presetPoolSelections);
}

/** Supported Machine undo retries only the waiting registrations assigned to that restored target. */
export async function readRestoredMachineRunLifecycleCandidateAutomationIds(params: Readonly<{
    accountId: string; machineId: string;
}>): Promise<string[]> {
    const rows = await db.automationTrigger.findMany({
        where: {
            kind: 'runLifecycle', deletedAt: null, enabled: true,
            sourceRunMachineId: null, sourceRunId: { not: null }, remainingOccurrences: 1,
            automation: { accountId: params.accountId, enabled: true, deletedAt: null,
                assignments: { some: { machineId: params.machineId, enabled: true } } },
        },
        select: { automationId: true }, orderBy: { id: 'asc' },
    });
    return [...new Set(rows.map(row => row.automationId))];
}

export async function catchUpAutomationRunLifecycleSourcesForRestoredMachineTx(tx: Tx, accountId: string, machineId: string,
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>): Promise<void> {
    const watchers = await tx.automationTrigger.findMany({
        where: {
            kind: "runLifecycle",
            deletedAt: null,
            enabled: true,
            sourceRunMachineId: null,
            sourceRunId: { not: null },
            remainingOccurrences: 1,
            automation: {
                accountId,
                enabled: true,
                deletedAt: null,
                assignments: { some: { machineId, enabled: true } },
            },
        },
        select: workflowLifecycleWatcherSelect,
        orderBy: { id: "asc" },
    });
    await admitWorkflowRunLifecycleWatchersTx(tx, watchers,
        presetPoolSelections ? new Map([[accountId, presetPoolSelections]]) : undefined);
}
