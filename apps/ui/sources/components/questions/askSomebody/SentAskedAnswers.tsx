import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { putAwaySentAskedAnswers, readSentAskedAnswers, subscribeToAskedAnswers } from './askedAnswers';

/** What went out since the Inbox was opened. Leaving the Inbox puts it away. */
export function useSentAskedAnswers(active: boolean) {
    React.useEffect(() => active ? putAwaySentAskedAnswers : undefined, [active]);
    return React.useSyncExternalStore(subscribeToAskedAnswers, readSentAskedAnswers, readSentAskedAnswers);
}

/** The rows under **Sent**: what the person said, to which question, and what becomes of it. */
export function SentAskedAnswers({ answers }: Readonly<{ answers: ReturnType<typeof readSentAskedAnswers> }>) {
    const { theme } = useUnistyles();
    return <>{answers.map(({ ref, sent }) => sent ? <View key={`${ref.messageId}:${ref.index}`} testID={`asked-request.sent.${ref.messageId}.${ref.index}`} style={styles.row}>
        <View style={styles.mark}><Icon name="check-circle" size={ICON_SIZE.md} color={theme.colors.text.secondary} /></View>
        <View style={styles.words}>
            <Text variant="body" emphasis="semiBold" numberOfLines={3}>{sent.said ?? t('askSomebody.you.couldNotSay')}</Text>
            <Text variant="body" numberOfLines={2} style={styles.quiet}>{sent.question}</Text>
            <Text variant="body" style={styles.quiet}>{sent.counts === 'waits' ? t('askSomebody.you.waits') : t(sent.counts ? 'askSomebody.you.fromYou' : 'askSomebody.you.hasIt', { name: sent.to })}</Text>
        </View>
    </View> : null)}</>;
}

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12, paddingVertical: theme.space.s12 },
    mark: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
