import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
    formatProviderReasoningEffortLevelLabel,
    PROVIDER_REASONING_EFFORT_LEVELS_V1,
    type ProviderReasoningEffortLevelV1,
} from '@happier-dev/protocol/providers/catalog/reasoningEffort';

import { SelectionListFilterChip } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

/** The tiers in the Protocol's own order, so a declaration reads the same wherever it is edited. */
export function toggleProviderReasoningEffortLevel(
    levels: readonly ProviderReasoningEffortLevelV1[],
    level: ProviderReasoningEffortLevelV1,
): ProviderReasoningEffortLevelV1[] {
    const next = new Set(levels);
    if (!next.delete(level)) next.add(level);
    return PROVIDER_REASONING_EFFORT_LEVELS_V1.filter(candidate => next.has(candidate));
}

/** One on/off chip per tier the Protocol defines; none on means the model declares no tiers. */
export function ProviderReasoningEffortChips(props: Readonly<{
    levels: readonly ProviderReasoningEffortLevelV1[];
    onChange: (levels: ProviderReasoningEffortLevelV1[]) => void;
    disabled?: boolean;
    testID: string;
}>): React.ReactElement {
    return (
        <View
            role="group"
            accessibilityLabel={t('settingsProviders.models.reasoningEffort')}
            style={styles.chips}
        >
            {PROVIDER_REASONING_EFFORT_LEVELS_V1.map(level => (
                <SelectionListFilterChip
                    key={level}
                    filter={{
                        id: level,
                        testID: `${props.testID}.${level}`,
                        label: t('settingsProviders.models.reasoningEffort'),
                        valueLabel: formatProviderReasoningEffortLevelLabel(level),
                        selected: props.levels.includes(level),
                        disabled: props.disabled,
                        onToggle: () => props.onChange(toggleProviderReasoningEffortLevel(props.levels, level)),
                    }}
                />
            ))}
        </View>
    );
}

/**
 * One field of the manual-model editor: its name, what it does, then its control. Every field in that form
 * (reasoning effort, context window) takes this anatomy so the form reads as one column of equal fields.
 */
export function ProviderModelEditorField(props: Readonly<{
    label: string;
    description: string;
    /** Lets the field's control name itself by this label (`accessibilityLabelledBy`). */
    labelNativeID?: string;
    children: React.ReactNode;
}>): React.ReactElement {
    return (
        <View style={styles.field}>
            <Text nativeID={props.labelNativeID} style={styles.label}>{props.label}</Text>
            <Text style={styles.description}>{props.description}</Text>
            {props.children}
        </View>
    );
}

/** The optional "Reasoning effort" choice of a manual-model form: its name, what it does, the tiers. */
export function ProviderReasoningEffortField(props: Readonly<{
    levels: readonly ProviderReasoningEffortLevelV1[];
    onChange: (levels: ProviderReasoningEffortLevelV1[]) => void;
    disabled?: boolean;
    testID: string;
    /** Editing one model names it ("Choose the levels kimi-k2 supports."); adding several keeps the general line. */
    description?: string;
}>): React.ReactElement {
    const { description, ...chips } = props;
    return (
        <ProviderModelEditorField
            label={t('settingsProviders.models.reasoningEffort')}
            description={description ?? t('settingsProviders.models.reasoningEffortDescription')}
        >
            <ProviderReasoningEffortChips {...chips} />
        </ProviderModelEditorField>
    );
}

const styles = StyleSheet.create((theme) => ({
    field: {
        gap: theme.space.s4,
    },
    label: {
        ...Typography.variant('body', 'medium'),
        color: theme.colors.text.primary,
    },
    description: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        marginBottom: theme.space.s8,
    },
    chips: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: theme.space.s8,
        alignItems: 'center',
    },
}));
