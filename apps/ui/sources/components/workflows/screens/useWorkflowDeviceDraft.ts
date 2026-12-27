import * as React from 'react';
import { z } from 'zod/mini';
import { WorkflowDraftRoleV1Schema } from '@happier-dev/protocol/prompts/roles/rolesV1';
import { WorkflowInputDefinitionSchema } from '@happier-dev/protocol/workflows/workflowV1';
import { WorkflowDraftSettingsV1Schema } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import { findActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { matchesConfidentialInputPath, readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { WorkflowArtifactRevisionV1Schema, WorkflowDefinitionCaptureProvenanceV1Schema, WorkflowDefinitionMetadataV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowDefinitionEditabilityV1Schema } from '@happier-dev/protocol/workflows/workflowValidationIssueV1';
import { WorkflowDraftBlockSchema, WorkflowDefinitionBaseSchema } from '@happier-dev/protocol/workflows/workflowV1';

import { readServerAccountScopeOwnerLifetime, serverAccountScopeKeySuffix, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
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
    inputs: z._default(z.array(z.safeExtend(WorkflowInputDefinitionSchema, { name: z.string() })), []),
    roles: z.optional(z.array(WorkflowDraftRoleV1Schema)),
    blocks: z.array(WorkflowDraftBlockSchema),
    onRunFailure: z.optional(z.array(WorkflowDraftBlockSchema)),
    alwaysAtEnd: z.optional(z.array(WorkflowDraftBlockSchema)),
    editability: z.optional(WorkflowDefinitionEditabilityV1Schema),
    captureProvenance: z.optional(WorkflowDefinitionCaptureProvenanceV1Schema),
    storeCopy: WorkflowDefinitionMetadataV1Schema.shape.storeCopy,
});

const recordSchema = z.object({
    version: z.literal(1),
    baseRevision: z.nullable(WorkflowArtifactRevisionV1Schema),
    // Absent if the person did not edit the trigger set. Its current rows stay server-owned.
    triggerBaseRevision: z.optional(z.nullable(z.number())),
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
    triggerBaseRevision?: number | null;
    snapshot: WorkflowEditorSnapshot;
}>;
type StoredDraft = WorkflowDeviceDraft & Readonly<{ omittedPrivateValues: boolean }>;

export const WORKFLOW_DEVICE_DRAFT_PREFIX = 'workflow-device-draft:';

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
    let omittedPrivateValues = false;
    return JSON.stringify({
        version: 1,
        ...draft,
        get omittedPrivateValues() { return omittedPrivateValues; },
    }, function (this: Readonly<Record<string, unknown>>, key, value: unknown) {
        // A redacted trigger row retains its saved definition on restore. A new
        // private trigger requires setup again instead of saving empty configuration.
        if (key === 'trigger' && this.identity !== undefined && value !== null && typeof value === 'object'
            && 'kind' in value && value.kind === 'pluginEvent' && 'sourceConfig' in value
            && value.sourceConfig !== null && typeof value.sourceConfig === 'object' && Object.keys(value.sourceConfig).length > 0) {
            omittedPrivateValues = true;
            return null;
        }
        // Raw launch environment and pre-enrollment plugin setup are credential-bearing input.
        // Saved secret/connection references travel with the rest of the authored snapshot.
        if (key === 'environmentVariables' || key === 'setupInput' || key === 'sourceConfig') {
            if (value !== null && typeof value === 'object' && Object.keys(value).length > 0) omittedPrivateValues = true;
            return key === 'environmentVariables' ? undefined : {};
        }
        if (key === 'input' && this.kind === 'action' && typeof this.actionId === 'string'
            && value !== null && typeof value === 'object' && !Array.isArray(value)) {
            const spec = findActionSpec(this.actionId);
            const confidential = spec ? readActionSecretInputPaths(spec, {}, { includeInactive: true }).map(path => path.split('.')) : [];
            return Object.fromEntries(Object.entries(value).filter(([field, binding]) => {
                // Plugin discovery does not expose every declared confidential path. Preserve
                // reference bindings, and require raw values to be supplied again.
                const keep = isWorkflowActionReferenceBinding(binding)
                    || (spec !== undefined && spec.approvalInputCustody !== 'live_only'
                        && !confidential.some(path => matchesConfidentialInputPath(path.slice(0, 1), [field])));
                if (!keep) omittedPrivateValues = true;
                return keep;
            }));
        }
        return value;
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
    return {
        key,
        moveTo,
        recovered: read.draft === discardedRecovery ? null : read.draft,
        failed: read.failed || (key !== null && writeFailedKey === key),
        write,
    };
}
