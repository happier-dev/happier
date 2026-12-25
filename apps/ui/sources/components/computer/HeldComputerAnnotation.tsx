import * as React from 'react';
import { Image, Platform, Pressable, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { ImageMarksDocumentV1, ImagePointV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { AnnotatorCanvas } from '@/components/ui/media/annotation/AnnotatorCanvas';
import { AnnotatorHistoryButtons, AnnotatorPaperCapsule, AnnotatorPalette } from '@/components/ui/media/annotation/AnnotatorPalette';
import type { ImageAnnotatorOptions, ImageAnnotationSource } from '@/components/ui/media/annotation/types';
import { useImageAnnotator } from '@/components/ui/media/annotation/useImageAnnotator';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import { containRect } from '@/components/browser/adapters/BrowserStreamedTarget';
import { t } from '@/text';

export type HeldComputerAnnotationProps = Readonly<{
    id: string;
    source: ImageAnnotationSource;
    document: ImageMarksDocumentV1;
    onDocumentChange: NonNullable<ImageAnnotatorOptions['onDocumentChange']>;
    /** What Voice drew. The person takes it back with the same Undo as their own marks. */
    guidance?: ImageMarksDocumentV1;
    onGuidanceChange?: ImageAnnotatorOptions['onGuidanceChange'];
    /** Interact: leave the held picture for the live one, where input reaches the machine. */
    onInteract?: () => void;
    /** Point: one place on the held picture, in its image pixels. */
    onPoint?: (point: ImagePointV1) => void;
    /** Watch region: the holder starts, or stops, watching the marked area for a change. */
    onWatchRegion?: () => void;
    watchingRegion?: boolean;
}>;

type HeldMode = 'interact' | 'point' | 'draw';

const fill = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const;

/**
 * A held picture of the shared computer. Draw is the shipped AnnotatorPalette; the Interact · Point · Draw capsule stands
 * before it and Watch region after it. A mode or Watch region appears only when the holder handles it, so the capsule never
 * offers a press that does nothing. The desktop bar palette carries Undo and Redo itself; only a phone has its own history row.
 */
export function HeldComputerAnnotation({ annotation, compact, inPage }: Readonly<{
    annotation: HeldComputerAnnotationProps;
    compact?: boolean;
    /** On a scrolling page the picture keeps its own height, and what stands below it adds to the page. */
    inPage?: boolean;
}>) {
    const { theme } = useUnistyles();
    const [viewport, setViewport] = React.useState<{ width: number; height: number } | null>(null);
    const [barHeight, setBarHeight] = React.useState(0);
    const [mode, setMode] = React.useState<HeldMode>('draw');
    const annotator = useImageAnnotator({
        source: annotation.source, initial: annotation.document, tools: { crop: false },
        onDocumentChange: annotation.onDocumentChange, guidance: annotation.guidance, onGuidanceChange: annotation.onGuidanceChange,
    });
    React.useLayoutEffect(() => annotator.receiveDocument(annotation.document), [annotation.document, annotator]);
    React.useLayoutEffect(() => { if (annotation.guidance) annotator.receiveGuidance(annotation.guidance); }, [annotation.guidance, annotator]);
    // A desktop bar hangs from the picture's foot: the picture fits above the bar's room, so picture and bar stand
    // centred as one group.
    const barRoom = compact ? 0 : barHeight + theme.space.s8;
    const picture = viewport ? containRect({ width: viewport.width, height: Math.max(0, viewport.height - barRoom) },
        annotation.source, 1) : null;
    const { onInteract, onPoint, onWatchRegion } = annotation;
    const modes: SegmentedTab<HeldMode>[] = [
        ...(onInteract ? [{ id: 'interact' as const, label: t('voicePresence.heldPicture.interact') }] : []),
        ...(onPoint ? [{ id: 'point' as const, label: t('voicePresence.heldPicture.point') }] : []),
        { id: 'draw', label: t('voicePresence.heldPicture.draw') },
    ];
    const selectMode = (next: HeldMode) => {
        setMode(next);
        if (next === 'interact') onInteract?.();
    };
    const drawing = mode === 'draw';
    const modeCapsule = modes.length > 1 ? (
        <SegmentedTabBar<HeldMode> role="radiogroup" segmentSizing={compact ? 'equal' : 'content'} tabs={modes} activeTabId={mode}
            onSelectTab={selectMode} accessibilityLabel={t('voicePresence.heldPicture.modes')} testIDPrefix="computer-held-mode" />
    ) : null;
    const watch = drawing && onWatchRegion ? (
        <WatchRegionButton watching={annotation.watchingRegion === true} short={compact === true} onPress={onWatchRegion} />
    ) : null;
    return (
        <View style={inPage ? null : fill} testID="computer-held-annotation">
            <View style={inPage ? { aspectRatio: annotation.source.width / annotation.source.height } : { flex: 1 }} onLayout={event => {
                const { width, height } = event.nativeEvent.layout;
                setViewport(current => current?.width === width && current.height === height ? current : { width, height });
            }}>
                {picture ? <View testID="computer-held-annotation-picture" style={{ position: 'absolute', left: picture.x, top: picture.y, width: picture.width, height: picture.height }}>
                    {Platform.OS === 'web' ? <Image source={{ uri: annotation.source.uri }} style={fill} /> : null}
                    <AnnotatorCanvas annotator={annotator} guidance={annotation.guidance} />
                    {mode === 'point' && onPoint ? (
                        <Pressable style={fill} testID="computer-held-point-surface" accessibilityLabel={t('voicePresence.heldPicture.point')}
                            onPress={event => {
                                const { locationX, locationY } = event.nativeEvent;
                                onPoint({
                                    x: locationX / picture.width * annotation.source.width,
                                    y: locationY / picture.height * annotation.source.height,
                                });
                            }} />
                    ) : null}
                    {mode === 'interact' ? <View style={fill} /> : null}
                </View> : null}
                {compact ? null : <View
                    testID="computer-held-annotation-bar"
                    pointerEvents="box-none"
                    style={{
                        position: 'absolute', left: 0, right: 0, flexDirection: 'row', flexWrap: 'wrap',
                        alignItems: 'center', justifyContent: 'center', gap: theme.space.s8,
                        ...(picture ? { top: picture.y + picture.height + theme.space.s8 } : { bottom: 0 }),
                    }}
                    onLayout={event => {
                        const { height } = event.nativeEvent.layout;
                        setBarHeight(current => current === height ? current : height);
                    }}
                >
                    {modeCapsule}
                    {drawing ? <AnnotatorPalette annotator={annotator} layout="bar" surface="paper" /> : null}
                    {watch}
                </View>}
            </View>
            {compact ? <View style={{ alignItems: 'center', gap: theme.space.s8 }}>
                {drawing ? <View style={{ flexDirection: 'row' }}>
                    <AnnotatorHistoryButtons annotator={annotator} />
                </View> : null}
                {modeCapsule || watch ? <View style={{ flexDirection: 'row', alignItems: 'center', alignSelf: 'stretch', gap: theme.space.s8 }}>
                    {modeCapsule ? <View style={{ flex: 1, minWidth: 0 }}>{modeCapsule}</View> : null}
                    {watch}
                </View> : null}
                {drawing ? <AnnotatorPalette annotator={annotator} layout="phone" surface="paper" /> : null}
            </View> : null}
        </View>
    );
}

function WatchRegionButton({ watching, short, onPress }: Readonly<{ watching: boolean; short: boolean; onPress(): void }>) {
    const { theme } = useUnistyles();
    const label = t(watching ? 'voicePresence.heldPicture.stopWatch' : 'voicePresence.heldPicture.watchRegion');
    return (
        <AnnotatorPaperCapsule testID="computer-held-watch">
            <RoundButton size="small" display="ghost" testID="computer-held-watch-region" selected={watching}
                title={short && !watching ? t('voicePresence.heldPicture.watch') : label} accessibilityLabel={label} onPress={onPress}
                leading={<Icon name="selection" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />} />
        </AnnotatorPaperCapsule>
    );
}
