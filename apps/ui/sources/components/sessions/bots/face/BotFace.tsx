import * as React from 'react';
import { PixelRatio, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import { PlanetCanvas } from '@/components/atmosphere/PlanetCanvas';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';
import type { BotMotion } from '@happier-dev/protocol/account/settings/accountSettings';

import { botFaceHeroPose, botFaceMoodMouth, type BotFaceMood, type BotFaceMutter } from './botFaceGeometry';
import { BOT_FACE_LOOK_REST, botFaceRestLoop, registerBotFaceBrain, type BotFaceBrainHandle, type BotFaceLook, type BotFaceTurnKind } from './botFaceIdle';
import { BotFaceLoopPlayer } from './BotFaceLoopPlayer';
import { type BotFaceIdentity, type BotFaceStyle } from './botFaceIdentity';
import { useBotFaceDrawings } from './useBotFaceDrawings';
import { botFaceRasterStep, drawBotFaceRaster, type BotFaceRasterDrawing, type BotFaceRasterImage, type BotFaceRasterInput, type BotFaceTurn } from './botFaceRaster';
import { createBotFaceScene } from './botFaceScene';
import { BotFaceRasterView } from './BotFaceRasterView';
import { BOT_FACE_REST, botFaceMotionTokens } from './botFaceMotionTokens';
import { useBotFaceMoment } from './useBotFaceMoment';
import { useBotFaceMotionEligibility } from './useBotFaceMotionEligibility';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { BotFaceMotion, type BotFaceMotionLayers, type BotFaceMotionMoment } from './BotFaceMotion';

/** Up to 32 px a face draws its list form, still; from here up it is a hero with one bounded moment (lab R6). */
export const BOT_FACE_HERO_MIN_SIZE = 48;

export type BotFaceProps = Readonly<{
  identity: BotFaceIdentity;
  style: BotFaceStyle;
  size: number;
  /** The mouth: quiet, working and needs you from `botActivity`; done for the completion moment. */
  mood: BotFaceMood;
  /** Greyscale. Bot identity surfaces keep colour (lab R6: the state is the mouth); only the desktop notch greys a face that is not live. */
  monochrome?: boolean;
  /** Whether the hosting surface is on screen (list viewability, Home near-viewport). Heroes only. */
  visible?: boolean;
  /** Rail/roster life, or only a finite hover/touch perk for ordinary resting rows. */
  motion?: boolean | 'interaction';
  motionMode?: BotMotion;
  completedAt?: number | null;
  failedAt?: number | null;
  marker?: React.ReactNode;
  testID?: string;
  accessibilityLabel?: string;
}>;

type Frame = Readonly<{
  drawRaster: (input: BotFaceRasterInput) => BotFaceRasterImage;
  identity: BotFaceIdentity;
  style: BotFaceStyle;
  size: number;
  mood: BotFaceMood;
  monochrome: boolean;
  theme: 'light' | 'dark';
  dpr: number;
}>;

/**
 * A Living Bot's face: one identity drawn in the chosen style. Dither, Solid and Pixel paint a raster image; Dots and
 * Planet are Brand scenes painted by the canonical PlanetCanvas. Lists are still and redraw only when an input
 * changes; heroes play one moment per appearance or mood change and render zero frames when ineligible.
 */
export const BotFace = React.memo(function BotFace(props: BotFaceProps) {
  const { theme } = useUnistyles();
  const drawRaster = useBotFaceDrawings(props.identity);
  const frame: Frame = {
    drawRaster,
    identity: props.identity,
    style: props.style,
    size: props.size,
    mood: props.mood,
    monochrome: props.monochrome === true,
    theme: theme.dark ? 'dark' : 'light',
    dpr: PixelRatio.get(),
  };
  const themeName = frame.theme, dpr = frame.dpr, monochrome = frame.monochrome;
  // A raster face's resting loop draws each of its looks from the same cached rasters as the live leaf, so the native
  // player paints them all on one surface.
  const loopRaster = React.useMemo(() => {
    const style = props.style;
    if (!isRasterStyle(style)) return undefined;
    const at: Frame = { drawRaster, identity: props.identity, style, size: props.size, mood: props.mood, monochrome, theme: themeName, dpr };
    return (mouth: BotFaceMood, layers: BotFaceMotionLayers): BotFaceRasterDrawing => {
      const { input, pad } = railDrawingInput(at, style, mouth, null, layers);
      return { image: drawRaster(input), pad };
    };
  }, [drawRaster, props.identity, props.style, props.size, props.mood, monochrome, themeName, dpr]);
  return (
    <View
      testID={props.testID}
      accessible={Boolean(props.accessibilityLabel)}
      accessibilityRole={props.accessibilityLabel ? 'image' : undefined}
      accessibilityLabel={props.accessibilityLabel}
      style={{ width: props.size, height: props.size }}
    >
      {props.motion ? (
        <BotFaceMotion mood={props.mood} mode={props.motionMode ?? 'lively'} size={props.size}
          interactionOnly={props.motion === 'interaction'}
          identity={props.identity.seed} {...motionDrawing(frame)}
          marker={props.marker} loopRaster={loopRaster}
          visible={props.visible !== false} completedAt={props.completedAt} failedAt={props.failedAt}>
          {/* A raster face is one leaf whether it rests, turns or plays a moment, so its canvas stays mounted and only
              its drawing changes (a component-type flip here remounted the canvas on every turn and moment). */}
          {(mouth, moment, layers) => isRasterStyle(frame.style)
            ? <BotFacePosed frame={frame} style={frame.style} mouth={mouth} moment={moment} turn={layers.turn} look={layers.look} mutter={layers.mutter} />
            : layers.smile ? <BotFaceLayered frame={{ ...frame, mood: mouth }} smile={layers.smile} mutter={layers.mutter} />
            : <BotFaceStill frame={{ ...frame, mood: mouth }} look={layers.look} mutter={layers.mutter} />}
        </BotFaceMotion>
      ) : props.size >= BOT_FACE_HERO_MIN_SIZE ? (
        <BotFaceHero frame={frame} visible={props.visible !== false} mode={props.motionMode ?? 'lively'} />
      ) : (
        <BotFaceStill frame={frame} />
      )}
    </View>
  );
});

/**
 * How each style moves on the rail (lab R7, R8 fixes, R10 A): Dither and Solid redraw the body at each pose of a moment
 * and at each turn of the brain, so the light stays put and cells stay on whole pixels; Pixel steps its own sprite pixel
 * and never stretches, and its face rows look toward a turn; Dots slides its smile with the turn; Planet does not turn
 * (R6). Dots and Planet moments move the cached drawing about its foot.
 */
function motionDrawing(frame: Frame): Readonly<{ posed: boolean; grain?: number; step?: number; stepMoments?: boolean; look?: boolean; slide?: boolean; turns: BotFaceTurnKind }> {
  if (frame.style === 'dots') return { posed: false, slide: true, turns: 'slide' };
  if (frame.style === 'planet') return { posed: false, turns: 'none' };
  // A posed drawing's smallest visible change: one device pixel of Solid's shading, a third of a Dither cell (its 3×3
  // coverage samples).
  if (frame.style === 'solid') return { posed: true, grain: 1 / frame.dpr, turns: 'full' };
  const step = botFaceRasterStep({ ...frame, style: frame.style });
  return frame.style === 'pixel' ? { posed: false, step, stepMoments: true, look: true, turns: 'look' } : { posed: true, grain: step / 3, step, turns: 'full' };
}
const restingMoment = (mood: BotFaceMood): BotFaceMotionMoment => ({ channels: BOT_FACE_REST, from: mood, to: mood, u: 1 });

/** A Dots face mid-moment (R8 C): the body and its smile as two layers, the smile sliding with the turn. */
function BotFaceLayered(props: Readonly<{ frame: Frame; smile: NonNullable<BotFaceMotionLayers['smile']>; mutter: BotFaceMutter | null }>) {
  const { identity, size, mood, monochrome, theme, dpr } = props.frame;
  const mutter = props.mutter ?? undefined;
  const [body, smile] = React.useMemo(() => (['body', 'smile'] as const).map(layer =>
    createBotFaceScene({ style: 'dots', identity, size, mood, monochrome, theme, dpr, layer, mutter })), [identity, size, mood, monochrome, theme, dpr, mutter]);
  return (
    <View style={{ width: size, height: size }}>
      <View style={{ position: 'absolute' }}><PlanetCanvas width={size} height={size} dots={body.body} /></View>
      <Animated.View style={props.smile}><PlanetCanvas width={size} height={size} dots={smile.body} /></Animated.View>
    </View>
  );
}

/** The stage around a moving rail face (R7 `stageScale`), whole device pixels on each side so the cells stay put. */
function stagePad(frame: Frame): number {
  return Math.round(frame.size * ((botFaceMotionTokens.stageScale - 1) / 2) * frame.dpr) / frame.dpr;
}

type RasterStyle = 'dither' | 'solid' | 'pixel';
const isRasterStyle = (style: BotFaceStyle): style is RasterStyle => style === 'dither' || style === 'solid' || style === 'pixel';

/**
 * What a raster rail face draws for a mouth, a moment and its brain's layers: mid-moment or turned (Dither, Solid), the
 * body redrawn at its pose in the moving stage (`pad` css px each side, mood from the face, mouth morphing in the
 * moment); otherwise its still list drawing in that mouth, looking (Pixel) or muttering. The live leaf and the resting
 * loop's drawings both come from here.
 */
function railDrawingInput(
  frame: Frame,
  style: RasterStyle,
  mouth: BotFaceMood,
  moment: BotFaceMotionMoment | null,
  layers: Pick<BotFaceMotionLayers, 'turn' | 'look' | 'mutter'>,
): Readonly<{ input: BotFaceRasterInput; pad: number }> {
  const { identity, size, monochrome, theme, dpr } = frame;
  const mutter = layers.mutter ?? undefined;
  if ((moment || layers.turn) && style !== 'pixel') {
    const { channels, from, to, u } = moment ?? restingMoment(mouth);
    const pad = stagePad(frame);
    return { pad, input: { identity, style, size, monochrome, theme, dpr, mood: frame.mood, mutter,
      moment: { channels, from, to, u, pad, ...(layers.turn ? { turn: layers.turn } : {}) } } };
  }
  return { pad: 0, input: { identity, style, size, monochrome, theme, dpr, mood: mouth,
    ...(layers.look ? { look: layers.look } : {}), ...(mutter !== undefined ? { mutter } : {}) } };
}

/**
 * A moving raster face: mid-moment or turned by its brain (Dither, Solid), redrawn at its pose; at rest its still list
 * drawing, looking (Pixel) or muttering. It paints only when the drawing visibly changes, and each drawing is one of the
 * face's cached rasters.
 */
function BotFacePosed(props: Readonly<{
  frame: Frame;
  style: RasterStyle;
  mouth: BotFaceMood;
  moment: BotFaceMotionMoment | null;
  turn: BotFaceTurn | null;
  look: -1 | 0 | 1;
  mutter: BotFaceMutter | null;
}>) {
  const { identity, size, monochrome, theme, dpr, mood, drawRaster } = props.frame;
  const { style, mouth, turn, look, mutter } = props;
  const channels = props.moment?.channels, from = props.moment?.from, to = props.moment?.to, u = props.moment?.u;
  const { image, pad } = React.useMemo(() => {
    const moment = channels && from && to && u !== undefined ? { channels, from, to, u } : null;
    const drawing = railDrawingInput({ drawRaster, identity, style, size, mood, monochrome, theme, dpr }, style, mouth, moment, { turn, look, mutter });
    return { image: drawRaster(drawing.input), pad: drawing.pad };
  }, [identity, style, size, monochrome, theme, dpr, mood, mouth, mutter, look, channels, from, to, u, turn, drawRaster]);
  const frame = props.frame;
  return (
    <View style={{ width: frame.size, height: frame.size }}>
      <View pointerEvents="none" style={{ position: 'absolute', left: -pad, top: -pad }}>
        <BotFaceRasterView image={image} size={frame.size + 2 * pad} />
      </View>
    </View>
  );
}

function BotFaceStill(props: Readonly<{ frame: Frame; look?: -1 | 0 | 1; mutter?: BotFaceMutter | null }>) {
  const { identity, style, size, mood, monochrome, theme, dpr } = props.frame;
  const look = props.look ?? 0;
  const mutter = props.mutter ?? undefined;
  return (
    <BotFacePaint
      frame={props.frame}
      draw={React.useCallback(
        () => ({
          identity,
          style,
          size,
          mood,
          monochrome,
          theme,
          dpr,
          hero: undefined,
          ...(look ? { look } : {}),
          ...(mutter !== undefined ? { mutter } : {}),
        }),
        [identity, style, size, mood, monochrome, theme, dpr, look, mutter],
      )}
    />
  );
}

/**
 * A hero (48 px and up): one bounded moment per appearance or mood change (its own frame clock, this leaf only), then,
 * in Lively, the attention brain turns it (hero turn step) and it breathes (R10 A §1: sy 1.2% over 3.4 s, a compositor
 * loop). Reactions only, Still, Reduce motion and hidden heroes register nothing and rest.
 */
function BotFaceHero(props: Readonly<{ frame: Frame; visible: boolean; mode: BotMotion }>) {
  const { ref, measure, eligible } = useBotFaceMotionEligibility(props.visible, props.mode);
  const { identity, style, size, mood, monochrome, theme, dpr } = props.frame;
  const t = useBotFaceMoment(mood, eligible, props.mode === 'reactions');
  const lively = eligible && props.mode === 'lively';
  const [brainState, setLook] = React.useState<BotFaceLook | 'loop'>(BOT_FACE_LOOK_REST);
  const looping = brainState === 'loop';
  const look = looping ? BOT_FACE_LOOK_REST : brainState;
  const brain = React.useRef<BotFaceBrainHandle | null>(null);
  const moodNow = React.useRef(mood);
  moodNow.current = mood;
  React.useEffect(() => {
    if (!lively) return;
    const handle = registerBotFaceBrain({
      seed: identity.seed, mode: 'lively', turns: 'full', hero: true, mood: moodNow.current,
      onLook: setLook, onGesture: () => {},
      locate: () => {
        const box = (ref.current as unknown as { getBoundingClientRect?: () => DOMRect } | null)?.getBoundingClientRect?.();
        return box ? { x: box.left + box.width / 2, y: box.top + box.height * 0.45 } : null;
      },
    });
    brain.current = handle;
    return () => { handle.release(); brain.current = null; setLook(BOT_FACE_LOOK_REST); };
  }, [identity.seed, lively, ref]);
  const seenMood = React.useRef(mood);
  React.useEffect(() => {
    const fact = seenMood.current !== mood;
    seenMood.current = mood;
    brain.current?.setMood(mood, fact);
  }, [mood]);
  const breath = useSharedValue(0);
  useHostActivelyViewedEffect((viewed) => {
    if (!lively || !viewed) { cancelAnimation(breath); breath.set(0); return; }
    breath.set(withRepeat(withTiming(1, { duration: botFaceMotionTokens.alive.heroBreath.periodMs / 2, easing: Easing.inOut(Easing.sin) }), -1, true));
    return () => cancelAnimation(breath);
  }, [breath, lively]);
  const breathStyle = useAnimatedStyle(() => ({ transformOrigin: '50% 90%', transform: [{ scaleY: 1 + botFaceMotionTokens.alive.heroBreath.sy * breath.get() }] }), [breath]);
  const resting = t === null;
  const lookYaw = resting ? look.yaw : 0, lookPitch = resting ? look.pitch : 0, lookRoll = resting ? look.roll : 0, mutter = resting ? look.mutter : null;
  // A settled Lively hero plays its looks, nods and mutter as a loop on the animation driver.
  const loop = React.useMemo(() => (looping && resting ? botFaceRestLoop({ seed: identity.seed, turns: 'full', hero: true, mood }) : null), [looping, resting, identity.seed, mood]);
  const loopFrame = React.useCallback((at: BotFaceLook) => <BotFaceHeroLook frame={props.frame} look={at} />,
    // The frame object is rebuilt per render; its fields are the drawing's inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [identity, style, size, mood, monochrome, theme, dpr]);
  // Hooks stay unconditional: a loop and a live drawing alternate in the same slot.
  const draw = React.useCallback(
    () => {
      const pose = botFaceHeroPose(mood, t ?? 0, identity.seed, t === null);
      return {
        identity,
        style,
        size,
        mood,
        monochrome,
        theme,
        dpr,
        hero: {
          pose: { ...pose, yaw: pose.yaw + lookYaw, pitch: pose.pitch + lookPitch, roll: pose.roll + lookRoll,
            ...(mutter !== null && mood === 'working' ? { mouth: botFaceMoodMouth('working', mutter) } : {}) },
          t: t ?? 0,
          rest: t === null,
        },
      };
    },
    [identity, style, size, mood, monochrome, theme, dpr, t, lookYaw, lookPitch, lookRoll, mutter],
  );
  return (
    <View ref={ref} collapsable={false} onLayout={measure}>
      <Animated.View testID={lively ? 'bot-face-hero-breath' : undefined} style={breathStyle}>
      {loop ? <BotFaceLoopPlayer loop={loop} seed={identity.seed} size={size}>{loopFrame}</BotFaceLoopPlayer> : <BotFacePaint frame={props.frame} draw={draw} />}
      </Animated.View>
    </View>
  );
}

/** One drawing of a resting hero's loop: its rest pose turned by `look`, with the mutter mouth. */
function BotFaceHeroLook(props: Readonly<{ frame: Frame; look: BotFaceLook }>) {
  const { look } = props;
  const { identity, style, size, mood, monochrome, theme, dpr } = props.frame;
  return (
    <BotFacePaint
      frame={props.frame}
      draw={React.useCallback(() => {
        const pose = botFaceHeroPose(mood, 0, identity.seed, true);
        return { identity, style, size, mood, monochrome, theme, dpr, hero: {
          pose: { ...pose, yaw: pose.yaw + look.yaw, pitch: pose.pitch + look.pitch, roll: pose.roll + look.roll,
            ...(look.mutter !== null && mood === 'working' ? { mouth: botFaceMoodMouth('working', look.mutter) } : {}) },
          t: 0,
          rest: true,
        } };
      }, [identity, style, size, mood, monochrome, theme, dpr, look])}
    />
  );
}

type Draw = () => Omit<Frame, 'drawRaster'> &
  Readonly<{
    hero:
      | { pose: ReturnType<typeof botFaceHeroPose>; t: number; rest: boolean }
      | undefined;
    look?: -1 | 0 | 1;
    mutter?: BotFaceMutter;
  }>;
function BotFacePaint(props: Readonly<{ frame: Frame; draw: Draw }>) {
  const { draw } = props;
  const output = React.useMemo(() => {
    const input = draw();
    return input.style === 'dots' || input.style === 'planet'
      ? {
          kind: 'dots' as const,
          dots: createBotFaceScene({ ...input, style: input.style }).body,
        }
      : {
          kind: 'raster' as const,
          image: input.hero ? drawBotFaceRaster({ ...input, style: input.style }) : props.frame.drawRaster({ ...input, style: input.style }),
        };
  }, [draw, props.frame.drawRaster]);
  const size = props.frame.size;
  return output.kind === 'dots' ? (
    <PlanetCanvas width={size} height={size} dots={output.dots} />
  ) : (
    <BotFaceRasterView image={output.image} size={size} />
  );
}
