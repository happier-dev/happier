import * as React from 'react';
import { interpolatePlanetPose, type GlyphPlanetGeometry } from '@happier-dev/brand/planet-placement';

import { easeInOutCubic } from '@/components/ui/motion/stepMotion/stepMotionChoreography';
import { readReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/**
 * The one owner of "Home is ready", and of the way there from Welcome.
 *
 * Ready means Home's own layout is on screen: its composer, greeting and rail (`presentReadyHome`). It never waits for
 * guidance, Machines or anything else Home fills in afterwards.
 *
 * Signing in on Welcome keeps Welcome in front while Home loads behind it (`beginHomeArrival`). Ready Home then starts
 * the one move: Welcome's words go, its page dissolves into Home, and the planet glides from the pose on screen to its
 * place behind the composer.
 */

/** The move's length; its parts are fixed shares of it (lab first-arrival-1212, version D). */
export const HOME_ARRIVAL_MOVE_MS = 720;
/** Reduced motion replaces the move with one cross-fade. */
export const HOME_ARRIVAL_STILL_MS = 200;
/**
 * The move's shares, from its first frame. Welcome's words go first, so for a moment only the planet is on screen; then
 * Welcome's page dissolves into Home, and what Home draws over Welcome (the phone's tab bar) comes in on the same clock.
 */
export const HOME_ARRIVAL_WORDS_LEAVE = { delayMs: 0, durationMs: 180 } as const;
export const HOME_ARRIVAL_PAGE_DISSOLVE = { delayMs: 120, durationMs: 360 } as const;

/** Home's planet in its own canvas, and where that canvas stands in the window. */
export type HomePlanetPlace = Readonly<{ geometry: GlyphPlanetGeometry; x: number; y: number }>;

/**
 * The planet's two ends in window coordinates, so the canvases of both pages draw one body. `x`/`y` is where Home's
 * canvas stands: Welcome's takes the same glyph rows and columns, or the two would show two rims.
 */
export type HomeArrivalPlanet = Readonly<{ from: GlyphPlanetGeometry; to: GlyphPlanetGeometry; x: number; y: number }>;

/** Where the planet stands `seconds` into the move. */
export function homeArrivalPlanetPose(planet: HomeArrivalPlanet, seconds: number): GlyphPlanetGeometry {
    return interpolatePlanetPose(planet.from, planet.to, easeInOutCubic(Math.min(1, Math.max(0, seconds * 1000 / HOME_ARRIVAL_MOVE_MS))));
}

/** The same body for a canvas that stands at `origin` in the window. */
export function offsetPlanetGeometry<Geometry extends GlyphPlanetGeometry>(geometry: Geometry, x: number, y: number): Geometry {
    return {
        ...geometry, cx: geometry.cx + x, cy: geometry.cy + y,
        ...(geometry.limb === undefined ? {} : { limb: geometry.limb + y }),
    };
}

export type HomeArrival =
    | Readonly<{ phase: 'none' }>
    | Readonly<{
        phase: 'waiting';
        startedAt: number;
        /** A button on Welcome carries this wait; another step keeps its own busy state. */
        onButton: boolean;
        /** The person tried again: the button already says what it is doing. */
        retried: boolean;
    }>
    | Readonly<{ phase: 'failed'; message: string | null; retry: () => void; abandon: () => void }>
    | Readonly<{
        phase: 'moving';
        /** When the move's first frame was drawn. `null` while both pages take their places for it. */
        epoch: number | null;
        reduced: boolean;
        planet: HomeArrivalPlanet | null;
    }>;

const NONE: HomeArrival = { phase: 'none' };
type HomeArrivalMove = Extract<HomeArrival, { phase: 'moving' }>;
const listeners = new Set<() => void>();
let arrival: HomeArrival = NONE;
let stepMotionPending = false;
let presentedHomes = 0;
let readWelcomePlanet: (() => GlyphPlanetGeometry | null) | null = null;
let startWelcomeWordsFade: (() => Animation | undefined) | null = null;
let preparedMove: { move: HomeArrivalMove; words: Animation; frame: number } | null = null;
let welcomeInFront = false;

export type HomeMachineArrival = Readonly<{ machineId: string; scope: ServerAccountScopeLifetime }>;
let machineArrival: HomeMachineArrival | null = null;
let machineArrivalRetirement: ReturnType<ServerAccountScopeLifetime['onRetire']> | undefined;

export function settleHomeMachineArrival(expected: HomeMachineArrival): void {
    if (machineArrival !== expected) return;
    machineArrival = null;
    machineArrivalRetirement?.dispose();
    machineArrivalRetirement = undefined;
    publish();
}

export function beginHomeMachineArrival(next: HomeMachineArrival): void {
    machineArrivalRetirement?.dispose();
    machineArrival = next;
    machineArrivalRetirement = next.scope.onRetire(() => settleHomeMachineArrival(next));
    publish();
}

const readHomeMachineArrival = () => machineArrival;

export function useHomeMachineArrival(): HomeMachineArrival | null {
    return React.useSyncExternalStore(subscribeHomeArrival, readHomeMachineArrival, readHomeMachineArrival);
}

function publish(): void {
    for (const listener of listeners) listener();
}

function setArrival(next: HomeArrival): void {
    if (arrival === next) return;
    if (next.phase !== 'moving' && preparedMove) {
        cancelAnimationFrame(preparedMove.frame);
        preparedMove.words.cancel();
        preparedMove = null;
    }
    arrival = next;
    publish();
}

export function readHomeArrival(): HomeArrival {
    return arrival;
}

export function useHomeArrival(): HomeArrival {
    return React.useSyncExternalStore(subscribeHomeArrival, readHomeArrival, readHomeArrival);
}

/** The phase alone: a page that only needs to know that it is arriving does not render with each step of the move. */
export function useHomeArrivalPhase<Value>(select: (phase: HomeArrival['phase']) => Value): Value {
    const read = () => select(arrival.phase);
    return React.useSyncExternalStore(subscribeHomeArrival, read, read);
}

/** Whether signing in now happens on Welcome, which stays in front by itself. */
export function isWelcomeInFront(): boolean {
    return welcomeInFront;
}

export function setWelcomeInFront(inFront: boolean): void {
    welcomeInFront = inFront;
}

/** Welcome stays in front from here until Home is ready. */
export function beginHomeArrival(options: Readonly<{ onButton: boolean }>): void {
    if (arrival.phase === 'waiting') return;
    setArrival({ phase: 'waiting', startedAt: performance.now(), onButton: options.onButton, retried: false });
}

/** The wait did not end. Resolves once the person tries again (`true`) or does something else (`false`). */
export function failHomeArrival(message: string | null): Promise<boolean> {
    return new Promise((resolve) => {
        const settle = (again: boolean) => {
            if (arrival !== failed) return;
            setArrival(again ? { phase: 'waiting', startedAt: performance.now(), onButton: true, retried: true } : NONE);
            resolve(again);
        };
        const failed: HomeArrival = { phase: 'failed', message, retry: () => settle(true), abandon: () => settle(false) };
        setArrival(failed);
    });
}

/** Nothing was signed in after all: Welcome is an ordinary page again. */
export function cancelHomeArrival(): void {
    if (arrival.phase === 'failed') arrival.abandon();
    else if (arrival.phase === 'waiting') setArrival(NONE);
}

const glideTo = (from: GlyphPlanetGeometry, to: HomePlanetPlace): HomeArrivalPlanet =>
    ({ from, to: offsetPlanetGeometry(to.geometry, to.x, to.y), x: to.x, y: to.y });

/** Home measured its hero again: the move under way ends there, for both canvases at once. */
export function retargetHomeArrival(to: HomePlanetPlace | null): void {
    const moving = arrival.phase === 'moving' ? arrival : preparedMove?.move;
    if (!moving?.planet || !to) return;
    const next = glideTo(moving.planet.from, to);
    const { x, y, to: last } = moving.planet;
    if (next.x === x && next.y === y && next.to.cx === last.cx && next.to.cy === last.cy && next.to.R === last.R) return;
    const retargeted = { ...moving, planet: next };
    if (arrival.phase === 'moving') setArrival(retargeted);
    else if (preparedMove) preparedMove.move = retargeted;
}

/** Starts the move. A destination that is not Home (or shows no planet) is dissolved into, without a glide. */
export function moveHomeArrival(to: HomePlanetPlace | null): void {
    if (preparedMove || (arrival.phase !== 'waiting' && arrival.phase !== 'failed')) return;
    const reduced = readReducedMotionPreference();
    const from = to && !reduced ? readWelcomePlanet?.() ?? null : null;
    const poised: HomeArrivalMove = { phase: 'moving', epoch: null, reduced, planet: from && to ? glideTo(from, to) : null };
    const words = reduced ? undefined : startWelcomeWordsFade?.();
    if (words) {
        // Give WebKit a paint to commit the opacity animation before revealing Home and focusing its composer.
        const pending = { move: poised, words, frame: requestAnimationFrame(() => {
            pending.frame = requestAnimationFrame(() => setArrival({ ...pending.move, epoch: performance.now() }));
        }) };
        preparedMove = pending;
        return;
    }
    setArrival(poised);
    // Words, page and planet start together, on the frame after this commit, however long that took.
    requestAnimationFrame(() => {
        if (arrival.phase === 'moving' && arrival.epoch === null) setArrival({ ...arrival, epoch: performance.now() });
    });
}

export function finishHomeArrival(): void {
    if (arrival.phase === 'moving') setArrival(NONE);
}

/** Resolves when no arrival is under way, so an action that signs in stays the one in flight until Home is there. */
export function whenHomeArrivalEnds(): Promise<void> {
    if (arrival.phase === 'none') return Promise.resolve();
    return new Promise((resolve) => {
        const unsubscribe = subscribeHomeArrival(() => {
            if (arrival.phase !== 'none') return;
            unsubscribe();
            resolve();
        });
    });
}

/** Welcome's planet as it stands now, read once when the move starts. */
export function registerWelcomePlanet(read: () => GlyphPlanetGeometry | null): () => void {
    readWelcomePlanet = read;
    return () => { if (readWelcomePlanet === read) readWelcomePlanet = null; };
}

/** The retained Welcome panel starts its web words fade before Home's move is published. */
export function registerWelcomeWordsFade(start: () => Animation | undefined): () => void {
    startWelcomeWordsFade = start;
    return () => { if (startWelcomeWordsFade === start) startWelcomeWordsFade = null; };
}

/** A separate sign-in route still hands over through the step stage (`revealFirstArrivalHome`). */
export function isHomeArrivalMotionPending(): boolean {
    return stepMotionPending;
}

const readHomeArrivalComposerFocus = () => arrival.phase === 'moving' || stepMotionPending;

/** On first presentation, either arrival hands typing to the same Home composer. */
export function useHomeArrivalComposerFocus(): boolean {
    return React.useSyncExternalStore(subscribeHomeArrival, readHomeArrivalComposerFocus, readHomeArrivalComposerFocus);
}

/** Home is ready and nothing is still moving over it. */
export function isHomeArrivalSettled(): boolean {
    return arrival.phase === 'none' && !stepMotionPending && presentedHomes > 0;
}

export function setHomeArrivalMotionPending(pending: boolean): void {
    if (stepMotionPending === pending) return;
    stepMotionPending = pending;
    publish();
}

/** Home is ready. Keeps that scoped to the lifetime of the focused, successfully presented Home. */
export function presentReadyHome(planet: HomePlanetPlace | null = null): () => void {
    const previous = isHomeArrivalSettled();
    presentedHomes++;
    if (arrival.phase === 'waiting' || arrival.phase === 'failed') moveHomeArrival(planet);
    else if (previous !== isHomeArrivalSettled()) publish();
    return () => {
        const previous = isHomeArrivalSettled();
        presentedHomes--;
        if (previous !== isHomeArrivalSettled()) publish();
    };
}

export function subscribeHomeArrival(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}

/** Another page stands where Home would: Welcome dissolves into it, as it does into Home. */
export function useArrivalWithoutHome(stands: boolean): void {
    const waiting = useHomeArrivalPhase(phase => phase === 'waiting');
    React.useEffect(() => { if (stands && waiting) moveHomeArrival(null); }, [stands, waiting]);
}

/** An admitted Home child keeps its mounted state through later focus changes. */
export function useHasHomeArrived(): boolean {
    const [arrived, setArrived] = React.useState(isHomeArrivalSettled);
    React.useEffect(() => {
        if (arrived) return;
        const admit = () => {
            if (isHomeArrivalSettled()) setArrived(true);
        };
        const unsubscribe = subscribeHomeArrival(admit);
        admit();
        return unsubscribe;
    }, [arrived]);
    return arrived;
}
