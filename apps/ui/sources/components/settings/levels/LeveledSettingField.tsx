import * as React from 'react';
import { View, type ScrollView } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { renderDropdownItemTriggerRightElement } from '@/components/ui/forms/dropdown/renderDropdownItemTriggerRightElement';
import { resolveFieldBoxColors } from '@/components/ui/forms/fieldBox';
import { buildActionRowAccessibilityLabel } from '@/components/ui/lists/actionRowAccessibility';

const BACK = 'back';

/** A work setting's field with its values, wherever somebody chooses one. The way back leads them and stands apart. */
export function LeveledSettingField(props: Readonly<{
    testID: string; title: string; subtitle?: string;
    detail: string;
    /** The value is not one somebody or Happier gives here, so it reads quieter. */
    quiet?: boolean;
    /** A quieter second half after the value ("Default"). */
    secondary?: string | null;
    /** `category` is a section's title inside the values (where a Role comes from). */
    options: readonly Readonly<{ id: string; title: string; icon?: React.ReactNode; category?: string }>[];
    /** The mark of the value shown. */
    leading?: React.ReactNode;
    selectedId: string | null;
    /** Present while there is an own choice to take back. */
    back?: Readonly<{ title: string; subtitle?: string; onBack: () => void }>;
    disabled?: boolean;
    open: boolean; onOpenChange: (open: boolean) => void;
    onSelect: (id: string) => void;
    popoverBoundaryRef?: React.RefObject<ScrollView | null>;
    /** What a finger reaches beyond the field, where a line or a button stands close to it. */
    hitReach?: React.ComponentProps<typeof HappierPressable>['hitReach'];
}>) {
    const { theme } = useUnistyles();
    const boxRef = React.useRef<View>(null);
    const { back, testID } = props;
    const items = [
        ...(back === undefined ? [] : [{ id: BACK, title: back.title, category: BACK, ...(back.subtitle ? { subtitle: back.subtitle } : {}) }]),
        ...props.options.map(option => ({ ...option, category: option.category ?? 'values' })),
    ];
    const categoryTitles = Object.fromEntries(props.options.flatMap(({ category }) => category ? [[category, category]] : []));
    return <DropdownMenu
        open={props.open} onOpenChange={props.onOpenChange} variant="selectable" search={false} matchTriggerWidth connectToTrigger rowKind="item"
        popoverBoundaryRef={props.popoverBoundaryRef} fieldAnchorRef={boxRef} popoverAccessibilityLabel={props.title}
        separateCategories categoryTitles={categoryTitles} selectedId={props.selectedId}
        items={items.map(item => ({ ...item, testID: `${testID}:${item.id}`, checked: item.id === props.selectedId }))}
        trigger={({ open, toggle }) => <HappierPressable testID={testID} accessibilityRole="button" expanded={open} disabled={props.disabled} onPress={toggle} hitReach={props.hitReach}
            accessibilityLabel={buildActionRowAccessibilityLabel([props.title, props.subtitle, props.detail])} style={styles.field}>
            {pressable => renderDropdownItemTriggerRightElement({
                detail: props.detail, open, leading: props.leading, detailColor: theme.colors.text.primary, chevronColor: theme.colors.text.secondary, boxRef, fieldSpan: 'row',
                field: resolveFieldBoxColors(theme, pressable.focused ? 'focused' : 'idle'),
                secondary: props.secondary ?? null, secondaryColor: theme.colors.text.tertiary,
                quietValue: props.quiet === true, quietValueColor: theme.colors.text.secondary,
            })}
        </HappierPressable>}
        onSelect={id => {
            props.onOpenChange(false);
            if (id === BACK) back?.onBack(); else props.onSelect(id);
        }} />;
}

const styles = StyleSheet.create({ field: { width: '100%' } });
