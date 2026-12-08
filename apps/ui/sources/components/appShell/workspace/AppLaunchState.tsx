import * as React from 'react';
import { Image, Platform, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { PLANET_MOMENT_TIMINGS } from '@happier-dev/brand/planet';
import { createLoadingMarkScene, loadingMarkRadius, loadingMarkSize } from '@happier-dev/brand/glyph-scene';

import type { GlyphMotion, GlyphSurfaceProps } from '@/components/atmosphere/glyph/glyphSurfaceTypes';
import { loadingMarkColour, loadingMarkInk, loadingMarkRhythm } from '@/components/atmosphere/moments/planetMomentTimeline';
import type { LoadingMarkInk } from '@happier-dev/brand/glyph-scene';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';

import { hideAppSplash } from '@/boot/hideAppSplash';
import {
  finishLaunchCurtain, isLaunchCurtainHandedOff, publishLaunchCurtainMark, useLaunchCurtainHold, useLaunchCurtainState,
} from '@/boot/launchCurtain';

/** Above the app's own surfaces, below the step stage's frozen and painted layers. */
const CURTAIN_Z = 999;

/**
 * A surface that is still loading at launch (boot, Account restore). On web it holds the launch curtain, which draws
 * the Loading mark across every launch state. Phones have no curtain: boot and Account restore draw the same mark
 * themselves, continuing the Expo splash's image in the same rect, and the splash leaves once that first frame is up.
 * Its own words (a credential wait) stay above the mark.
 */
export const AppLaunchState = React.memo(function AppLaunchState(
  { testID, children, onLayout }: React.PropsWithChildren<Readonly<{
    testID: string;
    onLayout?: (event: LayoutChangeEvent) => void;
  }>>,
) {
  useLaunchCurtainHold(true);
  const phone = Platform.OS !== 'web';
  return (
    <View testID={testID} onLayout={onLayout} style={phone ? styles.phoneState : styles.state} pointerEvents="box-none"
      accessibilityRole="progressbar" accessibilityLabel={t('common.loading')}>
      {phone ? <View style={styles.mark} pointerEvents="none"><LaunchMark /></View> : null}
      {children}
    </View>
  );
});

/**
 * The Loading mark: live (breathing, digits gathering) unless reduced motion keeps its Still frame. It is grey in the
 * theme's ink while loading; as the web curtain leaves, the brand's colour flows into it over the leave. The web
 * curtain (`appearIn`) plays the Loading moment's own start: the empty canvas through its grace, so a fast launch
 * draws no mark at all, then the mark decodes in. Phones continue the splash's Still frame instead.
 */
function LaunchMark({ appearIn = false, leaving = false }: Readonly<{ appearIn?: boolean; leaving?: boolean }>) {
  const { theme } = useUnistyles();
  const colourScheme = theme.dark ? 'dark' : 'light';
  const ink = loadingMarkInk(theme);
  if (useReducedMotionPreference()) return <StillMark theme={colourScheme} />;
  return <LiveMark theme={colourScheme} ink={ink} leaving={leaving} appearIn={appearIn} />;
}

/** The native splash's poster is this frame: once it is on screen the splash fades and the mark carries on. */
function releaseNativeSplash() {
  void hideAppSplash().catch(() => {});
}

/**
 * The launch curtain (web): the Loading mark over the app, from the first React frame until the first destination
 * has drawn, fading out when nothing holds it (one frame after the last holder lets go; the mark never holds it).
 * Boot and Account restore mount it once. The page opens on the empty canvas; a launch still loading at the end of the
 * Loading moment's grace sees the mark decode in. Reduced motion keeps the HTML shell's Still frame throughout.
 */
export function LaunchCurtain() {
  const state = useLaunchCurtainState();
  return state === 'gone' ? null : <CurtainLayer leaving={state === 'leaving'} />;
}

function CurtainLayer({ leaving }: Readonly<{ leaving: boolean }>) {
  const reduced = useReducedMotionPreference();
  const layer = React.useRef<View>(null);
  React.useLayoutEffect(() => {
    if (!leaving) return;
    const node = layer.current as unknown as HTMLElement | null;
    // The first-open opening took the curtain's mark and draws it in the same place beneath: nothing to fade.
    if (!node?.animate || isLaunchCurtainHandedOff()) {
      finishLaunchCurtain();
      return;
    }
    const { atmosphere, easingCss } = motionTokens;
    const fade = node.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: reduced ? atmosphere.reducedCrossFadeMs : atmosphere.leaveFadeMs, easing: easingCss.exit, fill: 'forwards',
    });
    fade.finished.then(finishLaunchCurtain, () => {});
    return () => fade.cancel();
  }, [leaving, reduced]);
  return (
    <View ref={layer} testID="launch-curtain" style={styles.curtain} pointerEvents="none"
      aria-hidden importantForAccessibility="no-hide-descendants" {...{ inert: true }}>
      <LaunchMark appearIn leaving={leaving} />
    </View>
  );
}

/**
 * The Still frame. Web: the HTML shell's mark (`#launch-planet`, the poster), carried into the curtain so it fades
 * with it and stays under its words; the poster itself when there is no shell mark. Phones: the Expo splash's image
 * in the same rect, which releases the splash once it has loaded.
 */
function StillMark({ theme }: Readonly<{ theme: 'light' | 'dark' }>) {
  const host = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const shellMark = Platform.OS === 'web' ? document.getElementById('launch-planet') : null;
    if (shellMark && host.current) host.current.appendChild(shellMark);
  }, []);
  if (Platform.OS !== 'web') {
    const source = theme === 'dark' ? require('../../../../public/launch-planet-dark.png') : require('../../../../public/launch-planet-light.png');
    return <Image testID="launch-curtain-still" source={source} fadeDuration={0} style={StyleSheet.absoluteFill} accessible={false}
      onLoad={releaseNativeSplash} />;
  }
  return React.createElement('div', { ref: host, className: 'launch-planet-still', 'data-theme': theme, 'data-testid': 'launch-curtain-still' });
}

