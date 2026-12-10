import * as React from 'react';
import Animated, { cancelAnimation, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { motionTokens } from '@/components/ui/motion/motionTokens';
import { reanimatedMotionTokens } from '@/components/ui/motion/reanimatedMotionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

import { resolveCropView } from './markGeometry';
import type { AnnotatorPictureFrameProps } from './annotatorPictureFrameTypes';
import { useAnnotatorShownCrop } from './useImageAnnotator';

/**
 * Native twin of the web frame: an applied crop re-centres the picture in its unchanged box (MIS §3.6).
 * What lies outside the crop is covered by the canvas, because a View can't clip to an inner rectangle
 * while its own transform moves. Keeps one Animated.View element type throughout so opening Annotate
 * never remounts the picture.
 */
export const AnnotatorPictureFrame = React.memo(function AnnotatorPictureFrame(props: AnnotatorPictureFrameProps) {
  const crop = useAnnotatorShownCrop(props.annotator);
  const reducedMotion = useReducedMotionPreference();
  const image = props.annotator?.source;
  const width = props.size?.width ?? 0;
  const height = props.size?.height ?? 0;
  const view = crop && image && width > 0 ? resolveCropView(crop, image, { width, height }) : null;
  const targetX = view ? view.x + ((view.scale - 1) * width) / 2 : 0;
  const targetY = view ? view.y + ((view.scale - 1) * height) / 2 : 0;
  const targetScale = view?.scale ?? 1;
  const duration = reducedMotion ? 0 : motionTokens.inPlaceMorph.frameMs;
  const easing = reanimatedMotionTokens.easing.standard;

  const x = useSharedValue(targetX);
  const y = useSharedValue(targetY);
  const scale = useSharedValue(targetScale);
  const settledRef = React.useRef({ x: targetX, y: targetY, scale: targetScale });

  React.useEffect(() => {
    const prev = settledRef.current;
    if (prev.x === targetX && prev.y === targetY && prev.scale === targetScale) return;
    settledRef.current = { x: targetX, y: targetY, scale: targetScale };
    if (duration <= 0) {
      x.value = targetX;
      y.value = targetY;
      scale.value = targetScale;
      return;
    }
    const config = { duration, easing };
    x.value = withTiming(targetX, config);
    y.value = withTiming(targetY, config);
    scale.value = withTiming(targetScale, config);
  }, [duration, easing, scale, targetScale, targetX, targetY, x, y]);

  React.useEffect(() => () => {
    cancelAnimation(x);
    cancelAnimation(y);
    cancelAnimation(scale);
  }, [scale, x, y]);

  const transform = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }), [scale, x, y]);

  const rounded = React.useMemo(
    () => (props.radius ? { borderRadius: props.radius, overflow: 'hidden' as const } : null),
    [props.radius],
  );
  const combinedStyle = React.useMemo(
    () => [props.style, rounded, transform],
    [props.style, rounded, transform],
  );
  return <Animated.View style={combinedStyle}>{props.children}</Animated.View>;
});
