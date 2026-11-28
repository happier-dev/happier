import * as React from 'react';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useHappierTouchPrimaryPointer } from '@happier-dev/plugin-ui/environment';
import {
    RemoteViewerControlBar as SharedRemoteViewerControlBar,
    type RemoteViewerControlBarHost,
    type RemoteViewerControlBarProps,
} from '@happier-dev/plugin-ui/presentation';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { GlassLivePictureBackdropContext } from '@/components/ui/glass/livePictureBackdrop';
import { ChromeGlyph } from '@/components/ui/icons/chromeGlyphInk';
import { Icon } from '@/components/ui/icons/Icon';
import { FloatingTabBarSurface } from '@/components/ui/navigation/FloatingTabBarSurface';
import { resolveTabBarMetrics } from '@/components/ui/navigation/tabBarMetrics';
import { CORE_CAPSULE_HOST } from '@/components/ui/status/capsuleHost';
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
    return { width: metrics.tabMinWidth, height: metrics.iconSize + metrics.tabPaddingVertical * 2, iconSize: metrics.iconSize };
}

const styles = StyleSheet.create((theme) => ({
    glyph: {
        alignItems: 'center',
        justifyContent: 'center',
    },
    keyLabel: {
        ...Typography.variant('title', 'regular'),
    },
    // A held-down modifier (double tap) wears a dot under its glyph; a one-shot one only its accent.
    lockMark: {
        position: 'absolute',
        bottom: -theme.space.s6,
        width: theme.space.s4,
        height: theme.space.s4,
        borderRadius: theme.space.s2,
    },
}));

/** The bar's glyph: the chrome ink at rest, the accent while it is on (its drawer open, its key held, its mode chosen). */
function ViewerGlyph(props: Readonly<{ glyph: Pick<HostIconButtonProps, 'iconName' | 'keyLabel'>; size: number; accent: string | null; locked: boolean }>) {
    const { iconName, keyLabel } = props.glyph;
    return <View style={styles.glyph}>
        {iconName ? props.accent ? <Icon name={iconName} size={props.size} color={props.accent} /> : <ChromeGlyph name={iconName} size={props.size} />
            : <ChromeGlyph size={props.size}>{ink => <Text style={[styles.keyLabel, { color: props.accent ?? ink.color }, props.accent ? null : ink.style]}>{keyLabel}</Text>}</ChromeGlyph>}
        {props.locked && props.accent ? <View style={[styles.lockMark, { backgroundColor: props.accent }]} /> : null}
    </View>;
}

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
    return <IconButton variant="plain" size={key.height} iconSize={key.iconSize} surfaceRadius={key.height / 2}
        accessibilityLabel={props.accessibilityLabel} accessibilityRole={props.accessibilityRole} checked={props.checked}
        selected={props.selected} expanded={props.expanded} disabled={props.disabled} preserveFocusOnPress={props.preserveFocusOnPress}
        onPress={props.onPress} testID={props.testID}
        icon={<ViewerGlyph glyph={props} size={key.iconSize} accent={props.selected ? theme.colors.text.link : null}
            locked={props.checked === 'mixed'} />} />;
}

/** The bar's capsule is the floating tab bar's own glass, growing upward from its row when a drawer opens. */
function ViewerSurface(props: React.ComponentProps<RemoteViewerControlBarHost['Surface']>) {
    const key = useViewerKeyMetrics();
    return <FloatingTabBarSurface bottomInset={0} reshape={{ rowHeight: key.height }} testID={props.testID}>{props.children}</FloatingTabBarSurface>;
}

// Cold Browser imports can reach this binding before capsuleHost finishes loading.
// Keep the host stable and resolve its canonical leaves when the bar renders.
const HOST: RemoteViewerControlBarHost = {
    Surface: ViewerSurface,
    get Button() { return CORE_CAPSULE_HOST.Button; },
    IconButton: ViewerIconButton,
};

/**
 * Bind the app's exact material, controls, type, spacing and translations. The bar is a finger's stand-in
 * for a mouse and keyboard, so it stands over the picture only where the primary pointer is a finger; a
 * mouse and keyboard drive the picture directly (labs Q, H, LV have no bar). It stands there only while
 * this viewer controls the picture: a viewer who watches sees the page alone (lab Kp), and taking control
 * brings the bar. It always floats over the live picture, so it takes that picture's coat: a white page
 * never washes a dark bar out.
 */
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
