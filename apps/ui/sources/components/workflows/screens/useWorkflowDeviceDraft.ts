import * as React from 'react';
import { z } from 'zod/mini';
import { AnalyticsViewSeriesInputV1Schema } from '@happier-dev/database-protocol/v1';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { validateExecutionRunProfileResult } from '@happier-dev/protocol/execution/runs/resultContract';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { WorkflowDraftRoleV1Schema } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { TeamPrincipalRefV1Schema } from '@happier-dev/protocol/teams/principal';
import { WorkflowDefaultsV1Schema, WorkflowInputDefinitionSchema } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowRunsOnTargetV1Schema } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { WorkflowDraftSettingsV1Schema } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { matchesConfidentialInputPath, readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { WorkflowArtifactRevisionV1Schema, WorkflowDefinitionMetadataV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowDefinitionEditabilityV1Schema } from '@happier-dev/protocol/workflows/workflowValidationIssueV1';
import { WorkflowStoreAdoptInputV1Schema, WorkflowStoreApplyInputV1Schema, WorkflowStoreSetupV1Schema } from '@happier-dev/protocol/workflows/workflowStoreActionsV1';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1, WorkflowDraftBlockSchema, WorkflowDefinitionBaseSchema } from '@happier-dev/protocol/workflows/workflowV1';

import { readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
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

const recordSchema = z.object({
    version: z.literal(1),
    baseRevision: z.nullable(WorkflowArtifactRevisionV1Schema),
    // Absent keeps the New route's default. Null is an explicit choice of Yours.
    createOwnerTeamId: z.optional(z.nullable(TeamPrincipalRefV1Schema.shape.teamId)),
    // Absent if the person did not edit the trigger set. Its current rows stay server-owned.
    triggerBaseRevision: z.optional(z.nullable(z.number())),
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
});

export type WorkflowDeviceDraft = Readonly<{
    baseRevision: z.infer<typeof WorkflowArtifactRevisionV1Schema> | null;
    createOwnerTeamId?: string | null;
    triggerBaseRevision?: number | null;
    pendingComputerRunId?: string;
    pendingComputerRunPlace?: z.infer<typeof WorkflowRunsOnTargetV1Schema>;
    pendingComputerRunDefaults?: WorkflowEditorDraft['defaults'];
    snapshot: WorkflowEditorSnapshot;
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

function encode(draft: WorkflowDeviceDraft): string {
    const { draft: definition, triggers, incompleteTriggers } = draft.snapshot;
    let omittedPrivateValues = false;
    // Mark the typed holders only. A JSON default or binding can have the same keys and shape.
    const replacements = new WeakMap<object, { key: string; value: unknown }>();
    const omitField = (holder: object, key: string, original: unknown, value: unknown) => {
        if (original === undefined) return;
        if (original !== null && (typeof original !== 'object' || Object.keys(original).length > 0)) omittedPrivateValues = true;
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
            const spec = findActionSpec(block.actionId);
            const confidential = spec ? readActionSecretInputPaths(spec, {}, { includeInactive: true }).map(path => path.split('.')) : [];
            const input = Object.fromEntries(Object.entries(block.input).filter(([field, binding]) => {
                // Plugin discovery does not expose every confidential path. The bundled series
                // contract declares this closed, pinned resource reference.
                const keep = isWorkflowActionReferenceBinding(binding)
                    || (block.actionId === seriesActionId && field === 'viewRef' && binding.kind === 'literal'
                        && seriesViewRefSchema !== undefined
                        && validateExecutionRunProfileResult(binding.value, { kind: 'json', schema: seriesViewRefSchema }).ok)
                    || (spec !== undefined && spec.approvalInputCustody !== 'live_only'
                        && !confidential.some(path => matchesConfidentialInputPath(path.slice(0, 1), [field])));
                if (!keep) omittedPrivateValues = true;
                return keep;
            }));
            replacements.set(block, { key: 'input', value: input });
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
        eventsRequiringSetup.push({
            clientId: row.identity.clientId,
            enabled: row.enabled,
            when: { kind: 'pluginEvent', value: null, eventRef: { pluginId, localId } },
        });
        omittedPrivateValues = true;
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
    return JSON.stringify({ version: 1, ...draft, snapshot, omittedPrivateValues }, function (this: object, key, value: unknown) {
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

    const write = React.useCallback((draft: WorkflowDeviceDraft | null) => {
        if (key === null || !account?.isCurrent()) return;
        const target = destination.key ?? key;
        try {
            // Same device store as Session draft values, cleared by the same sign-out owner.
            const storage = getPersistenceStorage();
            if (draft === null) {
                storage.delete(target);
                if (read.draft !== null) setDiscardedRecovery(read.draft);
            } else {
                storage.set(target, encode(draft));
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
    const moveTo = React.useCallback((nextSourceKey: string, draft: WorkflowDeviceDraft | null): string | null => {
        if (key === null || account === null || !account.isCurrent()) return null;
        const next = storageKeyFor(account, nextSourceKey);
        try {
            const storage = getPersistenceStorage();
            if (draft !== null) storage.set(next, encode(draft));
            storage.delete(key);
            destination.key = next;
        } catch {
            writeFailed.current = key;
            setWriteFailedKey(key);
        }
        return next;
    }, [account, destination, key]);
    const canRestore = React.useCallback((draft: WorkflowDeviceDraft): boolean => {
        if (key === null || !account?.isCurrent()) return false;
        try {
            const stored = getPersistenceStorage().getString(key);
            return stored === encode(draft) && decode(stored)?.omittedPrivateValues === false;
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
