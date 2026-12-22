import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';

const isTauriDesktopState = vi.hoisted(() => ({ value: true }));
const syncDesktopPetOverlayState = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/utils/platform/tauri', async () => {
    const actual = await vi.importActual<typeof import('@/utils/platform/tauri')>('@/utils/platform/tauri');
    return {
        ...actual,
        isTauriDesktop: () => isTauriDesktopState.value,
    };
});

vi.mock('../bridge/desktopPetOverlayBridge', () => ({
    syncDesktopPetOverlayState,
}));

const idleActivity = {
    state: 'idle',
    reason: 'idle',
    sessionId: null,
    trayItems: [],
} as const;

describe('DesktopPetOverlayRuntime', () => {
    afterEach(() => {
        isTauriDesktopState.value = true;
        syncDesktopPetOverlayState.mockClear();
    });

    it('syncs a disabled policy as hidden even when the source model is visible', async () => {
        const { DesktopPetOverlayRuntime } = await import('./DesktopPetOverlayRuntime');

        await renderScreen(
            <DesktopPetOverlayRuntime
                visible={true}
                expanded={false}
                window={{ width: 192, height: 208 }}
                nativeMouseTrackingEnabled={false}
                activity={idleActivity}
                policy={{
                    enabled: false,
                    visibilityMode: 'alwaysWhenEnabled',
                    alwaysOnTop: true,
                    inputLocked: false,
                    anchor: 'bottomRight',
                }}
            />,
        );

        expect(syncDesktopPetOverlayState).toHaveBeenCalledWith({
            visible: false,
            expanded: false,
            window: { width: 192, height: 208 },
            nativeMouseTrackingEnabled: false,
            activity: idleActivity,
            policy: {
                enabled: false,
                alwaysOnTop: true,
                inputLocked: false,
                anchor: 'bottomRight',
            },
        });
    });

    it('does not sync outside the Tauri desktop shell', async () => {
        isTauriDesktopState.value = false;
        const { DesktopPetOverlayRuntime } = await import('./DesktopPetOverlayRuntime');

        await renderScreen(
            <DesktopPetOverlayRuntime
                visible={true}
                expanded={false}
                window={{ width: 192, height: 208 }}
                nativeMouseTrackingEnabled={false}
                activity={idleActivity}
                policy={{
                    enabled: true,
                    visibilityMode: 'alwaysWhenEnabled',
                    alwaysOnTop: true,
                    inputLocked: false,
                    anchor: 'bottomRight',
                }}
            />,
        );

        expect(syncDesktopPetOverlayState).not.toHaveBeenCalled();
    });

    it('serializes and coalesces rapid sync updates so older payloads never overwrite newer ones', async () => {
        let resolveFirst!: () => void;
        syncDesktopPetOverlayState
            .mockImplementationOnce(
                () =>
                    new Promise<void>((resolve) => {
                        resolveFirst = resolve;
                    }),
            )
            .mockResolvedValueOnce(undefined);

        const { DesktopPetOverlayRuntime } = await import('./DesktopPetOverlayRuntime');
        const basePolicy = {
            enabled: true,
            visibilityMode: 'alwaysWhenEnabled' as const,
            alwaysOnTop: true,
            inputLocked: false,
            anchor: 'bottomRight' as const,
        };

        const screen = await renderScreen(
            <DesktopPetOverlayRuntime
                visible={true}
                expanded={false}
                window={{ width: 192, height: 208 }}
                nativeMouseTrackingEnabled={false}
                activity={idleActivity}
                policy={basePolicy}
            />,
        );

        expect(syncDesktopPetOverlayState).toHaveBeenCalledTimes(1);
        expect(syncDesktopPetOverlayState).toHaveBeenLastCalledWith(
            expect.objectContaining({ visible: true, expanded: false }),
        );

        // Two updates arrive while the first async invoke is still in flight.
        await screen.update(
            <DesktopPetOverlayRuntime
                visible={true}
                expanded={true}
                window={{ width: 192, height: 208 }}
                nativeMouseTrackingEnabled={false}
                activity={idleActivity}
                policy={basePolicy}
            />,
        );
        await screen.update(
            <DesktopPetOverlayRuntime
                visible={false}
                expanded={false}
                window={{ width: 192, height: 208 }}
                nativeMouseTrackingEnabled={false}
                activity={idleActivity}
                policy={basePolicy}
            />,
        );

        // Neither update dispatches concurrently with the first in-flight sync.
        expect(syncDesktopPetOverlayState).toHaveBeenCalledTimes(1);

        resolveFirst();
        await vi.waitFor(() => {
            expect(syncDesktopPetOverlayState).toHaveBeenCalledTimes(2);
        });

        // Intermediate expanded=true was coalesced; final visible=false runs strictly after visible=true.
        expect(syncDesktopPetOverlayState).toHaveBeenLastCalledWith(
            expect.objectContaining({ visible: false, expanded: false }),
        );
        await screen.unmount();
    });
});
