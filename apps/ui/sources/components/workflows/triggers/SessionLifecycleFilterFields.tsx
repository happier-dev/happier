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
    setSessionAttentionKindFilter,
    type SessionAttentionFilterOption,
    type SessionLifecycleWhen,
} from './sessionTriggerForm';

const ATTENTION_KIND_LABELS: Readonly<Record<SessionAttentionFilterOption, string>> = {
    any: 'Any',
    decision: 'Asks a question',
    approval: 'Requests permission',
    blocked: 'Is blocked',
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
    const model = useAutomationEventFilterDraft({ payloadSchema: AUTOMATION_SESSION_LIFECYCLE_FILTER_PAYLOAD_SCHEMA_V1,
        initialFilter: props.when.filter, onEdit });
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
        reportedFilter.current = { value: model.filter.valid ? model.filter.value ?? undefined : undefined,
            invalid: model.filter.valid ? undefined : true };
        props.onChange({ ...when, ...(model.filter.valid
            ? model.filter.value === null ? {} : { filter: model.filter.value }
            : { filterInvalid: true }) });
    }, [model.filter, props.when, props.onChange]);

    const selectedAttentionKind = props.when.kind === 'needsYou'
        ? readSessionAttentionKindFilter(props.when.filter)
        : null;
    const attentionOptions = props.when.kind === 'needsYou' ? readSessionAttentionFilterOptions() : null;

    const handleSelectAttentionKind = React.useCallback((option: SessionAttentionFilterOption) => {
        const nextFilter = setSessionAttentionKindFilter(props.when.filter, option);
        const { filter: _filter, filterInvalid: _invalid, ...when } = props.when;
        reportedFilter.current = { value: nextFilter, invalid: undefined };
        model.setFilterClauses(readPluginEventAutomationFilterClauses(nextFilter ?? null));
        props.onChange({ ...when, ...(nextFilter === undefined ? {} : { filter: nextFilter }) });
    }, [model.setFilterClauses, props.onChange, props.when]);

    // Its host draws "Only when" on the When card's label track; the add and clauses take the value column.
    return (
        <>
            {attentionOptions !== null ? (
                <View style={styles.attentionRow}>
                    {attentionOptions.map((option) => {
                        const isSelected = selectedAttentionKind === option;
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
                                    {ATTENTION_KIND_LABELS[option]}
                                </Text>
                            </HappierPressable>
                        );
                    })}
                </View>
            ) : null}
            <AutomationEventFilterFields model={model} labelledBy="host" />
        </>
    );
}
