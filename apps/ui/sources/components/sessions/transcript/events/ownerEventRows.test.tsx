import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { drawnEventRows, eventRow, OWNER_EVENTS, OWNER_WAITS, textRow } from './ownerEventRows.testkit';

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { TranscriptEventRow: Row } = await import('./TranscriptEventRow');
const { filterVisibleTranscriptMessageIds: filter } = await import('./runtimeIssueRepeatProjection');

describe('the owner\'s event rows in the owner\'s app', () => {
    afterEach(standardCleanup);

    it('replaces a repaired connected-account sign-in question with the recovery notice', () => {
        const serviceId = 'happier.agent.claude/claude-subscription';
        const question = (id: string, profileId: string) => ({ ...textRow(id, 'agent-text', {
            source: 'runtime',
            runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', source: 'auth_error',
                code: 'provider_endpoint_auth_required', agentId: 'claude', occurredAt: 1,
                usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account',
                    recoverability: 'wait', planType: null, connectedService: { serviceId, profileId, groupId: null } },
            },
        }), text: 'Claude is not signed in' });
        const rows = [
            question('other-account', 'personal'),
            question('repaired', 'work'),
            eventRow('recovered', { type: 'connected-service-runtime-auth-recovery',
                status: 'recovered', reason: 'sign_in_recovery_succeeded', serviceId, profileId: 'work' }),
            textRow('answer', 'agent-text'),
            question('latest-refusal', 'work'),
        ];
        expect(filter(rows.map(row => row.id), Object.fromEntries(rows.map(row => [row.id, row]))))
            .toEqual(['other-account', 'recovered', 'answer', 'latest-refusal']);
    });

    it('hides withdrawn assistant rows after a live revision and on first read', () => {
        const ids = ['earlier', 'streamed', 'direct', 'answer'];
        const before = Object.fromEntries(ids.map(id => [id, textRow(id, 'agent-text')]));
        const final = {
            ...before,
            streamed: {
                ...textRow('streamed', 'agent-text', {
                    happierStreamSegmentV1: {
                        v: 1, segmentLocalId: 'streamed', segmentKind: 'assistant',
                        segmentState: 'complete', textGeneration: 1,
                    },
                }),
                text: '',
            },
            direct: {
                ...textRow('direct', 'agent-text', { runtimeEventKind: 'transcript-message-retracted' }),
                text: '',
            },
        };
        expect(filter(ids, before)).toEqual(ids);
        expect(filter(ids, final)).toEqual(['earlier', 'answer']);
        expect(filter(ids, { ...final })).toEqual(['earlier', 'answer']);
    });

    it('leaves a usage limit\'s retry notice to the limit line and the card, and keeps why a pool has no account left', () => {
        const retry = (kind: string, extra = {}) => ({ type: 'connected-service-runtime-auth-recovery', status: 'retry_scheduled',
            serviceId: 'happier.agent.claude/claude-subscription', profileId: 'work', nextRetryAtMs: null, ...extra,
            diagnostic: { code: 'recovery_retry_scheduled', failurePhase: 'runtime_auth_recovery', source: 'runtime_auth_recovery',
                diagnostics: { runtimeFailureKind: kind }, suggestedActions: ['retry'] } });
        const limit = (id: string) => ({ ...textRow(id, 'agent-text', { source: 'runtime', runtimeIssueCode: 'usage_limit' }), text: 'Usage limit reached' });
        const rows = [
            textRow('q', 'user-text'),
            limit('first'), eventRow('usage-retry', retry('usage_limit')),
            // The check found the same limit again: one line, not two.
            limit('again'), eventRow('usage-retry-again', retry('usage_limit')),
            eventRow('pool-used-up', retry('usage_limit', { groupId: 'team', reason: 'no_eligible_member' })),
            eventRow('sign-in-retry', retry('auth_error')),
            eventRow('stopped', { type: 'connected-service-runtime-auth-recovery', status: 'cancelled',
                serviceId: 'happier.agent.claude/claude-subscription', reason: 'usage_limit_recovery_cancelled' }),
        ];
        expect(filter(rows.map(row => row.id), Object.fromEntries(rows.map(row => [row.id, row]))))
            .toEqual(['q', 'again', 'pool-used-up', 'sign-in-retry', 'stopped']);
    });

    it.each(Object.entries({ ...OWNER_EVENTS, ...OWNER_WAITS }))('stay as they are (%s)', async (_kind, event) => {
        const alone = (await renderScreen(<Row event={event as never} sessionId="s1" serverId="https://home.example.test" />)).getTextContent();
        const drawn = (await renderScreen(drawnEventRows({ filter, Row }, [textRow('q', 'user-text'), eventRow('e', event), textRow('a', 'agent-text')]))).getTextContent();
        expect(alone).not.toBe('');
        expect(alone).not.toContain('Nobody can answer');
        expect(drawn).toBe(alone);
    });
});
