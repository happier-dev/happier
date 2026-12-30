import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { useState } from 'react';

import { publishWorkflowTriggerPostWriteFailure } from '@/components/workflows/presentation/workflowPostWriteNotice';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowTriggerWebhookRefusal } from '@/sync/domains/workflows/workflowActionError';
import { addWorkflowTrigger, updateWorkflowTrigger, type WorkflowTriggerWriteResult } from '@/sync/domains/workflows/workflowTriggerActions';

export function useWorkflowTriggerWriteReceipt(
    accountLifetime: ServerAccountScopeLifetime | null | undefined,
    onWritten?: (set: WorkflowTriggerWriteResult['set']) => void,
) {
    const [refused, setRefused] = useState<WorkflowTriggerWriteResult | null>(null);
    const finish = (saved: WorkflowTriggerWriteResult) => {
        const error = readWorkflowTriggerWebhookRefusal(saved);
        setRefused(error ? saved : null);
        if (!error) onWritten?.(saved.set);
        publishWorkflowTriggerPostWriteFailure(saved);
        if (error) throw error;
    };

    const add = async (request: Parameters<typeof addWorkflowTrigger>[0] & { trigger: AutomationTriggerDefinitionInput }) => {
        const options = accountLifetime === undefined ? {} : { accountLifetime };
        const previous = refused;
        if (!previous?.triggerId) {
            finish(await addWorkflowTrigger(request, options));
            return;
        }
        // Enrollment can be refused after the trigger commits. Retry that exact saved row.
        const requested: AutomationTriggerDefinitionInput = request.trigger;
        const { enabled: _enabled, ...trigger } = requested;
        const execution = request.observationOnly === undefined
            ? { target: request.target, project: request.project, inputs: request.inputs, executionTarget: request.executionTarget }
            : {};
        finish(await updateWorkflowTrigger({
            automationId: previous.set.automationId,
            triggerId: previous.triggerId,
            expectedRevision: previous.set.revision,
            patch: { trigger, ...execution },
        }, options));
    };

    return { refused, finish, add };
}
