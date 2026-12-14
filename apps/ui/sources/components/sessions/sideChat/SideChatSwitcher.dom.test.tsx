/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Dimensions } from 'react-native';
import { expect, it, vi } from 'vitest';

import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storageStore';
import { SideChatSwitcher } from './SideChatSwitcher';

vi.mock('react-native', async () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => {
    const { View, ScrollView, Text } = await import('react-native');
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsRealModule());
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('react-native-keyboard-controller', () => ({
    KeyboardAvoidingView: (props: React.PropsWithChildren<Record<string, unknown>>) => React.createElement('div', props),
}));

it('shows live bodyless rows in the current Home and opens the exact row once', async () => {
    const home = 'side-chat-switcher-test-home';
    const otherHome = 'side-chat-switcher-other-home';
    const first = { serverId: home, sessionId: 'session' };
    const reusedId = { ...first, serverId: otherHome };
    const buildRow = (name: string) => createSessionListRenderableSessionFixture({
        id: first.sessionId,
        metadata: { name, host: 'runner', path: '/workspace' },
    });
    const previous = storage.getState();
    const setRows = (name: string) => storage.setState({
        profileScope: { serverId: home, accountId: 'account' },
        sessionListRowsByServerId: {
            [home]: { [first.sessionId]: buildRow(name) },
            [otherHome]: { [first.sessionId]: buildRow('Other Home') },
        },
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const open = vi.fn(async () => ({ status: 'applied' as const }));
    const close = vi.fn();
    let closedBeforeNewChat = false;
    const newChat = vi.fn(() => {
        // The shell captures the opener before it closes the switcher.
        closedBeforeNewChat = close.mock.calls.length > 0;
        close();
    });
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 120, width: 200, height: 40, top: 120, left: 100, right: 300, bottom: 160, toJSON: () => ({}),
    });
    const render = () => {
        function Harness() {
            const anchorRef = React.useRef<HTMLButtonElement>(null);
            return <>
                <button ref={anchorRef}>Switcher</button>
                <SideChatSwitcher anchorRef={anchorRef} active={[first]} recents={[first, reusedId]}
                    serverId={home} open={open} onClose={close} onNew={newChat}
                    recordRef={{ kind: 'design-work', id: 'foreground-design' }} />
            </>;
        }
        return root.render(<Harness />);
    };
    const row = () => document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-active-session"]');
    try {
        setRows('Initial title');
        await act(async () => render());
        expect(row()?.textContent).toContain('Initial title');
        expect(document.body.textContent).not.toContain('Other Home');
        expect(document.querySelector('[data-testid="side-chat-switcher-recent-session"]')).toBeNull();
        const footerActions = [...document.querySelectorAll(
            '[data-testid="side-chat-switcher-new"], [data-testid="side-chat-switcher-open-session"], [data-testid="side-chat-switcher-open-bot"]',
        )];
        expect(footerActions.map(action => action.getAttribute('data-testid'))).toEqual([
            'side-chat-switcher-new',
            'side-chat-switcher-open-session',
            'side-chat-switcher-open-bot',
        ]);
        await act(async () => setRows('Title from row push'));
        expect(row()?.textContent).toContain('Title from row push');
        await act(async () => row()?.click());
        expect(open.mock.calls).toEqual([[first]]);
        expect(close).toHaveBeenCalledOnce();
        close.mockClear();
        const newButton = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-new"]');
        expect(newButton).not.toBeNull();
        await act(async () => newButton?.click());
        expect(newChat).toHaveBeenCalledWith();
        expect(closedBeforeNewChat).toBe(false);
        expect(close).toHaveBeenCalledOnce();
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        storage.setState(previous);
        container.remove();
    }
});

it('opens an unpinned chat from a Design screen and keeps an occupied existing Session recoverable', async () => {
    const home = 'side-chat-switcher-refusal-home';
    const target = { serverId: home, sessionId: 'occupied' };
    const previous = storage.getState();
    storage.setState({
        profileScope: { serverId: home, accountId: 'account' },
        sessionListRowsByServerId: { [home]: { [target.sessionId]: createSessionListRenderableSessionFixture({
            id: target.sessionId, metadata: { name: 'Occupied route', host: 'runner', path: '/workspace' },
        }) } },
    });
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(async () => {});
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 120, width: 200, height: 40, top: 120, left: 100, right: 300, bottom: 160, toJSON: () => ({}),
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const close = vi.fn();
    const newChat = vi.fn();
    let result: { status: 'unavailable'; reason: string } = { status: 'unavailable', reason: 'route_claim_refused' };
    const open = vi.fn(async () => result);
    function Harness({ artifactDraft = false }: { artifactDraft?: boolean }) {
        const anchorRef = React.useRef<HTMLButtonElement>(null);
        return <>
            <button ref={anchorRef}>Switcher</button>
            <SideChatSwitcher anchorRef={anchorRef} active={[target]} recents={[]} serverId={home} open={open} onClose={close}
                onNew={newChat} recordRef={artifactDraft
                    ? { kind: 'artifact-draft', id: 'open-artifact-draft' }
                    : { kind: 'design-work', id: 'foreground-design' }} />
        </>;
    }
    const row = () => document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-active-occupied"]');
    try {
        await act(async () => root.render(<Harness />));
        expect(row()).not.toBeNull();
        await act(async () => row()?.click());
        expect(open).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalledOnce();
        expect(alert).not.toHaveBeenCalled();

        result = { status: 'unavailable', reason: 'side_chat_target_unavailable' };
        close.mockClear();
        await act(async () => row()?.click());
        expect(alert).toHaveBeenCalledOnce();
        expect(close).not.toHaveBeenCalled();

        const newButton = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-new"]');
        expect(newButton).not.toBeNull();
        await act(async () => newButton?.click());
        expect(newChat.mock.calls).toEqual([[]]);

        await act(async () => root.render(<Harness artifactDraft />));
        const pinnedButton = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-new-for-record"]');
        expect(pinnedButton).not.toBeNull();
        await act(async () => pinnedButton?.click());
        expect(newChat.mock.calls).toEqual([[], [{ kind: 'artifact-draft', id: 'open-artifact-draft' }]]);
    } finally {
        await act(async () => root.unmount());
        alert.mockRestore();
        measure.mockRestore();
        storage.setState(previous);
        container.remove();
    }
});


it('windows accumulated recent rows and reaches the last row with the shared keyboard owner', async () => {
    const dimensions = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    const home = 'side-chat-windowed-home';
    const recents = Array.from({ length: 400 }, (_, i) => ({ serverId: home, sessionId: `recent-${i}` }));
    const previous = storage.getState();
    storage.setState({
        profileScope: { serverId: home, accountId: 'account' },
        sessionListRowsByServerId: { [home]: Object.fromEntries(recents.map((address, index) => [address.sessionId,
            createSessionListRenderableSessionFixture({ id: address.sessionId,
                metadata: { name: index === 399 ? 'Zebra project' : `Alpha ${index}`, host: 'runner', path: '/workspace' } }),
        ])) },
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const open = vi.fn(async () => ({ status: 'applied' as const }));
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 120, width: 200, height: 40, top: 120, left: 100, right: 300, bottom: 160, toJSON: () => ({}),
    });
    function Harness() {
        const anchorRef = React.useRef<HTMLButtonElement>(null);
        return <><button ref={anchorRef}>Switcher</button>
            <SideChatSwitcher anchorRef={anchorRef} active={[]} recents={recents} serverId={home} open={open} onNew={() => {}} onClose={() => {}} />
        </>;
    }
    try {
        await act(async () => root.render(<Harness />));
        const mounted = document.querySelectorAll('[data-testid^="side-chat-switcher-recent-"]:not([data-testid$=":scroll-frame"])');
        // This fixed desktop viewport materializes its visible range and the shared overscan.
        expect(mounted.length).toBe(41);
        const first = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-recent-recent-0"]')!;
        await act(async () => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true })));
        const typeaheadMatch = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-recent-recent-399:scroll-frame"]');
        expect(typeaheadMatch?.contains(document.activeElement)).toBe(true);
        await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
        const final = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-open-bot"]');
        expect(final).not.toBeNull();
        for (let index = 0; index < 3; index += 1) {
            await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true })));
        }
        const last = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-recent-recent-399"]')!;
        expect(last).not.toBeNull();
        const lastFrame = document.querySelector<HTMLElement>('[data-testid="side-chat-switcher-recent-recent-399:scroll-frame"]')!;
        expect(lastFrame.contains(document.activeElement)).toBe(true);
        await act(async () => lastFrame.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
        expect(open).toHaveBeenLastCalledWith(recents[399]);
    } finally {
        await act(async () => root.unmount());
        measure.mockRestore();
        dimensions.mockRestore();
        storage.setState(previous);
        container.remove();
    }
});
