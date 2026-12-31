import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { MorningDigestV1 } from '@happier-dev/protocol/workflows/builtins/morningDigestProjection';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { OnlyYou } from '@/components/workflows/repeat/RepeatResultView';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatMoment } from '@/utils/datetime/formatMoment';
import { joinList } from '@/utils/text/joinList';
import { listMorningBriefGaps, listMorningBriefNews, listQuietLeads, readMorningBriefDecisionOccurrence } from './morningBrief';
import { pendingRequestOccurrenceKey } from '@happier-dev/session-core/pending';
import { LeftOutCard, NeedsYouRow, NewsRow } from './MorningBriefRows';

type BriefProps = Readonly<{ testID: string; brief: MorningDigestV1; serverId: string; now: number }>;

/** The whole brief (lab reuse "Monday morning"): what needs the person, what is new, and what it couldn't read. */
export function MorningBriefView(props: BriefProps & Readonly<{ onSend: () => void }>) {
    const { testID, brief, serverId, now } = props;
    const gaps = React.useMemo(() => listMorningBriefGaps(brief), [brief]);
    return <ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
        <View testID={testID} style={styles.brief}>
            <Text testID={`${testID}.line`} variant="body" style={styles.quiet}>{describeMorningBrief(brief, now)}</Text>
            {brief.needsYou.length ? <ItemGroup title={t('settingsOverview.attentionTitle')}>
                {brief.needsYou.map(row => <NeedsYouRow key={pendingRequestOccurrenceKey(readMorningBriefDecisionOccurrence(serverId, row.source.sessionId, row.decision))} testID={`${testID}.needs.${row.decision.requestId}`} row={row} serverId={serverId} now={now} />)}
            </ItemGroup> : null}
            <WhileYouWereAway {...props} />
            {gaps.length ? <LeftOutCard testID={`${testID}.left-out`} gaps={gaps} serverId={serverId} /> : null}
            <View style={styles.foot}>
                <OnlyYou />
                <RoundButton testID={`${testID}.send`} size="small" display="ghost" title={t('morningBrief.send')} onPress={props.onSend} />
            </View>
        </View>
    </ListPresentationProvider>;
}

/** What happened since the brief before this one. `limit` keeps Home short; the rest is in the whole brief. */
export function WhileYouWereAway({ testID, brief, serverId, now, limit, onOpen, menu }: BriefProps & Readonly<{ limit?: number; onOpen?: () => void; menu?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    const news = React.useMemo(() => listMorningBriefNews(brief), [brief]);
    const quiet = React.useMemo(() => listQuietLeads(brief), [brief]);
    const shown = limit === undefined ? news : news.slice(0, limit);
    const since = formatMoment(brief.since, now);
    return <ItemGroup testID={`${testID}.away`} title={t('morningBrief.away')} action={menu}
        titleAccessory={news.length ? <Text variant="body" style={styles.quiet}>{String(news.length)}</Text> : undefined}
        description={onOpen ? joinHappierFacts(t('morningBrief.name'), formatMoment(brief.at, now)) : undefined}>
        {shown.map(item => <NewsRow key={item.key} testID={`${testID}.${item.key}`} news={item} serverId={serverId} now={now} />)}
        {quiet.length || !news.length ? <Item testID={`${testID}.quiet`} leftElement={<Icon name="check" size={20} color={theme.colors.text.tertiary} />} showChevron={false} titleLines={0}
            title={quiet.length ? t('morningBrief.quiet', { leads: joinList(quiet.map(source => source.title ?? t('message.provenanceSession'))) }) : t('morningBrief.nothing')}
            subtitle={t('morningBrief.since', { time: since })} /> : null}
        {onOpen ? <Item testID={`${testID}.open`} title={t('morningBrief.open')} onPress={onOpen} /> : null}
    </ItemGroup>;
}

/** "Monday 4 January · 1 needs you · 3 new since Friday 09:00" */
export function describeMorningBrief(brief: MorningDigestV1, now: number): string {
    const news = listMorningBriefNews(brief).length;
    return joinHappierFacts(
        formatWithCachedDateTimeFormatter(brief.at, undefined, { weekday: 'long', day: 'numeric', month: 'long' }),
        brief.needsYou.length ? t('morningBrief.needsYou', { count: brief.needsYou.length }) : t('morningBrief.nothingWaits'),
        news ? t('morningBrief.news', { count: news, time: formatMoment(brief.since, now) }) : null,
    );
}

const styles = StyleSheet.create((theme) => ({
    brief: { width: '100%', maxWidth: 704, gap: theme.space.s16 },
    foot: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8 },
    quiet: { color: theme.colors.text.secondary },
}));
