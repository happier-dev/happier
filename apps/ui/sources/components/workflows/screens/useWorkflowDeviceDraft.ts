import * as React from 'react';
import { z } from 'zod/mini';
import { AnalyticsViewSeriesInputV1Schema } from '@happier-dev/database-protocol/v1';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { validateExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { WorkflowDraftRoleV1Schema } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { TeamPrincipalRefV1Schema } from '@happier-dev/protocol/teams/principal';
import { WorkflowDefaultsV1Schema, WorkflowInputDefinitionSchema } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowRunsOnTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { WorkflowDraftSettingsV1Schema } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import { getWorkflowDraftBlockIndex, updateWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { matchesConfidentialInputPath, readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { WorkflowArtifactRevisionV1Schema, WorkflowDefinitionMetadataV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowDefinitionEditabilityV1Schema } from '@happier-dev/protocol/workflows/workflowValidationIssueV1';
import { WorkflowStoreAdoptInputV1Schema, WorkflowStoreApplyInputV1Schema, WorkflowStoreSetupV1Schema } from '@happier-dev/protocol/workflows/workflowStoreActionsV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, WorkflowDraftBlockSchema, WorkflowDefinitionBaseSchema, type WorkflowBlock, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { buildWorkflowDefinitionCandidate, buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import type { WorkflowRunStepChange } from '@/sync/domains/workflows/workflowRunStepEdits';
import type { TriggerWhenValue } from '../triggers/sessionTriggerForm';
import type { WorkflowTriggerSnapshot } from '../triggers/workflowTriggerDraft';
import type { WorkflowTriggerIncomplete } from '../triggers/workflowTriggerStarts';

export type WorkflowEditorSnapshot = Readonly<Omit<z.infer<typeof WorkflowDraftSettingsV1Schema>, 'triggers'> & {
    draft: WorkflowEditorDraft;
    triggers: WorkflowTriggerSnapshot;
    incompleteTriggers: WorkflowTriggerIncomplete;
}>;

const draftSchema = z.extend(z.omit(WorkflowDefinitionBaseSchema, { version: true, blocks: true, onRunFailure: true, alwaysAtEnd: true }), {
    draftId: z.string(),
    name: z.string(),
    inputs: z._default(z.array(z.safeExtend(WorkflowInputDefinitionSchema, {
        name: z.string(),
        unresolvedDefaultText: z.optional(z.string()),
    })), []),
    roles: z.optional(z.array(WorkflowDraftRoleV1Schema)),
    blocks: z.array(WorkflowDraftBlockSchema),
    onRunFailure: z.optional(z.array(WorkflowDraftBlockSchema)),
    alwaysAtEnd: z.optional(z.array(WorkflowDraftBlockSchema)),
    editability: z.optional(WorkflowDefinitionEditabilityV1Schema),
    captureProvenance: WorkflowDefinitionMetadataV1Schema.shape.captureProvenance,
    sessionCaptureProvenance: WorkflowDefinitionMetadataV1Schema.shape.sessionCaptureProvenance,
    storeCopy: WorkflowDefinitionMetadataV1Schema.shape.storeCopy,
    storeBundle: z.optional(z.object({
        source: WorkflowStoreAdoptInputV1Schema.shape.source,
        memberIds: WorkflowStoreSetupV1Schema.shape.memberIds,
        promptIds: WorkflowStoreSetupV1Schema.shape.promptIds,
        update: z.optional(z.omit(WorkflowStoreApplyInputV1Schema, { setup: true })),
    })),
});

const omittedActionInputSchema = z.object({
    blockId: z.string(),
    actionId: z.string(),
    // Older drafts only knew that some values were omitted.
    fields: z.nullable(z.array(z.string())),
    // Omitted fields whose local value differed from the saved binding.
    editedFields: z.optional(z.array(z.string())),
});
type OmittedActionInput = z.infer<typeof omittedActionInputSchema>;
type ActionBlock = Extract<WorkflowBlock, { kind: 'action' }>;

const recordSchema = z.object({
    version: z.literal(1),
    baseRevision: z.nullable(WorkflowArtifactRevisionV1Schema),
    // Absent keeps the New route's default. Null is an explicit choice of Yours.
    createOwnerTeamId: z.optional(z.nullable(TeamPrincipalRefV1Schema.shape.teamId)),
    // Absent if the person did not edit the trigger set. Its current rows stay server-owned.
    triggerBaseRevision: z.optional(z.nullable(z.number())),
    reviewTestCheckBlockIds: z.optional(z.array(z.string())),
    pendingComputerRunId: z.optional(z.string()),
    pendingComputerRunPlace: z.optional(WorkflowRunsOnTargetV1Schema),
    pendingComputerRunDefaults: z.optional(WorkflowDefaultsV1Schema),
    snapshot: z.extend(WorkflowDraftSettingsV1Schema, {
        draft: draftSchema,
        incompleteTriggers: z.object({
            pending: z.array(z.looseObject({ clientId: z.string(), when: z.looseObject({ kind: z.string() }) })),
            edits: z.record(z.string(), z.looseObject({ kind: z.string() })),
        }),
    }),
    omittedPrivateValues: z.boolean(),
    omittedOtherPrivateValues: z.optional(z.boolean()),
    omittedActionInputs: z.optional(z.array(omittedActionInputSchema)),
});

export type WorkflowDeviceDraft = Readonly<{
    baseRevision: z.infer<typeof WorkflowArtifactRevisionV1Schema> | null;
    createOwnerTeamId?: string | null;
    triggerBaseRevision?: number | null;
    reviewTestCheckBlockIds?: readonly string[];
    pendingComputerRunId?: string;
    pendingComputerRunPlace?: z.infer<typeof WorkflowRunsOnTargetV1Schema>;
    pendingComputerRunDefaults?: WorkflowEditorDraft['defaults'];
    snapshot: WorkflowEditorSnapshot;
    omittedActionInputs?: readonly OmittedActionInput[];
    omittedOtherPrivateValues?: boolean;
}>;
type StoredDraft = WorkflowDeviceDraft & Readonly<{ omittedPrivateValues: boolean }>;

export const WORKFLOW_DEVICE_DRAFT_PREFIX = 'workflow-device-draft:';

const seriesActionId = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);
const seriesViewRefSchema = AnalyticsViewSeriesInputV1Schema.jsonSchema.properties?.viewRef;

function decode(raw: string | undefined): StoredDraft | null {
    if (raw === undefined) return null;
    const value: unknown = JSON.parse(raw);
    // Use the canonical schemas for durable fields, then retain the editor's exact incomplete form values.
    const result = recordSchema.parse(value);
    return {
        ...result,
        snapshot: {
            ...result.snapshot,
            incompleteTriggers: result.snapshot.incompleteTriggers as WorkflowTriggerIncomplete,
        },
    };
}

function readActionInputRetention(actionId: string) {
    const spec = findActionSpec(actionId);
    const confidential = spec ? readActionSecretInputPaths(spec, {}, { includeInactive: true }).map(path => path.split('.')) : [];
    const protectsAllLiterals = spec === undefined || spec.approvalInputCustody === 'live_only';
    const keep = (field: string, binding: ActionBlock['input'][string]): boolean =>
        isWorkflowActionReferenceBinding(binding)
        // Plugin discovery does not expose every confidential path. The bundled series
        // contract declares this closed, pinned resource reference.
        || (actionId === seriesActionId && field === 'viewRef' && binding.kind === 'literal'
            && seriesViewRefSchema !== undefined
            && validateExecutionRunProfileResult(binding.value, { kind: 'json', schema: seriesViewRefSchema }).ok)
        || (!protectsAllLiterals
            && !confidential.some(path => matchesConfidentialInputPath(path.slice(0, 1), [field])));
    return { keep, protectsAllLiterals };
}

function readSameAction(block: WorkflowBlock | undefined, actionId: string): ActionBlock | undefined {
    return block?.kind === 'action' && block.actionId === actionId ? block : undefined;
}

function readMissingActionInputs(draft: WorkflowEditorDraft, omissions: readonly OmittedActionInput[]) {
    if (omissions.length === 0) return [];
    const { blocksById } = getWorkflowDraftBlockIndex(draft);
    return omissions.flatMap(omitted => {
        const block = readSameAction(blocksById.get(omitted.blockId), omitted.actionId);
        if (!block) return [];
        const fields = omitted.fields?.filter(field => !Object.hasOwn(block.input, field)) ?? null;
        return fields?.length === 0 ? [] : [{ ...omitted, fields }];
    });
}

export function hasMissingRecoveredActionInputs(draft: WorkflowEditorDraft, basis: WorkflowDeviceDraft): boolean {
    return readMissingActionInputs(draft, basis.omittedActionInputs ?? []).length > 0;
}

/** Reads omitted bindings only from the Home revision this device draft was based on. */
export function restoreDeviceDraftActionInputs(recovered: StoredDraft, saved: WorkflowEditorDraft | null, sameRevision: boolean): StoredDraft {
    if (!recovered.omittedPrivateValues) return recovered;
    let { draft } = recovered.snapshot;
    const savedBlocks = saved === null ? undefined : getWorkflowDraftBlockIndex(saved).blocksById;
    const omissions = recovered.omittedActionInputs ?? walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(draft)).flatMap<OmittedActionInput>(block => {
        if (block.kind !== 'action') return [];
        const savedBlock = readSameAction(savedBlocks?.get(block.id), block.actionId);
        const { keep, protectsAllLiterals } = readActionInputRetention(block.actionId);
        if (!savedBlock || !sameRevision) {
            // A legacy record has no field names for unsaved inputs. An Action whose
            // literal inputs could all be omitted must be replaced or discarded.
            return protectsAllLiterals ? [{ blockId: block.id, actionId: block.actionId, fields: null }] : [];
        }
        const fields = Object.entries(savedBlock.input).filter(([field, binding]) => !keep(field, binding)).map(([field]) => field);
        return [{ blockId: block.id, actionId: block.actionId, fields }];
    });

    for (const omitted of readMissingActionInputs(draft, omissions)) {
        const savedBlock = sameRevision ? readSameAction(savedBlocks?.get(omitted.blockId), omitted.actionId) : undefined;
        if (!savedBlock || omitted.fields === null) continue;
        const restored = Object.fromEntries(omitted.fields
            .filter(field => !omitted.editedFields?.includes(field) && Object.hasOwn(savedBlock.input, field))
            .map(field => [field, savedBlock.input[field]]));
        if (Object.keys(restored).length === 0) continue;
        draft = updateWorkflowBlock(draft, omitted.blockId, block => {
            const action = readSameAction(block, omitted.actionId);
            return action ? { ...action, input: { ...action.input, ...restored } } : block;
        });
    }
    const omittedActionInputs = readMissingActionInputs(draft, omissions);
    // Older records cannot distinguish other omissions from Action inputs.
    const omittedOtherPrivateValues = recovered.omittedOtherPrivateValues ?? recovered.omittedPrivateValues;
    return {
        ...recovered,
        omittedActionInputs,
        omittedOtherPrivateValues,
        omittedPrivateValues: omittedActionInputs.length > 0 || omittedOtherPrivateValues,
        snapshot: { ...recovered.snapshot, draft },
    };
}

function encode(draft: WorkflowDeviceDraft, saved: WorkflowEditorDraft | null): string {
    const { draft: definition, triggers, incompleteTriggers } = draft.snapshot;
    const omittedActionInputs = new Map(readMissingActionInputs(definition, draft.omittedActionInputs ?? [])
        .map(omitted => [omitted.blockId, omitted]));
    const savedBlocks = saved === null ? undefined : getWorkflowDraftBlockIndex(saved).blocksById;
    let omittedOtherPrivateValues = draft.omittedOtherPrivateValues ?? false;
    // Mark the typed holders only. A JSON default or binding can have the same keys and shape.
    const replacements = new WeakMap<object, { key: string; value: unknown }>();
    const omitField = (holder: object, key: string, original: unknown, value: unknown) => {
        if (original === undefined) return;
        if (original !== null && (typeof original !== 'object' || Object.keys(original).length > 0)) omittedOtherPrivateValues = true;
        replacements.set(holder, { key, value });
    };

    omitField(definition.defaults, 'environmentVariables', definition.defaults.environmentVariables, undefined);
    const pendingDefaults = draft.pendingComputerRunDefaults;
    if (pendingDefaults) omitField(pendingDefaults, 'environmentVariables', pendingDefaults.environmentVariables, undefined);
    for (const block of walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(definition))) {
        if ('execution' in block && block.execution !== undefined) {
            omitField(block.execution, 'environmentVariables', block.execution.environmentVariables, undefined);
        }
        if (block.kind === 'action') {
            const { keep } = readActionInputRetention(block.actionId);
            const retained = [];
            const omitted = omittedActionInputs.get(block.id);
            const fields = new Set(omitted?.fields ?? []);
            const editedFields = new Set(omitted?.editedFields?.filter(field => fields.has(field)));
            const savedBlock = readSameAction(savedBlocks?.get(block.id), block.actionId);
            for (const [field, binding] of Object.entries(block.input)) {
                if (keep(field, binding)) {
                    retained.push([field, binding] as const);
                    continue;
                }
                fields.add(field);
                if (!pluginJsonValuesEqual(binding, savedBlock?.input[field])) editedFields.add(field);
            }
            if (fields.size > 0 || omitted?.fields === null) {
                omittedActionInputs.set(block.id, {
                    blockId: block.id, actionId: block.actionId, fields: omitted?.fields === null ? null : [...fields],
                    ...(editedFields.size === 0 ? {} : { editedFields: [...editedFields] }),
                });
            }
            replacements.set(block, { key: 'input', value: Object.fromEntries(retained) });
        }
    }

    const eventsRequiringSetup: WorkflowTriggerIncomplete['pending'][number][] = [];
    const rows = triggers.rows.filter(row => {
        const trigger = row.trigger;
        if (trigger?.kind !== 'pluginEvent' || !('sourceConfig' in trigger)
            || !trigger.sourceConfig || Object.keys(trigger.sourceConfig).length === 0) return true;
        if (row.identity.triggerId !== undefined) {
            // Recover a saved row's private setup from the Home.
            omitField(row, 'trigger', trigger.sourceConfig, null);
            return true;
        }
        // A new private Event has no saved setup to recover. Keep it as a pending row.
        const { pluginId, localId } = trigger.eventRef;
        const eventRef = { pluginId, localId };
        eventsRequiringSetup.push({
            clientId: row.identity.clientId,
            enabled: row.enabled,
            when: { kind: 'pluginEvent', value: null, eventRef },
            ...(trigger.filter === null ? {} : { eventSeed: { eventRef, setupInput: {}, initialFilter: trigger.filter } }),
        });
        omittedOtherPrivateValues = true;
        return false;
    });
    const omitWhenSetup = (when: TriggerWhenValue) => {
        if (when.kind === 'pluginEvent' && when.value) {
            omitField(when.value, 'sourceConfig', when.value.sourceConfig, {});
        }
    };
    for (const pending of incompleteTriggers.pending) {
        omitWhenSetup(pending.when);
        if (pending.eventSeed) omitField(pending.eventSeed, 'setupInput', pending.eventSeed.setupInput, {});
        if (pending.eventEditSeed) {
            const { source } = pending.eventEditSeed;
            omitField(source, 'sourceConfig', source.sourceConfig, {});
        }
    }
    for (const when of Object.values(incompleteTriggers.edits)) omitWhenSetup(when);

    const snapshot = eventsRequiringSetup.length === 0 ? draft.snapshot : {
        ...draft.snapshot,
        triggers: { ...triggers, rows },
        incompleteTriggers: { ...incompleteTriggers, pending: [...incompleteTriggers.pending, ...eventsRequiringSetup] },
    };
    const omittedPrivateValues = omittedActionInputs.size > 0 || omittedOtherPrivateValues;
    const record = { version: 1, ...draft, snapshot, omittedPrivateValues, omittedOtherPrivateValues, omittedActionInputs: [...omittedActionInputs.values()] };
    return JSON.stringify(record, function (this: object, key, value: unknown) {
        const replacement = replacements.get(this);
        return replacement?.key === key ? replacement.value : value;
    });
}

