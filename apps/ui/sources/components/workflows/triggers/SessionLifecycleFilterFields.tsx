import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet } from 'react-native-unistyles';
import type { AutomationEventFilterV1 } from '@happier-dev/protocol/automations/automationEventFilterV1';
import { AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1 } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { AutomationEventFilterFields } from '@/components/automations/editor/AutomationEventFilterFields';
import { useAutomationEventFilterDraft } from '@/components/automations/editor/useAutomationEventFilterDraft';
import {
    readPluginEventAutomationFilterClauses,
    readPluginEventAutomationFilterDraft,
    type PluginEventAutomationFilterClauseDraft,
} from '@/components/automations/editor/pluginEventAutomationFilterBuilder';
import { Text } from '@/components/ui/text/Text';
import {
    isSessionLifecycleFilterComplete,
    isSessionNumericThresholdClause,
    readSessionLifecycleFilterOptions,
    readSessionAttentionFilterOptions,
    readSessionAttentionKindFilter,
    readSessionNumericThresholdFilter,
    setSessionAttentionKindFilter,
    setSessionNumericThresholdFilter,
    type SessionAttentionFilterOption,
    type SessionLifecycleWhen,
    type SessionNumericThresholdField,
} from './sessionTriggerForm';

import { formatSessionAttentionKindLabel, formatSessionLevel, SESSION_LEVEL_FIELDS, SESSION_ATTENTION_KIND_FILTER_POINTER } from './formatTriggerSummary';

const IDLE_MINUTES_FILTER_POINTER = '/idleMinutes';

type ThresholdPreset = Readonly<{
    field: SessionNumericThresholdField;
    values: readonly number[];
}>;

const THRESHOLD_PRESETS_BY_KIND: Readonly<Partial<Record<SessionLifecycleWhen['kind'], ThresholdPreset>>> = {
    contextNearLimit: {
        field: SESSION_LEVEL_FIELDS.contextNearLimit,
        values: [60, 75, 80, 90],
    },
    costThresholdReached: {
        field: SESSION_LEVEL_FIELDS.costThresholdReached,
        values: [1, 5, 10, 25],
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
        borderColor: theme.colors.text.primary,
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
    const selectableFieldPointers = React.useMemo(() => readSessionLifecycleFilterOptions(props.when),
        [props.when.kind, props.when.events]);
    const model = useAutomationEventFilterDraft({
        selectableFieldPointers,
        payloadSchema: AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1,
        initialFilter: props.when.filter,
        initialClauses: props.when.filterDraft,
        reservedField: props.when.kind === 'needsYou' ? SESSION_ATTENTION_KIND_FILTER_POINTER
            // The Home sends this Event once, at its fixed moment: a longer waiting time would never match.
            : props.when.kind === 'sessionIdle' ? IDLE_MINUTES_FILTER_POINTER : undefined,
        onEdit,
    });
    const thresholdPreset = THRESHOLD_PRESETS_BY_KIND[props.when.kind] ?? null;
    const editsAttention = props.when.kind === 'needsYou';
    const isChipClause = React.useCallback((clause: Pick<PluginEventAutomationFilterClauseDraft, 'field' | 'op'>) => (
        editsAttention ? clause.field === SESSION_ATTENTION_KIND_FILTER_POINTER
            : thresholdPreset !== null && isSessionNumericThresholdClause(clause, thresholdPreset.field)
    ), [editsAttention, thresholdPreset]);
    const reportedFilter = React.useRef({ value: props.when.filter, draft: props.when.filterDraft });
    // Undo and restored Sentence snapshots replace the editable clauses. Our own published edit
    // already has those clauses, so it must preserve the person's operand text and focus.
    React.useEffect(() => {
        const { filter, filterDraft } = props.when;
        if (filter === reportedFilter.current.value && filterDraft === reportedFilter.current.draft) return;
        reportedFilter.current = { value: filter, draft: filterDraft };
        model.setFilterClauses(filterDraft ?? readPluginEventAutomationFilterClauses(filter ?? null));
    }, [props.when.filter, props.when.filterDraft, model.setFilterClauses]);
    React.useEffect(() => {
        if (!edited.current) return;
        edited.current = false;
        const { filter: _filter, filterInvalid: _invalid, filterDraft: _draft, ...when } = props.when;
        let filter = model.filter.value ?? undefined;
        if (!model.filter.valid && (editsAttention || thresholdPreset !== null)) {
            // Keep the chip selection visible while the complete draft still blocks saving.
            const chipDraft = readPluginEventAutomationFilterDraft(model.filterClauses.filter(isChipClause),
                () => editsAttention ? 'string' : 'number');
            if (chipDraft.valid) filter = chipDraft.filter ?? undefined;
        }
        const filterDraft = model.filter.valid ? undefined : model.filterClauses;
        reportedFilter.current = { value: filter, draft: filterDraft };
        props.onChange({ ...when, ...(filter === undefined ? {} : { filter }),
            ...(filterDraft === undefined ? {} : { filterInvalid: true, filterDraft }) });
    }, [model.filter, model.filterClauses, props.when, props.onChange, editsAttention, thresholdPreset, isChipClause]);

    const selectedAttentionKind = props.when.kind === 'needsYou'
        ? readSessionAttentionKindFilter(props.when.filter)
        : null;
    // Custom attention expressions have no chip representation and keep their original clause editor.
    const filterClauses = selectedAttentionKind?.kind === 'kinds'
        ? model.filterClauses.filter(clause => clause.field !== SESSION_ATTENTION_KIND_FILTER_POINTER)
        : model.filterClauses;
    const attentionOptions = props.when.kind === 'needsYou' ? readSessionAttentionFilterOptions() : null;
    const selectedThreshold = thresholdPreset !== null
        ? readSessionNumericThresholdFilter(props.when.filter, thresholdPreset.field)
        : null;

    const applyChip = React.useCallback((nextFilter: AutomationEventFilterV1 | undefined) => {
        const next = readPluginEventAutomationFilterClauses(nextFilter ?? null).find(isChipClause);
        model.setFilterClauses(current => {
            const remaining = current.filter(clause => !isChipClause(clause));
            if (!next) return remaining;
            const id = current.find(isChipClause)?.id ?? `chip-${next.field}`;
            return [{ ...next, id }, ...remaining];
        });
        onEdit();
    }, [isChipClause, model.setFilterClauses, onEdit]);

    const handleSelectAttentionKind = React.useCallback((option: SessionAttentionFilterOption) => {
        applyChip(setSessionAttentionKindFilter(props.when.filter, option));
    }, [applyChip, props.when.filter]);

    const handleSelectThreshold = React.useCallback((threshold: number) => {
        if (thresholdPreset === null) return;
        applyChip(setSessionNumericThresholdFilter(undefined, thresholdPreset.field, threshold));
    }, [applyChip, thresholdPreset]);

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
                                    {formatSessionLevel(thresholdPreset.field, value)}
                                </Text>
                            </HappierPressable>
                        );
                    })}
                </View>
            ) : null}
            <AutomationEventFilterFields model={{ ...model, filterClauses, filterValid: model.filterValid
                && isSessionLifecycleFilterComplete({ ...props.when, filter: model.filter.value ?? undefined }) }} labelledBy="host" />
        </>
    );
}
