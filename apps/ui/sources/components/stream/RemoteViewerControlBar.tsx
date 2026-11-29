import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import {
    HAPPIER_FOCUS_RING_DELEGATED_STYLE,
    HappierPressable,
    RemoteViewerControlBar as SharedRemoteViewerControlBar,
    resolveHappierIconButtonChrome,
    type RemoteViewerControlBarHost,
    type RemoteViewerControlBarProps,
} from '@happier-dev/plugin-ui/presentation';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { GlassLivePictureBackdropContext } from '@/components/ui/glass/livePictureBackdrop';
import { ChromeGlyph } from '@/components/ui/icons/chromeGlyphInk';
import { Icon } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { useFloatingChromeClearance } from '@/components/ui/layout/useFloatingChromeClearance';
import { resolveFloatingTabBarBottomPadding } from '@/components/ui/navigation/floatingTabBarBottomInset';
import { FLOATING_TOP_GAP, FloatingTabBarSurface } from '@/components/ui/navigation/FloatingTabBarSurface';
import { TabBarSelectionPill } from '@/components/ui/navigation/TabBarSelectionPill';
import { resolveTabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useSetting } from '@/sync/store/settingsReadHooks';
import { t } from '@/text';

/** Who has the picture and the one control that gives it back (the presence capsule's human state). */
export type RemoteViewerHandBack = NonNullable<RemoteViewerControlBarProps['handBack']>;

type HandBackSlot = Readonly<{
    handBack: RemoteViewerHandBack | null;
    publish: (handBack: RemoteViewerHandBack | null) => void;
    /** The touch bar stands and carries the hand back, so the presence footer steps aside. */
    barHolds: boolean;
    setBarHolds: (holds: boolean) => void;
}>;
const HandBackSlotContext = React.createContext<HandBackSlot | null>(null);

/**
 * One remote viewer (its picture, its touch bar and its presence footer). While a finger controls the picture the
 * bar stands at the stage's foot; the presence capsule's "Hand back" then rides in the bar's touch drawer instead of
 * a second band under it. The footer publishes the offer, the bar takes it while it stands.
 */
export function RemoteViewerHandBackScope(props: Readonly<{ children: React.ReactNode }>) {
    const [handBack, publish] = React.useState<RemoteViewerHandBack | null>(null);
    const [barHolds, setBarHolds] = React.useState(false);
    const value = React.useMemo(() => ({ handBack, publish, barHolds, setBarHolds }), [barHolds, handBack]);
    return <HandBackSlotContext.Provider value={value}>{props.children}</HandBackSlotContext.Provider>;
}

/**
 * The presence footer's side: offers its hand back to a standing bar, and answers whether the bar holds it (the
 * footer then draws nothing). Without a scope or a standing bar the footer keeps its capsule.
 */
export function useRemoteViewerHandBackOffer(offer: RemoteViewerHandBack | null): boolean {
    const slot = React.useContext(HandBackSlotContext);
    const publish = slot?.publish;
    React.useLayoutEffect(() => {
        if (!publish) return undefined;
        publish(offer);
        return () => publish(null);
    }, [offer, publish]);
    return Boolean(slot?.barHolds && offer);
}

type Theme = ReturnType<typeof useUnistyles>['theme'];
type HostIconButtonProps = React.ComponentProps<RemoteViewerControlBarHost['IconButton']>;

/** One key of the bar is one tab of the floating tab bars, at the person's tab bar size. */
function useViewerKeyMetrics() {
    const metrics = resolveTabBarMetrics(useSetting('tabBarSize'), false);
    return {
        width: metrics.tabMinWidth,
        height: metrics.iconSize + metrics.tabPaddingVertical * 2,
        iconSize: metrics.iconSize,
        paddingVertical: metrics.tabPaddingVertical,
        paddingHorizontal: metrics.tabPaddingHorizontal,
        pillRadius: metrics.activePillRadius,
    };
}

const styles = StyleSheet.create((theme) => ({
    key: {
        alignItems: 'center',
        justifyContent: 'center',
    },
    // A key's words (fn, Hand back) in the bar's quiet control label: never louder than a glyph beside them.
    keyLabel: {
        ...Typography.variant('label'),
    },
    // A held-down modifier (double tap) wears a dot under its glyph, inside its own key and selection; a one-shot one
    // only its accent. Glyph, gap and dot stand as one group centred in the key, so the dot keeps clear of the
    // selection's rim (the pill spans the key's height).
    lockedGlyph: {
        transform: [{ translateY: -(theme.space.s2 + theme.space.s4) / 2 }],
    },
    lockMark: {
        position: 'absolute',
        width: theme.space.s4,
        height: theme.space.s4,
        borderRadius: theme.space.s2,
    },
}));

