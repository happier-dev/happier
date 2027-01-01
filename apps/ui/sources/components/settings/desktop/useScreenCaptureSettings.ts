import * as React from 'react';

import {
    readNativeCapturePreference,
    subscribeNativeCapturePermissions,
    subscribeNativeCapturePreference,
    readNativeWindowShadowPreference,
    subscribeNativeWindowShadowPreference,
    type NativeCapturePermissions,
    type NativeWindowShadowPreference,
} from '@/desktop/capture/nativeCapture';
import { failedDesktopSettingsRead as failedRead, useDesktopShortcuts, type CaptureSettingsRead } from './useDesktopShortcuts';
export type { CaptureSettingsRead } from './useDesktopShortcuts';

/** Mounted only by the desktop Capture section. Native pushes settle and update each read. */
export function useScreenCaptureSettings() {
    const { supported, shortcuts } = useDesktopShortcuts();
    const [permissions, setPermissions] = React.useState<CaptureSettingsRead<NativeCapturePermissions>>({ status: 'loading' });
    const [folder, setFolder] = React.useState<CaptureSettingsRead<string | null>>({ status: 'loading' });
    const [windowShadow, setWindowShadow] = React.useState<CaptureSettingsRead<NativeWindowShadowPreference>>({ status: 'loading' });

    React.useEffect(() => {
        if (!supported) return;
        let active = true;
        const stops: (() => void)[] = [];
        const retain = (stop: () => void) => { if (active) stops.push(stop); else stop(); };

        void subscribeNativeWindowShadowPreference(value => { if (active) setWindowShadow({ status: 'ready', value }); })
            .then(async stop => {
                retain(stop);
                if (!active) return;
                const value = await readNativeWindowShadowPreference();
                if (active) setWindowShadow({ status: 'ready', value });
            }).catch(error => { if (active) setWindowShadow(failedRead(error)); });

        // This subscription's admission returns the initial permission state: no second read.
        void subscribeNativeCapturePermissions(value => { if (active) setPermissions({ status: 'ready', value }); })
            .then(retain).catch(error => { if (active) setPermissions(failedRead(error)); });
        void subscribeNativeCapturePreference('libraryFolder', value => { if (active) setFolder({ status: 'ready', value }); })
            .then(async stop => {
                retain(stop);
                if (!active) return;
                const value = await readNativeCapturePreference('libraryFolder');
                if (active) setFolder({ status: 'ready', value });
            }).catch(error => { if (active) setFolder(failedRead(error)); });
        return () => { active = false; stops.forEach(stop => stop()); };
    }, [supported]);

    return { supported, shortcuts, permissions, folder, windowShadow };
}
