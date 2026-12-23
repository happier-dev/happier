import * as React from 'react';
import { Image, Platform, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { PLANET_MOMENT_TIMINGS } from '@happier-dev/brand/planet';
import { createLoadingMarkScene, loadingMarkSize } from '@happier-dev/brand/glyph-scene';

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
import { carryLaunchPoster, launchMarkOrigin, launchPosterWhole, readShowingLaunchPoster, withdrawLaunchPoster } from '@/boot/launchPoster';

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
 * curtain (`curtain`) draws it across the window. When the HTML shell's poster is not yet showing (`appearIn`) it plays
 * the Loading moment's own start: the empty canvas through its grace, so a fast launch draws no mark at all, then the
 * mark decodes in. Phones, and a curtain over a poster already showing, continue that Still frame instead.
 */
function LaunchMark({ curtain = false, appearIn = false, leaving = false }: Readonly<{ curtain?: boolean; appearIn?: boolean; leaving?: boolean }>) {
  const { theme } = useUnistyles();
  const colourScheme = theme.dark ? 'dark' : 'light';
  const ink = loadingMarkInk(theme);
  if (useReducedMotionPreference()) return <StillMark theme={colourScheme} />;
  return <LiveMark theme={colourScheme} ink={ink} leaving={leaving} curtain={curtain} appearIn={appearIn} />;
}

/** The native splash's poster is this frame: once it is on screen the splash fades and the mark carries on. */
function releaseNativeSplash() {
  void hideAppSplash().catch(() => {});
}

/**
 * The launch curtain (web): the Loading mark over the app, from the first React frame until the first destination
 * has drawn, fading out when nothing holds it (one frame after the last holder lets go; the mark never holds it).
 * Boot and Account restore mount it once. The page opens on the empty canvas. A curtain mounting within the Loading
 * moment's grace withdraws the shell's poster and decodes its mark in after the grace; one mounting later finds the
 * poster showing and carries it, the live mark continuing from its frame. Reduced motion keeps the poster throughout.
 */
export function LaunchCurtain() {
  const state = useLaunchCurtainState();
  return state === 'gone' ? null : <CurtainLayer leaving={state === 'leaving'} />;
}

function CurtainLayer({ leaving }: Readonly<{ leaving: boolean }>) {
  const reduced = useReducedMotionPreference();
  const layer = React.useRef<View>(null);
  // Decided once, as the curtain mounts: whether the shell's poster is already on screen.
  const [posterShowing] = React.useState(() => readShowingLaunchPoster() !== null);
  React.useLayoutEffect(() => {
    if (!posterShowing) withdrawLaunchPoster();
  }, [posterShowing]);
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
      <LaunchMark curtain appearIn={!posterShowing} leaving={leaving} />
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
    if (Platform.OS === 'web' && host.current) carryLaunchPoster(host.current);
  }, []);
  if (Platform.OS !== 'web') {
    const source = theme === 'dark' ? require('../../../../public/launch-planet-dark.png') : require('../../../../public/launch-planet-light.png');
    return <Image testID="launch-curtain-still" source={source} fadeDuration={0} style={styles.still} accessible={false}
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
 * decode-in fetches nothing of its own. Over a Still frame (the splash's on phones, the shell's poster on a curtain that
 * found it showing) it draws from that frame's moment, so the swap keeps the frame whenever it happens. Appearing in
 * (`appearIn`), the curtain draws nothing through the grace after it mounts, then decodes the mark in on its first
 * frame after it. The curtain draws across the whole window on the window's own glyph grid, where the poster's box
 * stands (`launchMarkOrigin`), so the first-open opening can carry the very same mark on (`publishLaunchCurtainMark`).
 */
function LiveMark({ theme, ink, leaving, curtain, appearIn }: Readonly<{
  theme: 'light' | 'dark'; ink: LoadingMarkInk | undefined; leaving: boolean; curtain: boolean; appearIn: boolean;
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
    // The live mark replaces the Still frame whole, so it waits for a poster that is still fading in.
    void Promise.all([loadGlyphSurface(), launchPosterWhole()]).then(([{ GlyphSurface }]) => {
      if (mounted) setSurface(() => GlyphSurface);
    }, () => {});
    return () => { mounted = false; };
  }, []);
  const leavingRef = React.useRef(leaving);
  leavingRef.current = leaving;
  const viewport = useWindowDimensions();
  // The web curtain's mark stands where the shell's poster box does, on the window's grid; a phone's in its own box.
  const box = curtain ? { width: viewport.width, height: viewport.height } : { width: loadingMarkSize, height: loadingMarkSize };
  const originRef = React.useRef<{ cx: number; cy: number; R: number } | undefined>(undefined);
  originRef.current = curtain ? launchMarkOrigin(box.width, box.height) : undefined;
  React.useLayoutEffect(() => {
    // Over the poster the mark is already on screen: an opening taking it before the first live frame carries it on
    // from the Still frame.
    if (curtain && !appearIn && originRef.current) {
      publishLaunchCurtainMark({ startMs: performance.now(), origin: originRef.current, decodesIn: false });
    }
  }, [appearIn, curtain]);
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
        if (curtain && origin) publishLaunchCurtainMark({ startMs: startedAt * 1_000, origin, decodesIn: appearIn });
      }
      // Appearing in, the decode starts on the renderer's own clock at its first frame after the grace. The curtain's
      // leave is its ready: the sweep in flight settles with the colour flowing in and no new pass starts.
      return appearIn ? load(seconds, origin, 1, startedAt, tone, undefined, leftAt ?? undefined)
        : load(seconds - startedAt, origin, 1, undefined, tone, undefined, leftAt === null ? undefined : leftAt - startedAt);
    };
  }, [appearIn, curtain, ink]);
  const motion = graceElapsed ? liveLoadingMotion : waitingForGrace;
  const onReady = React.useCallback<NonNullable<GlyphSurfaceProps['onReady']>>((status) => {
    setReady(status === 'ready');
    if (Platform.OS !== 'web') releaseNativeSplash();
  }, []);
  const Surface = surface;
  return <>
    {!ready && !appearIn && <StillMark theme={theme} />}
    {/* Over a Still frame the live mark shows once it has painted; appearing in, nothing is under it to keep. */}
    {Surface && <View pointerEvents="none" style={[curtain ? styles.window : styles.live, { opacity: ready || appearIn ? 1 : 0 }]}>
      <Surface testID="launch-curtain-live" theme={theme} width={box.width} height={box.height}
        scene={scene} motion={motion} onReady={onReady} />
    </View>}
  </>;
}

const styles = StyleSheet.create((theme) => ({
  state: { ...StyleSheet.absoluteFill, zIndex: CURTAIN_Z + 1 },
  phoneState: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.background.canvas,
  },
  mark: { width: loadingMarkSize, height: loadingMarkSize },
  curtain: {
    ...StyleSheet.absoluteFill,
    zIndex: CURTAIN_Z,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.background.canvas,
  },
  // An image takes its file's own size (twice the mark's) unless it is given one.
  still: { position: 'absolute', width: loadingMarkSize, height: loadingMarkSize },
  live: { width: loadingMarkSize, height: loadingMarkSize },
  window: { ...StyleSheet.absoluteFill },
}));
