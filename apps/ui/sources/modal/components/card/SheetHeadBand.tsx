import * as React from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';

import { retryableLazy } from '@/components/ui/performance/retryableLazy';

// The field painter and the brand scene load with the first flow sheet, not with every dialog.
const SheetHeadBandField = retryableLazy(async () => ({
    default: (await import('./SheetHeadBandField')).SheetHeadBandField,
}));

/** The brand dot band a `question` sheet head lays behind itself; it fills the band area the header gives it. */
export function SheetHeadBand() {
    const [size, setSize] = React.useState<Readonly<{ width: number; height: number }> | null>(null);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const width = Math.round(event.nativeEvent.layout.width);
        const height = Math.round(event.nativeEvent.layout.height);
        setSize(previous => previous && previous.width === width && previous.height === height ? previous : { width, height });
    }, []);
    return (
        <View testID="sheet-head-band" pointerEvents="none" style={StyleSheet.absoluteFill} onLayout={onLayout}>
            {size && size.width > 0 && size.height > 0 ? (
                <React.Suspense fallback={null}><SheetHeadBandField width={size.width} height={size.height} /></React.Suspense>
            ) : null}
        </View>
    );
}
