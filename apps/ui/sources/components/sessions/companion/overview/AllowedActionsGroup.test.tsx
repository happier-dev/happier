import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';

import { AllowedActionsGroup, type AllowedActions } from './AllowedActionsGroup';

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('expo-router', async () => {
    const boundary = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock();
    router.push = boundary.spies.push;
    return boundary.module;
});

const serverId = 'home-a';
type Entry = AllowedActions['entries'][number];
const entry = (rowId: string, overrides: Partial<Entry> = {}): Entry => ({
    sessionId: 'shop', rowId, title: `Change ${rowId}`, settledAtMs: Date.now() - 2 * 60 * 60 * 1000, outcome: 'done',
    chatTarget: { serverId, sessionId: 'shop', jumpToSeq: 41 }, ...overrides,
});
const actions = (overrides: Partial<AllowedActions> = {}): AllowedActions => ({
    entries: [], loading: false, failed: false, retry: () => {}, hasMore: false, loadMore: () => {}, ...overrides,
});
type Screen = Awaited<ReturnType<typeof renderScreen>>;
const isOpen = (screen: Screen, testID: string) => {
    const row = screen.findHostByTestId(testID)!;
    return row.props['aria-expanded'] ?? row.props.accessibilityState?.expanded;
};
const openedAt = () => new URL(router.push.mock.calls.at(-1)![0], 'http://app.test').searchParams.get('jumpSeq');

beforeEach(() => { router.push.mockClear(); });

