import * as React from 'react';
import { resolveWorkflowApprovalProfileSelectionV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import type { WorkflowEditorReadable } from '@/components/workflows/editor/workflowEditorDraftStore';
import { readExistingSessionStepApprovalChoices } from '@/sync/domains/workflows/workflowAuthoring';

type HostDefinition = Parameters<typeof readExistingSessionStepApprovalChoices>[0];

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
    // As text, so an edit that changes none of these choices renders nothing. A step without a choice has no `step`.
    const readChoices = () => { const current = read(); return JSON.stringify(current == null ? []
        : readExistingSessionStepApprovalChoices(current).map((step) => ({ step }))); };
    const workflow = React.useSyncExternalStore(subscribe, readProfile, readProfile);
    const choices = React.useSyncExternalStore(subscribe, readChoices, readChoices);
    return React.useMemo(() => {
        const choice = { workflow, triggerSet, trigger };
        const steps = JSON.parse(choices) as readonly Readonly<{ step?: string | null }>[];
        return {
            applied: resolveWorkflowApprovalProfileSelectionV1(choice),
            existing: steps.some(({ step }) => step === undefined)
                ? resolveWorkflowApprovalProfileSelectionV1({ ...choice, writesIntoExistingSession: true })
                : undefined,
            /** What steps chose for an existing Session where the trigger's choice would hold for new work. */
            existingStepProfileIds: steps.flatMap(({ step }) => {
                if (step === undefined || resolveWorkflowApprovalProfileSelectionV1({ ...choice, step }).from !== 'trigger') return [];
                const kept = resolveWorkflowApprovalProfileSelectionV1({ ...choice, step, writesIntoExistingSession: true });
                return kept.from === 'step' ? [kept.profileId] : [];
            }),
        };
    }, [choices, trigger, triggerSet, workflow]);
}
