import * as React from 'react';
import { Platform } from 'react-native';

import { installDefaultNativeMemoryPressureShedders } from '@/sync/runtime/memoryPressureCoordinator';

/**
 * Native-only runtime owner that binds default proven-refreshable cache shedding to
 * React Native `memoryWarning` and `AppState` `background` transitions.
 */
export const NativeMemoryPressureRuntime = React.memo(function NativeMemoryPressureRuntime(): null {
    React.useEffect(() => {
        if (Platform.OS === 'web') return;
        return installDefaultNativeMemoryPressureShedders();
    }, []);
    return null;
});
