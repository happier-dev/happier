import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { WorkSection, WorkSectionBlock } from '@/components/sessions/work/WorkSection';
import { Text } from '@/components/ui/text/Text';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessions/sessionUtils';

import { answersOutside as readAnswersOutside } from './channelAnswerModel';
import { useAnswersAskFirst } from './useAnswersAskFirst';

/** A Bot that answers people outside: whether it asks before an answer goes out, and who decides the exceptions. */
export function BotAnswersSection(props: Readonly<{ session: Session; serverId: string }>) {
    const answersOutside = React.useMemo(() => readAnswersOutside(readSessionOwnerMetadataView(props.session)), [props.session]);
    return answersOutside ? <HowItAnswers {...props} /> : null;
}

function HowItAnswers(props: Readonly<{ session: Session; serverId: string }>) {
    const target = React.useMemo(() => ({ serverId: props.serverId, sessionId: props.session.id }), [props.serverId, props.session.id]);
    const askFirst = useAnswersAskFirst(target, 'session-work-how-it-works.ask-first');
    return <BotAnswersContent {...askFirst} name={getSessionName(props.session, props.serverId)} />;
}

export function BotAnswersContent({ allowed, said, button, name }: Readonly<ReturnType<typeof useAnswersAskFirst> & { name: string }>) {
    return (
        <WorkSection testID="session-work-how-it-works" anatomy="page" title={t('channelAnswer.howItWorks')} count="" icon="info"
            summary={t(allowed ? 'channelAnswer.summaryExcept' : 'channelAnswer.summaryAsks')} nativeID="how-it-works" setupDefaultExpanded>
            <WorkSectionBlock>
                <View style={styles.line}>
                    <Text testID="session-work-how-it-works.asks" variant="body" style={styles.words}>
                        {allowed ? t('channelAnswer.asksExcept', { name }) : t('channelAnswer.asksAll')}
                    </Text>
                    {button}
                </View>
                {said ? <Text testID="session-work-how-it-works.said" variant="body" accessibilityLiveRegion="polite" style={styles.said}>{said}</Text> : null}
            </WorkSectionBlock>
        </WorkSection>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    words: { color: theme.colors.text.secondary, flexShrink: 1, flexGrow: 1, flexBasis: 220 },
    said: { color: theme.colors.text.secondary, marginTop: theme.space.s4 },
}));
