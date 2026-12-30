import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { Consultation, ConsultationAdvice } from './askSomebodyTypes';
import { consultationFailureWithSharing } from './consultationFailureLabel';

/** What a question shows while somebody else looks at it, and what they said. */
export type QuestionHelp = Readonly<{
    id: string;
    name: string;
    person: boolean;
    state: ConsultationAdvice['status'];
    /** They may answer it themselves; the person still can too. */
    mayAnswer?: boolean;
    /** Taking it back waits for the computer, so they still have it. */
    takingBack?: boolean;
    /** They may answer, but the message that tells them is missing. */
    untold?: boolean;
    /** Acknowledged shares made while asking this person. */
    sourceSharing?: Consultation['sourceSharing'];
    /** Why it couldn't be asked, in the owner's words. */
    failure?: string;
    /** The adviser’s reply and whether it yielded a draft for this question. */
    said?: Readonly<{ text: string; draft: 'filled' | 'offered' | 'none' }> | null;
}>;

export type QuestionHelpActions = Readonly<{
    onStop?: (id: string) => void;
    onTryAgain?: (id: string) => void;
    onAskAgain?: (id: string) => void;
    onUse?: (id: string, questionIndex: number) => void;
    onOpen?: (id: string) => void;
}>;

/** One quiet line under a question: who looks at it, with the one way back, or what they said about it. */
export function QuestionHelpLine({ help, questionIndex = 0, onStop, onTryAgain, onAskAgain, onUse, onOpen }: Readonly<{ help: QuestionHelp; questionIndex?: number }> & QuestionHelpActions) {
    const { theme } = useUnistyles();
    const { id, name, person, state, said } = help;
    if (state === 'advised' && said) {
        return <View testID="question-help.said" accessibilityLiveRegion="polite" style={styles.said}>
            <Text selectable variant="body"><Text variant="body" emphasis="semiBold">{`${name}: `}</Text>{said.text}</Text>
            <View style={styles.row}>
                {said.draft === 'none' ? null : <Text variant="meta" style={[styles.quiet, styles.words]}>
                    {t(said.draft === 'filled' ? 'askSomebody.help.filledIn' : 'askSomebody.help.kept')}</Text>}
                {said.draft === 'offered' ? <Link id="use" label={t('askSomebody.help.use')} onPress={onUse && (() => onUse(id, questionIndex))} /> : null}
                <Link id="open" label={t('askSomebody.help.open')} onPress={onOpen && (() => onOpen(id))} />
                <Link id="again" label={t('askSomebody.help.askAgain')} onPress={onAskAgain && (() => onAskAgain(id))} />
            </View>
        </View>;
    }
    const busy = !help.untold && (state === 'asking' || (!person && (state === 'sent' || state === 'working')));
    const icon: IconName = help.untold || state === 'failed' || state === 'notConfirmed' ? 'warning-circle' : state === 'stopped' ? 'stop' : state === 'waitingForComputer' || help.takingBack ? 'clock' : 'user-circle';
    const reason = state === 'failed' || state === 'notConfirmed'
        ? consultationFailureWithSharing(help.failure, name, help.sourceSharing, state === 'failed') : '';
    return <View testID={`question-help.${state}`} accessibilityLiveRegion="polite" style={styles.line}>
        <View style={styles.mark}>{busy ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
            : <Icon name={icon} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}</View>
        <View style={styles.words}>
            <Text variant="body">{describe(help)}</Text>
            {reason ? <Text variant="meta" style={styles.quiet}>{reason}</Text> : null}
        </View>
        {state === 'failed' || state === 'notConfirmed'
            ? <Link id="retry" label={t(state === 'failed' ? 'askSomebody.help.tryAgain' : 'askSomebody.help.checkAgain')} onPress={onTryAgain && (() => onTryAgain(id))} />
            : state === 'stopped' || state === 'advised' ? <Link id="again" label={t('askSomebody.help.askAgain')} onPress={onAskAgain && (() => onAskAgain(id))} />
                : <>
                    <Link id="open" label={t('askSomebody.help.open')} onPress={onOpen && (() => onOpen(id))} />
                    {help.takingBack ? null : <Link id="stop" label={t(person || help.mayAnswer ? 'askSomebody.help.takeBack' : 'askSomebody.help.stop')} onPress={onStop && (() => onStop(id))} />}
                </>}
    </View>;
}

function describe({ name, person, state, mayAnswer, takingBack, untold }: QuestionHelp): string {
    if (untold) return t('askSomebody.help.untold', { name });
    if (takingBack) return t('askSomebody.help.takingBack', { name });
    switch (state) {
        case 'asking': return t('askSomebody.help.asking', { name });
        case 'waitingForComputer': return t('askSomebody.help.waiting', { name });
        case 'stopped': return t('askSomebody.help.stopped', { name });
        case 'failed': return t('askSomebody.help.failed', { name });
        case 'notConfirmed': return t('askSomebody.help.notConfirmed', { name });
        case 'advised': return t('askSomebody.help.noAnswer', { name });
        case 'sent':
        case 'working': return person ? t(mayAnswer ? 'askSomebody.help.hasMayAnswer' : 'askSomebody.help.has', { name })
            : t(mayAnswer ? 'askSomebody.help.lookingMayAnswer' : 'askSomebody.help.looking', { name });
    }
}

function Link(props: Readonly<{ id: string; label: string; onPress?: () => void }>) {
    return props.onPress ? <View style={styles.link}><TextLinkButton testID={`question-help.${props.id}`} size="meta" tone="strong" label={props.label} onPress={props.onPress} /></View> : null;
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s10,
        borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    said: { gap: theme.space.s6, paddingHorizontal: theme.space.s12, paddingVertical: theme.space.s10,
        borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', columnGap: theme.space.s14, rowGap: theme.space.s4 },
    mark: { width: ICON_SIZE.md, alignItems: 'center' },
    link: { justifyContent: 'center' },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
