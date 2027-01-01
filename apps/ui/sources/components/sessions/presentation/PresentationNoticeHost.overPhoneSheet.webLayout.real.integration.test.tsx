// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

const windowSize = vi.hoisted(() => ({ width: 390, height: 844 }));
vi.mock('react-native', async () => {
    const native = await (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock();
    const dimensions = () => ({ ...windowSize, scale: 1, fontScale: 1 });
    const { Dimensions } = native as Pick<typeof import('react-native'), 'Dimensions'>;
    return { ...native, Dimensions: { get: dimensions,
        addEventListener: Dimensions.addEventListener.bind(Dimensions) }, useWindowDimensions: dimensions };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Skia is a native drawing boundary; its web hosts keep the stage's canvases real DOM elements.
vi.mock('@shopify/react-native-skia', async () => (await import('@/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaWebHostsMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedWebHostsMock());
vi.mock('react-native-keyboard-controller', async () => ({
    KeyboardAvoidingView: (await import('react-native-web')).View,
}));
// Device safe areas are a platform boundary; jsdom does not resolve CSS var() padding probes.
vi.mock('react-native-safe-area-context', async () => ({
    ...(await vi.importActual<Record<string, unknown>>('react-native-safe-area-context')),
    useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
// The workflow Action front door is a network boundary: the copy sheet reads its exported YAML through it.
vi.mock('@/sync/domains/workflows/callWorkflowAction', () => ({
    callWorkflowAction: async () => ({ yaml: 'name: Release', title: 'Release' }),
}));
installWebLayoutBridge();

const { ModalProvider } = await import('@/modal/ModalProvider');
const { Modal } = await import('@/modal/ModalManager');
const { PersonalizeSheetModal } = await import('@/components/onboarding/personalize/useOpenPersonalize');
const { personalizeSheetChrome } = await import('@/components/onboarding/personalize/personalizeSheetChrome');
// Prepare the real lazy sheet module before timing its footer layout.
await import('@/components/onboarding/personalize/PersonalizeFlowView');
const { showWorkflowRepositoryCopySheet } = await import('@/components/workflows/library/WorkflowRepositoryCopySheet');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { ShareSheet } = await import('@happier-dev/plugin-ui/components');
const { SHARE_SHEET_HOST } = await import('@/components/sharing/shareSheetHost');
const { presentShareSheet } = await import('@/components/sharing/presentShareSheet');
const { createDocumentShareAdapter } = await import('@/components/sharing/documents/documentShareAdapter');
const { PresentationNoticeHost } = await import('./PresentationNoticeHost');
const { SessionCockpitChromeRegistryProvider, useReportSessionCockpitComposerChromeHeight } =
    await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { publishPresentationNotice, retirePresentationNotice } = await import('./presentationNotices');

afterEach(() => {
    retirePresentationNotice();
    Object.assign(windowSize, { width: 390, height: 844 });
});

function Body() {
    return <View style={{ height: 240 }} />;
}

const options = { viewport: { width: 390, height: 844 }, settle: (replay: () => Promise<void>) => act(replay) };

async function showNotice() {
    await act(async () => {
        publishPresentationNotice({ key: 'rail', message: 'Machines is on your rail now', severity: 'info', sticky: true });
    });
}

/**
 * The notice docks at the bottom of the window while a dialog is in front. A phone's bottom sheet owns that edge and its
 * footer carries the primary, so the dock must stand above the footer, not over it.
 */
it('keeps a phone sheet footer clear of the notice and pressable', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModalProvider><PresentationNoticeHost /></ModalProvider>));
        await act(async () => {
            Modal.show({ component: Body, closeOnBackdrop: true, chrome: {
                kind: 'card', title: 'Personalize', testID: 'sheet', phonePresentation: 'sheet',
                scrollHost: 'bounded',
                footer: <View style={{ flexDirection: 'row', gap: 12 }}>
                    <View testID="skip" accessibilityRole="button" tabIndex={0} style={{ flex: 1, height: 44 }} />
                    <View testID="next" accessibilityRole="button" tabIndex={0} style={{ flex: 1, height: 44 }} />
                </View>,
            } });
        });
        await showNotice();
        const layout = await measureWebLayout(document.body, options);
        const notice = layout.rect('current-session-presentation-notice');
        const footer = layout.rect('modal-card-footer');
        expect(notice.height, 'the notice is on screen').toBeGreaterThan(0);
        expect(notice.bottom, 'the notice ends above the footer').toBeLessThanOrEqual(footer.top);
        expect(notice.top, 'and stays inside the window').toBeGreaterThanOrEqual(0);
        expect(layout.rect('skip').receivesPointer).toBe(true);
        expect(layout.rect('next').receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/** The page behind a sheet keeps its composer: nobody can use it there, so it doesn't lift the notice over the sheet's head. */
it.each([{ footer: true }, { footer: false }])('keeps the notice low on a phone sheet over a page with a composer (footer: $footer)', async ({ footer }) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    function Composer() {
        const report = useReportSessionCockpitComposerChromeHeight(true);
        React.useLayoutEffect(() => { report(260, 280); }, [report]);
        return null;
    }
    try {
        await act(async () => root.render(<SessionCockpitChromeRegistryProvider><ModalProvider><Composer /><PresentationNoticeHost /></ModalProvider></SessionCockpitChromeRegistryProvider>));
        await showNotice();
        const before = (await measureWebLayout(document.body, options)).rect('current-session-presentation-notice');
        expect(844 - before.bottom, 'above the composer').toBeGreaterThanOrEqual(280);
        await act(async () => {
            Modal.show({ component: Body, closeOnBackdrop: true, chrome: {
                kind: 'card', title: 'Connect an account', testID: 'sheet', phonePresentation: 'sheet',
                ...(footer ? { footer: <View style={{ height: 44 }} /> } : {}),
            } });
        });
        const layout = await measureWebLayout(document.body, options);
        const notice = layout.rect('current-session-presentation-notice');
        const edge = footer ? layout.rect('modal-card-footer').top : 844 - 34;
        expect(notice.height, 'the notice stays on screen').toBeGreaterThan(0);
        expect(notice.bottom, 'clear of the footer or the window edge').toBeLessThanOrEqual(edge);
        expect(edge - notice.bottom, 'and right above it, not where the composer pushed it').toBeLessThanOrEqual(24);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/** A dialog in the middle of a wide window can reach down to where the notice docks: its actions stay clear too. */
it.each([{ body: 700, footer: 'where the notice docks' }, { body: 160, footer: 'above it' }])('keeps a centred dialog\'s actions clear of the notice when they stand $footer', async ({ body }) => {
    const viewport = { width: 1440, height: 900 };
    Object.assign(windowSize, viewport);
    const wide = { ...options, viewport };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModalProvider><PresentationNoticeHost /></ModalProvider>));
        await showNotice();
        const docked = (await measureWebLayout(document.body, wide)).rect('current-session-presentation-notice');
        await act(async () => {
            Modal.show({ component: () => <View style={{ height: body }} />, chrome: {
                kind: 'card', title: 'Hand off Session',
                footer: <View testID="start" accessibilityRole="button" tabIndex={0} style={{ width: 420, height: 36 }} />,
            } });
        });
        const layout = await measureWebLayout(document.body, wide);
        const notice = layout.rect('current-session-presentation-notice');
        const footer = layout.rect('modal-card-footer');
        expect(notice.height, 'the notice is on screen').toBeGreaterThan(0);
        expect(notice.bottom <= footer.top || notice.top >= footer.bottom, 'the notice and the actions stand apart').toBe(true);
        if (body === 160) expect(notice.top, 'a notice nobody is in the way of stays docked').toBe(docked.top);
        expect(layout.rect('start').receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/** A question is read before it is answered: its title, its words and its choices stay clear of a notice of any length. */
it.each([{ width: 390, height: 844 }, { width: 1440, height: 900 }])('keeps a question readable beside a long notice over a page with a composer at $width', async (viewport) => {
    Object.assign(windowSize, viewport);
    const at = { ...options, viewport };
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    function Composer() {
        const report = useReportSessionCockpitComposerChromeHeight(true);
        React.useLayoutEffect(() => { report(260, 280); }, [report]);
        return null;
    }
    try {
        await act(async () => root.render(<SessionCockpitChromeRegistryProvider><ModalProvider><Composer /><PresentationNoticeHost /></ModalProvider></SessionCockpitChromeRegistryProvider>));
        await act(async () => {
            publishPresentationNotice({ key: 'sign-in', severity: 'info', sticky: true, emphasis: 'Runs on Alice’s studio',
                message: 'Runs on Alice’s studio\nYour Happier sign-in is stored on this machine while you work on it. Anyone with terminal or agent access could use your account and see your sessions’ files there.' });
        });
        const before = (await measureWebLayout(document.body, at)).rect('current-session-presentation-notice');
        expect(viewport.height - before.bottom, 'above the composer').toBeGreaterThanOrEqual(280);
        await act(async () => { Modal.alert('Codex needs an account or key for Alice’s studio', 'Your message is kept. Choose what this Session uses there.',
            [{ text: 'Cancel', style: 'cancel' }, { text: 'Choose account or key' }]); });
        document.querySelector('[data-testid="web-modal-button-0"]')!.closest('[data-happy-modal-card-boundary="true"]')!.setAttribute('data-testid', 'question');
        const layout = await measureWebLayout(document.body, at);
        const notice = layout.rect('current-session-presentation-notice');
        const question = layout.rect('question');
        expect(notice.height, 'the notice stays on screen').toBeGreaterThan(0);
        expect(question.height, 'the question is on screen').toBeGreaterThan(0);
        expect(notice.top >= question.bottom || notice.bottom <= question.top, 'the notice and the question stand apart').toBe(true);
        expect(notice.top, 'inside the window').toBeGreaterThanOrEqual(0);
        expect(notice.bottom).toBeLessThanOrEqual(viewport.height);
        expect(layout.rect('web-modal-button-0').receivesPointer).toBe(true);
        expect(layout.rect('web-modal-button-1').receivesPointer).toBe(true);
        await act(async () => { document.querySelector<HTMLElement>('[data-testid="web-modal-button-0"]')!.click(); });
        await vi.waitFor(async () => {
            const after = (await measureWebLayout(document.body, at)).rect('current-session-presentation-notice');
            expect(after.bottom, 'back above the composer, still there to read').toBe(before.bottom);
        });
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/** Personalize Happier's Skip and Next stand in the sheet frame's footer slot, as on every phone sheet. */
it('keeps the Personalize sheet rail clear of the notice and pressable', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModalProvider><PresentationNoticeHost /></ModalProvider>));
        await act(async () => {
            Modal.show({ component: PersonalizeSheetModal, props: { initialPage: 'look' }, closeOnBackdrop: true, chrome: personalizeSheetChrome() });
        });
        await showNotice();
        await vi.waitFor(() => expect(document.querySelector('[data-testid="personalize-sheet-config-actions"]')).not.toBeNull());
        const layout = await measureWebLayout(document.body, options);
        const notice = layout.rect('current-session-presentation-notice');
        const footer = layout.rect('modal-card-footer');
        const rail = layout.rect('personalize-sheet-config-actions');
        expect(notice.height, 'the notice is on screen').toBeGreaterThan(0);
        expect(rail.height, 'the Skip and Next rail is on screen').toBeGreaterThan(0);
        expect(rail.top, 'the rail stands in the frame footer').toBeGreaterThanOrEqual(footer.top);
        expect(notice.bottom, 'the notice ends above the footer').toBeLessThanOrEqual(footer.top);
        expect(layout.rect('personalize-sheet-config-skip').receivesPointer).toBe(true);
        expect(layout.rect('personalize-sheet-config-primary').receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/** The Share sheet draws its action bar in its own body, on every step of the sheet; the notice stands above it too. */
it('keeps the Share sheet Done clear of the notice and pressable', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    const noop = () => {};
    const adapter = { ...createDocumentShareAdapter({ artifactId: 'poster', kind: 'work-board.v1', grants: [], loading: false,
        readOnly: false, retryContent: noop }), composition: 'people' as const };
    const Share = ({ onClose }: { onClose: () => void }) => <ShareSheet host={SHARE_SHEET_HOST} adapter={adapter} presentation="full"
        onRequestClose={onClose} testID="document-share-editor" model={{ revision: 0, editable: true, stale: false, owner: null, grants: [], directory: { query: '', sections: [] } }}
        actions={{ setQuery: noop, retryDirectory: noop, loadMore: noop, addPrincipal: noop, retryMutation: noop, setAccessLevel: noop,
            requestRemove: noop, confirmRemove: noop, cancelRemove: noop, explain: noop }} />;
    try {
        await act(async () => root.render(<ModalProvider><PresentationNoticeHost /></ModalProvider>));
        await act(async () => { presentShareSheet({ component: Share, props: {}, title: 'Share Poster', testID: 'share-modal' }); });
        await showNotice();
        const layout = await measureWebLayout(document.body, options);
        const notice = layout.rect('current-session-presentation-notice');
        const done = layout.rect('document-share-done');
        expect(notice.height, 'the notice is on screen').toBeGreaterThan(0);
        expect(done.height, 'Done is on screen').toBeGreaterThan(0);
        expect(notice.bottom, 'the notice ends above Done').toBeLessThanOrEqual(done.top);
        expect(done.receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/** The workflow copy sheet's Copy stands in the frame footer once the YAML is read, so the notice stands above it. */
it('keeps the workflow copy sheet footer clear of the notice and pressable', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModalProvider><PresentationNoticeHost /></ModalProvider>));
        await act(async () => {
            showWorkflowRepositoryCopySheet({ definitionId: 'wf-1', lifetime: {
                scope: { serverId: 'server-a', accountId: 'account-a' },
                isCurrent: () => true,
                onRetire: () => ({ dispose: () => {} }),
            } });
        });
        await showNotice();
        await vi.waitFor(async () => {
            const layout = await measureWebLayout(document.body, options);
            expect(layout.rect('workflow-repository-copy:write').height, 'Copy is on screen once the YAML is read').toBeGreaterThan(0);
        });
        const layout = await measureWebLayout(document.body, options);
        const notice = layout.rect('current-session-presentation-notice');
        const footer = layout.rect('modal-card-footer');
        const write = layout.rect('workflow-repository-copy:write');
        expect(write.top, 'Copy stands in the frame footer').toBeGreaterThanOrEqual(footer.top);
        expect(notice.bottom, 'the notice ends above the footer').toBeLessThanOrEqual(footer.top);
        expect(write.receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/**
 * Without a dialog the notice docks over the page's bottom edge. The page scroll owner reserves the dock's reach once,
 * so the page's last row can scroll clear of the notice instead of staying under it.
 */
it('lets a page scroll its last row clear of the docked notice', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModalProvider>
            <View style={{ height: 844 }}>
                <ItemList testID="page-scroll">
                    {Array.from({ length: 30 }, (_, index) => <View key={index} style={{ height: 48 }} />)}
                    <View testID="last-row" style={{ height: 48 }} />
                </ItemList>
            </View>
            <PresentationNoticeHost />
        </ModalProvider>));
        await showNotice();
        const scrollElement = host.querySelector('[data-testid="page-scroll"]');
        if (!scrollElement?.firstElementChild) throw new Error('Expected the page scroll content');
        scrollElement.firstElementChild.setAttribute('data-testid', 'test-page-scroll-content');
        const layout = await measureWebLayout(document.body, options);
        const notice = layout.rect('current-session-presentation-notice');
        const scroll = layout.rect('page-scroll');
        const content = layout.rect('test-page-scroll-content');
        const lastRow = layout.rect('last-row');
        expect(notice.height, 'the notice is on screen').toBeGreaterThan(0);
        expect(content.height, 'the page scrolls').toBeGreaterThan(scroll.height);
        // Scrolled to its end, the content's bottom meets the scroll view's bottom.
        const lastRowBottomAtEnd = scroll.bottom - (content.bottom - lastRow.bottom);
        expect(lastRowBottomAtEnd, 'the last row scrolls clear of the notice').toBeLessThanOrEqual(notice.top);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
