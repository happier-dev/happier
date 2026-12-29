import { SESSION_PERMISSION_RESPOND_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from '../../actions/actionIds.js';

const event = { kind: 'sessionLifecycle', event: 'userActionRequired' } as const;
const value = (field: string) => ({ kind: 'trigger_event', event, path: [field] } as const);
const target = { sessionId: value('sourceSessionId'), turnId: value('sourceTurnId'), requestId: value('requestId') };
const onlyFor = (kind: 'user_action' | 'permission') => ({
    kind: 'compare', operator: 'eq',
    left: value('requestKind'), right: { kind: 'literal', value: kind },
} as const);

export const sessionAttentionAnswers = {
    question: {
        kind: 'action', actionId: SESSION_USER_ACTION_ANSWER_ACTION_ID_V1,
        input: { ...target, answers: { kind: 'literal', value: [{ question: 'native-question', values: ['native-yes'] }] } },
        onlyWhen: onlyFor('user_action'),
    },
    permission: {
        kind: 'action', actionId: SESSION_PERMISSION_RESPOND_ACTION_ID_V1,
        input: { ...target, decision: { kind: 'literal', value: 'deny' } },
        onlyWhen: onlyFor('permission'),
    },
} as const;
