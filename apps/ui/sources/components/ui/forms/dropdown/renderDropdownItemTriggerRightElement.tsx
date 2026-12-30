import { HappierFieldBoxChevron, HappierFieldBoxTrigger, HappierSkeletonBlock, resolveHappierFieldBoxLabel, type HappierFieldBoxColors } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';

import {
    ITEM_CHEVRON_SIZE,
    ITEM_TITLE_TEXT_METRICS,
} from '@/components/ui/lists/itemDensityMetrics';
import { useUnistyles } from 'react-native-unistyles';

import { resolveFieldBoxHoverColors } from '@/components/ui/forms/fieldBox';
import { FieldCardRowsContext } from '@/components/ui/lists/listPresentation';
import { useItemRowHovered } from '@/components/ui/lists/ItemRowHover';
import { useDeclareItemCompactAccessory } from '@/components/ui/lists/itemCompactAccessory';
import { Text } from '@/components/ui/text/Text';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

export function renderDropdownItemTriggerRightElement(params: Readonly<{
    detail: string | null;
    open: boolean;
    detailColor: string;
    chevronColor: string;
    detailDensity?: 'comfortable' | 'cozy' | 'compact' | 'tight';
    /**
     * Render the current value as a bordered field (configuration pages) instead of bare value text.
     * Colours come from the caller, which reads the theme.
     */
    field?: HappierFieldBoxColors;
    /**
     * Configuration pages only: what an empty selection says ("Choose…") instead of a blank field or a
     * bare chevron. Grouped triggers leave it out and show only the chevron.
     */
    placeholder?: string;
    /** Colour of the placeholder beside a bare chevron (the field supplies its own). */
    placeholderColor?: string;
    /** Field only: a mark before the value (the selected agent's brand mark in a toolbar select). */
    leading?: React.ReactNode;
    /** Field only: a quieter second half after the value ("This session · happier"). */
    secondary?: string | null;
    /** Field only: the value reads quieter (a value the surface fills on its own). */
    quietValue?: boolean;
    /** Field only: colour of the quieter second half. */
    secondaryColor?: string;
    /** Field only: `end` sets the second half at the field's end, before the chevron (a Machine's state). */
    secondaryAlign?: 'after' | 'end';
    /** Field only: colour of a quiet value. */
    quietValueColor?: string;
    /** Field only: room kept free before the caret (see `DropdownMenuItemTrigger.field`). */
    trailingRoomPx?: number;
    /** Field only: the value is not known yet. A quiet bar keeps its place instead of any text. */
    loading?: boolean;
    /** Field only: `row` when the field is stacked under its label, so it spans the row. */
    fieldSpan?: 'content' | 'column' | 'row' | 'intrinsic';
    /** Field only: the drawn box, which the select's choices hang from and match in width. */
    boxRef?: React.Ref<unknown>;
    /** Field only: `chip` draws the compact borderless pill (pair it with soft `field` colours). */
    fieldDensity?: 'field' | 'chip';
    /**
     * Field only: the chosen value drawn as its own element (a workflow reference token) in place of the `detail`
     * words, which still name it for its trigger's accessible name.
     */
    value?: React.ReactNode;
}>) {
    const resolvedDensity = params.detailDensity ?? 'comfortable';
    const chevron = (
        <Icon
            name={params.open ? 'caret-up' : 'caret-down'}
            size={ITEM_CHEVRON_SIZE[resolvedDensity]}
            color={params.chevronColor}
        />
    );
    const detailTextStyle = ITEM_TITLE_TEXT_METRICS[resolvedDensity];

    if (params.field) {
        // The field box is shared presentation (a plugin page-row select draws the same one); the
        // value text stays on core's Text adapter so the UI font-scale setting applies to it.
        const label = resolveHappierFieldBoxLabel({
            value: params.detail,
            placeholder: params.placeholder || t('common.choose'),
            colors: params.field,
        });
        return (
            // The field's caret is the shared field box's, so every select on a sheet draws one chevron.
            <FieldCardHoverColors colors={params.field}>{(colors) => (
            <HappierFieldBoxTrigger colors={colors} leading={params.leading} boxRef={params.boxRef}
                trailing={<>
                    {params.trailingRoomPx ? <View style={{ width: params.trailingRoomPx }} /> : null}
                    <HappierFieldBoxChevron open={params.open} color={params.chevronColor} />
                </>}
                {...(params.fieldSpan === undefined ? {} : { span: params.fieldSpan })}
                {...(params.fieldDensity === undefined ? {} : { density: params.fieldDensity })}>
                {params.loading ? (
                    // The bar stands in the value's slot, which grows like the value does, so the chevron keeps its
                    // place at the field's end when the value lands.
                    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minWidth: 0 }}>
                        <HappierSkeletonBlock width={72} height={14} radius={5} color={colors.placeholderColor} />
                    </View>
                ) :params.value != null && !label.placeholder ? (
                    <View style={{ flexShrink: 1, minWidth: 0 }}>{params.value}</View>
                ) : <Text
                    style={[label.style, params.secondary ? { flexGrow: 0, flexShrink: 1, flexBasis: 'auto' } : null, params.quietValue && !label.placeholder && params.quietValueColor ? { color: params.quietValueColor } : null]}
                    numberOfLines={1}
                >
                    {label.text}
                </Text>}
                {params.secondary && !label.placeholder && !params.loading ? (
                    <Text style={[label.style, { flexGrow: 1, flexShrink: 1000, flexBasis: 'auto', marginLeft: 6, color: params.secondaryColor ?? label.style.color },
                        params.secondaryAlign === 'end' ? { textAlign: 'right' } : null]} numberOfLines={1}>
                        {params.secondary}
                    </Text>
                ) : null}
            </HappierFieldBoxTrigger>
            )}</FieldCardHoverColors>
        );
    }

    const value = params.detail || params.placeholder || null;
    if (!value) return chevron;

    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', minWidth: 0 }}>
            <CompactValueDeclaration trailingPx={VALUE_CHEVRON_GAP_PX + ITEM_CHEVRON_SIZE[resolvedDensity]} />
            <Text
                style={{
                    color: params.detail ? params.detailColor : (params.placeholderColor ?? params.detailColor),
                    marginRight: VALUE_CHEVRON_GAP_PX,
                    flexShrink: 1,
                    ...(detailTextStyle ?? {}),
                }}
                numberOfLines={1}
            >
                {value}
            </Text>
            {chevron}
        </View>
    );
}

const VALUE_CHEVRON_GAP_PX = 8;

/**
 * A value with its chevron is the phone rule's short value: as a row's adaptive control it is placed by the short-value
 * rule, with its chevron counted beside the label as a detail's chevron is.
 */
function CompactValueDeclaration(props: Readonly<{ trailingPx: number }>): null {
    useDeclareItemCompactAccessory('value', props.trailingPx);
    return null;
}

/** In a form card's field row the field carries the row's hover; anywhere else the row paints it and the box stays idle. */
function FieldCardHoverColors(props: Readonly<{
    colors: HappierFieldBoxColors;
    children: (colors: HappierFieldBoxColors) => React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const fieldCardRow = React.useContext(FieldCardRowsContext);
    const rowHovered = useItemRowHovered();
    const hovered = fieldCardRow && rowHovered;
    const colors = React.useMemo(() => hovered ? resolveFieldBoxHoverColors(theme, props.colors) : props.colors,
        [hovered, props.colors, theme]);
    return <>{props.children(colors)}</>;
}
