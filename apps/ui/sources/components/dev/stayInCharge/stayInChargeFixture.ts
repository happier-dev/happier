import type { SessionWorkSources } from '@/components/sessions/work/sessionWorkSources';
import { EMPTY_SESSION_WORKFLOW_ACTIVITY, IDLE_SESSION_MANAGED_WORKFLOW_RUNS } from '@/components/sessions/work/sessionWorkSources';
import { projectWork, type WorkReportSessionSource } from '@/components/sessions/work/workProjection';
import { readSessionWorkStatusFacts } from '@/components/work/status/sessionWorkStatusFacts';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

/** One job as the lab's story 12 tells it: Claude leads, two helpers share its account, three run on Codex. */
export const FIXTURE_NOW = Date.now();
export const FIXTURE_RESET_AT = FIXTURE_NOW + 170 * 60_000;

function helper(sessionId: string, title: string, agentId: string, limited: boolean): WorkReportSessionSource {
    const session = createSessionListRenderableSessionFixture({
        id: sessionId, active: true, activeAt: FIXTURE_NOW,
        ...(limited ? {
            latestTurnStatus: 'failed', latestTurnStatusObservedAt: FIXTURE_NOW,
            lastRuntimeIssue: { v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
                occurredAt: FIXTURE_NOW,
                usageLimit: { v: 1, resetAtMs: FIXTURE_RESET_AT, retryAfterMs: null, quotaScope: 'account', recoverability: 'wait' } },
        } : { latestTurnStatus: 'in_progress', latestTurnStatusObservedAt: FIXTURE_NOW }),
    });
    return { sessionId, managerSessionId: 'lead', title, agentId, facts: [], atMs: FIXTURE_NOW,
        statusFacts: readSessionWorkStatusFacts(session, FIXTURE_NOW), stalled: false, archived: false };
}

export function stayInChargeWorkSources(options: Readonly<{ limited: boolean }>): SessionWorkSources {
    return {
        sessionId: 'lead', serverId: null,
        workflowActivity: EMPTY_SESSION_WORKFLOW_ACTIVITY, managedRuns: IDLE_SESSION_MANAGED_WORKFLOW_RUNS,
        agentActivity: { entries: [], refreshing: false } as unknown as SessionWorkSources['agentActivity'],
        projection: projectWork({
            sessionId: 'lead',
            reportSessions: [
                helper('page', 'Page', 'claude', options.limited), helper('checkout', 'Checkout', 'claude', options.limited),
                helper('email', 'Email', 'codex', false), helper('codes', 'Codes', 'codex', false), helper('tests', 'Tests', 'codex', false),
            ],
            agentEntries: [], workflowHeadlineRuns: [], managedRuns: [], ownTriggerRunIds: new Set(),
            describeAgentStatus: entry => entry.status, describeProgress: ({ completed, total }) => `${completed} of ${total}`,
        }),
    };
}
