import * as React from 'react';
import { readOutsideStartWorkflowApprovalProfileV1, type resolveWorkflowApprovalProfileSelectionV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import type { WorkflowDefinitionSavedByV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import type { WorkflowEditorReadable } from '@/components/workflows/editor/workflowEditorDraftStore';
import { workflowWritesIntoExistingSession } from '@/sync/domains/workflows/workflowAuthoring';

type HostDefinition = Parameters<typeof workflowWritesIntoExistingSession>[0];

/** What surrounds a trigger and can win over the approval profile chosen on it: its workflow, and the set it belongs to. */
export type TriggerApprovalHost = Readonly<{
    definition?: HostDefinition | null;
    /** The editor's draft, read only where a trigger's approval profile is on screen. */
    definitionSource?: WorkflowEditorReadable<HostDefinition>;
    /** Who saved the Workflow the trigger points at, null when unknown. Absent when the trigger carries the Workflow itself. */
    savedBy?: WorkflowDefinitionSavedByV1 | null;
    triggerSet?: Parameters<typeof resolveWorkflowApprovalProfileSelectionV1>[0]['triggerSet'];
}>;

export const TriggerApprovalHostContext = React.createContext<TriggerApprovalHost>(Object.freeze({}));

const subscribeToNothing = () => () => {};

export function useTriggerApprovalHost(): Readonly<{
    /** The Workflow's own profile, where it counts for a start by an outside event. */
    workflow: string | null | undefined;
    triggerSet: TriggerApprovalHost['triggerSet'];
    writesIntoExistingSession: boolean;
}> {
    const { definition, definitionSource, savedBy, triggerSet } = React.useContext(TriggerApprovalHostContext);
    const subscribe = definitionSource?.subscribe ?? subscribeToNothing;
    const read = () => definitionSource?.get() ?? definition;
    const readProfile = () => {
        const profileId = read()?.defaults.approvalProfileId;
        return savedBy === undefined ? profileId : readOutsideStartWorkflowApprovalProfileV1(profileId, savedBy);
    };
    const readWrites = () => { const current = read(); return current != null && workflowWritesIntoExistingSession(current); };
    return {
        workflow: React.useSyncExternalStore(subscribe, readProfile, readProfile),
        triggerSet,
        writesIntoExistingSession: React.useSyncExternalStore(subscribe, readWrites, readWrites),
    };
}
