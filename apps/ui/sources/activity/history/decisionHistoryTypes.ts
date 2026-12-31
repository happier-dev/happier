import type { PendingRequestOccurrence } from '@happier-dev/session-core/pending';
import type { AgentState } from '@happier-dev/session-core/state';
import type { DeliveredQuestionCorrectionInput } from '@/sync/api/session/sessionMessageInvocationApi';
import type { QuestionCorrection } from '@/sync/ops/questionCorrection/questionCorrectionTypes';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { WorkflowAnsweredReviewV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { SaveMemoryDecisionSeed } from '@/components/memory/memoryDecisionSeed';
import type { CoordinationMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';

type CompletedRequest = NonNullable<AgentState['completedRequests']>[string];

export type DecisionHistorySource = Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    projectId?: string;
    projectName?: string;
}>;

export type DecisionHistorySession = DecisionHistorySource & Readonly<{ session: Session; corrections?: readonly DeliveredQuestionCorrectionInput[] }>;

export type DecisionHistoryWorkflowReview = Readonly<{
    review: WorkflowAnsweredReviewV1;
    lifetime: ServerAccountScopeLifetime;
    workflowName: string;
    projectId?: string;
    projectName?: string;
}>;

type DecisionHistoryRowFields = Readonly<{
    key: string;
    occurrence: PendingRequestOccurrence;
    kind: 'question' | 'approval';
    tool: string;
    requestSource?: string;
    prompt?: unknown;
    questionV1?: NonNullable<CompletedRequest['questionV1']>;
    /** What the asker said the question is about; only its Protocol owner reads it. */
    questionKind?: CompletedRequest['questionKind'];
    questions?: readonly import('@/components/tools/renderers/workflow/askUserQuestionContent').Question[];
    answer?: Readonly<{
        values?: Readonly<Record<string, unknown>>;
        details?: unknown;
        answerConsentOutcome?: CompletedRequest['answerConsentOutcome'];
        described?: Readonly<Record<string, string>>;
    }>;
    currentCorrection?: QuestionCorrection;
    status: CompletedRequest['status'];
    completedAt?: number;
    answeredBy?: CompletedRequest['answeredBy'];
    /** The Workflow trigger an automation answered through, as the answer recorded it. */
    answeredThrough?: Readonly<{ triggerId: string; workflowDefinitionId?: string }>;
    currentHandler?: CompletedRequest['currentHandler'];
    answeringClientCategory?: CompletedRequest['answeringClientCategory'];
    reason?: string;
    sessionTitle?: string;
    projectId?: string;
    projectName?: string;
    agentId?: string;
    approvalSubject?: string;
    memorySeed: Readonly<{ kind: 'available'; seed: SaveMemoryDecisionSeed }> | Readonly<{ kind: 'absent'; reason: 'transcript_required' | 'question_message_unrecorded' }>;
    askingSession: Readonly<{ archivedAt?: number; canWrite?: boolean; machineId?: string; workEnded?: boolean }>;
    approvalChange?: 'recorded' | 'unrecorded';
    approvalChanges?: Readonly<{ updatedPermissions?: unknown; allowedTools?: readonly string[]; allowTools?: unknown; mode?: string }>;
    approvalDecision?: CompletedRequest['decision'];
}>;

export type SessionDecisionHistoryRow = DecisionHistoryRowFields & Readonly<{
    source: DecisionHistorySource;
    workflowReview?: never;
}>;

export type WorkflowDecisionHistoryRow = DecisionHistoryRowFields & Readonly<{
    source: Readonly<{ scope: ServerAccountScope; sessionId?: never }>;
    workflowReview: DecisionHistoryWorkflowReview;
}>;

export type DecisionHistoryRow = SessionDecisionHistoryRow | WorkflowDecisionHistoryRow;

export type DecisionHistoryUnavailable = Readonly<{
    source: DecisionHistorySource | Readonly<{ serverId: string }>;
    reason: string;
}>;

export type DecisionOutcomeItem = Readonly<{
    key: string;
    kind: 'ended' | 'running' | 'stopped' | 'failed' | 'artifact' | 'file' | 'message';
    at: number;
    title?: string;
    open?: CoordinationMessageRefV1;
}>;

export type DecisionOutcomesResult = Readonly<{
    status: 'idle' | 'loading' | 'ready' | 'partial';
    items: readonly DecisionOutcomeItem[];
    reason?: string;
    sessionTitle?: string;
    agentId?: string;
    memorySeed?: DecisionHistoryRow['memorySeed'];
}>;

/** The screen supplies the already admitted personal Session list and its own visible subset. */
export type DecisionHistoryPage = Readonly<{
    visibleSources: readonly DecisionHistorySource[];
    workflowReviews?: readonly DecisionHistoryWorkflowReview[];
    retryWorkflowReviews?: () => Promise<unknown>;
    hasMore: boolean;
    loadMore: () => void | Promise<unknown>;
    pending?: boolean;
    unavailable?: readonly DecisionHistoryUnavailable[];
    /** The Homes that answer now. When one comes back, what it couldn't give is read again. */
    onlineHomes?: readonly string[];
}>;

export type DecisionHistoryInput = Readonly<{
    enabled: boolean;
    page: DecisionHistoryPage;
}>;

export type DecisionHistoryResult = Readonly<{
    rows: readonly DecisionHistoryRow[];
    unavailable: readonly DecisionHistoryUnavailable[];
    status: 'idle' | 'loading' | 'partial' | 'ready';
    refreshing: boolean;
    hasMore: boolean;
    loadMore: DecisionHistoryPage['loadMore'];
    refresh: () => void;
}>;
