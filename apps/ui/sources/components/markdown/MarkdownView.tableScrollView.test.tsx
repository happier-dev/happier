import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushHookEffects, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { findNearestHostParent, flattenTestStyle, withPopoverWebGlobals } from '@/dev/testkit/harness/popoverHarness';
import { installMarkdownCommonModuleMocks } from './markdownTestHelpers';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import { MarkdownView } from './MarkdownView';
import { MarkdownBlockView } from './MarkdownBlockView';
import { parseMarkdown } from './parseMarkdown';


declare global {
    // eslint-disable-next-line no-var
    var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const layoutEstimates = vi.hoisted(() => ({ count: 0 }));

installMarkdownCommonModuleMocks({
    storage: () => vi.importActual('@/sync/domains/state/storage'),
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const { DEFAULT_THEME_STYLE_SCALES } = await import('@/theme/themeStyleScales');
    return createUnistylesMock({ theme: DEFAULT_THEME_STYLE_SCALES });
});

// Counts width computations; the real estimator still runs underneath.
vi.mock('./table/estimateMarkdownTableLayout', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./table/estimateMarkdownTableLayout')>();
    return {
        ...actual,
        createMarkdownTableLayoutEstimator: () => {
            const estimator = actual.createMarkdownTableLayoutEstimator();
            return { estimate: (input: Parameters<typeof estimator.estimate>[0]) => {
                layoutEstimates.count += 1;
                return estimator.estimate(input);
            } };
        },
    };
});

const clipboard = { writeText: vi.fn(async (_text: string) => undefined) };
const nativeClipboard = vi.hoisted(() => ({
    setStringAsync: vi.fn(async (_text: string, _options?: { inputFormat: string }) => true),
    StringFormat: { HTML: 'html' },
}));
vi.mock('expo-clipboard', () => nativeClipboard);
afterEach(() => vi.unstubAllGlobals());

