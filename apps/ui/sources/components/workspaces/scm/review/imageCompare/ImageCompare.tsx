import * as React from 'react';
import {
  Animated,
  PanResponder,
  Platform,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ImageWell } from '@/components/ui/media/ImageWell';
import { HappierImageCheckerboard } from '@happier-dev/plugin-ui/presentation';
import {
  MediaPicture,
  type MediaPictureSize,
} from '@/components/ui/media/MediaPicture';
import type { UseFilePreviewSourceInput } from '@/components/ui/media/useFilePreviewSource';
import { previewUnavailableCard } from '@/components/ui/media/previewUnavailable';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Slider } from '@/components/ui/forms/Slider';
import { webSliderInput } from '@/components/ui/forms/webSliderInput';
import { StatusPill } from '@/components/ui/status/StatusPill';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { useDeviceType } from '@/utils/platform/responsive';
import { t } from '@/text';
import { formatBytesDelta, type ImageCompareSide } from './imageCompareModel';

type Mode = 'sideBySide' | 'swipe' | 'onion';

/** What a caller adds to one side: a mark before its name, a fact after it, an action at the line's end, and its own line under the picture. */
export type ImageCompareSideFacts = Readonly<{ mark?: React.ReactNode; detail?: React.ReactNode; action?: React.ReactNode; note?: React.ReactNode }>;

/** A picture at the size its frame gives it, or the words that stand in its place. */
export type ImageCompareContent = React.ReactElement | ((box: MediaPictureSize) => React.ReactNode);

export type ImageCompareProps = Readonly<{
  filePath: string;
  kind: 'image' | 'svg';
  alphaCapable: boolean;
  before: ImageCompareSide;
  after: ImageCompareSide;
  beforePreviewInput: UseFilePreviewSourceInput;
  afterPreviewInput: UseFilePreviewSourceInput;
  /** Where each side comes from ("HEAD", "turn 4", "working tree"). */
  beforeLabel?: string;
  afterLabel?: string;
  /** Reads a side again after its read or transfer did not finish. */
  onRetry?: (side: 'before' | 'after') => void;
  /** Opens the Media stage gallery `[before, after]` at the pressed side. */
  onOpenStage?: (side: 'before' | 'after') => void;
  /** What is compared, on the line of the modes. */
  title?: string;
  /** How it opens; side by side unless the caller knows better. */
  opensOn?: Mode;
  /**
   * Draws the place of each side, and the one place (`null`) both share in Swipe and Onion: two recordings of one window
   * keep its shape while a picture is on its way, and their sizes say nothing.
   */
  frame?: (side: 'before' | 'after' | null, content: ImageCompareContent) => React.ReactElement;
  sides?: Readonly<{ before?: ImageCompareSideFacts; after?: ImageCompareSideFacts }>;
  testID?: string;
}>;

function sideReason(side: ImageCompareSide): string | null {
  if (side.kind !== 'noPreview') return null;
  return side.reason === 'loading' ? t('hunkReview.imageLoading') : t('hunkReview.imageNoPreview');
}

/**
 * Changed images compare as images (files lab RV1): Side by side · Swipe · Onion, before / after
 * labelled, one tabular delta line. Added or deleted images are one well with a pill. Each side's
 * typed state comes from the image compare model; a missing side states its reason in its well.
 */
