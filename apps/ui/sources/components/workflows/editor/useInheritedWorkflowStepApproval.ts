import * as React from 'react';

import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { t } from '@/text';
import { workflowStepWritesIntoExistingSession } from '@/sync/domains/workflows/workflowAuthoring';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';

import { readWorkflowApprovalReading, type WorkflowApprovalStarts } from '../presentation/workflowApprovalStarts';
import { formatInheritedWorkflowApproval, type InheritedWorkflowApproval } from '../presentation/workflowApprovalWords';
import { WorkflowStepPlaceContext } from './WorkflowProjectTargetControl';

/**
 * What a step without its own approval profile says it gets; only the field's name while that isn't known yet. Null when
 * the control names its own choice itself because every start uses it, or on a surface without triggers.
 */
export function useInheritedWorkflowStepApproval(
    draft: WorkflowEditorDraft | null | undefined,
    block: Extract<WorkflowBlock, { kind: 'step' | 'action' }>,
    /** A step at rest has no draft: its merged settings already carry the workflow's choice. */
    workflow: string | null | undefined = draft?.defaults.approvalProfileId,
): InheritedWorkflowApproval | null {
    const approvals = React.useContext(WorkflowStepPlaceContext)?.approvals;
    const own = block.execution?.approvalProfileId;
    const writesIntoExistingSession = React.useMemo(() => draft != null && block.kind === 'step'
        && workflowStepWritesIntoExistingSession(draft, block), [block, draft]);
    // A step continuing a Session this Run started shares that new Session's profile.
    const startsWork = block.kind === 'step' && !writesIntoExistingSession;
    return useInheritedApproval({ approvals, chosen: own !== undefined, step: own, workflow, writesIntoExistingSession, startsWork });
}

/** What the workflow's own approval profile field says while nothing is chosen there. Null once something is that every start uses. */
export function useUnsetWorkflowApproval(
    approvals: WorkflowApprovalStarts | undefined,
    workflow: string | null | undefined,
    createsSession: boolean,
): InheritedWorkflowApproval | null {
    return useInheritedApproval({ approvals, chosen: workflow !== undefined, workflow, writesIntoExistingSession: false, startsWork: createsSession });
}

function useInheritedApproval(input: Readonly<{
    approvals: WorkflowApprovalStarts | undefined;
    /** Its own choice stands, so its control names that, unless some starts ignore it. */
    chosen: boolean;
    step?: string | null;
    workflow: string | null | undefined;
    writesIntoExistingSession: boolean;
    /** A Session this Run starts gets the Machine's default profile when nothing else applies. */
    startsWork: boolean;
}>): InheritedWorkflowApproval | null {
    const { approvals, chosen, step, workflow, writesIntoExistingSession, startsWork } = input;
    return React.useMemo(() => {
        if (approvals === undefined) return null;
        const reading = readWorkflowApprovalReading({ step, workflow, starts: approvals.starts, writesIntoExistingSession });
        if (chosen && (reading === null || reading.kind === 'one')) return null;
        return formatInheritedWorkflowApproval({ reading, profiles: approvals.profiles,
            machineDefaultName: startsWork ? approvals.machineDefaultName : null,
        }) ?? (workflow === undefined ? { label: t('workflows.triggers.guided.profile.title') } : null);
    }, [approvals, chosen, startsWork, step, workflow, writesIntoExistingSession]);
}
