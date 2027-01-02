import * as React from 'react';
import { Image, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierPictureComparison, HappierPressable, type HappierFocusable } from '@happier-dev/plugin-ui/presentation';

import { useMediaStage } from '@/components/ui/media/stage/useMediaStage';
import { usePictureComparisonColors } from '@/components/ui/media/usePictureComparisonColors';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { readExperimentPairValues, type ExperimentCurrentTry, type ExperimentTry, type ExperimentView } from './experimentView';
import { useExperimentPicture, useExperimentPictureWanted } from './useExperimentPicture';

type Pictured = ExperimentTry | ExperimentCurrentTry;

const GAP_PX = 8;
/** As high as a phone's page may stand here; a wider picture is as wide as its place lets it be. */
const TALLEST_PX = 260;
/** Its words need this much beside each other; a narrower picture stands in the middle of its frame. */
const NARROWEST_PX = 112;

/** What a try looked like before it and with it, each picture from exactly the version the try names. */
export function ExperimentPicturePair(props: Readonly<{
    view: ExperimentView;
    item: Pictured;
    lifetime: ServerAccountScopeLifetime;
}>) {
    const { view, item, lifetime } = props;
    const pictures = item.pictures!;
    const target = React.useRef<View>(null);
    const wanted = useExperimentPictureWanted(target);
    const colors = usePictureComparisonColors();
    const stage = useMediaStage();
    const beforeRef = React.useRef<HappierFocusable | null>(null);
    const afterRef = React.useRef<HappierFocusable | null>(null);
    const before = useExperimentPicture(pictures.before, lifetime, wanted);
    const after = useExperimentPicture(pictures.after, lifetime, wanted);

    const values = readExperimentPairValues(view, item);
    const sides = [
        { id: 'before', picture: pictures.before, read: before, originRef: beforeRef, name: t(view.compared ? 'experiments.today' : 'experiments.before'), value: values.before },
        { id: 'after', picture: pictures.after, read: after, originRef: afterRef, name: t('experiments.readingWith'), value: values.after },
    ].map((side) => ({ ...side, value: side.value === null ? null : view.measure.format(side.value) }));
    const readable = sides.filter((side) => side.read.uri !== null);

    const natural = Math.min(...sides.map(({ picture }) => picture.width / picture.height));
    const narrowestFrame = NARROWEST_PX / TALLEST_PX;
    const shape = Math.max(natural, narrowestFrame);
    const [left, right] = sides.map(({ id, picture, read: { uri, unreadable }, name, value }) => ({
        label: name, size: { width: picture.width, height: picture.height },
        // The button over it says what it shows.
        ...(uri === null ? {} : { picture: { draw: () => <Image testID={`experiment-picture-${id}`} source={{ uri }} resizeMode="stretch" style={StyleSheet.absoluteFill} accessible={false} /> } }),
        placeholder: unreadable ? <View style={styles.unreadable}><Text testID={`experiment-picture-${id}-unavailable`} variant="meta" style={styles.words}>{t('common.unavailable')}</Text></View> : undefined,
        caption: <Text variant="body" style={styles.words}>{name}{value === null ? null : <Text variant="body" emphasis="semiBold" style={styles.strong}>{` ${value}`}</Text>}</Text>,
    }));
    return (
        <View ref={target} testID="experiment-pictures-details" style={styles.board}>
            <View style={[styles.pair, { maxWidth: 2 * TALLEST_PX * shape + GAP_PX }]}>
                <HappierPictureComparison view="small" before={left!} after={right!} colors={colors} sliderLabel="" narrowestFrame={narrowestFrame} />
                <View style={styles.presses}>
                    {sides.map((side) => <View key={side.id} style={[styles.press, { aspectRatio: shape }]}>
                        {side.read.uri === null ? null : <HappierPressable testID={`experiment-picture-${side.id}-open`} accessibilityRole="button" style={styles.fill}
                            accessibilityLabel={[side.name, side.value].filter(Boolean).join(' ')} accessibilityHint={t('files.viewer.viewFullScreen')}
                            controlRef={(node) => { side.originRef.current = node; }}
                            onPress={() => stage.open(readable.map(({ name, read, originRef }) => ({ kind: 'image', title: name, source: read.source, originRef })), readable.indexOf(side))} />}
                    </View>)}
                </View>
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    board: { padding: theme.space.s14, borderRadius: theme.borderRadius.xl, backgroundColor: theme.colors.surface.inset },
    pair: { width: '100%', alignSelf: 'center' },
    presses: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', gap: GAP_PX, pointerEvents: 'box-none' },
    press: { flex: 1, minWidth: 0, pointerEvents: 'box-none' },
    fill: { flex: 1, borderRadius: 10 },
    unreadable: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: theme.space.s8 },
    words: { textAlign: 'center', color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
    strong: { color: theme.colors.text.primary },
}));
