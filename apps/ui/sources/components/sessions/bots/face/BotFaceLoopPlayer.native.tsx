import * as React from 'react';
import { View } from 'react-native';
import { Canvas, Image, type SkImage } from '@shopify/react-native-skia';
import Animated, { cancelAnimation, useAnimatedStyle, useDerivedValue, useSharedValue, type SharedValue } from 'react-native-reanimated';

import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

import type { BotFaceLook, BotFaceLoop } from './botFaceIdle';
import type { BotFaceRasterDrawing } from './botFaceRaster';
import { botFaceSampling, makeBotFaceSkImage } from './BotFaceRasterView.native';
import { botFaceLoopSteps, startBotFaceSteps } from './botFaceSteps';

/**
 * Plays a working face's loop on the UI thread (Reanimated): each distinct drawing is made once, and one shared value
 * steps through the frames (the layer track of `startBotFaceSteps`; a pet face plays the offset track of the same
 * timing). A raster face (`raster`) paints every drawing on one Skia surface, each image shown by a UI-thread opacity;
 * other faces keep one layer per drawing. React renders the drawings once.
 */
const LAYER_BASE_STYLE = Object.freeze({ position: 'absolute' as const, left: 0, top: 0 });

export const BotFaceLoopPlayer = React.memo(function BotFaceLoopPlayer(props: Readonly<{
  loop: BotFaceLoop;
  seed: number;
  size: number;
  children: (look: BotFaceLook) => React.ReactNode;
  raster?: (look: BotFaceLook) => BotFaceRasterDrawing;
}>) {
  const { loop, seed, raster } = props;
  const step = useSharedValue(0);
  // Nobody viewing the app: the UI-thread loop stops on its current drawing; viewing it again resumes in phase.
  useHostActivelyViewedEffect((viewed) => {
    if (!viewed) return;
    startBotFaceSteps(step, botFaceLoopSteps(loop, seed));
    return () => cancelAnimation(step);
  }, [loop, seed, step]);
  const shown = React.useMemo(() => loop.frames.map(frame => frame.drawing), [loop]);
  const drawings = React.useMemo(() => (raster ? loop.drawings.map(look => raster(look)) : null), [loop, raster]);
  const boxStyle = React.useMemo(() => ({ width: props.size, height: props.size }), [props.size]);
  if (drawings) return <BotFaceLoopSurface drawings={drawings} step={step} shown={shown} size={props.size} />;
  return (
    <View style={boxStyle}>
      {loop.drawings.map((look, drawing) => (
        <BotFaceLoopLayer key={drawing} step={step} shown={shown} drawing={drawing}>{props.children(look)}</BotFaceLoopLayer>
      ))}
    </View>
  );
});

/**
 * The loop's drawings on one canvas the size of its widest stage, placed where each drawing's own stage stands (a turned
 * drawing is `pad` wider each side than the face). The active surface owns the Skia images.
 */
const BotFaceLoopSurface = React.memo(function BotFaceLoopSurface(props: Readonly<{
  drawings: readonly BotFaceRasterDrawing[];
  step: SharedValue<number>;
  shown: readonly number[];
  size: number;
}>) {
  const { drawings, step, shown, size } = props;
  const [loaded, setLoaded] = React.useState<{
    source: typeof drawings;
    handles: Array<ReturnType<typeof makeBotFaceSkImage>>;
  } | null>(null);
  React.useLayoutEffect(() => {
    const handles = drawings.map(drawing => makeBotFaceSkImage(drawing.image));
    setLoaded({ source: drawings, handles });
    return () => {
      setLoaded(null);
      for (const image of handles) image?.dispose();
    };
  }, [drawings]);
  const images = loaded?.source === drawings ? loaded.handles : null;
  const stage = React.useMemo(
    () => drawings.reduce((widest, drawing) => Math.max(widest, drawing.pad), 0),
    [drawings],
  );
  const boxStyle = React.useMemo(() => ({ width: size, height: size }), [size]);
  const canvasStyle = React.useMemo(
    () => ({ position: 'absolute' as const, left: -stage, top: -stage, width: size + 2 * stage, height: size + 2 * stage }),
    [size, stage],
  );
  return (
    <View style={boxStyle}>
      {loaded ? (
        <Canvas
          pointerEvents="none"
          accessible={false}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={canvasStyle}
        >
          {drawings.map((drawing, index) => {
            const image = images?.[index];
            return image ? (
              <BotFaceLoopImage key={index} image={image} step={step} shown={shown} drawing={index}
                at={stage - drawing.pad} side={size + 2 * drawing.pad} smooth={drawing.image.smooth === true} />
            ) : null;
          })}
        </Canvas>
      ) : null}
    </View>
  );
});

const BotFaceLoopImage = React.memo(function BotFaceLoopImage(props: Readonly<{
  image: SkImage;
  step: SharedValue<number>;
  shown: readonly number[];
  drawing: number;
  at: number;
  side: number;
  smooth: boolean;
}>) {
  const { step, shown, drawing } = props;
  const opacity = useDerivedValue(
    () => ((shown[step.get()] ?? shown[0]) === drawing ? 1 : 0),
    [drawing, shown, step],
  );
  return <Image image={props.image} x={props.at} y={props.at} width={props.side} height={props.side} fit="fill"
    sampling={botFaceSampling(props.smooth)} opacity={opacity} />;
});

const BotFaceLoopLayer = React.memo(function BotFaceLoopLayer(props: Readonly<{ step: SharedValue<number>; shown: readonly number[]; drawing: number; children: React.ReactNode }>) {
  const { step, shown, drawing } = props;
  const style = useAnimatedStyle(
    () => ({ opacity: (shown[step.get()] ?? shown[0]) === drawing ? 1 : 0 }),
    [drawing, shown, step],
  );
  return <Animated.View pointerEvents="none" style={[LAYER_BASE_STYLE, style]}>{props.children}</Animated.View>;
});
