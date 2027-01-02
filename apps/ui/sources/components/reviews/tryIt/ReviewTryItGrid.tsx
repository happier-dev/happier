import * as React from 'react';
import { Image, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { ReviewTryItFeatureV1, ReviewTryItTargetV1, ReviewTryItVerdictV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { KeyboardShortcutHint } from '@/components/ui/keyboard/KeyHint';
import { RESULT_MATRIX_GLYPH, ResultMatrix, ResultMatrixCell, ResultMatrixNone, type ResultMatrixColumn } from '@/components/ui/lists/ResultMatrix';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { useHoverPreviewPopover } from '@/components/ui/popover/useHoverPreviewPopover';
import { Text } from '@/components/ui/text/Text';
import { formatPlaybackTime } from '@/components/workspaces/files/file/filePageMediaFacts';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { tryItExpectationTitle, useTryItPictures } from './ReviewTryItOutline';
import { describeTryItTarget, useTryItRecordingMedia } from './ReviewTryItPlayer';
import { projectTryItGrid, readTryItMoment, selectTryItExpectation, tryItKeyStep, type TryItExpectation, type TryItGridRow, type TryItMoment, type TryItSelection } from './tryItReport';
import { TryItVerdictGlyph, tryItVerdictInk } from './tryItVerdict';

/** Lab `rt-mxpop`. An upright screen stands whole in the same width. */
const PREVIEW = { width: 252, padding: 6, maxPictureHeight: 240 } as const;
const PREVIEW_PICTURE_WIDTH = PREVIEW.width - PREVIEW.padding * 2;
/** For a dense screen. */
const PREVIEW_READ_WIDTH = PREVIEW_PICTURE_WIDTH * 2;

const RESULT_KEYS = {
  failed: 'reviewWalkthrough.detail.tryIt.sizes.failed',
  could_not_do: 'reviewWalkthrough.detail.tryIt.sizes.blocked',
  not_run: 'reviewWalkthrough.detail.tryIt.sizes.notRun',
  passed: 'reviewWalkthrough.detail.tryIt.sizes.passed',
} as const satisfies Record<ReviewTryItVerdictV1, string>;

type Shown = Readonly<{ target: ReviewTryItTargetV1; moment: TryItMoment; stillAtMs: number }>;

/** The moment of the result a cell stands for: the worst of its testers', which a press opens too. */
function readCellMoment(expectation: TryItExpectation): TryItMoment | null {
  const result = expectation.results.find(item => item.verdict === expectation.verdict)!;
  return readTryItMoment(result.tester.report, tryItKeyStep(result));
}

/** Lab `targets/sizes`: expectations down, sizes across. Pressing a result plays it; pointing at one shows its picture. */
export const ReviewTryItGrid = React.memo(function ReviewTryItGrid(props: Readonly<{
  expectations: readonly TryItExpectation[];
  targets: readonly ReviewTryItTargetV1[];
  /** Chosen features nobody got to: a line without a result. */
  untried: readonly ReviewTryItFeatureV1[];
  stacked: boolean;
  lifetime: ServerAccountScopeLifetime | null;
  onOpen: (selection: TryItSelection) => void;
}>) {
  const { expectations, stacked, targets, untried } = props;
  const rows = React.useMemo(() => [...projectTryItGrid(expectations),
    ...untried.map(({ scenarioId, title }): TryItGridRow => ({ key: scenarioId, title, on: NOT_TRIED }))]
    .map(row => ({ ...row, title: tryItExpectationTitle(row) })), [expectations, untried]);
  const columns = React.useMemo(() => targets.map((target): ResultMatrixColumn => {
    const { icon, name, width } = describeTryItTarget(target);
    return { key: target.targetId, icon, name, detail: width };
  }), [targets]);
  const { close, mode, panelHoverProps, popoverLayer, target: shownKey, triggerHoverProps } = useHoverPreviewPopover<string>({ enabled: Platform.OS === 'web' });
  const anchor = React.useRef<View | null>(null);
  const onPoint = useEventCallback((key: string, node: View | null) => {
    if (!node) { triggerHoverProps(key)?.onPointerLeave(); return; }
    anchor.current = node;
    triggerHoverProps(key)?.onPointerEnter();
  });
  const onOpen = useEventCallback((expectation: TryItExpectation) => { close(); props.onOpen(selectTryItExpectation(expectation)); });
  const shown = React.useMemo((): Shown | null => {
    const expectation = mode === 'closed' ? undefined : expectations.find(item => item.key === shownKey);
    const target = expectation && targets.find(item => item.targetId === expectation.targetId);
    const moment = expectation && readCellMoment(expectation);
    return target && moment && moment.stillAtMs !== null ? { target, moment, stillAtMs: moment.stillAtMs } : null;
  }, [expectations, mode, shownKey, targets]);
  return <>
    <ResultMatrix testID="review-try-it:grid" columns={columns} rows={rows} stacked={stacked} renderCell={(row, column) => (
      <GridCell title={row.title} size={column.name} expectation={row.on.get(column.key)} stacked={stacked} onPoint={onPoint} onOpen={onOpen} />)} />
    {shown ? <Popover open anchorRef={anchor} layer={popoverLayer} autoFocusOnOpen={false} dismissWhenAnchorHidden placement="bottom" boundaryRef={null} gap={4}
      edgePadding={{ horizontal: 8, vertical: 8 }} portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'center' }}
      maxWidthCap={PREVIEW.width} accessibilityLabel={describeTryItTarget(shown.target).name} onRequestClose={close}>
      {({ maxHeight }) => <View {...panelHoverProps}><FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme" containerStyle={styles.preview}>
        <GridPreview key={shownKey} {...shown} lifetime={props.lifetime} />
      </FloatingOverlay></View>}
    </Popover> : null}
  </>;
});
const NOT_TRIED: TryItGridRow['on'] = new Map();