function isWorkflowActionReferenceBinding(binding: unknown): boolean {
    if (binding === null || typeof binding !== 'object' || !('kind' in binding)) return false;
    return binding.kind !== 'literal' && binding.kind !== 'list' && binding.kind !== 'object' && binding.kind !== 'text';
}

function storageKeyFor(account: Readonly<{ scope: ServerAccountScope }>, sourceKey: string): string {
    // MMKV Web reserves backslashes in keys, including JSON's source-key escapes.
    return WORKFLOW_DEVICE_DRAFT_PREFIX + encodeURIComponent(JSON.stringify([serverAccountScopeKeySuffix(account.scope), sourceKey]));
}

const runStepsRecordSchema = z.object({
    version: z.literal(1),
    // Two drafts as this device keeps every other one, so both lose the same private values.
    seen: z.string(),
    edited: z.string(),
    leftOut: z.array(z.string()),
    // Absent where nothing was moved.
    moved: z.optional(z.array(z.string())),
    question: z.optional(z.nullable(z.string())),
    omittedPrivateValues: z.boolean(),
});

/** Changed steps of a Run that wait for an answer. `question` is the one they went with, null once the Run refused them. */
export type WorkflowRunStepsDeviceDraft = Readonly<{
    change: WorkflowRunStepChange;
    question?: string | null;
    /** A new step had private values that this device never keeps. */
    omittedPrivateValues?: boolean;
    /** The changed steps as this device had them, only where they came back from it. */
    recovered?: WorkflowDeviceDraft;
}>;

