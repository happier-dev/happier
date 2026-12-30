import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { DecisionHistoryRow } from '@/activity/history/decisionHistoryTypes';
import type { DecisionHistorySource } from '@/activity/history/decisionHistoryTypes';

/** The kinds a lead may ever answer. Money, messages to customers and permissions have no entry here. */
export type LeadAnswerKind = 'wording' | 'pictures';

/** One Project a person can choose, by its canonical id. */
export type LeadAnswerProject = Readonly<{ id: string; name: string }>;

/** What the person switched on: these kinds of question, in these Projects. */
export type LeadAnswerRule = Readonly<{ kinds: readonly LeadAnswerKind[]; projectIds: readonly string[] }>;

/** Who answers: the Agent the rule's own step fixes. Otherwise the asking Session decides it, answer by answer. */
export type LeadAnswerHandler = Readonly<{ name: string }>;

/** Why a question stays with the person under a rule, as the policy owner decided it. */
export type LeadAnswerStays = 'kind' | 'project' | 'unknown_kind' | 'money' | 'customer_message' | 'other';

export type LeadAnswerPreview = Readonly<{ row: DecisionHistoryRow }> & (
    | Readonly<{ goesTo: 'lead' }>
    | Readonly<{ goesTo: 'person'; because: LeadAnswerStays }>
);

export type LeadAnswerSave = Readonly<{ kind: 'saved' }> | Readonly<{ kind: 'failed'; failure: ActionExecuteFailure }>;

export type LeadAnswers = Readonly<{
    status: 'loading' | 'ready' | 'unavailable';
    /** Why the rule can't be read or used here: its owner's own refusal, unchanged. */
    failure?: ActionExecuteFailure;
    handler: LeadAnswerHandler | null;
    /** The rule in force; null while it is off. */
    rule: LeadAnswerRule | null;
    projects: readonly LeadAnswerProject[];
    /** The rule the window opens with when none is in force yet. */
    suggested: LeadAnswerRule;
    /** The trigger this rule answers through, so an earlier answer can be matched to it. */
    triggerId?: string;
    /** Asks the policy owner about one earlier question. Starts no Agent. */
    preview: (rule: LeadAnswerRule, row: DecisionHistoryRow) => LeadAnswerPreview;
    save: (rule: LeadAnswerRule) => Promise<LeadAnswerSave>;
    turnOff: () => Promise<LeadAnswerSave>;
}>;

export type UseLeadAnswers = (source?: DecisionHistorySource['scope']) => LeadAnswers;
