import * as SplashScreen from 'expo-splash-screen';

import { syncPerformanceTelemetry } from '@/sync/runtime/syncPerformanceTelemetry';

export async function hideAppSplash(): Promise<void> {
    await SplashScreen.hideAsync();
    syncPerformanceTelemetry.recordAppPhase('splash-hidden');
}
