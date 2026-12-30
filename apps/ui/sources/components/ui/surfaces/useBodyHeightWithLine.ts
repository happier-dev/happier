import * as React from 'react';
import type { LayoutChangeEvent } from 'react-native';

/**
 * A host line that stands beside a body which reports its own height. The room asked for is both together, so a frame
 * sized to the body never cuts the line or the body's foot. `showsLine` false gives the line's room back.
 */
export function useBodyHeightWithLine(publish: ((height: number) => void) | undefined, showsLine: boolean) {
    const bodyHeight = React.useRef<number | null>(null);
    const lineHeight = React.useRef(0);
    const reportBodyHeight = React.useCallback((height: number) => {
        bodyHeight.current = height;
        publish?.(height + lineHeight.current);
    }, [publish]);
    const setLineHeight = React.useCallback((height: number) => {
        if (lineHeight.current === height) return;
        lineHeight.current = height;
        if (bodyHeight.current !== null) publish?.(bodyHeight.current + height);
    }, [publish]);
    React.useEffect(() => { if (!showsLine) setLineHeight(0); }, [showsLine, setLineHeight]);
    const onLineLayout = React.useCallback((event: LayoutChangeEvent) => setLineHeight(event.nativeEvent.layout.height), [setLineHeight]);
    return { reportBodyHeight, onLineLayout };
}
