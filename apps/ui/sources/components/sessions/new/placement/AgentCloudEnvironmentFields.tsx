import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';
import {
    matchesCloudFieldPattern,
    readCloudEnvironmentFields,
    type TranslateCloudLabel,
} from '@/agents/registry/agentCloudDeclarationPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

export function AgentCloudEnvironmentFields({ environment, savedId, object, onSelection, translate }: Readonly<{
    environment: AgentUiCloudDeclarationV1['environment'];
    savedId: string;
    object?: Readonly<Record<string, string>>;
    onSelection: (selection: Record<string, string | Record<string, string>> | undefined) => void;
    translate: TranslateCloudLabel;
}>) {
    const selection = environment.selection;
    const choices = selection.kind === 'savedId' ? selection.choices : undefined;
    const [choiceId, setChoiceId] = React.useState(() =>
        choices?.find(choice => savedId.startsWith(choice.id + ':'))?.id ?? choices?.[0]?.id,
    );
    const [values, setValues] = React.useState(() => readCloudEnvironmentFields(environment, savedId, object));
    const choice = choices?.find(option => option.id === choiceId);
    const changeField = (key: string, value: string) => {
        const next = { ...values, [key]: value };
        setValues(next);
        const normalized = Object.fromEntries(environment.fields.map(field => [field.key, next[field.key]?.trim() ?? '']));
        if (!environment.fields.every(field => normalized[field.key]
            && (!field.pattern || matchesCloudFieldPattern(normalized[field.key], field.pattern)))) {
            onSelection(undefined);
            return;
        }
        if (selection.kind === 'object') {
            onSelection({ [selection.key]: normalized });
            return;
        }
        const id = environment.fields.map(field => normalized[field.key]).join(selection.separator ?? '');
        onSelection({ savedEnvironmentId: choice ? choice.id + ':' + id : id });
    };
    return (
        <View style={styles.section}>
            {choices && choiceId ? (
                <SegmentedTabBar
                    tabs={choices.map(option => ({ id: option.id, label: translate(option.labelKey) }))}
                    activeTabId={choiceId} role="radiogroup"
                    testIDPrefix={selection.kind === 'savedId' ? selection.choiceTestIdPrefix : undefined}
                    onSelectTab={id => {
                        if (id === choiceId) return;
                        setChoiceId(id);
                        setValues({});
                        onSelection(undefined);
                    }}
                />
            ) : null}
            {environment.fields.map(field => {
                const label = translate(choice?.fieldLabelKey ?? field.labelKey);
                return <React.Fragment key={field.key}>
                    <Text variant="label" style={styles.label}>{label}</Text>
                    <FieldTextInput testID={field.testId} accessibilityLabel={label} placeholder={field.placeholder}
                        value={values[field.key] ?? ''} autoCapitalize="none" autoCorrect={false} monospace
                        onChangeText={value => changeField(field.key, value)} />
                </React.Fragment>;
            })}
            {environment.helpKey ? <Text variant="meta" style={styles.copy}>{translate(environment.helpKey)}</Text> : null}
            {environment.helpLink ? <RoundButton size="small" display="inverted" title={translate(environment.helpLink.labelKey)}
                onPress={() => { if (environment.helpLink) void requestOpenExternalUrl(environment.helpLink.url); }} /> : null}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    label: { color: theme.colors.text.primary },
    copy: { color: theme.colors.text.secondary },
    section: { paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s8, gap: theme.space.s8 },
}));
