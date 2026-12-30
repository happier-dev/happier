import type { SessionQuestionContextV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { buildRunScopedExecutionPermissionRequestId } from '@happier-dev/protocol/execution/runs/runPrimitives';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { AgentState } from '@happier-dev/session-core/state';

import type { ActivityAttentionSource } from '@/activity/source/activityAttentionSourceTypes';
import { createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { listPendingRequestListsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';

export const QUESTION_FIXTURE_HOME = 'specimen-home';
const MINUTE = 60_000;

const taxQuestion = {
    id: 'tax', selection: 'single', required: true, question: 'Where should we calculate tax?',
    options: [
        { id: 'server', label: 'On the server', description: 'Every shopper sees the same total.' },
        { id: 'browser', label: 'In the browser', description: 'The total updates as the shopper types.' },
    ],
};

const layoutQuestion = {
    id: 'order-details', selection: 'single', required: true, question: 'Where should we show the order details?',
    options: [
        { id: 'beside', label: 'Beside the payment form, with prices visible all the way through checkout', description: 'Shoppers can review their order without leaving payment.' },
        { id: 'above', label: 'Above the payment form, with a shorter version once the shopper starts typing', description: 'The payment form gets the full width on small screens.' },
        { id: 'after', label: 'After payment, on a separate page with shipping and receipt information', description: 'The payment page stays short, with fewer details before purchase.' },
    ],
};

type Requests = NonNullable<AgentState['requests']>;

function questionRequest(id: string, createdAt: number, questions: readonly unknown[], questionV1?: SessionQuestionContextV1): Requests[string] {
    return {
        tool: 'AskUserQuestion', kind: 'user_action', createdAt, turnId: `turn-${id}`, arguments: { questions },
        ...(questionV1 ? { questionV1 } : {}),
    };
}

const helperRequestId = (runId: string) => buildRunScopedExecutionPermissionRequestId({ runId, controllerOccurrenceId: 'one', providerRequestId: 'question' });
const pictureQuestion = {
    id: 'pictures', selection: 'single', required: true, question: 'Which path should the pictures helper take?',
    options: [{ id: 'direct', label: 'Direct' }, { id: 'scenic', label: 'Scenic' }],
};
const roundingQuestion = {
    id: 'rounding', selection: 'single', required: true, question: 'Should sale prices be rounded?',
    options: [
        { id: 'round', label: 'Round to whole euros', description: 'The soup bowl costs 60 cents more.' },
        { id: 'exact', label: 'Keep the exact 20% off', description: 'Every price ends in cents.' },
    ],
};

/** The running helpers behind `helpers`, as their Session's Run list names them. */
export const HELPER_QUESTION_RUNS = ([['winter-offer', 'run-pictures', 'Prepare the winter pictures'], ['winter-offer', 'run-prices', 'Check the sale prices'],
    ['spring-catalogue', 'run-photos', 'Sort the photos']] as const).map(([sessionId, runId, title]) => ({ sessionId, run: ExecutionRunPublicStateSchema.parse({
        runId, callId: runId, sidechainId: runId, status: 'running', startedAtMs: 1, backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming', intent: 'delegate', display: { title } }) }));

export function createQuestionAttentionFixture(now: number, helpers = false): ActivityAttentionSource {
    const active = (id: string, name: string, requests?: Requests, manager?: string) => {
        const session = createSessionFixture({
            id, serverId: QUESTION_FIXTURE_HOME, active: true, updatedAt: now, activeAt: now,
            agentState: { requests: requests ?? {} },
            ...(manager ? { manager: { sessionId: manager } } : {}),
        });
        return session.metadata ? { ...session, metadata: { ...session.metadata, name } } : session;
    };
    const waits = { mode: 'wait', lasting: false } as const;
    const sessions = helpers ? [
        active('winter-offer', 'Winter offer', {
            tax: questionRequest('tax', now - 12 * MINUTE, [taxQuestion], waits),
            [helperRequestId('run-pictures')]: questionRequest('pictures', now - 8 * MINUTE, [pictureQuestion], waits),
            [helperRequestId('run-prices')]: questionRequest('prices', now - 6 * MINUTE, [roundingQuestion], waits),
        }),
        active('spring-catalogue', 'Spring catalogue', {
            [helperRequestId('run-photos')]: questionRequest('photos', now - 4 * MINUTE, [pictureQuestion], waits),
        }),
    ] : [
        active('checkout', 'Checkout redesign'),
        active('approval', 'Release checks', {
            release: { tool: 'Bash', createdAt: now - 2 * MINUTE, arguments: { command: 'pnpm test' } },
        }),
        active('builder-two', 'Builder 2', {
            tax: questionRequest('tax', now - 12 * MINUTE, [taxQuestion], { mode: 'wait', lasting: false }),
        }, 'checkout'),
        active('order-details', 'Order details', {
            layout: questionRequest('layout', now - 8 * MINUTE, [layoutQuestion], { mode: 'wait', lasting: false, recommendation: 'beside' }),
        }),
        active('invoice-totals', 'Invoice totals', {
            totals: questionRequest('totals', now - 32 * MINUTE, [taxQuestion],
                { mode: 'continue', assumption: 'server totals', reason: 'Receipts need the same totals as checkout.', lasting: false }),
        }),
        active('customer-receipts', 'Customer receipts', {
            details: questionRequest('details', now - 6 * MINUTE, [layoutQuestion], { mode: 'wait', lasting: false }),
            currency: questionRequest('currency', now - 4 * MINUTE, [{
                ...taxQuestion, id: 'currency', question: 'Which currency should the receipt show?',
                options: [{ id: 'paid', label: 'Payment currency', description: 'Matches the amount on the bank statement.' }],
            }], { mode: 'wait', lasting: false }),
        }),
        active('shipping-emails', 'Shipping emails', {
            email: questionRequest('email', now - 42 * MINUTE, [{
                question: 'What should the shipping email say?', header: 'Shipping email',
                options: [{ label: 'Keep it short' }, { label: 'Include delivery details' }],
            }]),
        }),
    ];
    const rows = sessions.map(session => {
        const requests = listPendingRequestListsFromSession(session, []);
        return createSessionListRenderableSessionFixture({ ...session,
            hasPendingPermissionRequests: requests.permissionRequests.length > 0,
            hasPendingUserActionRequests: requests.userActionRequests.length > 0,
            pendingRequestObservedAt: now,
        });
    });
    return {
        activeServerId: QUESTION_FIXTURE_HOME, isDataReady: true,
        sessionsById: Object.fromEntries(sessions.map(session => [session.id, session])),
        sessionListRowsByServerId: { [QUESTION_FIXTURE_HOME]: Object.fromEntries(rows.map(row => [row.id, row])) },
        ordinarySessionListMembershipByServerId: { [QUESTION_FIXTURE_HOME]: sessions.map(session => session.id) },
        sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {},
    };
}
