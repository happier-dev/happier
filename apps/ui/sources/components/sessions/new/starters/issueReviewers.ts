import { AuthoredAgentParticipantSelectionV1Schema, type AuthoredAgentParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/sameStrictJsonValue';
import { PortableComposerAttachmentV1Schema, type PortableComposerAttachmentV1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { bindPlanWithAPanelSubjectV1, PLAN_WITH_A_PANEL_BUILTIN_ID } from '@happier-dev/protocol/workflows';
import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1, TriageComposerEntryIdentityValueV1Schema } from '@happier-dev/triage-protocol/v1';

const subjectInput = 'subjectAttachment';

function readSubject(value: unknown) {
    const subject = PortableComposerAttachmentV1Schema.safeParse(value);
    if (!subject.success || !sameStrictJsonValue(subject.data.attachment, TRIAGE_ENTRY_ATTACHMENT_IDENTITY_V1)) return null;
    const identity = TriageComposerEntryIdentityValueV1Schema.safeParse(subject.data.value);
    return identity.success ? { ...subject.data, value: identity.data } : null;
}

type IssueSubject = NonNullable<ReturnType<typeof readSubject>>;

function isIssueReviewerTrigger(
    trigger: SessionInitialTriggerV1,
): trigger is SessionInitialTriggerV1 & { inputs: NonNullable<SessionInitialTriggerV1['inputs']> } {
    return trigger.target.kind === 'workflow' && trigger.target.ref === PLAN_WITH_A_PANEL_BUILTIN_ID
        && trigger.inputs !== undefined && Object.hasOwn(trigger.inputs, subjectInput);
}

function sameSubject(left: IssueSubject, right: IssueSubject): boolean {
    return left.instanceId === right.instanceId
        && sameStrictJsonValue(left.value.entryRef, right.value.entryRef)
        && sameStrictJsonValue(left.value.sourceInstance, right.value.sourceInstance);
}

export type IssueReviewerFacts = Readonly<{
    subject: IssueSubject;
    participants: readonly AuthoredAgentParticipantSelectionV1[];
}>;

export function readIssueReviewers(
    attachments: readonly unknown[],
    triggers: readonly SessionInitialTriggerV1[],
): IssueReviewerFacts | null {
    const subjects = attachments.map(readSubject).filter(subject => subject !== null);
    const trigger = triggers.find(isIssueReviewerTrigger);
    const confirmedSubject = readSubject(trigger?.inputs?.[subjectInput]);
    const confirmed = confirmedSubject && subjects.find(subject => sameSubject(confirmedSubject, subject));
    const subject = confirmed || (subjects.length === 1 ? subjects[0] : null);
    if (!subject) return null;
    const inputs = confirmed && trigger?.inputs?.participants;
    const participants = Array.isArray(inputs) ? inputs.flatMap(input => {
        const participant = AuthoredAgentParticipantSelectionV1Schema.safeParse(input);
        return participant.success ? [participant.data] : [];
    }) : [];
    return { subject, participants };
}

/** The issue the confirmed reviewers plan from, while the message no longer has it. */
export function readMissingReviewerIssue(attachments: readonly unknown[], triggers: readonly SessionInitialTriggerV1[]): IssueSubject | null {
    const confirmed = readSubject(triggers.find(isIssueReviewerTrigger)?.inputs[subjectInput]);
    return confirmed && !attachments.some(attachment => {
        const subject = readSubject(attachment);
        return subject !== null && sameSubject(confirmed, subject);
    }) ? confirmed : null;
}

export function withoutIssueReviewers(triggers: readonly SessionInitialTriggerV1[]): SessionInitialTriggerV1[] {
    return triggers.filter(trigger => !isIssueReviewerTrigger(trigger));
}

export function confirmIssueReviewers(
    triggers: readonly SessionInitialTriggerV1[],
    attachments: readonly unknown[],
    expected: PortableComposerAttachmentV1,
    participants: readonly AuthoredAgentParticipantSelectionV1[],
    project?: SessionInitialTriggerV1['project'],
): SessionInitialTriggerV1[] | null {
    const current = readIssueReviewers(attachments, triggers);
    const subject = readSubject(expected);
    if (!current || !subject || !sameSubject(subject, current.subject)) return null;
    const remaining = withoutIssueReviewers(triggers);
    if (participants.length === 0) return remaining;
    return [...remaining, {
        target: { kind: 'workflow', ref: PLAN_WITH_A_PANEL_BUILTIN_ID },
        trigger: { kind: 'sessionLifecycle', enabled: true, events: ['sessionStarted'], policy: { kind: 'firstMatch' } },
        inputs: { request: '', participants: [...participants], [subjectInput]: current.subject },
        ...(project ? { project } : {}),
    }];
}

export function prepareIssueReviewerTriggers(
    triggers: SessionInitialTriggerV1[],
    attachments: readonly unknown[],
    request: string,
): { status: 'ready'; triggers: SessionInitialTriggerV1[] } | { status: 'issue_unavailable' } {
    if (!triggers.some(isIssueReviewerTrigger)) return { status: 'ready', triggers };
    const subjects = attachments.map(readSubject).filter(subject => subject !== null);
    const prepared: SessionInitialTriggerV1[] = [];
    for (const trigger of triggers) {
        if (!isIssueReviewerTrigger(trigger)) {
            prepared.push(trigger);
            continue;
        }
        const { [subjectInput]: selected, ...workflowInputs } = trigger.inputs;
        const subject = readSubject(selected);
        const current = subject && subjects.find(candidate => sameSubject(subject, candidate));
        if (!current) return { status: 'issue_unavailable' };
        prepared.push({
            ...trigger,
            target: { kind: 'inline', definition: bindPlanWithAPanelSubjectV1(current) },
            inputs: { ...workflowInputs, request },
        });
    }
    return { status: 'ready', triggers: prepared };
}

/** Start as draws the question and uses the existing Workflow participant picker. */
export type IssueReviewerControls = Readonly<{
    read: () => IssueReviewerFacts | null;
    confirm: (
        subject: PortableComposerAttachmentV1,
        participants: readonly AuthoredAgentParticipantSelectionV1[],
        project?: SessionInitialTriggerV1['project'],
    ) => 'confirmed' | 'subjectChanged';
    requiresProject: boolean;
    missingIssue: () => IssueSubject | null;
    /** Both ways back while the issue is missing; `remove` also takes confirmed reviewers off. */
    addIssueAgain: () => void;
    remove: () => void;
}>;
