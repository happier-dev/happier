import * as React from 'react';
import { act } from 'react-test-renderer';

import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('@/components/ui/popover', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/ui/popover')>()),
    Popover: (props: Record<string, unknown> & { children?: ((args: { maxHeight: number; maxWidth: number }) => React.ReactNode) | React.ReactNode; open?: boolean }) =>
        React.createElement(
            'Popover',
            props,
            props.open && typeof props.children === 'function'
                ? props.children({ maxHeight: 480, maxWidth: 420 })
                : null,
        ),
}));

describe('WorkspaceScmBranchPopover', () => {
    it('renders the results list inside a scroll view and does not rely on close-on-anchor press', async () => {
        const { WorkspaceScmBranchPopover } = await import('./WorkspaceScmBranchPopover');

        const screen = await renderScreen(
            <WorkspaceScmBranchPopover
                open
                onOpenChange={vi.fn()}
                currentBranch="main"
                branchItems={Array.from({ length: 20 }, (_, index) => ({
                    id: `branch:feature-${index}`,
                    title: `feature-${index}`,
                }))}
                worktreeItems={[]}
                onSelectItem={vi.fn()}
            />,
        );

        const popover = screen.tree.findByType('Popover' as never);
        expect(popover.props.closeOnAnchorPress).not.toBe(true);

        const scrollView = screen.tree.findByProps({ testID: 'workspace-scm-branch-popover-scroll' } as never);
        expect(scrollView).toBeTruthy();
    });

    it('offers creation beside partial matches and excludes an exact local branch', async () => {
        const { WorkspaceScmBranchPopover } = await import('./WorkspaceScmBranchPopover');
        const onCreateBranch = vi.fn();
        const onSelectItem = vi.fn();

        const screen = await renderScreen(
            <WorkspaceScmBranchPopover
                open
                onOpenChange={vi.fn()}
                currentBranch="main"
                branchItems={[
                    { id: 'branch:feature-two', title: 'feature-two', category: 'sessionGitBranches.category.branches' },
                    { id: 'branch:origin/feature', title: 'origin/feature', category: 'sessionGitBranches.category.remote' },
                ]}
                worktreeItems={[]}
                onSelectItem={onSelectItem}
                onCreateBranch={onCreateBranch}
            />,
        );

        const search = screen.findHostByTestId('workspace-scm-branch-popover-search')!;
        act(() => {
            search.props.onChangeText('feature');
        });

        const createRow = screen.tree.findByProps({ testID: 'dropdown-option-__create__' } as never);
        act(() => {
            createRow.props.onPress();
        });

        expect(onCreateBranch).toHaveBeenCalledWith('feature');
        act(() => {
            search.props.onChangeText('feature-two');
        });
        expect(screen.findByTestId('dropdown-option-__create__')).toBeNull();
        act(() => {
            search.props.onChangeText('origin/feature');
        });
        expect(screen.findByTestId('dropdown-option-__create__')).toBeTruthy();
        expect(onSelectItem).not.toHaveBeenCalled();
    });
    it('keeps the user’s scroll when a branch is hovered and brings the keyboard choice into view', async () => {
        const { WorkspaceScmBranchPopover } = await import('./WorkspaceScmBranchPopover');
        const scrollTo = vi.fn();
        const box = (top: number, height: number) => ({
            offsetTop: top, offsetHeight: height, parentElement: null, hasAttribute: () => false, getAttribute: () => null,
            querySelectorAll: () => [], getBoundingClientRect: () => ({ left: 0, top, width: 320, height }),
        });
        const branchItems = Array.from({ length: 300 }, (_, index) => ({ id: `branch:feature-${index}`, title: `feature-${index}` }));
        const screen = await renderScreen(
            <WorkspaceScmBranchPopover open onOpenChange={vi.fn()} currentBranch="feature-0" branchItems={branchItems} worktreeItems={[]} onSelectItem={vi.fn()} />,
            { createNodeMock: (node) => {
                if (node.props?.testID === 'workspace-scm-branch-popover-scroll') return { scrollTo, getInnerViewNode: () => box(0, 300 * 36) };
                const row = /^dropdown-option-branch_feature-(\d+):scroll-frame$/.exec(String(node.props?.testID ?? ''));
                return row ? box(Number(row[1]) * 36, 36) : null;
            } },
        );
        const scroller = screen.tree.findByProps({ testID: 'workspace-scm-branch-popover-scroll' } as never);
        await act(async () => {
            scroller.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 320, height: 360 } } });
            scroller.props.onContentSizeChange(320, 300 * 36);
        });
        scrollTo.mockClear(); // Opening reveals the current branch; what follows is the person's own scroll.
        const hovered = screen.findByTestId('dropdown-option-branch_feature-1:scroll-frame')!;
        await act(async () => {
            hovered.props.onLayout({ nativeEvent: { layout: { y: 36, height: 36 } } });
            scroller.props.onScroll({ nativeEvent: {
                contentOffset: { y: 50 }, layoutMeasurement: { height: 360 }, contentSize: { height: 300 * 36 },
            } });
        });
        await act(async () => { hovered.props.onPointerEnter({ pointerType: 'mouse' }); });
        expect(scrollTo, 'hovering the partly visible branch must not scroll the list').not.toHaveBeenCalled();

        const search = screen.findHostByTestId('workspace-scm-branch-popover-search')!;
        await act(async () => { search.props.onKeyPress({ nativeEvent: { key: 'End' } }); });
        // The last branch is mounted wherever the window is; once it reports where it sits, the list scrolls to it.
        const last = screen.tree.findByProps({ testID: 'dropdown-option-branch_feature-299:scroll-frame' } as never);
        await act(async () => { last.props.onLayout({ nativeEvent: { layout: { y: 299 * 36, height: 36 } } }); });
        expect(scrollTo).toHaveBeenCalledWith({ y: 300 * 36 - 360, animated: true });
    });
});
