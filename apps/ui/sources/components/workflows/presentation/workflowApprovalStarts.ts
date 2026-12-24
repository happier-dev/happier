import {
    readOutsideStartWorkflowApprovalProfileV1,
    resolveDefaultSessionApprovalProfileIdForSource,
    resolveWorkflowApprovalProfileSelectionV1,
    resolveWorkflowTriggerSourceKindV1,
    workflowApprovalProfileReachesStepV1,
    type ApprovalProfileV1,
    type SessionOriginSourceKindV1,
} from '@happier-dev/protocol/actions/approvalProfiles';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows';
import type { WorkflowDefinitionSavedByV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { projectWorkflowTriggerRows, type WorkflowTriggerDraft } from '@/components/workflows/triggers/workflowTriggerDraft';

type Selection = Parameters<typeof resolveWorkflowApprovalProfileSelectionV1>[0];
/** What applies and who chose it. The source kind of one start is left out: an answer here can stand for several. */
type Outcome = Pick<ReturnType<typeof resolveWorkflowApprovalProfileSelectionV1>, 'profileId' | 'from'>;

/** One way a Workflow can start: by hand, or by one of its triggers with what was chosen there. */
export type WorkflowApprovalStart = Readonly<{
    sourceKind: SessionOriginSourceKindV1;
    /** The trigger's own choice is stored where this editor can't read it, so nothing may be said about it. */
    triggerUnread?: true;
    /** Who saved the Workflow this trigger points at, null when unknown. */
    workflowSavedBy?: WorkflowDefinitionSavedByV1 | null;
}> & Pick<Selection, 'trigger' | 'triggerSet'>;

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
export function readWorkflowApprovalStarts(set: WorkflowTriggerSetV1 | null, draft: WorkflowTriggerDraft): readonly WorkflowApprovalStart[] {
    const triggerSet = set?.context;
    const pointsAtSaved = set?.target?.kind === 'workflow' && parseWorkflowDefinitionRefV1(set.target.ref)?.kind === 'artifact';
    return [{ sourceKind: 'interactive' }, ...projectWorkflowTriggerRows(set, draft).filter((row) => row.enabled).map(({ trigger }): WorkflowApprovalStart => ({
        sourceKind: resolveWorkflowTriggerSourceKindV1(trigger.kind, trigger.kind === 'pluginEvent' ? trigger.eventRef : undefined),
        ...(triggerSet === undefined ? {} : { triggerSet }),
        ...('defaultApprovalProfileId' in trigger && trigger.defaultApprovalProfileId !== undefined ? { trigger: trigger.defaultApprovalProfileId } : {}),
        ...('approvalProfileUnavailable' in trigger && trigger.approvalProfileUnavailable ? { triggerUnread: true as const } : {}),
        ...(pointsAtSaved ? { workflowSavedBy: set.sourceSavedBy ?? null } : {}),
    }))];
}

function readOnlyOutcome(outcomes: readonly Outcome[]): Outcome | null {
    const [first] = outcomes;
    return first && outcomes.every((outcome) => outcome.profileId === first.profileId && outcome.from === first.from) ? first : null;
}

/**
 * Asks the Protocol's own decisions once per start and only compares the answers; it decides nothing itself.
 * `starts` is null when a trigger could not be read: then only a step or Workflow choice, which wins over theirs, is known.
 */
export function readWorkflowApprovalReading(input: Readonly<{
    step?: string | null;
    workflow?: string | null;
    starts: readonly WorkflowApprovalStart[] | null;
    /** The step writes into a Session that existed before the Run, as the Protocol's lineage reads it. */
    writesIntoExistingSession?: boolean;
}>): WorkflowApprovalReading | null {
    const saved: Pick<Selection, 'step' | 'workflow'> = { step: input.step, workflow: input.workflow };
    if (input.starts === null || input.starts.length === 0) return saved.step === undefined && saved.workflow === undefined ? null
        : { kind: 'one', outcome: resolveWorkflowApprovalProfileSelectionV1(saved) };
    const existing = input.writesIntoExistingSession === true;
    const outside: Outcome[] = [];
    const otherwise: Outcome[] = [];
    let keepsSession = 0;
    for (const start of input.starts) {
        const comesFromOutside = resolveDefaultSessionApprovalProfileIdForSource({ sourceKind: start.sourceKind }) !== undefined;
        const counts = (profileId: string | null | undefined) => comesFromOutside && start.workflowSavedBy !== undefined
            ? readOutsideStartWorkflowApprovalProfileV1(profileId, start.workflowSavedBy) : profileId;
        const { profileId, from } = resolveWorkflowApprovalProfileSelectionV1({ ...start, step: counts(saved.step), workflow: counts(saved.workflow) });
        // Only the step's or Workflow's choice, or one shared by every trigger, is known to win over the one that can't be read.
        if (start.triggerUnread && from !== 'step' && from !== 'workflow' && from !== 'trigger') return { kind: 'varies' };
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
