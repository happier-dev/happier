import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useUnistyles } from 'react-native-unistyles';
import type { HappierDropVerdict } from '@happier-dev/plugin-ui/presentation';
import type { EntityDragItemV1 } from '@happier-dev/protocol/plugins/ui';

import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { resolveCanonicalEntityDragDropRuntime } from '../entityDragDropHooks';
import type { EntityDragDropRuntime } from '../entityDragDropTypes';
import { describeEntityDropSettled } from './entityDropOutcome';
import { useTreeDropFlashHighlight } from './useTreeDropFlashHighlight';

/**
 * The lasting line a late refusal leaves under its source (DnD lab ST4): after the carried card
 * springs home, the row flashes once and keeps one quiet line that names the verb, the target and the
 * owner's reason ("Couldn't put Review #2481 under Fix settings modal remount · This session was just
 * moved. Try again"). An unknown result says so in the same line; nothing blocks with an alert.
 *
 * The runtime's settled verdict ends with its feedback; this keeps only its words, in a per-realm
 * presentation store, until the person's next interaction is over: the next carry anywhere, or (web) the
 * next click or key in the window. The line takes room, so it never leaves while a press or a carry is
 * under way: the rows below would move under the pointer, and the browser would then drag or drop on
 * another row than the one pressed. Touch has no window-wide signal, so the line offers Dismiss there.
 * An applied move keeps no words: its row flashes once where it landed (lab ST6), in every motion mode.
 */

type SettledNotice = Readonly<{
    sourceId: string;
    item: EntityDragItemV1;
    itemTitle: string | null;
    verdict: HappierDropVerdict;
}>;

type SettledNoticeStore = Readonly<{
    get: () => SettledNotice | null;
    subscribe: (listener: () => void) => () => void;
    subscribeSource: (sourceId: string, listener: () => void) => () => void;
    subscribeItemKey: (itemKey: string, listener: () => void) => () => void;
    dismiss: () => void;
}>;

/** Canonical settled-notice bucket key for an entity item so list rows subscribe only to their own item. */
export function resolveEntityDropSettledItemKey(item: EntityDragItemV1): string | null {
    switch (item.kind) {
        case 'session':
            return `session:${item.address.sessionId}`;
        case 'session-folder':
            return `session-folder:${item.scope.serverId}:${item.folderId}`;
        case 'session-workspace':
            return `session-workspace:${item.workspaceId}`;
        case 'session-board-item':
            return `session-board-item:${item.address.sessionId}:${item.itemId}`;
        default:
            return null;
    }
}

const stores = new WeakMap<EntityDragDropRuntime, SettledNoticeStore>();
const DISMISS_EVENTS = ['click', 'keydown'] as const;

