import { resolveAutomationEventPayloadSchemaPathV1 } from '@happier-dev/protocol/automations/automationEventV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { createWorkflowReferenceMapper, rewriteWorkflowBlockReferences, rewriteWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowValueReference } from '@happier-dev/protocol/workflows/workflowReferenceV1';

import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { environmentTriggerKind, readEnvironmentScheduleAuthoring } from './environmentScheduleAuthoring';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import { createWorkflowActionTriggerEventDeclarationV1, formatWorkflowTriggerEventIdentityV1, readWorkflowSessionAttentionEventDeclarationV1, type WorkflowTriggerEventDeclarationV1 } from '@happier-dev/protocol/workflows/workflowTriggerEventReferenceV1';
import { AutomationTriggerIdSchema, type AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sameStrictJsonValue, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { AutomationTriggerDefinition, AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { resolveWorkflowProjectTargetMachineV1, type WorkflowRunsOnTargetV1, type WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import type { WorkflowIntendedTriggerV1, WorkflowTriggerAddRequestV1, WorkflowTriggerRemoveRequestV1, WorkflowTriggerSetV1, WorkflowTriggerUpdateRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { sameWorkSpendingLimitV1 } from '@happier-dev/protocol/usage/workSpendingLimitV1';
import type { AutomationV3RulePriority } from '@happier-dev/protocol/automations/automationApiV3';

import type { WorkflowTriggerWriteResult } from '@/sync/domains/workflows/workflowTriggerActions';
import { readWorkflowTriggerPostWriteFailure, readWorkflowTriggerWebhookRefusal, WORKFLOW_TRIGGER_PROJECT_REQUIRED, WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { WorkflowDraftTriggerSnapshotV1 } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import type { RoleOverrideV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { WorkflowTriggerTestSelectionV1 } from '@happier-dev/protocol/workflows/workflowTestSelectionV1';
import type { ScheduleLimit } from './ScheduleSpendingLimit';
import { authoredScheduleOverlap, buildTriggerDefinition, readTriggerWhen } from './sessionTriggerForm';

/**
 * A workflow's trigger edits while its editor is open (FIN 04 §5.4 "Save"; 07 S4): trigger edits are
 * part of the draft. Nothing is written while editing; Save writes the definition first, then this
 * delta through `workflow.trigger.remove | update | add`, each reporting its own result. A write
 * that fails leaves exactly the edits it did not apply, so **Try again** resumes from there.
 */
export type WorkflowTriggerDraftAdd = Readonly<{ clientId: string; trigger: AutomationTriggerDefinitionInput; payloadSchema?: PluginJsonSchemaV2 | null; spendingLimit?: ScheduleLimit }>;
export type WorkflowTriggerDraftUpdate = Readonly<{ trigger?: AutomationTriggerDefinition; enabled?: boolean; payloadSchema?: PluginJsonSchemaV2 | null; spendingLimit?: ScheduleLimit | null }>;

/**
 * The trigger set's own context, the same for every trigger of this workflow (04 §5.4): its Runs on
 * machine and folder, constant input values, Roles, run visibility and a suite's tests, and how its Runs queue for an
 * automation slot (Priority; Concurrency limit, where `null` clears the cap).
 */
export type WorkflowTriggerSetContextDraft = Readonly<{
    project?: WorkflowRunsOnTargetV1;
    inputs?: Readonly<Record<string, JsonValue>>;
    roleOverrides?: readonly RoleOverrideV1[];
    visibleTeamId?: string | null;
    testSelection?: WorkflowTriggerTestSelectionV1;
    priority?: AutomationV3RulePriority;
    maxActiveRuns?: number | null;
}>;

const ALL_TESTS: WorkflowTriggerTestSelectionV1 = Object.freeze({ kind: 'all' });

/** Which tests of a suite the set's triggers run, as saved or as edited; `undefined` runs them all. */
export function readWorkflowTriggerTestSelection(set: WorkflowTriggerSetV1 | null, draft: WorkflowTriggerDraft):
    Exclude<WorkflowTriggerTestSelectionV1, Readonly<{ kind: 'all' }>> | undefined {
    const selection = draft.context?.testSelection ?? set?.target?.testSelection;
    return selection?.kind === 'all' ? undefined : selection;
}

/** How the set's Runs queue, as saved or as edited: Normal and uncapped when the set never chose. */
export function readWorkflowTriggerDispatch(set: WorkflowTriggerSetV1 | null, draft: WorkflowTriggerDraft): Readonly<{
    priority: AutomationV3RulePriority;
    maxActiveRuns: number | null;
}> {
    return {
        priority: draft.context?.priority ?? set?.priority ?? 'normal',
        maxActiveRuns: draft.context?.maxActiveRuns === undefined ? set?.maxActiveRuns ?? null : draft.context.maxActiveRuns,
    };
}

export type WorkflowTriggerDraft = Readonly<{
    adds: readonly WorkflowTriggerDraftAdd[];
    updates: Readonly<Record<string, WorkflowTriggerDraftUpdate>>;
    removes: readonly AutomationTriggerId[];
    /** Pending set-level edits; absent when unchanged. */
    context?: WorkflowTriggerSetContextDraft;
}>;

export const EMPTY_WORKFLOW_TRIGGER_DRAFT: WorkflowTriggerDraft = { adds: [], updates: {}, removes: [] };

/** Local row identity shared by history snapshots; only Save updates the persisted id. */
export type WorkflowTriggerSnapshotIdentity = { clientId: string; triggerId?: AutomationTriggerId };
export type WorkflowTriggerSnapshot = Readonly<Omit<WorkflowDraftTriggerSnapshotV1, 'rows'> & {
    rows: readonly Readonly<WorkflowDraftTriggerSnapshotV1['rows'][number]>[];
}>;

/** Private inputs loaded or accepted in this editor, tied to the saved row they describe. */
export type WorkflowTriggerKnownDefinitions = ReadonlyMap<AutomationTriggerId, Readonly<{
    revision: number;
    trigger: AutomationTriggerDefinition;
}>>;

export class WorkflowTriggerSnapshotRestoreError extends Error {
    static readonly code = 'workflow_trigger_restore_requires_setup';
    readonly code = WorkflowTriggerSnapshotRestoreError.code;

    constructor() {
        super(WorkflowTriggerSnapshotRestoreError.code);
        this.name = 'WorkflowTriggerSnapshotRestoreError';
    }
}

export function readSavedTriggerDefinition(saved: WorkflowTriggerSetV1['triggers'][number],
    acknowledged?: WorkflowTriggerKnownDefinitions): AutomationTriggerDefinitionInput | null {
    switch (saved.kind) {
        case 'action': {
            const when = readTriggerWhen(saved);
            return when ? buildTriggerDefinition({ when, enabled: saved.enabled, sessionId: null }) : null;
        }
        case 'schedule': return { kind: saved.kind, schedule: saved.schedule, ...authoredScheduleOverlap(saved.overlapPolicy), ...(saved.chartRef === undefined ? {} : { chartRef: saved.chartRef }), enabled: saved.enabled };
        case 'sessionLifecycle': return { kind: saved.kind, ...(saved.subject === undefined ? {} : { subject: saved.subject }), events: saved.events,
            ...(saved.filter === undefined ? {} : { filter: saved.filter }),
            policy: saved.policy, enabled: saved.enabled };
        case 'runLifecycle': return { kind: saved.kind, source: saved.source, condition: saved.condition, enabled: saved.enabled };
        case 'prComment':
        case 'ciFailed': {
            const when = readTriggerWhen(saved);
            return when ? buildTriggerDefinition({ when, enabled: saved.enabled, sessionId: saved.sourceSessionId }) : null;
        }
        case 'pluginEvent': {
            const accepted = acknowledged?.get(saved.id);
            return accepted?.revision === saved.revision ? { ...accepted.trigger, enabled: saved.enabled } : null;
        }
    }
}

function readSpendingLimit(
    trigger: Readonly<{ kind: string }> | null,
    draftLimit: ScheduleLimit | null | undefined,
    savedLimit?: ScheduleLimit,
): ScheduleLimit | null {
    if (trigger?.kind !== 'schedule') return null;
    return draftLimit === undefined ? savedLimit ?? null : draftLimit;
}

/** Capture desired rows and context, rather than the delta that a Save acknowledges. */
export function captureWorkflowTriggerSnapshot(
    set: WorkflowTriggerSetV1 | null,
    draft: WorkflowTriggerDraft,
    identify: (clientId: string, triggerId?: AutomationTriggerId) => WorkflowTriggerSnapshotIdentity,
    acknowledged?: WorkflowTriggerKnownDefinitions,
): WorkflowTriggerSnapshot {
    const rows: WorkflowTriggerSnapshot['rows'][number][] = [];
    const removedIds = draft.removes.length > 0 ? new Set(draft.removes) : null;
    for (const saved of set?.triggers ?? []) {
        if (removedIds?.has(saved.id)) continue;
        const update = draft.updates[saved.id];
        const enabled = update?.enabled ?? saved.enabled;
        const trigger = update?.trigger ? { ...update.trigger, enabled } : readSavedTriggerDefinition(saved, acknowledged);
        const spendingLimit = readSpendingLimit(trigger, update?.spendingLimit, set?.context?.spendingLimits?.[saved.id]);
        rows.push({ identity: identify(`saved:${saved.id}`, saved.id), trigger: trigger ? { ...trigger, enabled } : null, enabled,
            ...(spendingLimit === null ? {} : { spendingLimit }),
            ...(update?.payloadSchema !== undefined ? { payloadSchema: update.payloadSchema }
                : saved.kind === 'pluginEvent' && (!update?.trigger || update.trigger.kind === 'pluginEvent'
                    && sameStrictJsonValue(update.trigger.eventRef, saved.eventRef)) ? { payloadSchema: saved.payloadSchema ?? null } : {}) });
    }
    for (const add of draft.adds) rows.push({ identity: identify(add.clientId), trigger: add.trigger, enabled: add.trigger.enabled,
        ...(add.payloadSchema === undefined ? {} : { payloadSchema: add.payloadSchema }),
        ...(add.spendingLimit === undefined ? {} : { spendingLimit: add.spendingLimit }) });
    // Before a set exists, Where remains the editor's default; history must not turn it into an override.
    const roleOverrides = draft.context?.roleOverrides ?? set?.context?.roleOverrides;
    const visibleTeamId = draft.context?.visibleTeamId === undefined ? set?.context?.visibleTeamId : draft.context.visibleTeamId;
    const testSelection = readWorkflowTriggerTestSelection(set, draft);
    const priority = draft.context?.priority ?? set?.priority;
    const maxActiveRuns = draft.context?.maxActiveRuns === undefined ? set?.maxActiveRuns : draft.context.maxActiveRuns;
    return { rows, project: draft.context?.project ?? set?.project ?? null, inputs: draft.context?.inputs ?? set?.context?.inputs ?? {},
        ...(roleOverrides === undefined ? {} : { roleOverrides: [...roleOverrides] }),
        ...(visibleTeamId === undefined ? {} : { visibleTeamId }),
        ...(testSelection === undefined ? {} : { testSelection }),
        ...(priority === undefined ? {} : { priority }),
        ...(maxActiveRuns === undefined ? {} : { maxActiveRuns }) };
}

/** The saved set runs on a computer, but the last one it had is gone. */
export function hasNoAssignedComputer(set: WorkflowTriggerSetV1 | null): boolean {
    const workspace = set?.context?.workspace;
    return set?.executionPlacement === 'machine' && set.placements?.length === 0
        && workspace !== undefined && workspace.sessionPlacement === undefined && set.context?.presetTarget === undefined;
}

export function readWorkflowTriggerRunsOn(set: WorkflowTriggerSetV1 | null, draft: WorkflowTriggerDraft,
    where: WorkflowRunsOnTargetV1 | null): WorkflowRunsOnTargetV1 | null {
    if (set?.deploymentEnvironment) return set.project ?? null;
    return draft.context?.project ?? set?.project ?? (hasNoAssignedComputer(set) ? null : where);
}

function readTriggerPlace(project: WorkflowRunsOnTargetV1) {
    const { machineId = null, directory, sessionPlacement } = resolveWorkflowProjectTargetMachineV1(project);
    // A plain Machine choice says no more than the Machine id beside it.
    const plainMachine = sessionPlacement?.kind === 'machine' && sessionPlacement.projectFiles === undefined;
    return { machineId, directory, placement: sessionPlacement === undefined || plainMachine ? null : sessionPlacement };
}

/** Whether Runs start in the same place: Machine, folder and any saved cloud computer or Machine Pool. */
export function isSameWorkflowTriggerPlace(left: WorkflowRunsOnTargetV1, right: WorkflowRunsOnTargetV1): boolean {
    return sameStrictJsonValue(readTriggerPlace(left), readTriggerPlace(right));
}

/**
 * The saved set owns where its triggers run. When the workflow's Where changes, a set that ran there moves with it;
 * one that was given its own place stays, and the editor shows that place.
 */
export function moveWorkflowTriggersWithWhere(set: WorkflowTriggerSetV1 | null, snapshot: WorkflowTriggerSnapshot,
    before: WorkflowTriggerProjectV1 | null, next: WorkflowTriggerProjectV1 | null): WorkflowTriggerSnapshot {
    if (snapshot.project === null || before === null || next === null) return snapshot;
    // An Environment, a Home service or a Session decides where these run.
    if (set?.deploymentEnvironment || set?.executionPlacement === 'cloud' || set?.scopeSessionId) return snapshot;
    return isSameWorkflowTriggerPlace(snapshot.project, before) && !isSameWorkflowTriggerPlace(before, next)
        ? { ...snapshot, project: next } : snapshot;
}

/** Rebase a history snapshot onto the current saved set after any successful writes. */
export function restoreWorkflowTriggerSnapshot(set: WorkflowTriggerSetV1 | null, snapshot: WorkflowTriggerSnapshot,
    acknowledged?: WorkflowTriggerKnownDefinitions): WorkflowTriggerDraft {
    const adds: WorkflowTriggerDraftAdd[] = [];
    const updates: Record<string, WorkflowTriggerDraftUpdate> = {};
    const retained = new Set<AutomationTriggerId>();
    const savedById = set?.triggers.length ? new Map(set.triggers.map((candidate) => [candidate.id, candidate] as const)) : null;
    for (const row of snapshot.rows) {
        const saved = row.identity.triggerId === undefined ? undefined : savedById?.get(row.identity.triggerId);
        if (!saved) {
            if (!row.trigger) throw new WorkflowTriggerSnapshotRestoreError();
            adds.push({ clientId: row.identity.clientId, trigger: row.trigger,
                ...(row.payloadSchema === undefined ? {} : { payloadSchema: row.payloadSchema }),
                ...(row.spendingLimit === undefined ? {} : { spendingLimit: row.spendingLimit }) });
            continue;
        }
        retained.add(saved.id);
        const update: { -readonly [Key in keyof WorkflowTriggerDraftUpdate]: WorkflowTriggerDraftUpdate[Key] } = {};
        if (row.enabled !== saved.enabled) update.enabled = row.enabled;
        if (row.trigger) {
            const { enabled: _enabled, ...trigger } = row.trigger;
            const savedInput = readSavedTriggerDefinition(saved, acknowledged);
            const { enabled: _savedEnabled, ...savedDefinition } = savedInput ?? { enabled: saved.enabled };
            if (!sameStrictJsonValue(trigger, savedDefinition)) update.trigger = trigger;
        }
        if (row.trigger?.kind === 'schedule') {
            const savedLimit = readSpendingLimit(saved, undefined, set?.context?.spendingLimits?.[saved.id]);
            const spendingLimit = row.spendingLimit ?? null;
            if (!sameWorkSpendingLimitV1(savedLimit, spendingLimit)) update.spendingLimit = spendingLimit;
        }
        if (update.trigger?.kind === 'pluginEvent' && row.payloadSchema !== undefined) update.payloadSchema = row.payloadSchema;
        if (Object.keys(update).length) updates[saved.id] = update;
    }
    const context: { -readonly [Key in keyof WorkflowTriggerSetContextDraft]: WorkflowTriggerSetContextDraft[Key] } = {};
    if (snapshot.project && !sameStrictJsonValue(snapshot.project, set?.project)) context.project = snapshot.project;
    if (!sameStrictJsonValue(snapshot.inputs, set?.context?.inputs ?? {})) context.inputs = snapshot.inputs;
    if (!sameStrictJsonValue(snapshot.roleOverrides ?? [], set?.context?.roleOverrides ?? [])) context.roleOverrides = snapshot.roleOverrides ?? [];
    if ((snapshot.visibleTeamId ?? null) !== (set?.context?.visibleTeamId ?? null)) context.visibleTeamId = snapshot.visibleTeamId ?? null;
    const testSelection = snapshot.testSelection ?? ALL_TESTS;
    if (!sameStrictJsonValue(testSelection, set?.target?.testSelection ?? ALL_TESTS)) context.testSelection = testSelection;
    if ((snapshot.priority ?? 'normal') !== (set?.priority ?? 'normal')) context.priority = snapshot.priority ?? 'normal';
    if ((snapshot.maxActiveRuns ?? null) !== (set?.maxActiveRuns ?? null)) context.maxActiveRuns = snapshot.maxActiveRuns ?? null;
    return { adds, updates, removes: (set?.triggers ?? []).filter((saved) => !retained.has(saved.id)).map((saved) => saved.id),
        ...(Object.keys(context).length ? { context } : {}) };
}

export function isWorkflowTriggerDraftDirty(draft: WorkflowTriggerDraft): boolean {
    return draft.adds.length > 0 || draft.removes.length > 0 || Object.keys(draft.updates).length > 0
        || draft.context !== undefined;
}

export type WorkflowTriggerDraftEdit =
    | (Readonly<{ kind: 'add'; spendingLimit?: ScheduleLimit | null }> & Omit<WorkflowTriggerDraftAdd, 'spendingLimit'>)
    | (Readonly<{ kind: 'update'; triggerId: AutomationTriggerId }> & WorkflowTriggerDraftUpdate)
    | Readonly<{ kind: 'remove'; triggerId: AutomationTriggerId }>
    | Readonly<{ kind: 'discardAdd'; clientId: string }>
    | Readonly<{ kind: 'discardWhen'; triggerId: AutomationTriggerId; wasSchedule: boolean }>
    | Readonly<{ kind: 'setContext'; context: WorkflowTriggerSetContextDraft }>;

export function editWorkflowTriggerDraft(draft: WorkflowTriggerDraft, edit: WorkflowTriggerDraftEdit): WorkflowTriggerDraft {
    switch (edit.kind) {
        case 'add': {
            const previous = draft.adds.find((add) => add.clientId === edit.clientId);
            const payloadSchema = edit.payloadSchema !== undefined ? edit.payloadSchema
                : previous?.trigger.kind === 'pluginEvent' && edit.trigger.kind === 'pluginEvent'
                    && sameStrictJsonValue(previous.trigger.eventRef, edit.trigger.eventRef) ? previous.payloadSchema : undefined;
            const spendingLimit = readSpendingLimit(edit.trigger, edit.spendingLimit, previous?.spendingLimit);
            const next = { clientId: edit.clientId, trigger: edit.trigger,
                ...(payloadSchema === undefined ? {} : { payloadSchema }),
                ...(spendingLimit === null ? {} : { spendingLimit }) };
            return {
                ...draft,
                adds: previous
                    ? draft.adds.map((add) => (add.clientId === edit.clientId ? next : add))
                    : [...draft.adds, next],
            };
        }
        case 'discardAdd':
            return { ...draft, adds: draft.adds.filter((add) => add.clientId !== edit.clientId) };
        case 'discardWhen': {
            const previous = draft.updates[edit.triggerId];
            if (!previous) return draft;
            const { [edit.triggerId]: _dropped, ...updates } = draft.updates;
            const retained = {
                ...(previous.enabled === undefined ? {} : { enabled: previous.enabled }),
                ...(!edit.wasSchedule || previous.spendingLimit === undefined ? {} : { spendingLimit: previous.spendingLimit }),
            };
            return { ...draft, updates: Object.keys(retained).length ? { ...updates, [edit.triggerId]: retained } : updates };
        }
        case 'setContext':
            return { ...draft, context: { ...draft.context, ...edit.context } };
        case 'update': {
            const previous = draft.updates[edit.triggerId] ?? {};
            const { payloadSchema: previousSchema, spendingLimit: previousLimit, ...previousDefinition } = previous;
            const spendingLimit = edit.trigger !== undefined && edit.trigger.kind !== 'schedule' ? undefined
                : edit.spendingLimit === undefined ? previousLimit : edit.spendingLimit;
            const payloadSchema = edit.payloadSchema !== undefined ? edit.payloadSchema
                : edit.trigger === undefined || previous.trigger?.kind === 'pluginEvent' && edit.trigger.kind === 'pluginEvent'
                    && sameStrictJsonValue(previous.trigger.eventRef, edit.trigger.eventRef) ? previousSchema : undefined;
            return {
                ...draft,
                updates: {
                    ...draft.updates,
                    [edit.triggerId]: {
                        ...previousDefinition,
                        ...(payloadSchema === undefined ? {} : { payloadSchema }),
                        ...(spendingLimit === undefined ? {} : { spendingLimit }),
                        ...(edit.trigger === undefined ? {} : { trigger: edit.trigger }),
                        ...(edit.enabled === undefined ? {} : { enabled: edit.enabled }),
                    },
                },
            };
        }
        case 'remove': {
            const { [edit.triggerId]: _dropped, ...updates } = draft.updates;
            return {
                ...draft,
                updates,
                removes: draft.removes.includes(edit.triggerId) ? draft.removes : [...draft.removes, edit.triggerId],
            };
        }
    }
}

/**
 * One row of the Runs automatically section: a saved trigger as edited, or a new one. `trigger` is
 * what the row reads; a saved plugin-event trigger keeps its private configuration in its envelope.
 * Its row editor reads that exact envelope and uses the canonical Event setup flow to reconfigure it.
 */
export type WorkflowTriggerRowModel = (
    | Readonly<{ kind: 'saved'; key: string; triggerId: AutomationTriggerId; savedTrigger: WorkflowTriggerSetV1['triggers'][number];
        trigger: ScheduleCarrier; schedule: WorkflowScheduleTrigger | null; enabled: boolean; changed: boolean }>
    | Readonly<{ kind: 'new'; key: string; clientId: string; trigger: AutomationTriggerDefinitionInput; schedule: WorkflowScheduleTrigger | null; enabled: boolean }>
) & Readonly<{ effectiveEnabled: boolean; payloadSchema: PluginJsonSchemaV2 | null; spendingLimit: ScheduleLimit | null }>;

export type WorkflowScheduleTrigger = Extract<AutomationTriggerDefinition, Readonly<{ kind: 'schedule' }>>;

type ScheduleCarrier = AutomationTriggerDefinitionInput | AutomationTriggerDefinition | WorkflowTriggerSetV1['triggers'][number];

function readSchedule(trigger: ScheduleCarrier): WorkflowScheduleTrigger | null {
    return trigger.kind === 'schedule' ? { kind: 'schedule', schedule: trigger.schedule } : null;
}

export function projectWorkflowTriggerRows(set: WorkflowTriggerSetV1 | null, draft: WorkflowTriggerDraft): readonly WorkflowTriggerRowModel[] {
    const rows: WorkflowTriggerRowModel[] = [];
    const removedIds = draft.removes.length > 0 ? new Set(draft.removes) : null;
    const setEnabled = set?.enabled !== false;
    for (const saved of set?.triggers ?? []) {
        if (removedIds?.has(saved.id)) continue;
        const update = draft.updates[saved.id];
        const source = update?.trigger ?? saved;
        rows.push({
            kind: 'saved',
            key: `saved:${saved.id}`,
            triggerId: saved.id,
            savedTrigger: saved,
            trigger: source,
            spendingLimit: readSpendingLimit(source, update?.spendingLimit, set?.context?.spendingLimits?.[saved.id]),
            payloadSchema: update?.payloadSchema !== undefined ? update.payloadSchema
                : source.kind === 'pluginEvent' && saved.kind === 'pluginEvent' && sameStrictJsonValue(saved.eventRef, source.eventRef)
                    ? saved.payloadSchema ?? null : null,
            schedule: readSchedule(source),
            enabled: update?.enabled ?? saved.enabled,
            effectiveEnabled: setEnabled && (update?.enabled ?? saved.enabled),
            changed: update !== undefined,
        });
    }
    for (const add of draft.adds) {
        rows.push({
            kind: 'new',
            key: `new:${add.clientId}`,
            clientId: add.clientId,
            trigger: add.trigger,
            spendingLimit: add.spendingLimit ?? null,
            payloadSchema: add.payloadSchema ?? null,
            schedule: readSchedule(add.trigger),
            enabled: add.trigger.enabled,
            effectiveEnabled: setEnabled && add.trigger.enabled,
        });
    }
    return rows;
}

/** Preserve operands whose source still exists and move the ones the replacement can supply. */
export function rebindWorkflowTriggerEventValues(
    definition: WorkflowEditorDraft,
    set: WorkflowTriggerSetV1 | null,
    before: WorkflowTriggerDraft,
    after: WorkflowTriggerDraft,
): WorkflowEditorDraft {
    if (!set || !Object.values(after.updates).some(update => update.trigger?.kind === 'pluginEvent')) return definition;
    const changes = new Map<string, { event: PluginContributionIdentityV1; before: PluginJsonSchemaV2; after: PluginJsonSchemaV2 } | null>();
    const nextRows = projectWorkflowTriggerRows(set, after);
    const previousRows = new Map(projectWorkflowTriggerRows(set, before).map(row => [row.key, row]));
    const retainedEvents = new Set(nextRows.flatMap(row => row.trigger.kind === 'pluginEvent'
        ? [formatWorkflowTriggerEventIdentityV1(row.trigger.eventRef)] : []));
    for (const row of nextRows) {
        const previous = previousRows.get(row.key);
        if (row.kind !== 'saved' || row.trigger.kind !== 'pluginEvent' || previous?.trigger.kind !== 'pluginEvent') continue;
        const key = formatWorkflowTriggerEventIdentityV1(previous.trigger.eventRef);
        if (retainedEvents.has(key)) continue;
        const event = row.trigger.eventRef;
        const existing = changes.get(key);
        if (!row.payloadSchema || !previous.payloadSchema || event.pluginId !== previous.trigger.eventRef.pluginId
            || existing === null || (existing !== undefined && !sameStrictJsonValue(existing.event, event))) {
            changes.set(key, null);
        } else {
            changes.set(key, { event, before: previous.payloadSchema, after: row.payloadSchema });
        }
    }
    if (!Array.from(changes.values()).some(Boolean)) return definition;

    const keep = <T>(value: T): T => value;
    const reference = (value: WorkflowValueReference): WorkflowValueReference => {
        if (value.kind !== 'trigger_event' || !value.path.length || value.path.some(segment => typeof segment !== 'string')) return value;
        const change = changes.get(formatWorkflowTriggerEventIdentityV1(value.event));
        if (!change) return value;
        const pointer = '/' + value.path.map(segment => String(segment).replace(/~/gu, '~0').replace(/\//gu, '~1')).join('/');
        const beforeField = resolveAutomationEventPayloadSchemaPathV1(change.before, pointer);
        const afterField = resolveAutomationEventPayloadSchemaPathV1(change.after, pointer);
        return beforeField.length > 0 && sameStrictJsonValue(beforeField, afterField) ? { ...value, event: change.event } : value;
    };
    const next = rewriteWorkflowBlocks(definition, block => {
        let changed = false;
        const rewritten = rewriteWorkflowBlockReferences(block, {
            producer: keep, inputName: keep, child: keep,
            reference: value => {
                const replacement = reference(value);
                changed ||= replacement !== value;
                return replacement;
            },
        });
        return changed ? rewritten : block;
    });
    const observation = definition.observationFingerprint;
    if (observation === undefined) return next;
    const mapped = createWorkflowReferenceMapper({ reference, producer: keep }).reference(observation);
    return mapped === observation ? next : { ...next, observationFingerprint: mapped };
}

/** One draft membership projection supplies both editor validation and save intent. */
export function projectWorkflowTriggerEvents(set: WorkflowTriggerSetV1 | null, draft: WorkflowTriggerDraft): Readonly<{
    triggerEvents: readonly WorkflowTriggerEventDeclarationV1[];
    intendedTriggers: readonly WorkflowIntendedTriggerV1[];
    replacedTriggerEvents: readonly PluginContributionIdentityV1[];
}> {
    const triggerEvents: WorkflowTriggerEventDeclarationV1[] = [];
    const intendedTriggers: WorkflowIntendedTriggerV1[] = [];
    const replacedTriggerEvents: PluginContributionIdentityV1[] = [];
    for (const row of projectWorkflowTriggerRows(set, draft)) {
        const trigger = row.trigger;
        if (row.kind === 'saved' && row.savedTrigger.kind === 'pluginEvent'
            && (trigger.kind !== 'pluginEvent' || !sameStrictJsonValue(row.savedTrigger.eventRef, trigger.eventRef))) {
            replacedTriggerEvents.push(row.savedTrigger.eventRef);
        }
        if (trigger.kind === 'action' && 'phase' in trigger) {
            triggerEvents.push(createWorkflowActionTriggerEventDeclarationV1(trigger.phase));
            intendedTriggers.push({ kind: trigger.kind, phase: trigger.phase, actionIds: trigger.actionIds });
            continue;
        }
        if (trigger.kind === 'sessionLifecycle' && 'events' in trigger) {
            const attention = readWorkflowSessionAttentionEventDeclarationV1(trigger);
            if (attention) {
                triggerEvents.push(attention);
                intendedTriggers.push({ kind: trigger.kind, events: trigger.events });
            }
            continue;
        }
        if (trigger.kind !== 'pluginEvent') continue;
        triggerEvents.push({ event: trigger.eventRef, payloadSchema: row.payloadSchema });
        if ('observationTransport' in trigger) {
            intendedTriggers.push('homeViewCheck' in trigger
                ? { kind: 'pluginEvent', eventRef: trigger.eventRef, observationTransport: trigger.observationTransport, homeViewCheck: trigger.homeViewCheck }
                : { kind: 'pluginEvent', eventRef: trigger.eventRef, observationTransport: trigger.observationTransport });
        } else if (row.kind === 'saved' && set) {
            intendedTriggers.push({ kind: 'pluginEvent', automationId: set.automationId, triggerId: row.triggerId, eventRef: trigger.eventRef });
        }
    }
    return { triggerEvents, intendedTriggers, replacedTriggerEvents };
}

export type WorkflowTriggerWriter = Readonly<{
    add: (request: WorkflowTriggerAddRequestV1, clientId: string) => Promise<WorkflowTriggerWriteResult>;
    update: (request: WorkflowTriggerUpdateRequestV1) => Promise<WorkflowTriggerWriteResult>;
    remove: (request: WorkflowTriggerRemoveRequestV1 & Readonly<{ triggerId: AutomationTriggerId }>) => Promise<WorkflowTriggerWriteResult>;
}>;

export type WorkflowTriggerSaveResult =
    | Readonly<{ kind: 'saved'; set: WorkflowTriggerSetV1 | null }>
    | Readonly<{ kind: 'stale'; set: WorkflowTriggerSetV1 | null }>
    | Readonly<{ kind: 'failed'; set: WorkflowTriggerSetV1 | null; remaining: WorkflowTriggerDraft; error: unknown }>;

/** The suite's tests are part of what the set starts. */
function triggerSetTarget(workflow: string, testSelection: WorkflowTriggerTestSelectionV1) {
    return { kind: 'workflow' as const, ref: workflow, ...(testSelection.kind === 'all' ? {} : { testSelection }) };
}

function triggerSetContextPatch(context: WorkflowTriggerSetContextDraft, workflow: string) {
    return {
        ...(context.testSelection === undefined ? {} : { target: triggerSetTarget(workflow, context.testSelection) }),
        ...(context.project === undefined ? {} : { project: context.project }),
        ...(context.inputs === undefined ? {} : { inputs: { ...context.inputs } }),
        ...(context.roleOverrides === undefined ? {} : { roleOverrides: [...context.roleOverrides] }),
        ...(context.visibleTeamId === undefined ? {} : { visibleTeamId: context.visibleTeamId }),
        ...(context.priority === undefined ? {} : { priority: context.priority }),
        ...(context.maxActiveRuns === undefined ? {} : { maxActiveRuns: context.maxActiveRuns }),
    };
}

/** An Account addition keeps the trigger set's place, or starts at the Workflow's authored place. */
export function readWorkflowTriggerAddPlacement(
    set: WorkflowTriggerSetV1 | null,
    authoredProject: WorkflowRunsOnTargetV1 | null | undefined,
    sessionScoped: boolean,
    draftContextProject?: WorkflowRunsOnTargetV1,
): Readonly<{ kind: 'resolved'; project: WorkflowRunsOnTargetV1 | undefined }>
    | Readonly<{ kind: 'required'; error: WorkflowActionError }> {
    if (sessionScoped) return { kind: 'resolved', project: draftContextProject };
    const project = set?.project ?? draftContextProject ?? authoredProject;
    if (project) return { kind: 'resolved', project };
    return { kind: 'required', error: new WorkflowActionError({
        message: WORKFLOW_TRIGGER_PROJECT_REQUIRED,
        rawCode: WORKFLOW_TRIGGER_PROJECT_REQUIRED,
    }) };
}

export function resolveWorkflowTriggerAddProject(
    set: WorkflowTriggerSetV1 | null,
    authoredProject: WorkflowRunsOnTargetV1 | null | undefined,
    sessionScoped: boolean,
    draftContextProject?: WorkflowRunsOnTargetV1,
): WorkflowRunsOnTargetV1 | undefined {
    const placement = readWorkflowTriggerAddPlacement(set, authoredProject, sessionScoped, draftContextProject);
    if (placement.kind === 'required') throw placement.error;
    return placement.project;
}

/**
 * Writes the delta, one Action at a time: removals, then changes, then additions. Each write
 * carries the set revision the previous one returned. The first Account trigger defaults to the
 * editor's Where (`project`, 04 §5.4 Runs on). Session placement defaults at the Session Action.
 */
export async function saveWorkflowTriggerDraft(params: Readonly<{
    workflow: string;
    project: WorkflowTriggerProjectV1 | null;
    scheduleEnvironment?: Parameters<typeof readEnvironmentScheduleAuthoring>[0];
    shareDeployTrigger?: boolean;
    lifetimeSession?: Extract<WorkflowTriggerAddRequestV1, { observationOnly?: never }>['lifetimeSession'];
    set: WorkflowTriggerSetV1 | null;
    draft: WorkflowTriggerDraft;
    writer: WorkflowTriggerWriter;
    isCurrent?: () => boolean;
    onAcknowledged?: (edit: WorkflowTriggerDraftEdit, triggerId: AutomationTriggerId | undefined,
        set: WorkflowTriggerSetV1 | null, postWriteFailure?: WorkflowTriggerWriteResult['postWriteFailure']) => void;
}>): Promise<WorkflowTriggerSaveResult> {
    let set = params.set;
    let remaining = params.draft;
    try {
        for (const triggerId of params.draft.removes) {
            if (params.isCurrent?.() === false) return { kind: 'stale', set };
            const receipt = set === null ? undefined : await params.writer.remove({ automationId: set.automationId, triggerId });
            if (receipt) set = receipt.set;
            remaining = { ...remaining, removes: remaining.removes.filter((id) => id !== triggerId) };
            params.onAcknowledged?.({ kind: 'remove', triggerId }, undefined, set, receipt?.postWriteFailure);
        }
        for (const [triggerId, update] of Object.entries(params.draft.updates)) {
            if (params.isCurrent?.() === false) return { kind: 'stale', set };
            const savedTriggerId = AutomationTriggerIdSchema.parse(triggerId);
            // An occurrence can arrive as soon as the switch commits. Keep its edited inputs in that write.
            const appliesToEnabledTrigger = update.enabled ?? (update.trigger?.kind === 'pluginEvent' && set?.triggers.some(
                row => row.id === triggerId && row.enabled,
            ));
            const armingContext = appliesToEnabledTrigger && remaining.context?.inputs !== undefined ? remaining.context : undefined;
            let receipt: WorkflowTriggerWriteResult | undefined;
            if (set !== null && (update.trigger !== undefined || update.enabled !== undefined || update.spendingLimit !== undefined)) {
                receipt = await params.writer.update({
                    automationId: set.automationId,
                    triggerId: savedTriggerId,
                    expectedRevision: set.revision,
                    patch: {
                        ...(armingContext === undefined ? {} : triggerSetContextPatch(armingContext, params.workflow)),
                        ...(update.trigger === undefined ? {} : { trigger: update.trigger }),
                        ...(update.enabled === undefined ? {} : { enabled: update.enabled }),
                        ...(update.spendingLimit === undefined ? {} : { spendingLimit: update.spendingLimit }),
                    },
                });
                set = receipt.set;
            }
            const { [triggerId]: _applied, ...updates } = remaining.updates;
            remaining = { ...remaining, updates };
            const refusal = receipt ? readWorkflowTriggerWebhookRefusal(receipt) : null;
            params.onAcknowledged?.({ kind: 'update', triggerId: savedTriggerId, ...update }, undefined, set, readWorkflowTriggerPostWriteFailure(receipt));
            if (receipt && armingContext !== undefined) {
                const { context: _applied, ...rest } = remaining;
                remaining = rest;
                params.onAcknowledged?.({ kind: 'setContext', context: armingContext }, undefined, set);
            }
            if (refusal) throw refusal;
        }
        // The set's own context, for every trigger at once (no trigger id).
        const context = remaining.context;
        if (context !== undefined && set !== null) {
            if (params.isCurrent?.() === false) return { kind: 'stale', set };
            const receipt = await params.writer.update({
                automationId: set.automationId,
                expectedRevision: set.revision,
                patch: triggerSetContextPatch(context, params.workflow),
            });
            set = receipt.set;
            const { context: _applied, ...rest } = remaining;
            remaining = rest;
            params.onAcknowledged?.({ kind: 'setContext', context }, undefined, set, receipt.postWriteFailure);
        }
        const sharedKind = (add: WorkflowTriggerDraft['adds'][number]) =>
            environmentTriggerKind(add.trigger, params.scheduleEnvironment, params.shareDeployTrigger);
        for (const add of params.draft.adds) {
            if (params.isCurrent?.() === false) return { kind: 'stale', set };
            const project = resolveWorkflowTriggerAddProject(set, params.project,
                params.lifetimeSession !== undefined, context?.project);
            const { deploymentEnvironment } = readEnvironmentScheduleAuthoring(params.scheduleEnvironment, sharedKind(add), set,
                params.draft.adds.some(row => sharedKind(row) !== 'schedule'));
            const firstTests = set === null ? context?.testSelection : undefined;
            const result = await params.writer.add({
                ...(firstTests === undefined ? { workflow: params.workflow } : { target: triggerSetTarget(params.workflow, firstTests) }),
                ...(deploymentEnvironment === undefined ? {} : { deploymentEnvironment }),
                ...(project === undefined ? {} : { project }),
                ...(params.lifetimeSession === undefined ? {} : { lifetimeSession: params.lifetimeSession }),
                trigger: add.trigger,
                ...(add.spendingLimit === undefined ? {} : { spendingLimit: add.spendingLimit }),
                ...(set === null && context?.inputs !== undefined ? { inputs: { ...context.inputs } } : {}),
                ...(set === null && context?.roleOverrides !== undefined ? { roleOverrides: [...context.roleOverrides] } : {}),
                ...(set === null && context?.visibleTeamId !== undefined ? { visibleTeamId: context.visibleTeamId } : {}),
                ...(set === null && context?.priority !== undefined ? { priority: context.priority } : {}),
                ...(set === null && context?.maxActiveRuns !== undefined ? { maxActiveRuns: context.maxActiveRuns } : {}),
            }, add.clientId);
            set = result.set;
            const refusal = readWorkflowTriggerWebhookRefusal(result);
            params.onAcknowledged?.({ kind: 'add', ...add },
                result.triggerId === undefined ? undefined : AutomationTriggerIdSchema.parse(result.triggerId), set, readWorkflowTriggerPostWriteFailure(result));
            remaining = { ...remaining, adds: remaining.adds.filter((item) => item.clientId !== add.clientId) };
            if (remaining.context !== undefined && set !== null) {
                const { context: _seeded, ...rest } = remaining;
                remaining = rest;
                if (context) params.onAcknowledged?.({ kind: 'setContext', context }, undefined, set);
            }
            if (refusal) throw refusal;
        }
        return { kind: 'saved', set };
    } catch (error) {
        return { kind: 'failed', set, remaining, error };
    }
}
