import * as React from 'react';
import { View } from 'react-native';

import { CommitOnBlurField } from '@/components/ui/forms/CommitOnBlurField';
import { Text } from '@/components/ui/text/Text';

export type CrewEditFieldProps = Readonly<{
    testID: string;
    label: string;
    value: string;
    onCommit: (value: string) => void;
    placeholder?: string;
    multiline?: boolean;
    monospace?: boolean;
    editable?: boolean;
    autoFocus?: boolean;
}>;

/** Typing stays in the field; blur is the document editor's write boundary. */
export function CrewEditField(props: CrewEditFieldProps) {
    const { label, ...field } = props;
    return <View>
        <Text variant="label">{label}</Text>
        <CommitOnBlurField {...field} accessibilityLabel={label} presentation={props.monospace ? 'document' : 'field'} />
    </View>;
}
