import * as React from 'react';
import { Animated, Platform, View, type LayoutChangeEvent } from 'react-native';

import { motionTokens } from '@/components/ui/motion/motionTokens';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';

/**
 * The composer's slot on a phone screen. Two surfaces can claim it: an open Find seats its bar (and note)
 * here as one unit, in place of the composer (Find lab F1p); a phone transcript's "Hide composer" folds the
 * composer away with no bar in its place (owner 12-02). The composer is hidden, never unmounted, so its draft
 * and focus state survive either. The slot decides between them, so they never compete: the latest claim
 * holds the slot; a claim it displaces either lets go (a fold expands, `onDisplaced`) or waits beneath it and
 * takes the slot back when the holder lets go (Find, after a fold ends).
 */
type FindComposerSlotSeat = Readonly<{ node: React.ReactNode; leaving: boolean }>;
type FindComposerSlotClaim = { seat: FindComposerSlotSeat; onDisplaced?: () => void };
type FindComposerSlotStore = Readonly<{
    get(): FindComposerSlotSeat | null;
    holder(): symbol | null;
    claim(id: symbol, seat: FindComposerSlotSeat, onDisplaced?: () => void): void;
    update(id: symbol, seat: FindComposerSlotSeat): void;
    release(id: symbol): void;
    subscribe(listener: () => void): () => void;
}>;

function createFindComposerSlotStore(): FindComposerSlotStore {
    // In claim order: the last holds the slot.
    const claims = new Map<symbol, FindComposerSlotClaim>();
    const listeners = new Set<() => void>();
    let holder: symbol | null = null;
    const notify = () => { for (const listener of listeners) listener(); };
    const top = () => { let last: symbol | null = null; for (const id of claims.keys()) last = id; return last; };
    return {
        get: () => (holder === null ? null : claims.get(holder)?.seat ?? null),
        holder: () => holder,
        claim(id, seat, onDisplaced) {
            if (claims.has(id)) return;
            const displaced = holder === null ? undefined : claims.get(holder);
            claims.set(id, { seat, onDisplaced });
            holder = id;
            notify();
            displaced?.onDisplaced?.();
        },
        update(id, seat) {
            const claim = claims.get(id);
            if (!claim || (claim.seat.node === seat.node && claim.seat.leaving === seat.leaving)) return;
            claim.seat = seat;
            if (holder === id) notify();
        },
        release(id) {
            if (!claims.delete(id)) return;
            if (holder !== id) return;
            holder = top();
            notify();
        },
        subscribe(listener) {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
    };
}

const FindComposerSlotContext = React.createContext<FindComposerSlotStore | null>(null);
const subscribeNone = () => () => {};
const readNone = () => null;
const readFalse = () => false;
const isReplacingComposer = (seat: FindComposerSlotSeat | null): seat is FindComposerSlotSeat & { leaving: false } => seat !== null && !seat.leaving;
const HIDDEN_STYLE = Object.freeze({ display: 'none' as const });
const RELATIVE_STYLE = Object.freeze({ position: 'relative' as const });
const LEAVING_OVERLAY_STYLE = Object.freeze({ position: 'absolute' as const, left: 0, right: 0, top: 0 });

/** Subscribe only to slot ownership, not to each frame published by the seated bar. */
export function useFindComposerSlotReplacing(): boolean {
    const store = React.useContext(FindComposerSlotContext);
    const readReplacing = React.useCallback(() => isReplacingComposer(store?.get() ?? null), [store]);
    return React.useSyncExternalStore(store?.subscribe ?? subscribeNone, readReplacing, readFalse);
}

export function FindComposerSlotProvider(props: Readonly<{ children: React.ReactNode }>) {
    const [store] = React.useState(createFindComposerSlotStore);
    return <FindComposerSlotContext.Provider value={store}>{props.children}</FindComposerSlotContext.Provider>;
}

/**
 * Where the screen mounts its composer. An open seated Find bar shows here instead; while it leaves, the
 * composer is already back (visible, focusable) and the bar's last frame settles out over it. A fold slides
 * the composer down its own height and fades it (the standard motion, at once under reduced motion) before it
 * leaves the layout, and slides it back up when the fold ends; the screen's layout changes once, at the end
 * of the fold and the start of the unfold.
 */
export function FindComposerSlotHost(props: Readonly<{ composer: React.ReactNode }>) {
    const store = React.useContext(FindComposerSlotContext);
    const seat = React.useSyncExternalStore(store?.subscribe ?? subscribeNone, store?.get ?? readNone, readNone);
    const replacing = isReplacingComposer(seat);
    const folded = replacing && seat.node === null;
    const reducedMotion = useReducedMotionPreference();
    const [foldHidden, setFoldHidden] = React.useState(folded);
    // 0: in place; 1: folded down by its own height and faded out.
    const [progress] = React.useState(() => new Animated.Value(folded ? 1 : 0));
    const [height] = React.useState(() => new Animated.Value(0));
    const settledFoldedRef = React.useRef(folded);
    React.useLayoutEffect(() => {
        if (settledFoldedRef.current === folded) return undefined;
        settledFoldedRef.current = folded;
        progress.stopAnimation();
        if (reducedMotion) {
            progress.setValue(folded ? 1 : 0);
            setFoldHidden(folded);
            return undefined;
        }
        if (!folded) setFoldHidden(false);
        const animation = Animated.timing(progress, {
            toValue: folded ? 1 : 0,
            duration: motionTokens.durationMs.base,
            easing: motionTokens.easing.standard,
            useNativeDriver: Platform.OS !== 'web',
        });
        animation.start(({ finished }) => { if (finished && folded) setFoldHidden(true); });
        return () => animation.stop();
    }, [folded, progress, reducedMotion]);
    // A hidden composer lays out at zero: it keeps the last height it had on screen.
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        if (event.nativeEvent.layout.height > 0) height.setValue(event.nativeEvent.layout.height);
    }, [height]);
    const visibleStyle = React.useMemo(
        () => [
            RELATIVE_STYLE,
            {
                opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
                transform: [{ translateY: Animated.multiply(progress, height) }],
            },
        ],
        [height, progress],
    );
    const hidden = (replacing && !folded) || (folded && foldHidden);
    return <>
        {replacing && !folded ? <View testID="find-composer-slot">{seat.node}</View> : null}
        <Animated.View onLayout={onLayout} style={hidden ? HIDDEN_STYLE : visibleStyle}>
            {props.composer}
            {seat?.leaving ? <View pointerEvents="none" style={LEAVING_OVERLAY_STYLE}>{seat.node}</View> : null}
        </Animated.View>
    </>;
}

