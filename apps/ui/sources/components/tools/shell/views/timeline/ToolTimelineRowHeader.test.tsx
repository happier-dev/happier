import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeToolCall, renderScreen, standardCleanup } from '@/dev/testkit';
import { installToolShellCommonModuleMocks } from '../ToolView.testHelpers';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const ioniconPropsState: Array<Record<string, unknown>> = [];

installToolShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Pressable: ({ children, ...props }: any) => React.createElement('Pressable', props, children),
            Platform: {
                OS: 'web',
                select: (options: Record<string, unknown>) => options.web ?? options.default,
            },
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    textSecondary: '#777',
                    surfacePressedOverlay: '#333',
                    text: '#111',
                },
            },
        });
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

vi.mock('./ToolTimelineIconFrame', () => ({
    ToolTimelineIconFrame: ({ icon }: { icon: React.ReactNode }) => React.createElement('ToolTimelineIconFrame', { testID: 'tool-timeline-row-icon' }, icon),
}));

vi.mock('@expo/vector-icons', () => ({
    Ionicons: (props: Record<string, unknown>) => {
        ioniconPropsState.push(props);
        return React.createElement('Ionicons', { ...props, testID: `tool-timeline-ionicon:${String(props.name)}` });
    },
}));

vi.mock('@/components/ui/icons/Icon', () => ({
    ICON_SIZE: { xs: 14, sm: 16, md: 20, lg: 24, xl: 29 },
    Icon: (props: Record<string, unknown>) => {
        ioniconPropsState.push(props);
        return React.createElement('Icon', { ...props, testID: `tool-timeline-icon:${String(props.name)}` });
    },
}));

vi.mock('@/components/ui/text/Text', () => ({
    Text: (props: any) => React.createElement('Text', props, props.children),
    TextSelectabilityScope: (props: any) => React.createElement('TextSelectabilityScope', props, props.children),
}));

function flattenRevealStyle(style: unknown): Record<string, unknown> {
    if (Array.isArray(style)) {
        return Object.assign({}, ...style.map((entry) => flattenRevealStyle(entry)));
    }
    if (style && typeof style === 'object') {
        return style as Record<string, unknown>;
    }
    return {};
}

function readRevealOpacity(style: unknown): number | undefined {
    const opacity = flattenRevealStyle(style).opacity;
    if (typeof opacity === 'number') return opacity;
    const animated = opacity as { __getValue?: () => number } | undefined;
    return typeof animated?.__getValue === 'function' ? animated.__getValue() : undefined;
}

