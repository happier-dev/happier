import type * as React from 'react';

/** Native memory-pressure shedding is iOS/Android only. */
export function NativeMemoryPressureRuntime(): React.ReactElement | null {
    return null;
}
