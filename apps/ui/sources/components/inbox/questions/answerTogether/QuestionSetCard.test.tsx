import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AgentStateSchema } from '@happier-dev/session-core/state';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createAnsweredMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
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

it('keeps a question answerable while its computer is away, and closes it once its Session has ended', async () => {
    home = await serveSessionActionHome({
        homes: [{ key: 'a', serverUrl: 'https://home-a.example.test', accountId: 'alice', profile: { name: 'Alice' } }],
        route: ({ path }) => path === '/v1/machines' ? Response.json([createPlainMachineRowFixture({ id: 'cloud', accountId: 'alice',
            machine: createAnsweredMachineFixture({ id: 'cloud', active: false, activeAt: 1 }) })]) : undefined,
    });
    const serverId = home.homes.a!.id;
    const { storage } = await import('@/sync/domains/state/storageStore');
    const { QuestionSetCard } = await import('./QuestionSetCard');
    // The card asks for the tool renderers on demand; loading them is not what this case waits for.
    await import('@/components/tools/shell/views/ToolInlineBody');
    const question = { tool: 'AskUserQuestion', kind: 'user_action' as const, turnId: 'turn-1', createdAt: 1,
        arguments: { questions: [{ question: 'Which build?', options: [{ label: 'Internal track' }, { label: 'Sideload' }] }] } };
    const apply = (archivedAt: number | null) => storage.getState().applySessions([createSessionFixture({ id: 'away', serverId, active: false, archivedAt,
        encryptionMode: 'e2ee', metadata: { machineId: 'cloud', path: '/work', host: 'cloud', homeDir: '/home/happier' },
        agentState: AgentStateSchema.parse({ requests: { question } }) })]);
    apply(null);
    const member = { key: 'question', address: { serverId, sessionId: 'away' }, sessionTitle: 'Release', request: { id: 'question', ...question } };
    const screen = await renderScreen(<AppPaneProvider><QuestionSetCard member={member} /></AppPaneProvider>);
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain('Sideload');
        expect(screen.getTextContent()).toContain(t('session.pendingMessages.answerWaitsForComputer'));
    });

    await React.act(async () => { apply(5); });
    expect(screen.getTextContent()).not.toContain('Sideload');
});
