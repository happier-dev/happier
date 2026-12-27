import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Animated, AppState, Platform, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import type { WelcomePlanetState } from '@happier-dev/brand/planet-placement';

import { takeLaunchCurtainMark, useLaunchCurtainHold, useLaunchCurtainState } from '@/boot/launchCurtain';
import type { GlyphSurfaceReadiness } from '@/components/atmosphere/glyph/glyphSurfaceTypes';
import type { WelcomeEntryViewModel } from '@/components/onboarding/preAuth/WelcomeEntryView';
import { findInteractiveWebStepTarget } from '@/components/ui/motion/stepMotion/capturePressedElement.web';
import { useStepMotionStage } from '@/components/ui/motion/stepMotion/StepMotionStage';
import { invokeDesktopHost, isDesktopHost, listenDesktopHostEvent } from '@/utils/platform/desktopHost';
import { readHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

import { FirstOpenContentLayout, FirstOpenOwnsWelcomePaint, FirstOpenWelcomeEpoch, FirstOpenWelcomeModelContext } from './FirstOpenWelcomeModelContext';
import { resolveInAppFirstFrame } from './inAppFirstFrame';
import type { OpeningContinuation } from './openingTimeline';
import type { FirstOpenAdmission } from './useFirstOpenBoot';
import { subscribeAppStateChange } from '@/utils/runtime/isRuntimeActive';

type Phase = 'preparing' | 'still' | 'settled' | { epoch: number; destinationPose: WelcomePlanetState; minLimb?: number; continueFrom?: OpeningContinuation };
type OverlayHost =
    | { kind: 'overlay'; epoch: number }
    | { kind: 'settled'; outcome: 'completed' | 'fallback' | 'interrupted' };

/** Presents the prepared decoration if available at the destination's first usable layout. */
export function FirstOpenHost({ opening, children, bootPending = false }: Readonly<{
    opening: FirstOpenAdmission;
    children: ReactNode;
    bootPending?: boolean;
}>) {
    const { decision, recordLayout, release } = opening;
    const acknowledgeContent = opening.decision === 'overlay-eligible' ? opening.acknowledgeContent : undefined;
    const scene = decision === 'in-app' ? opening.scene : null;
    const stage = useStepMotionStage();
    const activePlay = useRef(false);
    const readiness = useRef<GlyphSurfaceReadiness | null>(null);
    const [phase, setPhase] = useState<Phase>('preparing');
    const curtainState = useLaunchCurtainState();
    // Still can lay out, paint and release its curtain hold while the Loading mark is still leaving.
    const stillBehindCurtain = phase === 'still' && curtainState !== 'gone';
    const [opacity] = useState(() => new Animated.Value(1));
    const [replica, setReplica] = useState<number | null>(null);
    const [replicaClosed, setReplicaClosed] = useState(false);
    const welcome = useRef<WelcomeEntryViewModel | undefined>(undefined);
    const transmitted = useRef<WelcomeEntryViewModel | undefined>(undefined);
    const replicaLive = useRef(false);
    const publishWelcome = useCallback((model: WelcomeEntryViewModel) => {
        welcome.current = model;
        if (!replicaLive.current || transmitted.current === model) return;
        transmitted.current = model;
        void invokeDesktopHost('desktop_first_open_welcome', { welcome: model }).catch(() => {});
    }, []);
    const waitingForReplica = decision === 'overlay-eligible' && !replicaClosed;
    const playing = typeof phase === 'object';
    const wasPresenting = useRef(false);
    const presenting = playing || (replica !== null && !replicaClosed);
    const settle = useCallback(() => {
        activePlay.current = false;
        setPhase('settled');
    }, []);
    // The scene holds its last frame until the Welcome's own planet has painted under it (the desktop swap's rule).
    const welcomePainted = useRef(false);
    const buildSettled = useRef(false);
    // Only a Welcome planet on screen reports a paint. A Welcome left before its planet drew, or a destination without
    // one (a Home that cannot be reached), has nothing to wait for.
    const planets = useRef(0);
    const mountPlanet = useCallback(() => {
        planets.current++;
        return () => {
            planets.current--;
            if (planets.current > 0) return;
            if (activePlay.current && buildSettled.current) settle();
        };
    }, [settle]);
    const welcomePaint = useMemo(() => ({
        onPainted: () => {
            welcomePainted.current = true;
            if (activePlay.current && buildSettled.current) settle();
        },
        mountPlanet,
        planet: scene ? { create: scene.createOpeningPlanet, durationS: scene.openingSceneSeconds } : undefined,
    }), [mountPlanet, scene, settle]);
    const preparingPaint = useMemo(() => ({ onPainted: welcomePaint.onPainted, mountPlanet }), [mountPlanet, welcomePaint]);
    const fadeToRest = useCallback(() => {
        activePlay.current = false;
        opacity.setValue(0.65);
        setPhase('still');
    }, [opacity]);
    const skip = useCallback((options?: Readonly<{ focusDestination: boolean }>) => {
        if (!activePlay.current || !scene) return;
        fadeToRest();
        scene.skipFirstOpenDestination(options);
    }, [fadeToRest, scene]);
    /** The build takes a background press while it runs; once it has settled, the scene held for the planet does. */
    const pressBackground = useCallback(() => {
        if (!activePlay.current || !buildSettled.current) return false;
        skip({ focusDestination: true });
        return true;
    }, [skip]);
    const interrupt = useCallback(() => {
        if (!activePlay.current || !scene) return;
        settle();
        scene.skipFirstOpenDestination();
    }, [scene, settle]);
    const updateReady = useCallback((result: GlyphSurfaceReadiness) => {
        readiness.current = result;
        if (result === 'still') skip();
    }, [skip]);

    useLayoutEffect(() => {
        if (wasPresenting.current && !presenting) performance.mark?.('first_open:destination-handoff');
        wasPresenting.current = presenting;
    }, [presenting]);

    useLayoutEffect(() => {
        if (phase === 'still' || phase === 'settled') release();
    }, [phase, release]);

    useLayoutEffect(() => {
        if (!waitingForReplica) return;
        let listening = true;
        let unlisten: (() => void) | undefined;
        void listenDesktopHostEvent<OverlayHost>('first_open:host', (host) => {
            if (host.kind === 'settled') {
                replicaLive.current = false;
                setReplicaClosed(true);
                if (host.outcome === 'fallback') fadeToRest();
                else settle();
                return;
            }
            replicaLive.current = true;
            setReplica(host.epoch - performance.timeOrigin);
            if (welcome.current) publishWelcome(welcome.current);
        }).then(stop => {
            if (listening) unlisten = stop;
            else stop();
        }).catch(() => {
            if (!listening) return;
            setReplicaClosed(true);
            fadeToRest();
        });
        return () => {
            listening = false;
            replicaLive.current = false;
            unlisten?.();
        };
    }, [fadeToRest, publishWelcome, settle, waitingForReplica]);

    const onFirstLayout = useCallback((event: LayoutChangeEvent, destinationPose: WelcomePlanetState = 'welcome', minLimb?: number) => {
        if (!recordLayout(event)) return;
        if (acknowledgeContent) {
            transmitted.current = welcome.current;
            acknowledgeContent(event, welcome.current);
            settle();
            return;
        }
        // A desktop main webview commits this layout just before native shows it.
        if (scene && (isDesktopHost() || readHostActivelyViewed())
            && resolveInAppFirstFrame(decision, readiness.current, stage?.isBuildReady() ?? false) === 'play') {
            const epoch = performance.now();
            activePlay.current = true;
            // The opening takes the launch curtain's mark: on a slow boot it carries that very mark on, and the curtain
            // leaves at once instead of fading over it.
            const curtain = takeLaunchCurtainMark();
            const continueFrom = curtain ? { sinceS: Math.max(0, (epoch - curtain.startMs) / 1_000), origin: curtain.origin, decodesIn: curtain.decodesIn } : undefined;
            setPhase({ epoch, destinationPose, minLimb, continueFrom });
            void scene.buildFirstOpenDestination(epoch, { interactive: true }).then(outcome => {
                if (!activePlay.current) return;
                if (outcome !== 'settled') fadeToRest();
                else if (welcomePainted.current || planets.current === 0) settle();
                else buildSettled.current = true;
            }, () => skip());
            return;
        }
        fadeToRest();
    }, [acknowledgeContent, decision, fadeToRest, recordLayout, scene, settle, skip, stage]);

    useEffect(() => {
        if (phase !== 'still' || stillBehindCurtain) return;
        const fade = Animated.timing(opacity, { toValue: 1, duration: 200, useNativeDriver: Platform.OS !== 'web' });
        fade.start(({ finished }) => { if (finished) settle(); });
        return () => fade.stop();
    }, [opacity, phase, settle, stillBehindCurtain]);

    useEffect(() => {
        if (!playing || !scene) return;
        if (Platform.OS !== 'web') {
            const appState = subscribeAppStateChange((state) => { if (state !== 'active') interrupt(); });
            return appState;
        }
        if (typeof document === 'undefined') return;
        const key = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || !activePlay.current) return;
            event.preventDefault();
            skip({ focusDestination: true });
        };
        const pointer = (event: PointerEvent) => {
            if (!findInteractiveWebStepTarget(event.target) && pressBackground()) event.preventDefault();
        };
        const visibility = () => { if (document.hidden) interrupt(); };
        document.addEventListener('keydown', key, true);
        document.addEventListener('pointerdown', pointer, true);
        document.addEventListener('visibilitychange', visibility);
        return () => {
            document.removeEventListener('keydown', key, true);
            document.removeEventListener('pointerdown', pointer, true);
            document.removeEventListener('visibilitychange', visibility);
        };
    }, [interrupt, playing, pressBackground, scene, skip]);

    const contentLayout = phase === 'preparing' ? onFirstLayout : null;
    // A Still destination can use the page base if its decorative planet has not painted yet.
    const preparingLaunch = decision !== 'overlay-eligible' && phase === 'preparing';
    useLaunchCurtainHold(preparingLaunch);
    const Scene = scene?.FirstOpenScene;
    const holdingDestination = (decision === 'in-app' && phase === 'preparing') || stillBehindCurtain;
    return (
        <View style={bootPending ? [StyleSheet.absoluteFill, { opacity: 0 }] : { flex: 1, position: 'relative' }}
            pointerEvents={bootPending ? 'none' : undefined}
            // A control under the finger claims the touch first.
            onStartShouldSetResponder={playing && Platform.OS !== 'web' ? pressBackground : undefined}>
            <Animated.View style={{ flex: 1, opacity: holdingDestination ? 0 : opacity }}
                pointerEvents={holdingDestination ? 'none' : undefined}
                aria-hidden={holdingDestination || undefined}
                importantForAccessibility={holdingDestination ? 'no-hide-descendants' : undefined}>
                <FirstOpenContentLayout.Provider value={contentLayout}>
                    <FirstOpenWelcomeEpoch.Provider value={typeof phase === 'object' ? phase.epoch : replicaClosed ? null : replica}>
                        <FirstOpenOwnsWelcomePaint.Provider value={playing ? welcomePaint : preparingLaunch ? preparingPaint : null}>
                            <FirstOpenWelcomeModelContext.Provider value={waitingForReplica ? publishWelcome : null}>
                                {children}
                            </FirstOpenWelcomeModelContext.Provider>
                        </FirstOpenOwnsWelcomePaint.Provider>
                    </FirstOpenWelcomeEpoch.Provider>
                </FirstOpenContentLayout.Provider>
            </Animated.View>
            {Scene && decision === 'in-app' && (phase === 'preparing' || typeof phase === 'object')
                ? <Scene epoch={typeof phase === 'object' ? phase.epoch : null}
                    destinationPose={typeof phase === 'object' ? phase.destinationPose : undefined}
                    minLimb={typeof phase === 'object' ? phase.minLimb : undefined}
                    continueFrom={typeof phase === 'object' ? phase.continueFrom : undefined}
                    onReady={updateReady} warmup={opening.warmup} />
                : null}
        </View>
    );
}
