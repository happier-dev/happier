import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    // The boot context is immutable. Start a real frame realm before any runtime imports.
    vi.resetModules();
    vi.stubGlobal('window', { location: new URL('https://app.example.test/embed/s1'), addEventListener() {}, removeEventListener() {} });
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());

import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { Message } from '@happier-dev/session-core/messages';
import { SESSION_FOLLOW_WAKE_EVENT_MESSAGE } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createSessionMessagesFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { drawnEventRows, eventRow, OWNER_EVENTS, OWNER_WAITS, RECOVERED, textRow } from './ownerEventRows.testkit';

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { TranscriptEventRow: Row } = await import('./TranscriptEventRow');
const { filterVisibleTranscriptMessageIds: filter } = await import('./runtimeIssueRepeatProjection');
const { AppSessionTranscriptSourceProvider, useSessionIntentionalRestartSourceEvents } = await import('../source/appSessionTranscriptSource');
const { storage } = await import('@/sync/domains/state/storageStore');
const { WorkerUpdateCard } = await import('@/components/sessions/work/WorkerUpdateCard');
const read = async (messages: readonly Message[]) => (await renderScreen(drawnEventRows({ filter, Row }, messages))).getTextContent();
const OWNER_WORDS = 'Acme Models on studio-mac reached the limit of acme-work';
const FAILED_RUN = { v: 1, workerKind: 'execution_run', workerId: 'w', ownerState: 'failed', wake: 'finished', headline: 'Check the build',
    result: OWNER_WORDS, canInspect: false } as const;
const NOBODY = 'Nobody can answer right now. You can still write, and your message will wait.';

describe('the owner\'s event rows in a visitor\'s frame', () => {
    afterEach(standardCleanup);

    it.each(Object.entries(OWNER_EVENTS))('doesn\'t show what only the owner can act on (%s)', async (_kind, event) => {
        expect(await read([textRow('q', 'user-text'), eventRow('e', event)])).toBe('');
    });

    it.each(Object.entries(OWNER_WAITS))('says only that nobody can answer while the chat stands still (%s)', async (_kind, event) => {
        const question = textRow('q', 'user-text');
        expect(await read([question, eventRow('old', event), eventRow('e', event)])).toBe(NOBODY);
        expect(await read([question, eventRow('e', event), textRow('more', 'user-text'), eventRow('usage', { type: 'mcp-binding-usage' })])).toBe(NOBODY);
        // Answered, recovered or already said by the failed answer itself.
        expect(await read([question, eventRow('e', event), textRow('a', 'agent-text')])).toBe('');
        expect(await read([question, eventRow('e', event), eventRow('r', RECOVERED)])).toBe('');
        expect(await read([question, textRow('f', 'agent-text', { source: 'runtime', runtimeIssueCode: 'usage_limit' }), eventRow('e', event)])).toBe('');
    });

    it('still says that nobody can answer where the App leaves the wait to its card', async () => {
        const { groupId: _groupId, reason: _reason, ...oneAccount } = OWNER_WAITS.usageLimitRetry;
        expect(await read([textRow('q', 'user-text'), eventRow('e', oneAccount)])).toBe(NOBODY);
    });

    it('keeps the rows that name nothing of the owner\'s', async () => {
        expect(await read([eventRow('e', { type: 'goal-changed' })])).not.toBe('');
        expect(await read([eventRow('e', { type: 'message', message: SESSION_FOLLOW_WAKE_EVENT_MESSAGE })])).not.toBe('');
        expect(await read([eventRow('e', { type: 'runtime-config-outcome', runtime: 'codex', status: 'applied', message: 'set',
            changes: [{ key: 'reasoningEffort', effective: 'medium' }] })])).toContain('Medium');
    });

    it('says nothing of an account switch in the status line', async () => {
        const previous = storage.getState();
        const session = createSessionFixture({ id: 's1', active: true });
        const row = eventRow('e', OWNER_EVENTS.switchAttempt);
        try {
            storage.setState({ sessions: { s1: session }, sessionMessages: { s1: createSessionMessagesFixture({
                messageIdsOldestFirst: ['e'], messagesById: { e: row }, isLoaded: true }) } });
            const hook = await renderHook(useSessionIntentionalRestartSourceEvents, {
                wrapper: props => <AppSessionTranscriptSourceProvider sessionId="s1">{props.children}</AppSessionTranscriptSourceProvider> });
            expect(hook.getCurrent()).toEqual([]);
            await hook.unmount();
        } finally { storage.setState(previous, true); }
    });

    it.each([
        ['with its typed cause', { ...FAILED_RUN, runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', source: 'usage_limit', code: 'usage_limit',
            occurredAt: 1, sanitizedPreview: OWNER_WORDS } }, 'The answer failed. Try again later.'],
        ['with only its own text', FAILED_RUN, ''],
        ['of a workflow', { ...FAILED_RUN, workerKind: 'workflow_run' }, ''],
    ] as const)('names no cause of a failed worker (%s)', async (_case, update, words) => {
        const screen = await renderScreen(<AppSessionTranscriptSourceProvider sessionId="s1">
            <WorkerUpdateCard update={update as WorkerUpdateV1} navigationEnabled={false} /></AppSessionTranscriptSourceProvider>);
        expect(screen.getTextContent()).toContain('Check the build');
        expect(screen.getTextContent()).toContain(words);
        expect(screen.getTextContent()).not.toMatch(/Acme|studio-mac|limit/i);
        expect(screen.findByTestId('worker-update-details-toggle')).toBeNull();
    });
});
