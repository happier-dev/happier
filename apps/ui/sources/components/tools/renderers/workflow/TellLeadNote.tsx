import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

import { useTellLeadOffer, type TellLeadOfferInput } from './useTellLeadOffer';

const styles = StyleSheet.create((theme) => ({
    offer: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: theme.space.s12,
        rowGap: theme.space.s8,
        paddingTop: theme.space.s12,
        marginTop: theme.space.s4,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.default,
    },
    note: {
        gap: theme.space.s8,
        paddingTop: theme.space.s12,
        marginTop: theme.space.s4,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border.default,
    },
    words: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
        flexGrow: 1,
        flexShrink: 1,
    },
    label: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
    // The question card's own answer field, tall enough for a sentence or two.
    field: {
        borderWidth: 1,
        borderColor: theme.colors.border.default,
        borderRadius: 8,
        paddingHorizontal: theme.space.s12,
        paddingVertical: theme.space.s10,
        ...Typography.variant('label'),
        color: theme.colors.text.primary,
        backgroundColor: theme.colors.surface.base,
        minHeight: 72,
        textAlignVertical: 'top',
    },
    failure: {
        ...Typography.variant('body'),
        color: theme.colors.state.danger.foreground,
    },
    attention: {
        ...Typography.variant('body'),
        color: theme.colors.state.attention.textForeground,
        flexShrink: 1,
    },
    actions: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        gap: theme.space.s8,
    },
}));

/**
 * After an answer that changes what a worker does: one note to its lead, written for the person and sent only by them.
 * It rests as one line under the answer; a refused note keeps its words, and the answer stands either way.
 */
export const TellLeadNote = React.memo(function TellLeadNote(props: Omit<TellLeadOfferInput, 'initialText'>) {
    const { theme } = useUnistyles();
    const offer = useTellLeadOffer({
        ...props,
        initialText: props.answer
            ? t('tools.askUserQuestion.tellLeadNote', { question: props.answer.question, answer: props.answer.answer }) : undefined,
    });
    if (!offer) return null;

    if (offer.status === 'sent') {
        return (
            <View testID="ask-user-question.tell-lead.sent" style={styles.offer} accessibilityLiveRegion="polite">
                <Icon name="check" size={16} color={theme.colors.text.secondary} />
                <Text style={styles.words}>{t('tools.askUserQuestion.tellLeadSent', { name: offer.leadName })}</Text>
            </View>
        );
    }
    if (offer.status === 'unconfirmed') {
        return (
            <View testID="ask-user-question.tell-lead.unconfirmed" style={styles.offer} accessibilityLiveRegion="polite">
                <Icon name="clock" size={16} color={theme.colors.state.attention.textForeground} />
                <Text style={styles.attention}>{t('tools.askUserQuestion.tellLeadUnconfirmed', { name: offer.leadName })}</Text>
            </View>
        );
    }
    if (!offer.opened) {
        return (
            <View testID="ask-user-question.tell-lead" style={styles.offer}>
                <Text style={styles.words}>{t('tools.askUserQuestion.tellLeadAsk', { name: offer.leadName })}</Text>
                <RoundButton testID="ask-user-question.tell-lead.open" size="small" display="secondary"
                    title={t('tools.askUserQuestion.tellLeadAction')} onPress={offer.open} />
            </View>
        );
    }
    const sending = offer.status === 'sending';
    return (
        <View testID="ask-user-question.tell-lead.note" style={styles.note}>
            <Text style={styles.label}>{t('tools.askUserQuestion.tellLeadNoteLabel')}</Text>
            <TextInput
                testID="ask-user-question.tell-lead.text"
                style={styles.field}
                value={offer.text}
                onChangeText={offer.setText}
                onTouchStart={(event) => event.stopPropagation()}
                editable={!sending}
                multiline
                accessibilityLabel={t('tools.askUserQuestion.tellLeadNoteLabel')}
            />
            {offer.status === 'failed' && offer.failureReason ? (
                <Text testID="ask-user-question.tell-lead.failed" accessibilityRole="alert" style={styles.failure}>
                    {`${offer.leadName} · ${offer.failureReason}`}
                </Text>
            ) : null}
            <View style={styles.actions}>
                <RoundButton testID="ask-user-question.tell-lead.dismiss" size="small" display="inverted"
                    title={t('tools.askUserQuestion.tellLeadNotNow')} disabled={sending} onPress={offer.dismiss} />
                <RoundButton testID="ask-user-question.tell-lead.send" size="small"
                    title={t('tools.askUserQuestion.tellLeadSend', { name: offer.leadName })}
                    disabled={!offer.text.trim()} loading={sending} onPress={() => { void offer.send(); }} />
            </View>
        </View>
    );
});
