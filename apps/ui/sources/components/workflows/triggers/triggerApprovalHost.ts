import * as React from 'react';
import { resolveWorkflowApprovalProfileSelectionV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import type { WorkflowEditorReadable } from '@/components/workflows/editor/workflowEditorDraftStore';
import { workflowWritesIntoExistingSession } from '@/sync/domains/workflows/workflowAuthoring';

type HostDefinition = Parameters<typeof workflowWritesIntoExistingSession>[0];

/** What surrounds a trigger and can win over the approval profile chosen on it: its workflow, and the set it belongs to. */
export type TriggerApprovalHost = Readonly<{
    definition?: HostDefinition | null;
    /** The editor's draft, read only where a trigger's approval profile is on screen. */
    definitionSource?: WorkflowEditorReadable<HostDefinition | undefined>;
    triggerSet?: Parameters<typeof resolveWorkflowApprovalProfileSelectionV1>[0]['triggerSet'];
}>;

export const TriggerApprovalHostContext = React.createContext<TriggerApprovalHost>(Object.freeze({}));

const subscribeToNothing = () => () => {};

export function useTriggerApprovalHost(trigger: string | null | undefined) {
    const { definition, definitionSource, triggerSet } = React.useContext(TriggerApprovalHostContext);
    const subscribe = definitionSource?.subscribe ?? subscribeToNothing;
    const read = () => definitionSource?.get() ?? definition;
    const readProfile = () => read()?.defaults.approvalProfileId;
    const readWrites = () => { const current = read(); return current != null && workflowWritesIntoExistingSession(current, true); };
    const workflow = React.useSyncExternalStore(subscribe, readProfile, readProfile);
    const writesIntoExistingSession = React.useSyncExternalStore(subscribe, readWrites, readWrites);
    const choice = { workflow, triggerSet, trigger };
    return {
        applied: resolveWorkflowApprovalProfileSelectionV1(choice),
        existing: writesIntoExistingSession
            ? resolveWorkflowApprovalProfileSelectionV1({ ...choice, writesIntoExistingSession })
            : undefined,
    };
}
