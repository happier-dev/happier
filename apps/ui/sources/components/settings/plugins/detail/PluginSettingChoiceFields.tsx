import * as React from 'react';


import type {
    ResolvedPluginProjectionEditableSettingField as PluginProjectionEditableSettingField,
    ResolvedPluginProjectionEditableSettingsGroup as PluginProjectionEditableSettingsGroup,
} from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { SchemaFieldControl } from '@/components/settings/schemaFields/SchemaFieldControl';
import { SchemaFieldRow } from '@/components/settings/schemaFields/SchemaFieldRow';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { buildActionRowAccessibilityLabel } from '@/components/ui/lists/actionRowAccessibility';
import { isSegmentedChoiceOptionCount, SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { useEventCallback } from '@/hooks/ui/useEventCallback';

const EMPTY_CHOICE_OPTIONS: readonly [] = [];

type PluginSettingChoiceOption = NonNullable<
    NonNullable<PluginProjectionEditableSettingField['presentation']>['options']
>[number];

/**
 * The one place a declared choice option becomes presentation.
 *
 * A description is part of what the option means, so it belongs in the
 * accessible name on every platform — not only on web, where `Item` happens to
 * synthesize a row label from the rendered subtitle. Select and multi-select
 * both consume this so a screen reader hears the same choice either way.
 */
export function resolvePluginSettingChoiceOptionSemantics(
    option: PluginSettingChoiceOption,
): Readonly<{ id: string; title: string; description: string; accessibilityLabel: string }> {
    const title = option.title;
    const description = option.description ?? '';
    return Object.freeze({
        id: JSON.stringify(option.value),
        title,
        description,
        accessibilityLabel: buildActionRowAccessibilityLabel([title, description]) ?? title,
    });
}

export function PluginSettingSwitchField(props: Readonly<{
    pluginId: string;
    group: PluginProjectionEditableSettingsGroup;
    field: PluginProjectionEditableSettingField;
    value: boolean;
    disabled: boolean;
    disabledReason?: string | null;
    onChangeValue: (field: PluginProjectionEditableSettingField, value: boolean) => void;
}>) {
    const testID = `settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}`;

    return (
        <SchemaFieldRow
            testID={testID}
            title={props.field.title}
            hint={[props.field.subtitle, props.disabledReason].filter(Boolean).join('\n') || undefined}
            accessibilityHint={props.disabledReason ?? undefined}
            layout="inline"
            control={(
                <SchemaFieldControl control="switch" inputProps={{
                    value: props.value,
                    disabled: props.disabled,
                    accessibilityLabel: props.field.title,
                    accessibilityHint: props.disabledReason ?? undefined,
                    onValueChange: (nextValue) => props.onChangeValue(props.field, nextValue),
                }} />
            )}
            disabled={props.disabled}
            onPress={() => props.onChangeValue(props.field, !props.value)}
        />
    );
}

export function PluginSettingSelectField(props: Readonly<{
    pluginId: string;
    group: PluginProjectionEditableSettingsGroup;
    field: PluginProjectionEditableSettingField;
    value: unknown;
    disabled: boolean;
    disabledReason?: string | null;
    popoverBoundaryRef?: React.RefObject<any> | null;
    onChangeValue: (value: unknown) => void;
}>) {
    const [open, setOpen] = React.useState(false);
    const options = props.field.presentation?.options ?? EMPTY_CHOICE_OPTIONS;
    const items = React.useMemo((): DropdownMenuItem[] => options.map((option) => {
        const semantics = resolvePluginSettingChoiceOptionSemantics(option);
        return {
            id: semantics.id,
            title: semantics.title,
            ...(semantics.description ? { subtitle: semantics.description } : {}),
            accessibilityLabel: semantics.accessibilityLabel,
        };
    }), [options]);
    const showOptionDescription = !props.disabledReason;
    const segmentedOptions = React.useMemo(() => isSegmentedChoiceOptionCount(items.length)
        ? items.map((item) => ({
            id: item.id,
            label: item.title,
            ...(item.subtitle && showOptionDescription ? { description: item.subtitle } : {}),
        }))
        : null, [items, showOptionDescription]);
    // Only an absent value takes the declared default. The projection owner
    // already resolved `undefined` -> default and returns a persisted `null`
    // verbatim, so `??` here would silently re-apply a default the user
    // explicitly cleared.
    const selectedId = JSON.stringify(props.value === undefined ? props.field.defaultValue : props.value);

    React.useLayoutEffect(() => {
        if (props.disabled && open) {
            setOpen(false);
        }
    }, [open, props.disabled]);

    const selectOption = useEventCallback((itemId: string) => {
        const option = options.find((candidate) => JSON.stringify(candidate.value) === itemId);
        if (!option || props.disabled) return;
        props.onChangeValue(option.value);
        if (!segmentedOptions) setOpen(false);
    });

    // Two to four options are one segmented row, all visible (Default · On · Off), never a dropdown.
    if (segmentedOptions) {
        const testID = `settings.plugins.detail.${props.pluginId}.settings.${props.group.id}.${props.field.key}`;
        return (
            <SegmentedChoiceItem<string>
                testID={testID}
                testIDPrefix={testID}
                title={props.field.title}
                // The row names what the setting does; the chosen option's own description, when it has
                // one, says what that choice means. A disabled row keeps its reason instead.
                subtitle={[props.field.subtitle, props.disabledReason].filter(Boolean).join('\n') || undefined}
                accessibilityHint={props.disabledReason ?? undefined}
                value={items.some((item) => item.id === selectedId) ? selectedId : null}
                disabled={props.disabled}
                options={segmentedOptions}
                onChange={selectOption}
            />
        );
    }

    return (
        <SchemaFieldControl control="select" inputProps={{
            open,
            onOpenChange: (nextOpen) => {
                if (nextOpen && props.disabled) return;
                setOpen(nextOpen);
            },
            selectedId,
            variant: 'selectable',
            rowKind: 'item',
            search: false,
            showCategoryTitles: false,
            matchTriggerWidth: true,
            connectToTrigger: true,
            popoverBoundaryRef: props.popoverBoundaryRef,
            itemTrigger: {
                title: props.field.title,
                // The trigger names the SELECTED OPTION, not its description:
                // options now carry their description as a row subtitle, and the
                // default trigger behavior would otherwise surface that
                // description in place of the choice the user made.
                showSelectedSubtitle: false,
                subtitle: [
                    items.find((item) => item.id === selectedId)?.title ?? props.field.subtitle,
                    props.disabledReason,
                ].filter(Boolean).join('\n') || undefined,
                itemProps: {
                    disabled: props.disabled,
                    accessibilityHint: props.disabledReason ?? undefined,
                },
            },
            items,
            onSelect: selectOption,
        }} />
    );
}

/**
 * The multi-select choice field: one Switch per declared option.
 *
 * It shares `resolvePluginSettingChoiceOptionSemantics` with the select field so
 * an option's description reaches the accessible name identically on web, iOS
 * and Android instead of only being visible.
 */
export function PluginSettingMultiSelectField(props: Readonly<{
    pluginId: string;
    group: PluginProjectionEditableSettingsGroup;
    field: PluginProjectionEditableSettingField;
    value: unknown;
    disabled: boolean;
    disabledReason?: string | null;
    onChangeValue: (value: readonly unknown[]) => void;
}>) {
    const selectedValues = Array.isArray(props.value) ? props.value : [];
    const selectedIds = new Set(selectedValues.map((value) => JSON.stringify(value)));
    const options = props.field.presentation?.options ?? [];
    return (
        <SchemaFieldControl
            control="multiSelect"
            options={options.map((option) => {
                const semantics = resolvePluginSettingChoiceOptionSemantics(option);
                return { ...semantics, subtitle: semantics.description };
            })}
            selectedIds={selectedIds}
            disabled={props.disabled}
            disabledReason={props.disabledReason}
            onToggle={(optionId) => {
                const option = options.find((candidate) => JSON.stringify(candidate.value) === optionId);
                if (!option) return;
                props.onChangeValue(selectedIds.has(optionId)
                    ? selectedValues.filter((value) => JSON.stringify(value) !== optionId)
                    : [...selectedValues, option.value]);
            }}
        />
    );
}
