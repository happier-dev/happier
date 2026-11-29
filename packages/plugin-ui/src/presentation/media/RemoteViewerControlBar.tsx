import * as React from 'react';
import { Animated, Easing, View, type LayoutChangeEvent } from 'react-native';

import { useOptionalHappierUiAccessibility } from '../../environment/context.js';
import { HAPPIER_MOTION_V1 } from '../interaction/motion.js';
import { HAPPIER_GESTURE_TIMING, type HappierLiveStreamInputMode } from './inputGesture.js';
import { REMOTE_VIEWER_KEYS, type RemoteViewerActions, type RemoteViewerModifier } from './useRemoteViewerActions.js';

/** Runtime leaves only; the shared control bar owns its panels, order and input intent. */
export type RemoteViewerControlBarHost = Readonly<{
    /**
     * The floating capsule the rows stand in. A drawer row mounts above the icon row, so the capsule's height
     * changes: the host's surface travels to it from its foot (it grows upward) and keeps the one-row corners.
     * `reserve` is the closed drawer's room, held so the bar's footprint never changes: the host places it around
     * its capsule (the closed bar stands centred in the bar's room); an open drawer fills it, so it is then 0.
     */
    Surface: React.ComponentType<Readonly<{ testID: string; reserve: number; children: React.ReactNode }>>;
    /** Every control of the bar is one of its keys: a glyph, or a few words (`keyLabel`), in one cell language. */
    IconButton: React.ComponentType<Readonly<{
        accessibilityLabel: string;
        /** What the press will do beyond its name. */
        accessibilityHint?: string;
        accessibilityRole?: 'checkbox';
        checked?: boolean | 'mixed';
        /** On: its drawer is open, its key is held, its mode is chosen. The host marks it in its accent. */
        selected?: boolean;
        /** Whether the drawer this button opens is open. */
        expanded?: boolean;
        /**
         * The bar's one standing call to act (Hand back): the host draws it in the accent ink at rest, in the same
         * cell and material as every key, never as a raised button of its own.
         */
        accent?: boolean;
        disabled?: boolean;
        preserveFocusOnPress?: boolean;
        /**
         * The press changes only this viewer's presentation (a drawer, the keyboard, the pointer mode, the zoom),
         * so a host may also offer it as a local command. Keys and clipboard stay with their input Actions.
         */
        localCommand?: boolean;
        /** A press may return its work's promise (the clipboard): the host shows it pending until it settles. */
        onPress(): void;
        testID: string;
    }> & (Readonly<{
        /** The glyph, named in the host's icon set (Phosphor names); a key without one is a `keyLabel`. */
        iconName: 'keyboard' | 'arrow-circle-up-left' | 'command' | 'arrows-out-cardinal' | 'scissors' | 'sliders-horizontal'
            | 'arrow-line-right' | 'arrow-elbow-down-left' | 'arrow-fat-up' | 'control' | 'option'
            | 'arrow-up' | 'arrow-down' | 'arrow-left' | 'arrow-right' | 'arrow-line-left' | 'file-arrow-up' | 'file-arrow-down'
            | 'hand' | 'cursor' | 'arrows-in' | 'clipboard-arrow-out' | 'clipboard-arrow-in';
        keyLabel?: never;
    }> | Readonly<{ keyLabel: string; iconName?: never }>)>;
}>;

type RemoteViewerControlIconName = NonNullable<React.ComponentProps<RemoteViewerControlBarHost['IconButton']>['iconName']>;

export type RemoteViewerControlBarLabels = Readonly<{
    directMode: string;
    trackpadMode: string;
    resetZoom: string;
    sendClipboard: string;
    receiveClipboard: string;
    touch: string;
    modifiers: string;
    arrows: string;
    clipboard: string;
    hideKeyboard: string;
    showKeyboard: string;
}>;

export type RemoteViewerControls = Readonly<{
    mode: HappierLiveStreamInputMode;
    setMode(mode: HappierLiveStreamInputMode): void;
    resetZoom(): void;
}>;

