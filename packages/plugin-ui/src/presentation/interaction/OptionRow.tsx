import type { SurfaceAddress } from '../themeSurface.js';
import { useThemeSurfaceBinding } from '../themeSurfaceBinding.js';
import * as React from 'react';
import { HappierPressable } from './Pressable.js';
import { Platform, Pressable, View, type StyleProp, type ViewStyle } from 'react-native';
import { HappierText } from '../text/Text.js';
import type { HappierFocusable, HappierStyleProp, HappierTextHostProps } from '../portableTypes.js';

export type HappierOptionRowStyles = Readonly<{
    left?: HappierStyleProp;
    content?: HappierStyleProp;
    titleRow?: HappierStyleProp;
    title?: HappierStyleProp;
    titleWithAccessories?: HappierStyleProp;
    subtitleRow?: HappierStyleProp;
    subtitle?: HappierStyleProp;
    right?: HappierStyleProp;
    accessoryTitleAligned?: HappierStyleProp;
    splitPressable?: HappierStyleProp;
}>;

export type HappierOptionRowControlProps = Readonly<{
    testID?: string;
    accessibilityLabel?: string;
    accessibilityRole?: 'button' | 'radio';
    accessibilityState?: Readonly<{ disabled?: boolean; selected?: boolean; checked?: boolean }>;
    role?: React.AriaRole;
    nativeID?: string;
    'aria-checked'?: boolean;
    'aria-controls'?: string;
    'aria-expanded'?: boolean;
    'aria-haspopup'?: 'menu';
    'aria-selected'?: boolean;
    'aria-pressed'?: boolean;
    tabIndex?: -1 | 0;
    pointerEvents?: 'box-none' | 'auto';
    focusable?: boolean;
    onMouseEnter?: () => void;
    onMouseLeave?: () => void;
    onMouseDownCapture?: (event: unknown) => void;
    onKeyDown?: (event: unknown) => void;
}>;

