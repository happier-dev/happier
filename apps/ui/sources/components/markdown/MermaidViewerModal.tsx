import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';
import { StyleSheet } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useWheelZoom } from '@/components/ui/media/zoom/useWheelZoom';
import { useZoomableViewport } from '@/components/ui/media/zoom/useZoomableViewport';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal';
import { ModalCloseButton } from '@/modal/components/card/ModalCloseButton';
import { t } from '@/text';

import type { MermaidDiagramSize } from './mermaidDiagramSize';

export type MermaidViewerDiagram = Readonly<{
    size: MermaidDiagramSize | null;
    content: React.ReactNode;
}>;

const EMPTY_SIZE = { width: 0, height: 0 };

export function MermaidViewerModal({ diagram, onClose }: CustomModalInjectedProps & Readonly<{ diagram: MermaidViewerDiagram }>) {
    const insets = useChromeSafeAreaInsets();
    const [viewport, setViewport] = React.useState<MermaidDiagramSize>(EMPTY_SIZE);
    const viewportRef = React.useRef<View>(null);
    const onLayout = React.useCallback(({ nativeEvent: { layout: { width, height } } }: LayoutChangeEvent) => {
        setViewport(previous => previous.width === width && previous.height === height ? previous : { width, height });
    }, []);

    const ready = viewport.width > 0 && viewport.height > 0;
    const zoom = useZoomableViewport({
        imageSize: ready ? diagram.size ?? viewport : EMPTY_SIZE,
        viewportSize: viewport,
        // Mermaid viewBox units are vector coordinates, independent of display density.
        devicePixelRatio: 1,
    });
    useWheelZoom(viewportRef, zoom.wheelHandlers);

    return (
        <View style={[styles.stage, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
            <View style={styles.header}>
                <Text variant="label" emphasis="semiBold" accessibilityRole="header">{t('markdown.mermaidViewer.title')}</Text>
                <ModalCloseButton testID="mermaid-viewer-close" onPress={onClose} />
            </View>
            <GestureDetector gesture={zoom.gesture}>
                <View ref={viewportRef} testID="mermaid-viewer-viewport" collapsable={false} onLayout={onLayout} style={styles.viewport}>
                    {ready ? (
                        <Animated.View testID="mermaid-viewer-diagram" pointerEvents="none" style={zoom.contentStyle}>
                            {diagram.content}
                        </Animated.View>
                    ) : null}
                </View>
            </GestureDetector>
            <View style={styles.controls}>
                <IconButton
                    testID="mermaid-zoom-out"
                    iconName="minus"
                    accessibilityLabel={t('files.viewer.zoomOut')}
                    tooltip={t('files.viewer.zoomOut')}
                    disabled={!ready}
                    onPress={zoom.zoomOut}
                />
                <IconButton
                    testID="mermaid-fit"
                    iconName="arrows-in"
                    accessibilityLabel={t('files.viewer.fit')}
                    tooltip={t('files.viewer.fit')}
                    disabled={!ready}
                    onPress={zoom.fit}
                />
                <IconButton
                    testID="mermaid-zoom-in"
                    iconName="plus"
                    accessibilityLabel={t('files.viewer.zoomIn')}
                    tooltip={t('files.viewer.zoomIn')}
                    disabled={!ready}
                    onPress={zoom.zoomIn}
                />
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    stage: { flex: 1, backgroundColor: theme.colors.surface.base },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        minHeight: theme.space.s48,
        paddingHorizontal: theme.space.s16,
        paddingVertical: theme.space.s8,
    },
    viewport: {
        flex: 1,
        minHeight: 0,
        overflow: 'hidden',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.surface.inset,
    },
    controls: {
        flexDirection: 'row',
        justifyContent: 'center',
        columnGap: theme.space.s12,
        padding: theme.space.s8,
    },
}));
