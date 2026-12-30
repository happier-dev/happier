import {
  glyphFieldDurationS,
  glyphPitch,
  homeFieldStrength,
  planetGlyphLayer,
  type GlyphLayer,
} from '@happier-dev/brand/glyph-scene';
import {
  interpolatePlanetPose,
  welcomePlanetPose,
  type WelcomePlanetGeometry,
  type WelcomePlanetState,
} from '@happier-dev/brand/planet-placement';
import * as React from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import {
  GlyphSurface,
  type GlyphMotion,
  type GlyphSurfaceReadiness,
} from '@/components/atmosphere/glyph/GlyphSurface';
import { useHomeGlyphField } from '@/components/atmosphere/glyph/useHomeGlyphField';
import { HOME_ARRIVAL_MOVE_MS, homeArrivalPlanetPose, offsetPlanetGeometry, registerWelcomePlanet, useHomeArrival } from '@/components/hub/homeArrival';
import { easeInOutCubic } from '@/components/ui/motion/stepMotion/stepMotionChoreography';
import { stepMotionTiming } from '@/components/ui/motion/stepMotion/stepMotionTiming';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { FirstOpenWelcomeEpoch, FirstOpenWelcomeModelContext, useFirstOpenWelcomePlanet } from '@/components/onboarding/firstOpen/FirstOpenWelcomeModelContext';

type WelcomePoseMove = Readonly<{ from: WelcomePlanetGeometry; startS: number }>;

function sampleWelcomePose(move: WelcomePoseMove, target: WelcomePlanetGeometry, seconds: number) {
  const progress = easeInOutCubic((seconds - move.startS) / stepMotionTiming.forwardS);
  return interpolatePlanetPose(move.from, target, progress);
}

const cellOffset = (distance: number, cell: number) => ((distance % cell) + cell) % cell;

/**
 * Direction A's background (owner 2026-11-19): the one glyph planet in the step's welcome pose (`welcomePlanetPose`)
 * under the website's living dot field, behind the centred column on every signed-out step. Both draw through plan
 * 01's renderer and share the field's calm clock. The step pose moves with that clock and holds when settled.
 */
