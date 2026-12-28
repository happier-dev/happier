import * as React from 'react';
import { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { projectSessionSelectionRows } from './projectSessionSelectionRows';
import { SessionSelectionList } from './SessionSelectionList';
import { SELECTION_LIST_VIRTUALIZATION_THRESHOLD } from '@/components/ui/selectionList/_constants';
import { SelectionListSearchHeader } from '@/components/ui/selectionList/SelectionListSearchHeader';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The React test renderer has no recycler viewport. Keep the SelectionList's
// own windowed renderer and let the existing recycler fixture mount visible cells.
vi.mock('@legendapp/list/react-native', async () => (
    await import('@/dev/testkit/mocks/legendList')
).createLegendListModuleMock({ renderItems: true, renderItemLimit: 4 }));
const initialStorage = storage.getState();
afterEach(() => {
    standardCleanup();
    storage.setState(initialStorage, true);
});

describe('shared Session selection list', () => {
    it('asks for the titles of the rows on screen only', async () => {
        await loadSyncSingletonForTests();
        const hydrate = vi.spyOn(sync, 'hydrateSessionListRows').mockResolvedValue(undefined);
        const sessions = Array.from({ length: SELECTION_LIST_VIRTUALIZATION_THRESHOLD + 5 }, (_, index) => createSessionFixture({
            id: `closed-${index}`, serverId: 'home-a', encryptionMode: 'e2ee', encryptedContentAvailability: undefined, metadata: null }));
        storage.setState({ sessionListRowsByServerId: { 'home-a': Object.fromEntries(sessions.map(session =>
            [session.id, buildSessionListRenderableFromSession(session)])) } });
        const rows = projectSessionSelectionRows(sessions.map(session => ({ ...session, serverId: 'home-a' })));
        await renderScreen(<SessionSelectionList sections={[{ id: 'all', rows }]} title="Sessions" testID="chooser" liveRowDetails
            searchPlaceholder="Search" emptyStateLabel="Empty" maxHeight={400} onSelectSession={vi.fn()} onRequestClose={vi.fn()} />);
        const asked = hydrate.mock.calls.flatMap(([addresses]) => addresses.map(({ sessionId }) => sessionId));
        hydrate.mockRestore();
        expect(asked.length).toBeGreaterThan(0);
        expect(new Set(asked).size).toBe(asked.length);
        expect(asked.length).toBeLessThan(rows.length);
        expect(asked).not.toContain(rows.at(-1)!.address.sessionId);
    });

    it('holds a popover at its measured content height while the result list settles', async () => {
        const rows = projectSessionSelectionRows([{ ...createSessionFixture({
            id: 'one', metadata: { host: 'machine', path: '/project', name: 'One' },
        }), serverId: 'home-a' }]);
        const screen = await renderScreen(<SessionSelectionList rows={rows} title="Sessions" testID="chooser"
            searchPlaceholder="Search" emptyStateLabel="Empty" layout="popover" maxHeight={400}
            onSelectSession={vi.fn()} onRequestClose={vi.fn()} />);

        const list = screen.findByTestId('chooser-list');
        if (!list) throw new Error('Session picker list did not mount');
        await act(async () => {
            list.props.onLayout?.({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 160 } } });
        });

        const style = StyleSheet.flatten(screen.findByTestId('chooser-list')?.props.style);
        expect(style?.height).toBeUndefined();
        expect(style?.minHeight).toBe(160);
    });

    it('shows and announces the Home on identical inline destinations across Homes', async () => {
        const candidate = (serverId: string, id: string) => ({
            ...createSessionFixture({ id, metadata: { name: 'Same title', path: '/project', host: 'machine' } }), serverId,
        });
        const choose = vi.fn();
        const a = candidate('home-a', 'a');
        const b = candidate('home-b', 'b');
        const render = (rows: ReturnType<typeof projectSessionSelectionRows>) => (
            <SessionSelectionList rows={rows} title="Sessions" testID="chooser" rowPresentation="inline"
                searchPlaceholder="Search" emptyStateLabel="Empty" maxHeight={400}
                onSelectSession={choose} onRequestClose={vi.fn()} />
        );
        const screen = await renderScreen(render(projectSessionSelectionRows([a, b])));
        expect(screen.getTextContent()).toContain('home-a');
        expect(screen.getTextContent()).toContain('home-b');
        for (const home of ['home-a', 'home-b']) {
            expect(screen.root.findAll(node => typeof node.props.accessibilityLabel === 'string'
                && node.props.accessibilityLabel.includes('Same title') && node.props.accessibilityLabel.includes(home)).length)
                .toBeGreaterThan(0);
        }
        await screen.pressByTestIdAsync('chooser-option-b');
        expect(choose).toHaveBeenCalledWith({ serverId: 'home-b', sessionId: 'b' });
        await screen.unmount();
        const single = await renderScreen(render(projectSessionSelectionRows([a])));
        expect(single.getTextContent()).not.toContain('home-a');
    });

    it('leaves the place of a Session whose folder is not known yet empty instead of calling it a status', () => {
        const [row] = projectSessionSelectionRows([{ ...createSessionFixture({ id: 'starting', metadata: null }), serverId: 'home-a' }]);
        expect(row).toMatchObject({ subtitle: '', place: '' });
    });

    it('keeps the chosen address, skips a disabled image row on ArrowDown, and closes on Escape', async () => {
        const candidates = ['first', 'disabled', 'last'].map(id => ({ ...createSessionFixture({
            id, metadata: { host: 'machine', path: '/project', name: id },
        }), serverId: 'home-a' }));
        const rows = projectSessionSelectionRows(candidates).map(row => row.address.sessionId === 'disabled'
            ? { ...row, disabledReason: "Agent can't read images" } : row);
        const chosen = vi.fn();
        const closed = vi.fn();
        const screen = await renderScreen(<SessionSelectionList rows={rows} title="Sessions" testID="chooser"
            searchPlaceholder="Search" emptyStateLabel="Empty" selectedOptionId={rows[0].id}
            maxHeight={400} onSelectSession={chosen} onRequestClose={closed} />);
        const key = async (value: string) => { await act(async () => {
            // Exercise the shared input's public event boundary; its DOM keydown adapter
            // has separate real-DOM coverage in SelectionListSearchHeader.webKeydownBridge.
            const input = screen.findByType(SelectionListSearchHeader);
            input.props.onKeyPress?.({ key: value, preventDefault() {}, stopPropagation() {} });
        }); };
        await key('ArrowDown');
        await key('Enter');
        expect(chosen).toHaveBeenCalledWith({ serverId: 'home-a', sessionId: 'last' });
        await key('Escape');
        expect(closed).toHaveBeenCalledOnce();
    });

    it('in multiple mode toggles the tapped row through the caller and never chooses it; single mode still chooses', async () => {
        const candidates = ['first', 'second'].map(id => ({ ...createSessionFixture({
            id, metadata: { host: 'machine', path: '/project', name: id },
        }), serverId: 'home-a' }));
        const rows = projectSessionSelectionRows(candidates);
        const chosen = vi.fn();
        const toggled = vi.fn();
        const leading = [{ id: 'new-session', label: 'New session' }];
        const render = (mode?: React.ComponentProps<typeof SessionSelectionList>['selectionMode']) => renderScreen(
            <SessionSelectionList rows={rows} title="Sessions" testID="chooser" searchPlaceholder="Search"
                emptyStateLabel="Empty" maxHeight={400} leadingOptions={leading} selectionMode={mode}
                onSelectSession={chosen} onRequestClose={vi.fn()} />);
        const multiple = await render({ kind: 'multiple', selectedIds: new Set([rows[0].id]), onToggle: toggled });
        expect(multiple.findByTestId('chooser-option-new-session')).toBeNull();
        expect(multiple.findByProps({ testID: 'session-list-selection-checkbox-first' }).props.checked).toBe(true);
        expect(multiple.findByProps({ testID: 'session-list-selection-checkbox-second' }).props.checked).toBe(false);
        await multiple.pressByTestIdAsync('chooser-option-second');
        expect(toggled).toHaveBeenCalledWith({ serverId: 'home-a', sessionId: 'second' });
        expect(chosen).not.toHaveBeenCalled();
        standardCleanup();

        const single = await render();
        expect(single.findAllByTestId('session-list-selection-checkbox-first')).toHaveLength(0);
        await single.pressByTestIdAsync('chooser-option-second');
        expect(chosen).toHaveBeenCalledWith({ serverId: 'home-a', sessionId: 'second' });
        expect(toggled).toHaveBeenCalledOnce();
    });

    it('repaints an inline row from the live Session list projection, so a rename shows without reopening the picker', async () => {
        const named = (name: string) => createSessionFixture({ id: 'one', metadata: { host: 'machine', path: '/project', name } });
        const seed = (name: string) => storage.setState({
            isDataReady: true,
            sessionListIndexByServerId: { 'home-a': [{ type: 'session' as const, sessionId: 'one', serverId: 'home-a' }] },
            sessionListRowsByServerId: { 'home-a': { one: buildSessionListRenderableFromSession(named(name)) } },
            ordinarySessionListMembershipByServerId: {}, concurrentSessionListCacheByServerId: {},
        });
        // The picker's page was read while the Session was still called "Opened as".
        const rows = projectSessionSelectionRows([{ ...named('Opened as'), serverId: 'home-a' }]);
        seed('Renamed once');
        const screen = await renderScreen(<SessionSelectionList rows={rows} title="Sessions" testID="chooser"
            searchPlaceholder="Search" emptyStateLabel="Empty" rowPresentation="inline" liveRowDetails
            maxHeight={400} onSelectSession={vi.fn()} onRequestClose={vi.fn()} />);
        await flushHookEffects();
        expect(screen.getTextContent()).toContain('Renamed once');
        expect(screen.getTextContent()).not.toContain('Opened as');

        await act(async () => { seed('Renamed twice'); });
        await flushHookEffects();
        expect(screen.getTextContent()).toContain('Renamed twice');
    });

    it.each([
        ['plain', 0],
        ['windowed', SELECTION_LIST_VIRTUALIZATION_THRESHOLD],
    ])('finds a renamed Session in the %s picker while it stays open', async (_mode, fillerCount) => {
        const named = (id: string, name: string) => createSessionFixture({
            id, metadata: { host: 'machine', path: '/project', name },
        });
        const filler = Array.from({ length: fillerCount }, (_, index) => named(`filler-${index}`, `Filler ${index}`));
        const seed = (name: string) => {
            const sessions = [named('one', name), ...filler];
            storage.setState({
                isDataReady: true,
                sessionListIndexByServerId: {
                    'home-a': sessions.map(session => ({ type: 'session' as const, sessionId: session.id, serverId: 'home-a' })),
                    'home-b': [{ type: 'session' as const, sessionId: 'one', serverId: 'home-b' }],
                },
                sessionListRowsByServerId: {
                    'home-a': Object.fromEntries(sessions.map(session => [session.id, buildSessionListRenderableFromSession(session)])),
                    'home-b': { one: buildSessionListRenderableFromSession(named('one', 'Other Home title')) },
                },
                ordinarySessionListMembershipByServerId: {}, concurrentSessionListCacheByServerId: {},
            });
        };
        seed('Opened as');
        const rows = projectSessionSelectionRows([...filler, named('one', 'Opened as')].map(session => ({ ...session, serverId: 'home-a' })));
        const chosen = vi.fn();
        const screen = await renderScreen(<SessionSelectionList rows={rows} title="Sessions" testID="chooser"
            searchPlaceholder="Search" emptyStateLabel="Empty" rowPresentation="inline" liveRowDetails
            maxHeight={400} onSelectSession={chosen} onRequestClose={vi.fn()} />);
        await act(async () => { await vi.dynamicImportSettled(); });
        if (fillerCount > 0) {
            expect(screen.findByTestId('chooser-option-filler-0')).toBeTruthy();
            expect(screen.findByTestId('chooser-option-one')).toBeNull();
        } else {
            expect(screen.getTextContent()).toContain('Opened as');
        }

        await act(async () => { seed('Renamed while open'); });
        await flushHookEffects();
        if (fillerCount === 0) expect(screen.getTextContent()).toContain('Renamed while open');
        const search = async (value: string) => {
            await act(async () => { screen.findByType(SelectionListSearchHeader).props.onChangeText(value); });
            await flushHookEffects();
        };
        await search('Renamed while open');
        expect(screen.findByTestId('chooser-option-one')).toBeTruthy();
        await search('Opened as');
        expect(screen.findByTestId('chooser-option-one')).toBeNull();
        await search('Other Home title');
        expect(screen.findByTestId('chooser-option-one')).toBeNull();
        await search('Renamed while open');
        await screen.pressByTestIdAsync('chooser-option-one');
        expect(chosen).toHaveBeenCalledWith({ serverId: 'home-a', sessionId: 'one' });
    });

    it('still finds a live row by its project or Machine, as the plain row subtitle did', async () => {
        const sessions = ['alpha', 'beta'].map(id => createSessionFixture({ id, metadata: { host: 'machine', path: `/work/${id}-project`, name: id } }));
        storage.setState({
            isDataReady: true,
            sessionListIndexByServerId: { 'home-a': sessions.map(session => ({ type: 'session' as const, sessionId: session.id, serverId: 'home-a' })) },
            sessionListRowsByServerId: { 'home-a': Object.fromEntries(sessions.map(session => [session.id, buildSessionListRenderableFromSession(session)])) },
            ordinarySessionListMembershipByServerId: {}, concurrentSessionListCacheByServerId: {},
        });
        const rows = projectSessionSelectionRows(sessions.map(session => ({ ...session, serverId: 'home-a' })));
        const screen = await renderScreen(<SessionSelectionList rows={rows} title="Sessions" testID="chooser"
            searchPlaceholder="Search" emptyStateLabel="Empty" rowPresentation="inline" liveRowDetails
            maxHeight={400} onSelectSession={vi.fn()} onRequestClose={vi.fn()} />);
        await flushHookEffects();
        await act(async () => { screen.findByType(SelectionListSearchHeader).props.onChangeText('beta-project'); });
        await flushHookEffects();
        expect(screen.findByTestId('chooser-option-beta')).toBeTruthy();
        expect(screen.findByTestId('chooser-option-alpha')).toBeNull();
    });
});
