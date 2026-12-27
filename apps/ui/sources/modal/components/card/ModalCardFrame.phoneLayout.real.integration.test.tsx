// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { CustomModal } from '../CustomModal';
import { FLOW_CARD_DIMENSIONS } from './commandSurfaceCard';
import { ModalProvider } from '../../ModalProvider';
import { showDeploymentComparePlans } from '@/components/projects/deployments/DeploymentTargetPlans';
import { DEPLOYMENT_TARGET_PLAN_FIXTURES } from '@/dev/testkit/fixtures/deploymentTargetPlanFixtures';

vi.mock('react-native', async () => {
    const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const dimensions = () => ({ width: 390, height: 844, scale: 1, fontScale: 1 });
    return { ...native, Dimensions: { get: dimensions,
        addEventListener: native.Dimensions.addEventListener.bind(native.Dimensions) }, useWindowDimensions: dimensions };
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
// Device safe areas are a platform boundary; jsdom does not resolve CSS var() padding probes.
vi.mock('react-native-safe-area-context', async () => ({
    ...(await vi.importActual<Record<string, unknown>>('react-native-safe-area-context')),
    useSafeAreaInsets: () => ({ top: 47, bottom: 34, left: 0, right: 0 }),
}));
installWebLayoutBridge();

it.each(['none', 'auto'] as const)('keeps a stacked phone sheet, footer and safe area inside the viewport with %s body scrolling', async (bodyScroll) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    function Body() {
        return <View style={{ height: 1600, flexShrink: 0, justifyContent: 'flex-end' }}>
            <View testID="last-row" accessibilityRole="button" tabIndex={0} style={{ height: 44 }} />
        </View>;
    }
    try {
        await act(async () => root.render(<CustomModal visible onClose={() => {}} topPlacementDepth={1}
            config={{ id: 'compare', type: 'custom', component: Body, webPlacement: 'top', chrome: {
                kind: 'card', title: 'Compare plans', testID: 'sheet', phonePresentation: 'sheet',
                scrollHost: 'bounded', bodyScroll, dimensions: FLOW_CARD_DIMENSIONS,
                footer: <View testID="done" style={{ height: 44 }} />,
            } }} />));
        const options = { viewport: { width: 390, height: 844 }, settle: (replay: () => Promise<void>) => act(replay) };
        const layout = await measureWebLayout(document.body, options);
        const sheet = layout.rect('sheet');
        expect(sheet.width).toBe(390);
        // Stack depth belongs to desktop cards. A phone keeps the full bounded height above its bottom edge.
        expect(sheet.height).toBe(790);
        expect(sheet.top).toBe(54);
        expect(sheet.bottom).toBeLessThanOrEqual(844);
        const body = layout.rect(bodyScroll === 'auto' ? 'modal-card-body-scroll' : 'modal-card-body-viewport');
        const footer = layout.rect('modal-card-footer');
        expect(body.height).toBeGreaterThan(0);
        expect(body.bottom).toBeLessThanOrEqual(footer.top);
        expect(footer.bottom).toBeLessThanOrEqual(sheet.bottom - 34);
        if (bodyScroll === 'auto') {
            const reached = await measureWebLayout(document.body, { ...options, focusedTestId: 'last-row' });
            expect(reached.rect('last-row').bottom).toBeLessThanOrEqual(reached.rect('modal-card-body-scroll').bottom);
            expect(reached.rect('last-row').receivesPointer).toBe(true);
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

it('keeps the last body action in reach when a phone sheet opens Action failure Details', async () => {
    const { PluginUiProvider } = await import('@happier-dev/plugin-ui/advanced');
    const { Action, Button } = await import('@happier-dev/plugin-ui/components');
    const { createHostApiStub, createSurfaceContext } =
        await import('../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
    const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
    const { getPreferredLanguage, preloadTranslations, setPreferredLanguageFromSettings } = await import('@/text');
    await preloadTranslations('de');
    const previousLanguage = getPreferredLanguage();
    const context = createSurfaceContext({ locale: 'de-DE' });
    const baseHost = createHostApiStub(context);
    const hostApi = createHostApiStub(context, {
        version: () => ({ ...baseHost.version(), methods: ['presentActionFailure'] }),
        presentActionFailure: async failure => presentActionExecutionFailure(failure),
    });
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    function Body() {
        return <View style={{ flexShrink: 0 }}>
            {/* The signed Heartbeat draft's visible fields put its Alerts action at the end of a near-full body. */}
            <View style={{ height: 440 }} />
            <PluginUiProvider hostApi={hostApi} context={context}>
                <Button testID="alert-destination" title="Ziel hinzufügen" onPress={() => {}} />
            </PluginUiProvider>
        </View>;
    }
    try {
        setPreferredLanguageFromSettings('de');
        await act(async () => root.render(<CustomModal visible onClose={() => {}} topPlacementDepth={1}
            config={{ id: 'check', type: 'custom', component: Body, webPlacement: 'top', chrome: {
                kind: 'card', title: 'Prüfung hinzufügen', testID: 'check-sheet', phonePresentation: 'sheet',
                scrollHost: 'bounded', bodyScroll: 'auto', dimensions: FLOW_CARD_DIMENSIONS,
                footer: <PluginUiProvider hostApi={hostApi} context={context}>
                    <View testID="check-refusal">
                        <Action.Failure execution={{ status: 'error', code: 'feature_unavailable', retryable: false,
                            message: 'Plugin webhooks are off on this Home.', failureCause: {
                                phase: 'heartbeat.endpoint.enroll', errorCode: 'feature_unavailable', errorClass: 'AxiosError', httpStatus: 404,
                            } }} />
                    </View>
                    <Button testID="save-check" title="Prüfung hinzufügen" onPress={() => {}} />
                </PluginUiProvider>,
            } }} />));
        const options = { viewport: { width: 390, height: 844 }, settle: (replay: () => Promise<void>) => act(replay) };
        const closed = await measureWebLayout(document.body, options);
        expect(closed.rect('alert-destination').receivesPointer, JSON.stringify({ action: closed.rect('alert-destination'), body: closed.rect('modal-card-body-scroll') })).toBe(true);
        const refusal = document.querySelector<HTMLElement>('[data-testid="check-refusal"]')!;
        const details = refusal.querySelector<HTMLElement>('[role="button"][aria-expanded="false"]')!;
        await act(async () => details.click());
        expect(refusal.textContent).toContain('heartbeat.endpoint.enroll');
        expect(refusal.textContent).toContain('feature_unavailable');
        expect(refusal.textContent).toContain('404');
        const opened = await measureWebLayout(document.body, options);
        const action = opened.rect('alert-destination');
        expect(action.receivesPointer).toBe(true);
        expect(action.bottom).toBeLessThanOrEqual(opened.rect('modal-card-body-scroll').bottom);
        expect(opened.rect('save-check').receivesPointer).toBe(true);
    } finally {
        setPreferredLanguageFromSettings(previousLanguage);
        await act(async () => root.unmount());
        host.remove();
    }
});

it('reaches the last declared plan source through the real Compare plans sheet body', async () => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    try {
        await act(async () => root.render(<ModalProvider><View /></ModalProvider>));
        await act(async () => showDeploymentComparePlans(DEPLOYMENT_TARGET_PLAN_FIXTURES, 'plans'));
        const options = { viewport: { width: 390, height: 844 }, settle: (replay: () => Promise<void>) => act(replay) };
        const layout = await measureWebLayout(document.body, options);
        expect(layout.rect('plans:sheet').bottom).toBeLessThanOrEqual(844);
        // The table has no list of its own: its frame must supply a bounded scroller.
        expect(layout.rect('modal-card-body-scroll').height).toBeGreaterThan(0);
        const sheet = document.querySelector('[data-testid="plans:sheet"]')!;
        // Reading the last source is a scroll target, not a link; focus is the browser harness's scroll probe.
        const source = sheet.querySelector('[data-testid="compare-plans:cloudflare-pages"]')!.lastElementChild!.lastElementChild!;
        source.setAttribute('data-testid', 'last-plan-source');
        source.setAttribute('tabindex', '-1');
        const reached = await measureWebLayout(document.body, { ...options, focusedTestId: 'last-plan-source' });
        const last = reached.rect('last-plan-source');
        const body = reached.rect('modal-card-body-scroll');
        expect(last.top).toBeGreaterThanOrEqual(body.top);
        // Chromium scrolls in fractions of a pixel (1/32 here): less than half a pixel isn't cut off.
        expect(last.bottom).toBeLessThan(body.bottom + 0.5);
        expect(last.receivesPointer).toBe(true);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});

/** One footer rule on a phone sheet: its actions keep the flow footer's room below them, whatever the sheet's header. */
it.each([undefined, 'question'] as const)('keeps 24 below a phone sheet footer\'s actions with header %s', async (header) => {
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);
    function Body() {
        return <View style={{ height: 120 }} />;
    }
    try {
        await act(async () => root.render(<CustomModal visible onClose={() => {}}
            config={{ id: 'footer-room', type: 'custom', component: Body, chrome: {
                kind: 'card', title: 'Footer room', testID: 'sheet', phonePresentation: 'sheet', scrollHost: 'bounded',
                ...(header ? { header } : {}),
                footer: <View testID="actions" style={{ height: 44 }} />,
            } }} />));
        const layout = await measureWebLayout(document.body, { viewport: { width: 390, height: 844 }, settle: (replay: () => Promise<void>) => act(replay) });
        expect(layout.rect('modal-card-footer').bottom - layout.rect('actions').bottom).toBe(24);
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
