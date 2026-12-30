import type { Prisma } from '@prisma/client';
import { ActionAutomationIndexRowV1Schema, AutomationActionTriggerDefinitionEnvelopeV1Schema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { automationSubjectSharedKeyV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { automationActionTriggerConfigurationSelect, decodeAutomationActionTriggerConfiguration,
    type AutomationActionTriggerColumns } from './automationActionTriggerConfiguration';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { afterTx, type Tx } from '@/storage/inTx';
import { emitAutomationUpsert } from './automationChangePublisher';

/** The seed includes shared content only after Workflow read admission. A push to another Account leaves it out. */
export const automationActionIndexSelect = {
    id: true, accountId: true, workflowDefinitionId: true, scopeSessionId: true,
    templateVersion: true, enabled: true, deletedAt: true, updatedAt: true,
    triggers: { where: { kind: 'action' }, select: {
        id: true, kind: true, revision: true, enabled: true, deletedAt: true, definitionEnvelope: true,
        ...automationActionTriggerConfigurationSelect,
    } },
} satisfies Prisma.AutomationSelect;
type SelectedDefinition = Prisma.AutomationGetPayload<{ select: typeof automationActionIndexSelect }>;
export type AutomationActionIndexDefinition = Readonly<Omit<SelectedDefinition, 'triggers' | 'deletedAt'> & {
    deletedAt?: Date | null;
    triggers: readonly (Readonly<Pick<SelectedDefinition['triggers'][number], 'id' | 'kind' | 'revision' | 'enabled' | 'deletedAt' | 'definitionEnvelope'>>
        & AutomationActionTriggerColumns)[];
}>;
export type AutomationActionIndexRow = ReturnType<typeof ActionAutomationIndexRowV1Schema.parse>;

function readDefinitionEnvelope(raw: string | null) {
    if (raw === null) return undefined;
    try {
        const parsed = AutomationActionTriggerDefinitionEnvelopeV1Schema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : undefined;
    } catch { return undefined; }
}

/** Stored write-time reach decides shared summaries and host tuples at the same owner. */
export function canProjectSharedAutomationTriggerSummary(
    definition: Readonly<{ scopeSessionId: string | null; workflowDefinitionId: string | null }>,
    trigger: Pick<AutomationActionTriggerColumns, 'reachesOthers' | 'subjectKey' | 'subjectKind'>,
): boolean {
    return Boolean(definition.workflowDefinitionId !== null && trigger.reachesOthers && trigger.subjectKey
        && trigger.subjectKind !== 'plugin' && definition.scopeSessionId === null);
}

/** Step revisions come from W's body owner, independently of trigger-set edits. */
export async function readAutomationActionWorkflowRevisionsInTx(
    tx: Tx,
    rows: readonly AutomationActionIndexDefinition[],
    knownRevisions?: ReadonlyMap<string, number>,
): Promise<ReadonlyMap<string, number>> {
    const revisions = new Map<string, number>(knownRevisions);
    const workflowIds = [...new Set(rows.flatMap(row => row.workflowDefinitionId
        && !revisions.has(row.workflowDefinitionId)
        && row.triggers.some(trigger => trigger.kind === 'action'
            && (trigger.consentForAutomationId === null || trigger.consentForTriggerId === null || trigger.consentedWorkflowRevision === null))
        ? [row.workflowDefinitionId] : []))];
    for (const ids of portableQueryChunks({ values: workflowIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const artifacts = await tx.artifact.findMany({ where: { id: { in: [...ids] }, deletedAt: null },
            select: { id: true, bodyVersion: true } });
        for (const artifact of artifacts) revisions.set(artifact.id, artifact.bodyVersion);
    }
    return revisions;
}

/** Own and shared references share one decoder and shape; shared keys disclose no resource id. */
export function projectAutomationActionIndexRows(row: AutomationActionIndexDefinition,
    workflowRevisions: ReadonlyMap<string, number>, shared = false): AutomationActionIndexRow[] {
    if (!row.enabled || row.deletedAt != null) return [];
    const workflowId = row.workflowDefinitionId ?? row.id;
    const reference = parseWorkflowDefinitionRefV1(row.workflowDefinitionId);
    const workflowRevision = reference?.kind === 'artifact' ? workflowRevisions.get(reference.artifactId) : row.templateVersion;
    return row.triggers.flatMap(trigger => {
        if (trigger.kind !== 'action' || !trigger.enabled || trigger.deletedAt !== null) return [];
        const configuration = decodeAutomationActionTriggerConfiguration(trigger);
        const identity = { automationId: row.id, triggerId: trigger.id, triggerRevision: trigger.revision,
            workflowId, workflowRevision, ownerAccountId: row.accountId };
        if ('consentFor' in configuration) {
            return shared ? [] : [ActionAutomationIndexRowV1Schema.parse({ ...identity, workflowRevision: configuration.consentedWorkflowRevision,
                consentFor: configuration.consentFor, consentedWorkflowRevision: configuration.consentedWorkflowRevision })];
        }
        if (workflowRevision === undefined) return [];
        if (shared && !canProjectSharedAutomationTriggerSummary(row, configuration)) return [];
        const needsSharedEnvelope = configuration.reachesOthers && row.workflowDefinitionId !== null;
        const needsOwnEnvelope = !shared && !needsSharedEnvelope;
        const envelope = (needsSharedEnvelope || needsOwnEnvelope)
            ? readDefinitionEnvelope(trigger.definitionEnvelope) : undefined;
        const sharedDefinitionEnvelope = needsSharedEnvelope
            && envelope?.t === 'workflow' ? envelope.content : undefined;
        const ownDefinitionEnvelope = needsOwnEnvelope ? envelope : undefined;
        const { kind: _kind, ...matching } = configuration;
        return [ActionAutomationIndexRowV1Schema.parse({ ...identity, ...matching,
            ...(sharedDefinitionEnvelope === undefined ? {} : { sharedDefinitionEnvelope }),
            ...(ownDefinitionEnvelope === undefined ? {} : { ownDefinitionEnvelope }),
            ...(shared && configuration.subjectKey
                ? { subjectKey: automationSubjectSharedKeyV1(configuration.subjectKey, workflowId) } : {}) })];
    }).sort((left, right) => left.triggerId.localeCompare(right.triggerId));
}

export type WorkflowActionIndexChangeInput = Readonly<{
    workflowId: string;
    recipients: readonly import('@/app/changes/markAccountChanged').AccountChangePublication[];
    admittedAccountIds: readonly string[];
    /** A body writer passes its new revision without rereading its own write. */
    workflowRevision?: number;
    removed?: boolean;
    /** Grant owners publish only newly admitted or removed readers. */
    previousAccountIds?: readonly string[];
}>;

/** Batched canonical owner for folder/bulk Workflow action-index publication (1 Automation SELECT instead of N). */
export async function publishWorkflowActionIndexChangesBatchInTx(
    tx: Tx,
    inputs: readonly WorkflowActionIndexChangeInput[],
): Promise<void> {
    const activeEntries: Array<Readonly<{
        input: WorkflowActionIndexChangeInput;
        admitted: ReadonlySet<string>;
        activeRecipients: readonly import('@/app/changes/markAccountChanged').AccountChangePublication[];
    }>> = [];
    for (const input of inputs) {
        if (input.recipients.length === 0) continue;
        const admitted = new Set(input.admittedAccountIds);
        const previous = input.previousAccountIds ? new Set(input.previousAccountIds) : undefined;
        const activeRecipients = previous
            ? input.recipients.filter(recipient => previous.has(recipient.accountId) !== admitted.has(recipient.accountId))
            : input.recipients;
        if (activeRecipients.length > 0) activeEntries.push({ input, admitted, activeRecipients });
    }
    if (activeEntries.length === 0) return;

    const workflowIds = [...new Set(activeEntries.map(entry => entry.input.workflowId))];
    const definitions: SelectedDefinition[] = [];
    if (workflowIds.length === 1) {
        definitions.push(...await tx.automation.findMany({
            where: { workflowDefinitionId: workflowIds[0]!, triggers: { some: { kind: 'action' } } },
            select: automationActionIndexSelect,
        }));
    } else {
        for (const ids of portableQueryChunks({ values: workflowIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            definitions.push(...await tx.automation.findMany({
                where: { workflowDefinitionId: { in: [...ids] }, triggers: { some: { kind: 'action' } } },
                select: automationActionIndexSelect,
            }));
        }
    }
    if (definitions.length === 0) return;

    const definitionsByWorkflowId = new Map<string, SelectedDefinition[]>();
    for (const definition of definitions) {
        if (definition.workflowDefinitionId === null) continue;
        const list = definitionsByWorkflowId.get(definition.workflowDefinitionId);
        if (list) list.push(definition);
        else definitionsByWorkflowId.set(definition.workflowDefinitionId, [definition]);
    }
    const knownRevisions = new Map<string, number>();
    const defsNeedingRevision: SelectedDefinition[] = [];
    for (const { input } of activeEntries) {
        const matched = definitionsByWorkflowId.get(input.workflowId);
        if (!matched || matched.length === 0) continue;
        if (input.workflowRevision !== undefined) {
            knownRevisions.set(input.workflowId, input.workflowRevision);
        } else {
            defsNeedingRevision.push(...matched);
        }
    }
    const revisions = defsNeedingRevision.length > 0
        ? await readAutomationActionWorkflowRevisionsInTx(tx, defsNeedingRevision, knownRevisions)
        : knownRevisions;

    for (const { input, admitted, activeRecipients } of activeEntries) {
        const matched = definitionsByWorkflowId.get(input.workflowId);
        if (!matched || matched.length === 0) continue;
        const entryRevisions = input.workflowRevision === undefined ? revisions
            : new Map([[input.workflowId, input.workflowRevision]]);
        for (const definition of matched) {
            // Lazily project own/shared index rows only for recipient audiences actually present.
            let ownRows: AutomationActionIndexRow[] | undefined;
            let sharedRows: AutomationActionIndexRow[] | undefined;
            for (const recipient of activeRecipients) {
                const activeRows = recipient.accountId === definition.accountId
                    ? (ownRows ??= projectAutomationActionIndexRows(definition, entryRevisions).filter(row => !row.consentFor))
                    : (sharedRows ??= projectAutomationActionIndexRows(definition, entryRevisions, true));
                if (activeRows.length === 0) continue;
                const rows = input.removed || !admitted.has(recipient.accountId) ? [] : activeRows;
                afterTx(tx, () => emitAutomationUpsert({ accountId: recipient.accountId, automation: definition,
                    cursor: recipient.resolveCursor(), actionIndex: { automationId: definition.id, rows } }));
            }
        }
    }
}

/** Existing Artifact writers pass their already-decided audience and publication cursors. */
export async function publishWorkflowActionIndexChangedInTx(
    tx: Tx,
    input: WorkflowActionIndexChangeInput,
): Promise<void> {
    await publishWorkflowActionIndexChangesBatchInTx(tx, [input]);
}