async function mockPlatform(os: 'android' | 'ios' | 'web') {
    // The canonical boundary mock is shared by the real renderers. Changing its
    // platform avoids resetting and reloading the entire UI graph for each cell case.
    const { Platform } = await import('react-native');
    const { createReactNativeNativeMock, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const boundary = os === 'web' ? await createReactNativeWebMock() : await createReactNativeNativeMock({ platformOS: os });
    Object.defineProperties(Platform, Object.getOwnPropertyDescriptors(boundary.Platform));
}

function tableElement(markdown: string, onLinkPress?: (url: string) => boolean | void) {
    const block = parseMarkdown(markdown)[0];
    if (block?.type !== 'table') throw new Error('Expected a Markdown table fixture');

    return <MarkdownBlockView
        block={block}
        first
        last
        selectable
        onLinkPress={onLinkPress}
        variant="default"
        profile="default"
        streamingReveal={false}
        agentTexMath={false}
    />;
}

async function renderTable(markdown: string, onLinkPress?: (url: string) => boolean | void) {
    return renderScreen(tableElement(markdown, onLinkPress));
}

describe('MarkdownView (tables)', () => {
    it.each(['android', 'web'] as const)('copies the rendered table as Markdown with alignment and escaped pipes on %s', async os => {
        await mockPlatform(os);
        const restoreAuth = installSignedOutAuthForTest();
        clipboard.writeText.mockClear();
        nativeClipboard.setStringAsync.mockClear();
        try {
            if (os === 'web') vi.stubGlobal('navigator', { clipboard });
            const screen = await renderTable('| Left | Right |\n| :--- | ---: |\n| a \\| b | value |\nshort |');
            const button = screen.findByTestId('markdown-table-copy');
            expect(button).not.toBeNull();
            await pressTestInstanceAsync(button!, 'table copy');
            const expected = '| Left | Right |\n| :--- | ---: |\n| a \\| b | value |\n| short |  |';
            await vi.waitFor(() => expect(os === 'web' ? clipboard.writeText : nativeClipboard.setStringAsync).toHaveBeenCalledWith(expected));
            expect(os === 'web' ? nativeClipboard.setStringAsync : clipboard.writeText).not.toHaveBeenCalled();
            expect(screen.findByTestId('markdown-table-copy-feedback')).toBeTruthy();
        } finally {
            restoreAuth();
        }
    });

    it('renders tables inside the native ScrollView so Android drags share nested scrolling with the transcript', async () => {
        await mockPlatform('android');

        const markdown = [
            '| A | B | C |',
            '|---|---|---|',
            '| 1 | 2 | 3 |',
        ].join('\n');

        const screen = await renderScreen(<MarkdownView markdown={markdown} />);

        expect(screen.findAllByType('GestureHandlerScrollView' as any)).toHaveLength(0);
        const scrollViews = screen.findAllByType('ScrollView' as any);
        expect(scrollViews).toHaveLength(1);
        expect(scrollViews[0]!.props.horizontal).toBe(true);
        expect(scrollViews[0]!.props.nestedScrollEnabled).toBe(true);
    }, 60_000);

    it('uses a visible horizontal scrollbar on web and does not clip the scroll shell', async () => {
        await mockPlatform('web');

        const markdown = [
            '| Name | Reliability | Notes |',
            '|---|---|---|',
            '| Claude | High | Long cell content that exceeds the viewport width |',
        ].join('\n');

        const screen = await renderScreen(<MarkdownView markdown={markdown} />);

        const scrollViews = screen.findAllByType('ScrollView' as any);
        expect(scrollViews).toHaveLength(1);
        expect(scrollViews[0]!.props.horizontal).toBe(true);
        expect(scrollViews[0]!.props.showsHorizontalScrollIndicator).toBe(true);

        const scrollShell = screen.findAllByType('View' as any).find((node) => {
            const style = Array.isArray(node.props?.style) ? node.props.style.flat() : [node.props?.style];
            return style.some((entry: any) => entry?.overflow === 'visible');
        });
        expect(scrollShell).toBeTruthy();
        const shellStyle = flattenTestStyle(scrollShell?.props?.style);
        expect(shellStyle.alignSelf).toBe('flex-start');
        expect(shellStyle.maxWidth).toBe('100%');
    }, 60_000);

    it('suppresses table selection only on Android, preserving iOS and web selection', async () => {
        const markdown = '| A | B |\n|---|---|\n| 1 | 2 |';
        for (const [os, selectable] of [['android', false], ['ios', true], ['web', true]] as const) {
            await mockPlatform(os);
            const screen = await renderScreen(<MarkdownView markdown={markdown} />);
            const text = screen.findAllByType('Text' as any);
            expect(text.find((node) => node.props.children === 'A')!.props.selectable, os).toBe(selectable);
            expect(text.find((node) => node.props.children === '1')!.props.selectable, os).toBe(selectable);
        }
    }, 60_000);

    it('applies GitHub table column alignment to header and body cells', async () => {
        await mockPlatform('web');

        const markdown = [
            '| Left | Center | Right |',
            '| :--- | :---: | ---: |',
            '| Alpha | Bravo | Charlie |',
        ].join('\n');

        const screen = await renderScreen(<MarkdownView markdown={markdown} />);

        const findTextNode = (text: string) =>
            screen.findAllByType('Text' as any).find((n) => n.props?.children === text)!;

        expect(flattenTestStyle(findTextNode('Alpha').props.style).textAlign).toBe('left');
        expect(flattenTestStyle(findTextNode('Bravo').props.style).textAlign).toBe('center');
        expect(flattenTestStyle(findTextNode('Charlie').props.style).textAlign).toBe('right');

        const rightCell = findNearestHostParent(findTextNode('Charlie'), 'View');
        expect(flattenTestStyle(rightCell?.props?.style).alignItems).toBe('flex-end');
    }, 60_000);

    it.each(['android', 'web'] as const)('renders inline table formatting and handles header/body links on %s', async (os) => {
        await mockPlatform(os);
        const onLinkPress = vi.fn(() => true);
        const markdown = [
            '| **Name** | [Docs](https://example.com/docs) | Plain |',
            '|---|---|---|',
            '| *Claude* `git diff` | [File](./src/index.ts:12) | ordinary |',
        ].join('\n');

        const screen = await renderTable(markdown, onLinkPress);
        const textNodes = screen.findAllByType('Text');
        const findText = (value: string) => textNodes.find((node) => node.props.children === value);

        expect(findText('Name')).toBeDefined();
        expect(findText('Claude')).toBeDefined();
        expect(findText('git diff')).toBeDefined();
        expect(textNodes.filter((node) => node.props.children === 'ordinary')).toHaveLength(1);
        expect(findText('ordinary')?.props.selectable).toBe(os !== 'android');

        // A web address stays an anchor, so the browser can open it in a new tab or copy it.
        const docsLink = screen.findByType('Link');
        const fileLink = findText('File');
        expect(docsLink.props.href).toBe('https://example.com/docs');
        expect(fileLink?.props.accessibilityRole).toBe('link');
        const preventDefault = vi.fn();
        await act(async () => docsLink.props.onPress({ metaKey: true, preventDefault }));
        expect(preventDefault).toHaveBeenCalledTimes(os === 'web' ? 0 : 1);
        expect(onLinkPress).toHaveBeenCalledTimes(os === 'web' ? 0 : 1);
        onLinkPress.mockClear();
        await act(async () => docsLink.props.onPress({ preventDefault }));
        expect(preventDefault).toHaveBeenCalledTimes(os === 'web' ? 1 : 2);
        await pressTestInstanceAsync(fileLink, 'table body link');
        expect(onLinkPress.mock.calls).toEqual([
            ['https://example.com/docs'],
            ['./src/index.ts:12'],
        ]);
    });

    it.each([false, true])('opens the full titled table link with Find active: %s', async (findActive) => {
        await mockPlatform('web');
        const url = 'https://example.com/wiki/Plant_(botany)';
        const markdown = `| Topic |\n| --- |\n| [Plant](${url} "Background") |`;
        const start = markdown.indexOf('Plant');
        const onLinkPress = vi.fn(() => true);
        const screen = await renderScreen(<MarkdownView markdown={markdown} onLinkPress={onLinkPress}
            findActive={findActive} findSourceRanges={findActive ? [{ start, end: start + 5, current: true }] : undefined} />);
        const link = screen.findByType('Link');
        expect(link.props.href).toBe(url);
        await act(async () => link.props.onPress({ preventDefault() {} }));
        expect(onLinkPress).toHaveBeenCalledWith(url);
        if (findActive) expect(screen.findAllHostsByTestId('find-match-current').map(node => node.children.join(''))).toEqual(['Plant']);
    });

    it('keeps literal asterisks and backticks visible in finished table cells', async () => {
        await mockPlatform('web');
        const markdown = [
            '| Expression |',
            '|---|',
            '| 2 * 4 |',
            '| 2 * 4 * 6 |',
            '| Use one ` delimiter |',
        ].join('\n');
        const screen = await renderTable(markdown);

        const visibleText = screen.findAllByType('Text').map((node) => node.props.children);
        expect(visibleText).toEqual(expect.arrayContaining(['2 * 4', '2 * 4 * 6', 'Use one ` delimiter']));
    });

    it.each(['android', 'web'] as const)('uses canonical link navigation for table autolinks on %s', async (os) => {
        await mockPlatform(os);
        const markdown = '| Site |\n|---|\n| www.example.com |';

        const screen = await renderTable(markdown);

        const link = screen.findByType('Link');
        expect(link.props.href).toBe('https://www.example.com');
        expect(link.props.target).toBe('_blank');
        expect(link.props.rel).toBe('noopener noreferrer');
        expect(link.props.asChild).toBe(os !== 'web');
    });

    it.each(['android', 'web'] as const)('routes agent TeX table cells through the enriched parser without changing generic cells on %s', async (os) => {
        await mockPlatform(os);
        const markdown = [
            '| Symbol | Meaning |',
            '|---|---|',
            '| \\(x\\) | ordinary |',
        ].join('\n');

        const genericScreen = await renderScreen(<MarkdownView markdown={markdown} />);
        expect(genericScreen.findAllByProps({ 'data-testid': 'markdown-table-cell-enriched' })).toHaveLength(0);

        const agentScreen = await renderScreen(<MarkdownView markdown={markdown} agentTexMath />);
        const enrichedCells = agentScreen.findAllByType('EnrichedMarkdownText');
        expect(enrichedCells).toHaveLength(1);
        expect(enrichedCells[0]!.props.md4cFlags).toMatchObject({ texMathBackslashDelimiters: true });
        expect(enrichedCells[0]!.props.selectable).toBe(os !== 'android');
    }, 60_000);

    it('handles links in math-bearing cells through the enriched renderer', async () => {
        await mockPlatform('web');
        const onLinkPress = vi.fn(() => true);
        const markdown = '| Formula |\n|---|\n| $x$ [Docs](https://example.com/math) |';

        const screen = await renderTable(markdown, onLinkPress);

        const cell = screen.findByType('EnrichedMarkdownText');
        cell.props.onLinkPress({ url: 'https://example.com/math' });
        expect(onLinkPress).toHaveBeenCalledWith('https://example.com/math');
    });
    it('lays tables out row by row: cells of a column share one width rule, prose columns may wrap to a floor, and the table scrolls only below the summed floors', async () => {
        await mockPlatform('web');

        const prose = 'A long explanation that cannot fit on one line of a phone screen and has to wrap inside its cell';
        const screen = await renderTable(['| Id | Notes |', '|---|---|', `| 1 | ${prose} |`, '| 22 | short |'].join('\n'));
        const cellStyle = (text: string) => {
            const textNode = screen.findAllByType('Text' as any).find((n) => n.props?.children === text)!;
            return flattenTestStyle(findNearestHostParent(textNode, 'View')?.props?.style);
        };

        const idHeader = cellStyle('Id');
        const idCell = cellStyle('22');
        const notesHeader = cellStyle('Notes');
        const notesCell = cellStyle(prose);
        expect(idCell.width).toBe(idHeader.width);
        expect(idCell.minWidth).toBe(idHeader.minWidth);
        expect(notesCell.width).toBe(notesHeader.width);
        expect(notesCell.minWidth).toBe(notesHeader.minWidth);
        expect(idCell.flexShrink).toBe(0);
        expect(idCell.minWidth).toBe(idCell.width);
        expect(notesCell.flexShrink as number).toBeGreaterThan(0);
        expect(notesCell.minWidth as number).toBeLessThan(notesCell.width as number);

        const scrollView = screen.findAllByType('ScrollView' as any)[0]!;
        const contentStyle = flattenTestStyle(scrollView.props.contentContainerStyle);
        expect(contentStyle.width).toBe('100%');
        expect(contentStyle.minWidth).toBe((idCell.minWidth as number) + (notesCell.minWidth as number));
    }, 60_000);

    it('opens the copy menu without writing and copies the selected CSV or HTML to the native clipboard', async () => {
        await mockPlatform('android');
        const restoreAuth = installSignedOutAuthForTest();
        nativeClipboard.setStringAsync.mockClear();
        try {
            const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover/OverlayPortal');
            const { MarkdownTableCopyFooter } = await import('./table/MarkdownTableCopyFooter');
            const rows = [['a, b', 'say "hi"', 'x | y'], ['short']];
            const lastRow = rows[1];
            const readBodyRow = vi.fn(() => lastRow);
            Object.defineProperty(rows, '1', { get: readBodyRow });
            const screen = await renderScreen(
                <OverlayPortalProvider>
                    <MarkdownTableCopyFooter headers={['Name', 'Note', 'Plain']} rows={rows}
                        alignments={['left', 'center', 'default']} />
                    <OverlayPortalHost />
                </OverlayPortalProvider>,
                { createNodeMock: (element) => element.type === 'View' ? {
                    measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(10, 10, 28, 28),
                } : {} },
            );
            expect(nativeClipboard.setStringAsync).not.toHaveBeenCalled();
            await pressTestInstanceAsync(screen.findByTestId('markdown-table-copy-menu')!, 'open table copy formats');
            await flushHookEffects({ cycles: 3, turns: 4 });
            expect(nativeClipboard.setStringAsync).not.toHaveBeenCalled();
            expect(readBodyRow).not.toHaveBeenCalled();
            // The menu shows one line from the header and a short description for HTML.
            const previewLine = (text: string | RegExp) => screen.findAll((node) => typeof node.type === 'string'
                && node.props.numberOfLines === 1 && node.children.some((child) => typeof child === 'string'
                    && (typeof text === 'string' ? child === text : text.test(child))));
            expect(previewLine('Name,Note,Plain').length).toBeGreaterThan(0);
            expect(previewLine(/^\| Name\s*\| Note\s*\| Plain\s*\|$/).length).toBeGreaterThan(0);
            expect(previewLine(/<table/).length).toBe(0);
            await pressTestInstanceAsync(screen.findByTestId('markdown-table-copy-csv')!, 'table copy csv');
            expect(nativeClipboard.setStringAsync).toHaveBeenCalledTimes(1);
            expect(nativeClipboard.setStringAsync).toHaveBeenCalledWith(['Name,Note,Plain', '"a, b","say ""hi""",x | y', 'short,,'].join('\n'));
            await pressTestInstanceAsync(screen.findByTestId('markdown-table-copy-menu')!, 'reopen table copy formats');
            await flushHookEffects({ cycles: 3, turns: 4 });
            await pressTestInstanceAsync(screen.findByTestId('markdown-table-copy-html')!, 'table copy HTML');
            expect(nativeClipboard.setStringAsync.mock.calls).toHaveLength(2);
            expect(nativeClipboard.setStringAsync.mock.calls[1]).toEqual([
                expect.stringContaining('<td style="text-align: center">say &quot;hi&quot;</td>'),
                { inputFormat: 'html' },
            ]);
        } finally {
            restoreAuth();
        }
    }, 60_000);

    it('shows the typed browser refusal and retries the same rich clipboard payload during the retry press', () => withPopoverWebGlobals(async () => {
        await mockPlatform('web');
        const { Modal } = await import('@/modal');
        const { OverlayPortalHost, OverlayPortalProvider } = await import('@/components/ui/popover/OverlayPortal');
        const { t } = await import('@/text');
        const alert = vi.spyOn(Modal, 'alert');
        alert.mockClear();
        class ClipboardItemFixture {
            constructor(readonly data: Record<string, Blob>) {}
        }
        const write = vi.fn(async (_items: ClipboardItemFixture[]) => {});
        write.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'));
        vi.stubGlobal('navigator', { clipboard: { write } });
        vi.stubGlobal('ClipboardItem', ClipboardItemFixture);

        const screen = await renderScreen(
            <OverlayPortalProvider>
                {tableElement('| Name |\n|---|\n| First |')}
                <OverlayPortalHost />
            </OverlayPortalProvider>,
            { createNodeMock: (element) => {
                if (element.type === 'div') return { offsetTop: 10, offsetHeight: 28 };
                return element.type === 'View' ? {
                    measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(10, 10, 28, 28),
                } : null;
            } },
        );
        await pressTestInstanceAsync(screen.findByTestId('markdown-table-copy-menu')!, 'open table copy formats');
        await flushHookEffects({ cycles: 3, turns: 4 });
        await pressTestInstanceAsync(screen.findByTestId('markdown-table-copy-html')!, 'copy the table as HTML');
        await flushHookEffects();
        expect(write).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('markdown-table-copy-feedback')).toBeNull();

        const buttons = alert.mock.lastCall?.[2];
        const details = buttons?.find((button) => button.text === t('approvals.technicalDetails'))?.onPress;
        const retry = buttons?.find((button) => button.text === t('common.retry'))?.onPress;
        expect(details).toBeTypeOf('function');
        details?.();
        expect(alert.mock.lastCall?.[1]).toContain('clipboard_unavailable');
        expect(retry).toBeTypeOf('function');
        await act(async () => {
            retry?.();
            expect(write).toHaveBeenCalledTimes(2);
        });
        const payloads = await Promise.all(write.mock.calls.map(async ([[item]]) => ({
            text: await item!.data['text/plain']!.text(),
            html: await item!.data['text/html']!.text(),
        })));
        expect(payloads[0]).toMatchObject({ text: 'Name\nFirst' });
        expect(payloads[0]?.html).toContain('<td>First</td>');
        expect(payloads[1]).toEqual(payloads[0]);
        expect(screen.findByTestId('markdown-table-copy-feedback')).toBeTruthy();
    }), 60_000);

    it('mounts no viewer while closed and opens the full table in the app modal on demand', async () => {
        await mockPlatform('ios');
        // Spy on the Modal the table imports; the shared module mock may be built before this file's options apply.
        const { Modal } = await import('@/modal');
        const modalShowSpy = vi.spyOn(Modal, 'show').mockImplementation(() => 'table-viewer');
        const { MarkdownTableViewerModal } = await import('./table/MarkdownTableViewerModal');

        const screen = await renderTable(['| A | B |', '| :--- | ---: |', '| 1 | 2 |'].join('\n'));
        expect(screen.findAllByType(MarkdownTableViewerModal as any)).toHaveLength(0);
        expect(modalShowSpy).not.toHaveBeenCalled();

        await pressTestInstanceAsync(screen.findByTestId('markdown-table-open')!, 'open table');

        expect(modalShowSpy).toHaveBeenCalledTimes(1);
        const config = modalShowSpy.mock.calls[0]![0] as { component: unknown; props: Record<string, unknown> };
        expect(config.component).toBe(MarkdownTableViewerModal);
        expect(config.props).toMatchObject({ headers: ['A', 'B'], rows: [['1', '2']], alignments: ['left', 'right'], selectable: true });
        expect(typeof config.props.renderCell).toBe('function');
    }, 60_000);

    it('fades only the edge that has more columns, and only while the table overflows', async () => {
        await mockPlatform('web');
        const screen = await renderTable('| A | B |\n|---|---|\n| 1 | 2 |');
        const { ScrollEdgeFades } = await import('@/components/ui/scroll/ScrollEdgeFades');
        const edges = () => screen.findByType(ScrollEdgeFades as any).props.edges;
        const scrollView = screen.findByTestId('markdown-table-scroll')!;
        const viewport = findNearestHostParent(scrollView)!;
        const content = scrollView.findAll((node) => typeof node.props?.onLayout === 'function' && node !== scrollView)[0]!;
        const layout = (node: typeof viewport, width: number) => act(async () => {
            node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 100 } } });
        });

        await layout(viewport, 300);
        await layout(content, 300);
        expect(edges()).toMatchObject({ left: false, right: false });

        await layout(content, 600);
        expect(edges()).toMatchObject({ left: false, right: true });

        await act(async () => {
            scrollView.props.onScroll({ nativeEvent: { contentOffset: { x: 300, y: 0 }, layoutMeasurement: { width: 300, height: 100 }, contentSize: { width: 600, height: 100 } } });
        });
        expect(edges()).toMatchObject({ left: true, right: false });
    }, 60_000);

    it('computes column widths once per table content: equal re-renders, later streamed text and earlier tables cost nothing', async () => {
        await mockPlatform('web');
        const firstTable = ['| A | B |', '|---|---|', '| 1 | 2 |'].join('\n');
        const render = (markdown: string) => <MarkdownView markdown={markdown} streamingMode="streaming" />;

        layoutEstimates.count = 0;
        const screen = await renderScreen(render(`${firstTable}\n\nAfter`));
        expect(layoutEstimates.count).toBe(1);
        const tableScrollProps = screen.findByTestId('markdown-table-scroll')!.props;

        await act(async () => {
            await screen.update(render(`${firstTable}\n\nAfter`));
        });
        expect(layoutEstimates.count).toBe(1);

        await act(async () => {
            await screen.update(render(`${firstTable}\n\nAfter the table, more streamed prose`));
        });
        expect(layoutEstimates.count).toBe(1);
        expect(screen.findByTestId('markdown-table-scroll')!.props).toBe(tableScrollProps);

        const streamingTable = ['| X | Y |', '|---|---|', '| 3 |'].join('\n');
        await act(async () => {
            await screen.update(render(`${firstTable}\n\nAfter the table, more streamed prose\n\n${streamingTable}`));
        });
        expect(layoutEstimates.count).toBe(2);

        await act(async () => {
            await screen.update(render(`${firstTable}\n\nAfter the table, more streamed prose\n\n${streamingTable} 4 |`));
        });
        expect(layoutEstimates.count).toBe(3);
    }, 60_000);
});
