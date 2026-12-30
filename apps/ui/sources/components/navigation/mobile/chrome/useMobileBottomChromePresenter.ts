import { Platform } from 'react-native';

import { useLocalSetting } from '@/sync/domains/state/storage';
import type { useDeviceType } from '@/utils/platform/responsive';
import { useWindowFoldMetrics } from '@/utils/platform/useWindowFoldMetrics';

import { resolveMobileBottomChromePresenter } from './resolveMobileBottomChromePresenter';
import { systemTabBarAvailable } from './SystemTabBar';

export function useMobileBottomChromePresenter(deviceType: ReturnType<typeof useDeviceType>) {
    const foldMetrics = useWindowFoldMetrics();
    const enabled = useLocalSetting('systemTabBarEnabled');
    return resolveMobileBottomChromePresenter({
        platform: Platform.OS, bridgeAvailable: systemTabBarAvailable,
        verticalBarEdge: foldMetrics?.verticalBarEdge ?? null, enabled, deviceType,
    });
}
