import * as React from 'react';
import type { ReactTestInstance } from 'react-test-renderer';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { findAllHostTestInstances } from '@/dev/testkit/render/renderScreen';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { t } from '@/text';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installSettingsViewCommonModuleMocks();

const { PageHeader, NavigationTitleChromeProvider } = await import('@/components/ui/layout/PageHeader');
const { NavigationBackChromeProvider } = await import('@/components/ui/layout/NavigationBackChrome');
const { NavigationLargeTitleProvider } = await import('@/components/ui/layout/navigationTitleChrome');
const { happierPageTextMetrics } = await import('@happier-dev/plugin-ui/presentation');

function BackArrow() {
    return React.createElement('BackArrow');
}

it('hides the title measuring text and exposes the loading status until the title arrives', async () => {
    const placeholder = 'Untitled run';
    const screen = await renderScreen(<PageHeader title={placeholder} titlePending alwaysShowTitle />);
    const titleText = findAllHostTestInstances(screen.root, node => node.children.includes(placeholder));
    expect(titleText).toHaveLength(1);
    const canRead = (node: ReactTestInstance): boolean => {
        for (let current: ReactTestInstance | null = node; current !== null; current = current.parent) {
            const props = current.props;
            if (typeof current.type === 'string' && (props['aria-hidden'] || props.accessibilityElementsHidden
                || props.importantForAccessibility === 'no-hide-descendants')) return false;
        }
        return true;
    };
    expect(titleText.filter(canRead)).toHaveLength(0);
    const loadingStatuses = () => findAllHostTestInstances(screen.root,
        node => node.props.role === 'status' && node.props.accessibilityLabel === t('common.loading')).filter(canRead);
    expect(loadingStatuses()).toHaveLength(1);
    await screen.update(<PageHeader title="Weekly report" alwaysShowTitle />);
    expect(loadingStatuses()).toHaveLength(0);
    expect(findAllHostTestInstances(screen.root, node => node.children.includes('Weekly report')).filter(canRead)).toHaveLength(1);
    await screen.unmount();
});

async function renderHeader(params: Readonly<{ chromeShowsTitle?: boolean; alwaysShowTitle?: boolean; description?: string }>) {
    const header = (
        <NavigationBackChromeProvider control={BackArrow}>
            <PageHeader
                testID="page-header"
                title="Providers"
                description={params.description}
                alwaysShowTitle={params.alwaysShowTitle}
            />
        </NavigationBackChromeProvider>
    );
    return renderScreen(params.chromeShowsTitle === undefined
        ? header
        : <NavigationTitleChromeProvider showsTitle={params.chromeShowsTitle}>{header}</NavigationTitleChromeProvider>);
}

function visibleTexts(screen: Awaited<ReturnType<typeof renderHeader>>): string[] {
    return screen.root
        .findAll((node: ReactTestInstance) => typeof node.type === 'string' && typeof node.props.children === 'string')
        .map((node) => node.props.children as string);
}

function headings(screen: Awaited<ReturnType<typeof renderHeader>>): string[] {
    return screen.root
        .findAll((node: ReactTestInstance) => typeof node.type === 'string' && node.props.accessibilityRole === 'header')
        .map((node) => [node.props.children].flat(Infinity).join(''));
}

