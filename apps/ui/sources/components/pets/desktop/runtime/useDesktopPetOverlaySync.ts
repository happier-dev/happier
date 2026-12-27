import * as React from 'react';

import { isTauriDesktop } from '@/utils/platform/tauri';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
    syncDesktopPetOverlayState,
    type DesktopPetOverlaySyncPayload,
} from '../bridge/desktopPetOverlayBridge';
import type { DesktopPetOverlayPolicy } from '../policy/resolveDesktopPetOverlayPolicy';
import type { PetCompanionActivityModel } from '@/components/pets/activity';

export type DesktopPetOverlaySyncWindow = Readonly<{
    width: number;
    height: number;
}>;

export type DesktopPetOverlaySyncInput = Readonly<{
    visible: boolean;
    expanded: boolean;
    window: DesktopPetOverlaySyncWindow;
    nativeMouseTrackingEnabled: boolean;
    activity: PetCompanionActivityModel;
    policy: DesktopPetOverlayPolicy;
}>;

export function useDesktopPetOverlaySync(input: DesktopPetOverlaySyncInput): void {
    const inFlightRef = React.useRef(false);
    const pendingPayloadRef = React.useRef<DesktopPetOverlaySyncPayload | null>(null);
    const disposedRef = React.useRef(false);

    React.useEffect(() => {
        disposedRef.current = false;
        return () => {
            disposedRef.current = true;
            pendingPayloadRef.current = null;
        };
    }, []);

    React.useEffect(() => {
        if (!isTauriDesktop()) {
            return;
        }

        pendingPayloadRef.current = {
            visible: input.visible && input.policy.enabled,
            expanded: input.expanded,
            window: input.window,
            nativeMouseTrackingEnabled: input.nativeMouseTrackingEnabled,
            activity: input.activity,
            policy: {
                enabled: input.policy.enabled,
                alwaysOnTop: input.policy.alwaysOnTop,
                inputLocked: input.policy.inputLocked,
                anchor: input.policy.anchor,
            },
        };

        if (inFlightRef.current) {
            return;
        }

        const drain = async (): Promise<void> => {
            inFlightRef.current = true;
            try {
                while (!disposedRef.current && pendingPayloadRef.current) {
                    const next = pendingPayloadRef.current;
                    pendingPayloadRef.current = null;
                    await syncDesktopPetOverlayState(next);
                }
            } finally {
                inFlightRef.current = false;
                if (!disposedRef.current && pendingPayloadRef.current) {
                    fireAndForget(drain(), {
                        tag: 'DesktopPetOverlayRuntime.sync',
                    });
                }
            }
        };

        fireAndForget(drain(), {
            tag: 'DesktopPetOverlayRuntime.sync',
        });
    }, [
        input.expanded,
        input.activity,
        input.nativeMouseTrackingEnabled,
        input.policy.alwaysOnTop,
        input.policy.anchor,
        input.policy.enabled,
        input.policy.inputLocked,
        input.visible,
        input.window.height,
        input.window.width,
    ]);
}
