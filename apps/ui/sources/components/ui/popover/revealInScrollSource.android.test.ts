import { expect, it, vi } from 'vitest';

// Android's platform renderer is the system boundary.
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' });
});

const { revealInScrollSource } = await import('./revealInScrollSource');

it('scrolls a phone page to a setting measured inside the content view', () => {
    const content = { native: 'content' };
    const scrollTo = vi.fn();
    // The native renderer measures only against a host node; it refuses the numeric handle and the scroll view.
    const host = {
        measureLayout: (relativeTo: unknown, onSuccess: (x: number, y: number) => void, onFail: () => void) => {
            if (relativeTo === content) onSuccess(0, 900); else onFail();
        },
    };
    const scroll = { scrollTo, getInnerViewNode: () => 42, getInnerViewRef: () => content };
    revealInScrollSource(host, { current: scroll } as never, { reducedMotion: true });
    expect(scrollTo).toHaveBeenCalledWith({ y: 780, animated: false });
});

it('lands on a setting before announcing it even when motion is enabled', () => {
    let position = 0;
    const scroll = {
        scrollTo: ({ y, animated }: { y: number; animated: boolean }) => {
            if (!animated) position = y;
        },
    };
    const host = { measureLayout: (_relativeTo: unknown, measure: (x: number, y: number) => void) => measure(0, 900) };
    const announcedAt: number[] = [];

    revealInScrollSource(host, { current: scroll } as never, {
        reducedMotion: false,
        onRevealed: () => { announcedAt.push(position); },
    });

    expect(announcedAt).toEqual([780]);
});
