import React from 'react';

import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { Modal } from '@/modal';
import { t } from '@/text';
import {
    useTransientCommandAcknowledgement,
    type TransientCommandState,
} from '@/hooks/ui/useTransientCommandAcknowledgement';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type {
    AutomationDefinition,
    AutomationRunNowAdmission,
} from '@/sync/domains/automations/automationTypes';

export type AutomationRunNowState = TransientCommandState;

/**
 * Sole UI owner of Run Now invocation and pending acknowledgement.
 *
 * The press-level state machine — in-flight guarding, the acknowledgement
 * window and its Account/server-scoped keys — is the shared transient-command
 * owner, so list/detail navigation and virtualized row recycling cannot create
 * competing guards and the Workflow Run now press cannot drift from this one.
 * The Workflow problem presenter owns the refusal copy.
 */
export type AutomationRunNowController = Readonly<{
    stateFor: (automationId: string) => AutomationRunNowState;
    /**
     * Returns the exact admission receipt the server accepted. `null` means
     * this invocation did not produce a current handle (unscoped, duplicate,
     * failed, or retired Account lifetime).
     *
     * Managed-workflow navigation reads `workflowRun` from that receipt, which
     * the Protocol schema already binds to the returned Run id. Consumers must
     * not infer a managed Workflow Run from the legacy Run projection or pick
     * the newest history row.
     */
    runNow: (
        automationId: string,
        targetType: AutomationDefinition['targetType'],
        options?: Readonly<{
            isInvocationCurrent?: () => boolean;
        }>,
    ) => Promise<AutomationRunNowAdmission | null>;
}>;

export function useAutomationRunNowController(accountLifetime?: ServerAccountScopeLifetime | null): AutomationRunNowController {
    const command = useTransientCommandAcknowledgement<AutomationRunNowAdmission>('automation.runNow', accountLifetime);

    return React.useMemo(() => ({
        stateFor: command.stateFor,
        runNow: async (automationId, _targetType, options) => await command.run({
            commandId: automationId,
            submit: () => callWorkflowAction({ actionId: 'workflow.trigger.run_now', input: { automationId },
                ...(accountLifetime === undefined ? {} : { accountLifetime }),
                parseResult: (value) => WorkflowActionOutputSchemasV1['workflow.trigger.run_now'].parse(value) }),
            ...(options?.isInvocationCurrent
                ? { isInvocationCurrent: options.isInvocationCurrent }
                : {}),
            onError: async (error) => {
                await Modal.alert(
                    t('common.error'),
                    resolveWorkflowProblemPresentation(error, 'savedTrigger').message,
                );
            },
        }),
    }), [command, accountLifetime]);
}
