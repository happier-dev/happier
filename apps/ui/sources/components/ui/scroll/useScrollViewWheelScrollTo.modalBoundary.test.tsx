import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installModalComponentCommonModuleMocks } from '@/modal/components/modalComponentTestHelpers';

installModalComponentCommonModuleMocks();

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type WheelScrollHandlers = Readonly<{
    onScroll: (event: any) => void;
    onWheel: (event: any) => void;
}>;

describe('useScrollViewWheelScrollTo (modal boundary)', () => {
    it('does not translate wheel deltas when rendered outside a modal boundary by default', async () => {
        const { useScrollViewWheelScrollTo } = await import('./useScrollViewWheelScrollTo');

        const scrollTo = vi.fn();
        const preventDefault = vi.fn();
        const stopPropagation = vi.fn();

        function Capture(props: { handlers: WheelScrollHandlers }) {
            return React.createElement('Capture', props);
        }

        function Harness() {
            const scrollRef = React.useRef<{ scrollTo: typeof scrollTo } | null>({ scrollTo });
            const handlers = useScrollViewWheelScrollTo(scrollRef);
            return <Capture handlers={handlers} />;
        }

        const screen = await renderScreen(<Harness />);
        const resolvedHandlers = screen.findByType('Capture' as any).props.handlers as WheelScrollHandlers;

        resolvedHandlers.onScroll({ nativeEvent: { contentOffset: { y: 40 } } });
        resolvedHandlers.onWheel({ deltaY: 80, cancelable: true, preventDefault, stopPropagation });

        expect(preventDefault).not.toHaveBeenCalled();
        expect(stopPropagation).not.toHaveBeenCalled();
        expect(scrollTo).not.toHaveBeenCalled();
    });

    it('moves immediately in reverse from the actual scroll boundary before a scroll event arrives', async () => {
        const { useScrollViewWheelScrollTo } = await import('./useScrollViewWheelScrollTo');
        const node = { scrollTop: 40 };
        const scrollTo = ({ y }: { y: number }) => { node.scrollTop = Math.min(100, y); };
        function Harness() {
            const scrollRef = React.useRef({ scrollTo, getScrollableNode: () => node });
            const { onWheel } = useScrollViewWheelScrollTo(scrollRef, { enabled: true });
            return React.createElement('div', { onWheel, 'data-testid': 'wheel-region' });
        }
        const screen = await renderScreen(<Harness />);
        const wheel = screen.findByTestId('wheel-region')!.props.onWheel;
        wheel({ deltaY: 400 });
        expect(node.scrollTop).toBe(100);
        wheel({ deltaY: -30 });
        expect(node.scrollTop).toBe(70);
    });

    it('translates wheel deltas when rendered inside BaseModal', async () => {
        const { ModalBoundaryProvider } = await import('@/modal/context/ModalBoundaryContext');
        const { useScrollViewWheelScrollTo } = await import('./useScrollViewWheelScrollTo');

        const scrollTo = vi.fn();
        const preventDefault = vi.fn();
        const stopPropagation = vi.fn();

        function Capture(props: { handlers: WheelScrollHandlers }) {
            return React.createElement('Capture', props);
        }

        function Harness() {
            const scrollRef = React.useRef<{ scrollTo: typeof scrollTo } | null>({ scrollTo });
            const handlers = useScrollViewWheelScrollTo(scrollRef);
            return <Capture handlers={handlers} />;
        }

        const screen = await renderScreen(
            <ModalBoundaryProvider>
                <Harness />
            </ModalBoundaryProvider>,
        );
        const resolvedHandlers = screen.findByType('Capture' as any).props.handlers as WheelScrollHandlers;

        resolvedHandlers.onScroll({ nativeEvent: { contentOffset: { y: 40 } } });
        resolvedHandlers.onWheel({ deltaY: 80, cancelable: true, preventDefault, stopPropagation });
        resolvedHandlers.onWheel({ deltaY: 80, cancelable: true, preventDefault, stopPropagation });

        expect(preventDefault).toHaveBeenCalledTimes(2);
        expect(stopPropagation).toHaveBeenCalledTimes(2);
        expect(scrollTo).toHaveBeenNthCalledWith(1, { y: 120, animated: false });
        expect(scrollTo).toHaveBeenNthCalledWith(2, { y: 200, animated: false });
    });
});
