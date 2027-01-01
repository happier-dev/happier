import * as React from 'react';
import { Image, Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import type { ReviewTryItFeatureV1, ReviewTryItTargetV1, ReviewTryItVerdictV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { SurfaceCard } from '@/components/ui/cards/SurfaceCard';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { KeyboardShortcutHint } from '@/components/ui/keyboard/KeyHint';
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

/** Lab `q-mx`. */
const TITLE_SHARE = { few: '40%', many: '36%' } as const;
const FEW_TARGETS = 3;
const ROW_HEIGHT = 56;
const CELL_HEIGHT = 32;
const CELL_GLYPH = 17;
/** Lab `rt-mxpop`. An upright screen stands whole in the same width. */
const PREVIEW = { width: 252, padding: 6, maxPictureHeight: 240 } as const;
const PREVIEW_PICTURE_WIDTH = PREVIEW.width - PREVIEW.padding * 2;
/** For a dense screen. */
const PREVIEW_READ_WIDTH = PREVIEW_PICTURE_WIDTH * 2;
/** React Native Web hands `sticky` to the browser; elsewhere the sizes scroll with the page. */
const PINNED = Platform.OS === 'web' ? { position: 'sticky' as 'relative', top: 0, zIndex: 1 } : null;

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
  const rows = React.useMemo((): readonly TryItGridRow[] => [...projectTryItGrid(expectations),
    ...untried.map(({ scenarioId, title }) => ({ key: scenarioId, title, on: NOT_TRIED }))], [expectations, untried]);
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
  const title = (row: TryItGridRow) => <Text variant="label" emphasis="medium" style={styles.title}>{tryItExpectationTitle(row)}</Text>;
  const cells = (row: TryItGridRow) => targets.map(target => <View key={target.targetId} role="cell" style={styles.column}>
    <GridCell title={tryItExpectationTitle(row)} target={target} expectation={row.on.get(target.targetId)} stacked={stacked} onPoint={onPoint} onOpen={onOpen} />
  </View>);
  const heads = targets.map(target => <TargetHead key={target.targetId} target={target} />);
  const titleWidth = { width: targets.length > FEW_TARGETS ? TITLE_SHARE.many : TITLE_SHARE.few } as const;
  return <>
    {stacked ? <View role="table" testID="review-try-it:grid">
      <View role="row" style={[styles.columns, styles.line, styles.headPinned, PINNED]}>{heads}</View>
      {rows.map(row => <View key={row.key} role="row" style={[styles.line, styles.rowStacked]}>
        <View role="rowheader">{title(row)}</View>
        <View style={[styles.columns, styles.cellsStacked]}>{cells(row)}</View>
      </View>)}
    </View> : <SurfaceCard padding="none" style={styles.card}><View role="table" testID="review-try-it:grid">
      <View role="row" style={[styles.columns, styles.line, styles.head]}><View style={titleWidth} />{heads}</View>
      {rows.map((row, index) => <View key={row.key} role="row" style={[styles.columns, styles.row, index === rows.length - 1 ? null : styles.line]}>
        <View role="rowheader" style={[styles.rowTitle, titleWidth]}>{title(row)}</View>
        {cells(row)}
      </View>)}
    </View></SurfaceCard>}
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

function TargetHead(props: Readonly<{ target: ReviewTryItTargetV1 }>) {
  const { theme } = useUnistyles();
  const { icon, name, width } = describeTryItTarget(props.target);
  return <View role="columnheader" style={styles.column}>
    <Icon name={icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
    <Text variant="body" emphasis="medium" style={styles.targetName}>{name}</Text>
    {width === null ? null : <Text variant="meta" style={styles.targetWidth}>{width}</Text>}
  </View>;
}

const GridCell = React.memo(function GridCell(props: Readonly<{
  title: string; target: ReviewTryItTargetV1; expectation: TryItExpectation | undefined; stacked: boolean;
  /** The pointer comes to a cell with a picture, or leaves it. */
  onPoint: (key: string, node: View | null) => void; onOpen: (expectation: TryItExpectation) => void;
}>) {
  const { expectation, onOpen, onPoint, stacked, title } = props;
  const { theme } = useUnistyles();
  const anchor = React.useRef<View>(null);
  const { name } = describeTryItTarget(props.target);
  const moment = React.useMemo(() => expectation ? readCellMoment(expectation) : null, [expectation]);
  if (!expectation) return <View accessible accessibilityRole="text" accessibilityLabel={[t('reviewWalkthrough.detail.tryIt.sizes.notTried'), title, name].join(', ')} style={styles.cell}>
    <Text variant="body" style={styles.none}>–</Text>
  </View>;
  const { key, verdict } = expectation;
  const time = moment ? formatPlaybackTime(moment.atMs / 1000) : null;
  const points = moment?.recording.mediaRef && moment.stillAtMs !== null ? { onPointerEnter: () => onPoint(key, anchor.current), onPointerLeave: () => onPoint(key, null) } : null;
  const failed = verdict === 'failed';
  return <View ref={anchor} collapsable={false} {...points}>
    <HappierPressable testID={`review-try-it:grid:${expectation.scenarioId}:${expectation.targetId}`} onPress={() => onOpen(expectation)}
      accessibilityLabel={[t(RESULT_KEYS[verdict]), title, name, ...(time ? [t('reviewWalkthrough.detail.tryIt.sizes.atTime', { time })] : [])].join(', ')}
      style={state => [styles.cell, stacked ? styles.cellStacked : null, failed ? styles.cellFailed : null,
        state.hovered || state.pressed ? failed ? styles.cellFailedHovered : styles.cellHovered : null, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
      <TryItVerdictGlyph verdict={verdict} size={CELL_GLYPH} />
      {time ? <Text variant="body" emphasis={failed ? 'medium' : undefined} style={[styles.time, tryItVerdictInk(verdict)]}>{time}</Text> : null}
    </HappierPressable>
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
  card: { width: 'auto', overflow: 'hidden' },
  columns: { flexDirection: 'row', alignItems: 'center' },
  column: { flex: 1, minWidth: 0, alignItems: 'center' },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
  head: { paddingTop: theme.space.s14, paddingBottom: theme.space.s12, alignItems: 'flex-start' },
  headPinned: { paddingTop: theme.space.s8, paddingBottom: theme.space.s10, alignItems: 'flex-start', backgroundColor: theme.colors.surface.base },
  targetName: { color: theme.colors.text.primary, marginTop: theme.space.s4, textAlign: 'center' },
  targetWidth: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
  row: { minHeight: ROW_HEIGHT },
  rowStacked: { paddingTop: theme.space.s12, paddingBottom: theme.space.s8 },
  rowTitle: { paddingLeft: 18, paddingRight: theme.space.s12, paddingVertical: theme.space.s8 },
  cellsStacked: { marginTop: theme.space.s6 },
  title: { color: theme.colors.text.primary },
  cell: { height: CELL_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 5, paddingLeft: 9, paddingRight: theme.space.s12, borderRadius: theme.borderRadius.md },
  cellStacked: { paddingLeft: 5, paddingRight: theme.space.s8 },
  cellHovered: { backgroundColor: theme.colors.surface.hover },
  cellFailed: { backgroundColor: theme.colors.state.danger.background },
  // Drawn outside the fill, so nothing moves under the pointer.
  cellFailedHovered: { boxShadow: `0 0 0 1.5px ${theme.colors.state.danger.textForeground}` },
  none: { color: theme.colors.text.tertiary },
  time: { color: theme.colors.text.secondary, fontVariant: ['tabular-nums'] },
  preview: { width: PREVIEW.width },
  previewBody: { padding: PREVIEW.padding },
  picture: { borderRadius: theme.borderRadius.md, overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
  caption: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, paddingHorizontal: theme.space.s4, paddingTop: theme.space.s6, paddingBottom: theme.space.s2 },
  captionWords: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
  captionPlay: { color: theme.colors.text.secondary },
}));