const runStepsSourceKey = (runId: string): string => `run-steps:${runId}`;

function definitionDraft(definition: WorkflowDefinitionV1): WorkflowDeviceDraft {
    return { baseRevision: null, snapshot: {
        draft: buildWorkflowEditorDraftFromDefinition({ draftId: 'run-steps', name: '', definition }),
        description: '', projectTarget: null, executionTarget: 'session',
        triggers: { rows: [], project: null, inputs: {} }, incompleteTriggers: { pending: [], edits: {} },
    } };
}

export function readWorkflowRunStepsDeviceDraft(scope: ServerAccountScope, runId: string): WorkflowRunStepsDeviceDraft | null {
    try {
        const raw = getPersistenceStorage().getString(storageKeyFor({ scope }, runStepsSourceKey(runId)));
        if (raw === undefined) return null;
        const { seen, edited, leftOut, moved, question, omittedPrivateValues } = runStepsRecordSchema.parse(JSON.parse(raw));
        const [before, after] = [decode(seen), decode(edited)];
        return before === null || after === null ? null : {
            change: { seen: buildWorkflowDefinitionCandidate(before.snapshot.draft), edited: buildWorkflowDefinitionCandidate(after.snapshot.draft), leftOut, moved: moved ?? [] },
            ...(question === undefined ? {} : { question }),
            ...(omittedPrivateValues ? { omittedPrivateValues } : {}),
            recovered: after,
        };
    } catch {
        return null;
    }
}

