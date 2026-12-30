import { describe, expect, it } from 'vitest';

import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';

import type { DecisionHistoryRow } from '../history/decisionHistoryTypes';
import type { LeadAnswerRule, LeadAnswerStays } from './leadAnswerTypes';
import { previewLeadAnswer } from './previewLeadAnswer';

const scope = { serverId: 'home', accountId: 'account' };
const question: DecisionHistoryRow = {
    key: 'question',
    occurrence: { ...scope, sessionId: 'session', requestId: 'question' },
    kind: 'question',
    source: { scope, sessionId: 'session' },
    tool: 'AskUserQuestion',
    questionV1: { mode: 'wait', type: 'decision', lasting: false },
    questionKind: 'wording',
    projectId: 'shop',
    projectName: 'Shop',
    status: 'approved',
    memorySeed: { kind: 'absent', reason: 'transcript_required' },
    askingSession: {},
};

const profile: ApprovalProfileV1 = {
    id: 'lead',
    name: 'Lead',
    actions: {
        [SESSION_USER_ACTION_ANSWER_ACTION_ID_V1]: {
            sessionAttention: {
                allowedAttentionKinds: ['decision'],
                allowedQuestionKinds: ['pictures'],
                allowedProjectIds: ['bills'],
            },
        },
    },
};
const edited: LeadAnswerRule = { kinds: ['wording'], projectIds: ['shop'] };

describe('Lead answer preview', () => {
    it('uses the edited bounds immediately and leaves the saved rule unchanged', () => {
        expect(previewLeadAnswer(profile, edited, question)).toEqual({ row: question, goesTo: 'lead' });
        expect(previewLeadAnswer(profile, { kinds: ['pictures'], projectIds: ['shop'] }, question))
            .toMatchObject({ goesTo: 'person', because: 'kind' });
        expect(profile.actions?.[SESSION_USER_ACTION_ANSWER_ACTION_ID_V1]?.sessionAttention)
            .toMatchObject({ allowedQuestionKinds: ['pictures'], allowedProjectIds: ['bills'] });
    });

    it.each([
        { because: 'project', changes: { projectId: 'bills' } },
        { because: 'project', changes: { projectId: undefined } },
        { because: 'unknown_kind', changes: { questionKind: undefined } },
        { because: 'money', changes: { questionKind: 'money' } },
        { because: 'customer_message', changes: { questionKind: 'customer_message' } },
        { because: 'other', changes: { questionV1: { mode: 'wait', lasting: true } } },
        { because: 'other', changes: { kind: 'approval' } },
        { because: 'other', changes: { questionV1: { mode: 'wait', type: 'blocked', lasting: false } } },
    ] satisfies { because: LeadAnswerStays; changes: Partial<DecisionHistoryRow> }[])(
        'shows the policy reason $because for $changes',
        ({ because, changes }) => {
            const row = { ...question, ...changes };
            expect(previewLeadAnswer(profile, edited, row)).toEqual({ row, goesTo: 'person', because });
        },
    );
});
