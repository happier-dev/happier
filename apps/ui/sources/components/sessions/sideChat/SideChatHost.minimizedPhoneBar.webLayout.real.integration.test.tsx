// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const viewport = vi.hoisted(() => ({ width: 390, height: 844, scale: 1, fontScale: 1 }));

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
vi.mock('@/components/ui/layout/useChromeSafeAreaInsets', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/ui/layout/useChromeSafeAreaInsets')>(),
    useChromeSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock('./sideChatDeviceState', () => ({
    readSideChatDeviceState: () => ({ recents: [], placement: 'docked', rects: {} }),
    saveSideChatDeviceState: vi.fn(),
}));

import { ComposerKeyboardScaffold } from '@/components/sessions/keyboardAvoidance/ComposerKeyboardScaffold.web';
import {
    SessionCockpitBottomChromeProvider,
    SessionCockpitChromeRegistryProvider,
    useReportSessionCockpitTranscriptBottomClearance,
    useSessionCockpitComposerBottomChromeHeight,
} from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { SideChatHost } from './SideChatHost';
import { SideChatContext } from './SideChatProvider';

function Page({ attachments }: { attachments: boolean }) {
    const bottomChrome = useSessionCockpitComposerBottomChromeHeight();
    const presentation = React.useContext(SideChatContext)?.presentation;
    React.useEffect(() => {
        if (!presentation) return;
        presentation.open({ serverId: 'home', sessionId: 'side-session' });
        presentation.collapse('side-session');
    }, [presentation]);

    return (
        <ComposerKeyboardScaffold mode="session" composerTestID="page-composer" layoutBottomInset={bottomChrome}
            style={{ marginBottom: bottomChrome }} composer={
            <div style={{ padding: '12px 22px 10px 12px' }}>
                {attachments && <div style={{ height: 46 }}>Attachment</div>}
                <textarea aria-label="Message" defaultValue="A draft" style={{ display: 'block', height: 54 }} />
                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button data-testid="page-send" style={{ width: 44, height: 44 }}>Send</button>
                </div>
            </div>
        }>
            <div>Page session</div>
        </ComposerKeyboardScaffold>
    );
}

function FloatingVoiceReservation() {
    const report = useReportSessionCockpitTranscriptBottomClearance(true);
    React.useEffect(() => report(62), [report]);
    return null;
}

it('keeps the minimized phone Side Chat clear as the composer grows, Voice docks, and the keyboard opens', async () => {
    installWebLayoutBridge();
    const browserViewport = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0 });
    vi.stubGlobal('visualViewport', browserViewport);
    const userAgent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android Mobile');
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const render = (attachments: boolean, floating: number, keyboard = false) => (
        <div style={{ display: 'flex', flexDirection: 'column', width: viewport.width, height: viewport.height }}>
            <SessionCockpitChromeRegistryProvider>
                <SessionCockpitBottomChromeProvider value={{ bar: keyboard ? 0 : 66, floating }}>
                    <SideChatHost enabled><Page attachments={attachments} /></SideChatHost>
                    {keyboard && <FloatingVoiceReservation />}
                </SessionCockpitBottomChromeProvider>
            </SessionCockpitChromeRegistryProvider>
        </div>
    );
    try {
        await act(async () => root.render(render(false, 0)));
        const initial = await measureWebLayout(container, { viewport, settle: act });
        expect(initial.rect('page-send').receivesPointer).toBe(true);
        expect(initial.rect('side-chat-window-header').bottom).toBeLessThanOrEqual(initial.rect('page-composer').top);

        await act(async () => root.render(render(true, 54)));
        const grown = await measureWebLayout(container, { viewport, settle: act });
        expect(grown.rect('page-composer').height).toBeGreaterThan(initial.rect('page-composer').height);
        expect(grown.rect('page-composer').bottom).toBeLessThan(initial.rect('page-composer').bottom);
        expect(grown.rect('page-send').receivesPointer).toBe(true);
        expect(grown.rect('side-chat-window-header').bottom).toBeLessThanOrEqual(grown.rect('page-composer').top);

        await act(async () => {
            container.querySelector('textarea')!.focus();
            browserViewport.height = window.innerHeight - 250;
            browserViewport.dispatchEvent(new Event('resize'));
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        });
        await act(async () => root.render(render(true, 0, true)));
        const raised = await measureWebLayout(container, { viewport, settle: act });
        expect(raised.rect('page-composer').bottom).toBeLessThan(grown.rect('page-composer').bottom);
        expect(raised.rect('page-send').receivesPointer).toBe(true);
        expect(raised.rect('side-chat-window-header').bottom + 62).toBeLessThanOrEqual(raised.rect('page-composer').top);
    } finally {
        await act(async () => root.unmount());
        container.remove();
        userAgent.mockRestore();
        vi.unstubAllGlobals();
    }
});
