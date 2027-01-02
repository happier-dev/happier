import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Typography } from '@/constants/Typography';
import { useVerticalRailNavigation } from '@/components/ui/navigation/useVerticalRailNavigation';
import { SelectableRow } from './SelectableRow';
import { MENU_ROW_METRICS } from './itemDensityMetrics';
import { MenuGroupSeparator } from './MenuGroupSeparator';
import { SelectionListSectionHeader } from '@/components/ui/selectionList/SelectionListSectionHeader';
import { SelectionListOptionPresentationContext } from '@/components/ui/selectionList/SelectionListOptionPresentationContext';
import { Text } from '@/components/ui/text/Text';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';


export type ActionListItemContent = Readonly<{
    id: string;
    testID?: string;
    label: string;
    accessibilityLabel?: string;
    subtitle?: string;
    /** A status mark before the subtitle (a dot or a warning glyph); see `SelectableRow`. */
    subtitleLeading?: React.ReactNode;
    icon?: React.ReactNode;
    /** The row's current value, right-aligned and muted on its one line (`SelectableRow` `value`). */
    value?: string;
    right?: React.ReactNode;
    /** Keeps an interactive `right` (an inline button) outside the row's own press target. */
    rightElementOutsidePressable?: boolean;
    selected?: boolean;
    /**
     * A choice that is on or off among its siblings (a shown column): on draws the menu's check at the row's end (as a
     * checked `DropdownMenu` row does) and the row is announced as a checkbox. Leave it off for one-shot operations.
     */
    checked?: boolean;
    /**
     * The row is one option of a one-of choice (a View menu's Group by): its `selected` also draws the menu's check, so
     * the current option reads the same way as a checked column beside it, and the row is announced as a radio.
     */
    singleChoice?: boolean;
    /** A disclosure row exposes its current state and the ID of the region it controls. */
    expanded?: boolean;
    controls?: string;
    onPress?: () => void;
    /** The pointer rests on the row (web): a menu that opens a submenu beside a row reads its intent here. */
    onHover?: () => void;
    onKeyDown?: (event: unknown) => void;
    disabled?: boolean;
    destructive?: boolean;
    /** The row's press target, for a menu that moves focus between its own steps. */
    rowRef?: React.Ref<React.ElementRef<typeof SelectableRow>>;
}>;

/**
 * A private extension point for an incumbent action-menu row. The callback
 * receives the generated row facts and must delegate visual chrome back to
 * `renderDefaultItem`; it does not create a second menu/row owner.
 */
export type ActionListItem = ActionListItemContent & Readonly<{
    renderItem?: (
        item: ActionListItemContent,
        renderDefaultItem: (item: ActionListItemContent) => React.ReactNode,
    ) => React.ReactNode;
}>;

const stylesheet = StyleSheet.create((theme) => ({
    // A menu's outer edges are one inset (`MENU_ROW_METRICS`) from the surface. Between two sections the
    // hairline keeps the menu's group spacing on each side (`groupSeparatorSpacingPx`), so the words on
    // either side stand as far from it as two rows' words from each other (owner 2026-12-12).
    section: {
        paddingVertical: MENU_ROW_METRICS.sectionPaddingVerticalPx,
    },
    // The previous section's own bottom padding is part of the space above the hairline.
    separatorAfterSection: {
        marginTop: MENU_ROW_METRICS.groupSeparatorSpacingPx - MENU_ROW_METRICS.sectionPaddingVerticalPx,
        marginBottom: 0,
    },
    sectionAfterSeparator: {
        paddingTop: MENU_ROW_METRICS.groupSeparatorSpacingPx,
    },
    label: {
        color: theme.colors.text.primary,
        ...Typography.variant('label', 'regular'),
    },
    // A destructive row says so in its words as well as its glyph (as DropdownMenu's destructive rows do).
    labelDestructive: {
        color: theme.colors.state.danger.textForeground,
    },
}));

const ActionListMenuContext = React.createContext(false);

