import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { serveSessionActionHome } from '@/dev/testkit/harness/sessionActionHome';
import { t } from '@/text';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

let home: Awaited<ReturnType<typeof serveSessionActionHome>>;
afterEach(async () => {
    await standardCleanup();
    await home.dispose();
});

it.each([
    { why: 'its computer was shut down', ended: { lifecycleState: 'stopped' }, says: 'session.pendingMessages.answerWaitsForResume' },
    { why: 'a person stopped it', ended: { sessionExplicitStopV1: { v: 1, cause: 'explicit_stop', requestId: 'stop', requestedAtMs: 2 } }, says: 'session.pendingMessages.answerWaitsForResume' },
    { why: 'its computer is asleep', ended: {}, says: 'answerTogether.waiting' },
] as const)('a kept answer to a Session nobody opened here says what it waits for when $why', async ({ ended, says }) => {
    const base = { id: 'asker', active: false, encryptionMode: 'plain' as const,
        metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier', ...ended } };
    home = await serveSessionActionHome({
        homes: [{ key: 'a', serverUrl: 'https://home-a.example.test', accountId: 'alice', profile: { name: 'Alice' } }],
        route: ({ path }) => path === '/v2/sessions/asker'
            ? Response.json(createPlainSessionByIdResponseFixture(createSessionFixture(base))) : undefined,
    });
    const serverId = home.homes.a!.id;
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { SettledQuestion } = await import('./SettledQuestion');
    const screen = await renderScreen(<SettledQuestion onSendAgain={() => {}} onLook={() => {}} entry={{
        key: 'kept', sending: false, outcome: 'waiting', skipped: false, answered: 1, total: 1, ready: true, words: ['Internal track'], heldText: [],
        member: { key: 'kept', address: { serverId, sessionId: 'asker' }, sessionTitle: 'Release',
            request: { id: 'question', tool: 'AskUserQuestion', kind: 'user_action', createdAt: 1, arguments: { questions: [{ question: 'Which build?' }] } } },
    }} />);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t(says)));
    if (says === 'answerTogether.waiting') {
        await vi.waitFor(() => expect(storage.getState().sessions.asker).toBeDefined());
        expect(screen.getTextContent()).toContain(t(says));
        return;
    }
    expect(screen.getTextContent()).not.toContain(t('answerTogether.waiting'));
    await React.act(async () => { storage.getState().markSessionResuming('asker'); });
    expect(screen.getTextContent()).toContain(t('session.resuming'));
});
