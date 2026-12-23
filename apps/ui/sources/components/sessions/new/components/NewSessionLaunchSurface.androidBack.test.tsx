import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { act } from 'react-test-renderer';
import { activeTemporaryLaunch } from './activeTemporaryLaunchFixture';
import type { NewSessionTemporaryComputerLaunch } from './NewSessionLaunchSurface';

type HardwareBackHandler = () => boolean | null | undefined;

const nativeBack = vi.hoisted(() => {
    let handlers: HardwareBackHandler[] = [];
    return {
        addEventListener: vi.fn((_eventName: string, handler: HardwareBackHandler) => {
            handlers = [...handlers, handler];
            return {
                remove: () => { handlers = handlers.filter((candidate) => candidate !== handler); },
            };
        }),
        emit() {
            for (const handler of [...handlers].reverse()) {
                if (handler()) return true;
            }
            return false;
        },
        reset() {
            handlers = [];
            this.addEventListener.mockClear();
        },
    };
});

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' }, {
        View: 'View',
        BackHandler: nativeBack,
    });
});

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

async function surface(launch?: NewSessionTemporaryComputerLaunch): Promise<React.ReactElement> {
    const { NewSessionLaunchSurface } = await import('./NewSessionLaunchSurface');
    return (
        <NewSessionLaunchSurface temporaryComputerLaunch={launch}>
            {React.createElement('View', { testID: 'authoring-tree' })}
        </NewSessionLaunchSurface>
    );
}

describe('NewSessionLaunchSurface native Back and accessibility', () => {
    beforeEach(() => { nativeBack.reset(); });
    afterEach(() => { nativeBack.reset(); });

    it('routes native Back to the launch owner only while an attempt owns the screen', async () => {
        const onLeave = vi.fn();
        const { launch } = activeTemporaryLaunch(onLeave);

        const ordinary = await renderScreen(await surface());
        await flushHookEffects({ cycles: 2, turns: 2 });
        expect(nativeBack.emit()).toBe(false);
        await ordinary.unmount();

        const screen = await renderScreen(await surface(launch));
        await vi.waitFor(() => expect(screen.findByTestId('temporary-computer-launch-surface')).not.toBeNull());

        await act(async () => { expect(nativeBack.emit()).toBe(true); });
        expect(onLeave).toHaveBeenCalledTimes(1);

        // Back never unmounts the retained draft; only the launch owner decides.
        expect(screen.findByTestId('authoring-tree')).not.toBeNull();
        await screen.unmount();
    });

    it('hides the retained authoring tree from native accessibility and labels the launch dialog', async () => {
        const screen = await renderScreen(await surface(activeTemporaryLaunch().launch));
        await vi.waitFor(() => expect(screen.findByTestId('temporary-computer-launch-surface')).not.toBeNull());

        const authoring = screen.findByTestId('new-session-launch-authoring');
        expect(authoring?.props.accessibilityElementsHidden).toBe(true);
        expect(authoring?.props.importantForAccessibility).toBe('no-hide-descendants');
        expect(authoring?.props.pointerEvents).toBe('none');
        // Web-only DOM attributes must not leak into the native tree.
        expect(authoring?.props.inert).toBeUndefined();
        expect(authoring?.props['aria-hidden']).toBeUndefined();

        const overlay = screen.findByTestId('new-session-launch-overlay');
        expect(overlay?.props.accessibilityViewIsModal).toBe(true);
        expect(overlay?.props.accessibilityLabel).toBe('newSession.temporaryComputer.title');
        expect(overlay?.props.role).toBeUndefined();

        await screen.unmount();
    });
});