export function ImageCompare(props: ImageCompareProps) {
  const { theme } = useUnistyles();
  const phone = useDeviceType() === 'phone';
  const [mode, setMode] = React.useState<Mode>(props.opensOn ?? 'sideBySide');
  const [beforeSize, setBeforeSize] = React.useState<MediaPictureSize | null>(
    null,
  );
  const [afterSize, setAfterSize] = React.useState<MediaPictureSize | null>(
    null,
  );
  const onBeforeSize = React.useCallback((size: MediaPictureSize) => {
    setBeforeSize(current => current?.width === size.width && current.height === size.height
      ? current : { width: size.width, height: size.height });
  }, []);
  const onAfterSize = React.useCallback((size: MediaPictureSize) => {
    setAfterSize(current => current?.width === size.width && current.height === size.height
      ? current : { width: size.width, height: size.height });
  }, []);
  const both =
    props.before.kind === 'present' && props.after.kind === 'present';
  const single =
    props.before.kind === 'added'
      ? ('after' as const)
      : props.after.kind === 'deleted'
        ? ('before' as const)
        : null;
  const dims = (size: MediaPictureSize | null) =>
    size ? `${size.width} × ${size.height}` : null;
  const bytes = formatBytesDelta(
    props.before.kind === 'present' ? props.before.sizeBytes : null,
    props.after.kind === 'present' ? props.after.sizeBytes : null,
  );
  const { frame } = props;
  const meta = frame ? '' : [
    beforeSize && afterSize
      ? `${dims(beforeSize)} → ${dims(afterSize)}`
      : dims(afterSize ?? beforeSize),
    bytes,
  ]
    .filter(Boolean)
    .join(' · ');

  const well = (side: 'before' | 'after') => {
    const state = side === 'before' ? props.before : props.after;
    if (state.kind === 'unavailable') {
      // The same reason and copy the image body and stage show. A read that did not finish is the
      // only one with Retry (and its cause behind Details); the others are one quiet line.
      const card = previewUnavailableCard(state.reason, props.filePath.split('/').pop() || props.filePath);
      return (
        <SurfaceStateCard
          testID={`image-compare-${side}-state`}
          kind={card.kind}
          size={card.retryable ? 'details' : 'line'}
          title={card.title}
          {...(card.reason ? { reason: card.reason } : {})}
          {...(card.diagnosticCode ? { diagnosticCode: card.diagnosticCode } : {})}
          {...(card.retryable && props.onRetry
            ? { action: { label: t('common.retry'), onPress: () => props.onRetry?.(side), testID: `image-compare-${side}-retry` } }
            : {})}
        />
      );
    }
    if (state.kind === 'without') {
      return (
        <SurfaceStateCard
          testID={`image-compare-${side}-state`}
          kind={state.state}
          size="line"
          title={state.words}
          {...(state.onRetry ? { action: { label: t('common.retry'), onPress: state.onRetry, testID: `image-compare-${side}-retry` } } : {})}
        />
      );
    }
    const reason = sideReason(state);
    if (reason) {
      return (
        <SurfaceStateCard
          testID={`image-compare-${side}-state`}
          kind="empty"
          size="line"
          title={reason}
        />
      );
    }
    return (
      <ImageWell
        testID={`image-compare-${side}`}
        kind={props.kind}
        title={`${side === 'before' ? t('hunkReview.imageBefore') : t('hunkReview.imageAfter')} · ${props.filePath}`}
        source={
          side === 'before' ? props.beforePreviewInput : props.afterPreviewInput
        }
        alphaCapable={props.alphaCapable}
        layout="inline"
        onImageInfo={side === 'before' ? onBeforeSize : onAfterSize}
        {...(props.onOpenStage
          ? { onOpenStage: () => props.onOpenStage?.(side) }
          : {})}
      />
    );
  };
  const framed = (side: 'before' | 'after'): ImageCompareContent => {
    const state = side === 'before' ? props.before : props.after;
    if (state.kind !== 'present') return state.kind === 'noPreview' && state.reason === 'loading' ? () => well(side) : well(side);
    return box => <MediaPicture testID={`image-compare-${side}`} kind={props.kind} uri={state.uri} size={box}
      accessibilityLabel={`${side === 'before' ? t('hunkReview.imageBefore') : t('hunkReview.imageAfter')} · ${props.filePath}`} />;
  };
  const name = (side: 'before' | 'after') => (
    <Text
      variant="meta"
      numberOfLines={1}
      style={{ color: theme.colors.text.tertiary }}
    >
      <Text
        variant="meta"
        emphasis="semiBold"
        style={{ color: theme.colors.text.secondary }}
      >
        {side === 'before'
          ? t('hunkReview.imageBefore')
          : t('hunkReview.imageAfter')}
      </Text>
      {(side === 'before' ? props.beforeLabel : props.afterLabel)
        ? ` · ${side === 'before' ? props.beforeLabel : props.afterLabel}`
        : ''}
    </Text>
  );
  const label = (side: 'before' | 'after') => props.sides ? (
    <View style={styles.caption}>
      {props.sides[side]?.mark}
      <Text variant="body" emphasis="semiBold" style={{ color: theme.colors.text.primary }}>
        {side === 'before' ? t('hunkReview.imageBefore') : t('hunkReview.imageAfter')}
      </Text>
      {props.sides[side]?.detail}
      {props.sides[side]?.action ? <View style={styles.captionAction}>{props.sides[side]?.action}</View> : null}
    </View>
  ) : name(side);

  if (single) {
    return (
      <View testID={props.testID} style={styles.root}>
        <View style={styles.modes}>
          <StatusPill
            variant="neutral"
            label={
              single === 'after'
                ? t('hunkReview.imageAdded')
                : t('hunkReview.imageDeleted')
            }
          />
          <View style={styles.grow} />
          {meta ? (
            <Text
              variant="meta"
              style={[styles.tabular, { color: theme.colors.text.tertiary }]}
            >
              {meta}
            </Text>
          ) : null}
        </View>
        <View
          style={[
            styles.wellFrame,
            { backgroundColor: theme.colors.surface.inset },
          ]}
        >
          {well(single)}
        </View>
      </View>
    );
  }

  return (
    <View testID={props.testID} style={styles.root}>
      <View style={styles.modes}>
        {props.title ? (
          <Text variant="label" emphasis="semiBold" numberOfLines={2} testID="image-compare-title" style={[styles.title, { color: theme.colors.text.primary }]}>
            {props.title}
          </Text>
        ) : null}
        <SegmentedTabBar<Mode>
          tabs={[
            { id: 'sideBySide', label: t('hunkReview.imageSideBySide') },
            { id: 'swipe', label: t('hunkReview.imageSwipe'), disabled: !both },
            { id: 'onion', label: t('hunkReview.imageOnion'), disabled: !both },
          ]}
          activeTabId={both ? mode : 'sideBySide'}
          onSelectTab={setMode}
          compact
          segmentSizing={frame && phone ? 'equal' : 'content'}
          role="radiogroup"
          accessibilityLabel={t('hunkReview.imageModeA11y')}
          testIDPrefix="image-compare-mode"
        />
        {props.title ? null : <View style={styles.grow} />}
        {meta && !phone ? (
          <Text
            variant="meta"
            numberOfLines={1}
            style={[styles.tabular, { color: theme.colors.text.tertiary }]}
          >
            {meta}
          </Text>
        ) : null}
      </View>
      {meta && phone ? (
        <Text
          variant="meta"
          style={[styles.tabular, { color: theme.colors.text.tertiary }]}
        >
          {meta}
        </Text>
      ) : null}
      {mode === 'sideBySide' || !both ? (
        <View style={[styles.sides, frame ? styles.sidesApart : null, phone ? styles.sidesStacked : null]}>
          {(['before', 'after'] as const).map((side) => (
            <View key={side} style={[styles.side, phone ? null : styles.sideInRow]}>
              {label(side)}
              {frame ? frame(side, framed(side)) : (
                <View style={[styles.wellFrame, { backgroundColor: theme.colors.surface.inset }]}>
                  {well(side)}
                </View>
              )}
              {props.sides?.[side]?.note ? <View style={styles.note}>{props.sides[side]?.note}</View> : null}
            </View>
          ))}
        </View>
      ) : (
        <>
        <LayeredCompare
          mode={mode}
          kind={props.kind}
          alphaCapable={props.alphaCapable}
          beforeUri={props.before.kind === 'present' ? props.before.uri : ''}
          afterUri={props.after.kind === 'present' ? props.after.uri : ''}
          size={beforeSize ?? afterSize}
          frame={frame}
          onBeforeSize={onBeforeSize}
          onAfterSize={onAfterSize}
        />
        {props.sides ? (
          <View style={[styles.sides, styles.sidesApart]}>
            {(['before', 'after'] as const).map((side) => (
              <View key={side} style={[styles.side, styles.sideInRow]}>
                {label(side)}
                {props.sides?.[side]?.note ? <View style={styles.note}>{props.sides[side]?.note}</View> : null}
              </View>
            ))}
          </View>
        ) : null}
        </>
      )}
    </View>
  );
}

