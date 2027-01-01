import * as React from 'react';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { VersionBadge } from './VersionBadge';
import { useNarrowPage } from './useNarrowPage';
import { VersionPicture, versionsStandAsPages } from './VersionPicture';
import { VisitorStream } from './VisitorStream';
import { versionLaneBoxes, versionLaneGapPx, visitorStreamHeightPx } from './visitorStreamGeometry';
import { versionLetter, versionName, versionSpokenName } from './versionWords';

/** Below this a lane has room for its badge and its share, not for a name. */
const NAMED_LANE_PX = 132;
const GRID_GAP_PX = 14;

/** What stands under a version; `strong` is the figure in it that is read first. */
export type VersionLaneLine = Readonly<{ text: string; strong?: string }>;

/** A version's share; after the last day for new visitors it's only what those before were given. */
export function shareLine(share: number, takesNew: boolean, leavesSomeOut: boolean): VersionLaneLine {
    const percent = formatWithCachedNumberFormatter(share / 100, undefined, { style: 'percent' });
    return { text: takesNew ? t(leavesSomeOut ? 'visitorVersions.shareTakingPart' : 'visitorVersions.share', { percent }) : percent, strong: percent };
}

/** All visitors above, the versions below, and as many of them running into each version as it gets. */
export const VersionLanes = React.memo(function VersionLanes({ choices, shares, arriving = shares, active, line, weights, winnerId, replaced = false, below, foot, perWeek = null, grid, onOpen, openId = null, testID }: Readonly<{
    choices: readonly DeploymentVersionChoiceView[];
    /** In the order of `choices`, out of 100. */
    shares: readonly number[];
    /** What visitors who come now get, when it differs from what the versions have. */
    arriving?: readonly number[];
    /** Visitors are being shared out right now. */
    active: boolean;
    line: (version: DeploymentVersionChoiceView, index: number) => VersionLaneLine | null;
    /** A wider lane for the versions the answer is about. */
    weights?: readonly number[];
    winnerId?: string | null;
    /** Another version was kept, so the original is what people saw before. */
    replaced?: boolean;
    /** The numbers of a version, under its name. */
    below?: (version: DeploymentVersionChoiceView, index: number, laneWidthPx: number) => React.ReactNode;
    /** What can be opened from a version, last in its lane. */
    foot?: (version: DeploymentVersionChoiceView, narrow: boolean) => React.ReactNode;
    /** How many visitors a week are shared out here, once they were counted. */
    perWeek?: number | null;
    /** A phone's answer: two beside each other, these first, and nobody is shared out any more. */
    grid?: readonly string[];
    /** Shows one version large, with everything counted about it. */
    onOpen?: (versionId: string) => void;
    openId?: string | null;
    testID?: string;
}>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const half = Math.floor((width - GRID_GAP_PX) / 2);
    const boxes = grid ? choices.map(() => ({ width: half })) : versionLaneBoxes(choices.length, width, weights);
    const place = (id: string) => { const at = grid?.indexOf(id) ?? -1; return at < 0 ? choices.length : at; };
    const lanes = choices.map((version, index) => ({ version, index }));
    if (grid) lanes.sort((a, b) => place(a.version.id) - place(b.version.id) || a.index - b.index);
    const lines = choices.map(line);
    // On a phone a share is only its number, also where two lanes would have room for more.
    const sharesOnly = useNarrowPage() && !grid && lines.some((words) => words?.strong !== undefined);
    const narrow = sharesOnly || (width > 0 && boxes.some((box) => box.width < NAMED_LANE_PX));
    const asPages = versionsStandAsPages(choices);
    const count = perWeek === null ? null : formatWithCachedNumberFormatter(perWeek);
    const [before, after] = count === null ? [t('visitorVersions.yourVisitors'), ''] : t('visitorVersions.visitorsPerWeek', { count }).split(count, 2);
    return (
        <View testID={testID} onLayout={onLayout}>
            {grid ? null : <><Text variant="body" style={styles.source}>{before}{count === null ? null : <Text variant="body" emphasis="semiBold" style={styles.strong}>{count}</Text>}{after}</Text>
            <View style={[styles.stream, { height: visitorStreamHeightPx(width) }]}>
                {width > 0 ? <VisitorStream shares={arriving} widthPx={width} weights={weights} active={active} /> : null}
            </View></>}
            <View style={[styles.lanes, grid ? styles.lanesGrid : { gap: versionLaneGapPx(width) }]}>
                {lanes.map(({ version, index }) => {
                    const name = versionName(version);
                    const words = lines[index]!;
                    const [before, after] = words === null ? ['', ''] : words.strong === undefined ? [words.text, ''] : words.text.split(words.strong, 2);
                    const named = name !== '' && !narrow;
                    const share = words === null ? null : (
                        <Text variant="body" style={[styles.line, narrow ? styles.lineNarrow : null]} numberOfLines={2} accessibilityLabel={narrow && words.strong ? words.text : undefined}>
                            {narrow && words.strong ? null : before}
                            {words.strong ? <Text variant={narrow ? 'label' : 'body'} emphasis="semiBold" style={styles.strong}>{words.strong}</Text> : null}
                            {narrow && words.strong ? null : after}
                        </Text>
                    );
                    return (
                        <View key={version.id} testID={testID ? `${testID}.${version.id}` : undefined} style={grid ? { width: half } : [styles.lane, { flexGrow: weights?.[index] ?? 1 }]} accessible={!below && !foot}
                            accessibilityLabel={[versionSpokenName(version, index), words?.text].filter(Boolean).join('. ')}>
                            <Pressable testID={testID ? `${testID}.${version.id}.open` : undefined} disabled={!onOpen} onPress={() => onOpen?.(version.id)} accessibilityRole={onOpen ? 'button' : undefined}
                                accessibilityLabel={onOpen ? versionSpokenName(version, index) : undefined} accessibilityState={onOpen ? { expanded: version.id === openId } : undefined}>
                                <View style={[version.id === winnerId || version.id === openId ? styles.winner : null, version.id === openId ? styles.open : null]}><VersionPicture version={version} page={asPages} letter={versionLetter(index)} /></View>
                                <View style={[styles.caption, narrow ? styles.captionNarrow : null]}>
                                    <VersionBadge original={version.original} index={index} winner={version.id === winnerId} replaced={replaced} />
                                    {named ? <Text variant="label" emphasis="semiBold" style={styles.name} numberOfLines={1}>{name}</Text> : narrow ? null : share}
                                </View>
                            </Pressable>
                            {named || narrow ? share : null}
                            {width > 0 ? below?.(version, index, boxes[index]!.width) : null}
                            {foot ? <View style={[styles.foot, narrow ? styles.footNarrow : null]}>{foot(version, narrow)}</View> : null}
                        </View>
                    );
                })}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    source: { color: theme.colors.text.secondary, textAlign: 'center' },
    stream: { marginTop: theme.space.s4, marginBottom: theme.space.s6 },
    lanes: { flexDirection: 'row', alignItems: 'flex-start' },
    lanesGrid: { flexWrap: 'wrap', columnGap: GRID_GAP_PX, rowGap: theme.space.s24 },
    lane: { flexShrink: 1, flexBasis: 0, minWidth: 0 },
    winner: { borderRadius: theme.borderRadius.lg + 3, borderWidth: 2, borderColor: theme.colors.state.success.foreground, margin: -3, padding: 1 },
    open: { borderColor: theme.colors.text.primary },
    caption: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 24, marginTop: theme.space.s10 },
    captionNarrow: { justifyContent: 'center' },
    name: { color: theme.colors.text.primary, flexShrink: 1 },
    line: { color: theme.colors.text.secondary, flexShrink: 1, fontVariant: ['tabular-nums'] },
    foot: { alignItems: 'flex-start', marginTop: theme.space.s6 },
    footNarrow: { flexDirection: 'row', justifyContent: 'center' },
    lineNarrow: { textAlign: 'center' },
    strong: { color: theme.colors.text.primary },
}));