describe('Done without asking', () => {
    it('stands open with its count beside the heading, and says when there is more, which one press brings', async () => {
        const loadMore = vi.fn();
        const entries = [entry('a'), entry('b')];
        const screen = await renderScreen(<AllowedActionsGroup testID="done" actions={actions({ entries, hasMore: true, loadMore })} />);
        try {
            expect(screen.getTextContent()).toMatch(/^Done without asking 2\+ /);
            expect(screen.getTextContent()).toContain('Change b');
            await screen.pressByTestIdAsync('done-more');
            expect(loadMore).toHaveBeenCalledOnce();
            await screen.update(<AllowedActionsGroup testID="done" actions={actions({ entries: [...entries, entry('last')] })} />);
            expect(screen.getTextContent()).toMatch(/^Done without asking 3 Change a/);
            expect(screen.findHostByTestId('done-more')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('shows the first five and the rest on a press, and only then offers the next page', async () => {
        const entries = Array.from({ length: 8 }, (_, index) => entry(`row-${index}`));
        const shown = (screen: Screen) => entries.filter(({ rowId }) => screen.findHostByTestId(`done:${rowId}`) !== null).length;
        const all = await renderScreen(<AllowedActionsGroup testID="done" actions={actions({ entries })} />);
        try {
            expect(shown(all)).toBe(5);
            expect(all.getTextContent()).toContain('Show all 8');
            await all.pressByTestIdAsync('done-all');
            expect(shown(all)).toBe(8);
            expect(all.findHostByTestId('done-all')).toBeNull();
            // What comes in front doesn't fold the list the person opened.
            await all.update(<AllowedActionsGroup testID="done" actions={actions({ entries: [entry('new'), ...entries] })} />);
            expect(shown(all)).toBe(8);
            expect(all.findHostByTestId('done:new')).not.toBeNull();
        } finally { await all.unmount(); }
        const some = await renderScreen(<AllowedActionsGroup testID="done" actions={actions({ entries, hasMore: true })} />);
        try {
            // Eight are not all there are.
            expect(some.getTextContent()).not.toContain('Show all');
            expect(some.findHostByTestId('done-more')).toBeNull();
            await some.pressByTestIdAsync('done-all');
            expect(shown(some)).toBe(8);
            expect(some.findHostByTestId('done-more')).not.toBeNull();
            // One more than five is simply shown.
            await some.update(<AllowedActionsGroup testID="done" actions={actions({ entries: entries.slice(0, 6) })} />);
            expect(shown(some)).toBe(6);
        } finally { await some.unmount(); }
    });

    it('puts the same thing done several times on one card, which opens to each time at its own place', async () => {
        const close = (rowId: string, jumpToSeq: number, overrides: Partial<Entry> = {}) => entry(rowId, {
            title: 'Close issue · PRs & Issues', chatTarget: { serverId, sessionId: 'shop', jumpToSeq }, ...overrides,
        });
        const entries = [close('new', 50), entry('a'), close('old', 30), close('half', 20, { outcome: 'partly' }), close('elsewhere', 10, { sessionId: 'stock' })];
        const screen = await renderScreen(<AllowedActionsGroup testID="done" actions={actions({ entries })} />);
        const card = 'done:equal:old-row';
        try {
            // The count says entries, not cards.
            expect(screen.getTextContent()).toMatch(/^Done without asking 5 /);
            expect(screen.findHostByTestId(card)?.props.accessibilityLabel).toBe(joinHappierFacts('Close issue · PRs & Issues', '2 times'));
            expect(isOpen(screen, card)).toBe(false);
            expect(screen.findHostByTestId('done:new')).toBeNull();
            // Another outcome and another conversation are not the same thing.
            expect(screen.findHostByTestId('done:half')).not.toBeNull();
            expect(screen.findHostByTestId('done:elsewhere')).not.toBeNull();
            await screen.pressByTestIdAsync(card);
            expect(router.push).not.toHaveBeenCalled();
            expect(isOpen(screen, card)).toBe(true);
            await screen.pressByTestIdAsync('done:old');
            expect(openedAt()).toBe('at-or-before:30');
            await screen.pressByTestIdAsync('done:new');
            expect(openedAt()).toBe('at-or-before:50');
            // The same card stays open when one more joins it and when more may follow.
            await screen.update(<AllowedActionsGroup testID="done" actions={actions({ entries: [close('newest', 60), ...entries], hasMore: true })} />);
            expect(screen.findHostByTestId(card)?.props.accessibilityLabel).toBe(joinHappierFacts('Close issue · PRs & Issues', '3+ times'));
            expect(isOpen(screen, card)).toBe(true);
            expect(screen.findHostByTestId('done:newest')).not.toBeNull();
            await screen.pressByTestIdAsync(card);
            expect(isOpen(screen, card)).toBe(false);
        } finally { await screen.unmount(); }
    });

    it('draws a title without its one closing full stop, and every other ending as it is', async () => {
        const kept = ['Start plan run', 'Looking…', 'Wait...', 'Really?', 'Ask first. Then send.'];
        const entries = [entry('a', { title: 'Hand off a task.' }), ...kept.map((title, index) => entry(`kept-${index}`, { title })),
            entry('new', { title: 'Start review.' }), entry('old', { title: 'Start review.' })];
        const screen = await renderScreen(<AllowedActionsGroup testID="done" actions={actions({ entries })} />);
        const name = (testID: string) => screen.findHostByTestId(testID)?.props.accessibilityLabel;
        try {
            await screen.pressByTestIdAsync('done-all');
            expect(name('done:a')).toBe('Hand off a task');
            expect(kept.map((_, index) => name(`done:kept-${index}`))).toEqual(kept);
            expect(name('done:equal:old-row')).toBe(joinHappierFacts('Start review', '2 times'));
            await screen.pressByTestIdAsync('done:equal:old-row');
            expect(name('done:old')).toMatch(/^Start review[^.]/);
            expect(screen.getTextContent()).not.toMatch(/a task\.|review\./);
        } finally { await screen.unmount(); }
    });

    it('adds a word only to what was partly done or has no known outcome', async () => {
        const screen = await renderScreen(<AllowedActionsGroup testID="done" actions={actions({ entries: [
            entry('a'), entry('b', { outcome: 'partly' }), entry('c', { outcome: 'unknown' }),
        ] })} />);
        try {
            expect(['a', 'b', 'c'].map(id => screen.findHostByTestId(`done:${id}`)?.props.accessibilityLabel))
                .toEqual(['Change a', joinHappierFacts('Change b', 'Partly done'), joinHappierFacts('Change c', 'Outcome unknown')]);
        } finally { await screen.unmount(); }
    });

    it('opens the chat at the nearest line before the entry', async () => {
        const screen = await renderScreen(<AllowedActionsGroup testID="done" actions={actions({ entries: [entry('a')] })} />);
        try {
            await screen.pressByTestIdAsync('done:a');
            const opened = new URL(router.push.mock.calls.at(-1)![0], 'http://app.test');
            expect(opened.pathname).toBe('/session/shop');
            expect(Object.fromEntries(opened.searchParams)).toEqual({ serverId, jumpSeq: 'at-or-before:41' });
        } finally { await screen.unmount(); }
    });

    it('names the conversation only where several stand together', async () => {
        const base = createSessionFixture();
        storage.getState().applySessions([createSessionFixture({ id: 'shop', serverId, encryptionMode: 'plain',
            metadata: { ...base.metadata!, name: 'Spring sale' } })]);
        const entries = [entry('a', { outcome: 'partly' })];
        const screen = await renderScreen(<AllowedActionsGroup testID="done" namesConversation actions={actions({ entries })} />);
        try {
            expect(screen.findHostByTestId('done:a')?.props.accessibilityLabel).toBe(joinHappierFacts('Change a', 'Partly done', 'Spring sale'));
            await screen.update(<AllowedActionsGroup testID="done" actions={actions({ entries })} />);
            expect(screen.findHostByTestId('done:a')?.props.accessibilityLabel).toBe(joinHappierFacts('Change a', 'Partly done'));
        } finally { await screen.unmount(); }
    });

    it('starts a card with the Agent of its conversation, keeps its place where that is not known, and leaves the single times without', async () => {
        const base = createSessionFixture();
        storage.getState().applySessions([createSessionFixture({ id: 'shop', serverId, encryptionMode: 'plain',
            metadata: { ...base.metadata!, flavor: 'codex' } })]);
        const entries = [entry('a'), entry('same-1', { title: 'Close issue' }), entry('same-2', { title: 'Close issue' }), entry('b', { sessionId: 'not-loaded' })];
        const screen = await renderScreen(<AllowedActionsGroup testID="done" actions={actions({ entries })} />);
        try {
            expect(screen.findHostByTestId('done:a.agent')).not.toBeNull();
            expect(screen.findHostByTestId('done:equal:same-2-row.agent')).not.toBeNull();
            expect(screen.findHostByTestId('done:b.agent')).toBeNull();
            expect(screen.findHostByTestId('done:b')).not.toBeNull();
            await screen.pressByTestIdAsync('done:equal:same-2-row');
            expect(screen.findHostByTestId('done:same-1')).not.toBeNull();
            expect(screen.findHostByTestId('done:same-1.agent')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('offers Retry where the read failed, keeps what it has, and draws nothing when there is nothing', async () => {
        const retry = vi.fn();
        const screen = await renderScreen(<AllowedActionsGroup testID="done" actions={actions({ loading: true })} />);
        try {
            expect(screen.findHostByTestId('done')).toBeNull();
            await screen.update(<AllowedActionsGroup testID="done" actions={actions({ failed: true, retry })} />);
            expect(screen.findByTestId('done-failed')).not.toBeNull();
            await screen.pressByTestIdAsync('done-failed-action');
            expect(retry).toHaveBeenCalledOnce();
            await screen.update(<AllowedActionsGroup testID="done" actions={actions({ entries: [entry('a')], hasMore: true, failed: true, retry })} />);
            expect(screen.getTextContent()).toContain('Change a');
            expect(screen.findHostByTestId('done-more')).toBeNull();
            await screen.pressByTestIdAsync('done-failed-action');
            expect(retry).toHaveBeenCalledTimes(2);
            await screen.update(<AllowedActionsGroup testID="done" actions={actions()} />);
            expect(screen.findHostByTestId('done')).toBeNull();
        } finally { await screen.unmount(); }
    });
});