describe('PageHeader title and navigation chrome (R2)', () => {
    it('takes the large title from the navigation that leaves the name to the page, and the page title everywhere else', async () => {
        const titleSize = async (largeTitle: boolean) => {
            const screen = await renderScreen(
                <NavigationLargeTitleProvider largeTitle={largeTitle}>
                    <PageHeader title="Inbox" alwaysShowTitle />
                </NavigationLargeTitleProvider>,
            );
            const heading = screen.root.findAll((node: ReactTestInstance) => typeof node.type === 'string' && node.props.accessibilityRole === 'header')[0]!;
            return [heading.props.style].flat(Infinity).reduce((size: number | undefined, style: { fontSize?: number } | null) => style?.fontSize ?? size, undefined);
        };
        expect(await titleSize(true)).toBe(happierPageTextMetrics('heroTitle').fontSize);
        expect(await titleSize(false)).toBe(happierPageTextMetrics('pageTitle').fontSize);
    });

    it('keeps explicitly page-owned entity actions visible and usable beneath phone title chrome', async () => {
        const onPress = vi.fn();
        const screen = await renderScreen(<NavigationTitleChromeProvider showsTitle>
            <PageHeader testID="entity-header" title="Notes" alwaysShowTitle actionsPlacement="page"
                actions={React.createElement('EntityAction', { testID: 'entity-action', onPress })} />
        </NavigationTitleChromeProvider>);
        expect(screen.findAllByType('EntityAction' as never)).toHaveLength(1);
        await screen.pressByTestIdAsync('entity-action');
        expect(onPress).toHaveBeenCalledOnce();
    });

    it('shows the title, its back arrow and the purpose when no navigation header shows the title', async () => {
        const screen = await renderHeader({ description: 'Where your models come from.' });
        expect(headings(screen)).toEqual(['Providers']);
        expect(visibleTexts(screen)).toContain('Where your models come from.');
        expect(screen.root.findAllByType('BackArrow' as never)).toHaveLength(1);
    });

    it('stops a title named by data at two lines while its whole text stays in the heading', async () => {
        const longTitle = 'Use Happier Action tools only: action_options_resolve and action_execute (workspace.sync.relationship.terminate) with input {"controllerMachineId":"58f6e63a-cd69-4302-83f1-325d10da7ec3"}';
        const screen = await renderScreen(<PageHeader title={longTitle} />);
        const heading = screen.root.find((node: ReactTestInstance) => typeof node.type === 'string' && node.props.accessibilityRole === 'header');
        expect(heading.props.numberOfLines).toBe(2);
        expect([heading.props.children].flat(Infinity).join('')).toBe(longTitle);
    });

    it('shows only the purpose when the native header already shows the title', async () => {
        const screen = await renderHeader({ chromeShowsTitle: true, description: 'Where your models come from.' });
        expect(headings(screen)).toEqual([]);
        expect(visibleTexts(screen)).toEqual(['Where your models come from.']);
        // The native header owns back as well; the page does not add a second arrow.
        expect(screen.root.findAllByType('BackArrow' as never)).toHaveLength(0);
    });

    it('keeps the title of an entity page that asks for it even under a native title', async () => {
        const screen = await renderHeader({ chromeShowsTitle: true, alwaysShowTitle: true, description: 'Claude Code' });
        expect(headings(screen)).toEqual(['Providers']);
        // The entity's editable identity is not a second navigation header.
        const header = screen.findHostByTestId('page-header')!;
        await act(async () => header.props.onLayout?.({ nativeEvent: { layout: { width: 390, height: 100, x: 0, y: 0 } } }));
        expect(screen.root.findAllByType('BackArrow' as never)).toHaveLength(0);
    });

    it('leaves generic navigation identity intact for an inline entity title', async () => {
        const setTitle = vi.fn();
        await renderScreen(<NavigationTitleChromeProvider showsTitle publisher={{ setTitle, setBack: () => {} }}>
            <PageHeader title="Release" alwaysShowTitle titleEditor={{ value: 'Release', placeholder: 'Name',
                accessibilityLabel: 'Name', onChangeText: () => {} }} />
        </NavigationTitleChromeProvider>);
        expect(setTitle).not.toHaveBeenCalledWith(null);
    });
    it('names what Back returns to in the bar above a page that keeps its own title (a pushed finding: "Review")', async () => {
        const setTitle = vi.fn();
        await renderScreen(<NavigationTitleChromeProvider showsTitle publisher={{ setTitle, setBack: () => {} }}>
            <PageHeader title="Effect re-subscribes every render" alwaysShowTitle navigationTitle="Review" />
        </NavigationTitleChromeProvider>);
        expect(setTitle).toHaveBeenLastCalledWith('Review');
    });
    it('keeps a deep-linked entity Back when title chrome has no navigation Back', async () => {
        const screen = await renderScreen(<NavigationTitleChromeProvider showsTitle showsBack={false}>
            <NavigationBackChromeProvider control={BackArrow}><PageHeader testID="page-header" title="Release" alwaysShowTitle /></NavigationBackChromeProvider>
        </NavigationTitleChromeProvider>);
        await act(async () => screen.findHostByTestId('page-header')!.props.onLayout?.({ nativeEvent: { layout: { width: 390, height: 100, x: 0, y: 0 } } }));
        expect(screen.root.findAllByType('BackArrow' as never)).toHaveLength(1);
    });

    it('renders nothing when the native header shows the title and the page has nothing else to say', async () => {
        const screen = await renderHeader({ chromeShowsTitle: true });
        expect(screen.root.findAll((node: ReactTestInstance) => typeof node.type === 'string' && node.props.testID === 'page-header')).toHaveLength(0);
    });

    it('edits an entity name and description inline, in the page even under a native title', async () => {
        const onChangeTitle = vi.fn();
        const onChangeDescription = vi.fn();
        const onCommitTitle = vi.fn();
        function Harness() {
            const [title, setTitle] = React.useState('Release');
            return (
                <NavigationTitleChromeProvider showsTitle>
                    <PageHeader
                        testID="page-header"
                        title={title}
                        alwaysShowTitle
                        titleEditor={{
                            value: title,
                            placeholder: 'Untitled workflow',
                            accessibilityLabel: 'Workflow name',
                            onChangeText: (next) => { onChangeTitle(next); setTitle(next.trim()); },
                            onCommit: onCommitTitle,
                            testID: 'page-header-title-input',
                        }}
                        descriptionEditor={{
                            value: '',
                            placeholder: 'Add a description',
                            accessibilityLabel: 'Description',
                            onChangeText: onChangeDescription,
                            testID: 'page-header-description-input',
                        }}
                    />
                </NavigationTitleChromeProvider>
            );
        }
        const screen = await renderScreen(<Harness />, {
            createNodeMock: ({ props }) => {
                const { testID, onBlur } = props;
                return testID === 'page-header-title-input' && typeof onBlur === 'function'
                    ? { blur: () => onBlur() }
                    : null;
            },
        });
        const titleInput = () => screen.root.findAll((node: ReactTestInstance) => node.props.testID === 'page-header-title-input' && typeof node.props.onChangeText === 'function')[0]!;
        const descriptionInput = screen.root.findAll((node: ReactTestInstance) => node.props.testID === 'page-header-description-input' && typeof node.props.onChangeText === 'function')[0]!;
        // Identity stays editable in the page, and is still the page heading.
        expect(titleInput().props.value).toBe('Release');
        expect(titleInput().props.placeholder).toBe('Untitled workflow');
        expect(descriptionInput.props.placeholder).toBe('Add a description');
        expect(descriptionInput.props.multiline).toBe(true);

        await act(async () => { titleInput().props.onFocus?.({ nativeEvent: {} }); });
        await act(async () => { titleInput().props.onChangeText('Release '); });
        // A normalized owner echo must not eat the space needed for the next word.
        expect(titleInput().props.value).toBe('Release ');
        await act(async () => { titleInput().props.onChangeText('Release 0.3'); });
        expect(titleInput().props.value).toBe('Release 0.3');
        // Escape restores the name held when editing began.
        await act(async () => {
            titleInput().props.onKeyPress?.({ nativeEvent: { key: 'Escape' }, preventDefault: () => {} });
        });
        expect(onChangeTitle).toHaveBeenLastCalledWith('Release');
        expect(titleInput().props.value).toBe('Release');
        expect(onCommitTitle).toHaveBeenCalledOnce();
        onCommitTitle.mockClear();
        await act(async () => { titleInput().props.onFocus(); });
        await act(async () => { titleInput().props.onChangeText('Release candidate '); });
        expect(titleInput().props.value).toBe('Release candidate ');
        await act(async () => { titleInput().props.onBlur(); });
        expect(titleInput().props.value).toBe('Release candidate');
        expect(onCommitTitle).toHaveBeenCalledOnce();
        onCommitTitle.mockClear();
        await act(async () => { titleInput().props.onFocus(); });
        await act(async () => { titleInput().props.onChangeText('Release final '); });
        // Enter during composition belongs to the input method, not the commit action.
        const compositionPreventDefault = vi.fn();
        await act(async () => {
            titleInput().props.onKeyPress?.({ nativeEvent: { key: 'Enter', isComposing: true }, preventDefault: compositionPreventDefault });
        });
        expect(compositionPreventDefault).not.toHaveBeenCalled();
        expect(onCommitTitle).not.toHaveBeenCalled();
        // Enter commits rather than inserting a newline into a name.
        const preventDefault = vi.fn();
        await act(async () => {
            titleInput().props.onKeyPress?.({ nativeEvent: { key: 'Enter' }, preventDefault });
        });
        expect(preventDefault).toHaveBeenCalled();
        expect(titleInput().props.value).toBe('Release final');
        expect(onCommitTitle).toHaveBeenCalledOnce();
        expect(onChangeTitle).not.toHaveBeenCalledWith(expect.stringContaining('\n'));
    });
});
