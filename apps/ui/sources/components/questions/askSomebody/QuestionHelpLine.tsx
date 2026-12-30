import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { AdviserMark, type AdviserFace } from './AdviserMark';
import type { Consultation, ConsultationAdvice } from './askSomebodyTypes';
import { consultationFailureWithSharing } from './consultationFailureLabel';

/** What a question shows while somebody else looks at it, and what they said. */
export type QuestionHelp = Readonly<{
    id: string;
    name: string;
    person: boolean;
    state: ConsultationAdvice['status'];
    /** Whose face stands on the strip. */
    adviser?: AdviserFace;
    /** The chat behind it was opened to them. */
    mayOpen?: boolean;
    /** They may answer it themselves; the person still can too. */
    mayAnswer?: boolean;
    /** Giving it to them waits for the computer, so the person still has it. */
    goesOver?: boolean;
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
    /** Sends the message that is missing. */
    onTellAgain?: (id: string) => void;
    onUse?: (id: string, questionIndex: number) => void;
    onOpen?: (id: string) => void;
}>;

/** The strip under a question: who looks at it, what they may, with the one way back, or what they said about it. */
export function QuestionHelpLine({ help, questionIndex = 0, listed, onStop, onTryAgain, onAskAgain, onTellAgain, onUse, onOpen }: Readonly<{ help: QuestionHelp; questionIndex?: number; /** Among several questions in a window: what was said is a quiet line. */ listed?: boolean }> & QuestionHelpActions) {
    const { theme } = useUnistyles();
    const { id, name, person, state, said, adviser } = help;
    const open = onOpen && (() => onOpen(id));
    if (state === 'advised' && said) {
        return <View testID="question-help.said" accessibilityLiveRegion="polite" style={listed ? styles.saidListed : [styles.strip, styles.said]}>
            <Opens onPress={open} label={name} style={listed ? styles.markListed : styles.mark}><AdviserMark {...adviser} person={person} size={listed ? 18 : undefined} /></Opens>
            <View style={styles.words}>
                <Text selectable variant="body" style={listed ? styles.quiet : null}><Text variant="body" emphasis="semiBold" style={listed ? styles.quiet : null}>{`${name}: `}</Text>{said.text}</Text>
                {said.draft === 'offered' ? <View style={styles.row}>
                    <Text variant="meta" style={[styles.quiet, styles.words]}>{t('askSomebody.help.kept')}</Text>
                    <Way id="use" label={t('askSomebody.help.use')} onPress={onUse && (() => onUse(id, questionIndex))} />
                </View> : null}
            </View>
        </View>;
    }
    // Taken back, the question is as it was before anybody was asked.
    if (state === 'stopped') return null;
    const lost = state === 'failed' || state === 'notConfirmed';
    const waits = help.takingBack || help.goesOver;
    const looking = !help.untold && !waits && (state === 'sent' || state === 'working');
    const busy = !help.untold && !waits && (state === 'asking' || (!person && looking));
    const icon: IconName | null = help.untold || lost ? 'warning-circle' : state === 'waitingForComputer' || waits ? 'clock' : null;
    const second = lost ? consultationFailureWithSharing(help.failure, name, help.sourceSharing, state === 'failed')
        : looking ? t(help.mayAnswer ? help.mayOpen ? 'askSomebody.help.mayAnswerAndOpen' : person ? 'askSomebody.help.mayAnswer' : 'askSomebody.help.agentMayAnswer'
            : help.mayOpen ? 'askSomebody.help.mayOpen' : 'askSomebody.help.youCan') : waits ? t('askSomebody.help.youCan') : '';
    return <View testID={`question-help.${state}`} accessibilityLiveRegion="polite" style={[styles.strip, (help.untold || lost) && styles.wraps]}>
        <Opens onPress={open} label={[describe(help), second].filter(Boolean).join('. ')} style={styles.opens}>
            <View style={styles.mark}>{icon ? <Icon name={icon} size={ICON_SIZE.md} color={theme.colors.text.secondary} /> : <AdviserMark {...adviser} person={person} />}</View>
            <View style={styles.words}>
                <Text variant="body" emphasis="medium">{describe(help)}</Text>
                {second ? <Text variant="body" style={styles.quiet}>{second}</Text> : null}
            </View>
        </Opens>
        {busy ? <ActivitySpinner size="small" color={theme.colors.text.secondary} /> : null}
        {help.untold ? <Way id="tell-again" label={t('askSomebody.help.tellAgain')} onPress={onTellAgain && (() => onTellAgain(id))} /> : null}
        {lost ? <Way id="retry" label={t(state === 'failed' ? 'askSomebody.help.tryAgain' : 'askSomebody.help.checkAgain')} onPress={onTryAgain && (() => onTryAgain(id))} />
            : state === 'advised' ? <Way id="again" label={t('askSomebody.help.askAgain')} onPress={onAskAgain && (() => onAskAgain(id))} />
                : waits ? null : <Way id="stop" label={t('askSomebody.help.takeBack')} onPress={onStop && (() => onStop(id))} />}
    </View>;
}

/** The strip's words lead to where it was asked. */
function Opens(props: React.PropsWithChildren<Readonly<{
    onPress?: () => void;
    label: string;
    style: (typeof styles)['opens' | 'mark' | 'markListed'];
}>>) {
    return props.onPress ? <HappierPressable testID="question-help.open" accessibilityRole="button" accessibilityLabel={props.label}
        accessibilityHint={t('common.open')} hitReach={{ top: 0, bottom: 0 }} onPress={props.onPress} style={props.style}>{props.children}</HappierPressable>
        : <View style={props.style}>{props.children}</View>;
}

function describe({ name, person, state, goesOver, takingBack, untold }: QuestionHelp): string {
    if (untold) return t('askSomebody.help.untold', { name });
    if (goesOver) return t('askSomebody.help.goesOver', { name });
    if (takingBack) return t('askSomebody.help.takingBack', { name });
    switch (state) {
        case 'asking': return t('askSomebody.help.asking', { name });
        case 'waitingForComputer': return t('askSomebody.help.waiting', { name });
        case 'failed': return t('askSomebody.help.failed', { name });
        case 'notConfirmed': return t('askSomebody.help.notConfirmed', { name });
        case 'advised': return t('askSomebody.help.noAnswer', { name });
        case 'stopped':
        case 'sent':
        case 'working': return t(person ? 'askSomebody.help.has' : 'askSomebody.help.looking', { name });
    }
}

function Way(props: Readonly<{ id: string; label: string; onPress?: () => void }>) {
    return props.onPress ? <RoundButton testID={`question-help.${props.id}`} size="small" display="ghost" title={props.label} onPress={props.onPress} /> : null;
}

const styles = StyleSheet.create((theme) => ({
    strip: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s10, paddingLeft: theme.space.s12, paddingRight: theme.space.s10, paddingVertical: theme.space.s8,
        borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset },
    // Longer words and a second way take a line of their own on a phone.
    wraps: { flexWrap: { xs: 'wrap', md: 'nowrap' } },
    said: { alignItems: 'flex-start' },
    saidListed: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s8, marginTop: theme.space.s2 },
    opens: { flexGrow: 1, flexShrink: 1, flexBasis: { xs: 200, md: 0 }, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10 },
    mark: { width: 20, alignItems: 'center' },
    markListed: { width: 18, alignItems: 'center' },
    words: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
