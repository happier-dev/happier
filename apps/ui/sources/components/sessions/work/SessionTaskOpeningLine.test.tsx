import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildWorkBoardItemKeyV1 } from '@happier-dev/protocol/boards/workBoardV1';

import { pressTestInstanceAsync, renderScreen, standardCleanup } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import type { BoardTaskItems } from '@/components/boards/model/boardTaskItems';

const { module: routerModule, spies } = createExpoRouterMock();
vi.mock('expo-router', () => routerModule);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { ListHeader } = await import('@/components/sessions/transcript/ChatListFrameSlots');
const { SessionHeaderTaskLinks, SessionHeaderTaskLinksProvider } = await import('@/components/sessions/shell/view/SessionHeaderTaskLinks');
const { OnTaskPageContext, PresentedSessionTaskItemsContext, projectSessionTaskLinks } = await import('./sessionWorkTaskItems');

afterEach(standardCleanup);

const SCOPE = { serverId: 'home', accountId: 'nora' };
const linked = (itemId: string, facts: object = {}) => {
    const ref = { kind: 'task' as const, pluginId: 'happier.triage', qualifiedId: { serverId: 'home', id: itemId } };
    return { ref, item: { title: `Task ${itemId}`, linkedSessions: [{ serverId: 'home', sessionId: 'worker' }], page: { pageId: 'triage', subPath: `task/${itemId}` }, task: facts } };
};

const itemsOf = (tasks: readonly ReturnType<typeof linked>[]) => ({ linkedRefs: tasks.map(({ ref }) => ref), items: new Map(tasks.map(({ ref, item }) => [buildWorkBoardItemKeyV1(ref as never), item])) }) as unknown as BoardTaskItems;

async function open(...tasks: ReturnType<typeof linked>[]) {
    return renderScreen(start(itemsOf(tasks)));
}

function start(items: BoardTaskItems) {
    return <PresentedSessionTaskItemsContext.Provider value={{ sessionId: 'worker', scope: SCOPE, items, links: projectSessionTaskLinks(items, 'worker', 'home') }}>
        <ListHeader startOf={{ sessionId: 'worker', serverId: 'home' }} />
    </PresentedSessionTaskItemsContext.Provider>;
}

it.each([
    ['it holds', { claim: { sessionId: 'worker' } }],
    ['it brought back', { returnedBy: { sessionId: 'worker' } }],
])('begins with the Task %s, and a press opens that Task', async (_case, facts) => {
    const screen = await open(linked('7', facts), linked('8'));
    expect(screen.getTextContent(screen.findByTestId('transcript-session-task')!)).toBe('For the task Task 7');
    await pressTestInstanceAsync(screen.findByTestId('transcript-session-task-open')!);
    expect(JSON.stringify(spies.push.mock.calls.at(-1))).toContain('task/7');
});

it('names no Task that is only linked, that a background Run or another Session holds, or where it works for several', async () => {
    const run = { sessionId: 'worker', runId: 'run' };
    for (const tasks of [[linked('7')], [linked('7', { claim: run })], [linked('7', { returnedBy: run })], [linked('7', { claim: { sessionId: 'another' } })], [linked('7', { claim: { sessionId: 'worker' } }), linked('8', { claim: { sessionId: 'worker' } })]]) {
        const screen = await open(...tasks);
        expect(screen.findByTestId('transcript-session-task')).toBeNull();
        await screen.unmount();
    }
});

it('stays away inside the small screen on the Task\'s own page, which already names it', async () => {
    const screen = await renderScreen(<OnTaskPageContext.Provider value>{start(itemsOf([linked('7', { claim: { sessionId: 'worker' } })]))}</OnTaskPageContext.Provider>);
    expect(screen.findByTestId('transcript-session-task')).toBeNull();
});

it('names a Task once: the header leaves out the one the chat begins with, and keeps every other', async () => {
    const held = { claim: { sessionId: 'worker' } };
    for (const [tasks, inTheHeader] of [
        [[linked('7', held), linked('8')], 'Task 8'],
        [[linked('7', held)], ''],
        [[linked('7', held), linked('8', held)], 'Task 7 Task 8'],
    ] as const) {
        const items = itemsOf(tasks);
        const screen = await renderScreen(<PresentedSessionTaskItemsContext.Provider value={{ sessionId: 'worker', scope: SCOPE, items, links: projectSessionTaskLinks(items, 'worker', 'home') }}>
            <SessionHeaderTaskLinksProvider taskSession={{ sessionId: 'worker', scope: SCOPE }}><SessionHeaderTaskLinks folded={false} onWidth={() => undefined} /></SessionHeaderTaskLinksProvider>
        </PresentedSessionTaskItemsContext.Provider>);
        expect(screen.getTextContent()).toBe(inTheHeader);
        await screen.unmount();
    }
});
