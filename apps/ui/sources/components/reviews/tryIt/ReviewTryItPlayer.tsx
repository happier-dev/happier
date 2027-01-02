import * as React from 'react';
import { Platform, View, type AccessibilityActionEvent, type GestureResponderEvent, type StyleProp, type ViewStyle } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { ScopedTheme, StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ReviewTryItRecordingV1, ReviewTryItTargetV1, ReviewTryItVerdictV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { describeNamedBrowserSize } from '@/components/browser/browserSizePresentation';
import { describeRecordingEnd } from '@/components/browser/recording/describeRecordingEnd';
import { useRecordingClockSeconds, type RecordingClock } from '@/components/screenCapture/recording/recordingClock';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { useWidthBeforePaint } from '@/components/ui/layout/useWidthBeforePaint';
import { useFilePreviewSource, type FilePreviewSource, type UseFilePreviewSourceInput } from '@/components/ui/media/useFilePreviewSource';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { formatPlaybackTime, type FilePageMediaInfo } from '@/components/workspaces/files/file/filePageMediaFacts';
import { HeldVideoPlayer } from '@/components/workspaces/files/file/HeldVideoPlayer';
import type { MediaPlayerVideoControls } from '@/components/workspaces/files/file/videoFrameAccess.types';
import { useMediaPlaybackLifecycle } from '@/components/workspaces/files/file/useMediaPlaybackLifecycle';
import { Typography } from '@/constants/Typography';
import { readReviewRecordingFile } from '@/sync/api/session/readReviewRecordingFile';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { usePresentationWindowDimensions } from '@/utils/platform/responsive';

import type { TryItPlayback } from './tryItPlayback';
import { readTryItDuration, type TryItIdle, type TryItTimeline } from './tryItReport';

/** Lab `q-card`: the stage's own geometry; nothing else on the surface shares these lengths. */
const STAGE_RATIO = 0.625;
const PORTRAIT_STAGE_RATIO = 0.8;
const STAGE_PADDING = 16;
const FRAME_BAR_HEIGHT = 28;
/** A phone's stage gives its room to the picture. */
const COMPACT_STAGE_MAX_WIDTH = 500;
const COMPACT_STAGE_PADDING = 10;
const COMPACT_FRAME_BAR_HEIGHT = 24;
/** The address gives way to the window's size: first cut short, then gone. */
const FRAME_ADDRESS_MIN_WIDTH = 240;
const DEFAULT_VIEWPORT = { width: 1440, height: 900 } as const;
export const CONTROLS_HEIGHT = 46;
const PLAY_SIZE = 30;
const TRACK_HEIGHT = 8;
const KNOB_SIZE = 16;
const NUDGE_MS = 5_000;
/** Lab `idle`: thin diagonal strokes inside the track. */
const HATCH = { inset: 2, stroke: 2, step: 7 } as const;

/** What the decoder said of the clip at `uri`. */
export type TryItMeasured = Readonly<{ uri: string; durationMs: number; size?: Readonly<{ width: number; height: number }> }>;

/** One expectation's part of the recording, and where it broke. */
export type TryItTrackPart = Readonly<{ key: string; startMs: number; endMs: number; verdict: ReviewTryItVerdictV1; breakMs: number | null }>;

/** A tester's recording, read from the computer that keeps its Session; `null` media was never kept. */
export function useTryItRecordingMedia(recording: ReviewTryItRecordingV1 | null, lifetime: ServerAccountScopeLifetime | null, enabled: boolean) {
  const media = recording?.mediaRef ?? null;
  const sessionId = recording?.sessionId ?? null;
  const mediaId = media?.mediaId ?? null;
  const recordingId = recording?.recordingId ?? null;
  const source = React.useMemo((): FilePreviewSource => sessionId && mediaId && recordingId && lifetime
    ? { kind: 'resource',
      id: JSON.stringify(['review-recording', lifetime.scope.serverId, lifetime.scope.accountId, sessionId, recordingId, mediaId]),
      name: mediaId, lifetime,
      resolveWorkspaceFile: signal => readReviewRecordingFile({ lifetime, sessionId, recordingId, mediaId, signal }) }
    : { kind: 'uri', uri: '' }, [lifetime, mediaId, recordingId, sessionId]);
  return useRecordingMedia(source, { cacheKey: mediaId, mimeType: media?.mimeType ?? null, sizeBytes: media?.sizeBytes ?? null }, enabled);
}

/** The bytes of one kept recording, held while a player shows it. A source without a resource stands for no recording. */
export function useRecordingMedia(source: FilePreviewSource, facts: Readonly<{ cacheKey: string | null; mimeType: string | null; sizeBytes: number | null }>, enabled: boolean) {
  const { cacheKey, mimeType, sizeBytes } = facts;
  const [retryCount, retry] = React.useReducer((count: number) => count + 1, 0);
  const preview = useFilePreviewSource({ enabled: enabled && source.kind === 'resource', source, cacheKey, mimeType, sizeBytes, retryCount });
  return React.useMemo(() => ({ uri: preview.status === 'loaded' ? preview.uri : null, failed: preview.status === 'error', retry,
    /** The same media for the App's full-screen viewer. */
    source: { enabled: true, source, cacheKey, mimeType, sizeBytes, retryCount } satisfies UseFilePreviewSourceInput }),
    [cacheKey, mimeType, preview.status, preview.uri, retryCount, sizeBytes, source]);
}

/** The recording inside the thing it was tried on, and the controls that move through it. */
export const ReviewTryItPlayer = React.memo(function ReviewTryItPlayer(props: Readonly<{
  recording: TryItTimeline;
  target: ReviewTryItTargetV1 | undefined;
  address: string | null;
  title: string;
  media: ReturnType<typeof useRecordingMedia>;
  playback: TryItPlayback;
  parts: readonly TryItTrackPart[];
  idle: readonly TryItIdle[];
  isActive: boolean;
  /** This is the player the person looks at: it drives the playhead. The other one stands behind it. */
  leads: boolean;
  /** Where a recording that stopped early ends, while the step on screen comes after it. */
  endedAtMs: number | null;
  narrow: boolean;
  maxStageHeight?: number;
  screenRef?: React.Ref<View>;
  onExpand?: () => void;
  /** What the decoder says of a recording whose own facts leave it out. */
  onMeasured?: (measured: TryItMeasured) => void;
}>) {
  const { endedAtMs, media, onMeasured, playback, recording, target } = props;
  const [compact, setCompact] = React.useState(true);
  // What the player says holds for the clip it said it of, not for the next tester's.
  const [undecodable, setUndecodable] = React.useState<string | null>(null);
  const [measured, setMeasured] = React.useState<TryItMeasured | null>(null);
  const onDuration = React.useCallback((next: TryItMeasured) => { setMeasured(next); onMeasured?.(next); }, [onMeasured]);
  const lifecycle = useMediaPlaybackLifecycle({ isActive: props.isActive, isFullscreen: false, pause: playback.pause });
  const failed = media.failed || media.uri !== null && undecodable === media.uri;
  const durationMs = recording.durationMs ?? (measured?.uri === media.uri ? measured?.durationMs : undefined) ?? Math.max(0, ...recording.chapters.map(chapter => chapter.endOffsetMs));
  // Asked to be watched, the part that was recorded gets the controls; the next step past its end takes them again.
  const [watched, setWatched] = React.useState<number | null>(null);
  if (watched !== null && endedAtMs === null) setWatched(null);
  const disabled = failed || !media.uri;
  return <>
    <TryItWindow target={target} address={props.address} maxStageHeight={props.maxStageHeight} style={styles.stageLine} screenRef={props.screenRef} arrangement={props.narrow} onCompact={setCompact} testID="review-try-it:stage">
          {failed ? <SurfaceStateCard kind="error" size="line" testID="review-try-it:recording-failed" title={t('reviewWalkthrough.detail.tryIt.recordingFailed')}
            action={{ label: t('common.retry'), onPress: () => { setUndecodable(null); media.retry(); } }} />
            : media.uri ? <TryItVideo key={media.uri} uri={media.uri} title={props.title} playback={playback} isActive={lifecycle.enabled} leads={props.leads}
              onError={setUndecodable} onDuration={onDuration} />
              : <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />}
    </TryItWindow>
    {endedAtMs !== null && watched !== endedAtMs ? <View style={[styles.ended, props.narrow ? styles.endedNarrow : null]}>
      <View style={props.narrow ? styles.endedWordsNarrow : styles.endedWords}><SurfaceStateCard kind="warning" size="line" testID="review-try-it:partial-recording"
        title={t('reviewWalkthrough.detail.tryIt.partialRecording', { time: formatPlaybackTime(endedAtMs / 1000) })} reason={describeRecordingEnd(recording.outcomeReason)} /></View>
      <RoundButton size="small" display="secondary" testID="review-try-it:watch" disabled={disabled}
        leading={<Icon name="play" weight="fill" size={12} />} title={t('reviewWalkthrough.detail.tryIt.watchUpTo', { time: formatPlaybackTime(endedAtMs / 1000) })}
        onPress={() => { setWatched(endedAtMs); playback.seek(0); playback.toggle(); }} />
    </View> : <Controls playback={playback} durationMs={durationMs} parts={props.parts} idle={props.idle} disabled={disabled} narrow={props.narrow} compact={compact} onExpand={props.onExpand} />}
  </>;
});

function TryItVideo(props: Readonly<{ uri: string; title: string; playback: TryItPlayback; isActive: boolean; leads: boolean; onError: (uri: string) => void; onDuration: (measured: TryItMeasured) => void }>) {
  const { leads, onDuration, onError, playback, uri } = props;
  const [controls, setControls] = React.useState<MediaPlayerVideoControls | null>(null);
  React.useLayoutEffect(() => {
    if (!controls || !leads) return;
    playback.attach(controls);
    return () => playback.detach(controls);
  }, [controls, leads, playback]);
  // Where the person already stands when the recording arrives; the player opens there, not at its first frame.
  const [initialTimeSeconds] = React.useState(() => playback.clock.read() / 1000);
  return <HeldVideoPlayer uri={props.uri} title={props.title} chrome="none" isActive={props.isActive} initialTimeSeconds={initialTimeSeconds}
    onVideoControls={setControls} onError={React.useCallback(() => onError(uri), [onError, uri])}
    onMediaInfo={React.useCallback((info: FilePageMediaInfo) => onDuration({ uri, durationMs: info.durationSeconds * 1000,
      ...(info.width && info.height ? { size: { width: info.width, height: info.height } } : {}) }), [onDuration, uri])} />;
}

/** Lab `q-stage`: the window the tester saw, as large as its place allows. What it shows is drawn into the picture's box. */
export function TryItWindow(props: Readonly<{
  target: ReviewTryItTargetV1 | undefined; address: string | null; maxStageHeight?: number; style?: StyleProp<ViewStyle>; screenRef?: React.Ref<View>;
  /** Whether its place is a narrow one, for what stands under it. */
  onCompact?: (compact: boolean) => void; testID?: string;
  /** Whether it has the whole width or shares it, where that can change. */
  arrangement?: boolean;
  /** Only its place, for the words that stand where it has nothing to show. */
  empty?: boolean;
  children: React.ReactNode | ((box: Readonly<{ width: number; height: number }>) => React.ReactNode);
}>) {
  const { children, onCompact, target } = props;
  const { width: measuredWidth, ref, onLayout } = useWidthBeforePaint(props.arrangement);
  const stageWidth = measuredWidth ?? 0;
  const viewport = target?.viewport ?? DEFAULT_VIEWPORT;
  const compact = stageWidth < COMPACT_STAGE_MAX_WIDTH;
  React.useLayoutEffect(() => onCompact?.(compact), [compact, onCompact]);
  const padding = compact ? COMPACT_STAGE_PADDING : STAGE_PADDING;
  const barHeight = target?.kind === 'simulator' ? 0 : compact ? COMPACT_FRAME_BAR_HEIGHT : FRAME_BAR_HEIGHT;
  const stageHeight = Math.min(props.maxStageHeight ?? Infinity, Math.round(stageWidth * (viewport.width < viewport.height ? PORTRAIT_STAGE_RATIO : STAGE_RATIO)));
  const width = Math.max(0, Math.floor(Math.min(stageWidth - padding * 2,
    (stageHeight - padding * 2 - barHeight) * (viewport.width / viewport.height))));
  const height = Math.floor(width * (viewport.height / viewport.width));
  return <View style={[styles.stage, props.style, { height: stageHeight }]} ref={ref} onLayout={onLayout} testID={props.testID}>
    {props.empty && typeof children !== 'function' ? children : width > 0 ? <View style={[styles.frame, target?.kind === 'simulator' ? styles.phone : null, { width, height: height + barHeight }]}>
      {barHeight > 0 ? <FrameBar height={barHeight} compact={compact} target={target} address={props.address} upright={viewport.width < viewport.height} showAddress={width >= FRAME_ADDRESS_MIN_WIDTH} /> : null}
      <View ref={props.screenRef} collapsable={false} style={styles.screen}>
        {typeof children === 'function' ? children({ width, height }) : children}
      </View>
    </View> : null}
  </View>;
}

/** The window the tester saw: a browser with the app's address, or a computer's window. */
function FrameBar(props: Readonly<{ height: number; compact: boolean; target: ReviewTryItTargetV1 | undefined; address: string | null; upright: boolean; showAddress: boolean }>) {
  const { target } = props;
  const shownAddress = target?.kind === 'browser' && props.showAddress ? props.address : null;
  // An upright screen's frame is narrow on a wide stage too.
  const narrow = props.compact || props.upright;
  return <View style={[styles.bar, { height: props.height }]}>
    <View style={[styles.dots, narrow ? styles.barEndFit : null]}>{props.upright ? null : <><View style={styles.dot} /><View style={styles.dot} /><View style={styles.dot} /></>}</View>
    <View style={[styles.addressRoom, narrow ? styles.addressRoomCompact : null]}>
      {shownAddress ? <Text variant="micro" numberOfLines={1} style={styles.address}>{shownAddress}</Text> : null}
    </View>
    <Text variant="micro" numberOfLines={1} style={[styles.size, narrow ? styles.barEndFit : null, narrow && !shownAddress ? styles.sizeAlone : null]}>{target ? tryItTargetLabel(target) : ''}</Text>
  </View>;
}

/** "Browser · 1440 px", or the name the round gave it. As a fact of its own it reads as one phrase: "Browser, 1440 px". */
export function tryItTargetLabel(target: ReviewTryItTargetV1, form: 'facts' | 'phrase' = 'facts'): string {
  const kind = t(`reviewWalkthrough.detail.tryIt.${target.kind}`);
  const width = target.viewport ? t('reviewWalkthrough.detail.tryIt.width', { width: target.viewport.width }) : null;
  return target.label ?? (form === 'phrase' && width ? `${kind}, ${width}` : joinHappierFacts(kind, width));
}

/** One target among several (lab `q-tsw`, `q-mx`): the size by the name it was chosen under, its width beside it, and its mark. A size nobody named is its width. */
export function describeTryItTarget(target: ReviewTryItTargetV1): Readonly<{ name: string; width: string | null; icon: IconName }> {
  const { kind, label, viewport } = target;
  const size = kind === 'browser' && viewport ? describeNamedBrowserSize(viewport) : null;
  const named = label ?? size?.name ?? null;
  const width = viewport ? t('reviewWalkthrough.detail.tryIt.width', { width: viewport.width }) : null;
  return { name: named ?? width ?? t(`reviewWalkthrough.detail.tryIt.${kind}`), width: named ? width : null,
    icon: kind === 'simulator' ? 'device-mobile' : kind === 'computer' ? 'laptop' : size?.icon ?? 'browsers' };
}

/** Lab `q-land`: where its parts stand on the turned screen. */
const TURNED = { controlsInset: 92, controlsBottom: 14, controlsHeight: 44, captionTop: 14, closeLeft: 8, closeTop: 12, closeSize: 34 } as const;

/** Lab `player/expanded` on a phone: only the recording, turned sideways to fill the screen. Steps and decisions stay on the report. */
export function ReviewTryItTurnedPlayer(props: Readonly<{
  recording: TryItTimeline; viewport: ReviewTryItTargetV1['viewport'] | undefined; media: ReturnType<typeof useRecordingMedia>; playback: TryItPlayback;
  parts: readonly TryItTrackPart[]; isActive: boolean; leads: boolean; title: string; caption: string; screenRef: React.Ref<View>; onClose: () => void;
}>) {
  const { media } = props;
  const window = usePresentationWindowDimensions();
  const viewport = props.viewport ?? DEFAULT_VIEWPORT;
  // A phone already held sideways, and a recording that is upright itself, need no turn.
  const turned = window.width < window.height && viewport.width > viewport.height;
  const room = turned ? { width: window.height, height: window.width } : window;
  const width = Math.floor(Math.min(room.width, room.height * (viewport.width / viewport.height)));
  const height = Math.floor(width * (viewport.height / viewport.width));
  return <ScopedTheme name="dark"><View style={[StyleSheet.absoluteFill, styles.turned]}>
    <View style={[styles.turnedRoom, room, turned ? { transform: [{ rotate: '90deg' }] } : null]}>
      <View ref={props.screenRef} collapsable={false} style={{ width, height }}>
        {media.uri ? <TryItVideo uri={media.uri} title={props.title} playback={props.playback} isActive={props.isActive} leads={props.leads} onError={ignore} onDuration={ignore} /> : null}
      </View>
      <View style={styles.turnedCaption} pointerEvents="none"><Text variant="body" numberOfLines={1} style={styles.turnedWords}>{props.caption}</Text></View>
      <View style={styles.turnedClose}><IconButton variant="plain" size={TURNED.closeSize} iconName="x" testID="review-try-it:big:close" accessibilityLabel={t('common.close')} onPress={props.onClose} /></View>
      <View style={styles.turnedControls}><Controls playback={props.playback} durationMs={readTryItDuration(props.recording)} parts={props.parts} idle={NO_IDLE} disabled={!media.uri} narrow compact turned={turned} /></View>
    </View>
  </View></ScopedTheme>;
}
const NO_IDLE: readonly TryItIdle[] = [];
const ignore = () => {};

const Controls = React.memo(function Controls(props: Readonly<{ playback: TryItPlayback; durationMs: number; parts: readonly TryItTrackPart[]; idle: readonly TryItIdle[];
  disabled: boolean; narrow: boolean; compact: boolean; turned?: boolean; onExpand?: () => void }>) {
  const { playback } = props;
  const { theme } = useUnistyles();
  const { playing, skipsIdle, speed } = React.useSyncExternalStore(playback.subscribe, playback.read, playback.read);
  return <View style={[styles.controls, props.narrow && !props.turned ? styles.controlsNarrow : null]}>
    <IconButton fill="primary" size={PLAY_SIZE} testID="review-try-it:play" disabled={props.disabled} onPress={playback.toggle}
      icon={<Icon name={playing ? 'pause' : 'play'} weight="fill" size={12} color={theme.colors.button.primary.tint} />}
      accessibilityLabel={playing ? t('files.viewer.pause') : t('files.viewer.play')} />
    <Readout clock={playback.clock} durationMs={props.durationMs} />
    <Track playback={playback} durationMs={props.durationMs} parts={props.parts} idle={props.idle} turned={props.turned} arrangement={`${props.narrow}:${props.compact}`} />
    {props.compact ? null : <ViewingControl testID="review-try-it:speed" label={`${speed}×`} accessibilityLabel={t('reviewWalkthrough.detail.tryIt.playbackSpeed', { speed })}
      disabled={props.disabled} on onPress={playback.nextSpeed} />}
    {props.narrow || props.idle.length === 0 ? null : <ViewingControl testID="review-try-it:skip-idle" label={t('reviewWalkthrough.detail.tryIt.skipIdle')} scissors
      disabled={props.disabled} on={skipsIdle} checked={skipsIdle} onPress={playback.toggleSkipIdle} />}
    {props.onExpand ? <IconButton variant="plain" size={PLAY_SIZE} testID="review-try-it:full-screen" disabled={props.disabled} onPress={props.onExpand} iconName="corners-out" iconSize={ICON_SIZE.sm}
      accessibilityLabel={t('files.viewer.viewFullScreen')} /> : null}
  </View>;
});

/** Lab `sp1`, `skip`: how the recording is watched, in words on the controls' line. */
function ViewingControl(props: Readonly<{ testID: string; label: string; accessibilityLabel?: string; scissors?: boolean; disabled: boolean; on: boolean; checked?: boolean; onPress: () => void }>) {
  const { theme } = useUnistyles();
  const ink = props.on ? theme.colors.text.secondary : theme.colors.text.tertiary;
  return <HappierPressable testID={props.testID} disabled={props.disabled} accessibilityLabel={props.accessibilityLabel ?? props.label}
    {...(props.checked === undefined ? {} : { accessibilityRole: 'switch' as const, checked: props.checked })} onPress={props.onPress}
    style={state => [styles.viewing, props.disabled ? styles.viewingOff : state.hovered || state.pressed ? styles.viewingHovered : null,
      focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
    {props.scissors ? <Icon name="scissors" size={13} color={ink} /> : null}
    <Text variant="meta" emphasis="medium" style={{ color: ink }}>{props.label}</Text>
  </HappierPressable>;
}

function Readout(props: Readonly<{ clock: RecordingClock; durationMs: number }>) {
  const seconds = useRecordingClockSeconds(props.clock);
  return <View style={styles.readout}>
    <Text variant="body" emphasis="semiBold" style={styles.timeNow}>{formatPlaybackTime(seconds)}</Text>
    <Text variant="body" style={styles.time}>{`/ ${formatPlaybackTime(props.durationMs / 1000)}`}</Text>
  </View>;
}

/** The whole recording, one part per expectation. Dragging it moves the playhead under the finger. */
function Track(props: Readonly<{ playback: TryItPlayback; durationMs: number; parts: readonly TryItTrackPart[]; idle: readonly TryItIdle[]; turned?: boolean;
  /** Which controls share its line. */
  arrangement: string }>) {
  const { playback, durationMs } = props;
  const { width: measuredWidth, ref, onLayout } = useWidthBeforePaint(props.arrangement);
  const width = measuredWidth ?? 0;
  const seconds = useRecordingClockSeconds(playback.clock);
  const span = Math.max(1, durationMs);
  const position = (timeMs: number) => (Math.min(timeMs, span) / span) * 100;
  const scrub = (event: GestureResponderEvent) => {
    // The browser places a finger in the window's directions, not in the turned track's own.
    const along = props.turned && Platform.OS === 'web' ? event.nativeEvent.locationY : event.nativeEvent.locationX;
    if (width > 0) playback.seek(Math.max(0, Math.min(1, along / width)) * span);
  };
  return <View style={styles.track} ref={ref} testID="review-try-it:track" onLayout={onLayout}
    accessible accessibilityRole="adjustable" accessibilityLabel={t('files.viewer.playbackPosition')}
    accessibilityValue={{ min: 0, max: Math.floor(span / 1000), now: seconds, text: formatPlaybackTime(seconds) }}
    accessibilityActions={TRACK_ACTIONS} onAccessibilityAction={(event: AccessibilityActionEvent) => nudgeTryIt(playback, durationMs, event.nativeEvent.actionName === 'increment' ? 1 : -1)}
    onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false} onResponderGrant={scrub} onResponderMove={scrub}>
    <View pointerEvents="none" style={styles.rail}>
      {props.parts.map(part => <View key={part.key} style={[styles.part, part.verdict === 'failed' ? styles.partFailed : part.verdict === 'could_not_do' ? styles.partBlocked : null,
        { left: `${position(part.startMs)}%`, width: `${Math.max(0, position(part.endMs) - position(part.startMs))}%` }]} />)}
      {width > 0 ? props.idle.map(part => <View key={part.fromMs} style={[styles.idle, { left: `${(part.fromMs / span) * 100}%` }]}>
        <Hatch width={((part.toMs - part.fromMs) / span) * width} /></View>) : null}
    </View>
    {props.parts.map(part => part.breakMs === null ? null : <View key={part.key} pointerEvents="none"
      style={[styles.tick, { left: `${position(part.breakMs)}%` }]} />)}
    <Playhead clock={playback.clock} span={span} width={width} />
  </View>;
}

function Hatch(props: Readonly<{ width: number }>) {
  const { theme } = useUnistyles();
  const height = TRACK_HEIGHT - HATCH.inset * 2;
  const strokes = Array.from({ length: Math.ceil((props.width + height) / HATCH.step) }, (_, index) => `M${index * HATCH.step - height} ${height}l${height} ${-height}`).join('');
  return <Svg width={props.width} height={height}><Path d={strokes} stroke={theme.colors.text.primary} strokeOpacity={0.18} strokeWidth={HATCH.stroke} /></Svg>;
}

/** Follows the clock on its own, one pixel at a time. */
function Playhead(props: Readonly<{ clock: RecordingClock; span: number; width: number }>) {
  const read = () => Math.round(Math.min(1, props.clock.read() / props.span) * props.width);
  const x = React.useSyncExternalStore(props.clock.subscribe, read, read);
  return <View pointerEvents="none" style={[styles.knob, { transform: [{ translateX: x - KNOB_SIZE / 2 }] }]} />;
}

export function nudgeTryIt(playback: TryItPlayback, durationMs: number, direction: 1 | -1): void {
  playback.seek(Math.max(0, Math.min(durationMs, playback.clock.read() + direction * NUDGE_MS)));
}

const TRACK_ACTIONS = [{ name: 'increment' }, { name: 'decrement' }] as const;

const styles = StyleSheet.create(theme => ({
  stage: { width: '100%', alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset },
  stageLine: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
  frame: { borderRadius: theme.borderRadius.lg, overflow: 'hidden', backgroundColor: theme.colors.surface.base,
    borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
  phone: { borderRadius: theme.borderRadius.xxl, borderWidth: theme.space.s2, borderColor: theme.colors.border.strong },
  bar: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingHorizontal: theme.space.s10,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
  dots: { flexDirection: 'row', gap: theme.space.s4, flexGrow: 1, flexBasis: 0 },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: theme.colors.border.strong },
  addressRoom: { flexShrink: 1, minWidth: 0 },
  /** A narrow frame has no room for equal ends: the address gives way, the size stays whole. */
  barEndFit: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', maxWidth: '60%' },
  addressRoomCompact: { flexGrow: 1, alignItems: 'center' },
  address: { ...Typography.mono(), color: theme.colors.text.secondary, backgroundColor: theme.colors.surface.inset, borderRadius: theme.borderRadius.sm,
    paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s2, overflow: 'hidden' },
  sizeAlone: { maxWidth: '100%' },
  size: { color: theme.colors.text.secondary, flexGrow: 1, flexBasis: 0, textAlign: 'right' },
  screen: { flex: 1, minHeight: 0, alignItems: 'center', justifyContent: 'center' },
  controls: { height: CONTROLS_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingLeft: theme.space.s14, paddingRight: theme.space.s12 },
  controlsNarrow: { gap: theme.space.s10, paddingLeft: theme.space.s20, paddingRight: 13 },
  readout: { flexDirection: 'row', gap: theme.space.s4 },
  time: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
  timeNow: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  track: { flex: 1, minWidth: 0, height: CONTROLS_HEIGHT, justifyContent: 'center', cursor: 'pointer' },
  rail: { height: TRACK_HEIGHT, borderRadius: TRACK_HEIGHT / 2, overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
  part: { position: 'absolute', top: 0, bottom: 0, borderRadius: 2, backgroundColor: theme.colors.text.primary, opacity: 0.26,
    borderRightWidth: 1, borderRightColor: theme.colors.surface.base },
  partFailed: { backgroundColor: theme.colors.state.danger.foreground, opacity: 0.38 },
  partBlocked: { backgroundColor: theme.colors.state.attention.foreground, opacity: 0.45 },
  idle: { position: 'absolute', top: HATCH.inset, bottom: HATCH.inset, borderRadius: 2, overflow: 'hidden' },
  viewing: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s4, paddingHorizontal: theme.space.s4, paddingVertical: theme.space.s4,
    marginHorizontal: -theme.space.s4, borderRadius: theme.borderRadius.sm },
  viewingHovered: { backgroundColor: theme.colors.surface.hover },
  turned: { backgroundColor: theme.colors.overlay.stageImmersive, alignItems: 'center', justifyContent: 'center' },
  turnedRoom: { flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
  turnedCaption: { position: 'absolute', left: TURNED.controlsInset, top: TURNED.captionTop, maxWidth: '60%', paddingHorizontal: theme.space.s10, paddingVertical: theme.space.s4,
    borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.overlay.stageImmersive, opacity: 0.86 },
  turnedWords: { color: theme.colors.overlay.foreground },
  turnedClose: { position: 'absolute', left: TURNED.closeLeft, top: TURNED.closeTop, borderRadius: TURNED.closeSize / 2, backgroundColor: theme.colors.surface.elevated },
  turnedControls: { position: 'absolute', left: TURNED.controlsInset, right: TURNED.controlsInset, bottom: TURNED.controlsBottom, height: TURNED.controlsHeight,
    justifyContent: 'center', borderRadius: 13, overflow: 'hidden', backgroundColor: theme.colors.surface.elevated },
  viewingOff: { opacity: 0.5 },
  ended: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingRight: theme.space.s16 },
  endedWords: { flex: 1, minWidth: 0 },
  endedNarrow: { flexDirection: 'column', alignItems: 'flex-start', paddingVertical: theme.space.s10, paddingHorizontal: theme.space.s20 },
  endedWordsNarrow: { alignSelf: 'stretch', marginHorizontal: -theme.space.s20 },
  tick: { position: 'absolute', width: 2, height: KNOB_SIZE, borderRadius: 1, backgroundColor: theme.colors.state.danger.foreground },
  knob: { position: 'absolute', left: 0, width: KNOB_SIZE, height: KNOB_SIZE, borderRadius: KNOB_SIZE / 2,
    borderWidth: 2, borderColor: theme.colors.text.primary, backgroundColor: theme.colors.surface.base },
}));
