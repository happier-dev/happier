import * as React from 'react';
import { Image, Platform, View } from 'react-native';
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
    const [viewport, setViewport] = React.useState<{ width: number; height: number } | null>(null);
    const annotator = useImageAnnotator({
        source: annotation.source, initial: annotation.document, tools: { crop: false },
        onDocumentChange: annotation.onDocumentChange,
    });
    const picture = viewport ? containRect(viewport, annotation.source, 1) : null;
    return (
        <View style={fill} testID="computer-held-annotation">
            <View style={{ flex: 1 }} onLayout={event => {
                const { width, height } = event.nativeEvent.layout;
                setViewport(current => current?.width === width && current.height === height ? current : { width, height });
            }}>
                {picture ? <View style={{ position: 'absolute', left: picture.x, top: picture.y, width: picture.width, height: picture.height }}>
                    {Platform.OS === 'web' ? <Image source={{ uri: annotation.source.uri }} style={fill} /> : null}
                    <AnnotatorCanvas annotator={annotator} guidance={annotation.guidance} />
                </View> : null}
            </View>
            <View style={{ alignItems: 'center' }}>
                <AnnotatorHistoryButtons annotator={annotator} />
                <AnnotatorPalette annotator={annotator} layout={compact ? 'phone' : 'bar'} surface="paper" />
            </View>
        </View>
    );
}
