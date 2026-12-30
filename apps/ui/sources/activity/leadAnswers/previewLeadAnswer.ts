import { SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    evaluateApprovalProfileSessionAttentionAutoDecisionV1,
    type ApprovalProfileV1,
    type ApprovalProfileSessionAttentionDecisionV1,
} from '@happier-dev/protocol/actions/approvalProfiles';
import { hasSecretAgentRequestQuestion } from '@happier-dev/protocol/activity/agentRequestSummary';
import { resolveRequestFollowEventV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';

import type { DecisionHistoryRow } from '../history/decisionHistoryTypes';
import type { LeadAnswerDecision, LeadAnswerPreview, LeadAnswerRule, LeadAnswerStays, LeadAnswerSubject } from './leadAnswerTypes';

export function editLeadAnswerProfile(profile: ApprovalProfileV1, rule: LeadAnswerRule): ApprovalProfileV1 {
    const row = profile.actions?.[SESSION_USER_ACTION_ANSWER_ACTION_ID_V1];
    return {
        ...profile,
        actions: {
            ...profile.actions,
            [SESSION_USER_ACTION_ANSWER_ACTION_ID_V1]: {
                ...row,
                sessionAttention: {
                    ...row?.sessionAttention,
                    allowedQuestionKinds: [...rule.kinds],
                    allowedProjectIds: [...rule.projectIds],
                },
            },
        },
    };
}

const reasonByRefusal: Partial<Record<Extract<ApprovalProfileSessionAttentionDecisionV1, { allowed: false }>['reason'], LeadAnswerStays>> = {
    question_kind_not_allowed: 'kind',
    project_not_allowed: 'project',
    question_kind_unknown: 'unknown_kind',
    question_money: 'money',
    question_customer_message: 'customer_message',
};

export function previewLeadAnswer(profile: ApprovalProfileV1, rule: LeadAnswerRule, row: DecisionHistoryRow): LeadAnswerPreview {
    return { row, ...readLeadAnswerDecision(editLeadAnswerProfile(profile, rule), row) };
}

export function readLeadAnswerDecision(profile: ApprovalProfileV1, row: LeadAnswerSubject): LeadAnswerDecision {
    const kind = row.kind === 'approval' ? 'permission' : 'user_action';
    const { type: attentionKind } = resolveRequestFollowEventV1({ requestKind: kind, questionV1: row.questionV1 });
    const decision = evaluateApprovalProfileSessionAttentionAutoDecisionV1({
        profile,
        actionId: SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
        attentionKind,
        projectId: row.projectId,
        safety: 'safe',
        question: {
            kind,
            questionV1: row.questionV1,
            questionKind: row.questionKind,
            isSecret: hasSecretAgentRequestQuestion(row.questions ?? []),
        },
    });
    return decision.allowed ? { goesTo: 'lead' } : { goesTo: 'person', because: reasonByRefusal[decision.reason] ?? 'other' };
}
