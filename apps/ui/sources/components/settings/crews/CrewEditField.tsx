import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { CommitOnBlurField } from '@/components/ui/forms/CommitOnBlurField';
import type { RegisterCommitOnBlurDraft } from '@/components/ui/forms/useCommitOnBlurDraft';
import { Text } from '@/components/ui/text/Text';

export type CrewEditFieldProps = Readonly<{
    testID: string;
    label: string;
    value: string;
    /** The page's fields save when focus leaves them; a dialog reads each keystroke instead. */
    onCommit?: (value: string, startedFrom: string) => void | Promise<boolean>;
    onDraftChange?: (value: string) => void;
    placeholder?: string;
    multiline?: boolean;
    monospace?: boolean;
    editable?: boolean;
    offline?: boolean;
    registerDraft?: RegisterCommitOnBlurDraft;
    autoFocus?: boolean;
}>;

const ignore = () => {};

/** Typing stays in the field; blur is the document editor's write boundary. */
export function CrewEditField(props: CrewEditFieldProps) {
    const { label, onCommit = ignore, ...field } = props;
    // Someone who can't change it reads it; a field nobody filled in has nothing to read.
    if (props.editable === false) return props.value ? <View testID={props.testID}>
        <Text variant="label">{label}</Text>
        <Text variant="body">{props.value}</Text>
    </View> : null;
    return <View style={styles.field}>
        <Text variant="label">{label}</Text>
        <CommitOnBlurField {...field} editable={!props.offline} onCommit={onCommit} accessibilityLabel={label} presentation="field" growWithText={props.multiline} />
    </View>;
}

const styles = StyleSheet.create(theme => ({ field: { gap: theme.space.s4 } }));
