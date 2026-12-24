import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';
import { AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1 } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { AutomationEventFilterFields } from '@/components/automations/editor/AutomationEventFilterFields';
import { useAutomationEventFilterDraft } from '@/components/automations/editor/useAutomationEventFilterDraft';
import { readPluginEventAutomationFilterClauses } from '@/components/automations/editor/pluginEventAutomationFilterBuilder';
import { Text } from '@/components/ui/text/Text';
import {
    readSessionAttentionFilterOptions,
    readSessionAttentionKindFilter,
    readSessionNumericThresholdFilter,
    setSessionAttentionKindFilter,
    setSessionNumericThresholdFilter,
    type SessionAttentionFilterOption,
    type SessionLifecycleWhen,
    type SessionNumericThresholdField,
} from './sessionTriggerForm';

import { formatSessionAttentionKindLabel, SESSION_ATTENTION_KIND_FILTER_POINTER } from './formatTriggerSummary';

const IDLE_MINUTES_FILTER_POINTER = '/idleMinutes';

type ThresholdPreset = Readonly<{
    field: SessionNumericThresholdField;
    values: readonly number[];
    format: (value: number) => string;
}>;

const THRESHOLD_PRESETS_BY_KIND: Readonly<Partial<Record<SessionLifecycleWhen['kind'], ThresholdPreset>>> = {
    contextNearLimit: {
        field: '/contextUsagePercent',
        values: [60, 75, 80, 90],
        format: (value) => `>= ${value}%`,
    },
    costThresholdReached: {
        field: '/costUsd',
        values: [1, 5, 10, 25],
        format: (value) => `>= $${value}`,
    },
};

const styles = StyleSheet.create((theme) => ({
    attentionRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s6,
        marginBottom: theme.space.s6,
    },
    attentionChip: {
        paddingHorizontal: theme.space.s10,
        paddingVertical: theme.space.s4,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        backgroundColor: theme.colors.surface.base,
    },
    attentionChipSelected: {
        borderColor: theme.colors.accent.primary,
        backgroundColor: theme.colors.surface.selected,
    },
    attentionChipPressed: {
        opacity: 0.8,
    },
    attentionChipLabel: {
        color: theme.colors.text.secondary,
    },
    attentionChipLabelSelected: {
        color: theme.colors.text.primary,
    },
}));