/** The bar's glyph: the chrome ink at rest, the accent while it is on (its drawer open, its key held, its mode chosen). */
function ViewerGlyph(props: Readonly<{ glyph: Pick<HostIconButtonProps, 'iconName' | 'keyLabel'>; size: number; accent: string | null }>) {
    const { iconName, keyLabel } = props.glyph;
    return iconName ? props.accent ? <Icon name={iconName} size={props.size} color={props.accent} /> : <ChromeGlyph name={iconName} size={props.size} />
        : <ChromeGlyph size={props.size}>{ink => <Text style={[styles.keyLabel, { color: props.accent ?? ink.color }, props.accent ? null : ink.style]}>{keyLabel}</Text>}</ChromeGlyph>;
}

/**
 * One key is one tab of the floating tab bars: the tab's cell, padding and focus ring, and the tab bars' own
 * selection pill while it is on. The icon controls' frame owns its disabled look.
 */
function ViewerIconButton(props: HostIconButtonProps) {
    const { theme } = useUnistyles();
    const key = useViewerKeyMetrics();
    // Only presses that change this viewer's own presentation are offered as local commands; keys and clipboard stay
    // with their existing input Actions.
    useCurrentUiContextLocalCommands(props.localCommand && !props.disabled ? [{
        key: props.testID,
        title: props.accessibilityLabel,
        invoke: props.onPress,
    }] : [], { contextKey: props.testID });
    const accent = props.selected || props.accent ? theme.colors.text.link : null;
    const locked = props.checked === 'mixed' && accent !== null;
    const frame = resolveHappierIconButtonChrome({
        size: key.height, variant: 'plain', selected: false, hovered: false, pressed: false, focused: false,
        disabled: props.disabled === true, colors: {
            background: theme.colors.surface.inset, border: theme.colors.border.default, hover: theme.colors.surface.selected,
            pressed: theme.colors.surface.pressed, selected: theme.colors.surface.selected, focus: theme.colors.border.focus,
        },
    }).frame;
    return <HappierPressable testID={props.testID} accessibilityLabel={props.accessibilityLabel} accessibilityHint={props.accessibilityHint}
        accessibilityRole={props.accessibilityRole} checked={props.checked} selected={props.selected} expanded={props.expanded}
        disabled={props.disabled} preserveFocusOnPress={props.preserveFocusOnPress} onPress={props.onPress}
        style={(state) => [styles.key, frame, {
            minWidth: key.width,
            paddingVertical: key.paddingVertical,
            paddingHorizontal: key.paddingHorizontal,
            borderRadius: key.pillRadius,
        }, HAPPIER_FOCUS_RING_DELEGATED_STYLE, focusRingStyle({ focused: state.focused, color: theme.colors.border.focus })]}>
        {props.selected ? <TabBarSelectionPill radius={key.pillRadius} testID={`${props.testID}-selection`} /> : null}
        <View testID={`${props.testID}-glyph`} style={locked ? styles.lockedGlyph : null}>
            <ViewerGlyph glyph={props} size={key.iconSize} accent={accent} />
        </View>
        {locked ? <View testID={`${props.testID}-lock`} style={[styles.lockMark, {
            bottom: Math.max(0, key.paddingVertical - (theme.space.s2 + theme.space.s4) / 2), backgroundColor: accent,
        }]} /> : null}
    </HappierPressable>;
}

/**
 * The bar's capsule is the floating tab bar's own glass, growing upward from its row when a drawer opens, with the
 * floating bars' clearance under it: the safe area when it stands at the screen's foot, nothing more where the phone's
 * floating chrome already holds that foot. The closed drawer's room is split around the capsule so it stands centred
 * between the picture and the room's foot (the picture gap and the bar's top gap above it, its clearance below); an
 * open drawer fills that room.
 */
function ViewerSurface(props: React.ComponentProps<RemoteViewerControlBarHost['Surface']>) {
    const { theme } = useUnistyles();
    const key = useViewerKeyMetrics();
    const insets = useChromeSafeAreaInsets();
    const chromeClearance = useFloatingChromeClearance();
    const bottomInset = chromeClearance > 0 ? 0 : insets.bottom;
    const above = controlBarSpacing(theme).gap + FLOATING_TOP_GAP;
    const below = resolveFloatingTabBarBottomPadding(bottomInset, Platform.OS === 'ios');
    const under = Math.min(props.reserve, Math.max(0, (props.reserve + above - below) / 2));
    return <View pointerEvents="box-none" style={{ paddingTop: props.reserve - under, paddingBottom: under }}>
        <FloatingTabBarSurface bottomInset={bottomInset} reshape={{ rowHeight: key.height }}
            testID={props.testID}>{props.children}</FloatingTabBarSurface>
    </View>;
}

const HOST: RemoteViewerControlBarHost = {
    Surface: ViewerSurface,
    IconButton: ViewerIconButton,
};