function createSettledNoticeStore(runtime: EntityDragDropRuntime): SettledNoticeStore {
    let notice: SettledNotice | null = null;
    const wildcardListeners = new Set<() => void>();
    const listenersBySourceId = new Map<string, Set<() => void>>();
    const listenersByItemKey = new Map<string, Set<() => void>>();
    // The carried item's name, read while its source is still registered.
    let carried: Readonly<{ sourceId: string; title: string | null }> | null = null;
    let windowTarget: EventTarget | null = null;
    let moving = false;
    const onInteraction = () => { if (!moving) set(null); };
    const listen = (next: boolean) => {
        const target = typeof window === 'undefined' ? null : window;
        if (next && !windowTarget && typeof target?.addEventListener === 'function' && typeof target.removeEventListener === 'function') {
            windowTarget = target;
            for (const type of DISMISS_EVENTS) windowTarget.addEventListener(type, onInteraction, true);
        } else if (!next && windowTarget) {
            for (const type of DISMISS_EVENTS) windowTarget.removeEventListener(type, onInteraction, true);
            windowTarget = null;
        }
    };
    const notifyBucket = (map: Map<string, Set<() => void>>, key: string) => {
        const setForKey = map.get(key);
        if (!setForKey || setForKey.size === 0) return;
        if (setForKey.size === 1) {
            for (const listener of setForKey) listener();
            return;
        }
        for (const listener of [...setForKey]) listener();
    };
    const set = (next: SettledNotice | null) => {
        if (notice === next) return;
        const previous = notice;
        notice = next;
        listen(next !== null);
        if (previous) notifyBucket(listenersBySourceId, previous.sourceId);
        if (next && next.sourceId !== previous?.sourceId) notifyBucket(listenersBySourceId, next.sourceId);
        const previousItemKey = previous ? resolveEntityDropSettledItemKey(previous.item) : null;
        const nextItemKey = next ? resolveEntityDropSettledItemKey(next.item) : null;
        if (previousItemKey !== null) notifyBucket(listenersByItemKey, previousItemKey);
        if (nextItemKey !== null && nextItemKey !== previousItemKey) notifyBucket(listenersByItemKey, nextItemKey);
        if (wildcardListeners.size > 0) {
            for (const listener of [...wildcardListeners]) listener();
        }
    };
    const subscribeRuntime = runtime.subscribePhase ?? runtime.subscribeSnapshot ?? runtime.subscribe;
    subscribeRuntime(() => {
        const snapshot = runtime.getSnapshot();
        const moveEnded = moving;
        moving = snapshot.phase === 'carrying' || snapshot.phase === 'pending';
        if (moving) {
            if (snapshot.sourceId && carried?.sourceId !== snapshot.sourceId) carried = { sourceId: snapshot.sourceId, title: runtime.describeSource(snapshot.sourceId)?.title ?? null };
            return;
        }
        const verdict: HappierDropVerdict = { phase: snapshot.phase, admission: snapshot.admission, outcome: snapshot.outcome };
        if (snapshot.phase !== 'settled' || !snapshot.sourceId || !snapshot.item
            || (!landedAt(verdict) && !describeEntityDropSettled(verdict))) {
            // The move ended without words of its own, so an older line has had its next interaction.
            if (moveEnded) set(null);
            return;
        }
        const title = runtime.describeSource(snapshot.sourceId)?.title
            ?? (carried?.sourceId === snapshot.sourceId ? carried.title : null);
        set({ sourceId: snapshot.sourceId, item: snapshot.item, itemTitle: title, verdict });
    });
    return {
        get: () => notice,
        subscribe: listener => { wildcardListeners.add(listener); return () => { wildcardListeners.delete(listener); }; },
        subscribeSource: (sourceId, listener) => {
            let setForSource = listenersBySourceId.get(sourceId);
            if (!setForSource) {
                setForSource = new Set();
                listenersBySourceId.set(sourceId, setForSource);
            }
            setForSource.add(listener);
            return () => {
                const current = listenersBySourceId.get(sourceId);
                if (!current) return;
                current.delete(listener);
                if (current.size === 0) listenersBySourceId.delete(sourceId);
            };
        },
        subscribeItemKey: (itemKey, listener) => {
            let setForKey = listenersByItemKey.get(itemKey);
            if (!setForKey) {
                setForKey = new Set();
                listenersByItemKey.set(itemKey, setForKey);
            }
            setForKey.add(listener);
            return () => {
                const current = listenersByItemKey.get(itemKey);
                if (!current) return;
                current.delete(listener);
                if (current.size === 0) listenersByItemKey.delete(itemKey);
            };
        },
        dismiss: () => set(null),
    };
}

/** An applied move: the row it moved flashes once where it landed (lab ST6), with no words. */
function landedAt(verdict: HappierDropVerdict): boolean {
    return verdict.admission?.status === 'allowed' && verdict.outcome?.status === 'applied';
}

function settledNotices(runtime: EntityDragDropRuntime): SettledNoticeStore {
    const canonicalRuntime = resolveCanonicalEntityDragDropRuntime(runtime);
    let store = stores.get(canonicalRuntime);
    if (!store) {
        store = createSettledNoticeStore(canonicalRuntime);
        stores.set(canonicalRuntime, store);
    }
    return store;
}

/** Starts keeping late outcomes for this realm; the realm's feedback host calls it once. */
export function useEntityDropSettledNotices(runtime: EntityDragDropRuntime): void {
    settledNotices(runtime);
}

/** Which source a row is: its registered id, its canonical item key, or (for sources prepared per carry) its carried item. */
export type EntityDropSettledMatch = Readonly<{
    sourceId?: string;
    itemKey?: string;
    item?: (item: EntityDragItemV1) => boolean;
}>;