describe('ToolTimelineRowHeader', () => {
    function readOpacity(style: unknown): number | undefined {
        const entries = Array.isArray(style) ? style : [style];
        const opacityEntries = entries.filter((entry) => typeof entry === 'object' && entry !== null && typeof (entry as { opacity?: unknown }).opacity === 'number');
        if (opacityEntries.length === 0) {
            return undefined;
        }
        return (opacityEntries[opacityEntries.length - 1] as { opacity: number }).opacity;
    }

    function readStyleNumber(style: unknown, key: string): number | undefined {
        const entries = Array.isArray(style) ? style : [style];
        for (let i = entries.length - 1; i >= 0; i -= 1) {
            const entry = entries[i];
            if (typeof entry !== 'object' || entry === null) continue;
            const value = (entry as Record<string, unknown>)[key];
            if (typeof value === 'number') return value;
        }
        return undefined;
    }

    afterEach(() => {
        standardCleanup();
        ioniconPropsState.length = 0;
    });

    it.each(['Read', 'Edit'])('keeps the %s filename when compact and reveals the whole path when opened', async (normalizedToolName) => {
        const { resolveToolTimelineHeaderText, ToolTimelineRowHeader } = await import('./ToolTimelineRowHeader');
        const path = 'apps/ui/sources/components/settings/SettingsSheet.tsx';
        const props = normalizedToolName === 'Read' ? { title: 'Read File', subtitle: path } : { title: path, subtitle: null };
        const toolForRendering = makeToolCall({ name: normalizedToolName });
        const row = (expanded: boolean) => <ToolTimelineRowHeader
            {...resolveToolTimelineHeaderText({ normalizedToolName, toolForRendering, ...props }, expanded ? 'full' : 'title')}
            density="compact" icon="tool"
        />;
        const screen = await renderScreen(row(false));
        expect(screen.findAllByType('Text').some(node => node.props.children === '/SettingsSheet.tsx')).toBe(true);
        await screen.update(row(true));
        const opened = screen.findAllByType('Text').find(node => node.props.children === path);
        expect(opened).toBeDefined();
        expect(opened!.props.numberOfLines).toBeUndefined();
    });

    it('shows the recorded answer at title detail while a shell row keeps only its title', async () => {
        const { resolveToolTimelineHeaderText, ToolTimelineRowHeader } = await import('./ToolTimelineRowHeader');
        const { resolveToolHeaderTextPresentation } = await import('../../presentation/resolveToolHeaderTextPresentation');
        const questionTool = makeToolCall({
            name: 'AskUserQuestion',
            state: 'completed',
            input: {
                questions: [{ id: 'target', selection: 'single', question: 'Where should it go?',
                    options: [{ id: 'garden', label: 'The garden' }] }],
            },
            permission: { id: 'target-request', status: 'approved', questionAnswer: { answers: { target: ['garden'] } } },
        });
        const command = "/bin/bash -lc 'git status --short'";
        const shellTool = makeToolCall({ name: 'Bash', input: { cmd: command, command } });
        const model = (tool: typeof questionTool) => ({
            ...resolveToolHeaderTextPresentation({ tool, metadata: null }),
            toolForRendering: tool,
        });
        const screen = await renderScreen(<>
            {[questionTool, shellTool].map(tool => <ToolTimelineRowHeader key={tool.name} testID={tool.name}
                {...resolveToolTimelineHeaderText(model(tool), 'title')} density="compact" icon="tool" />)}
        </>);
        const readRowText = (name: string) => screen.findByTestId(name)?.findAllByType('Text')
            .map(node => node.props.children);
        expect(model(shellTool).subtitle).toBe('git status --short');
        expect(readRowText('Bash')).toEqual([model(shellTool).title]);
        expect(readRowText('AskUserQuestion')).toContain('The garden');
    });

    it('emits the tool surface on the real header, icon, title and visible detail leaves', async () => {
        const { ToolTimelineRowHeader } = await import('./ToolTimelineRowHeader');
        const screen = await renderScreen(<ToolTimelineRowHeader density="comfortable" icon="tool" title="Read" subtitle="src/file.ts" />);
        const parts = screen.tree.root.findAll(node => typeof node.type === 'string' && node.props.dataSet?.surface === 'tool-row');
        expect(parts.map(node => node.props.dataSet.part).sort()).toEqual(['detail', 'icon', 'root', 'title']);
        for (const node of parts) expect(node.props.dataSet.state).toBe('default');
    });

    it('shows an open action button with open-outline icon when canOpen is true', async () => {
        const { ToolTimelineRowHeader } = await import('./ToolTimelineRowHeader');
        const callOrder: string[] = [];
        const onOpen = vi.fn(() => {
            callOrder.push('onOpen');
        });

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                testID="tool-timeline-row"
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Title"
                subtitle="Sub"
                statusText="ok"
                onPress={() => {}}
                canOpen={true}
                onOpen={onOpen}
                openActionTestID="tool-timeline-row-open"
            />,
        );

        // Closed, the action is there and labelled; its icon mounts with the row's first reveal.
        expect(screen.findByTestId('tool-timeline-row-open')?.props.accessibilityLabel).toBeTruthy();
        expect(ioniconPropsState.some((i) => i.name === 'arrow-square-out')).toBe(false);
        const { TOOL_TIMELINE_ROW_HOVER_HOST_TEST_ID } = await import('./ToolTimelineRowHeader');
        await act(async () => {
            screen.findByTestId(TOOL_TIMELINE_ROW_HOVER_HOST_TEST_ID)?.props.onPointerEnter?.();
        });
        expect(ioniconPropsState.some((i) => i.name === 'arrow-square-out')).toBe(true);
    });

    it('renders the open action outside the primary row pressable on web', async () => {
        const { ToolTimelineRowHeader } = await import('./ToolTimelineRowHeader');

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                testID="tool-timeline-row"
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Title"
                onPress={() => {}}
                canOpen={true}
                onOpen={() => {}}
                openActionTestID="tool-timeline-row-open"
            />,
        );

        const openButton = screen.findByTestId('tool-timeline-row-open');
        expect(openButton).toBeTruthy();
        expect(openButton!.parent?.type).not.toBe('Pressable');
    });

    it('keeps the tool title fixed while the subtitle yields first in compact widths', async () => {
        const { ToolTimelineRowHeader } = await import('./ToolTimelineRowHeader');

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Turn Diff"
                subtitle="Recap of the changes that occurred during this turn"
                onPress={() => {}}
                canOpen={false}
                onOpen={null}
            />,
        );

        const textNodes = screen.findAllByType('Text');
        const titleNode = textNodes.find((node) => node.props.children === 'Turn Diff');
        const subtitleNode = textNodes.find((node) => node.props.children === 'Recap of the changes that occurred during this turn');

        expect(titleNode).toBeTruthy();
        expect(subtitleNode).toBeTruthy();
        expect(readStyleNumber(titleNode!.props.style, 'flexShrink')).toBe(0);
        expect(readStyleNumber(subtitleNode!.props.style, 'flexShrink')).toBe(1);
        expect(readStyleNumber(subtitleNode!.props.style, 'minWidth')).toBe(0);
    });

    it('stops propagation before invoking the open action button callback', async () => {
        const { ToolTimelineRowHeader } = await import('./ToolTimelineRowHeader');
        const callOrder: string[] = [];
        const onOpen = vi.fn(() => {
            callOrder.push('onOpen');
        });

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Title"
                onPress={() => {}}
                canOpen={true}
                onOpen={onOpen}
                openActionTestID="tool-timeline-row-open"
            />,
        );

        const openButton = screen.findByTestId('tool-timeline-row-open');
        expect(openButton).toBeTruthy();
        if (!openButton) {
            throw new Error('Expected open button to be present');
        }
        const stopPropagation = vi.fn(() => {
            callOrder.push('stopPropagation');
        });

        await act(async () => {
            openButton.props.onPress?.({ stopPropagation });
        });

        expect(stopPropagation).toHaveBeenCalledTimes(1);
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(callOrder).toEqual(['stopPropagation', 'onOpen']);
    });

    it('keeps the open action visually hidden until hover on web', async () => {
        const {
            ToolTimelineRowHeader,
            TOOL_TIMELINE_ROW_HOVER_HOST_TEST_ID,
            TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID,
        } = await import('./ToolTimelineRowHeader');

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Title"
                onPress={() => {}}
                canOpen={true}
                onOpen={() => {}}
                openActionTestID="tool-timeline-row-open"
            />,
        );

        const readSlotOpacity = (testID: string) =>
            readRevealOpacity(screen.findByTestId(testID)?.props.style);

        expect(readSlotOpacity(TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID)).toBe(0);

        // The pointer entering anywhere over the row reveals the action. The slot sits beside the row's
        // pressable, so the host must be the whole header: a pressable-only hover hid the action again the
        // moment the pointer crossed toward it, leaving it reachable by keyboard only.
        await act(async () => {
            screen.findByTestId(TOOL_TIMELINE_ROW_HOVER_HOST_TEST_ID)?.props.onPointerEnter?.();
        });

        expect(readSlotOpacity(TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID)).toBe(1);

        await act(async () => {
            screen.findByTestId(TOOL_TIMELINE_ROW_HOVER_HOST_TEST_ID)?.props.onPointerLeave?.();
        });

        expect(readSlotOpacity(TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID)).toBe(0);
    });

    it('keeps a pinned row pin visible without dragging the open-details icon into view', async () => {
        const {
            ToolTimelineRowHeader,
            TOOL_TIMELINE_ROW_PIN_SLOT_TEST_ID,
            TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID,
        } = await import('./ToolTimelineRowHeader');

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Title"
                onPress={() => {}}
                canOpen={true}
                onOpen={() => {}}
                openActionTestID="tool-timeline-row-open"
                revealAction={React.createElement('Text', { testID: 'tool-timeline-row-pin' }, 'PIN')}
                revealActionSticky
            />,
        );

        expect(readRevealOpacity(screen.findByTestId(TOOL_TIMELINE_ROW_PIN_SLOT_TEST_ID)?.props.style)).toBe(1);
        expect(readRevealOpacity(screen.findByTestId(TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID)?.props.style)).toBe(0);
    });

    it('reserves the reveal footprint so hovering a row cannot shift its layout', async () => {
        const { ToolTimelineRowHeader, TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID } = await import('./ToolTimelineRowHeader');

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Title"
                onPress={() => {}}
                canOpen={true}
                onOpen={() => {}}
                openActionTestID="tool-timeline-row-open"
            />,
        );

        const slot = screen.findByTestId(TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID);
        expect(flattenRevealStyle(slot?.props.style).width).toBe(26);
        expect(flattenRevealStyle(slot?.props.style).pointerEvents).toBe('none');
    });

    it('ends the row in its terminal status, after the reveal slots, so status columns line up across rows', async () => {
        const { ToolTimelineRowHeader, TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID } = await import('./ToolTimelineRowHeader');
        const onPress = vi.fn();

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Title"
                onPress={onPress}
                canOpen={true}
                onOpen={() => {}}
                openActionTestID="tool-timeline-row-open"
                terminalStatus={React.createElement('Text', { testID: 'terminal-status-probe' }, 'Failed')}
            />,
        );

        const order = screen.findAll(() => true);
        const slotIndex = order.indexOf(screen.findByTestId(TOOL_TIMELINE_ROW_REVEAL_SLOT_TEST_ID)!);
        const statusIndex = order.indexOf(screen.findByTestId('terminal-status-probe')!);
        expect(slotIndex).toBeGreaterThan(-1);
        expect(statusIndex).toBeGreaterThan(slotIndex);
        // Pressing the status is still pressing the row.
        await screen.pressByTestIdAsync('tool-timeline-row-status-slot');
        expect(onPress).toHaveBeenCalledTimes(1);
    });

    it('crossfades the left icon to a chevron-down on hover when expandable (web)', async () => {
        const { ToolTimelineRowHeader, TOOL_TIMELINE_ROW_HOVER_HOST_TEST_ID } = await import('./ToolTimelineRowHeader');

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Title"
                onPress={() => {}}
                canOpen={false}
                onOpen={null}
                disclosure={{ behavior: 'hover', state: 'collapsed' }}
                testID="tool-timeline-row"
            />,
        );

        expect(ioniconPropsState.some((i) => i.name === 'caret-down')).toBe(true);

        const getChevronLayerOpacity = () => {
            const chevronIcon = screen.findByTestId('tool-timeline-icon:caret-down');
            expect(chevronIcon).toBeTruthy();
            return readOpacity(chevronIcon!.parent?.parent?.props.style);
        };

        expect(getChevronLayerOpacity()).toBe(0);

        await act(async () => {
            screen.findByTestId(TOOL_TIMELINE_ROW_HOVER_HOST_TEST_ID)?.props.onPointerEnter?.();
        });

        expect(getChevronLayerOpacity()).toBe(1);
    });

    it('shows a persistent chevron-up when expanded by user', async () => {
        const { ToolTimelineRowHeader } = await import('./ToolTimelineRowHeader');

        const screen = await renderScreen(
            <ToolTimelineRowHeader
                density="comfortable"
                icon={React.createElement('Text', null, 'ICON')}
                title="Title"
                onPress={() => {}}
                canOpen={false}
                onOpen={null}
                disclosure={{ behavior: 'persistent', state: 'expanded' }}
            />,
        );

        expect(ioniconPropsState.some((i) => i.name === 'caret-up')).toBe(true);
        expect(ioniconPropsState.some((i) => i.name === 'caret-down')).toBe(false);
    });
});
