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

    it.each(Object.entries({ ...OWNER_EVENTS, ...OWNER_WAITS }))('stay as they are (%s)', async (_kind, event) => {
        const alone = (await renderScreen(<Row event={event as never} sessionId="s1" serverId="https://home.example.test" />)).getTextContent();
        const drawn = (await renderScreen(drawnEventRows({ filter, Row }, [textRow('q', 'user-text'), eventRow('e', event), textRow('a', 'agent-text')]))).getTextContent();
        expect(alone).not.toBe('');
        expect(alone).not.toContain('Nobody can answer');
        expect(drawn).toBe(alone);
    });
});