export function writeWorkflowRunStepsDeviceDraft(scope: ServerAccountScope, runId: string, draft: WorkflowRunStepsDeviceDraft | null): void {
    try {
        const storage = getPersistenceStorage();
        const key = storageKeyFor({ scope }, runStepsSourceKey(runId));
        if (draft === null) {
            storage.delete(key);
            return;
        }
        const { change: { seen, edited, leftOut, moved }, question } = draft;
        const before = definitionDraft(seen).snapshot.draft;
        // What a step of the Run already holds stays with the Run. Only a new step's private values are gone with this device's memory.
        const known = getWorkflowDraftBlockIndex(before).blocksById;
        const added = walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(edited)).filter(({ id }) => !known.has(id));
        const omittedPrivateValues = draft.omittedPrivateValues === true
            || decode(encode(definitionDraft({ version: 1, inputs: [], defaults: {}, blocks: added }), null))?.omittedPrivateValues === true;
        storage.set(key, JSON.stringify({ version: 1, seen: encode(definitionDraft(seen), null), edited: encode(definitionDraft(edited), before),
            leftOut: [...leftOut], ...(moved.length === 0 ? {} : { moved: [...moved] }), question, omittedPrivateValues } satisfies z.infer<typeof runStepsRecordSchema>));
    } catch {
        // The change still waits in this window; only a reload would lose it.
    }
}