export const WelcomeAtmosphere = React.memo(function WelcomeAtmosphere(
  props: Readonly<{
    state: WelcomePlanetState;
    stepId: string;
    phone: boolean;
    host: React.RefObject<View | null>;
    nativeTap: React.RefObject<((x: number, y: number) => void) | null>;
    quietColumn: Readonly<{ x: number; width: number }> | null;
    /** The highest place for the planet's upper edge; null while the column that decides it has no layout yet. */
    minLimb?: number | null;
  }>,
) {
  const { theme } = useUnistyles();
  const reducedMotion = useReducedMotionPreference();
  const viewed = useHostActivelyViewed();
  const arrivalEpoch = React.useContext(FirstOpenWelcomeEpoch);
  const openingPaint = useFirstOpenWelcomePlanet();
  const replicaPaints = openingPaint !== null && openingPaint.onPainted === undefined;
  const awaitsDesktopOpening = React.useContext(FirstOpenWelcomeModelContext) !== null;
  const underOpening = openingPaint !== null || arrivalEpoch !== null || awaitsDesktopOpening;
  // The page opened on Welcome: its dots drift once. A page that opens on a later step continues a sign-in.
  const [arriving, setArriving] = React.useState(props.stepId === 'welcome');
  const [pane, setPane] = React.useState<Readonly<{
    width: number;
    height: number;
  }> | null>(null);
  const root = React.useRef<View>(null);
  const origin = React.useRef({ x: 0, y: 0 });
  const onLayout = React.useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    root.current?.measureInWindow((x, y) => { origin.current = { x, y }; });
    setPane((current) =>
      current && current.width === width && current.height === height
        ? current
        : { width, height },
    );
  }, []);
  // The opening lands where its first layout put the planet; a column that changes meanwhile moves it afterwards.
  const [landing, setLanding] = React.useState({ epoch: arrivalEpoch, minLimb: props.minLimb });
  if (landing.epoch !== arrivalEpoch || (landing.minLimb === null && props.minLimb !== null)) {
    setLanding({ epoch: arrivalEpoch, minLimb: props.minLimb });
  }
  const minLimb = arrivalEpoch !== null ? landing.minLimb : props.minLimb;
  const geometry = React.useMemo(
    () =>
      pane && minLimb !== null
        ? welcomePlanetPose(props.state, pane, { phone: props.phone, minLimb })
        : null,
    [minLimb, pane, props.phone, props.state],
  );
  const quiet = React.useMemo(() => pane && props.quietColumn ? [{
    ...props.quietColumn,
    y: 0,
    height: pane.height,
    ...(props.phone && { level: 0.55 }),
  }] : undefined, [pane, props.phone, props.quietColumn]);
  // A destination under the opening (the hidden native window, or under the in-app scene) keeps a painted Still
  // frame ready for the hand-off.
  const mode = !pane || replicaPaints ? 'off' : reducedMotion || !viewed || arrivalEpoch !== null ? 'still' : 'animated';
  const { layer: fieldLayer, epoch, readDurationS, settle, stir, paintReadiness } = useHomeGlyphField({
    mode,
    arriving: arriving && !underOpening,
    host: props.host,
    nativeTap: props.nativeTap,
    quiet,
    // The website's quiet stipple: the Quiet planet's field strength.
    strength: homeFieldStrength('quiet', { phone: props.phone }),
    planet: geometry ?? undefined,
  });
  const lastStep = React.useRef<Readonly<{
    geometry: typeof geometry;
    stepId: string;
    state: WelcomePlanetState;
    pane: typeof pane;
    phone: boolean;
  }> | null>(null);
  const poseMove = React.useRef<WelcomePoseMove | null>(null);
  React.useLayoutEffect(() => {
    const previous = lastStep.current;
    lastStep.current = { geometry, stepId: props.stepId, state: props.state, pane, phone: props.phone };
    const samePane = previous !== null && previous.pane === pane && previous.phone === props.phone;
    if (!samePane || mode !== 'animated' || arrivalEpoch !== null) poseMove.current = null;
    if (!geometry || !previous?.geometry || mode !== 'animated' || arrivalEpoch !== null) return;

    // A column that grows or shrinks in the same window (a notice that comes or goes) moves the planet as a step does.
    const poseChanged = previous.state !== props.state || previous.geometry.limb !== geometry.limb;
    if (previous.stepId === props.stepId && !poseChanged) return;
    const startS = stir();
    if (startS === null || !poseChanged || !samePane) return;
    const from = poseMove.current ? sampleWelcomePose(poseMove.current, previous.geometry, startS) : previous.geometry;
    poseMove.current = { from, startS };
  }, [arrivalEpoch, geometry, mode, pane, props.phone, props.state, props.stepId, stir]);
  const settlePoseAndField = React.useCallback(() => {
    poseMove.current = null;
    settle();
    setArriving(false);
  }, [settle]);
  // Home is ready: this planet goes on from where it stands to its place in Home (`homeArrival`), drawn by both pages.
  const homeArrival = useHomeArrival();
  const gliding = homeArrival.phase === 'moving' && homeArrival.planet ? homeArrival : null;
  // The glide takes Home's glyph grid, so the one body has one rim while both pages show it.
  const onHomeGrid = gliding?.planet ? {
    x: cellOffset(gliding.planet.x - origin.current.x, glyphPitch[0]),
    y: cellOffset(gliding.planet.y - origin.current.y, glyphPitch[1]),
  } : null;
  const shiftX = onHomeGrid?.x ?? 0, shiftY = onHomeGrid?.y ?? 0;
  // A surface that only paints Still frames cannot glide; its planet leaves with the page.
  React.useLayoutEffect(() => {
    if (!geometry) return;
    return registerWelcomePlanet(() => {
      if (paintReadiness.current === 'still') return null;
      const pose = poseMove.current && epoch !== null
        ? sampleWelcomePose(poseMove.current, geometry, (performance.now() - epoch) / 1000) : geometry;
      return offsetPlanetGeometry(pose, origin.current.x, origin.current.y);
    });
  }, [epoch, geometry, paintReadiness]);
  const onReady = React.useCallback((readiness: GlyphSurfaceReadiness) => {
    paintReadiness.current = readiness;
    openingPaint?.onPainted?.(readiness);
  }, [openingPaint, paintReadiness]);
  // In-app, the opening's planet falls here, beneath the Welcome's text, while the scene above draws its digits.
  const openingPlanet = React.useMemo(
    () => (pane && minLimb !== null && openingPaint?.planet ? openingPaint.planet.create({ ...pane, minLimb }, props.state) : null),
    [minLimb, openingPaint, pane, props.state],
  );
  const scene = React.useMemo(() => {
    if (openingPlanet) {
      return (seconds: number) => {
        const layer = openingPlanet(seconds);
        return layer ? [layer] : [];
      };
    }
    if (!geometry) return [];
    const planet = planetGlyphLayer({
      geometry,
      digits: true,
      soft: props.phone,
    });
    return (seconds: number, readiness?: GlyphSurfaceReadiness) => {
      if (gliding?.planet) {
        const pose = offsetPlanetGeometry(homeArrivalPlanetPose(gliding.planet, gliding.epoch === null ? 0 : seconds), -origin.current.x - shiftX, -origin.current.y - shiftY);
        const dots = fieldLayer(epoch === null || gliding.epoch === null ? 0 : (gliding.epoch - epoch) / 1000 + seconds, pose);
        const glide = planetGlyphLayer({ ...planet, geometry: pose });
        return dots ? [dots, glide] : [glide];
      }
      const pose = poseMove.current && readiness !== 'still' ? sampleWelcomePose(poseMove.current, geometry, seconds) : geometry;
      const layers: GlyphLayer[] = [];
      const dots = fieldLayer(seconds, pose);
      if (dots) layers.push(dots);
      layers.push(pose === geometry ? planet : planetGlyphLayer({ ...planet, geometry: pose }));
      return layers;
    };
  }, [epoch, fieldLayer, geometry, gliding, openingPlanet, props.phone, shiftX, shiftY]);
  const openingDurationS = openingPaint?.planet?.durationS;
  const motion = React.useMemo<GlyphMotion>(
    () =>
      gliding
        ? gliding.epoch === null ? null : { kind: 'transition', epoch: gliding.epoch, durationS: HOME_ARRIVAL_MOVE_MS / 1000 }
        : openingDurationS !== undefined && arrivalEpoch !== null
        ? { kind: 'transition', epoch: arrivalEpoch, durationS: openingDurationS }
        : epoch === null || mode !== 'animated'
        ? null
        : {
            kind: 'field-calm',
            epoch,
            durationS: glyphFieldDurationS,
            readDurationS,
            onSettled: settlePoseAndField,
          },
    [arrivalEpoch, epoch, gliding, mode, openingDurationS, readDurationS, settlePoseAndField],
  );
  return (
    <View
      ref={root}
      testID="welcome-atmosphere"
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      onLayout={onLayout}
    >
      {!replicaPaints && pane && geometry ? (
        <GlyphSurface
          width={pane.width}
          height={pane.height}
          copyLastWebFrame
          scene={scene}
          theme={theme.dark ? 'dark' : 'light'}
          motion={motion}
          warmWhenHidden={arrivalEpoch !== null}
          onReady={onReady}
          style={gliding ? { transform: [{ translateX: shiftX }, { translateY: shiftY }] } : undefined}
          testID="welcome-planet"
        />
      ) : null}
    </View>
  );
});