function LayeredCompare(
  props: Readonly<{
    mode: 'swipe' | 'onion';
    kind: 'image' | 'svg';
    alphaCapable: boolean;
    beforeUri: string;
    afterUri: string;
    size: MediaPictureSize | null;
    frame: ImageCompareProps['frame'];
    onBeforeSize: (size: MediaPictureSize) => void;
    onAfterSize: (size: MediaPictureSize) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const { frame, size, ...rest } = props;
  const [width, setWidth] = React.useState(0);
  const [opacity, setOpacity] = React.useState(50);
  const aspect = size ? size.height / Math.max(1, size.width) : 1;
  const pictures = (box: MediaPictureSize) => <LayeredPictures {...rest} box={box} opacity={opacity} />;
  return (
    <View style={styles.layered}>
      {frame ? frame(null, pictures) : <View
        onLayout={(event: LayoutChangeEvent) =>
          setWidth(Math.round(event.nativeEvent.layout.width))
        }
        style={[
          styles.wellFrame,
          { backgroundColor: theme.colors.surface.inset },
        ]}
      >
        {width > 0 ? pictures({ width, height: Math.round(width * aspect) }) : (
          <View style={styles.placeholder} />
        )}
      </View>}
      {props.mode === 'onion' ? (
        <Slider
          value={opacity}
          min={0}
          max={100}
          step={1}
          onValueChange={setOpacity}
          onValuePreview={(next) => { if (next !== undefined) setOpacity(next); }}
          accessibilityLabel={t('hunkReview.imageBlend')}
          formatValueText={(value) => `${Math.round(value)}%`}
          leading={
            <Text variant="meta" style={{ color: theme.colors.text.secondary }}>
              {t('hunkReview.imageBefore')}
            </Text>
          }
          trailing={
            <Text variant="meta" style={{ color: theme.colors.text.secondary }}>
              {t('hunkReview.imageAfter')}
            </Text>
          }
        />
      ) : null}
    </View>
  );
}

/** Both pictures over each other at one size, revealed by the divider or by fading. */
function LayeredPictures(
  props: Readonly<{
    mode: 'swipe' | 'onion';
    kind: 'image' | 'svg';
    alphaCapable: boolean;
    beforeUri: string;
    afterUri: string;
    box: MediaPictureSize;
    opacity: number;
    onBeforeSize: (size: MediaPictureSize) => void;
    onAfterSize: (size: MediaPictureSize) => void;
  }>,
) {
  const { theme } = useUnistyles();
  const { height, width } = props.box;
  const [x] = React.useState(() => new Animated.Value(0));
  const negX = React.useMemo(() => Animated.multiply(x, -1), [x]);
  const clipAnimatedStyle = React.useMemo(
    () => ([styles.clip, { width, transform: [{ translateX: x }] }]),
    [width, x],
  );
  const innerAnimatedStyle = React.useMemo(
    () => ({ width, height, transform: [{ translateX: negX }] }),
    [height, width, negX],
  );
  const dividerAnimatedStyle = React.useMemo(
    () => [styles.divider, { transform: [{ translateX: x }] }],
    [x],
  );
  const position = React.useRef(0.5);
  const start = React.useRef(0);
  React.useEffect(() => {
    x.setValue(width * position.current);
  }, [width, x]);
  const moveDivider = React.useCallback((next: number) => {
    if (width <= 0) return;
    position.current = Math.min(1, Math.max(0, next));
    x.setValue(position.current * width);
  }, [width, x]);
  const webValue = React.useMemo(() => Platform.OS === 'web' && width > 0
    ? x.interpolate({ inputRange: [0, width], outputRange: [0, 100] })
    : undefined, [width, x]);
  const pan = React.useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          start.current = position.current;
        },
        onPanResponderMove: (_event, gesture) => {
          if (width > 0) moveDivider(start.current + gesture.dx / width);
        },
      }),
    [moveDivider, width],
  );
  const picture = (uri: string, onSize: (size: MediaPictureSize) => void) => (
    <MediaPicture
      kind={props.kind}
      uri={uri}
      size={props.box}
      onIntrinsicSize={onSize}
    />
  );
  return (
    <View style={[props.box, styles.stack]}>
      {props.alphaCapable ? (
        <HappierImageCheckerboard color={theme.colors.text.primary} />
      ) : null}
      <View style={StyleSheet.absoluteFill}>
        {picture(props.beforeUri, props.onBeforeSize)}
      </View>
      {props.mode === 'onion' ? (
        <View
          style={[StyleSheet.absoluteFill, { opacity: props.opacity / 100 }]}
        >
          {picture(props.afterUri, props.onAfterSize)}
        </View>
      ) : (
        <>
          {/* After is revealed by a translated clip, never by resizing: compositor-only, 1:1 with the finger. */}
          <Animated.View style={clipAnimatedStyle}>
            <Animated.View style={innerAnimatedStyle}>
              {picture(props.afterUri, props.onAfterSize)}
            </Animated.View>
          </Animated.View>
          <Animated.View
            {...pan.panHandlers}
            {...webSliderInput({ min: 0, max: 100, step: 5, getValue: () => position.current * 100, onChange: (value) => moveDivider(value / 100) })}
            aria-valuenow={webValue}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel={t('hunkReview.imageSwipe')}
            accessibilityActions={[
              { name: 'increment' },
              { name: 'decrement' },
            ]}
            onAccessibilityAction={(event) =>
              moveDivider(
                position.current + (event.nativeEvent.actionName === 'increment'
                  ? 0.05
                  : -0.05),
              )
            }
            style={dividerAnimatedStyle}
          >
            <View
              style={[
                styles.dividerLine,
                { backgroundColor: theme.colors.text.primary },
              ]}
            />
          </Animated.View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: {
    gap: theme.space.s12,
    paddingHorizontal: theme.space.s16,
    paddingVertical: theme.space.s12,
  },
  modes: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
  grow: {
    flex: 1,
  },
  title: {
    flex: 1,
    minWidth: 0,
  },
  caption: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
    minHeight: 28,
  },
  captionAction: {
    marginLeft: 'auto',
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  sides: {
    flexDirection: 'row',
    gap: theme.space.s12,
  },
  sidesApart: {
    gap: theme.space.s16,
  },
  sidesStacked: {
    flexDirection: 'column',
  },
  side: {
    minWidth: 0,
    gap: theme.space.s6,
  },
  // Stacked on a phone, each side keeps its own height; only a row shares the width.
  sideInRow: {
    flex: 1,
  },
  wellFrame: {
    borderRadius: theme.borderRadius.md,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 120,
  },
  layered: {
    gap: theme.space.s12,
  },
  // A drag moves the divider; it never selects the pictures.
  stack: {
    overflow: 'hidden',
    userSelect: 'none',
  },
  note: {
    marginTop: theme.space.s4,
  },
  clip: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    overflow: 'hidden',
  },
  divider: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: -22,
    width: 44,
    alignItems: 'center',
  },
  // An edge of the page's own color keeps it visible on a picture as light, or as dark, as itself.
  dividerLine: {
    width: 4,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: theme.colors.surface.base,
    flex: 1,
    opacity: 0.8,
  },
  placeholder: {
    height: 240,
  },
}));