type Size = Readonly<{ width: number; height: number }>;

/** The gap between the bar's rows, and between the picture and the bar: one value for the bar and the room it takes. */
function controlBarSpacing(theme: Theme) {
    return { inset: theme.space.s12, gap: theme.space.s8 };
}

/**
 * The finger's control bar has its own row at the foot of the stage: the picture fits above it, with the bar's own
 * gap, so the bar never covers the page or screen and its keys never stand on remote pixels. The bar holds the room
 * of its open drawer even while it is closed, and the tallest bar seen while it stands holds that room, so opening or
 * closing a drawer never moves the picture; without the bar (a mouse, or a viewer who only watches) the picture has
 * the whole stage. One rule for every remote viewer.
 */
export function useRemoteViewerControlsRoom(viewport: Size | null, barShown: boolean): Readonly<{
    pictureArea: Size | null;
    onControlsLayout: (event: LayoutChangeEvent) => void;
}> {
    const { theme } = useUnistyles();
    const [room, setRoom] = React.useState(0);
    if (!barShown && room !== 0) setRoom(0);
    const stageHeight = viewport?.height ?? 0;
    // The bar's own box (it floats its capsule clear of the stage's foot) and the gap above it: never derived from
    // where the stage stood when the bar was measured (taking control brings the presence capsule in under the stage,
    // which shortens it).
    const gap = controlBarSpacing(theme).gap;
    const onControlsLayout = React.useCallback((event: LayoutChangeEvent) => {
        const next = event.nativeEvent.layout.height + gap;
        setRoom(current => next > current ? next : current);
    }, [gap]);
    const width = viewport?.width ?? 0;
    const pictureArea = React.useMemo(() => !viewport ? null
        : barShown && room > 0 && room < stageHeight ? { width, height: stageHeight - room } : viewport,
    [barShown, room, stageHeight, viewport, width]);
    return { pictureArea, onControlsLayout };
}

/**
 * Bind the app's exact material, controls, type, spacing and translations. The bar is a finger's stand-in
 * for a mouse and keyboard, so it stands at the stage only where the primary pointer is a finger; a
 * mouse and keyboard drive the picture directly (labs Q, H, LV have no bar). It stands there only while
 * this viewer controls the picture: a viewer who watches sees the page alone (lab Kp), and taking control
 * brings the bar. It stands on its own row at the stage's foot, never over the picture's pixels
 * (`useRemoteViewerControlsRoom`); the stage still belongs to a live picture, so its glass takes the
 * live-picture coat like every surface floating there.
 */
export function RemoteViewerControlBar(props: Pick<RemoteViewerControlBarProps, 'actions' | 'controls' | 'enabled' | 'testID' | 'onLayout'>) {
    const touch = useHappierTouchPrimaryPointer(Platform.OS);
    if (!touch || !props.enabled) return null;
    return <TouchRemoteViewerControlBar {...props} />;
}

function TouchRemoteViewerControlBar(props: Pick<RemoteViewerControlBarProps, 'actions' | 'controls' | 'enabled' | 'testID' | 'onLayout'>) {
    const { theme } = useUnistyles();
    const key = useViewerKeyMetrics();
    const slot = React.useContext(HandBackSlotContext);
    const handBack = slot?.handBack ?? null;
    const setBarHolds = slot?.setBarHolds;
    // Before paint, so the footer's band and the bar's drawer never show the same control together.
    React.useLayoutEffect(() => {
        if (!setBarHolds || !handBack) return undefined;
        setBarHolds(true);
        return () => setBarHolds(false);
    }, [handBack, setBarHolds]);
    const spacing = React.useMemo(() => ({ ...controlBarSpacing(theme), key: { width: key.width, height: key.height } }),
        [key.height, key.width, theme]);
    return <GlassLivePictureBackdropContext.Provider value><SharedRemoteViewerControlBar {...props} host={HOST}
        handBack={handBack} spacing={spacing} labels={{
            directMode: t('browserPresence.stream.directMode'),
            trackpadMode: t('browserPresence.stream.trackpadMode'),
            resetZoom: t('browserPresence.stream.resetZoom'),
            sendClipboard: t('browserPresence.remoteControls.sendClipboard'),
            receiveClipboard: t('browserPresence.remoteControls.receiveClipboard'),
            touch: t('browserPresence.remoteControls.touch'),
            modifiers: t('browserPresence.remoteControls.modifiers'),
            arrows: t('browserPresence.remoteControls.arrows'),
            clipboard: t('browserPresence.remoteControls.clipboard'),
            hideKeyboard: t('browserPresence.remoteControls.hideKeyboard'),
            showKeyboard: t('browserPresence.interaction.showKeyboard'),
        }} /></GlassLivePictureBackdropContext.Provider>;
}
