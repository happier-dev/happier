import { AutomationRunLifecycleOccurrenceEvidenceV1Schema, type AutomationRunLifecycleTrigger, type AutomationRunLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationRunLifecycle';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { Tx } from "@/storage/inTx";
import { resolveWorkflowRunAccessInTx } from "@/app/workflows/workflowRunAccess";
import { readWorkflowRunInvocationAttentionInTx, workflowRunFailureUnseen } from "@/app/workflows/workflowRunAttention";
import { AUTOMATION_RUN_TERMINAL_STATES } from "./automationTypes";
import { AutomationValidationError } from "./automationValidation";
import { admitAutomationRunsTx } from "./automationRunAdmissionService";
import { decodeAutomationRunLifecycleConfiguration } from "./automationRunLifecycleConfigurationCodec";
import { isAutomationOriginRunPublisherTx, readAutomationLifecycleOriginRunIdTx, readAutomationOriginTriggerIdsTx } from "./automationTriggerCauseChain";

type LifecycleTriggerRow = Readonly<{
    id: string;
    automationId: string;
    revision: number;
    runLifecycleConfigurationJson: string | null;
}>;

async function reserveAndAdmitLifecycleMatchesTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    matches: readonly Readonly<{
        row: LifecycleTriggerRow;
        evidence: AutomationRunLifecycleOccurrenceEvidenceV1;
    }>[];
}>) {
    const reserved: typeof params.matches[number][] = [];
    for (const match of params.matches) {
        const update = await params.tx.automationTrigger.updateMany({
            where: {
                id: match.row.id,
                revision: match.row.revision,
                enabled: true,
                deletedAt: null,
                remainingOccurrences: 1,
            },
            data: { remainingOccurrences: 0 },
        });
        if (update.count === 1) reserved.push(match);
    }
    if (reserved.length === 0) return [];
    const results = await admitAutomationRunsTx({
        tx: params.tx,
        accountId: params.accountId,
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
    for (let i = 0; i < reserved.length; i += 1) {
        const { row } = reserved[i]!;
        const result = results[i]!;
        if (result.kind === "ineligible") {
            await params.tx.automationTrigger.updateMany({
                where: { id: row.id, revision: row.revision, remainingOccurrences: 0 },
                data: { remainingOccurrences: 1 },
            });
        }
        out.push({ triggerId: row.id, result });
    }
    return out;
}

/** Registration uses the source's existing Account access owner, never the target's placement. */
export async function validateAutomationRunLifecycleSourceTx(tx: Tx, accountId: string, definition: AutomationRunLifecycleTrigger): Promise<void> {
    if (definition.source.kind === "workflow_run") {
        if (!await resolveWorkflowRunAccessInTx(tx, { actorAccountId: accountId, runId: definition.source.runId })) {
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
    automationId?: string) {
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
    return reserveAndAdmitLifecycleMatchesTx({ tx, accountId, matches });
}

/** FIN transition and registration catch-up both re-read the same retained facts and attention predicate. */
export async function admitWorkflowRunLifecycleAutomationRunsTx(tx: Tx, runId: string, automationId?: string): Promise<void> {
    const watchers = await tx.automationTrigger.findMany({ where: { kind: "runLifecycle", sourceRunId: runId,
        ...(automationId ? { automationId } : {}),
        sourceRunMachineId: null, deletedAt: null, enabled: true, remainingOccurrences: 1,
        automation: { enabled: true, deletedAt: null } },
        select: { id: true, automationId: true, revision: true, runLifecycleConfigurationJson: true,
            automation: { select: { accountId: true } } },
        orderBy: { id: "asc" } });
    if (watchers.length === 0) return;
    const source = await tx.automationRun.findUnique({ where: { id: runId }, select: {
        id: true, accountId: true, state: true, revision: true, updatedAt: true, workflowCustodyState: true,
        finishedAt: true, attentionSeenFailureAt: true } });
    if (!source || source.workflowCustodyState === null) return;
    const terminal = AUTOMATION_RUN_TERMINAL_STATES.some(state => state === source.state);
    const invocationAttention = source.state !== 'cancelled' && (await readWorkflowRunInvocationAttentionInTx(tx, [runId])).has(runId);
    if (!terminal && !invocationAttention) return;
    const watchersByAccount = new Map<string, LifecycleTriggerRow[]>();
    for (const row of watchers) {
        const list = watchersByAccount.get(row.automation.accountId) ?? [];
        list.push(row);
        watchersByAccount.set(row.automation.accountId, list);
    }
    const baseSource = { kind: "workflow_run", runId } as const;
    const canonicalSource = createCanonicalJsonSigningInput(baseSource);
    const occurredAt = source.updatedAt.getTime();
    let originTriggerIds: ReadonlySet<string> | undefined;
    for (const [accountId, accountWatchers] of watchersByAccount) {
        if (!await resolveWorkflowRunAccessInTx(tx, { actorAccountId: accountId, runId })) continue;
        const attention = invocationAttention || workflowRunFailureUnseen(source, accountId);
        if (originTriggerIds === undefined) {
            const sample = AutomationRunLifecycleOccurrenceEvidenceV1Schema.parse({
                v: 1, kind: "runLifecycle", source: baseSource,
                condition: terminal ? "terminal" : "needs_attention",
                sourceRevision: source.revision, occurredAt,
            });
            const originRunId = await readAutomationLifecycleOriginRunIdTx(tx, sample);
            originTriggerIds = await readAutomationOriginTriggerIdsTx(tx, sample, originRunId ?? undefined);
        }
        const matches: Array<{ row: LifecycleTriggerRow; evidence: AutomationRunLifecycleOccurrenceEvidenceV1 }> = [];
        for (const row of accountWatchers) {
            if (originTriggerIds.has(row.id)) continue;
            const definition = decodeAutomationRunLifecycleConfiguration(row);
            if (definition.condition === "terminal" ? !terminal : !attention) continue;
            if (createCanonicalJsonSigningInput(definition.source) !== canonicalSource) continue;
            matches.push({
                row,
                evidence: AutomationRunLifecycleOccurrenceEvidenceV1Schema.parse({
                    v: 1, kind: "runLifecycle", source: baseSource,
                    condition: definition.condition, sourceRevision: source.revision, occurredAt,
                }),
            });
        }
        if (matches.length === 0) continue;
        await reserveAndAdmitLifecycleMatchesTx({ tx, accountId, matches });
    }
}

/** Only the authenticated exact Machine publisher supplies execution-owner terminal evidence. */
export async function admitExecutionRunLifecycleAutomationRunsTx(params: Readonly<{
    tx: Tx; accountId: string; machineId: string; occurrence: AutomationRunLifecycleOccurrenceEvidenceV1;
}>) {
    const occurrence = AutomationRunLifecycleOccurrenceEvidenceV1Schema.parse(params.occurrence);
    if (occurrence.source.kind !== "execution_run" || occurrence.source.machineId !== params.machineId || occurrence.condition !== "terminal") {
        throw new AutomationValidationError("source_unavailable");
    }
    if (occurrence.originRunId !== undefined && !await isAutomationOriginRunPublisherTx(params.tx,
        { accountId: params.accountId, machineId: params.machineId, runId: occurrence.originRunId })) {
        throw new AutomationValidationError("source_unavailable");
    }
    return admitRunLifecycleOccurrenceTx(params.tx, params.accountId, occurrence);
}

/** CRUD calls this after persistence in its transaction; it cannot miss an already satisfied FIN source. */
export async function catchUpAutomationRunLifecycleSourcesTx(tx: Tx, automationId: string): Promise<void> {
    const rows = await tx.automationTrigger.findMany({ where: { automationId, kind: "runLifecycle", deletedAt: null,
        enabled: true, sourceRunMachineId: null, remainingOccurrences: 1 }, select: { sourceRunId: true } });
    for (const runId of new Set(rows.flatMap(row => row.sourceRunId ? [row.sourceRunId] : []))) {
        await admitWorkflowRunLifecycleAutomationRunsTx(tx, runId, automationId);
    }
}

/** Supported Machine undo retries only the waiting registrations assigned to that restored target. */
export async function catchUpAutomationRunLifecycleSourcesForRestoredMachineTx(tx: Tx, accountId: string, machineId: string): Promise<void> {
    const rows = await tx.automationTrigger.findMany({ where: { kind: "runLifecycle", deletedAt: null,
        enabled: true, sourceRunMachineId: null, remainingOccurrences: 1,
        automation: { accountId, enabled: true, deletedAt: null,
            assignments: { some: { machineId, enabled: true } } } },
        select: { automationId: true }, distinct: ["automationId"] });
    for (const row of rows) await catchUpAutomationRunLifecycleSourcesTx(tx, row.automationId);
}
