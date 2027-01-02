import * as React from 'react';
import { Image, ScrollView, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { createElementSlot, useElementSlot, useFillElementSlot, type ElementSlot } from '@/components/ui/layout/elementSlot';
import { useWindowSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { hideStageOrigin } from '@/components/ui/media/stage/hideStageOrigin';
import { useRectFlip, type WindowFlightRect } from '@/components/ui/motion/rectFlight';
import { rectFlipFrame } from '@/components/ui/motion/rectFlipGeometry';
import { measureInWindow } from '@/components/ui/popover/measure';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { KeyboardShortcutContextBridge, useKeyboardShortcutContextSnapshot, type KeyboardShortcutContextSnapshot } from '@/keyboard/KeyboardShortcutProvider';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useModalPortalTarget } from '@/modal/portal/ModalPortalTarget';
import { t } from '@/text';
import { useDeviceType, usePresentationWindowDimensions } from '@/utils/platform/responsive';

import { ReviewTryItShortcuts } from './ReviewTryItShortcuts';
import type { TryItPlayback } from './tryItPlayback';

/** Lab `q-x`: its head's height, and what the card needs under its picture (the controls and a failure with its decision). */
const HEAD_HEIGHT = 56;
const UNDER_PICTURE_HEIGHT = 206;
const MIN_STAGE_HEIGHT = 240;
/** Lab `motion`: grow 260 ms. */
const GROW_MS = 260;

type Picture = Readonly<{ uri: string; width: number; height: number }>;
type Seats = Readonly<{ from: React.RefObject<View | null>; to: React.RefObject<View | null> }>;

/**
 * Lab `player/expanded`: the report's card at window size, not another page. The report draws both cards from its one
 * state; the picture grows from where it stands to where it will be, and Escape runs it backwards.
 */
export function useTryItBigView(input: Readonly<{ title: string; playback: TryItPlayback;
  /** What the caller's card needs under its picture, when it isn't the report's. */
  underPictureHeight?: number }>) {
  const { playback, title, underPictureHeight = UNDER_PICTURE_HEIGHT } = input;
  const [slot] = React.useState(createElementSlot);
  /** What stands at the end of its head. */
  const [actions] = React.useState(createElementSlot);
  /** `leaving`: the picture is on its way back, and the page's own player has it again. */
  const [state, setState] = React.useState<'closed' | 'open' | 'leaving'>('closed');
  const from = React.useRef<View>(null);
  const to = React.useRef<View>(null);
  const keyboard = useKeyboardShortcutContextSnapshot();
  const webPortalTarget = useModalPortalTarget();
  const reducedMotion = useReducedMotionPreference();
  const shown = React.useRef<string | null>(null);
  const opening = React.useRef(false);
  const window = usePresentationWindowDimensions();
  const { theme } = useUnistyles();
  const closeView = React.useRef<(() => void) | null>(null);
  const close = useEventCallback(() => closeView.current?.());

  const leave = useEventCallback(() => {
    if (shown.current) Modal.hide(shown.current);
    shown.current = null;
    closeView.current = null;
    setState('closed');
  });
  /** `flies`: the recording grows into its place; a card without one just appears. */
  const open = useEventCallback(async (options?: Readonly<{ flies?: boolean }>) => {
    if (opening.current || shown.current) return;
    opening.current = true;
    playback.pause();
    const picture = reducedMotion || options?.flies === false ? null : await playback.readFrame();
    // The page may have gone while its picture was read.
    if (!opening.current) return;
    opening.current = false;
    setState('open');
    shown.current = Modal.show({
      component: TryItBigView,
      props: { slot, actions, title, picture, seats: { from, to }, playback, keyboard, registerClose: (next: () => void) => { closeView.current = next; },
        onLeaving: () => setState('leaving'), onLeft: leave },
      ...(webPortalTarget ? { webPortalTarget } : {}),
      chrome: { kind: 'stage', title, testID: 'review-try-it:big' },
      // Escape and Back run the way in backwards; the view leaves once it is there.
      onDismissRequest: reason => { if (reason !== 'shared' || !closeView.current) return true; closeView.current(); return false; },
    });
  });
  React.useEffect(() => () => { opening.current = false; if (shown.current) Modal.hide(shown.current); }, []);
  return { open, close, leave, state, slot, actions, from, to,
    maxStageHeight: Math.max(MIN_STAGE_HEIGHT, window.height - HEAD_HEIGHT - theme.space.s24 - underPictureHeight) };
}

/** Hands the card to the big view while it is open. */
export function FillTryItBigView(props: Readonly<{ slot: ElementSlot; children: React.ReactNode }>) {
  useFillElementSlot(props.slot, props.children);
  return null;
}

type TryItBigViewProps = CustomModalInjectedProps & Readonly<{
  slot: ElementSlot; actions: ElementSlot; title: string; picture: Picture | null; seats: Seats; playback: TryItPlayback; keyboard: KeyboardShortcutContextSnapshot;
  registerClose: (close: () => void) => void; onLeaving: () => void; onLeft: () => void;
}>;

function TryItBigView(props: TryItBigViewProps) {
  const { onLeaving, onLeft, playback, registerClose, seats } = props;
  const card = useElementSlot(props.slot);
  const actions = useElementSlot(props.actions);
  const insets = useWindowSafeAreaInsets();
  const phone = useDeviceType() === 'phone';
  const flip = useRectFlip({ initialProgress: 0, travelMs: GROW_MS });
  /** The picture on its way, placed where it lands. */
  const [flight, setFlight] = React.useState<Readonly<{ uri: string; seat: Seat }> | null>(null);
  const seat = React.useRef<Seat | null>(null);
  const phase = React.useRef<'waiting' | 'open' | 'closing'>('waiting');
  const showPictures = React.useRef<(() => void)[]>([]);
  const uncover = () => { for (const show of showPictures.current.splice(0)) show(); };
  const cover = () => { uncover(); showPictures.current = [seats.from.current, seats.to.current].flatMap(node => node ? [hideStageOrigin(node)] : []); };

  const arrive = useEventCallback(async () => {
    if (phase.current !== 'waiting' || props.picture && !seats.to.current) return;
    phase.current = 'open';
    const [from, to] = await Promise.all([measureInWindow(seats.from.current), measureInWindow(seats.to.current)]);
    if (phase.current !== 'open') return;
    if (!props.picture || !from || !to) { flip.openFrom(null, { x: 0, y: 0, width: 1, height: 1 }); return; }
    seat.current = fit(props.picture, to);
    setFlight({ uri: props.picture.uri, seat: seat.current });
    cover();
    flip.openFrom(fit(props.picture, from).rect, seat.current.rect, () => { uncover(); setFlight(null); });
  });
  const close = useEventCallback(async () => {
    if (phase.current === 'closing') return;
    phase.current = 'closing';
    playback.pause();
    const picture = seat.current ? await playback.readFrame() ?? props.picture : null;
    const [from, to] = picture ? await Promise.all([measureInWindow(seats.from.current), measureInWindow(seats.to.current)]) : [null, null];
    onLeaving();
    if (!picture || !seat.current || !from || !to) { flip.closeTo(null, { onComplete: onLeft }); return; }
    const now = rectFlipFrame(fit(picture, to).rect);
    flip.from.value = now;
    flip.to.value = now;
    setFlight({ uri: picture.uri, seat: seat.current });
    cover();
    flip.closeTo(fit(picture, from).rect, { onComplete: onLeft });
  });
  React.useEffect(() => { registerClose(() => { void close(); }); }, [close, registerClose]);
  React.useEffect(() => () => uncover(), []);

  const pageStyle = useAnimatedStyle(() => ({ opacity: flip.progress.value }), [flip.progress]);
  return <KeyboardShortcutContextBridge snapshot={props.keyboard}><View style={StyleSheet.absoluteFill}>
    <Animated.View style={[StyleSheet.absoluteFill, styles.page, phone ? null : { paddingTop: insets.top, ...(insets.bottom > 0 ? { paddingBottom: insets.bottom } : {}) }, pageStyle]}>
      {phone ? <View style={StyleSheet.absoluteFill} onLayout={() => { void arrive(); }}>{card}</View> : <><View style={styles.head}>
        <IconButton variant="plain" iconName="x" testID="review-try-it:big:close" accessibilityLabel={t('common.close')} onPress={() => { void close(); }} />
        <Text variant="label" emphasis="semiBold" numberOfLines={1} accessibilityRole="header" style={styles.title}>{props.title}</Text>
        <ReviewTryItShortcuts testID="review-try-it:big:shortcuts" />
        {actions}
      </View>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.body} onLayout={() => { void arrive(); }}>
        <View onLayout={() => { void arrive(); }}>{card}</View>
      </ScrollView></>}
    </Animated.View>
    {flight ? <PictureInFlight flip={flip} uri={flight.uri} seat={flight.seat} /> : null}
  </View></KeyboardShortcutContextBridge>;
}