export type RemoteViewerControlBarProps = Readonly<{
    actions: RemoteViewerActions;
    controls: RemoteViewerControls;
    enabled: boolean;
    testID: string;
    host: RemoteViewerControlBarHost;
    labels: RemoteViewerControlBarLabels;
    /** `key` is one key's cell: the host's tab size, so the bar reads as one of its floating tab bars. */
    spacing: Readonly<{ inset: number; gap: number; key: Readonly<{ width: number; height: number }> }>;
    /**
     * Who has the picture and the one control that gives it back (the presence capsule's human state) while this
     * viewer holds the picture; it rides in the touch drawer.
     */
    handBack?: Readonly<{ title: string; label: string; onPress: () => void }> | null;
    /** Where the bar stands over the stage, so a host can keep its picture clear of it. */
    onLayout?: (event: LayoutChangeEvent) => void;
}>;

type Panel = 'touch' | 'modifiers' | 'arrows' | 'clipboard';
type ViewerKey = (typeof REMOTE_VIEWER_KEYS)[number];

const MODIFIER_GLYPHS: Readonly<Record<RemoteViewerModifier, Readonly<{ iconName: RemoteViewerControlIconName } | { keyLabel: string }>>> = {
    fn: { keyLabel: 'fn' },
    shift: { iconName: 'arrow-fat-up' },
    control: { iconName: 'control' },
    alt: { iconName: 'option' },
    meta: { iconName: 'command' },
};
/** The modifiers in the order a Mac keyboard reads them, right of Tab and Return. */
const MODIFIER_ORDER: readonly RemoteViewerModifier[] = ['fn', 'shift', 'control', 'alt', 'meta'];
const EDIT_KEYS = [['Tab', 'arrow-line-right'], ['Enter', 'arrow-elbow-down-left']] as const satisfies readonly (readonly [ViewerKey, RemoteViewerControlIconName])[];
const NAVIGATION_KEYS = [
    ['ArrowUp', 'arrow-up'], ['ArrowDown', 'arrow-down'], ['ArrowLeft', 'arrow-left'], ['ArrowRight', 'arrow-right'],
    ['Home', 'arrow-line-left'], ['End', 'arrow-line-right'], ['PageUp', 'file-arrow-up'], ['PageDown', 'file-arrow-down'],
] as const satisfies readonly (readonly [ViewerKey, RemoteViewerControlIconName])[];

