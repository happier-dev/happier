import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

const styles = StyleSheet.create((theme) => ({
    value: { ...Typography.variant('label'), color: theme.colors.text.primary, flexShrink: 1 },
    mono: { ...Typography.mono() },
}));

/**
 * The space above and below a value that is only words, where a control would stand: a form row whose label is level
 * with a control's first line sets it, so the value is level with that label. Zero where the value stands under its label.
 */
export const FieldValueInsetContext = React.createContext(0);

/** A field's value where it can only be read: words beside the field's name, never a control that looks usable. */
export function FieldValueText(props: Readonly<{
    testID?: string;
    /** A path or a command. */
    mono?: boolean;
    children: React.ReactNode;
}>): React.ReactElement {
    const paddingVertical = React.useContext(FieldValueInsetContext);
    return <Text testID={props.testID} style={[styles.value, props.mono === true ? styles.mono : null, { paddingVertical }]}>{props.children}</Text>;
}
