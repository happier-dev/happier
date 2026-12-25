import type { AlwaysOnOffer } from '@happier-dev/plugin-ui/components';
import type { HealthCheckDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import type { HealthCheckMonitorPlacementInputV1 } from '@happier-dev/protocol/automations/automationApiV3';
import type { WorkflowDefinitionV1, WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowDefinition, deleteWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { listWorkflowTriggerSets, removeWorkflowTrigger, updateWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';

import { setHealthCheckMonitorPlacement, type AlwaysOnLookAfterOutcome } from './alwaysOnLookAfter';

export type AddHomeHealthCheckResult =
    | Readonly<{ kind: 'added'; automationId: string; triggerId: string }>
    /** `leftBehind`: the Workflow saved for it could not be removed again. */
    | Readonly<{ kind: 'stopped'; outcome: AlwaysOnLookAfterOutcome; leftBehind: boolean }>
    | Readonly<{ kind: 'failed'; error: unknown; leftBehind: boolean }>;

/**
 * Add a check the Home runs by itself. What its failure starts is saved first as a Workflow with the place it runs, then
 * the one placement owner puts the check on the Home as that Workflow's trigger. Turning it on comes last, with the
 * permission to start a cloud computer: a trigger added later would end that permission. A press that stops part way removes the
 * Workflow again with its check, so nothing is saved that no check can start. With no `onFailure` there is no Workflow:
 * the Home saves the check alone and tells the person's phone itself.
 */
export async function addHomeHealthCheck(params: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    offer: AlwaysOnOffer;
    check: HealthCheckDefinitionV1;
    /** The Environment the check was added for. */
    subject?: HealthCheckMonitorPlacementInputV1['subject'];
    title: string;
    onFailure: Readonly<{
        definition: WorkflowDefinitionV1;
        project: WorkflowRunsOnTargetV1;
        executionTarget: Readonly<{ kind: 'session' | 'detached_run' }>;
    }> | null;
}>): Promise<AddHomeHealthCheckResult> {
    const { lifetime, offer, check, subject, title, onFailure } = params;
    const automationId = randomUUID();
    const triggerId = randomUUID();
    const account = { accountLifetime: lifetime };
    let saving = false;
    const undo = async () => {
        if (!onFailure) {
            // Nothing was saved, unless only the Home's answer was lost.
            await removeWorkflowTrigger({ automationId }, { confirmed: true, ...account }).catch(() => {});
            return false;
        }
        if (!saving) return false;
        try {
            await deleteWorkflowDefinition({ definitionId: automationId, title, confirmed: true, ...account });
            return false;
        } catch (error) {
            return (error as { code?: unknown })?.code !== 'content_unavailable';
        }
    };
    try {
        const outcome = await setHealthCheckMonitorPlacement({ lifetime, offer, seed: {
            placement: 'new', automationId, triggerId, check, ...(subject && { subject }),
            ...(onFailure === null ? { startsNothing: true as const } : { create: async () => {
                saving = true;
                await createWorkflowDefinition({ definitionId: automationId, definition: onFailure.definition,
                    metadata: { title }, schedule: { project: onFailure.project, triggers: [] }, ...account });
            } }),
        } });
        if (outcome.kind !== 'done') return { kind: 'stopped', outcome, leftBehind: await undo() };
        if (onFailure === null) return { kind: 'added', automationId, triggerId };
        const { project, executionTarget } = onFailure;
        const [placed] = await listWorkflowTriggerSets({ automationId }, account);
        await updateWorkflowTrigger({ automationId, expectedRevision: placed!.revision,
            patch: { enabled: true, project, executionTarget } }, account);
        return { kind: 'added', automationId, triggerId };
    } catch (error) {
        return { kind: 'failed', error, leftBehind: await undo() };
    }
}
