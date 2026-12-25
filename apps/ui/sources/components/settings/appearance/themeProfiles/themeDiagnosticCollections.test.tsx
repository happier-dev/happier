import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, renderSettingsView, standardCleanup } from '@/dev/testkit';
import { measureMountedCollections } from '@/dev/testkit/render/renderInCollectionLayout';
import { prepareThemeCssAsync } from '@/theme/css/prepareThemeCss';

// The browser editor's platform boundary has no DOM node in the React renderer.
beforeEach(() => vi.stubGlobal('window', { innerWidth: 1440 }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('reanimated-color-picker', async () => (await import('@/dev/testkit/mocks/reanimatedColorPicker')).createReanimatedColorPickerMock());
afterEach(standardCleanup);
const { StoreThemeListing } = await import('@/components/store/StoreThemeListing');
const { ThemeProfileEditorView } = await import('./ThemeProfileEditorView');
const { ThemeLibrarySpecimen } = await import('@/components/dev/themes/ThemeLibrarySpecimen');

async function measure(screen: Awaited<ReturnType<typeof renderSettingsView>>, rootId: string) {
    await act(async () => {
        for (const node of screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string'
            && (node.props.testID === rootId || node.props.testID.endsWith(':stage')) && typeof node.props.onLayout === 'function')) {
            node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 600 } } });
        }
    });
    await measureMountedCollections(screen, { width: 390, height: 600 });
}

/** The rows the list draws, told apart by the numbered name each one shows. Text beside the list doesn't count. */
function drawnRows(screen: Awaited<ReturnType<typeof renderSettingsView>>, listId: string, name: RegExp) {
    const list = screen.findHostByTestId(listId);
    if (!list) throw new Error(`Missing list: ${listId}`);
    const read = (node: typeof list): string => node.children
        .map(child => typeof child === 'string' ? child : read(child)).join(' ');
    return new Set(read(list).match(name) ?? []);
}

it('windows 200 partial-install face failures through the Store page scroll owner', async () => {
    const retry = vi.fn();
    const screen = await renderSettingsView(<StoreThemeListing name="Palette" kicker="Theme" meta="Publisher" description={null}
        faces={null} facesState="error" tryingFaceId={null} preferredFaceId={null} here="This device" installed={false}
        facts={[]} busy={null} installFailures={Array.from({ length: 200 }, (_, index) => ({ faceName: `failed-face-${index}`, code: 'unavailable' }))}
        onTryFace={() => {}} onRevert={() => {}} onInstall={() => {}} onRetryFaces={retry} testID="store-diagnostics" />);
    await measure(screen, 'store-diagnostics');
    const mounted = drawnRows(screen, 'store-diagnostics:installFailures', /failed-face-\d+/g);
    expect(mounted.size).toBeGreaterThan(0);
    expect(mounted.size).toBeLessThan(200);
    await screen.pressByTestIdAsync('store-diagnostics:retryFaces');
    expect(retry).toHaveBeenCalledOnce();
});

it('windows authored web-only CSS rules and still reveals their source line', async () => {
    const specimen = await renderSettingsView(<ThemeLibrarySpecimen scene="D4" />);
    const basis = specimen.findByType<typeof ThemeProfileEditorView>(ThemeProfileEditorView).props;
    if (basis.view !== 'css') throw new Error('Expected the CSS editor specimen');
    await specimen.unmount();
    const source = Array.from({ length: 200 }, (_, index) => `.rule-${index} { filter: blur(2px); }`).join('\n');
    const rules = (await prepareThemeCssAsync(source)).detailedCoverage.rules.filter(rule => !rule.native)
        .map(rule => ({ line: rule.range.line, selector: rule.selector }));
    expect(rules).toHaveLength(200);
    const reveal = vi.fn();
    const screen = await renderSettingsView(<ThemeProfileEditorView {...basis} view="css" css={{ ...basis.css, value: source,
        coverage: { total: 200, native: 0, webOnly: 200 }, webOnlyRules: rules, onRevealLine: reveal }} />);
    await screen.pressByTestIdAsync('settings-theme-profile-css-which');
    await measure(screen, 'settings-theme-profile-editor');
    const mounted = drawnRows(screen, 'settings-theme-profile-css-web-only', /\.rule-\d+/g);
    expect(mounted.size).toBeGreaterThan(0);
    expect(mounted.size).toBeLessThan(200);
    const first = screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.onPress === 'function'
        && String(node.props.accessibilityLabel ?? node.props['aria-label']).includes('.rule-0'))[0];
    expect(first).toBeDefined();
    await act(async () => first!.props.onPress());
    expect(reveal).toHaveBeenCalledExactlyOnceWith(1);
});
