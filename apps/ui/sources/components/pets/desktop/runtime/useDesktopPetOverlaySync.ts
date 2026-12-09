import * as React from 'react';

import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { syncDesktopPetOverlayState, type DesktopPetOverlaySyncPayload } from '../bridge/desktopPetOverlayBridge';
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
    const latestInput = React.useRef(input);
    latestInput.current = input;
    const lastPublishedRef = React.useRef<DesktopPetOverlaySyncPayload | undefined>(undefined);
    React.useEffect(() => () => {
        lastPublishedRef.current = undefined;
        fireAndForget(syncDesktopPetOverlayState({
            ...latestInput.current,
            visible: false,
            expanded: false,
            nativeMouseTrackingEnabled: false,
        }), { tag: 'DesktopPetOverlayRuntime.hideOnUnmount' });
    }, []);
    React.useEffect(() => {
        const nextPayload: DesktopPetOverlaySyncPayload = {
            visible: input.visible && input.policy.enabled,
            expanded: input.expanded,
            window: {
                width: input.window.width,
                height: input.window.height,
            },
            nativeMouseTrackingEnabled: input.nativeMouseTrackingEnabled,
            activity: input.activity,
            policy: {
                enabled: input.policy.enabled,
                alwaysOnTop: input.policy.alwaysOnTop,
                inputLocked: input.policy.inputLocked,
                anchor: input.policy.anchor,
            },
        };
        const retained = retainDeep(lastPublishedRef.current, nextPayload);
        if (retained === lastPublishedRef.current) return;
        lastPublishedRef.current = retained;
        fireAndForget(syncDesktopPetOverlayState(retained), {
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
