import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** One answer to all of the questions, in the person's own words; somebody they choose turns it into one for each. */
export function SayInOneGo({ onSay }: Readonly<{ onSay: (words: string) => void }>) {
    const [words, setWords] = React.useState('');
    const said = words.trim();
    return (
        <View style={styles.block}>
            <Text variant="body" emphasis="semiBold">{t('answerTogether.say')}</Text>
            <FieldTextInput testID="answer-together.say" value={words} onChangeText={setWords} multiline minLines={1} growWithText
                accessibilityLabel={t('answerTogether.say')} accessibilityHint={t('answerTogether.sayHint')} placeholder={t('answerTogether.sayPlaceholder')} />
            <View style={styles.foot}>
                <Text variant="meta" style={styles.hint}>{t('answerTogether.sayHint')}</Text>
                {said ? <RoundButton testID="answer-together.say-who" size="small" display="secondary" title={t('answerTogether.sayWho')} onPress={() => onSay(said)} /> : null}
            </View>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    block: { gap: theme.space.s8, padding: theme.space.s12, marginBottom: theme.space.s16, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    hint: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
}));