function useSettledNotice(runtime: EntityDragDropRuntime, match: EntityDropSettledMatch): SettledNotice | null {
    const store = settledNotices(runtime);
    const matchRef = React.useRef(match);
    matchRef.current = match;
    const exactSourceId = match.item === undefined ? match.sourceId : undefined;
    const exactItemKey = exactSourceId === undefined ? match.itemKey : undefined;
    const subscribe = React.useCallback(
        (listener: () => void) => exactSourceId !== undefined
            ? store.subscribeSource(exactSourceId, listener)
            : exactItemKey !== undefined
                ? store.subscribeItemKey(exactItemKey, listener)
                : store.subscribe(listener),
        [exactItemKey, exactSourceId, store],
    );
    // Leaf-only subscription: a row wakes only when its own notice appears or clears.
    return React.useSyncExternalStore(subscribe, () => {
        const notice = store.get();
        if (!notice) return null;
        const current = matchRef.current;
        return (current.sourceId !== undefined && current.sourceId === notice.sourceId) || current.item?.(notice.item) === true ? notice : null;
    }, () => null);
}

/** Mounted only while a notice shows, so idle rows carry no animation driver. */
function SettledFlash(props: Readonly<{ style?: StyleProp<ViewStyle>; testID?: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    const flash = useTreeDropFlashHighlight();
    const trigger = flash.trigger;
    // Once, when the row's notice appears: it answers "it landed here" or "it came back here", and is
    // the reduced-motion cue (opacity only; nothing travels).
    React.useEffect(() => { trigger(); }, [trigger]);
    const animatedStyle = useAnimatedStyle(() => ({ opacity: flash.progress.value }));
    return (
        <Animated.View
            pointerEvents="none"
            testID={props.testID}
            style={[
                { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: theme.colors.state.active.background },
                props.style,
                animatedStyle,
            ]}
        />
    );
}

const FILL_STYLE = { flexGrow: 1 } as const;

type EntityDropSettledFeedbackInput = Readonly<{
    runtime: EntityDragDropRuntime;
    match: EntityDropSettledMatch;
    /** Insets and corner of the row the flash lies over, so its corners coincide with the row's. */
    flashStyle?: StyleProp<ViewStyle>;
    /** Where the line sits under the row (its inset matches the row's content). */
    lineStyle?: StyleProp<ViewStyle>;
    testID?: string;
}>;

/**
 * The feedback of a row that has a box of its own: `flash` is drawn as the last child of that box and `line` right
 * after it. A list whose rows are mounted by the dozen while scrolling uses this, so an idle row adds no element.
 */
export function useEntityDropSettledFeedback(props: EntityDropSettledFeedbackInput): Readonly<{ flash: React.ReactElement | null; line: React.ReactElement | null }> {
    const notice = useSettledNotice(props.runtime, props.match);
    if (!notice) return NO_FEEDBACK;
    const settled = describeEntityDropSettled(notice.verdict, notice.itemTitle);
    const landed = landedAt(notice.verdict);
    const outcome = notice.verdict.outcome;
    return {
        flash: settled || landed ? <SettledFlash key={notice.sourceId} style={props.flashStyle}
            testID={props.testID && landed ? `${props.testID}-landed` : undefined} /> : null,
        line: settled ? (
            <View style={props.lineStyle}>
                <SurfaceStateCard
                    testID={props.testID ? `${props.testID}-settled` : undefined}
                    size="line"
                    kind={settled.kind === 'refused' ? 'error' : 'warning'}
                    title={settled.title}
                    reason={settled.detail}
                    diagnosticCode={outcome && outcome.status !== 'applied' ? outcome.reason.code : null}
                    accessibilitySemantics="status"
                    {...(Platform.OS === 'web' ? {} : { action: { label: t('entityDragDrop.settled.dismiss'), onPress: settledNotices(props.runtime).dismiss } })}
                />
            </View>
        ) : null,
    };
}

const NO_FEEDBACK = { flash: null, line: null } as const;

export const EntityDropSettledFeedback = React.memo(function EntityDropSettledFeedback(props: EntityDropSettledFeedbackInput & Readonly<{
    /** The row stretches to its grid cell, so the wrappers carry that room down to it. */
    fill?: boolean;
    children?: React.ReactNode;
}>): React.ReactElement {
    const { flash, line } = useEntityDropSettledFeedback(props);
    return (
        <View style={props.fill ? FILL_STYLE : undefined}>
            <View style={props.fill ? FILL_STYLE : undefined}>
                {props.children}
                {flash}
            </View>
            {line}
        </View>
    );
});
