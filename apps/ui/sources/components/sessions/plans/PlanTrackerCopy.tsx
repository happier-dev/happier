import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { WORK_STATUS_WORKING_SPINNER_VARIANT } from '@/components/work/status/workStatusTreatment';
import { t } from '@/text';
import type { PlanTrackerCopy, PlanTrackerNews } from './planCardModel';

const MARK_PX = 16;

/** Work under way on a plan's part or its issue: the work arc of the Session list. */
export function PlanWorkingMark() {
    const { theme } = useUnistyles();
    return <ActivitySpinner size={MARK_PX} variant={WORK_STATUS_WORKING_SPINNER_VARIANT} color={theme.colors.text.secondary} />;
}

/** Before the save: which issues the tracker gets. A new version of a saved job adds only its new parts. */
export function PlanTrackerLine({ copy, added, testID }: Readonly<{ copy: PlanTrackerCopy; added?: true; testID: string }>) {
    return (
        <View testID={testID} style={stylesheet.line}>
            <View style={stylesheet.mark}>{copy.mark}</View>
            <Text style={[stylesheet.lineWords, stylesheet.grow]}>{added ? t('session.planOutput.trackerPlannedNew', { place: copy.place, count: copy.total - 1 })
                : t('session.planOutput.trackerPlanned', { place: copy.place, job: copy.job, count: copy.total - 1 })}</Text>
        </View>
    );
}

/** After the save: how many of the issues are there, in the card's last row. Before the person's yes none is being made, and a notice that already counts them says it once. */
export function planTrackerSentence(copy: PlanTrackerCopy): string | null {
    if (copy.news?.some(news => news.kind === 'waiting' || countsIssues(news))) return null;
    return copy.made === undefined ? t('session.planOutput.trackerMaking')
        : t('session.planOutput.trackerMade', { made: copy.made, total: copy.total, place: copy.place });
}

/** Several issues that are missing are counted in the notice itself. */
function countsIssues(news: PlanTrackerNews): boolean {
    return (news.kind === 'refused' || news.kind === 'unsent') && !news.sending && news.titles.length > 1;
}

/** One issue is named by its Task. Several are counted, the job's own among them, and their Tasks stand under the count. */
function wordsFor(news: PlanTrackerNews, { place, total, made = 0 }: PlanTrackerCopy): Readonly<{ title: string; names?: string; detail?: string }> {
    if (news.kind === 'waiting') return { title: t('session.planOutput.trackerWaiting'), detail: t('session.planOutput.trackerWaitingDetail', { place }) };
    const title = news.titles.length === 1 ? news.titles[0]! : null;
    const named = { title, count: news.titles.length };
    const names = title === null ? { names: news.titles.join(' · ') } : {};
    const missing = () => 'sending' in news && news.sending ? t('session.planOutput.trackerMakingPart', named)
        : title === null ? t('session.planOutput.trackerMade', { made, total, place }) : t('session.planOutput.trackerMissing', { title });
    const others = title !== null && made > 0 ? t('session.planOutput.trackerOthers', { count: made }) : undefined;
    switch (news.kind) {
        case 'alreadyCopying': return {
            ...names, title: t('session.planOutput.trackerElsewhere', { ...named, place: news.place ?? null }),
            detail: t('session.planOutput.trackerElsewhereDetail', { named: news.place !== undefined }),
        };
        case 'refused': return {
            ...names, title: missing(),
            detail: [news.reason === 'address' ? t('session.planOutput.trackerAddressUnavailable', { place })
                : t('session.planOutput.trackerRefused', { place, reason: news.reason ?? null }), others].filter(Boolean).join(' '),
        };
        case 'unsent': return { ...names, title: missing(), detail: others };
        case 'unknown': return {
            ...names, title: t(news.sending ? 'session.planOutput.trackerMakingPart' : 'session.planOutput.trackerUnsure', named),
            detail: t('session.planOutput.trackerUnsureDetail', { place }),
        };
    }
}

/** What did not come back from the tracker as an issue, and the one press that answers it. The Tasks are saved either way. */
export function PlanTrackerNotice({ copy, news, testID }: Readonly<{ copy: PlanTrackerCopy; news: PlanTrackerNews; testID: string }>) {
    const styles = stylesheet;
    const { theme } = useUnistyles();
    const sends = news.kind === 'refused' || news.kind === 'unsent' || news.kind === 'unknown' ? news : undefined;
    const sending = sends?.sending === true;
    const words = wordsFor(news, copy);
    return (
        <View testID={testID} style={styles.notice}>
            <View style={styles.noticeWords}>
                <View style={styles.mark}>
                    {sending ? <PlanWorkingMark />
                        : <Icon name={news.kind === 'waiting' ? 'hourglass' : 'warning-circle'} size={MARK_PX}
                            color={news.kind === 'refused' || news.kind === 'unsent' ? theme.colors.state.danger.textForeground : theme.colors.text.secondary} />}
                </View>
                <View accessibilityLiveRegion="polite" style={[styles.grow, styles.text]}>
                    <Text style={styles.title}>{words.title}</Text>
                    {words.names ? <Text style={styles.detail}>{words.names}</Text> : null}
                    {words.detail ? <Text style={styles.detail}>{words.detail}</Text> : null}
                </View>
            </View>
            {!sends ? null : <View style={styles.actions}>
                {news.kind === 'unknown' && news.onOpenPlace ? <RoundButton testID={`${testID}-open`} size="small" display="ghost"
                    title={t('session.planOutput.trackerOpen', { place: copy.place })} onPress={news.onOpenPlace} /> : null}
                {sends.onSend ? <RoundButton testID={`${testID}-send`} size="small" display="secondary" disabled={sending}
                    title={t('plugins.triage.tasks.job.tryAgain')} onPress={sends.onSend} /> : null}
            </View>}
        </View>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10 },
    lineWords: { color: theme.colors.text.secondary, ...Typography.variant('body') },
    grow: { flex: 1, minWidth: 0 },
    mark: { width: MARK_PX, minHeight: 20, alignItems: 'center', justifyContent: 'center' },
    // Reaches a little past the card's text edge, so its own words stand near the words around it.
    notice: {
        flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s10, marginHorizontal: -theme.space.s4,
        paddingVertical: theme.space.s10, paddingLeft: theme.space.s12, paddingRight: theme.space.s10,
        borderRadius: theme.borderRadius.md, backgroundColor: theme.colors.surface.inset,
    },
    noticeWords: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s10, flexGrow: 1, flexShrink: 1, flexBasis: 200 },
    text: { gap: theme.space.s2 },
    title: { color: theme.colors.text.primary, ...Typography.variant('body', 'medium') },
    detail: { color: theme.colors.text.secondary, ...Typography.variant('meta') },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s4, marginLeft: 'auto', flexShrink: 1, justifyContent: 'flex-end' },
}));
