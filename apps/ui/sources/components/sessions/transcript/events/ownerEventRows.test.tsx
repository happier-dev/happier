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

    it.each(Object.entries({ ...OWNER_EVENTS, ...OWNER_WAITS }))('stay as they are (%s)', async (_kind, event) => {
        const alone = (await renderScreen(<Row event={event as never} sessionId="s1" serverId="https://home.example.test" />)).getTextContent();
        const drawn = (await renderScreen(drawnEventRows({ filter, Row }, [textRow('q', 'user-text'), eventRow('e', event), textRow('a', 'agent-text')]))).getTextContent();
        expect(alone).not.toBe('');
        expect(alone).not.toContain('Nobody can answer');
        expect(drawn).toBe(alone);
    });
});
