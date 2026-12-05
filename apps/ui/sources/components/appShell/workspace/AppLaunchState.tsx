import * as React from 'react';
import { Image, Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { createLoadingMarkScene, loadingMarkSize } from '@happier-dev/brand/glyph-scene';

import type { GlyphMotion, GlyphSurfaceProps } from '@/components/atmosphere/glyph/glyphSurfaceTypes';
import { loadingMarkColour, loadingMarkInk } from '@/components/atmosphere/moments/planetMomentTimeline';
import type { LoadingMarkInk } from '@happier-dev/brand/glyph-scene';
import { motionTokens } from '@/components/ui/motion/motionTokens';
import { STILL_WAITING_AFTER_MS } from '@/components/ui/surfaces/SurfaceStateCard';
import { useSurfaceStateElapsedSeconds } from '@/components/ui/surfaces/useSurfaceStateElapsedSeconds';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { t } from '@/text';

import { hideAppSplash } from '@/boot/hideAppSplash';
import { finishLaunchCurtain, useLaunchCurtainHold, useLaunchCurtainState } from '@/boot/launchCurtain';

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
 * The Loading mark: live (breathing, digits gathering) unless reduced motion keeps its Still frame. The web curtain
 * (`whenStillWaiting`) starts on its Still frame, because the page is loading and rendering the app behind it and a
 * mark redrawn every frame takes the main thread from that work; it goes live only once the launch is still waiting.
 * It is grey in the theme's ink while loading; as the curtain leaves, the brand's colour flows into it over the leave.
 */
function LaunchMark({ whenStillWaiting = false, leaving = false }: Readonly<{ whenStillWaiting?: boolean; leaving?: boolean }>) {
  const { theme } = useUnistyles();
  const colourScheme = theme.dark ? 'dark' : 'light';
  const ink = loadingMarkInk(theme);
  if (useReducedMotionPreference()) return <StillMark theme={colourScheme} />;
  return whenStillWaiting ? <StillWaitingLiveMark theme={colourScheme} ink={ink} leaving={leaving} />
    : <LiveMark theme={colourScheme} ink={ink} leaving={leaving} live />;
}

/**
 * A launch that outlasts the app's one "still waiting" point (the surface states' own) shows it is alive: the mark
 * starts moving. A leaf, so the wait clock rerenders only the mark.
 */
function StillWaitingLiveMark(props: Readonly<{ theme: 'light' | 'dark'; ink: LoadingMarkInk | undefined; leaving: boolean }>) {
  const stillWaiting = useSurfaceStateElapsedSeconds() >= STILL_WAITING_AFTER_MS / 1_000;
  return <LiveMark {...props} live={stillWaiting} />;
}

/** The native splash's poster is this frame: once it is on screen the splash fades and the mark carries on. */
function releaseNativeSplash() {
  void hideAppSplash().catch(() => {});
}

/**
 * The launch curtain (web): the Loading mark over the app, from the first React frame until the first destination
 * has drawn. It carries the HTML shell's Still frame in the same rect and fades out when nothing holds it. Boot and
 * Account restore mount it once. It loads no renderer and draws no frames of its own unless the launch is still
 * waiting; reduced motion keeps the Still frame throughout.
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
    if (!node?.animate) {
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
      <LaunchMark whenStillWaiting leaving={leaving} />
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

/**
 * The live Loading mark, over its Still frame until it has painted. Its renderer loads once it is `live`; its scene
 * starts from the Still frame's moment, so the swap keeps the frame whenever it happens.
 */
function LiveMark({ theme, ink, leaving, live }: Readonly<{
  theme: 'light' | 'dark'; ink: LoadingMarkInk | undefined; leaving: boolean; live: boolean;
}>) {
  const [surface, setSurface] = React.useState<React.ComponentType<GlyphSurfaceProps> | null>(null);
  const [ready, setReady] = React.useState(false);
  React.useEffect(() => {
    if (!live) return;
    let mounted = true;
    void loadGlyphSurface().then(({ GlyphSurface }) => {
      if (mounted) setSurface(() => GlyphSurface);
    }, () => {});
    return () => { mounted = false; };
  }, [live]);
  const leavingRef = React.useRef(leaving);
  leavingRef.current = leaving;
  const scene = React.useMemo<GlyphSurfaceProps['scene']>(() => {
    const load = createLoadingMarkScene();
    const leaveS = motionTokens.atmosphere.leaveFadeMs / 1_000;
    let startedAt: number | null = null;
    let leftAt: number | null = null;
    return (seconds, readiness) => {
      if (readiness === 'still') return load(0, undefined, 1, undefined, ink && { ink, colour: 0 });
      startedAt ??= seconds;
      if (leavingRef.current) leftAt ??= seconds;
      const colour = leftAt === null ? 0 : loadingMarkColour(seconds - leftAt, leaveS);
      return load(seconds - startedAt, undefined, 1, undefined, ink && { ink, colour });
    };
  }, [ink]);
  const motion = React.useMemo<GlyphMotion>(() => ({ kind: 'sequence', continues: () => true }), []);
  const onReady = React.useCallback<NonNullable<GlyphSurfaceProps['onReady']>>((status) => {
    setReady(status === 'ready');
    if (Platform.OS !== 'web') releaseNativeSplash();
  }, []);
  const Surface = surface;
  return <>
    {!ready && <StillMark theme={theme} />}
    {Surface && <View pointerEvents="none" style={[styles.live, { opacity: ready ? 1 : 0 }]}>
      <Surface testID="launch-curtain-live" theme={theme} width={loadingMarkSize} height={loadingMarkSize}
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
}));
