import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from './Text';

/**
 * What a choice sends or changes, one fact per line: the label at the start, the value at the end in figures.
 * `values="beside"` is for words the person reads as a form (To, Subject): they start in one column next to the labels.
 */
export function FactRows(props: Readonly<{
    facts: readonly Readonly<{ label: string; value: string }>[];
    values?: 'end' | 'beside';
    style?: StyleProp<ViewStyle>;
    testID?: string;
}>) {
    const beside = props.values === 'beside';
    return (
        <View testID={props.testID} style={[styles.facts, props.style]}>
            {props.facts.map((fact, index) => (
                <View key={index} style={styles.fact}>
                    <Text variant="body" style={[styles.label, beside ? styles.labelBeside : null]}>{fact.label}</Text>
                    <Text variant="body" emphasis={beside ? undefined : 'semiBold'} style={[styles.value, beside ? styles.valueBeside : null]}>{fact.value}</Text>
                </View>
            ))}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    facts: { gap: theme.space.s4 },
    fact: { flexDirection: 'row', justifyContent: 'space-between', gap: theme.space.s12 },
    label: { color: theme.colors.text.secondary, flexShrink: 1 },
    value: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'], textAlign: 'right', flexShrink: 1 },
    labelBeside: { width: '30%', flexShrink: 0 },
    valueBeside: { flexGrow: 1, flexBasis: 0, textAlign: 'left' },
}));
