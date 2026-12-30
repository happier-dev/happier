import {
    EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
    resolveWorkflowApprovalProfileSelectionV1,
    workflowApprovalProfileReachesStepV1,
    type ApprovalProfileV1,
} from '@happier-dev/protocol/actions/approvalProfiles';
import { isHomeMonitorEventV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { projectWorkflowTriggerRows, type WorkflowTriggerDraft } from '@/components/workflows/triggers/workflowTriggerDraft';

import { arePluginContributionIdentitiesEqual } from '@/sync/domains/automations/pluginEventAutomationCurrentness';
import type { WorkflowTriggerEventOption } from '../triggers/workflowTriggerStarts';

type Selection = Parameters<typeof resolveWorkflowApprovalProfileSelectionV1>[0];
/** What applies and who chose it. */
type Outcome = Pick<ReturnType<typeof resolveWorkflowApprovalProfileSelectionV1>, 'profileId' | 'from'>;

/** One way a Workflow can start: by hand, or by one of its triggers with what was chosen there. */
export type WorkflowApprovalStart = Readonly<{
    /** The trigger's own choice is stored where this editor can't read it, so nothing may be said about it. */
    triggerUnread?: true;
}> & Pick<Selection, 'trigger' | 'triggerSet' | 'strangersCanWrite'>;

/** What an editor knows about its workflow's starts, read once and shared by every step. `starts` is null while the triggers are unread. */
export type WorkflowApprovalStarts = Readonly<{
    starts: readonly WorkflowApprovalStart[] | null;
    profiles: readonly Pick<ApprovalProfileV1, 'id' | 'name'>[];
    /** The profile the workflow's Machine gives a new Session, by name; null when it has none. */
    machineDefaultName: string | null;
}>;

/** Which approval profile a step gets, over every way its Workflow can start. */
export type WorkflowApprovalReading =
    | Readonly<{ kind: 'followsSession' }>
    | Readonly<{ kind: 'one'; outcome: Outcome }>
    | Readonly<{ kind: 'byStart'; outside: Outcome; otherwise: Outcome }>
    | Readonly<{ kind: 'varies' }>;

/** Run now, and each trigger that is on, as it stands in the editor. */
export function readWorkflowApprovalStarts(
    set: WorkflowTriggerSetV1 | null,
    draft: WorkflowTriggerDraft,
    eventOptions: readonly WorkflowTriggerEventOption[] = [],
): readonly WorkflowApprovalStart[] {
    const triggerSet = set?.context;
    return [{}, ...projectWorkflowTriggerRows(set, draft).filter((row) => row.effectiveEnabled).map(({ trigger }): WorkflowApprovalStart => {
        const strangersCanWrite = trigger.kind === 'pluginEvent' && !isHomeMonitorEventV1(trigger.eventRef)
            && eventOptions.some((option) => option.automation?.source.strangersCanWrite === true
                && arePluginContributionIdentitiesEqual(option.eventRef, trigger.eventRef));
        return {
            ...(triggerSet === undefined ? {} : { triggerSet }),
            ...('defaultApprovalProfileId' in trigger && trigger.defaultApprovalProfileId !== undefined ? { trigger: trigger.defaultApprovalProfileId } : {}),
            ...('approvalProfileUnavailable' in trigger && trigger.approvalProfileUnavailable ? { triggerUnread: true as const } : {}),
            ...(strangersCanWrite ? { strangersCanWrite: true } : {}),
        };
    })];
}

/** What applies whatever a trigger that can't be read chose, or null: it may ask first, which holds against most other choices. */
function readCertainOutcome(selection: Selection): Outcome | null {
    return readOnlyOutcome([selection, { ...selection, trigger: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID }].map(resolveWorkflowApprovalProfileSelectionV1));
}

function readOnlyOutcome(outcomes: readonly Outcome[]): Outcome | null {
    const [first] = outcomes;
    return first && outcomes.every((outcome) => outcome.profileId === first.profileId && outcome.from === first.from) ? first : null;
}

/**
 * Asks the Protocol's own decisions once per start and only compares the answers; it decides nothing itself.
 * `starts` is null when a trigger could not be read: then only a step or Workflow choice that holds against any of theirs is known.
 */
export function readWorkflowApprovalReading(input: Readonly<{
    step?: string | null;
    workflow?: string | null;
    starts: readonly WorkflowApprovalStart[] | null;
    /** The step writes into a Session that existed before the Run, as the Protocol's lineage reads it. */
    writesIntoExistingSession?: boolean;
}>): WorkflowApprovalReading | null {
    const existing = input.writesIntoExistingSession === true;
    const saved: Pick<Selection, 'step' | 'workflow' | 'writesIntoExistingSession'> = { step: input.step, workflow: input.workflow, writesIntoExistingSession: existing };
    if (input.starts === null || input.starts.length === 0) {
        const outcome = readCertainOutcome(saved);
        return outcome ? { kind: 'one', outcome } : null;
    }
    const outside: Outcome[] = [];
    const otherwise: Outcome[] = [];
    let keepsSession = 0;
    for (const start of input.starts) {
        const comesFromOutside = start.strangersCanWrite === true || start.trigger !== undefined || start.triggerUnread === true;
        const { profileId, from } = resolveWorkflowApprovalProfileSelectionV1({ ...start, ...saved });
        if (start.triggerUnread && !readCertainOutcome({ ...start, ...saved })) return { kind: 'varies' };
        // An existing Session keeps its own profile when this start gives it none.
        if (existing && (profileId === undefined || !workflowApprovalProfileReachesStepV1(from, true))) {
            keepsSession += 1;
            continue;
        }
        (comesFromOutside ? outside : otherwise).push({ profileId, from });
    }
    if (keepsSession === input.starts.length) return { kind: 'followsSession' };
    if (keepsSession > 0) return { kind: 'varies' };
    const only = readOnlyOutcome([...outside, ...otherwise]);
    if (only) return { kind: 'one', outcome: only };
    const outsideOnly = readOnlyOutcome(outside);
    const otherwiseOnly = readOnlyOutcome(otherwise);
    return outsideOnly && otherwiseOnly ? { kind: 'byStart', outside: outsideOnly, otherwise: otherwiseOnly } : { kind: 'varies' };
}
