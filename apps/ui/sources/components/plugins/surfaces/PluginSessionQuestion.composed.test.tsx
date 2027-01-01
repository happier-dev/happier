import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { SessionQuestionProps } from '@happier-dev/plugin-ui/components';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionAccessFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { clearPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import type { Session } from '@/sync/domains/state/storageTypes';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries({ ...homes, request: createSessionReadBatchFetchBoundary(homes.request) });
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storageStore');
const { captureServerCredentialAccountScopeLifetime } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { PluginSessionQuestion } = await import('./PluginSessionQuestion');
await import('@/components/tools/shell/views/ToolInlineBody');
const initialState = storage.getState();
let serverId: string;

beforeEach(async () => {
    await homes.reset();
    clearPersistenceStorage();
    storage.setState(initialState, true);
    serverId = await homes.addHome({ name: 'Shop', serverUrl: 'https://plugin-question.test', serverIdentityId: 'srv_plugin_question', accountId: 'nora', currentAccount: true });
});
afterEach(() => standardCleanup());

type Task = Readonly<{ taskId: string; ownerAccountId: string }>;
const basket: Task = { taskId: 'basket', ownerAccountId: 'nora' };
const ask = (prompt: string, createdAt: number, task?: Task, mode: 'wait' | 'continue' = 'wait') => ({
    tool: 'AskUserQuestion', kind: 'user_action', source: SESSION_NEEDS_YOU_RAISE_ACTION_ID_V1, turnId: `turn-${createdAt}`, createdAt,
    questionV1: { ...(mode === 'wait' ? { mode } : { mode, assumption: 'The delivery texts' }), type: 'decision', lasting: false },
    arguments: { ...(task ? { task } : {}), questions: [{ id: 'answer', required: true, selection: 'single', question: prompt, options: [{ id: 'yes', label: 'Yes' }] }] },
} as const);

const publishSessions = (sessions: Record<string, Session>) => storage.setState({ sessions, sessionListRowsByServerId: { [serverId]: sessions } });

function publish(requests: Record<string, ReturnType<typeof ask>>): Session {
    const shop = createSessionFixture({
        id: 'shop', serverId, active: true, activeAt: Date.now(), presence: 'online', metadata: { path: '/shop', host: 'shop' },
        agentState: { requests }, access: createSessionAccessFixture('owner'),
    });
    publishSessions({ shop });
    return shop;
}

async function show(candidates: SessionQuestionProps['candidates']) {
    const lifetime = captureServerCredentialAccountScopeLifetime({ kind: 'bound', scope: { serverId, accountId: 'nora' } });
    return await renderScreen(<AppPaneProvider><PluginSessionQuestion candidates={candidates} lifetime={lifetime} /></AppPaneProvider>);
}

it('draws only the question asked about exactly the Task a candidate names', async () => {
    publish({
        plain: ask('Without a Task?', 1),
        colleague: ask('For Kai’s Task?', 2, { taskId: 'basket', ownerAccountId: 'kai' }),
        mine: ask('For my Task?', 3, basket),
    });
    const screen = await show([{ sessionId: 'shop', task: { taskId: 'other', ownerAccountId: 'nora' }, detail: 'Beside the other' }, { sessionId: 'shop', task: basket, detail: 'Beside the basket' }]);
    const shown = screen.getTextContent();
    expect(shown).toContain('For my Task?');
    expect(shown).toContain('Beside the basket');
    expect(shown).not.toContain('Beside the other');
    expect(shown).not.toContain('Without a Task?');
});

it('draws a question its agent does not stop for', async () => {
    publish({ mine: ask('Which key pays?', 1, basket, 'continue') });
    const screen = await show([{ sessionId: 'shop', task: basket, detail: 'Beside the basket' }]);
    expect(screen.getTextContent()).toContain('Which key pays?');
    expect(screen.getTextContent()).toContain('Yes');
});

it('draws nothing for a Task nobody asks about, the same id under another owner included', async () => {
    publish({ plain: ask('Without a Task?', 1), colleague: ask('For Kai’s Task?', 2, { taskId: 'basket', ownerAccountId: 'kai' }) });
    const screen = await show([{ sessionId: 'shop', task: basket }]);
    expect(screen.getTextContent()).toBe('');
});

it('takes the first waiting question where a candidate names no Task, after the ones that do', async () => {
    publish({ mine: ask('For my Task?', 1, basket), plain: ask('Without a Task?', 2) });
    const plain = await show([{ sessionId: 'shop', task: { taskId: 'other', ownerAccountId: 'nora' } }, { sessionId: 'shop' }]);
    expect(plain.getTextContent()).toContain('For my Task?');
});

it('reads a Session once however many Tasks it is asked for', async () => {
    const readsFor = async (count: number) => {
        const session = publish({ mine: ask('For my Task?', 1, basket) });
        const reads = { session: 0, requests: 0 };
        const counted = new Proxy(session, { get: (target, name) => {
            if (name === 'agentState') reads.requests += 1;
            return Reflect.get(target, name);
        } });
        publishSessions(new Proxy<Record<string, Session>>({ shop: counted }, { get: (target, name) => {
            if (name === 'shop') reads.session += 1;
            return Reflect.get(target, name);
        } }));
        const screen = await show(Array.from({ length: count }, (_, index) => ({ sessionId: 'shop', task: { taskId: `task-${index}`, ownerAccountId: 'nora' } })));
        expect(screen.getTextContent()).toBe('');
        const counts = { ...reads }; // Publishing the next Session reads this one again.
        await screen.unmount();
        return counts;
    };
    const one = await readsFor(1);
    expect(one.session).toBeGreaterThan(0);
    expect(one.requests).toBeGreaterThan(0);
    expect(await readsFor(150)).toEqual(one);
});
