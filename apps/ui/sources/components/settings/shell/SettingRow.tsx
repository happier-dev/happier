import * as React from 'react';
import { Animated, Platform, View } from 'react-native';
import { useIsFocused, useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { useCurrentUiContextMountedCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { CurrentUiContextRevealTarget } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/DestinationInstanceHost';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { t, usePreferredLanguage } from '@/text';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { Item, type ItemProps } from '@/components/ui/lists/Item';
import { usePopoverScrollSourceRef } from '@/components/ui/popover';
import { revealInScrollSource } from '@/components/ui/popover/revealInScrollSource';
import { useLayoutMaxWidth } from '@/components/ui/layout/layout';
import { resolveItemGroupContentHorizontalInsetPx } from '@/components/ui/lists/itemGroupSpacing';
import { GROUPED_SURFACE_RADIUS_PX, PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { ItemRevealContext } from '@/components/ui/lists/ItemRevealContext';
import { ItemGroupRowPositionProvider, useItemGroupRowPosition } from '@/components/ui/lists/ItemGroupRowPosition';
import { getItemGroupRowCornerRadii } from '@/components/ui/lists/itemGroupRowCorners';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import { SETTING_ANCHOR_QUERY_PARAM, type SettingRef, type SettingsSectionRef } from '@/components/settings/catalog/settingDeclarations';

/** How long the row stays marked after search opens it (two gentle pulses). */
const REVEAL_PULSE_MS = 650;
/** Lets the page lay out before the reveal scrolls to it. */
export const REVEAL_DELAY_MS = 250;

/**
 * Requested anchors whose row is mounted right now. A `SettingSection` holding the requested setting
 * asks here whether the page rendered the row; only the requested row ever registers.
 */
const mountedRequestedAnchors = new Map<string, number>();
const requestedAnchorListeners = new Map<string, Set<() => void>>();

function notifyRequestedAnchorListeners(registrationKey: string) {
    for (const listener of requestedAnchorListeners.get(registrationKey) ?? []) listener();
}

const NOOP_UNSUBSCRIBE = () => {};
const NOOP_SUBSCRIBE = () => NOOP_UNSUBSCRIBE;
const ALWAYS_FALSE = () => false;

function useRequestedAnchorMounted(registrationKey: string | null): boolean {
    const subscribe = React.useCallback((listener: () => void) => {
        if (registrationKey === null) return NOOP_UNSUBSCRIBE;
        let listeners = requestedAnchorListeners.get(registrationKey);
        if (!listeners) {
            listeners = new Set<() => void>();
            requestedAnchorListeners.set(registrationKey, listeners);
        }
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
            if (listeners.size === 0) requestedAnchorListeners.delete(registrationKey);
        };
    }, [registrationKey]);
    const getSnapshot = React.useCallback(
        () => (registrationKey !== null && mountedRequestedAnchors.has(registrationKey)),
        [registrationKey],
    );
    return React.useSyncExternalStore(
        registrationKey === null ? NOOP_SUBSCRIBE : subscribe,
        registrationKey === null ? ALWAYS_FALSE : getSnapshot,
        ALWAYS_FALSE,
    );
}

function useAnchorRegistrationKey(anchor: string | null): string | null {
    const destinationInstanceKey = useDestinationInstanceKey();
    return anchor === null ? null : `${destinationInstanceKey}\0${anchor}`;
}

function useRegisterRequestedAnchor(anchor: string, isTarget: boolean) {
    const registrationKey = useAnchorRegistrationKey(isTarget ? anchor : null);
    React.useEffect(() => {
        if (!isTarget || registrationKey === null) return;
        const wasMounted = mountedRequestedAnchors.has(registrationKey);
        mountedRequestedAnchors.set(registrationKey, (mountedRequestedAnchors.get(registrationKey) ?? 0) + 1);
        if (!wasMounted) notifyRequestedAnchorListeners(registrationKey);
        return () => {
            const count = (mountedRequestedAnchors.get(registrationKey) ?? 1) - 1;
            if (count > 0) mountedRequestedAnchors.set(registrationKey, count);
            else {
                mountedRequestedAnchors.delete(registrationKey);
                notifyRequestedAnchorListeners(registrationKey);
            }
        };
    }, [registrationKey, isTarget]);
}

/**
 * Scrolls the host into view and pulses its overlay twice once `active` turns on (after `delayMs`);
 * under reduced motion it marks it briefly without animation.
 */
/** Scrolls the host into view and pulses it once while `active`: settings search anchors and in-page section links. */
let sharedIdleHighlight: Animated.Value | null = null;
function getSharedIdleHighlight(): Animated.Value {
    sharedIdleHighlight ??= new Animated.Value(0);
    return sharedIdleHighlight;
}

export function useSettingReveal(
    /** On, or the id of the target to reveal: a new id reveals again while the page stays mounted. */
    active: boolean | string | null,
    delayMs: number,
    revealRequest?: number,
    announcement?: string,
) {
    const focused = useIsFocused();
    const reducedMotion = useReducedMotionPreference();
    const scrollSourceRef = usePopoverScrollSourceRef();
    const hostRef = React.useRef<React.ComponentRef<typeof View>>(null);
    const highlightRef = React.useRef<Animated.Value | null>(null);
    const lastRevealRequest = React.useRef(revealRequest);
    if ((active || revealRequest !== lastRevealRequest.current) && highlightRef.current === null) {
        highlightRef.current = new Animated.Value(0);
    }
    const highlight = highlightRef.current ?? getSharedIdleHighlight();

    React.useEffect(() => {
        // A retained page still owns its query while hidden. Reveal when search presents it,
        // rather than spending the scroll/pulse on its off-screen mounted tree.
        if (!focused || (!active && revealRequest === lastRevealRequest.current)) return;
        const value = highlightRef.current ?? (highlightRef.current = new Animated.Value(0));
        const useNativeDriver = Platform.OS !== 'web';
        const timer = setTimeout(() => {
            lastRevealRequest.current = revealRequest;
            // Land before pulsing: a long smooth scroll can outlast the entire highlight.
            revealInScrollSource(hostRef.current, scrollSourceRef, { reducedMotion,
                ...(announcement ? { onRevealed: () => announceAccessibilityMessage(announcement) } : {}),
            });
            if (reducedMotion) {
                value.setValue(1);
                Animated.timing(value, { toValue: 0, duration: 0, delay: REVEAL_PULSE_MS * 2, useNativeDriver }).start();
                return;
            }
            Animated.sequence([
                Animated.timing(value, { toValue: 1, duration: REVEAL_PULSE_MS / 2, useNativeDriver }),
                Animated.timing(value, { toValue: 0.25, duration: REVEAL_PULSE_MS / 2, useNativeDriver }),
                Animated.timing(value, { toValue: 1, duration: REVEAL_PULSE_MS / 2, useNativeDriver }),
                Animated.timing(value, { toValue: 0, duration: REVEAL_PULSE_MS, useNativeDriver }),
            ]).start();
        }, delayMs);
        return () => {
            clearTimeout(timer);
            value.stopAnimation();
            value.setValue(0);
        };
    }, [active, focused, delayMs, reducedMotion, scrollSourceRef, revealRequest, announcement]);

    return { hostRef, highlight, focused };
}

/**
 * A soft tint that follows the sheet's own corners: a row marks itself with the radius its position
 * in the sheet gives it (first and last rows are concentric with the sheet), a section with the
 * sheet radius. It carries no border: it pulses and settles back to nothing.
 */
export function RevealOverlay(props: Readonly<{ highlight: Animated.Value; testID: string; shape?: 'row' | 'section' }>) {
    const { theme } = useUnistyles();
    const rowPosition = useItemGroupRowPosition();
    return (
        <Animated.View
            testID={props.testID}
            pointerEvents="none"
            style={[
                StyleSheet.absoluteFill,
                props.shape === 'section'
                    ? styles.sectionHighlight
                    : getItemGroupRowCornerRadii({ hasBackground: true, position: rowPosition, radius: GROUPED_SURFACE_RADIUS_PX }),
                { backgroundColor: theme.colors.state.info.background, opacity: props.highlight },
            ]}
        />
    );
}

export type SettingRowProps = Omit<ItemProps, 'title' | 'subtitle'> & Readonly<{
    setting: SettingRef;
    /** Overrides the declared description, e.g. a live value summary. */
    subtitle?: ItemProps['subtitle'];
}>;

/**
 * A settings row whose label comes from its page declaration, so search finds exactly what the row
 * shows. Revealing it from search is `SettingAnchor`'s job.
 */
export const SettingRow = React.memo(function SettingRow(props: SettingRowProps) {
    usePreferredLanguage();
    const { setting, subtitle, showDivider, ...itemProps } = props;
    return (
        <SettingAnchor setting={setting} showDivider={showDivider}>
            <Item
                {...itemProps}
                showDivider={showDivider}
                title={setting.title ?? t(setting.titleKey)}
                subtitle={subtitle ?? setting.description ?? (setting.descriptionKey ? t(setting.descriptionKey) : undefined)}
            />
        </SettingAnchor>
    );
});

/**
 * The anchor search asked this page to reveal (`?setting=<anchor>`), if any. Private to this module:
 * rows and sections expose their reveal scope to disclosures. Route/virtualized owners may ask
 * through `useSettingRevealRequested` when they must first bring an anchor into the rendered tree.
 */
export function useRequestedSettingAnchor(): string | null {
    const params: Readonly<Record<string, string | string[] | undefined>> = useLocalSearchParams();
    const requested = params[SETTING_ANCHOR_QUERY_PARAM];
    return (Array.isArray(requested) ? requested[0] : requested) ?? null;
}

/**
 * Whether search asked this page to reveal one of `settings`. For route selection or virtualized
 * scrolling; disclosures consume their enclosing anchor/section scope automatically.
 */
export function useSettingRevealRequested(settings: readonly Pick<SettingRef, 'anchor'>[]): boolean {
    const requested = useRequestedSettingAnchor();
    return requested !== null && settings.some((setting) => setting.anchor === requested);
}

/**
 * Marks the row that renders a declared setting. When search opens the page for it
 * (`?setting=<anchor>`), it scrolls into view and pulses twice; under reduced motion it is marked
 * briefly without animation. Wrap rows whose `Item` is built elsewhere (a `DropdownMenu` trigger) with
 * this, passing the declaration's `titleKey` as their title. `ItemGroup` injects `showDivider` into its
 * direct children, so it is forwarded to the wrapped row.
 * For a disclosure whose rows are not mounted yet, `settings` declares only its reveal scope: it
 * neither registers those rows as mounted nor adds a second scroll/highlight host.
 */
type SettingAnchorProps = Readonly<{
    children: React.ReactElement;
    showDivider?: boolean;
}> & (Readonly<{
    setting: SettingRef;
    settings?: never;
}> | Readonly<{
    /** A group that holds these settings, even while its disclosure has not mounted their rows. */
    settings: readonly Pick<SettingRef, 'anchor'>[];
    setting?: never;
}>);

export const SettingAnchor = React.memo(function SettingAnchor(props: SettingAnchorProps) {
    const requested = useRequestedSettingAnchor();
    // A fragment of rows has no divider of its own: a single row takes the section's divider, and so does a fragment's last.
    const child = props.children.type === React.Fragment
        ? <AnchoredRows showDivider={props.showDivider}>{(props.children as React.ReactElement<{ children?: React.ReactNode }>).props.children}</AnchoredRows>
        : props.showDivider === undefined
            ? props.children
            : React.cloneElement(props.children as React.ReactElement<{ showDivider?: boolean }>, { showDivider: props.showDivider });
    const isTarget = requested !== null && (props.setting
        ? props.setting.anchor === requested
        : props.settings.some((setting) => setting.anchor === requested));
    return <ItemRevealContext.Provider value={isTarget ? requested : null}>
        {props.setting ? <SettingAnchorHost setting={props.setting} isTarget={isTarget}>{child}</SettingAnchorHost> : child}
    </ItemRevealContext.Provider>;
});

/**
 * The rows of an anchored fragment. The section sees the anchor as one row, so each row inside gets its own
 * place from the anchor's: only the anchor's first row can be first and only its last row can be last, and the line
 * the section draws (or leaves out) after the anchor is its last row's.
 */
export function AnchoredRows(props: Readonly<{ children?: React.ReactNode; showDivider?: boolean }>) {
    const position = useItemGroupRowPosition();
    const rows = React.Children.toArray(props.children);
    const last = rows.at(-1);
    if (props.showDivider !== undefined && React.isValidElement<{ showDivider?: boolean }>(last) && last.type !== React.Fragment) {
        rows[rows.length - 1] = React.cloneElement(last, { showDivider: props.showDivider && last.props.showDivider !== false });
    }
    if (position === null) return <>{rows}</>;
    return <>{rows.map((row, index) => (
        <ItemGroupRowPositionProvider
            key={React.isValidElement(row) && row.key !== null ? row.key : index}
            value={{ isFirst: position.isFirst && index === 0, isLast: position.isLast && index === rows.length - 1 }}
        >
            {row}
        </ItemGroupRowPositionProvider>
    ))}</>;
}

function SettingAnchorHost(props: Readonly<{
    setting: SettingRef;
    isTarget: boolean;
    children: React.ReactElement;
}>) {
    const { setting, isTarget } = props;
    useRegisterRequestedAnchor(setting.anchor, isTarget);
    usePreferredLanguage();
    const [revealCount, setRevealCount] = React.useState(0);
    const title = setting.title ?? t(setting.titleKey);
    const { hostRef, highlight, focused } = useSettingReveal(isTarget, REVEAL_DELAY_MS, revealCount, title);
    const revealTarget = React.useMemo<CurrentUiContextRevealTarget>(() => ({
        kind: 'hostReveal',
        reveal: () => setRevealCount(count => count + 1),
    }), [setting.anchor]);
    useCurrentUiContextMountedCommand(focused ? revealTarget : null, title);
    return (
        <View ref={hostRef} nativeID={`setting-${setting.anchor}`} style={styles.host}>
            {props.children}
            {isTarget || revealCount > 0 ? <RevealOverlay highlight={highlight} testID={`setting-reveal.${setting.anchor}`} /> : null}
        </View>
    );
}

/**
 * The same reveal for a row that just arrived (a gateway family that was connected moves into its
 * section): it scrolls into view and pulses once when `active` turns on. The host is always rendered so
 * the row keeps its mount when the pulse starts.
 */
export function RowArrivalReveal(props: Readonly<{ active: boolean | string | null; testID: string; children: React.ReactElement; showDivider?: boolean }>) {
    const { hostRef, highlight } = useSettingReveal(props.active, 0);
    // Like SettingAnchor: the row draws the divider its section gives this wrapper.
    const child = props.showDivider === undefined
        ? props.children
        : React.cloneElement(props.children as React.ReactElement<{ showDivider?: boolean }>, { showDivider: props.showDivider });
    return (
        <View ref={hostRef} style={styles.host}>
            {child}
            {props.active ? <RevealOverlay highlight={highlight} testID={props.testID} /> : null}
        </View>
    );
}

/**
 * Wraps a declared section (its `ItemGroup`). When search asks for one of the section's settings and
 * the page does not render that row right now (it waits on another setting, a machine or a feature),
 * the section is revealed instead: its own state line says what the row needs, so the user never
 * lands on a page with nothing marked.
 */
export const SettingSection = React.memo(function SettingSection(props: Readonly<{
    section: SettingsSectionRef;
    /**
     * Sections that are not rendered in the page's current state and whose rows this section explains
     * (the overlay switch for the overlay's other sections, the machine chooser for machine rows).
     */
    answersFor?: readonly SettingsSectionRef[];
    children: React.ReactNode;
}>) {
    const requested = useRequestedSettingAnchor();
    const registrationKey = useAnchorRegistrationKey(requested);
    const rowMounted = useRequestedAnchorMounted(registrationKey);
    const holdsRequested = requested !== null && (
        props.section.settingAnchors.includes(requested)
        || (props.answersFor ?? []).some((other) => other.settingAnchors.includes(requested))
    );
    const [missingAnchor, setMissingAnchor] = React.useState<string | null>(null);

    React.useEffect(() => {
        if (!holdsRequested || requested === null || registrationKey === null || rowMounted) {
            setMissingAnchor(null);
            return;
        }
        // Checked when the row itself would reveal, after the page's first layout.
        const timer = setTimeout(() => {
            setMissingAnchor(mountedRequestedAnchors.has(registrationKey) ? null : requested);
        }, REVEAL_DELAY_MS);
        return () => clearTimeout(timer);
    }, [holdsRequested, requested, registrationKey, rowMounted]);

    const revealAnchor = holdsRequested && !rowMounted && missingAnchor === requested ? missingAnchor : null;
    const { hostRef, highlight } = useSettingReveal(revealAnchor, 0);
    // The section's column (as `ItemGroup` lays it out), so the mark follows its sheet edges.
    const maxWidth = useLayoutMaxWidth();
    return (
        <View style={styles.sectionWrapper}>
            <View ref={hostRef} nativeID={`setting-section-${props.section.id}`} style={[styles.sectionColumn, { maxWidth }]}>
                <ItemRevealContext.Provider value={holdsRequested ? requested : null}>
                    {props.children}
                </ItemRevealContext.Provider>
                {revealAnchor ? <RevealOverlay highlight={highlight} testID={`setting-reveal.${props.section.id}`} shape="section" /> : null}
            </View>
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    host: {
        position: 'relative',
    },
    sectionWrapper: {
        alignItems: 'center',
    },
    sectionColumn: {
        position: 'relative',
        width: '100%',
    },
    sectionHighlight: {
        left: resolveItemGroupContentHorizontalInsetPx(),
        right: resolveItemGroupContentHorizontalInsetPx(),
        borderRadius: PAGE_LIST_METRICS.sheetRadiusPx,
    },
}));
