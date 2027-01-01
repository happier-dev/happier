import * as React from 'react';
import { useUnistyles, type UnistylesThemes } from 'react-native-unistyles';
import { HAPPIER_SEGMENTED_METRICS, HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { DropdownMenu, type DropdownMenuSelection } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';

const TRIGGER_STYLE = { justifyContent: 'center' } as const;
const DISABLED_TRIGGER_STYLE = { justifyContent: 'center', opacity: HAPPIER_SEGMENTED_METRICS.disabledOpacity } as const;

/** The bordered field a value is chosen in: this select's own trigger, also for a field that opens a richer picker. */
export function renderValueFieldTrigger(theme: UnistylesThemes[keyof UnistylesThemes], field: Readonly<{
    testID: string;
    label: string;
    title: string;
    /** A quieter half after the chosen value. */
    detail?: string;
    leading?: React.ReactNode;
    open: boolean;
    onPress: () => void;
    disabled?: boolean;
    invalid?: boolean;
    fieldSpan: 'content' | 'column' | 'row' | 'intrinsic';
}>) {
    return (
        <HappierPressable
            testID={`${field.testID}.trigger`}
            onPress={field.onPress}
            disabled={field.disabled}
            accessibilityRole="button"
            accessibilityLabel={`${field.label}: ${field.title}${field.detail ? `, ${field.detail}` : ''}`}
            expanded={field.open}
            hasPopup="menu"
            // A field that cannot change now paints at the disabled step its row's segmented choice uses, so
            // the row reads as held, not merely unresponsive.
            style={field.disabled ? DISABLED_TRIGGER_STYLE : TRIGGER_STYLE}
        >
            {renderDropdownItemTriggerRightElement({
                detail: field.title,
                open: field.open,
                detailColor: theme.colors.text.secondary,
                ...(field.detail ? { secondary: field.detail, secondaryColor: theme.colors.text.tertiary } : {}),
                chevronColor: theme.colors.text.secondary,
                field: resolveFieldBoxColors(theme, field.invalid ? 'invalid' : 'idle'),
                leading: field.leading,
                fieldSpan: field.fieldSpan,
            })}
        </HappierPressable>
    );
}

export type ValueFieldSelectItem = Readonly<{
    id: string;
    title: string;
    /** A leading mark, shown in the menu row and in the field when selected. */
    icon?: React.ReactNode;
    /** The menu group this choice sits in; titled groups keep the order their first choice gives them. */
    category?: string;
    /** A line under the choice in the menu (a Session's folder and age). */
    subtitle?: string;
    /** Further words the menu's search finds the choice by. */
    searchText?: string;
    disabled?: boolean;
    /** One of several independent on/off choices: a box that checks, beside `selectedId`'s single choice. */
    checked?: boolean;
}>;

/**
 * A form's value, in the bordered field, where the form lays out its own rows (a value's type beside its name, a pull
 * request's base branch). A configuration row uses `DropdownMenu`'s item trigger; a choice that scopes or narrows what
 * a page or toolbar shows is the filter chip (`SelectionListFilterChip`), never a field.
 */
export const ValueFieldSelect = React.memo(function ValueFieldSelect(props: Readonly<{
    /** Names the menu; its trigger is `<testID>.trigger` and each choice `<testID>:<id>`. */
    testID: string;
    /** What is being chosen ("Base", "Type"): the trigger's accessible name is `<label>: <choice>`. */
    label: string;
    items: ReadonlyArray<ValueFieldSelectItem>;
    selectedId: string | null;
    /** The selected value's name when a menu row represents a category of values. */
    selectedLabel?: string;
    /** A quieter half after the chosen value (a preset's model beside its name). */
    selectedDetail?: string;
    /** `selection` carries where the choice was made, for what opens from it (the Connect sheet). */
    onSelect: (id: string, selection?: DropdownMenuSelection) => void;
    disabled?: boolean;
    /** Fit a narrow row to its choice. */
    compact?: boolean;
    /**
     * Stacked under its label in a form: the field spans the row and its menu opens at the field's width and
     * edge, so long choices ("Caddy on vps-2 · public") read whole instead of truncating in a capped menu.
     */
    fill?: boolean;
    /** Explicit field box span (`column` matches configuration-row fields: 240px inline, full width stacked). */
    fieldSpan?: 'content' | 'column' | 'row' | 'intrinsic';
    /** The field's words while nothing is chosen; without it the first choice stands in. */
    placeholder?: string;
    /** A search field atop the menu, for a list long enough to look through (a person's Projects). */
    searchPlaceholder?: string;
    /** The menu's line when it has no choices (a list still loading, or none to choose). Null hides it while `footerNote` explains the state. */
    emptyLabel?: string | null;
    /** What the menu says about its list as a whole (still loading, incomplete). */
    footerNote?: React.ComponentProps<typeof DropdownMenu>['footerNote'];
    /** An action below the results, retained when the local search has no matches. */
    footer?: React.ComponentProps<typeof DropdownMenu>['footer'];
    /** The menu opened or closed: a list read only while it is open starts here. */
    onOpenChange?: (open: boolean) => void;
    /** A choice that acts in place (a retry) and leaves the menu open on its result. */
    keepsOpen?: (id: string) => boolean;
    /** The stored value no longer resolves: the field wears the invalid border instead of looking chosen. */
    invalid?: boolean;
}>) {
    const { theme } = useUnistyles();
    const [open, setOpenState] = React.useState(false);
    const onOpenChange = props.onOpenChange;
    const setOpen = React.useCallback((next: boolean) => {
        setOpenState(next);
        onOpenChange?.(next);
    }, [onOpenChange]);
    const grouped = props.items.some((item) => item.category !== undefined);
    const items = React.useMemo(() => props.items.map((item) => ({
        id: item.id,
        title: item.title,
        ...(item.icon ? { icon: item.icon } : {}),
        ...(item.category === undefined ? {} : { category: item.category }),
        ...(item.subtitle === undefined ? {} : { subtitle: item.subtitle }),
        ...(item.searchText === undefined ? {} : { searchText: item.searchText }),
        ...(item.disabled ? { disabled: true } : {}),
        ...(item.checked === undefined ? { checked: item.id === props.selectedId } : { checked: item.checked, multiSelect: true }),
        testID: `${props.testID}:${item.id}`,
    })), [props.items, props.selectedId, props.testID]);
    const selected = props.items.find((item) => item.id === props.selectedId)
        ?? (props.placeholder === undefined ? props.items[0] ?? null : null);
    const selectedTitle = props.selectedLabel ?? selected?.title ?? props.placeholder ?? '';
    return (
        <DropdownMenu
            testID={props.testID}
            open={open && props.disabled !== true}
            onOpenChange={setOpen}
            items={items}
            selectedId={props.selectedId}
            onSelect={(id, selection) => {
                if (props.keepsOpen?.(id) !== true) setOpen(false);
                props.onSelect(id, selection);
            }}
            {...(props.keepsOpen === undefined ? {} : { closeOnSelect: false })}
            {...(props.emptyLabel === undefined ? {} : { emptyLabel: props.emptyLabel })}
            {...(props.footerNote === undefined ? {} : { footerNote: props.footerNote })}
            footer={props.footer}
            placement="bottom"
            // A select's menu opens under the field's leading edge (its own value column), never back over the
            // form's label column; the popover clamps a menu wider than the room left.
            popoverAnchorAlign="start"
            variant="slim"
            matchTriggerWidth={props.fill === true}
            {...(props.fill ? {} : { maxWidthCap: 320 })}
            showCategoryTitles={grouped}
            {...(props.searchPlaceholder ? { search: true, searchPlaceholder: props.searchPlaceholder } : {})}
            popoverPortalWebTarget="body"
            // Pushed inside a phone sheet, the menu's band names what is being chosen beside its Back.
            popoverAccessibilityLabel={props.label}
            trigger={({ toggle }) => renderValueFieldTrigger(theme, {
                testID: props.testID, label: props.label, title: selectedTitle, detail: props.selectedDetail,
                leading: selected?.icon, open, onPress: toggle, disabled: props.disabled, invalid: props.invalid,
                fieldSpan: props.fieldSpan ?? (props.fill ? 'row' : props.compact ? 'intrinsic' : 'content'),
            })}
        />
    );
});
