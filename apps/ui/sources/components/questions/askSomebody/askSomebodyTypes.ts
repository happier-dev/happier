import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DiscussionAddressV1 } from '@happier-dev/protocol/discussions/references';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import type { PendingRequestOccurrence, SessionPendingRequest } from '@happier-dev/session-core/pending';

import type { Question } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { DiscussionClientFailure } from '@/sync/api/discussions/discussionActions';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import type { AskedSource } from './askedRequest';

export type HeldQuestion = Pick<SessionPendingRequest, 'questionV1' | 'questionKind' | 'currentHandler'>;

export type AskSomebodyItem = Readonly<{
    occurrence: PendingRequestOccurrence;
    questions: readonly Question[];
    /** What the question's Session says about it: whether and to whom the answer can be given away. */
    request?: HeldQuestion;
}>;

export type ConsultationAdviser = Readonly<{ name: string }> & (
    | Readonly<{ kind: 'session' | 'bot'; selection: Extract<AuthoredExecutableParticipantSelectionV1, { kind: 'session' }> }>
    | Readonly<{ kind: 'person'; accountId: string }>
    | Readonly<{ kind: 'agent'; selection: Extract<AuthoredExecutableParticipantSelectionV1, { kind: 'agent' | 'model' }> }>
    | Readonly<{ kind: 'asker'; sessionId: string }>
);

type PersonAdviser = Extract<ConsultationAdviser, { kind: 'person' }>;
type ExecutableAdviser = Exclude<ConsultationAdviser, PersonAdviser>;

export type ConsultationRecipient =
    | Readonly<{ adviser: PersonAdviser; share?: boolean }>
    | Readonly<{ adviser: ExecutableAdviser; share: false }>;

export type AskConsultationInput = ConsultationRecipient & Readonly<{
    items: readonly AskSomebodyItem[];
    title: string;
    line: string;
    picked: readonly string[];
    /** The chats a person can open, linked in their message. */
    sources?: readonly AskedSource[];
}>;

export type ConsultationChanges = Partial<Pick<AskConsultationInput, 'line' | 'picked' | 'title' | 'sources'>> & (
    | Readonly<{ adviser?: undefined; share?: boolean }>
    | Readonly<{ adviser: PersonAdviser; share?: boolean }>
    | Readonly<{ adviser: ExecutableAdviser; share?: false }>
);

export type ConsultationRoute =
    | (DiscussionAddressV1 & Readonly<{ kind: 'discussion'; messageId: string; adviserSessionId?: string }>)
    | Readonly<{ kind: 'run'; serverId: string; sessionId: string; runId: string; sidechainId: string; machineId?: string }>;

export type ConsultationFailure = DiscussionClientFailure | ActionExecuteFailure;

export type Consultation = Readonly<{
    id: string;
    scope: ServerAccountScope;
    askedAt: number;
    occurrences: readonly PendingRequestOccurrence[];
    adviser: ConsultationAdviser;
    route: ConsultationRoute | null;
    line: string;
    picked: readonly string[];
    share: boolean;
    /** Sessions this consultation actually shared, acknowledged by their Home. */
    sourceSharing?: Readonly<{ shared: number; total: number }>;
    state: 'asking' | 'sent' | 'stopped' | 'failed' | 'notConfirmed';
    failure?: ConsultationFailure;
}>;

/** `leftOut`: the words of the questions a new consultation didn't carry, because they were settled by then. */
export type ConsultationResult = Readonly<{ leftOut?: readonly string[] }> & (
    | Readonly<{ ok: true; consultation: Consultation }>
    | Readonly<{ ok: false; failure: ConsultationFailure; consultation?: Consultation }>
);

export type ConsultationActions = Readonly<{
    ask(input: AskConsultationInput): Promise<ConsultationResult>;
    stop(id: string): Promise<ConsultationResult>;
    askAgain(id: string, changes?: ConsultationChanges): Promise<ConsultationResult>;
    retry(id: string): Promise<ConsultationResult>;
}>;

export type AdviceSuggestion =
    | Readonly<{ kind: 'choice'; optionIndex: number }>
    | Readonly<{ kind: 'text'; text: string }>;

export type QuestionAdviceTarget = Readonly<{ occurrence: PendingRequestOccurrence; questionIndex: number; question: Question }>;

export type ConsultationAdvice = Readonly<{
    status: 'asking' | 'sent' | 'working' | 'waitingForComputer' | 'advised' | 'stopped' | 'failed' | 'notConfirmed';
    failure?: ConsultationFailure;
    advice: readonly Readonly<{ text: string; author: string; at: number; suggestion?: AdviceSuggestion;
        /** "I can't say": said, but no answer. */
        cannotSay?: true;
        /** A reply to one of several questions; the others still wait. */
        answersOne?: true;
    }>[];
    open: ConsultationRoute | null;
}>;