/** Native lifecycle Events share the Event filter grammar, validator and controls. */
export function SessionLifecycleFilterFields(props: Readonly<{
    when: SessionLifecycleWhen;
    onChange: (when: SessionLifecycleWhen) => void;
}>) {
    const edited = React.useRef(false);
    const onEdit = React.useCallback(() => { edited.current = true; }, []);
    const model = useAutomationEventFilterDraft({
        payloadSchema: AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1,
        initialFilter: props.when.filter,
        reservedField: props.when.kind === 'needsYou' ? SESSION_ATTENTION_KIND_FILTER_POINTER
            // The Home sends this Event once, at its fixed moment: a longer waiting time would never match.
            : props.when.kind === 'sessionIdle' ? IDLE_MINUTES_FILTER_POINTER : undefined,
        onEdit,
    });
    const reportedFilter = React.useRef({ value: props.when.filter, invalid: props.when.filterInvalid });
    // Undo and restored Sentence snapshots replace the editable clauses. Our own published edit
    // already has those clauses, so it must preserve the person's operand text and focus.
    React.useEffect(() => {
        if (props.when.filter === reportedFilter.current.value && props.when.filterInvalid === reportedFilter.current.invalid) return;
        reportedFilter.current = { value: props.when.filter, invalid: props.when.filterInvalid };
        model.setFilterClauses(readPluginEventAutomationFilterClauses(props.when.filter ?? null));
    }, [props.when.filter, props.when.filterInvalid, model.setFilterClauses]);
    React.useEffect(() => {
        if (!edited.current) return;
        edited.current = false;
        const { filter: _filter, filterInvalid: _invalid, ...when } = props.when;
        // An invalid generic operand does not erase the existing selection under the attention chips.
        const filter = model.filter.valid ? model.filter.value ?? undefined
            : when.kind === 'needsYou' ? props.when.filter : undefined;
        const invalid = model.filter.valid ? undefined : true;
        reportedFilter.current = { value: filter, invalid };
        props.onChange({ ...when, ...(filter === undefined ? {} : { filter }),
            ...(invalid === undefined ? {} : { filterInvalid: invalid }) });
    }, [model.filter, props.when, props.onChange]);

    const selectedAttentionKind = props.when.kind === 'needsYou'
        ? readSessionAttentionKindFilter(props.when.filter)
        : null;
    // Custom attention expressions have no chip representation and keep their original clause editor.
    const filterClauses = selectedAttentionKind?.kind === 'kinds'
        ? model.filterClauses.filter(clause => clause.field !== SESSION_ATTENTION_KIND_FILTER_POINTER)
        : model.filterClauses;
    const attentionOptions = props.when.kind === 'needsYou' ? readSessionAttentionFilterOptions() : null;
    const thresholdPreset = THRESHOLD_PRESETS_BY_KIND[props.when.kind] ?? null;
    const selectedThreshold = thresholdPreset !== null
        ? readSessionNumericThresholdFilter(props.when.filter, thresholdPreset.field)
        : null;

    const handleSelectAttentionKind = React.useCallback((option: SessionAttentionFilterOption) => {
        const nextFilter = setSessionAttentionKindFilter(props.when.filter, option);
        const { filter: _filter, filterInvalid: _invalid, ...when } = props.when;
        reportedFilter.current = { value: nextFilter, invalid: undefined };
        model.setFilterClauses(readPluginEventAutomationFilterClauses(nextFilter ?? null));
        props.onChange({ ...when, ...(nextFilter === undefined ? {} : { filter: nextFilter }) });
    }, [model.setFilterClauses, props.onChange, props.when]);

    const handleSelectThreshold = React.useCallback((threshold: number | null) => {
        if (thresholdPreset === null) return;
        const nextFilter = setSessionNumericThresholdFilter(props.when.filter, thresholdPreset.field, threshold);
        const { filter: _filter, filterInvalid: _invalid, ...when } = props.when;
        reportedFilter.current = { value: nextFilter, invalid: undefined };
        model.setFilterClauses(readPluginEventAutomationFilterClauses(nextFilter ?? null));
        props.onChange({ ...when, ...(nextFilter === undefined ? {} : { filter: nextFilter }) });
    }, [model.setFilterClauses, props.onChange, props.when, thresholdPreset]);

    // Its host draws "Only when" on the When card's label track; the add and clauses take the value column.
    return (
        <>
            {attentionOptions !== null ? (
                <View style={styles.attentionRow}>
                    {attentionOptions.map((option) => {
                        const isSelected = option === 'any' ? selectedAttentionKind?.kind === 'any'
                            : selectedAttentionKind?.kind === 'kinds' && selectedAttentionKind.kinds.includes(option);
                        return (
                            <HappierPressable
                                key={option}
                                testID={`session-lifecycle-attention-kind-${option}`}
                                accessibilityRole="button"
                                selected={isSelected}
                                onPress={() => handleSelectAttentionKind(option)}
                                style={({ pressed }) => [
                                    styles.attentionChip,
                                    isSelected ? styles.attentionChipSelected : null,
                                    pressed ? styles.attentionChipPressed : null,
                                ]}
                            >
                                <Text
                                    variant="label"
                                    emphasis={isSelected ? 'medium' : 'regular'}
                                    style={isSelected ? styles.attentionChipLabelSelected : styles.attentionChipLabel}
                                >
                                    {formatSessionAttentionKindLabel(option)}
                                </Text>
                            </HappierPressable>
                        );
                    })}
                </View>
            ) : null}
            {thresholdPreset !== null ? (
                <View style={styles.attentionRow}>
                    <HappierPressable
                        key="any"
                        testID="session-lifecycle-threshold-any"
                        accessibilityRole="button"
                        selected={selectedThreshold === null}
                        onPress={() => handleSelectThreshold(null)}
                        style={({ pressed }) => [
                            styles.attentionChip,
                            selectedThreshold === null ? styles.attentionChipSelected : null,
                            pressed ? styles.attentionChipPressed : null,
                        ]}
                    >
                        <Text
                            variant="label"
                            emphasis={selectedThreshold === null ? 'medium' : 'regular'}
                            style={selectedThreshold === null ? styles.attentionChipLabelSelected : styles.attentionChipLabel}
                        >
                            Any
                        </Text>
                    </HappierPressable>
                    {thresholdPreset.values.map((value) => {
                        const isSelected = selectedThreshold === value;
                        return (
                            <HappierPressable
                                key={String(value)}
                                testID={`session-lifecycle-threshold-${value}`}
                                accessibilityRole="button"
                                selected={isSelected}
                                onPress={() => handleSelectThreshold(value)}
                                style={({ pressed }) => [
                                    styles.attentionChip,
                                    isSelected ? styles.attentionChipSelected : null,
                                    pressed ? styles.attentionChipPressed : null,
                                ]}
                            >
                                <Text
                                    variant="label"
                                    emphasis={isSelected ? 'medium' : 'regular'}
                                    style={isSelected ? styles.attentionChipLabelSelected : styles.attentionChipLabel}
                                >
                                    {thresholdPreset.format(value)}
                                </Text>
                            </HappierPressable>
                        );
                    })}
                </View>
            ) : null}
            <AutomationEventFilterFields model={{ ...model, filterClauses }} labelledBy="host" />
        </>
    );
}
