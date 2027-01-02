// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const viewport = vi.hoisted(() => {
    // The primary pointer is a finger, so the list has its Organize mode.
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(pointer: coarse)' || query === '(hover: none)',
        media: query, addEventListener: () => {}, removeEventListener: () => {},
    }));
    return { width: 390, height: 844, scale: 1, fontScale: 1 };
});

vi.mock('react-native', async () => ({
    ...await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock(),
    useWindowDimensions: () => viewport,
}));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('react-native-reanimated', async () => {
    const { View, ScrollView, Text } = await import('react-native');
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('@/utils/web/reactDomCjs', async () => {
    const dom = await import('react-dom');
    return { requireReactDOM: () => dom };
});
vi.mock('@/components/sessions/panes/SessionInPane', () => ({ SessionInPane: () => null }));
vi.mock('./SideChatSwitcher', () => ({
    SideChatSwitcher: ({ onClose }: { onClose: () => void }) =>
        React.createElement('button', { 'data-testid': 'mock-switcher-close', onClick: onClose }, 'Close'),
}));
vi.mock('@/sync/store/hooks', async (importOriginal) => {
    const lifetime = {
        scope: { serverId: 'home', accountId: 'acct-1' },
        isCurrent: () => true,
    };
    return {
        ...await importOriginal<typeof import('@/sync/store/hooks')>(),
        useActiveServerAccountScopeLifetime: () => lifetime,
        useSessionDisplayNameSource: () => null,
        useSessionSelector: () => undefined,
    };
});
vi.mock('@/components/sessions/presentation/sessionComposerPresentationTargets', () => ({
    useSideChatBodyTakenOver: () => false,
}));
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
    useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry', async importOriginal => ({
    ...await importOriginal<typeof import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry')>(),
    useSessionCockpitPageBottomClearance: () => 0,
}));
vi.mock('@/components/sessions/keyboardAvoidance', () => ({
    useComposerKeyboardLayout: () => ({ keyboardHeightLive: { value: 0 } }),
}));
vi.mock('./sideChatDeviceState', () => ({
    readSideChatDeviceState: () => ({ recents: [], placement: 'docked', rects: {} }),
    saveSideChatDeviceState: vi.fn(),
}));
vi.mock('./sideChatActionOwner', () => ({
    registerSideChatActionOwner: () => () => {},
}));
vi.mock('./useSideChatSwitcherShortcut', () => ({
    useSideChatSwitcherShortcut: () => {},
}));

import { PhoneTabNavRowProvider } from '@/components/navigation/shell/phoneTabNavRow';
import { SessionAllTabsPageView } from '@/components/sessions/shell/SessionAllTabsOverview';
import { SessionListOrganizeBar } from '@/components/sessions/shell/organize/SessionListOrganizeBar';
import { SessionListOrganizeModeProvider, useSessionListOrganizeMode } from '@/components/sessions/shell/organize/SessionListOrganizeMode';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { SideChatHost } from './SideChatHost';

/** The phone list's head as the list draws it: the Organize bar stands in for the title row while the mode is on. */
function OrganizingHead() {
    const organize = useSessionListOrganizeMode();
    React.useEffect(() => organize.enter(), [organize.enter]);
    return organize.active ? <SessionListOrganizeBar onDone={organize.exit} onNewSection={() => {}} /> : null;
}

const organizing = (
    <PhoneTabNavRowProvider leading={null} trailing={null}>
        <SessionListOrganizeModeProvider><OrganizingHead /></SessionListOrganizeModeProvider>
    </PhoneTabNavRowProvider>
);

async function withPhonePage(page: React.ReactNode, check: (container: HTMLElement) => Promise<void>) {
    installWebLayoutBridge();
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
        await act(async () => root.render(
            <div style={{ display: 'flex', flexDirection: 'column', width: viewport.width, height: viewport.height }}>
                <SideChatHost enabled>{page}</SideChatHost>
            </div>,
        ));
        await check(container);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
}

// F13: the launcher floats over a phone page's top corner, where these rows end with Done. It took the tap, and the
// only touch-drag mode could not be left.
it('gives a tap on Done to Done in the phone list’s Organize mode, beside the Side Chat launcher', async () => {
    await withPhonePage(organizing, async (container) => {
        const layout = await measureWebLayout(container, { viewport, settle: act });
        const done = layout.rect('session-list-organize-done');
        const launcher = layout.rect('side-chat-launcher');
        expect(launcher.receivesPointer).toBe(true);
        expect(done.receivesPointer).toBe(true);
        expect(launcher.left).toBeGreaterThanOrEqual(done.right);
        // The two words part by more than the row's icon-cluster gap.
        expect(done.left - layout.rect('session-list-organize-new-section').right).toBeGreaterThanOrEqual(8);
        await act(async () => container.querySelector<HTMLElement>('[data-testid="session-list-organize-done"]')!.click());
        expect(container.querySelector('[data-testid="session-list-organize-bar"]')).toBeNull();
        expect(container.querySelectorAll('[data-testid="side-chat-launcher"]')).toHaveLength(1);
    });
});

it('gives a tap on Done to Done on the All tabs page, beside the Side Chat launcher', async () => {
    const onDone = vi.fn();
    await withPhonePage(<SessionAllTabsPageView sections={[]} currentKey={null} onOpen={() => {}} onDone={onDone} />, async (container) => {
        const layout = await measureWebLayout(container, { viewport, settle: act });
        expect(layout.rect('side-chat-launcher').receivesPointer).toBe(true);
        expect(layout.rect('session-all-tabs-done').receivesPointer).toBe(true);
        await act(async () => container.querySelector<HTMLElement>('[data-testid="session-all-tabs-done"]')!.click());
        expect(onDone).toHaveBeenCalledTimes(1);
    });
});
