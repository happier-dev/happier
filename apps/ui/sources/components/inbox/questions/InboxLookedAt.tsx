import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AdviserMark, readAdviserFace } from '@/components/questions/askSomebody/AdviserMark';
import { projectConsultation, readConsultationRecord, subscribeToConsultations } from '@/components/questions/askSomebody/consultationState';
import { useConsultationAdvice } from '@/components/questions/askSomebody/useConsultationAdvice';
import { readAdvisedAnswers } from '@/components/questions/askSomebody/useQuestionHelp';
import { normalizeAskUserQuestionInput } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import { questionSet } from '@/components/tools/renderers/workflow/questionSet';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { joinList } from '@/utils/text/joinList';

import { answerQuestions } from './AnswerQuestionsAction';
import { questionSetOccurrence } from './askAboutQuestions';
import { filterInboxQuestionsToFirstHome, type InboxQuestion } from './inboxQuestions';
import { useSetConsultationIds } from './answerTogether/SetAdvice';

const MARK_PX = 22;

type Looked = Readonly<{ name: string; face: React.ReactElement; keys: readonly string[] }>;
type Report = (id: string, looked: Looked | null) => void;

/** Questions on their way or already sent wait for nobody any more. */
const readGone = () => questionSet.readState().entries.filter(entry => entry.sending || entry.outcome !== null).map(entry => entry.key).join('\n');

/** Once others have looked at several questions: check what they said and send those answers together. */
export const InboxLookedAt = React.memo(function InboxLookedAt(props: Readonly<{ questions: readonly InboxQuestion[]; results: 'inbox' | 'here' }>) {
    const gone = React.useSyncExternalStore(questionSet.subscribe, readGone, readGone);
    const questions = React.useMemo(() => {
        const left = new Set(gone.split('\n'));
        return filterInboxQuestionsToFirstHome(props.questions).filter(({ member }) => !left.has(member.key));
    }, [gone, props.questions]);
    const serverId = questions[0]?.member.address.serverId;
    const scope = serverId ? readCurrentServerCredentialAccountScopeLifetime(serverId)?.scope ?? null : null;
    const ids = useSetConsultationIds(scope, React.useMemo(() => questions.map(({ member }) => ({ member, outcome: null })), [questions]));
    const [looked, setLooked] = React.useState<ReadonlyMap<string, Looked>>(() => new Map());
    const report = React.useCallback<Report>((id, next) => setLooked(current => {
        const map = new Map(current);
        if (next) map.set(id, next);
        else map.delete(id);
        return map;
    }), []);
    const said = ids.flatMap(id => looked.get(id) ?? []);
    const keys = new Set(said.flatMap(entry => entry.keys));
    const ready = questions.filter(({ member }) => keys.has(member.key));
    const phone = useDeviceType() === 'phone';
    // A phone's line goes from edge to edge; beside a sidebar it keeps to the rows' column.
    const Column = phone ? React.Fragment : LookedAtColumn;
    const advisers = [...new Map(said.map(entry => [entry.name, entry])).values()];
    return <>
        {scope ? ids.map(id => <LookedAtBy key={id} id={id} scope={scope} questions={questions} report={report} />) : null}
        {ready.length > 1 ? <Column><View testID="inbox.looked-at" accessibilityLiveRegion="polite" style={styles.line}>
            <View style={styles.words}>
                {advisers.map(entry => <React.Fragment key={entry.name}>{entry.face}</React.Fragment>)}
                <View style={styles.text}>
                    <Text variant="label" emphasis="semiBold">{t('answerTogether.lookedAt', { names: joinList(advisers.map(entry => entry.name)), count: ready.length, many: advisers.length > 1 })}</Text>
                    <Text variant="body" style={styles.quiet}>{t('answerTogether.lookedAtHint')}</Text>
                </View>
            </View>
            <RoundButton testID="inbox.looked-at.check" size={phone ? 'normal' : 'small'} title={t('answerTogether.checkAndSend')}
                onPress={() => answerQuestions(ready, { view: 'check', results: props.results })} />
        </View></Column> : null}
    </>;
});

function LookedAtColumn(props: React.PropsWithChildren) {
    return <ItemGroup surface="none" header="none" style={styles.column}>{props.children}</ItemGroup>;
}

function LookedAtBy({ id, scope, questions, report }: Readonly<{ id: string; scope: ServerAccountScope; questions: readonly InboxQuestion[]; report: Report }>) {
    const read = React.useCallback(() => readConsultationRecord(scope, id), [scope, id]);
    const subscribe = React.useCallback((listener: () => void) => subscribeToConsultations(scope, listener), [scope]);
    const record = React.useSyncExternalStore(subscribe, read, read);
    const consultation = React.useMemo(() => record ? projectConsultation(record, null, false) : null, [record]);
    const advice = useConsultationAdvice(consultation);
    const keys = record && advice.status === 'advised' ? questions.filter(({ member }) =>
        readAdvisedAnswers(record, questionSetOccurrence(scope, member), normalizeAskUserQuestionInput(member.request.arguments)?.questions ?? [], advice)
            .some(reply => reply?.suggestion)).map(({ member }) => member.key).join('\n') : '';
    React.useEffect(() => {
        if (!keys || !consultation) return;
        report(id, { name: consultation.adviser.name, keys: keys.split('\n'),
            face: <AdviserMark {...readAdviserFace(consultation)} person={consultation.adviser.kind === 'person'} size={MARK_PX} /> });
        return () => report(id, null);
    }, [consultation, id, keys, report]);
    return null;
}

const styles = StyleSheet.create((theme) => ({
    column: { paddingTop: theme.space.s20 },
    line: { flexDirection: { xs: 'column', md: 'row' }, alignItems: { xs: 'stretch', md: 'center' }, gap: theme.space.s12, marginTop: { xs: theme.space.s12, md: 0 }, paddingHorizontal: { xs: theme.space.s20, md: theme.space.s16 }, paddingVertical: theme.space.s12,
        borderRadius: { xs: 0, md: 14 }, backgroundColor: theme.colors.surface.inset },
    words: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, flexGrow: { xs: 0, md: 1 }, flexShrink: 1, minWidth: 0 },
    text: { flex: 1, minWidth: 0 },
    quiet: { color: theme.colors.text.secondary },
}));
