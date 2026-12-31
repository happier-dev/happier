import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let coveringPhone = false;
vi.mock('@/utils/platform/responsive', async importOriginal => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return { ...actual, useDeviceType: () => coveringPhone ? 'phone' : actual.useDeviceType() };
});

const router = createExpoRouterMock();
installSettingsViewCommonModuleMocks({ router: () => router.module });

const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { Stack } = await import('@/components/appShell/workspace/destinationRoute');
const { DefaultBackButton } = await import('@/components/navigation/Header');
const { createPhoneDetailsBandStore, PhoneDetailsBand, PhoneDetailsTabPage } = await import('@/components/appShell/panes/details/phoneDetailsBand');
const { usePluginCoveringPageMenu, usePluginPageBar } = await import('./pluginPageBar');
const { PresentedDetailNavigationBoundary, PresentedDetailNavigationProvider } = await import('@/components/appShell/rightSidebar/usePresentedDetailNavigation');
const { usePluginDetailNavigation } = await import('@/components/plugins/pages/pluginDetailNavigation');
const { PluginPageNavigationContext } = await import('@/components/plugins/pages/pluginPageNavigationContext');
const { usePageBarFoldsChrome } = await import('@/components/navigation/mobile/chrome/pageBarChromeFold');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { CorePluginUiPresentationScope } = await import('./CorePluginUiPresentationScope');
const { renderPluginNavigationActions } = await import('./pluginPageHeaderActions');
const { Button, DetailPage, Icon, IconButton, Text, useDetailPlace } = await import('@happier-dev/plugin-ui');
const { HappierPageChromeProvider } = await import('@happier-dev/plugin-ui/presentation');

/** The page's own header: it names the bar while it is mounted. */
function PageName(props: Readonly<{ bar: ReturnType<typeof usePluginPageBar>; title: string }>) {
    const { publishTitle } = props.bar;
    React.useEffect(() => {
        publishTitle?.(props.title);
        return () => publishTitle?.(undefined);
    }, [publishTitle, props.title]);
    return null;
}

function PushedDetail(props: Readonly<{ bar: ReturnType<typeof usePluginPageBar>; from: string }>) {
    const { publishBack } = props.bar;
    React.useEffect(() => {
        publishBack?.(() => {}, props.from);
        return () => publishBack?.(null);
    }, [publishBack, props.from]);
    return null;
}

function Page(props: Readonly<{ detail: boolean; keepsHeader: boolean }>) {
    const bar = usePluginPageBar();
    return <>
        {props.detail && !props.keepsHeader ? null : <PageName bar={bar} title="Insights" />}
        {props.detail ? <PushedDetail bar={bar} from="Statements" /> : null}
    </>;
}

function page(detail: boolean, keepsHeader: boolean) {
    return <DestinationInstanceHost tabId="database" ref={{ kind: 'settings', params: {} }} pathname="/plugins/acme/page"
        focused visible phone navigation={{ push() {}, replace() {}, back() {} }}>
        <Stack.Screen options={{ headerTitle: 'Database' }} />
        <Page detail={detail} keepsHeader={keepsHeader} />
    </DestinationInstanceHost>;
}

