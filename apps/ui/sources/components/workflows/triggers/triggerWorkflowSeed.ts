import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { TriggerTargetV1 } from '@happier-dev/protocol/workflows/triggers/triggerTargetV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import {
    listWorkflowTriggerSets, updateWorkflowTrigger,
} from '@/sync/domains/workflows/workflowTriggerActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { readWorkflowEditorDraftSeed, storeWorkflowEditorDraftSeed } from '@/sync/domains/workflows/workflowEditorDraftSeed';
import type { WorkflowActionCallerContext, WorkflowActionOperation } from '@/sync/domains/workflows/callWorkflowAction';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/**
 * Save as workflow (F1; 04 §5.4; 07 S16b): a trigger that holds its own steps opens them as an
 * unsaved workflow draft, carrying which trigger to point at the saved workflow. Nothing changes
 * until that draft's first Save: it writes the definition, then retargets this trigger to
 * `{kind:'workflow', ref}` through the trigger's own Action. Closing the draft leaves the trigger as
 * it was. Only an opaque id travels in the route (the temporary-data store, like the Run seed).
 */
export type TriggerRetarget = (
    | Readonly<{ scope: 'session'; sessionId: string; automationId: string; triggerId: string; expectedRevision: number }>
    | Readonly<{ scope: 'account'; automationId: string; triggerId?: string; expectedRevision: number }>
) & Readonly<{
    /** What the trigger ran when its steps were opened. The draft itself can hold edits the trigger never saved. */
    savedTarget?: TriggerTargetV1 | undefined;
}>;

export type TriggerWorkflowSeed = Readonly<{
    definition: WorkflowDefinitionV1;
    retarget: TriggerRetarget;
}>;

const TRIGGER_WORKFLOW_SEED_KIND = 'trigger-workflow-seed.v1';

/** The draft seed for an inline target, or null for a target that already names a workflow. */
export function buildTriggerWorkflowSeed(target: TriggerTargetV1, retarget: TriggerRetarget): TriggerWorkflowSeed | null {
    return target.kind === 'inline' ? { definition: target.definition, retarget } : null;
}

export function storeTriggerWorkflowSeed(seed: TriggerWorkflowSeed, accountLifetime?: ServerAccountScopeLifetime | null): string {
    return storeWorkflowEditorDraftSeed(TRIGGER_WORKFLOW_SEED_KIND, seed, accountLifetime);
}

/** Read safely during render; committed intake consumes the handle against history reuse. */
export function readTriggerWorkflowSeed(id: string, scope?: ServerAccountScope | null): TriggerWorkflowSeed | null {
    return readWorkflowEditorDraftSeed(TRIGGER_WORKFLOW_SEED_KIND, id, scope);
}

/**
 * Points the originating trigger at the saved workflow, through that trigger's own Action. A repeated
 * attempt reads the trigger first: when it runs something else by now, nothing is written and that
 * target is returned for the person to decide. Null: the trigger runs the workflow.
 */
export async function retargetTriggerToWorkflow(retarget: TriggerRetarget, workflowRef: string,
    caller?: WorkflowActionCallerContext, accountLifetime?: ServerAccountScopeLifetime | null, operation?: WorkflowActionOperation,
    retryWhileCurrent?: () => boolean): Promise<TriggerTargetV1 | null> {
    const target = { kind: 'workflow', ref: workflowRef } as const;
    const { automationId } = retarget;
    const machineId = retarget.scope === 'session' ? readMachineControlTargetForSession(retarget.sessionId)?.machineId : undefined;
    const options = {
        ...(caller === undefined ? {} : { signal: caller.signal }),
        ...operation,
        context: { ...caller, ...(machineId ? { externalActionTarget: { kind: 'machine', machineId } as const } : {}) },
        ...(accountLifetime === undefined ? {} : { accountLifetime }),
    };
    let expectedRevision = retarget.expectedRevision;
    if (retryWhileCurrent) {
        const [current] = await listWorkflowTriggerSets(retarget.scope === 'session'
            ? { automationId, lifetimeSession: { sessionId: retarget.sessionId } }
            : { automationId }, { ...options, renewal: true });
        if (!retryWhileCurrent()) return null;
        if (current) {
            const now = current.target;
            if (!now) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
            // The first attempt arrived and only its answer was lost.
            if (now.kind === 'workflow' && now.ref === workflowRef) return null;
            if (now.kind === 'workflow' || retarget.savedTarget?.kind !== 'inline'
                || !sameStrictJsonValue(now.definition, retarget.savedTarget.definition)) return now;
            expectedRevision = current.revision;
        }
    }
    await updateWorkflowTrigger({
        automationId,
        ...(retarget.triggerId === undefined ? {} : { triggerId: retarget.triggerId }),
        expectedRevision,
        patch: { target },
    }, options);
    return null;
}