/**
 * Claims the screen's composer slot while `active`: `node` shows in place of the composer (Find's bar), or with
 * `node` null the composer folds away. `onDisplaced` runs when a later claim takes the slot: a fold expands there;
 * a claim without it waits and takes the slot back when the later one lets go. Returns whether this claim holds it.
 */
export function useFindComposerSlotSeat(node: React.ReactNode, active: boolean, leaving = false, onDisplaced?: () => void): boolean {
    const store = React.useContext(FindComposerSlotContext);
    const [id] = React.useState(() => Symbol('composer-slot-claim'));
    const claiming = Boolean(store) && active;
    const onDisplacedRef = React.useRef(onDisplaced);
    onDisplacedRef.current = onDisplaced;
    // Whether this claim has reached the store: a new claim takes the slot, so until then it is the holder to be.
    const claimedRef = React.useRef(false);
    // The claim starts and ends with `claiming`; each commit's frame is carried by the effect below.
    const seatRef = React.useRef<FindComposerSlotSeat>({ node, leaving });
    seatRef.current = { node, leaving };
    React.useLayoutEffect(() => {
        if (!store || !claiming) return;
        store.claim(id, seatRef.current, () => onDisplacedRef.current?.());
        claimedRef.current = true;
        return () => { claimedRef.current = false; store.release(id); };
    }, [store, claiming, id]);
    // Every commit carries the bar's latest frame into the slot; the slot re-renders alone.
    React.useLayoutEffect(() => { if (store && claiming) store.update(id, { node, leaving }); });
    const readHolds = React.useCallback(() => store?.holder() === id, [store, id]);
    const holds = React.useSyncExternalStore(store?.subscribe ?? subscribeNone, readHolds, readFalse);
    return claiming && (holds || !claimedRef.current);
}
