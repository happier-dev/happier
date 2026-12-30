import { Platform } from 'react-native';

import { useSetting } from '@/sync/store/settingsReadHooks';

import { isPierreDiffKillSwitchEnabled, supportsPierreRuntime } from './pierreRuntimeSupport.web';

/** Whether this client can use the configured Pierre diff renderer. */
export function usePierreAllowed(): boolean {
    const rendererMode = useSetting('filesDiffRendererMode');
    return Platform.OS === 'web'
        && rendererMode === 'pierre'
        && isPierreDiffKillSwitchEnabled()
        && supportsPierreRuntime();
}
