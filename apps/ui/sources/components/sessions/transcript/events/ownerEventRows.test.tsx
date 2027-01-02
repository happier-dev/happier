import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { t } from '@/text';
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

    const serviceId = 'happier.agent.claude/claude-subscription';
    const retry = (kind: string, extra = {}) => ({ type: 'connected-service-runtime-auth-recovery', status: 'retry_scheduled',
        serviceId, profileId: 'work', nextRetryAtMs: null, ...extra,
        diagnostic: { code: 'recovery_retry_scheduled', failurePhase: 'runtime_auth_recovery', source: 'runtime_auth_recovery',
            diagnostics: { runtimeFailureKind: kind }, suggestedActions: ['retry'] } });
    const limit = (id: string) => ({ ...textRow(id, 'agent-text', { source: 'runtime', runtimeIssueV1: {
        v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit', agentId: 'claude', occurredAt: 1,
        usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'account', recoverability: 'switch_account', planType: null,
            connectedService: { serviceId, profileId: 'work', groupId: 'team' } } } }), text: 'Usage limit reached' });
    const cancelled = { type: 'connected-service-runtime-auth-recovery', status: 'cancelled', serviceId, reason: 'usage_limit_recovery_cancelled' };
    const visible = (rows: ReturnType<typeof textRow>[]) => filter(rows.map(row => row.id), Object.fromEntries(rows.map(row => [row.id, row])));

    it('tells a limit once in the chat, however many rows the computer wrote about the wait', () => {
        const rows = [
            textRow('q', 'user-text'),
            limit('first'), eventRow('usage-retry', retry('usage_limit')),
            // The check found the same limit again: one line, not two.
            limit('again'), eventRow('usage-retry-again', retry('usage_limit')),
            eventRow('pool-used-up', retry('usage_limit', { groupId: 'team', reason: 'no_eligible_member' })),
            eventRow('sign-in-retry', retry('auth_error')),
            eventRow('stopped', cancelled),
        ];
        expect(visible(rows)).toEqual(['q', 'again', 'sign-in-retry', 'stopped']);
    });

    it.each([
        'No other account in this pool can be used right now. Waiting for one to become available.',
        'This account reached its limit. Waiting for its reset, as chosen in the settings.',
    ])('draws one line for a pool wait under a refused message and without one (%s)', async (waitMessage) => {
        const at = new Date(2030, 0, 2, 1, 0).getTime();
        const wait = (id: string) => [
            eventRow(`${id}-quota`, { type: 'agent-quota-wait', serviceId, resetAtMs: at, reason: 'connected_service_group_quota_exhausted' }),
            eventRow(`${id}-no-other`, { type: 'message', message: waitMessage }),
            eventRow(`${id}-retry`, retry('usage_limit', { groupId: 'team', reason: 'no_eligible_member', nextRetryAtMs: at })),
        ];
        const refused = [textRow('q', 'user-text'), limit('limit'), ...wait('first'), ...wait('checked-again')];
        expect(visible(refused)).toEqual(['q', 'limit']);
        expect(visible([...refused, eventRow('stopped', cancelled), textRow('next', 'user-text'), limit('limit-2'), ...wait('second')]))
            .toEqual(['q', 'limit', 'stopped', 'next', 'limit-2']);
        // The computer may write the wait before the refusal, or wait without having sent anything.
        expect(visible([textRow('q', 'user-text'), ...wait('early'), limit('limit')])).toEqual(['q', 'limit']);
        const unsent = (await renderScreen(drawnEventRows({ filter, Row }, [textRow('q', 'user-text'), ...wait('early')]))).getTextContent();
        expect(unsent.split(t('multiProviderPools.exhausted'))).toHaveLength(2);
        expect(unsent).not.toContain(waitMessage);
        // Work that went on in between was a wait of its own.
        expect(visible([limit('limit'), textRow('a', 'agent-text'), ...wait('later')])).toEqual(['limit', 'a', 'later-retry']);
    });

    it.each([
        ['quota wait', { type: 'agent-quota-wait', serviceId, resetAtMs: 1_800_000_000_000, reason: 'connected_service_group_quota_exhausted' }, 'usage limit'],
        ['quota back', { type: 'agent-quota-recovered', serviceId, reason: 'reset' }, 'usage limit'],
        // Used-up credit has no reset, so ending a wait never names one.
        ['cancelled wait', cancelled, 'stopped waiting.'],
    ] as const)('calls it the usage limit, as the card does (%s)', async (_case, event, words) => {
        const text = (await renderScreen(<Row event={event as never} sessionId="s1" serverId="https://home.example.test" />)).getTextContent().toLowerCase();
        expect(text).toContain(words);
        expect(text).not.toContain('quota');
        if (words === 'stopped waiting.') expect(text).not.toContain('reset');
    });

    it.each(Object.entries({ ...OWNER_EVENTS, ...OWNER_WAITS }))('stay as they are (%s)', async (_kind, event) => {
        const alone = (await renderScreen(<Row event={event as never} sessionId="s1" serverId="https://home.example.test" />)).getTextContent();
        const drawn = (await renderScreen(drawnEventRows({ filter, Row }, [textRow('q', 'user-text'), eventRow('e', event), textRow('a', 'agent-text')]))).getTextContent();
        expect(alone).not.toBe('');
        expect(alone).not.toContain('Nobody can answer');
        expect(drawn).toBe(alone);
    });
});
