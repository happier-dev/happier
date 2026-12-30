import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** One line for all of the questions: what it names is filled in at once; for the rest, somebody can turn it into answers. */
export function SayInOneGo(props: Readonly<{
    words: string;
    onWords: (words: string) => void;
    /** The first choices of these questions, so the line shows what can be said. */
    example?: string;
    /** Offered while questions are still open after what was heard. */
    onSay?: (words: string) => void;
}>) {
    const { theme } = useUnistyles();
    const said = props.words.trim();
    const { onSay } = props;
    return (
        <View style={styles.block}>
            <HappierFieldBoxHeightScope heightPx={42}>
                <FieldTextInput testID="answer-together.say" value={props.words} onChangeText={props.onWords} style={styles.field}
                    leading={<View style={styles.mark}><Icon name="microphone" size={17} color={theme.colors.text.secondary} /></View>} accessibilityLabel={t('answerTogether.say')}
                    placeholder={props.example ? t('answerTogether.sayExample', { examples: props.example }) : t('answerTogether.say')} />
            </HappierFieldBoxHeightScope>
            {said && onSay ? <View style={styles.foot}>
                <Text variant="body" style={styles.hint}>{t('answerTogether.sayHint')}</Text>
                <RoundButton testID="answer-together.say-who" size="small" display="secondary" title={t('answerTogether.sayWho')} onPress={() => onSay(said)} />
            </View> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    block: { gap: theme.space.s8, marginBottom: theme.space.s20 },
    mark: { marginRight: theme.space.s10 },
    field: { borderRadius: 11 },
    foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    hint: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
}));
