import * as React from 'react';
import { getBuiltInApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import { resolveApprovalProfileMachineDefault, useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { readWorkflowApprovalStarts, type WorkflowApprovalStarts } from '../presentation/workflowApprovalStarts';
import type { WorkflowTriggerEditing } from './useWorkflowTriggerEditing';

/** How the workflow on screen can start, with the names its steps need to say which approval profile they get. */
export function useWorkflowApprovalStarts(params: Readonly<{
    triggers: Pick<WorkflowTriggerEditing, 'set' | 'draft' | 'triggerEvents' | 'eventOptions'>;
    /** The workflow's own profile. */
    workflow: string | null | undefined;
    machineId: string | null;
    scope: ServerAccountScope | null | undefined;
}>): WorkflowApprovalStarts {
    const { workflow, machineId, scope } = params;
    const { set, draft, triggerEvents, eventOptions } = params.triggers;
    // Until the saved triggers are read, how the workflow starts is unknown, not "only by hand".
    const unread = triggerEvents === undefined;
    const starts = React.useMemo(() => unread ? null : readWorkflowApprovalStarts(set, draft, eventOptions), [draft, eventOptions, set, unread]);
    const alsoNamed = React.useMemo(() => [...new Set([workflow, ...(starts ?? []).flatMap((start) => [start.trigger, start.triggerSet?.approvalProfileId])])]
        .filter((id): id is string => typeof id === 'string' && getBuiltInApprovalProfileV1(id) === null), [starts, workflow]);
    const source = useApprovalProfiles(undefined, scope ?? null, { demand: false, machineId, alsoNamed });
    const machineDefaultName = resolveApprovalProfileMachineDefault(source, machineId)?.profile?.name ?? null;
    return React.useMemo(() => ({ starts, profiles: source.displayProfiles, machineDefaultName }),
        [machineDefaultName, source.displayProfiles, starts]);
}