const GridCell = React.memo(function GridCell(props: Readonly<{
  title: string; size: string; expectation: TryItExpectation | undefined; stacked: boolean;
  /** The pointer comes to a cell with a picture, or leaves it. */
  onPoint: (key: string, node: View | null) => void; onOpen: (expectation: TryItExpectation) => void;
}>) {
  const { expectation, onOpen, onPoint, size, stacked, title } = props;
  const anchor = React.useRef<View>(null);
  const moment = React.useMemo(() => expectation ? readCellMoment(expectation) : null, [expectation]);
  if (!expectation) return <ResultMatrixNone accessibilityLabel={[t('reviewWalkthrough.detail.tryIt.sizes.notTried'), title, size].join(', ')} />;
  const { key, verdict } = expectation;
  const time = moment ? formatPlaybackTime(moment.atMs / 1000) : null;
  const points = moment?.recording.mediaRef && moment.stillAtMs !== null ? { onPointerEnter: () => onPoint(key, anchor.current), onPointerLeave: () => onPoint(key, null) } : null;
  const failed = verdict === 'failed';
  return <View ref={anchor} collapsable={false} {...points}>
    <ResultMatrixCell testID={`review-try-it:grid:${expectation.scenarioId}:${expectation.targetId}`} onPress={() => onOpen(expectation)} bad={failed} stacked={stacked}
      accessibilityLabel={[t(RESULT_KEYS[verdict]), title, size, ...(time ? [t('reviewWalkthrough.detail.tryIt.sizes.atTime', { time })] : [])].join(', ')}>
      <TryItVerdictGlyph verdict={verdict} size={RESULT_MATRIX_GLYPH} />
      {time ? <Text variant="body" emphasis={failed ? 'medium' : undefined} style={[styles.time, tryItVerdictInk(verdict)]}>{time}</Text> : null}
    </ResultMatrixCell>
  </View>;
});

/** The picture at a result's moment. Its recording is read only while somebody points at it. */
function GridPreview(props: Shown & Readonly<{ lifetime: ServerAccountScopeLifetime | null }>) {
  const { moment, stillAtMs, target } = props;
  const { uri } = useTryItRecordingMedia(moment.recording, props.lifetime, true);
  const picture = useTryItPictures(uri, String(stillAtMs), PREVIEW_READ_WIDTH).get(stillAtMs);
  const { height, width } = target.viewport ?? { width: 16, height: 10 };
  return <View testID="review-try-it:grid-preview" pointerEvents="none" style={styles.previewBody}>
    <View style={[styles.picture, { height: Math.min(PREVIEW.maxPictureHeight, Math.round(PREVIEW_PICTURE_WIDTH * (height / width))) }]}>
      {picture ? <Image source={{ uri: picture }} style={StyleSheet.absoluteFill} resizeMode="contain" accessible={false} /> : null}
    </View>
    <View style={styles.caption}>
      <Text variant="meta" numberOfLines={1} style={styles.captionWords}>
        <Text variant="meta" emphasis="medium" style={styles.title}>{describeTryItTarget(target).name}</Text>{` ${t('reviewWalkthrough.detail.tryIt.sizes.atTime', { time: formatPlaybackTime(moment.atMs / 1000) })}`}
      </Text>
      <KeyboardShortcutHint label="Enter" />
      <Text variant="meta" style={styles.captionPlay}>{t('reviewWalkthrough.detail.tryIt.sizes.play')}</Text>
    </View>
  </View>;
}

const styles = StyleSheet.create(theme => ({
  title: { color: theme.colors.text.primary },
  time: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
  preview: { width: PREVIEW.width },
  previewBody: { padding: PREVIEW.padding },
  picture: { borderRadius: theme.borderRadius.md, overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
  caption: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, paddingHorizontal: theme.space.s4, paddingTop: theme.space.s6, paddingBottom: theme.space.s2 },
  captionWords: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
  captionPlay: { color: theme.colors.text.secondary },
}));
