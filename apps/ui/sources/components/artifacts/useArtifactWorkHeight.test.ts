import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { SessionCockpitBottomChromeProvider } from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';
import { artifactFrameHeight, useArtifactFrame } from './useArtifactWorkHeight';

const { viewport } = vi.hoisted(() => ({ viewport: { width: 844, height: 844, scale: 1, fontScale: 1 } }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Dimensions: { get: () => ({ ...viewport }) } });
});

it('ends a hosted page inside the window, above the phone bar, and never makes it too small to use', () => {
    const phone = { most: 543, windowHeight: 844, covered: 90 };
    expect(275 + artifactFrameHeight({ ...phone, top: 275 })).toBeLessThan(844 - 90);
    expect(artifactFrameHeight({ ...phone, top: 60 })).toBe(543);
    expect(artifactFrameHeight({ ...phone, top: 700 })).toBe(320);
    expect(artifactFrameHeight({ ...phone, top: null })).toBe(543);
    const wide = { most: 675, windowHeight: 900, covered: 0 };
    expect(239 + artifactFrameHeight({ ...wide, top: 239 })).toBeLessThan(900);
    expect(artifactFrameHeight({ ...wide, top: 197 })).toBe(675);
    expect(artifactFrameHeight({ ...wide, top: 800 })).toBe(320);
});

it('measures where a hosted page stands again when the window turns, and not when it is scrolled', async () => {
    const wrapper = ({ children }: React.PropsWithChildren) => React.createElement(SessionCockpitBottomChromeProvider, { value: { bar: 69, floating: 0 } }, children);
    const frame = await renderHook(() => useArtifactFrame(564), { wrapper });
    const standsAt = async (y: number) => {
        Object.assign(frame.getCurrent().ref, { current: { isConnected: true, getBoundingClientRect: () => ({ left: 20, top: y, width: 350, height: 500 }) } });
        await act(async () => { frame.getCurrent().onLayout(); });
        return frame.getCurrent().height;
    };
    expect(await standsAt(237)).toBe(844 - 69 - 12 - 237);
    expect(await standsAt(40)).toBe(844 - 69 - 12 - 237);

    viewport.width = 390;
    await frame.rerender();
    expect(await standsAt(273)).toBe(844 - 69 - 12 - 273);
});