describe('the phone bar of a plugin page', () => {
    // A page whose header steps aside for the detail, and one whose header stays mounted behind it.
    it.each([false, true])('says only where Back goes while a detail is pushed, then names the page again (header stays: %s)', async (keepsHeader) => {
        const screen = await renderScreen(page(false, keepsHeader));
        const text = () => {
            const header = screen.findByTestId('workspace-destination-header')!;
            return ['Insights', 'Database', 'Statements'].filter(word => header.findAll(node => node.props.children === word).length > 0);
        };
        expect(text()).toEqual(['Insights']);

        await screen.update(page(true, keepsHeader));
        expect(text()).toEqual(['Statements']);
        expect(screen.findByTestId('workspace-destination-header')!.findByType(DefaultBackButton).props.label).toBe('Statements');

        await screen.update(page(false, keepsHeader));
        expect(text()).toEqual(['Insights']);
    });

    const press = vi.fn();
    const job = [{ key: 'job', label: 'New checkout', onPress: () => press('job') }];
    const phase = [...job, { key: 'phase', label: 'Build', onPress: () => press('phase') }];

    /** A detail as Tasks, PRs and issues draw theirs; `story` lets its scrolling story carry the title. */
    function OpenItem(props: Readonly<{ place: typeof job }>) {
        const { publishBack, publishPlace } = usePluginPageBar();
        const [pinned, setPinned] = React.useState(false);
        const chrome = React.useMemo(() => ({ showsTitle: true, publishBack, publishPlace, renderNavigationActions: renderPluginNavigationActions }), [publishBack, publishPlace]);
        return <HappierPageChromeProvider chrome={chrome}>
            <DetailPage testID="detail" title="Emails in two languages" backLabel="Tasks" onBack={() => press('back')} pushedBelowWidthPx={720}
                actions={<>
                    <IconButton testID="pin" icon={<Icon name="pin" />} accessibilityLabel={pinned ? 'Unpin' : 'Pin'} onPress={() => setPinned(true)} />
                    <Button testID="export" title="Export" onPress={() => press('export')} />
                </>}>
                {() => <Place place={props.place} />}
            </DetailPage>
        </HappierPageChromeProvider>;
    }
    function Place(props: Readonly<{ place: typeof job }>) {
        return useDetailPlace(props.place) ? null : <Text testID="own-path" value="Stands inside" />;
    }
    const openItem = (place: typeof job) => <DestinationInstanceHost tabId="tasks" ref={{ kind: 'settings', params: {} }} pathname="/plugins/acme/page"
        focused visible phone navigation={{ push() {}, replace() {}, back() {} }}><CorePluginUiPresentationScope><OpenItem place={place} /></CorePluginUiPresentationScope></DestinationInstanceHost>;

    it("holds a pushed detail's icon buttons across from Back, and folds its text buttons", async () => {
        const screen = await renderScreen(openItem([]));
        const bar = () => screen.findByTestId('workspace-destination-header')!;
        const pins = () => screen.root.findAll(node => node.type === IconButton && node.props.testID === 'pin');
        expect(pins()).toHaveLength(1);
        expect(bar().findAll(node => node.type === IconButton && node.props.testID === 'pin')).toHaveLength(1);
        expect(screen.root.findAll(node => node.type === Button && node.props.testID === 'export')).toHaveLength(0);
        expect(bar().findAll(node => node.props.testID === 'page-header-actions').length).toBeGreaterThan(0);

        await act(async () => { pins()[0]!.props.onPress(); });
        expect(pins()[0]!.props.accessibilityLabel).toBe('Unpin');
    });

    it('says after Back what the open item stands inside, instead of the page saying it', async () => {
        const screen = await renderScreen(openItem(job));
        const words = () => {
            // Held sideways the page needs no bar at all.
            const header = screen.findByTestId('workspace-destination-header');
            return ['Tasks', 'New checkout', 'Build'].filter(word => (header?.findAll(node => node.props.children === word).length ?? 0) > 0);
        };
        const link = (label: string) => screen.findByTestId('workspace-destination-header')!
            .find(node => typeof node.type !== 'string' && node.props.accessibilityRole === 'link' && node.props.accessibilityLabel === label);
        expect(words()).toEqual(['Tasks', 'New checkout']);
        expect(screen.findByTestId('own-path')).toBeNull();
        await act(async () => { link('Tasks').props.onPress(); link('New checkout').props.onPress(); });
        expect(press.mock.calls).toEqual([['back'], ['job']]);

        // The two nearest are what a phone has room for.
        await screen.update(openItem(phase));
        expect(words()).toEqual(['New checkout', 'Build']);

        await screen.update(openItem([]));
        expect(words()).toEqual(['Tasks']);

        // A phone held sideways: the detail no longer fills the page, so no Back of its own stands in the bar.
        await screen.update(openItem(job));
        const detail = screen.root.find(node => node.props.testID === 'detail' && typeof node.props.onLayout === 'function');
        await act(async () => { detail.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 390 } } }); });
        expect(words()).toEqual([]);
        expect(screen.findByTestId('own-path')).not.toBeNull();
    });

    it("gives the page its own buttons back when the open item's leave the bar", async () => {
        const ownButtons = <IconButton testID="add" icon={<Icon name="add" />} accessibilityLabel="New" onPress={() => press('add')} />;
        const page = (open: boolean) => <DestinationInstanceHost tabId="tasks" ref={{ kind: 'settings', params: {} }} pathname="/plugins/acme/page"
            focused visible phone navigation={{ push() {}, replace() {}, back() {} }}><CorePluginUiPresentationScope>
            {renderPluginNavigationActions(ownButtons)}
            {open ? <OpenItem place={[]} /> : null}
        </CorePluginUiPresentationScope></DestinationInstanceHost>;
        const screen = await renderScreen(page(false));
        const inBar = (testID: string) => screen.findByTestId('workspace-destination-header')!.findAll(node => node.type === IconButton && node.props.testID === testID).length;
        const more = () => screen.findByTestId('workspace-destination-header')!.findAll(node => node.props.testID === 'page-header-actions').length;
        const own = more() + inBar('add');
        expect(own).toBeGreaterThan(0);
        await screen.update(page(true));
        expect(inBar('pin')).toBe(1);
        await screen.update(page(false));
        expect(inBar('pin')).toBe(0);
        expect(more() + inBar('add')).toBe(own);
    });

    it("draws an item opened over a phone's page as one line: its own way back and its buttons, then the page's name again", async () => {
        const band = createPhoneDetailsBandStore();
        const covering = (open: boolean) => <CorePluginUiPresentationScope>
            <PhoneDetailsBand store={band} testID="band" title="Falling sales" onBack={() => press('close')} backTestID="band-back" />
            {open ? <PhoneDetailsTabPage store={band} tabKey="task" active><OpenItem place={[]} /></PhoneDetailsTabPage> : null}
        </CorePluginUiPresentationScope>;
        const screen = await renderScreen(covering(true));
        const says = (word: string) => screen.findByTestId('band')!.findAll(node => node.props.children === word).length > 0;
        const pins = () => screen.root.findAll(node => node.type === IconButton && node.props.testID === 'pin');
        expect([says('Tasks'), says('Falling sales'), pins().length]).toEqual([true, false, 1]);
        expect(screen.findByTestId('band')!.findAllByType(DefaultBackButton)).toHaveLength(1);
        await act(async () => { pins()[0]!.props.onPress(); });
        expect(pins()[0]!.props.accessibilityLabel).toBe('Unpin');

        await screen.update(covering(false));
        expect([says('Tasks'), says('Falling sales'), pins().length]).toEqual([false, true, 0]);
    });

    describe("beside an item's ⋯ in the line over a phone's page", () => {
        beforeEach(() => { coveringPhone = true; });
        afterEach(() => { coveringPhone = false; });
        const lifetime = {};
        const navigation = { pageKind: { pluginId: 'acme.tasks', localId: 'detail' }, value: 'details', items: [
            { value: 'details', title: 'Overview', glyph: 'info' as const, kind: 'page' as const, phonePlacement: 'bar' as const },
            { value: 'session', title: 'Session', glyph: 'conversations' as const, kind: 'page' as const, phonePlacement: 'bar' as const },
        ] };
        function CoveringItem(props: Readonly<{ menu: boolean }>) {
            const host = usePluginDetailNavigation({ identity: 'acme.tasks/detail', lifetime, scope: null, live: true, presented: true, title: 'Task' });
            React.useEffect(() => { host.owner.setPageNavigation({ navigation }); }, [host.owner]);
            return <PluginPageNavigationContext.Provider value={host.projection}><CoveringPage menu={props.menu} /></PluginPageNavigationContext.Provider>;
        }
        function CoveringPage(props: Readonly<{ menu: boolean }>) {
            const { publishBack } = usePluginPageBar();
            const renderPageMenu = usePluginCoveringPageMenu();
            const chrome = React.useMemo(() => ({ showsTitle: true, publishBack, renderNavigationActions: renderPluginNavigationActions,
                ...(renderPageMenu === undefined ? {} : { renderPageMenu }) }), [publishBack, renderPageMenu]);
            return <HappierPageChromeProvider chrome={chrome}>
                <DetailPage title="Bean sticks" backLabel="Task" onBack={() => press('back')} pushedBelowWidthPx={720}
                    actions={<IconButton icon={<Icon name="pin" />} accessibilityLabel="Pin" onPress={() => {}} />}
                    {...(props.menu ? { menu: <IconButton icon={<Icon name="more" />} accessibilityLabel="More actions" onPress={() => {}} /> } : {})}>
                    {() => null}
                </DetailPage>
            </HappierPageChromeProvider>;
        }
        async function cover(menu: boolean) {
            const band = createPhoneDetailsBandStore();
            let folds = false;
            function Bottom() { folds = usePageBarFoldsChrome(); return null; }
            const page = (open: boolean, withMenu: boolean) => <CorePluginUiPresentationScope><PresentedDetailNavigationProvider>
                <Bottom />
                <PhoneDetailsBand store={band} testID="band" title="Falling sales" onBack={() => press('close')} backTestID="band-back" />
                {open ? <PresentedDetailNavigationBoundary><PhoneDetailsTabPage store={band} tabKey="task" active>
                    <CoveringItem menu={withMenu} /></PhoneDetailsTabPage></PresentedDetailNavigationBoundary> : null}
            </PresentedDetailNavigationProvider></CorePluginUiPresentationScope>;
            const screen = await renderScreen(page(true, menu));
            const buttons = () => screen.findByTestId('band')!.findAll(node => typeof node.type === 'string' && node.props.accessibilityLabel !== undefined
                || typeof node.type === 'string' && node.props['aria-label'] !== undefined)
                .map(node => node.props.accessibilityLabel ?? node.props['aria-label'])
                .filter((name, index, names) => ['Pin', 'Overview', 'More actions'].includes(name) && names.indexOf(name) === index);
            return { screen, buttons, folds: () => folds, update: (open: boolean, withMenu: boolean) => screen.update(page(open, withMenu)) };
        }

        it('stands the way between its pages between Pin and ⋯, with no bar at the foot, until the item closes', async () => {
            const view = await cover(true);
            expect(view.buttons()).toEqual(['Pin', 'Overview', 'More actions']);
            expect(view.folds()).toBe(true);
            const menu = () => view.screen.findByTestId('band')!.findByType(DropdownMenu);
            await act(async () => { menu().props.onOpenChange(true); });
            expect(menu().props.items.map((item: { id: string }) => item.id)).toEqual(['details', 'session', 'customize']);

            await view.update(false, true);
            expect(view.folds()).toBe(false);
            await view.update(true, true);
            expect(view.buttons()).toEqual(['Pin', 'Overview', 'More actions']);
            await view.update(false, true);
        });

        it('leaves the bar at the foot to an item that keeps its actions there', async () => {
            const view = await cover(false);
            expect(view.buttons()).toEqual(['Pin']);
            expect(view.folds()).toBe(false);
        });
    });
});
