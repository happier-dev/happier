import { buildHomeQuestionFacts } from '@/activity/presentation/homeQuestionFacts';
import { createQuestionAttentionFixture, QUESTION_FIXTURE_HOME } from '@/components/dev/inbox/questionAttentionFixtures';
import { createWayNoticeFixture } from '@/components/dev/ways/wayNoticeFixture';
import type { MachinesNeedingAttentionSummary } from '@/components/machines/attention/useMachinesNeedingAttention';
import { describeMachineReasonPhrase, resolveMachineReasonAction } from '@/components/machines/summary/machineResourceSentences';
import type { HomeAttention } from '@/hooks/inbox/useHomeAttention';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { listPendingUserActionRequestsFromSession } from '@/sync/domains/session/pending/listPendingSessionRequests';

export type HomeAttentionFixtureScene = 'question' | 'longQuestion' | 'computerAndQuestion' | 'way' | 'quiet';

export function isHomeAttentionFixtureScene(value: unknown): value is HomeAttentionFixtureScene {
    return value === 'question' || value === 'longQuestion' || value === 'computerAndQuestion' || value === 'way' || value === 'quiet';
}

const noop = async () => {};

export function createHomeAttentionFixture(scene: HomeAttentionFixtureScene, now: number, scope: ServerAccountScope | null = null) {
    const source = createQuestionAttentionFixture(now);
    const id = scene === 'longQuestion' ? 'order-details' : 'builder-two';
    const session = source.sessionsById[id];
    const request = session ? listPendingUserActionRequestsFromSession(session, [])[0] : undefined;
    const facts = session && request && scene !== 'quiet' && scene !== 'way'
        ? buildHomeQuestionFacts({ serverId: QUESTION_FIXTURE_HOME, sessionId: id }, 'specimen-account', session, request) : null;
    const attention: HomeAttention = {
        question: facts ? { ...facts, leadTitle: facts.leadId ? source.sessionsById[facts.leadId]?.metadata?.name ?? null : null,
            open: noop, phase: 'idle', answersHeld: false, waitsForResume: false, answeredElsewhere: false, error: null, answer: noop, retry: noop, check: noop } : null,
        way: scene === 'way' && scope ? { entry: createWayNoticeFixture(now, scope), serverId: scope.serverId } : null,
        otherCount: scene === 'way' ? 2 : scene === 'question' ? 3 : 0,
        incomplete: false,
    };
    const reason = { key: 'memory', level: 'needs_you', since: now,
        metric: 'memory', kind: 'memory_pressure', pressure: 'critical', swapping: true } as const;
    const action = resolveMachineReasonAction(reason);
    const machine: MachinesNeedingAttentionSummary | null = scene === 'computerAndQuestion' ? {
        title: describeMachineReasonPhrase('Workshop', reason), actionLabel: action.label,
        machine: { machineId: 'workshop', serverId: QUESTION_FIXTURE_HOME, tab: action.tab },
    } : null;
    return { attention, machine };
}
