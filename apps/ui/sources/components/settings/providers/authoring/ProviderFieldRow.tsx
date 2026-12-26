import * as React from 'react';
import type { TextInputProps } from 'react-native';

import { StyleSheet } from 'react-native-unistyles';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

/** The quiet "Optional" beside a row title when the field may stay empty. */
export function ProviderOptionalTag(): React.ReactElement {
    return <Text style={styles.optional}>{t('common.optional')}</Text>;
}

/**
 * A provider form field as a page row: the label (and what it is for) on the left, the field on the
 * right, beneath the label on narrow widths. Multi-line fields, and the mono values (a base URL, a path)
 * that a right-hand field would cut, always sit beneath it at the column's width (lab PA1's key field).
 */
export const ProviderFieldRow = React.memo(React.forwardRef<React.ComponentRef<typeof FieldTextInput>, Readonly<{
    testID?: string;
    title: string;
    description?: string;
    /** Said beside the label when the field may stay empty. */
    optional?: boolean;
    value: string;
    onChangeText: (value: string) => void;
    /** Commit points for a field that saves on its own (no form Save): leaving it, or Enter. */
    onBlur?: () => void;
    onSubmitEditing?: () => void;
    placeholder?: string;
    error?: string | null;
    multiline?: boolean;
    stacked?: boolean;
    monospace?: boolean;
    editable?: boolean;
    autoCapitalize?: TextInputProps['autoCapitalize'];
    keyboardType?: TextInputProps['keyboardType'];
}>>(function ProviderFieldRow(props, ref) {
    return (
        <Item
            title={props.title}
            titleAccessory={props.optional ? <ProviderOptionalTag /> : undefined}
            subtitle={props.description}
            subtitleLines={0}
            accessoryLayout={props.stacked || props.multiline || props.monospace ? 'stacked' : 'adaptive'}
            showChevron={false}
            rightElement={(
                <FieldTextInput
                    ref={ref}
                    testID={props.testID}
                    value={props.value}
                    onChangeText={props.onChangeText}
                    onBlur={props.onBlur}
                    onSubmitEditing={props.onSubmitEditing}
                    accessibilityLabel={props.title}
                    placeholder={props.placeholder}
                    error={props.error}
                    multiline={props.multiline}
                    monospace={props.monospace}
                    editable={props.editable}
                    autoCapitalize={props.autoCapitalize}
                    keyboardType={props.keyboardType}
                />
            )}
        />
    );
}));

const styles = StyleSheet.create((theme) => ({
    optional: {
        ...Typography.default('regular'),
        color: theme.colors.text.tertiary,
    },
}));