const ROOT_STYLE = { position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 3, pointerEvents: 'box-none' } as const;
const ROW_STYLE = { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' } as const;
/** A row's cells share its width by weight from an equal basis, so a cell's column never depends on its content. */
const CELL_STYLE = { flexGrow: 1, flexShrink: 1, flexBasis: 0, alignItems: 'center', justifyContent: 'center' } as const;
/** The icon row's columns: keyboard, Escape and the four drawers. */
const ROW_COLUMNS = 6;
/**
 * Hand back holds the touch drawer's last two columns and ends where a key centred in the last column ends: half a
 * column (a share of the row's width) in from the trailing edge, less half a key, the leading key's inset mirrored.
 */
const HAND_BACK_CELL_STYLE = { flexGrow: 2, alignItems: 'flex-end', paddingRight: `${100 / (2 * ROW_COLUMNS)}%` } as const;

type DrawerCell = Readonly<{ id: string; node: React.ReactNode; style?: typeof HAND_BACK_CELL_STYLE }>;

/**
 * A drawer's row rises out of the icon row while the host's glass travels up to hold it (the same standard curve and
 * duration), so its keys never stand outside the capsule; under reduced motion it is simply there.
 */
function DrawerRow(props: Readonly<{ style: React.ComponentProps<typeof View>['style']; rise: number; testID: string; children: React.ReactNode }>) {
    const reducedMotion = useOptionalHappierUiAccessibility()?.reducedMotion === true;
    const progress = React.useRef(new Animated.Value(reducedMotion ? 1 : 0)).current;
    React.useEffect(() => {
        if (reducedMotion) {
            progress.setValue(1);
            return undefined;
        }
        const animation = Animated.timing(progress, {
            toValue: 1,
            duration: HAPPIER_MOTION_V1.baseMs,
            easing: Easing.bezier(...HAPPIER_MOTION_V1.standardBezier),
            useNativeDriver: true,
        });
        animation.start();
        return () => animation.stop();
    }, [progress, reducedMotion]);
    const translateY = progress.interpolate({ inputRange: [0, 1], outputRange: [props.rise, 0] });
    return <Animated.View style={[props.style, { opacity: progress, transform: [{ translateY }] }]} testID={props.testID}>
        {props.children}
    </Animated.View>;
}

/**
 * The viewer's existing action owner as a floating bar of icons: one row at rest (keyboard, Escape and the four
 * drawers), and the chosen drawer's keys in a second row above it, inside the same capsule. Every row is as wide as
 * the widest drawer, so the capsule never changes width and an icon never moves under the finger.
 */
export function RemoteViewerControlBar(props: RemoteViewerControlBarProps) {
    const [panel, setPanel] = React.useState<Panel | ''>('');
    const lastModifierTap = React.useRef<Readonly<{ modifier: RemoteViewerModifier; at: number }> | null>(null);
    const { actions, controls, testID, labels, spacing } = props;
    const { Surface, IconButton } = props.host;
    const modifiers = MODIFIER_ORDER.filter(modifier => !actions.supportedModifiers || actions.supportedModifiers.includes(modifier));
    const selectPanel = (next: Panel) => setPanel(current => current === next ? '' : next);
    const tapModifier = (modifier: RemoteViewerModifier) => {
        const at = Date.now();
        const previous = lastModifierTap.current;
        const doubleTap = actions.modifiers[modifier] !== 'locked' && previous?.modifier === modifier
            && at - previous.at <= HAPPIER_GESTURE_TIMING.doubleTapMs;
        lastModifierTap.current = doubleTap ? null : { modifier, at };
        actions.tapModifier(modifier, doubleTap ? { clickCount: 2 } : undefined);
    };
    const keyButton = ([key, iconName]: readonly [ViewerKey, RemoteViewerControlIconName], accessibilityLabel: string = key) =>
        <IconButton iconName={iconName} accessibilityLabel={accessibilityLabel} disabled={!props.enabled}
            onPress={() => { actions.sendKey(key); }} testID={`${testID}-key-${key}`} />;
    const keyCell = (entry: readonly [ViewerKey, RemoteViewerControlIconName]): DrawerCell => ({ id: entry[0], node: keyButton(entry) });
    const panelButton = (id: Panel, iconName: RemoteViewerControlIconName, label: string) =>
        <View key={id} style={CELL_STYLE}>
            <IconButton iconName={iconName} accessibilityLabel={label} selected={panel === id} expanded={panel === id}
                localCommand onPress={() => selectPanel(id)} testID={`${testID}-tabs:${id}`} />
        </View>;
    // Every row is a strip of key cells as wide as the widest drawer: the capsule keeps one width.
    const columns = Math.max(ROW_COLUMNS, NAVIGATION_KEYS.length, EDIT_KEYS.length + 1 + modifiers.length);
    const rowsStyle = { width: columns * spacing.key.width, maxWidth: '100%' as const, gap: spacing.gap };
    const rowStyle = [ROW_STYLE, { height: spacing.key.height }];
    // A drawer of up to six columns stands on the icon row's own columns, from its leading edge, so each key sits
    // over a key of the row; a wider one (Arrows) runs edge to edge on the widest drawer's grid. Free columns stand
    // between a drawer's leading and trailing keys.
    const onGrid = (leading: readonly DrawerCell[], trailing: readonly DrawerCell[] = []) => {
        const used = [...leading, ...trailing].reduce((sum, cell) => sum + (cell.style?.flexGrow ?? 1), 0);
        const free = Array.from({ length: Math.max(0, (used <= ROW_COLUMNS ? ROW_COLUMNS : columns) - used) },
            (_, index): DrawerCell => ({ id: `free-${index}`, node: null }));
        return [...leading, ...free, ...trailing].map(cell =>
            <View key={cell.id} style={cell.style ? [CELL_STYLE, cell.style] : CELL_STYLE}>{cell.node}</View>);
    };
    const drawer = panel === 'touch' ? onGrid([
        ...(['direct', 'trackpad'] as const).map((mode): DrawerCell => ({ id: mode, node: <IconButton iconName={mode === 'direct' ? 'hand' : 'cursor'}
            accessibilityLabel={mode === 'direct' ? labels.directMode : labels.trackpadMode} selected={controls.mode === mode}
            localCommand onPress={() => controls.setMode(mode)} testID={`${testID}-mode:${mode}`} /> })),
        { id: 'reset-zoom', node: <IconButton iconName="arrows-in" accessibilityLabel={labels.resetZoom} localCommand
            onPress={controls.resetZoom} testID={`${testID}-reset-zoom`} /> },
    ], props.handBack ? [{ id: 'hand-back', style: HAND_BACK_CELL_STYLE, node: <View style={{ marginRight: -spacing.key.width / 2 }}>
        <IconButton keyLabel={props.handBack.label} accessibilityLabel={props.handBack.label} accessibilityHint={props.handBack.title}
            accent onPress={props.handBack.onPress} testID={`${testID}-surface-hand-back`} />
    </View> }] : []) : panel === 'modifiers' ? onGrid(EDIT_KEYS.map(keyCell), modifiers.map((modifier): DrawerCell => ({ id: modifier, node:
        <IconButton {...MODIFIER_GLYPHS[modifier]} accessibilityLabel={modifier} accessibilityRole="checkbox"
            checked={actions.modifiers[modifier] === 'locked' ? 'mixed' : actions.modifiers[modifier] !== 'off'}
            selected={actions.modifiers[modifier] !== 'off'} disabled={!props.enabled}
            onPress={() => tapModifier(modifier)} testID={`${testID}-modifier-${modifier}`} /> })))
        : panel === 'arrows' ? onGrid(NAVIGATION_KEYS.map(keyCell))
        : panel === 'clipboard' ? onGrid([
            { id: 'send', node: <IconButton iconName="clipboard-arrow-out" accessibilityLabel={labels.sendClipboard}
                disabled={!props.enabled || !actions.clipboard.available} onPress={() => actions.sendClipboard()} testID={`${testID}-paste`} /> },
            { id: 'receive', node: <IconButton iconName="clipboard-arrow-in" accessibilityLabel={labels.receiveClipboard}
                disabled={!props.enabled || !actions.clipboard.available} onPress={() => actions.receiveClipboard()} testID={`${testID}-copy`} /> },
        ]) : null;
    // While no drawer stands, its row's room is held around the capsule by the host, so the bar's footprint over the
    // stage never changes and the picture fitted above it never moves when a drawer opens.
    const reserved = drawer ? 0 : spacing.key.height + spacing.gap;
    return <View style={ROOT_STYLE} testID={testID} onLayout={props.onLayout}>
        <Surface testID={`${testID}-surface`} reserve={reserved}>
            <View style={rowsStyle}>
                {drawer ? <DrawerRow key={panel} style={rowStyle} rise={spacing.gap} testID={`${testID}-drawer`}>{drawer}</DrawerRow> : null}
                <View style={rowStyle} testID={`${testID}-row`}>
                    <View style={CELL_STYLE}>
                        <IconButton iconName="keyboard" accessibilityLabel={actions.keyboard?.focused ? labels.hideKeyboard : labels.showKeyboard}
                            selected={actions.keyboard?.focused} disabled={!props.enabled || !actions.keyboard?.available}
                            preserveFocusOnPress localCommand
                            onPress={() => { if (actions.keyboard?.focused) actions.keyboard.hideKeyboard(); else actions.keyboard?.showKeyboard(); }}
                            testID={`${testID}-keyboard`} />
                    </View>
                    <View style={CELL_STYLE}>{keyButton(['Escape', 'arrow-circle-up-left'])}</View>
                    {panelButton('modifiers', 'command', labels.modifiers)}
                    {panelButton('arrows', 'arrows-out-cardinal', labels.arrows)}
                    {panelButton('clipboard', 'scissors', labels.clipboard)}
                    {panelButton('touch', 'sliders-horizontal', labels.touch)}
                </View>
            </View>
        </Surface>
    </View>;
}
