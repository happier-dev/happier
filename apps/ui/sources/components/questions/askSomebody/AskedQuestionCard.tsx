import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';

import { AskUserQuestionChoices, type QuestionOwnRow } from '@/components/tools/renderers/workflow/AskUserQuestionChoices';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';

/** One question to answer where it stands: where it comes from, its choices, and a line for words of one's own. */
export function AskedQuestionCard(props: React.PropsWithChildren<Readonly<{
    testID: string;
    messageId: string;
    index: number;
    from?: string;
    question: string;
    description?: string;
    choices: readonly Readonly<{ label: string; description: string }>[];
    ownRow?: QuestionOwnRow | null;
    multiSelect: boolean;
    selected: ReadonlySet<number>;
    closed: boolean;
    onToggle: (index: number) => void;
    /** False leaves the key to the control. */
    onSubmit: () => boolean;
    /** Absent where only a choice is taken. */
    words?: Readonly<{ value: string; label: string; placeholder: string; onChange: (text: string) => void }>;
}>>) {
    const { testID, question, choices, closed, words } = props;
    return <View testID={testID} style={styles.question}>
        <View>
            {props.from ? <Text variant="body" style={styles.quiet}>{props.from}</Text> : null}
            <Text role="heading" aria-level={3} variant="heading">{question}</Text>
            {props.description ? <Text variant="body" style={styles.quiet}>{props.description}</Text> : null}
        </View>
        {choices.length > 0 ? <AskUserQuestionChoices paired questionIndex={props.index} questionLabel={question} choices={choices} ownRow={props.ownRow} multiSelect={props.multiSelect}
            selected={props.selected} recommendedIndex={null} canInteract={!closed} messageId={props.messageId}
            onToggle={props.onToggle} onSubmitKey={props.onSubmit} /> : null}
        {words ? <HappierFieldBoxHeightScope heightPx={42}><FieldTextInput testID={`${testID}.words`} value={words.value} editable={!closed} accessibilityLabel={words.label}
            placeholder={words.placeholder} onChangeText={words.onChange} onSubmitEditing={() => { props.onSubmit(); }} /></HappierFieldBoxHeightScope> : null}
        {props.children}
    </View>;
}

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    question: { gap: theme.space.s10, paddingTop: 14, paddingBottom: theme.space.s10, borderTopWidth: 1, borderTopColor: theme.colors.border.default },
}));
