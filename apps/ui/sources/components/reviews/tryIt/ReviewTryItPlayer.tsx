import * as React from 'react';
import { View, type AccessibilityActionEvent, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { ReviewTryItRecordingV1, ReviewTryItTargetV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { useRecordingClockSeconds, type RecordingClock } from '@/components/screenCapture/recording/recordingClock';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { useMediaStage } from '@/components/ui/media/stage/useMediaStage';
import { useFilePreviewSource, type FilePreviewSource, type UseFilePreviewSourceInput } from '@/components/ui/media/useFilePreviewSource';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { formatPlaybackTime } from '@/components/workspaces/files/file/filePageMediaFacts';
import { HeldVideoPlayer } from '@/components/workspaces/files/file/HeldVideoPlayer';
import { useMediaPlaybackLifecycle } from '@/components/workspaces/files/file/useMediaPlaybackLifecycle';
import { Typography } from '@/constants/Typography';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { readReviewRecordingFile } from '@/sync/api/session/readReviewRecordingFile';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import type { TryItPlayback } from './tryItPlayback';

/** Lab `q-card`: the stage's own geometry; nothing else on the surface shares these lengths. */
const STAGE_RATIO = 0.625;
const PORTRAIT_STAGE_RATIO = 0.8;
const STAGE_PADDING = 16;
const FRAME_BAR_HEIGHT = 28;
/** A phone's stage gives its room to the picture. */
const COMPACT_STAGE_MAX_WIDTH = 500;
const COMPACT_STAGE_PADDING = 10;
const COMPACT_FRAME_BAR_HEIGHT = 24;
/** A narrower window drops its size, which already stands in the switch and the facts, and keeps its address whole. */
const FRAME_SIZE_MIN_WIDTH = 320;
const DEFAULT_VIEWPORT = { width: 1440, height: 900 } as const;
const CONTROLS_HEIGHT = 46;
const PLAY_SIZE = 30;
const TRACK_HEIGHT = 8;
const KNOB_SIZE = 16;
const NUDGE_MS = 5_000;

/** One expectation's part of the recording, and where it broke. */
export type TryItTrackPart = Readonly<{ key: string; startMs: number; endMs: number; failed: boolean; breakMs: number | null }>;

/** A tester's recording, read from the computer that keeps its Session; `null` media was never kept. */
export function useTryItRecordingMedia(recording: ReviewTryItRecordingV1 | null, lifetime: ServerAccountScopeLifetime | null, enabled: boolean) {
  const media = recording?.mediaRef ?? null;
  const sessionId = recording?.sessionId ?? null;
  const mediaId = media?.mediaId ?? null;
  const [retryCount, retry] = React.useReducer((count: number) => count + 1, 0);
  const recordingId = recording?.recordingId ?? null;
  const source = React.useMemo((): FilePreviewSource => sessionId && mediaId && recordingId && lifetime
    ? { kind: 'resource',
      id: JSON.stringify(['review-recording', lifetime.scope.serverId, lifetime.scope.accountId, sessionId, recordingId, mediaId]),
      name: mediaId, lifetime,
      resolveWorkspaceFile: signal => readReviewRecordingFile({ lifetime, sessionId, recordingId, mediaId, signal }) }
    : { kind: 'uri', uri: '' }, [lifetime, mediaId, recordingId, sessionId]);
  const mimeType = media?.mimeType ?? null;
  const sizeBytes = media?.sizeBytes ?? null;
  const preview = useFilePreviewSource({ enabled: enabled && source.kind === 'resource', source, cacheKey: mediaId, mimeType, sizeBytes, retryCount });
  return React.useMemo(() => ({ uri: preview.status === 'loaded' ? preview.uri : null, failed: preview.status === 'error', retry,
    /** The same media for the App's full-screen viewer. */
    source: { enabled: true, source, cacheKey: mediaId, mimeType, sizeBytes, retryCount } satisfies UseFilePreviewSourceInput }),
    [mediaId, mimeType, preview.status, preview.uri, retryCount, sizeBytes, source]);
}

/** The recording inside the thing it was tried on, and the controls that move through it. */
export const ReviewTryItPlayer = React.memo(function ReviewTryItPlayer(props: Readonly<{
  recording: ReviewTryItRecordingV1;
  target: ReviewTryItTargetV1 | undefined;
  address: string | null;
  title: string;
  media: ReturnType<typeof useTryItRecordingMedia>;
  playback: TryItPlayback;
  parts: readonly TryItTrackPart[];
  isActive: boolean;
}>) {
  const { media, playback, recording, target } = props;
  const [stageWidth, setStageWidth] = React.useState(0);
  // What the player says holds for the clip it said it of, not for the next tester's.
  const [undecodable, setUndecodable] = React.useState<string | null>(null);
  const [measured, setMeasured] = React.useState<Readonly<{ uri: string; durationMs: number }> | null>(null);
  const measure = React.useCallback((event: LayoutChangeEvent) => setStageWidth(Math.round(event.nativeEvent.layout.width)), []);
  const lifecycle = useMediaPlaybackLifecycle({ isActive: props.isActive, isFullscreen: false, pause: playback.pause });
  const failed = media.failed || media.uri !== null && undecodable === media.uri;
  const viewport = target?.viewport ?? DEFAULT_VIEWPORT;
  const compact = stageWidth < COMPACT_STAGE_MAX_WIDTH;
  const padding = compact ? COMPACT_STAGE_PADDING : STAGE_PADDING;
  const barHeight = target?.kind === 'simulator' ? 0 : compact ? COMPACT_FRAME_BAR_HEIGHT : FRAME_BAR_HEIGHT;
  const stageHeight = Math.round(stageWidth * (viewport.width < viewport.height ? PORTRAIT_STAGE_RATIO : STAGE_RATIO));
  const width = Math.max(0, Math.floor(Math.min(stageWidth - padding * 2,
    (stageHeight - padding * 2 - barHeight) * (viewport.width / viewport.height))));
  const height = Math.floor(width * (viewport.height / viewport.width));
  const stage = useMediaStage();
  const openFullScreen = useEventCallback(() => {
    playback.pause();
    stage.open([{ kind: 'video', title: props.title, fileName: `${props.title}.${media.source.mimeType === 'video/webm' ? 'webm' : 'mp4'}`, source: media.source, startSeconds: playback.clock.read() / 1000 }]);
  });
  const durationMs = recording.durationMs ?? (measured?.uri === media.uri ? measured?.durationMs : undefined) ?? Math.max(0, ...recording.chapters.map(chapter => chapter.endOffsetMs));
  return <>
    <View style={[styles.stage, { height: stageHeight }]} onLayout={measure} testID="review-try-it:stage">
      {width > 0 ? <View style={[styles.frame, target?.kind === 'simulator' ? styles.phone : null, { width, height: height + barHeight }]}>
        {barHeight > 0 ? <FrameBar height={barHeight} compact={compact} target={target} address={props.address} upright={viewport.width < viewport.height} showSize={width >= FRAME_SIZE_MIN_WIDTH} /> : null}
        <View style={styles.screen}>
          {failed ? <SurfaceStateCard kind="error" size="line" testID="review-try-it:recording-failed" title={t('reviewWalkthrough.detail.tryIt.recordingFailed')}
            action={{ label: t('common.retry'), onPress: () => { setUndecodable(null); media.retry(); } }} />
            : media.uri ? <TryItVideo key={media.uri} uri={media.uri} title={props.title} playback={playback} isActive={lifecycle.enabled}
              onError={setUndecodable} onDuration={setMeasured} />
              : <SurfaceStateCard kind="loading" size="line" title={t('common.loading')} />}
        </View>
      </View> : null}
    </View>
    <Controls playback={playback} durationMs={durationMs} parts={props.parts} disabled={failed || !media.uri} onFullScreen={openFullScreen} />
  </>;
});

function TryItVideo(props: Readonly<{ uri: string; title: string; playback: TryItPlayback; isActive: boolean; onError: (uri: string) => void; onDuration: (measured: Readonly<{ uri: string; durationMs: number }>) => void }>) {
  const { onDuration, onError, playback, uri } = props;
  // Where the person already stands when the recording arrives; the player opens there, not at its first frame.
  const [initialTimeSeconds] = React.useState(() => playback.clock.read() / 1000);
  return <HeldVideoPlayer uri={props.uri} title={props.title} chrome="none" isActive={props.isActive} initialTimeSeconds={initialTimeSeconds}
    onVideoControls={playback.attach} onError={React.useCallback(() => onError(uri), [onError, uri])}
    onMediaInfo={React.useCallback((info: Readonly<{ durationSeconds: number }>) => onDuration({ uri, durationMs: info.durationSeconds * 1000 }), [onDuration, uri])} />;
}

/** The window the tester saw: a browser with the app's address, or a computer's window. */
function FrameBar(props: Readonly<{ height: number; compact: boolean; target: ReviewTryItTargetV1 | undefined; address: string | null; upright: boolean; showSize: boolean }>) {
  const { target } = props;
  const browser = target?.kind === 'browser';
  return <View style={[styles.bar, { height: props.height }]}>
    <View style={[styles.dots, props.compact ? styles.barEndFit : null]}>{props.upright ? null : <><View style={styles.dot} /><View style={styles.dot} /><View style={styles.dot} /></>}</View>
    <View style={[styles.addressRoom, props.compact ? styles.addressRoomCompact : null]}>
      {browser && props.address ? <Text variant="micro" numberOfLines={1} style={styles.address}>{props.address}</Text> : null}
    </View>
    <Text variant="micro" numberOfLines={1} style={[styles.size, props.compact ? styles.barEndFit : null]}>{target && props.showSize ? tryItTargetLabel(target) : ''}</Text>
  </View>;
}

/** "Browser · 1440 px", or the name the round gave it. */
export function tryItTargetLabel(target: ReviewTryItTargetV1): string {
  return target.label ?? joinHappierFacts(t(`reviewWalkthrough.detail.tryIt.${target.kind}`),
    target.viewport ? t('reviewWalkthrough.detail.tryIt.width', { width: target.viewport.width }) : null);
}

const Controls = React.memo(function Controls(props: Readonly<{ playback: TryItPlayback; durationMs: number; parts: readonly TryItTrackPart[]; disabled: boolean; onFullScreen: () => void }>) {
  const { playback } = props;
  const { theme } = useUnistyles();
  const playing = React.useSyncExternalStore(playback.subscribePlaying, playback.isPlaying, playback.isPlaying);
  return <View style={styles.controls}>
    <IconButton fill="primary" size={PLAY_SIZE} testID="review-try-it:play" disabled={props.disabled} onPress={playback.toggle}
      icon={<Icon name={playing ? 'pause' : 'play'} weight="fill" size={12} color={theme.colors.button.primary.tint} />}
      accessibilityLabel={playing ? t('files.viewer.pause') : t('files.viewer.play')} />
    <Readout clock={playback.clock} durationMs={props.durationMs} />
    <Track playback={playback} durationMs={props.durationMs} parts={props.parts} />
    <IconButton variant="plain" size={PLAY_SIZE} testID="review-try-it:full-screen" disabled={props.disabled} onPress={props.onFullScreen} iconName="arrows-out"
      accessibilityLabel={t('files.viewer.viewFullScreen')} />
  </View>;
});

function Readout(props: Readonly<{ clock: RecordingClock; durationMs: number }>) {
  const seconds = useRecordingClockSeconds(props.clock);
  return <View style={styles.readout}>
    <Text variant="body" emphasis="semiBold" style={styles.timeNow}>{formatPlaybackTime(seconds)}</Text>
    <Text variant="body" style={styles.time}>{`/ ${formatPlaybackTime(props.durationMs / 1000)}`}</Text>
  </View>;
}

/** The whole recording, one part per expectation. Dragging it moves the playhead under the finger. */
function Track(props: Readonly<{ playback: TryItPlayback; durationMs: number; parts: readonly TryItTrackPart[] }>) {
  const { playback, durationMs } = props;
  const [width, setWidth] = React.useState(0);
  const seconds = useRecordingClockSeconds(playback.clock);
  const span = Math.max(1, durationMs);
  const scrub = (event: GestureResponderEvent) => {
    if (width > 0) playback.seek(Math.max(0, Math.min(1, event.nativeEvent.locationX / width)) * span);
  };
  return <View style={styles.track} testID="review-try-it:track" onLayout={event => setWidth(event.nativeEvent.layout.width)}
    accessible accessibilityRole="adjustable" accessibilityLabel={t('files.viewer.playbackPosition')}
    accessibilityValue={{ min: 0, max: Math.floor(span / 1000), now: seconds, text: formatPlaybackTime(seconds) }}
    accessibilityActions={TRACK_ACTIONS} onAccessibilityAction={(event: AccessibilityActionEvent) => nudgeTryIt(playback, durationMs, event.nativeEvent.actionName === 'increment' ? 1 : -1)}
    onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false} onResponderGrant={scrub} onResponderMove={scrub}>
    <View pointerEvents="none" style={styles.rail}>
      {props.parts.map(part => <View key={part.key} style={[styles.part, part.failed ? styles.partFailed : null,
        { left: `${(part.startMs / span) * 100}%`, width: `${(Math.max(0, part.endMs - part.startMs) / span) * 100}%` }]} />)}
    </View>
    {props.parts.map(part => part.breakMs === null ? null : <View key={part.key} pointerEvents="none"
      style={[styles.tick, { left: `${(part.breakMs / span) * 100}%` }]} />)}
    <Playhead clock={playback.clock} span={span} width={width} />
  </View>;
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
  stage: { width: '100%', alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.surface.inset,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: theme.colors.border.default },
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
  size: { color: theme.colors.text.secondary, flexGrow: 1, flexBasis: 0, textAlign: 'right' },
  screen: { flex: 1, minHeight: 0, alignItems: 'center', justifyContent: 'center' },
  controls: { height: CONTROLS_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, paddingLeft: theme.space.s14, paddingRight: theme.space.s12 },
  readout: { flexDirection: 'row', gap: theme.space.s4 },
  time: { color: theme.colors.text.tertiary, fontVariant: ['tabular-nums'] },
  timeNow: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
  track: { flex: 1, minWidth: 0, height: CONTROLS_HEIGHT, justifyContent: 'center', cursor: 'pointer' },
  rail: { height: TRACK_HEIGHT, borderRadius: TRACK_HEIGHT / 2, overflow: 'hidden', backgroundColor: theme.colors.surface.inset },
  part: { position: 'absolute', top: 0, bottom: 0, backgroundColor: theme.colors.text.tertiary, opacity: 0.6,
    borderRightWidth: 1, borderRightColor: theme.colors.surface.base },
  partFailed: { backgroundColor: theme.colors.state.danger.foreground, opacity: 0.45 },
  tick: { position: 'absolute', width: 2, height: KNOB_SIZE, borderRadius: 1, backgroundColor: theme.colors.state.danger.foreground },
  knob: { position: 'absolute', left: 0, width: KNOB_SIZE, height: KNOB_SIZE, borderRadius: KNOB_SIZE / 2,
    borderWidth: 2, borderColor: theme.colors.text.primary, backgroundColor: theme.colors.surface.base },
}));