const loadGlyphSurface = () => Platform.OS === 'web'
  ? import('@/components/atmosphere/glyph/GlyphSurface.web')
  : import('@/components/atmosphere/glyph/GlyphSurface');

const { GRACE } = PLANET_MOMENT_TIMINGS.L4;
const waitingForGrace: GlyphMotion = { kind: 'elapsed', durationS: 0, paused: true };
const liveLoadingMotion: GlyphMotion = { kind: 'sequence', continues: () => true };

/**
 * The live Loading mark. Its renderer starts loading as it mounts: on the web curtain that is its grace, so the
 * decode-in fetches nothing of its own. Phones draw it over the splash's Still frame, from that frame's moment, so the
 * swap keeps the frame whenever it happens. The web curtain (`appearIn`) draws nothing through the grace after it
 * mounts, then decodes the mark in on its first frame after it. It draws across the whole window, centred, on the
 * window's own glyph grid, so the first-open opening can carry the very same mark on (`publishLaunchCurtainMark`).
 */
function LiveMark({ theme, ink, leaving, appearIn }: Readonly<{
  theme: 'light' | 'dark'; ink: LoadingMarkInk | undefined; leaving: boolean; appearIn: boolean;
}>) {
  const [surface, setSurface] = React.useState<React.ComponentType<GlyphSurfaceProps> | null>(null);
  const [ready, setReady] = React.useState(false);
  const [mountedAt] = React.useState(() => performance.now());
  const [graceElapsed, setGraceElapsed] = React.useState(!appearIn);
  React.useEffect(() => {
    if (graceElapsed || leaving) return;
    const remaining = GRACE * 1_000 - (performance.now() - mountedAt);
    const timer = setTimeout(() => setGraceElapsed(true), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [graceElapsed, leaving, mountedAt]);
  React.useEffect(() => {
    let mounted = true;
    void loadGlyphSurface().then(({ GlyphSurface }) => {
      if (mounted) setSurface(() => GlyphSurface);
    }, () => {});
    return () => { mounted = false; };
  }, []);
  const leavingRef = React.useRef(leaving);
  leavingRef.current = leaving;
  const viewport = useWindowDimensions();
  // The web curtain's mark stands at the window's centre on the window's grid; a phone's in its own box.
  const box = appearIn ? { width: viewport.width, height: viewport.height } : { width: loadingMarkSize, height: loadingMarkSize };
  const originRef = React.useRef<{ cx: number; cy: number; R: number } | undefined>(undefined);
  originRef.current = appearIn ? { cx: box.width / 2, cy: box.height / 2, R: loadingMarkRadius } : undefined;
  const scene = React.useMemo<GlyphSurfaceProps['scene']>(() => {
    const load = createLoadingMarkScene(loadingMarkRhythm);
    const leaveS = motionTokens.atmosphere.leaveFadeMs / 1_000;
    let startedAt: number | null = null;
    let leftAt: number | null = null;
    return (seconds, readiness) => {
      if (leavingRef.current) leftAt ??= seconds;
      const tone = ink && { ink, colour: leftAt === null ? 0 : loadingMarkColour(seconds - leftAt, leaveS) };
      const origin = originRef.current;
      // A prepared surface without live rendering shows the Still frame.
      if (readiness === 'still') return load(0, origin, 1, undefined, tone);
      if (startedAt === null) {
        startedAt = seconds;
        // The renderer's clock is the performance clock in seconds (the `sequence` motion's default).
        if (appearIn && origin) publishLaunchCurtainMark({ decodeStartMs: startedAt * 1_000, origin });
      }
      // Appearing in, the decode starts on the renderer's own clock at its first frame after the grace. The curtain's
      // leave is its ready: the sweep in flight settles with the colour flowing in and no new pass starts.
      return appearIn ? load(seconds, origin, 1, startedAt, tone, undefined, leftAt ?? undefined)
        : load(seconds - startedAt, undefined, 1, undefined, tone, undefined, leftAt === null ? undefined : leftAt - startedAt);
    };
  }, [appearIn, ink]);
  const motion = graceElapsed ? liveLoadingMotion : waitingForGrace;
  const onReady = React.useCallback<NonNullable<GlyphSurfaceProps['onReady']>>((status) => {
    setReady(status === 'ready');
    if (Platform.OS !== 'web') releaseNativeSplash();
  }, []);
  const Surface = surface;
  return <>
    {!ready && !appearIn && <StillMark theme={theme} />}
    {/* Over a Still frame the live mark shows once it has painted; appearing in, nothing is under it to keep. */}
    {Surface && <View pointerEvents="none" style={[appearIn ? styles.window : styles.live, { opacity: ready || appearIn ? 1 : 0 }]}>
      <Surface testID="launch-curtain-live" theme={theme} width={box.width} height={box.height}
        scene={scene} motion={motion} onReady={onReady} />
    </View>}
  </>;
}

const styles = StyleSheet.create((theme) => ({
  state: { ...StyleSheet.absoluteFillObject, zIndex: CURTAIN_Z + 1 },
  phoneState: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.background.canvas,
  },
  mark: { width: loadingMarkSize, height: loadingMarkSize },
  curtain: {
    ...StyleSheet.absoluteFillObject,
    zIndex: CURTAIN_Z,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.background.canvas,
  },
  live: { width: loadingMarkSize, height: loadingMarkSize },
  window: { ...StyleSheet.absoluteFillObject },
}));