const OPTION_ROW_TOOLTIP_WEB_ROLES = ['button', 'checkbox', 'radio', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio'] as const;

// The same host component is RNW on web, where role accepts the full ARIA union.
// Keep that host-only extension here rather than narrowing the public control contract to native roles.
const OptionRowPressable = Pressable as React.ComponentType<
    Omit<React.ComponentProps<typeof Pressable>, 'role'> & Pick<HappierOptionRowControlProps, 'role'>
>;

/** Controlled option anatomy. Admission, option inventories, selection and theme paint belong to callers. */
export type HappierOptionRowProps = Readonly<{
    title: React.ReactNode;
    subtitle?: React.ReactNode;
    /** Visible subtitle lines (default 2). A menu row keeps its purpose to one line; its accessible name carries the whole text. */
    subtitleLines?: number;
    /** Visible title lines (default 1). A menu row's title wraps rather than cut the word that names the choice. */
    titleLines?: number;
    titleLeading?: React.ReactNode;
    titleAccessory?: React.ReactNode;
    subtitleLeading?: React.ReactNode;
    /** A short fact after a one-line subtitle (a status): a long subtitle is cut, this stays whole. */
    subtitleTrailing?: string;
    left?: React.ReactNode;
    right?: React.ReactNode;
    leftGap?: number;
    rightElementOutsidePressable?: boolean;
    disabled?: boolean;
    disabledReason?: string | undefined;
    onSelect?: () => void;
    controlProps?: HappierOptionRowControlProps;
    /** The incumbent adapter supplies exact themed styles; this anatomy does not choose another density. */
    styles: HappierOptionRowStyles;
    /**
     * The row's paint for its press and focus state. `focused` is the pressable's raw focus (React Native Web reports
     * every focus, pointer ones included): a caller that draws a ring narrows it with `resolveHappierFocusRingVisible`.
     */
    rowStyle: (pressed: boolean, focused: boolean) => HappierStyleProp;
    themeSurface?: SurfaceAddress;
    splitPressOpacity: number;
    /** A host can retain its text binding; unhosted presentation uses the public text owner. */
    textComponent?: React.ComponentType<Pick<HappierTextHostProps, 'children' | 'style' | 'numberOfLines'>>;
}>;

export const HappierOptionRow = React.forwardRef<HappierFocusable, HappierOptionRowProps>(function HappierOptionRow(props, ref) {
    const surfaceBinding = useThemeSurfaceBinding(props.themeSurface);
    const Text = props.textComponent ?? HappierText;
    const { styles } = props;
    const bindRef = React.useCallback((node: React.ElementRef<typeof Pressable> | null) => {
        if (typeof ref === 'function') ref(node);
        else if (ref) ref.current = node;
    }, [ref]);
    const aligned = props.subtitle ? styles.accessoryTitleAligned : null;
    const content = (includeRight: boolean) => <>
        {props.left ? <View style={[styles.left, aligned, typeof props.leftGap === 'number' ? { marginRight: props.leftGap } : null]}>{props.left}</View> : null}
        <View style={styles.content}>
            {props.titleAccessory || props.titleLeading ? <View style={styles.titleRow}>
                {props.titleLeading}
                <Text style={styles.titleWithAccessories} numberOfLines={props.titleLines ?? 1}>{props.title}</Text>
                {props.titleAccessory}
            </View> : <Text style={styles.title} numberOfLines={props.titleLines ?? 1}>{props.title}</Text>}
            {props.subtitle ? <View style={styles.subtitleRow}>{props.subtitleLeading}{props.subtitleTrailing
                ? <View style={{ flexDirection: 'row', flexShrink: 1, minWidth: 0 }}>
                    <Text style={[styles.subtitle, { flexShrink: 1 }]} numberOfLines={1}>{props.subtitle}</Text>
                    <Text style={[styles.subtitle, { flexShrink: 0 }]} numberOfLines={1}>{`\u00a0\u00b7 ${props.subtitleTrailing}`}</Text>
                </View>
                : <Text style={styles.subtitle} numberOfLines={props.subtitleLines ?? 2}>{props.subtitle}</Text>}</View> : null}
        </View>
        {includeRight && props.right ? <View style={[styles.right, aligned]}>{props.right}</View> : null}
    </>;
    const { role, ...controlProps } = props.controlProps ?? {};
    // RN host types omit RNW's ARIA roles (e.g. gridcell). Only web receives
    // this prop; native uses the caller's typed accessibilityRole instead.
    const platformRoleProps = Platform.OS === 'web'
        ? { role: role as React.ComponentProps<typeof Pressable>['role'] }
        : undefined;
    if (props.disabled && props.disabledReason !== undefined) {
        const tooltipRole = Platform.OS === 'web' ? OPTION_ROW_TOOLTIP_WEB_ROLES.find(candidate => candidate === role) : undefined;
        return <HappierPressable
            themeSurface={props.themeSurface}
            accessibilityRole={tooltipRole ?? controlProps.accessibilityRole ?? 'menuitem'}
            nativeID={controlProps.nativeID}
            checked={controlProps['aria-checked']}
            selected={controlProps['aria-selected']}
            expanded={controlProps['aria-expanded']}
            controls={controlProps['aria-controls']}
            hasPopup={controlProps['aria-haspopup']}
            accessibilityLabel={controlProps.accessibilityLabel}
            testID={controlProps.testID}
            tabIndex={-1}
            onKeyDown={(_key, event) => { controlProps.onKeyDown?.(event); return false; }}
            onPress={() => {}}
            hitReach={0}
            disabled
            disabledReason={props.disabledReason}
            style={state => props.rowStyle(false, state.focused)}
        >{content(true)}</HappierPressable>;
    }
    const control = { ...controlProps, ...platformRoleProps, ref: bindRef, disabled: props.disabled, onPress: props.disabled ? undefined : props.onSelect };
    if (props.rightElementOutsidePressable && props.right) return <View {...{ dataSet: surfaceBinding.dataSet }} style={[props.rowStyle(false, false), surfaceBinding.style] as StyleProp<ViewStyle>}>
        <OptionRowPressable {...control} style={({ pressed }) => [styles.splitPressable, pressed && !props.disabled ? { opacity: props.splitPressOpacity } : null]}>{content(false)}</OptionRowPressable>
        <View style={styles.right}>{props.right}</View>
    </View>;
    // React Native Web reports focus in the press state; the `react-native` types do not model it.
    return <OptionRowPressable {...control} {...{ dataSet: surfaceBinding.dataSet }} style={(state) => [props.rowStyle(state.pressed, (state as typeof state & { focused?: boolean }).focused === true), surfaceBinding.style] as StyleProp<ViewStyle>}>{content(true)}</OptionRowPressable>;
});
