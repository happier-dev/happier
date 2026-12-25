import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    // The boot context is immutable. Start a real frame realm before any runtime imports.
    vi.resetModules();
    vi.stubGlobal('window', { location: new URL('https://app.example.test/embed/s1'), addEventListener() {}, removeEventListener() {} });
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

import type { AgentEvent } from '@happier-dev/session-core/raw';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storageStore');
const { TranscriptEventRow } = await import('./TranscriptEventRow');
const previous = storage.getState();

describe('a stopped chat in a visitor\'s frame', () => {
    afterEach(() => { standardCleanup(); storage.setState(previous, true); });

    it.each([['idle_sessions', 'This chat ended because nobody wrote for a while.'], ['memory_guard', 'This chat ended.'], ['ceiling', 'This chat ended.']] as const)(
        'says only that nobody wrote, or that it ended, while the chat is at rest (%s)', async (rule, words) => {
            const event = { type: 'message', message: 'requested', sessionStopV1: { v: 1, status: 'requested', at: 1_000, rule,
                idleMs: 900_000, freedBytes: 820 * 1024 ** 2, ceilingBytes: 1024 ** 3 } } as unknown as AgentEvent;
            const show = (active: boolean) => storage.setState({ sessions: { s1: createSessionFixture({ id: 's1', active }) } });
            show(true);
            const screen = await renderScreen(<TranscriptEventRow event={event} sessionId="s1" serverId="https://home.example.test" />);
            expect(screen.getTextContent()).toBe('');
            await act(async () => { show(false); });
            expect(screen.getTextContent()).toBe(words);
            await act(async () => { show(true); });
            expect(screen.getTextContent()).toBe('');
        });
});
