import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnUI, useAnimatedStyle, useSharedValue } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconAction } from '@/components/ui/buttons/IconAction';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import type { MermaidDiagramSize } from './mermaidDiagramSize';

export type MermaidViewerDiagram = Readonly<{
    size: MermaidDiagramSize | null;
    content: React.ReactNode;
}>;

const EMPTY_SIZE = { width: 0, height: 0 };
const FIT = { scale: 1, x: 0, y: 0 };
const ZOOM_STEP = Math.SQRT2;

function constrainOffset(offset: number, content: number, viewport: number): number {
    'worklet';
    const edge = Math.max(0, (content - viewport) / 2);
    return Math.max(-edge, Math.min(edge, offset));
}

export function MermaidViewerModal({ diagram }: Readonly<{ diagram: MermaidViewerDiagram }>) {
    const { theme } = useUnistyles();
    const [viewport, setViewport] = React.useState<MermaidDiagramSize>(EMPTY_SIZE);
    const onLayout = React.useCallback(({ nativeEvent: { layout: { width, height } } }: LayoutChangeEvent) => {
        setViewport(previous => previous.width === width && previous.height === height ? previous : { width, height });
    }, []);

    const { width, height } = viewport;
    const intrinsic = diagram.size ?? viewport;
    const ready = width > 0 && height > 0;
    const fitScale = ready ? Math.min(1, width / intrinsic.width, height / intrinsic.height) : 1;
    const fittedWidth = intrinsic.width * fitScale;
    const fittedHeight = intrinsic.height * fitScale;
    // Reach intrinsic size for large diagrams and allow a close-up of diagrams that already fit.
    const maxScale = Math.max(1 / fitScale, 4);
    const zoom = useSharedValue(FIT);
    const pinchStart = useSharedValue({ ...FIT, focalX: 0, focalY: 0 });
    const pinching = useSharedValue(false);

    const setZoom = React.useCallback((nextScale: number, x: number, y: number) => {
        'worklet';
        const scale = Math.max(1, Math.min(maxScale, nextScale));
        zoom.value = {
            scale,
            x: constrainOffset(x, fittedWidth * scale, width),
            y: constrainOffset(y, fittedHeight * scale, height),
        };
    }, [fittedHeight, fittedWidth, height, maxScale, width, zoom]);

    const scaleFrom = React.useCallback((factor: number) => {
        'worklet';
        const current = zoom.value;
        const scale = Math.max(1, Math.min(maxScale, current.scale * factor));
        const ratio = scale / current.scale;
        setZoom(scale, current.x * ratio, current.y * ratio);
    }, [maxScale, setZoom, zoom]);

    React.useEffect(() => {
        runOnUI(scaleFrom)(1);
    }, [scaleFrom]);

    const gesture = React.useMemo(() => Gesture.Simultaneous(
        Gesture.Pinch().enabled(ready)
            .onStart(({ focalX, focalY }) => {
                pinching.value = true;
                pinchStart.value = { ...zoom.value, focalX: focalX - width / 2, focalY: focalY - height / 2 };
            })
            .onUpdate(({ scale: factor, focalX, focalY }) => {
                const start = pinchStart.value;
                const scale = Math.max(1, Math.min(maxScale, start.scale * factor));
                const ratio = scale / start.scale;
                setZoom(
                    scale,
                    focalX - width / 2 - (start.focalX - start.x) * ratio,
                    focalY - height / 2 - (start.focalY - start.y) * ratio,
                );
            })
            .onFinalize(() => { pinching.value = false; }),
        Gesture.Pan().enabled(ready).maxPointers(1)
            .onChange(({ changeX, changeY }) => {
                if (pinching.value) return;
                const current = zoom.value;
                setZoom(current.scale, current.x + changeX, current.y + changeY);
            }),
    ), [height, maxScale, pinchStart, pinching, ready, setZoom, width, zoom]);

    const transform = useAnimatedStyle(() => {
        const { x, y, scale } = zoom.value;
        return { transform: [{ translateX: x }, { translateY: y }, { scale }] };
    });

    return (
        <View style={styles.container}>
            <GestureDetector gesture={gesture}>
                <View testID="mermaid-viewer-viewport" collapsable={false} onLayout={onLayout} style={styles.viewport}>
                    <Animated.View
                        testID="mermaid-viewer-diagram"
                        pointerEvents="none"
                        style={[{ width: fittedWidth, height: fittedHeight }, transform]}
                    >
                        {diagram.content}
                    </Animated.View>
                </View>
            </GestureDetector>
            <View style={styles.controls}>
                <IconAction testID="mermaid-zoom-out" accessibilityLabel={t('markdown.mermaidViewer.zoomOut')} disabled={!ready}
                    onPress={() => runOnUI(scaleFrom)(1 / ZOOM_STEP)}>
                    <Icon name="minus" size={18} color={theme.colors.text.primary} />
                </IconAction>
                <IconAction testID="mermaid-fit" accessibilityLabel={t('markdown.mermaidViewer.fit')} disabled={!ready}
                    onPress={() => runOnUI(setZoom)(1, 0, 0)}>
                    <Icon name="arrows-in" size={18} color={theme.colors.text.primary} />
                </IconAction>
                <IconAction testID="mermaid-zoom-in" accessibilityLabel={t('markdown.mermaidViewer.zoomIn')} disabled={!ready}
                    onPress={() => runOnUI(scaleFrom)(ZOOM_STEP)}>
                    <Icon name="plus" size={18} color={theme.colors.text.primary} />
                </IconAction>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface.elevated },
    viewport: {
        flex: 1,
        minHeight: 0,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
    },
    controls: {
        flexDirection: 'row',
        justifyContent: 'center',
        columnGap: 8,
        padding: 8,
        backgroundColor: theme.colors.surface.base,
    },
}));
