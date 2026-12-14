import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { flattenTestStyle, renderScreen, standardCleanup } from '@/dev/testkit';
import { localSettingsDefaults, localSettingsParse } from '@/sync/domains/settings/localSettings';
import { storage } from '@/sync/domains/state/storageStore';
import { installUiListsCommonModuleMocks } from './uiListsTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installUiListsCommonModuleMocks();
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const { ItemGroup, ItemGroupDefaultSurfaceProvider } = await import('./ItemGroup');
const { Item } = await import('./Item');
const { ListPresentationProvider } = await import('./listPresentation');
const { PageSectionSurfacePreference } = await import('./PageSectionSurfacePreference');
const { useHappierPageSection, HAPPIER_PAGE_METRICS, HappierPageSectionDefaultSurfaceContext } = await import('@happier-dev/plugin-ui/presentation');

const initial = storage.getState();

/** Choose a section style the way the Appearance row does: through this device's stored settings. */
async function choose(surface: unknown) {
    await act(async () => {
        storage.setState({ localSettings: localSettingsParse({ ...localSettingsDefaults, uiPageSectionSurface: surface }) });
    });
}

afterEach(() => {
    standardCleanup();
    storage.setState(initial, true);
});

async function renderSections(children: (probe: (name: string) => React.ReactElement) => React.ReactNode) {
    const drawn: Record<string, 'card' | 'flat'> = {};
    const Probe = (props: Readonly<{ name: string; showDivider?: boolean }>) => {
        drawn[props.name] = useHappierPageSection()?.framed === false ? 'flat' : 'card';
        return null;
    };
    const screen = await renderScreen(
        <PageSectionSurfacePreference>
            <ListPresentationProvider value="page">{children((name) => <Probe name={name} />)}</ListPresentationProvider>
        </PageSectionSurfacePreference>,
    );
    return { drawn, screen };
}

describe('the section style chosen in Appearance', () => {
    it('lays page sections flat until the person chooses cards, and follows the choice while mounted', async () => {
        const { drawn } = await renderSections((probe) => <ItemGroup title="Privacy">{probe('section')}</ItemGroup>);
        expect(drawn.section).toBe('flat');
        await choose('sheet');
        expect(drawn.section).toBe('card');
        await choose('something-newer');
        expect(drawn.section).toBe('flat');
    });

    it('leaves a section that names its surface, and a nearer default, alone', async () => {
        const { drawn } = await renderSections((probe) => (
            <>
                <ItemGroup title="Preview" surface="sheet">{probe('explicit')}</ItemGroup>
                <ItemGroupDefaultSurfaceProvider value="sheet">
                    <ItemGroup title="Near">{probe('nearCard')}</ItemGroup>
                </ItemGroupDefaultSurfaceProvider>
                <ItemGroupDefaultSurfaceProvider value="flat">
                    <ItemGroup title="Pane">{probe('nearFlat')}</ItemGroup>
                </ItemGroupDefaultSurfaceProvider>
            </>
        ));
        expect(drawn).toEqual({ explicit: 'card', nearCard: 'card', nearFlat: 'flat' });
        await choose('sheet');
        expect(drawn).toEqual({ explicit: 'card', nearCard: 'card', nearFlat: 'flat' });
    });

    // R4-18 (UISYS-R4-SHARED-PARTS-1213): Infrastructure, an index of services, stood on a card while its page lay flat.
    // A section that indexes entities is always flat, so what it holds (a Collection's page list) reads flat under
    // either choice; the person's choice still reaches content outside it.
    it('keeps what an indexing section holds flat under either choice', async () => {
        const held: Record<string, string> = {};
        const Reader = (props: Readonly<{ name: string }>) => {
            held[props.name] = React.useContext(HappierPageSectionDefaultSurfaceContext);
            return null;
        };
        await renderSections(() => (
            <>
                <ItemGroup header="none" surface="none"><Reader name="index" /></ItemGroup>
                <Reader name="page" />
            </>
        ));
        expect(held).toEqual({ index: 'flat', page: 'flat' });
        await choose('sheet');
        expect(held).toEqual({ index: 'flat', page: 'sheet' });
    });

    it('stands a flat section\'s rows on its heading\'s edge on a page, in a column that owns its padding, and inside another section', async () => {
        const { screen } = await renderSections(() => (
            <>
                <ItemGroup testID="page" title="Page"><Item testID="page-row" title="Row" /></ItemGroup>
                <ListPresentationProvider value="page" pageInsets="contained">
                    <ItemGroup testID="contained" title="Contained"><Item testID="contained-row" title="Row" /></ItemGroup>
                </ListPresentationProvider>
                <ItemGroup testID="outer" title="Outer">
                    <ItemGroup testID="nested" title="Nested"><Item testID="nested-row" title="Row" /></ItemGroup>
                </ItemGroup>
            </>
        ));
        const host = (testID: string) => screen.findAllByTestId(testID).find((node) => typeof node.type === 'string')!;
        const number = (value: unknown) => (typeof value === 'number' ? value : 0);
        const rowTextStart = (section: string) => {
            let offset = HAPPIER_PAGE_METRICS.rowPaddingHorizontalPx;
            for (let node = host(`${section}-row`).parent; node && node !== host(section).parent; node = node.parent) {
                if (typeof node.type !== 'string') continue;
                const style = flattenTestStyle(node.props.style);
                offset += number(style.marginLeft ?? style.marginHorizontal) + number(style.paddingLeft ?? style.paddingHorizontal);
            }
            return offset;
        };
        const headingStart = (section: string) => {
            const heading = host(section).findAll((node) => typeof node.type === 'string'
                && flattenTestStyle(node.props.style).paddingBottom === HAPPIER_PAGE_METRICS.sectionHeaderGapPx)[0]!;
            let offset = number(flattenTestStyle(heading.props.style).paddingHorizontal);
            for (let node = heading.parent; node && node !== host(section).parent; node = node.parent) {
                if (typeof node.type === 'string') offset += number(flattenTestStyle(node.props.style).paddingHorizontal);
            }
            return offset;
        };
        for (const section of ['page', 'contained', 'nested']) expect([section, rowTextStart(section)]).toEqual([section, headingStart(section)]);
    });
});
