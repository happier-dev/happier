import type { BoardItemRefV1 } from '@happier-dev/protocol/boards/workBoardV1';
import type { BoardTaskItems } from '@/components/boards/model/boardTaskItems';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { PlanSharedWorkflowModel } from './planSharedWorkflow';
import type * as React from 'react';
import type { PiecePictureMark } from '@happier-dev/plugin-ui/presentation';
import type { SavedJobTrackerRefusal, TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { PlanStepAssignment, PlanStepAssignmentResult } from './planStepAssignments';
import type { PlanStepAgentV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';

/** Who will do a step, as the plan or the Session says it. Absent when nobody said. */
export type PlanCardStepWho =
    /** The conversation the plan stands in does it itself. */
    | Readonly<{ kind: 'lead' }>
    | Readonly<{ kind: 'agent'; name: string; mark: React.ReactNode }>
    | Readonly<{ kind: 'atStart' }>
    | Readonly<{ kind: 'loading' }>
    | (Extract<PlanStepAssignment, { kind: 'bot' }> & Readonly<{ mark?: React.ReactNode }>)
    | (Extract<PlanStepAssignment, { kind: 'person' }> & Readonly<{ self?: true }>);

/** One step or proposed Task, as its source wrote it. */
export type PlanCardStep = Readonly<{
    id: string; title: string; detail?: string; howTested?: string; who?: PlanCardStepWho;
    assignment?: PlanStepAssignmentResult;
    retryAssignment?: () => Promise<void>;
    /** The saved Task of this step has a page here. */
    openTask?: () => void;
    blockedBy?: readonly string[];
    parts?: readonly string[];
}>;
export type PlanStepAgentPicker = (stepId: string, label: string, mark?: React.ReactNode) => React.ReactNode;
export type PlanStepAgentChoice = (taskId: string, agent: PlanStepAgentV1 | PlanStepAssignment) => void;
/** What says the work succeeded: a name with its measure, or plain words when that is all the source has. */
export type PlanCardCheck = Readonly<{ id: string; name: string; measure?: string }>;
export type PlanCardGroup = Readonly<{ id: string; title: string; items: readonly PlanCardStep[] }>;

export type PlanCardContent = Readonly<{
    /** The plan's opening words, or the whole plan when its Agent wrote it as one text. */
    text: string;
    steps: readonly PlanCardStep[];
    groups: readonly PlanCardGroup[];
    watchOut: readonly string[];
    checks: readonly PlanCardCheck[];
}>;

export type PlanCardOption = Readonly<{
    id: 'agents' | 'where' | 'approvals' | 'limit';
    value: string;
    /** What the closed row says, when that is less than the open one. */
    brief?: string;
    mark?: React.ReactNode;
    /** Says what is wrong with it; the row then stands open. */
    attention?: string;
    /** Opens the setting's own existing picker. Absent when it can't be changed here. */
    onPress?: () => void;
}>;

/** Where the plan stands. The source decides it; the card only shows it. */
export type PlanCardState =
    | Readonly<{ kind: 'waiting'; note?: string }>
    | Readonly<{ kind: 'continuing' }>
    /** The answer is leaving this device; `starts` is false for a decline or a change. */
    | Readonly<{ kind: 'sending'; starts: boolean }>
    /** The answer or message is on its way, for instance while the computer is off. */
    | Readonly<{ kind: 'queued'; note?: string }>
    | Readonly<{ kind: 'delivered' }>
    /** `words` say who started it, where that is known. */
    | Readonly<{ kind: 'started'; words?: string }>
    | Readonly<{ kind: 'changed'; note?: string }>
    /** The plan was asked for alone, or the person declined it. Nothing starts from it. */
    | Readonly<{ kind: 'closed' }>
    /** A newer version replaced this one. */
    | Readonly<{ kind: 'overtaken'; onOpenCurrent?: () => void }>
    | Readonly<{ kind: 'notSent'; reason: string }>
    /** This person can read the plan but not decide it. */
    | Readonly<{ kind: 'readOnly'; reason?: string }>;

/** What the tracker didn't turn into an issue, named by the parts' titles. */
export type PlanTrackerNews =
    | Readonly<{ kind: 'refused'; titles: readonly string[]; reason?: SavedJobTrackerRefusal; sending?: boolean; onSend?: () => void }>
    /** The press ended before it reached them: no issue can be there. */
    | Readonly<{ kind: 'unsent'; titles: readonly string[]; sending?: boolean; onSend?: () => void }>
    /** No answer came back, so an issue may be there. Nothing is sent again before the person asks for it. */
    | Readonly<{ kind: 'unknown'; titles: readonly string[]; sending?: boolean; onOpenPlace?: () => void; onSend?: () => void }>
    /** An earlier send of them to another place has no answer yet; `place` says where, when it is known. */
    | Readonly<{ kind: 'alreadyCopying'; titles: readonly string[]; place?: string }>
    /** The question is open, here or elsewhere. */
    | Readonly<{ kind: 'waiting' }>;

/** Where one issue stands. Absent while the person hasn't said yes. */
export type PlanTrackerIssue =
    | Readonly<{ kind: 'made'; number: string }>
    | Readonly<{ kind: 'making' | 'missing' | 'unknown' }>;

/** A saved Task of a job and how the work on it stands, with its issue where the job goes to a tracker. */
export type PlanSavedPart = Readonly<{
    taskId: string; title: string; issue?: PlanTrackerIssue;
    state?: PiecePictureMark['state']; line?: string; onOpen?: () => void;
}>;

/** The tracker the person wants this job in: one issue for the job and one for each part. */
export type PlanTrackerCopy = Readonly<{
    place: string;
    mark: React.ReactNode;
    job: string;
    total: number;
    /** How many issues are there. Absent while they are being made. */
    made?: number;
    news?: readonly PlanTrackerNews[];
}>;

/** The job that came out of a started plan. */
export type PlanSavedJobIssueRead = Readonly<{
    account: ServerAccountScopeLifetime;
    jobTaskId: string;
    sessionId: string;
    refs: readonly BoardItemRefV1[];
    project: (answers: BoardTaskItems['items']) => PlanSavedJob;
}>;

export type PlanSavedJob = Readonly<{
    issueRead?: PlanSavedJobIssueRead;
    title: string;
    parts: readonly PlanSavedPart[];
    tracker?: PlanTrackerCopy;
    issue?: PlanTrackerIssue;
    onOpen?: () => void;
}>;

export type PlanCardModel = Readonly<{
    version?: number;
    lead: Readonly<{ mark: React.ReactNode; name: string; helpers?: number }> | null;
    content: PlanCardContent;
    sharedWorkflow?: PlanSharedWorkflowModel;
    /** The outside tracker address already associated with this Session. */
    outsideEntry?: TriageEntryRefV1;
    tracker?: PlanTrackerCopy;
    options: readonly PlanCardOption[];
    renderStepAgentPicker?: PlanStepAgentPicker;
    state: PlanCardState;
    /** From the approval level: at "Ask me" saving leads, otherwise starting does. */
    primary: 'start' | 'save';
    /** The Tasks part first needs an answer, so Start can't be pressed yet. */
    startHeld?: boolean;
    /** Whether it was already answered elsewhere is still being read, so nothing can be pressed yet. */
    answersHeld?: boolean;
    /** How saving went. In a frame whose body scrolls it stands beside Start. */
    taskSaveNews?: boolean;
    onStart?: () => void | Promise<void>;
    startLabel?: string;
    onWait?: () => void | Promise<void>;
    /** Present when there are Tasks to save. */
    onSave?: () => void;
    /** Offers the person's version to the source, and says false when it didn't get there. Absent when the source can't take an edited plan. */
    editContent?: PlanCardContent;
    onEdit?: (content: PlanCardContent) => void | Promise<boolean | void>;
    onCancelEdit?: () => void;
    onDecline?: () => void | Promise<void>;
    /** Sends the same answer again after it didn't get there. */
    onRetry?: () => void;
}>;
