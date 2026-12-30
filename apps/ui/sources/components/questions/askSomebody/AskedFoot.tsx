import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { AskedAnswerEntry } from './askedAnswers';

/** Below an asked question: what went wrong, "I can't say", and the one Send. */
export function AskedFoot(props: Readonly<{
    testID: string;
    phase: AskedAnswerEntry['phase'];
    trouble: string | null;
    sendTitle: string;
    /** The first question's Send stands out. */
    leads: boolean;
    canSend: boolean;
    canSay: boolean;
    onCannotSay: () => void;
    onSend: () => void;
}>) {
    const { testID, phase, trouble } = props;
    const closed = phase === 'sending' || phase === 'unsure' || phase === 'sent' || phase === 'gone';
    return <>
        {trouble ? <Text testID={`${testID}.trouble`} accessibilityLiveRegion="polite" variant="body" style={phase === 'failed' ? styles.failed : styles.quiet}>{trouble}</Text> : null}
        {phase === 'gone' ? null : <View style={styles.foot}>
            <View style={styles.cannot}><RoundButton testID={`${testID}.cannot-say`} size="normal" display="ghost" disabled={closed || !props.canSay} title={t('askSomebody.you.cannotSay')} onPress={props.onCannotSay} /></View>
            {phase === 'unsure' ? <RoundButton testID={`${testID}.check`} size="normal" display="secondary" title={t('askSomebody.help.checkAgain')} onPress={props.onSend} />
                : <RoundButton testID={`${testID}.send`} size="normal" display={props.leads ? 'default' : 'secondary'} loading={phase === 'sending'} disabled={closed || !props.canSend}
                    title={props.sendTitle} onPress={props.onSend} />}
        </View>}
    </>;
}

const styles = StyleSheet.create((theme) => ({
    quiet: { color: theme.colors.text.secondary },
    failed: { color: theme.colors.state.danger.textForeground },
    foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8 },
    // The quiet button's words stand on the form's edge.
    cannot: { marginLeft: -14 },
}));
