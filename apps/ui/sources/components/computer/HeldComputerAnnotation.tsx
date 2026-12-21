import * as React from 'react';
import { Image, Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { ImageMarksDocumentV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';

import { AnnotatorCanvas } from '@/components/ui/media/annotation/AnnotatorCanvas';
import { AnnotatorHistoryButtons, AnnotatorPalette } from '@/components/ui/media/annotation/AnnotatorPalette';
import type { ImageAnnotatorOptions, ImageAnnotationSource } from '@/components/ui/media/annotation/types';
import { useImageAnnotator } from '@/components/ui/media/annotation/useImageAnnotator';
import { containRect } from '@/components/browser/adapters/BrowserStreamedTarget';

export type HeldComputerAnnotationProps = Readonly<{
    id: string;
    source: ImageAnnotationSource;
    document: ImageMarksDocumentV1;
    guidance?: ImageMarksDocumentV1;
    onDocumentChange: NonNullable<ImageAnnotatorOptions['onDocumentChange']>;
}>;

const fill = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const;

export function HeldComputerAnnotation({ annotation, compact }: Readonly<{
    annotation: HeldComputerAnnotationProps;
    compact?: boolean;
}>) {
    const { theme } = useUnistyles();
    const [viewport, setViewport] = React.useState<{ width: number; height: number } | null>(null);
    const [barHeight, setBarHeight] = React.useState(0);
    const annotator = useImageAnnotator({
        source: annotation.source, initial: annotation.document, tools: { crop: false },
        onDocumentChange: annotation.onDocumentChange,
    });
    // A desktop bar hangs from the picture's foot: the picture fits above the bar's room, so picture and bar stand
    // centred as one group. The bar carries Undo and Redo itself; a phone's palette leaves them to its host row.
    const barRoom = compact ? 0 : barHeight + theme.space.s8;
    const picture = viewport ? containRect({ width: viewport.width, height: Math.max(0, viewport.height - barRoom) },
        annotation.source, 1) : null;
    return (
        <View style={fill} testID="computer-held-annotation">
            <View style={{ flex: 1 }} onLayout={event => {
                const { width, height } = event.nativeEvent.layout;
                setViewport(current => current?.width === width && current.height === height ? current : { width, height });
            }}>
                {picture ? <View testID="computer-held-annotation-picture" style={{ position: 'absolute', left: picture.x, top: picture.y, width: picture.width, height: picture.height }}>
                    {Platform.OS === 'web' ? <Image source={{ uri: annotation.source.uri }} style={fill} /> : null}
                    <AnnotatorCanvas annotator={annotator} guidance={annotation.guidance} />
                </View> : null}
                {compact ? null : <View
                    testID="computer-held-annotation-bar"
                    pointerEvents="box-none"
                    style={{
                        position: 'absolute', left: 0, right: 0, alignItems: 'center',
                        ...(picture ? { top: picture.y + picture.height + theme.space.s8 } : { bottom: 0 }),
                    }}
                    onLayout={event => {
                        const { height } = event.nativeEvent.layout;
                        setBarHeight(current => current === height ? current : height);
                    }}
                >
                    <AnnotatorPalette annotator={annotator} layout="bar" surface="paper" />
                </View>}
            </View>
            {compact ? <View style={{ alignItems: 'center', gap: theme.space.s8 }}>
                <View style={{ flexDirection: 'row' }}>
                    <AnnotatorHistoryButtons annotator={annotator} />
                </View>
                <AnnotatorPalette annotator={annotator} layout="phone" surface="paper" />
            </View> : null}
        </View>
    );
}