/** The picture keeps its shape and turns with the way it goes, so both ends show it whole. It mounts with its seat: no frame is drawn from another one. */
function PictureInFlight(props: Readonly<{ flip: Pick<ReturnType<typeof useRectFlip>, 'frame' | 'progress'>; uri: string; seat: Seat }>) {
  const { frame, progress } = props.flip;
  const { rect: rest, turned } = props.seat;
  const flightStyle = useAnimatedStyle(() => {
    const rect = frame.value.imageRect;
    return { transform: [
      { translateX: rect.x + rect.width / 2 - rest.x - rest.width / 2 },
      { translateY: rect.y + rect.height / 2 - rest.y - rest.height / 2 },
      { scale: rect.width / rest.width },
      { rotate: `${turned ? progress.value * 90 : 0}deg` },
    ] };
  }, [frame, progress, rest, turned]);
  return <Animated.View pointerEvents="none" testID="review-try-it:flight"
    style={[{ position: 'absolute', left: rest.x, top: rest.y, width: rest.width, height: rest.height }, flightStyle]}>
    <Image source={{ uri: props.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" accessible={false} />
  </Animated.View>;
}

/** Where the picture stands before it is turned, and whether it is. */
type Seat = Readonly<{ rect: WindowFlightRect; turned: boolean }>;

/** Where the whole picture stands inside its screen. A screen that lies across it was turned by a phone. */
function fit(picture: Picture, screen: WindowFlightRect): Seat {
  const turned = (screen.width < screen.height) !== (picture.width < picture.height);
  const across = turned ? { width: screen.height, height: screen.width } : screen;
  const scale = Math.min(across.width / picture.width, across.height / picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  return { rect: { x: screen.x + (screen.width - width) / 2, y: screen.y + (screen.height - height) / 2, width, height }, turned };
}

const styles = StyleSheet.create(theme => ({
  page: { backgroundColor: theme.colors.background.canvas },
  head: { height: HEAD_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingLeft: theme.space.s16, paddingRight: theme.space.s24 },
  title: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
  scroll: { flex: 1 },
  body: { paddingHorizontal: theme.space.s24, paddingBottom: theme.space.s24 },
}));