export function useWorkflowDeviceDraft(lifetime: ServerAccountScopeLifetime | null, sourceKey: string) {
    const account = lifetime === null ? null : readServerAccountScopeOwnerLifetime(lifetime);
    const key = account === null ? null : storageKeyFor(account, sourceKey);
    const [writeFailedKey, setWriteFailedKey] = React.useState<string | null>(null);
    const [discardedRecovery, setDiscardedRecovery] = React.useState<StoredDraft | null>(null);
    const read = React.useMemo(() => {
        if (key === null) return { draft: null, failed: false };
        try {
            return { draft: decode(getPersistenceStorage().getString(key)), failed: false };
        } catch {
            return { draft: null, failed: true };
        }
    }, [key]);
    const writeFailed = React.useRef<string | null>(null);
    // The promoting render's writers follow the saved identity. A later New gets its own destination.
    const destination = React.useMemo((): { key: string | null } => ({ key }), [key]);

    const write = React.useCallback((draft: WorkflowDeviceDraft | null, saved: WorkflowEditorDraft | null = null) => {
        if (key === null || !account?.isCurrent()) return;
        const target = destination.key ?? key;
        try {
            // Same device store as Session draft values, cleared by the same sign-out owner.
            const storage = getPersistenceStorage();
            if (draft === null) {
                storage.delete(target);
                if (read.draft !== null) setDiscardedRecovery(read.draft);
            } else {
                storage.set(target, encode(draft, saved));
            }
            if (writeFailed.current === target) {
                writeFailed.current = null;
                setWriteFailedKey(null);
            }
        } catch {
            writeFailed.current = target;
            setWriteFailedKey(target);
        }
    }, [account, destination, key, read.draft]);
    /**
     * A create gives the document its saved identity: its draft moves under that source key in one step, so a
     * reopen continues the saved Workflow and a fresh New never offers the create again. Returns the new key.
     */
    const moveTo = React.useCallback((nextSourceKey: string, draft: WorkflowDeviceDraft | null, saved: WorkflowEditorDraft | null = null): string | null => {
        if (key === null || account === null || !account.isCurrent()) return null;
        const next = storageKeyFor(account, nextSourceKey);
        try {
            const storage = getPersistenceStorage();
            if (draft !== null) storage.set(next, encode(draft, saved));
            storage.delete(key);
            destination.key = next;
        } catch {
            writeFailed.current = key;
            setWriteFailedKey(key);
        }
        return next;
    }, [account, destination, key]);
    const canRestore = React.useCallback((draft: WorkflowDeviceDraft, saved: WorkflowEditorDraft | null): boolean => {
        if (key === null || !account?.isCurrent()) return false;
        try {
            const stored = getPersistenceStorage().getString(key);
            return stored === encode(draft, saved) && decode(stored)?.omittedPrivateValues === false;
        } catch {
            return false;
        }
    }, [account, key]);
    return {
        key,
        moveTo,
        canRestore,
        recovered: read.draft === discardedRecovery ? null : read.draft,
        failed: read.failed || (key !== null && writeFailedKey === key),
        write,
    };
}