/** An action-only surface uses the shared vertical navigation owner on web. */
export function ActionListMenu(props: React.PropsWithChildren<{ label: string; testID?: string }>) {
    const menuRef = useVerticalRailNavigation();
    if (Platform.OS !== 'web') return <>{props.children}</>;
    return (
        <View ref={menuRef} role="menu" accessibilityLabel={props.label} testID={props.testID}>
            <ActionListMenuContext.Provider value={true}>{props.children}</ActionListMenuContext.Provider>
        </View>
    );
}

export function ActionListSection(props: {
    title?: string;
    /** Draws a hairline above the section, separating it from the menu section before it. */
    separatorAbove?: boolean;
    actions: ReadonlyArray<ActionListItem | null | undefined>;
    style?: StyleProp<ViewStyle>;
}) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const inMenu = React.useContext(ActionListMenuContext);

    const actions = React.useMemo(() => {
        return (props.actions ?? []).filter(Boolean) as ActionListItem[];
    }, [props.actions]);

    const renderActionIcon = React.useCallback((icon: React.ReactNode) => {
        // On web, raw strings/numbers cannot be direct children of <View>.
        // Wrap primitives in <Text> to avoid "Unexpected text node" runtime errors.
        if (typeof icon === 'string' || typeof icon === 'number') {
            return <Text>{icon}</Text>;
        }
        return icon;
    }, []);

    const renderDefaultItem = React.useCallback((action: ActionListItemContent): React.ReactNode => {
        const checkbox = action.checked ?? (inMenu ? action.selected : undefined);
        const webRole = !inMenu ? undefined : action.singleChoice ? 'menuitemradio'
            : checkbox !== undefined ? 'menuitemcheckbox' : 'menuitem';
        return <SelectableRow
            ref={action.rowRef}
            testID={action.testID}
            destructive={action.destructive}
            disabled={action.disabled}
            onPress={action.onPress}
            onHover={action.onHover}
            onKeyDown={action.onKeyDown}
            left={action.icon ? <View>{renderActionIcon(action.icon)}</View> : null}
            value={action.value}
            right={action.right ?? (action.checked === true || (action.singleChoice === true && action.selected === true) ? <Icon name="check" size={ICON_SIZE.sm} color={theme.colors.text.primary} /> : null)}
            rightElementOutsidePressable={action.rightElementOutsidePressable}
            title={action.label}
            accessibilityLabel={action.accessibilityLabel}
            subtitle={action.subtitle}
            subtitleLeading={action.subtitleLeading}
            titleStyle={action.destructive ? [styles.label, styles.labelDestructive] : styles.label}
            selected={action.selected}
            accessibilityButtonSelected={inMenu ? undefined : action.selected}
            webRole={webRole}
            expanded={action.expanded}
            controls={action.controls}
            {...(checkbox === undefined ? {} : { accessibilityRole: 'checkbox' as const, accessibilityChecked: checkbox })}
            {...(action.singleChoice === true ? { accessibilityRole: 'radio' as const, accessibilityChecked: action.selected === true } : {})}
            variant="slim"
            presentation="menu"
        />;
    }, [inMenu, renderActionIcon, styles.label, styles.labelDestructive, theme.colors.text.primary]);

    if (actions.length === 0) return null;

    return (
        <>
        {props.separatorAbove ? <MenuGroupSeparator style={styles.separatorAfterSection} /> : null}
        <View style={[styles.section, props.separatorAbove ? styles.sectionAfterSeparator : null, props.style]}
            role={inMenu && props.title ? 'group' : undefined}
            accessibilityLabel={inMenu ? props.title : undefined}>
            {/* One section label for popover menus: the list owner's, in the title's own case. */}
            {/* A section title stands on the menu's one text edge, with its heading and rows. */}
            {props.title ? (
                <SelectionListOptionPresentationContext.Provider value="menu">
                    <SelectionListSectionHeader title={props.title} />
                </SelectionListOptionPresentationContext.Provider>
            ) : null}

            {actions.map((action) => {
                const { renderItem, ...item } = action;
                const content: ActionListItemContent = item;
                return (
                    <React.Fragment key={content.id}>
                        {renderItem ? renderItem(content, renderDefaultItem) : renderDefaultItem(content)}
                    </React.Fragment>
                );
            })}
        </View>
        </>
    );
}
