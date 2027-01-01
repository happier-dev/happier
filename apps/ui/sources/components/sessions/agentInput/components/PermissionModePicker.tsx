import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierPressable, HappierRadioMark } from '@happier-dev/plugin-ui/presentation';

import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { EffectivePermissionModeDescription } from '@/sync/domains/permissions/describeEffectivePermissionMode';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useAgentInputChipPickerRovingFocus } from './useAgentInputChipPickerRovingFocus';


export type PermissionModePickerOption<T extends string = PermissionMode> = Readonly<{
    value: T;
    label: string;
    description: string;
    /** Where an inherited default came from ("Team default"), trailing on the selected row only. */
    attribution?: string | null;
}>;

export function PermissionModePicker<T extends string = PermissionMode>(props: {
    title: string;
    options: readonly PermissionModePickerOption<T>[];
    /** Null chooses no row: several targets differ ("Mixed"). A value outside `options` chooses none either. */
    selected: T | null;
    onSelect: (mode: T) => void;
    styles: Readonly<{
        overlaySection: any;
        overlaySectionTitle: any;
        overlayOptionRow: any;
        overlayOptionRowPressed: any;
        overlayOptionLabel: any;
        overlayOptionLabelSelected: any;
        overlayOptionLabelUnselected: any;
        overlayOptionDescription: any;
    }>;
    /** What applies now, for a running target; a start has none yet. */
    effectivePermissionLabel?: string;
    effectivePermissionPolicy?: EffectivePermissionModeDescription;
    /** Quiet lines under the title that count for every row. */
    notes?: readonly string[];
    disabled?: boolean;
    /** Prefix for per-option test ids (`${testIDPrefix}${value}`). */
    testIDPrefix?: string;
}): React.ReactNode {
    const { theme } = useUnistyles();
    const presentationTheme = usePluginUiTheme(theme);
    const testIDPrefix = props.testIDPrefix ?? 'permission-mode-';
    const { options, disabled } = props;
    const roving = useAgentInputChipPickerRovingFocus({
        options: React.useMemo(() => options.map(({ value }) => ({ id: value, disabled })), [disabled, options]),
        currentOptionId: props.selected,
    });

    return (
        <View style={props.styles.overlaySection}>
            <Text style={props.styles.overlaySectionTitle}>{props.title}</Text>
            {props.effectivePermissionLabel !== undefined ? (
                <View style={{ paddingHorizontal: 16 }}>
                    <Text style={[props.styles.overlayOptionDescription]}>
                        {t('agentInput.permissionMode.effectiveLabel', { label: props.effectivePermissionLabel })}
                    </Text>
                    {props.effectivePermissionPolicy?.notes.map((note, idx) => (
                        <Text key={idx} style={props.styles.overlayOptionDescription}>
                            {note}
                        </Text>
                    ))}
                </View>
            ) : null}
            {props.notes?.length ? (
                <View testID={`${testIDPrefix}notes`} style={{ paddingHorizontal: 16 }}>
                    {props.notes.map((note) => <Text key={note} style={props.styles.overlayOptionDescription}>{note}</Text>)}
                </View>
            ) : null}
            <View accessibilityRole="radiogroup" accessibilityLabel={props.title}>{props.options.map((option, index) => {
                const isSelected = props.selected === option.value;
                return (
                    <HappierPressable
                        key={option.value}
                        testID={`${testIDPrefix}${option.value}`}
                        accessibilityRole="radio"
                        // The limit is part of the choice: it is heard with the name, before choosing.
                        accessibilityLabel={option.description ? `${option.label}, ${option.description}` : option.label}
                        checked={isSelected}
                        disabled={props.disabled}
                        tabIndex={roving.tabIndexFor(index)}
                        controlRef={(target) => roving.registerTarget(index, target)}
                        onKeyDown={(key) => roving.onKeyDown(index, key)}
                        onPress={() => props.onSelect(option.value)}
                        style={({ pressed }) => [props.styles.overlayOptionRow, pressed ? props.styles.overlayOptionRowPressed : null]}
                    >
                        <HappierRadioMark selected={isSelected} theme={presentationTheme} style={{ marginRight: theme.space.s12, marginTop: theme.space.s2 }} />
                        <View style={{ flex: 1 }}>
                            <Text
                                style={[
                                    props.styles.overlayOptionLabel,
                                    isSelected ? props.styles.overlayOptionLabelSelected : props.styles.overlayOptionLabelUnselected,
                                ]}
                            >
                                {option.label}
                            </Text>
                            {option.description ? <Text style={props.styles.overlayOptionDescription}>{option.description}</Text> : null}
                        </View>
                        {option.attribution && isSelected ? (
                            <Text testID={`${testIDPrefix}${option.value}-attribution`} numberOfLines={1}
                                style={[props.styles.overlayOptionDescription, { marginLeft: theme.space.s12, alignSelf: 'flex-start' }]}>
                                {option.attribution}
                            </Text>
                        ) : null}
                    </HappierPressable>
                );
            })}</View>
        </View>
    );
}
