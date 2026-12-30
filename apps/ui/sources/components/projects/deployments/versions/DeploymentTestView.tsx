import { resolveDeploymentVersionTestRuleV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { ItemList } from '@/components/ui/lists/ItemList';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { DeploymentChangeView, DeploymentVersionActions, DeploymentVersionChoiceView, DeploymentVersionTestView, DeploymentVersionView } from './deploymentVersionViews';
import { TestDays } from './TestDays';
import { TestLinks, VersionDesignLink } from './TestLinks';
import { TestNumbers } from './TestNumbers';
import { readingTrouble, testAnswer, type DeploymentTestReading } from './testReading';
import { TestSteps } from './TestSteps';
import type { DeploymentTestLink } from './useDeploymentTestLinks';
import { testVersionChoices } from './testVersionChoices';
import { useVersionEffect } from './useVersionEffect';
import { VersionFigure } from './VersionFigure';
import { shareLine, VersionLanes, type VersionLaneLine } from './VersionLanes';
import { VersionEffectLine, VersionNotes, type VersionNote } from './VersionNotes';
import { audienceWords, changeTitle, versionLetter, versionTestRuns } from './versionWords';

const formatDay = (atMs: number) => formatWithCachedDateTimeFormatter(atMs, undefined, { day: 'numeric', month: 'long' });

/** Why nobody compared the versions when the test ended. */
function closeWords(refusal: DeploymentVersionTestView['countedCloseRefusal']): string {
    switch (refusal) {
        case undefined: return t('visitorVersions.countedCloseUnavailable');
        case 'hosted_analytics_not_configured': return t('visitorVersions.closeOff');
        case 'analytics_store_unavailable': case 'hosted_analytics_writes_pending': return t('visitorVersions.closeIncomplete');
        default: return t('visitorVersions.closeNone');
    }
}

const NO_LINKS: readonly never[] = [];

/** One test: which versions there are, who gets which, and the one thing to do now. */
export const DeploymentTestView = React.memo(function DeploymentTestView({ change, version, actions, counted, reading = null, readOnly = false, nowMs, onBack, onStart, onAnotherRound, onChangeShares, onTellMe, onShare, links = NO_LINKS, onTurnOnInsights, onOpenApproval }: Readonly<{
    change: DeploymentChangeView;
    version: DeploymentVersionView;
    actions: Pick<DeploymentVersionActions, 'stop' | 'keep'>;
    /** Insights counts in this Environment. */
    counted: boolean;
    /** The newest reading; null when nothing was counted yet. */
    reading?: DeploymentTestReading | null;
    readOnly?: boolean;
    nowMs: number;
    onBack: () => void;
    onStart: () => void;
    /** Goes on from this version with a new one. */
    onAnotherRound?: (versionId: string) => void;
    /** New shares for new visitors; the comparison starts anew. */
    onChangeShares?: () => void;
    /** Opens the check on what this test looks for. */
    onTellMe?: () => void;
    onShare?: () => void;
    /** Where this change came from. */
    links?: readonly DeploymentTestLink[];
    onTurnOnInsights: () => void;
    onOpenApproval: (approvalId: string) => void;
}>) {
    const { test, environmentId, environmentName, key, revision } = version;
    // The result date has passed: the Home serves today's version until there is a choice.
    const choose = test?.state === 'decide';
    const awaitingClose = choose && test.countedClosePending === true;
    const canChoose = choose && !readOnly;
    const testVersions = reading?.comparison.versions;
    const choices = React.useMemo(() => {
        if (testVersions) return testVersionChoices(version.choices, testVersions.map(({ version }) => version));
        if (test && (awaitingClose || test.countedCloseUnavailable) && version.serving.test?.id === test.id) {
            const ordinary = resolveDeploymentVersionTestRuleV1(version.serving, version.serving.test.ruleId)?.baselineVersionId;
            if (ordinary) return testVersionChoices(version.choices, [
                ordinary, ...test.shares.filter(({ versionId }) => versionId !== ordinary).map(({ versionId }) => versionId),
            ]);
        }
        return version.choices;
    }, [awaitingClose, test, testVersions, version.choices, version.serving]);
    const tested = new Set(test?.shares.map(({ versionId }) => versionId));
    const { busy, note, run } = useVersionEffect(environmentName);
    const backControl = usePageBackControl('visitor-test.back', onBack, t('visitorVersions.tests'));
    const inTest = versionTestRuns(version);
    const stopped = test?.state === 'stopped';
    const kept = test?.state === 'kept' ? choices.find((choice) => choice.id === test.keptVersionId) ?? null : null;
    const found = React.useMemo(() => reading ? testAnswer(reading, choices, formatDay) : null, [choices, reading]);
    // A finding while visitors are still being shared out is a warning; the answer waits for its date.
    const answer = inTest || awaitingClose ? null : found;
    const over = answer !== null || kept !== null || stopped || choose;
    const running = inTest;
    const takesNew = test?.state === 'running';
    const percents = React.useMemo(() => choices.map((choice) => running
        ? test?.shares.find((share) => share.versionId === choice.id)?.percent ?? 0
        : kept ? (choice.id === kept.id ? 100 : 0) : choice.original ? 100 : 0), [choices, kept, running, test]);
    // After the last day for new visitors, new ones get today's version while the others keep theirs.
    const arriving = React.useMemo(() => running && !takesNew ? choices.map((choice) => choice.original ? 100 : 0) : percents, [choices, percents, running, takesNew]);
    const endTest = React.useCallback(() => run('stop', () => actions.stop({ environmentId, key, expectedRevision: revision })), [actions, environmentId, key, revision, run]);
    const stop = React.useCallback(async () => {
        const confirmed = await Modal.confirm(t('visitorVersions.stopTitle'), t('visitorVersions.stopBody'), {
            confirmText: t('visitorVersions.stop'), cancelText: t('visitorVersions.stopKeep'),
        });
        if (confirmed) await endTest();
    }, [endTest]);
    const keep = React.useCallback((versionId: string) => run(versionId, () => actions.keep({ environmentId, key, expectedRevision: revision, versionId })), [actions, environmentId, key, revision, run]);
    const keepNow = React.useCallback(async (versionId: string, letter: string) => {
        const confirmed = await Modal.confirm(t('visitorVersions.keepNowTitle', { version: letter }), t('visitorVersions.keepNowBody', { version: letter }), {
            confirmText: t('visitorVersions.keep', { version: letter }), cancelText: t('visitorVersions.stopKeep'),
        });
        if (confirmed) await keep(versionId);
    }, [keep]);
    const line = React.useCallback((choice: DeploymentVersionChoiceView, index: number): VersionLaneLine | null => {
        if (reading) return null;
        if (running) return shareLine(percents[index]!, takesNew);
        if (kept ? choice.id === kept.id : choice.original) return { text: t('visitorVersions.everybody') };
        return { text: t(over ? 'visitorVersions.nobody' : 'visitorVersions.onlyBeforeStart') };
    }, [kept, over, percents, reading, running, takesNew]);

    const originalId = choices.find((choice) => choice.original)?.id ?? '';
    const originalWasTested = tested.has(originalId);
    const stayNow = async () => {
        const confirmed = await Modal.confirm(t('visitorVersions.stayNowTitle'), t('visitorVersions.stayNowBody'), {
            confirmText: t('visitorVersions.stay'), cancelText: t('visitorVersions.stopKeep'),
        });
        if (confirmed) await keep(originalId);
    };
    const stay = () => originalWasTested ? keep(originalId) : endTest();
    const staying = busy === (originalWasTested ? originalId : 'stop');
    const keepRecommendation = answer?.versionId && tested.has(answer.versionId) ? answer.versionId : null;
    const letterOf = (id: string) => versionLetter(choices.findIndex((choice) => choice.id === id));
    const aboutId = kept?.id ?? answer?.versionId ?? null;
    const winnerId = kept ? (kept.original ? null : kept.id) : answer?.winner ? answer.versionId : null;
    // With more than one other version, those the answer is about get the room.
    const weights = React.useMemo(() => !reading || !over || aboutId === null || choices.length < 3 ? undefined
        : choices.map((choice) => choice.original || choice.id === aboutId ? 1.65 : 1), [aboutId, choices, over, reading]);
    const below = React.useMemo(() => reading ? (choice: DeploymentVersionChoiceView, _: number, laneWidthPx: number) => (
        <VersionFigure reading={reading} versionId={choice.id} widthPx={laneWidthPx} winner={choice.id === winnerId}
            over={over} size={over && (choices.length < 3 || choice.original || choice.id === aboutId) ? 'large' : 'normal'}
            close={over && !choice.original && choice.id !== aboutId && !reading.comparison.qualifyingVersions.includes(choice.id)} />
    ) : undefined, [aboutId, choices.length, over, reading, winnerId]);

    const designLink = React.useMemo(() => links.some((link) => link.kind === 'design')
        ? (choice: DeploymentVersionChoiceView, narrow: boolean) => <VersionDesignLink links={links} versionId={choice.id} short={narrow} /> : undefined, [links]);

    // The last numbers are on their way, or Insights is away while the Home keeps trying.
    const closeAway = test?.countedCloseRefusal === 'analytics_store_unavailable';
    const title = awaitingClose ? t(closeAway ? 'visitorVersions.closeAway' : 'visitorVersions.closePending') : kept ? kept.original ? t('visitorVersions.stayedTitle') : t('visitorVersions.chosenTitle', { version: letterOf(kept.id) })
        : answer?.title ?? (stopped ? t('visitorVersions.stoppedTitle') : choose ? t('visitorVersions.chooseTitle') : changeTitle(change));
    const choiceStatus = canChoose && !awaitingClose ? t('visitorVersions.untilYouChoose') : '';
    const status = awaitingClose ? t(closeAway ? 'visitorVersions.closeAwayBody' : 'visitorVersions.closePendingBody') : kept ? answer?.description
        : answer && !stopped ? [answer.description, choiceStatus].filter(Boolean).join(' ')
        : choose ? [test.countedCloseUnavailable ? closeWords(test.countedCloseRefusal) : null, choiceStatus].filter(Boolean).join(' ')
        : running && test?.newVisitorsUntilMs && test.resultOnMs
        ? t('visitorVersions.runningUntil', { last: formatDay(test.newVisitorsUntilMs), result: formatDay(test.resultOnMs) })
        : running
        ? t('visitorVersions.startedAt', { when: formatMoment(test?.startedAtMs ?? version.changedAtMs, nowMs) })
        : stopped ? t('visitorVersions.stoppedLine', { when: formatMoment(test?.endedAtMs ?? version.changedAtMs, nowMs) })
            : t('visitorVersions.readyLine');
    const notes: VersionNote[] = [];
    if (kept) {
        notes.push({ id: 'chosen', icon: 'check-circle', text: t('visitorVersions.factChosen', { when: formatMoment(test?.endedAtMs ?? version.changedAtMs, nowMs) }) });
        notes.push({ id: 'seen', icon: 'users', text: kept.original ? t('visitorVersions.factToday') : t('visitorVersions.factSeen', { who: audienceWords(version) }) });
    }
    if (running) {
        if (reading && found && readingTrouble(reading.comparison)) notes.push({ id: 'trouble', icon: 'warning-circle', text: `${found.title}. ${found.description}` });
        if (reading) notes.push({ id: 'chance', icon: 'clock', text: test?.resultOnMs
            ? t('visitorVersions.chanceUntil', { result: formatDay(test.resultOnMs) }) : t('visitorVersions.chance') });
        notes.push({ id: 'keeps', icon: 'users', text: t(takesNew ? 'visitorVersions.keepsTheirs' : 'visitorVersions.newGetToday') });
        notes.push({ id: 'stop', icon: 'check-circle', text: t('visitorVersions.originalOnStop') });
    }
    if (test?.countedCloseUnavailable && running) {
        notes.push({ id: 'uncounted', icon: 'info', text: t('visitorVersions.countedCloseUnavailable') });
    } else if (!counted && !over) {
        notes.push({ id: 'uncounted', icon: 'info', text: t(running ? 'visitorVersions.notCounted' : 'visitorVersions.notCountedStart'),
            action: { label: t('visitorVersions.turnOnInsights'), onPress: onTurnOnInsights } });
    }

    const menu: PageHeaderMenuAction[] = [];
    // Nobody has to wait for numbers or a date to keep a version.
    if (!readOnly && running) for (const [index, choice] of choices.entries()) {
        if (!choice.original && tested.has(choice.id)) menu.push({ id: `keep:${choice.id}`, testID: `visitor-test.keep.${choice.id}`, title: t('visitorVersions.keep', { version: versionLetter(index) }), onSelect: () => void keepNow(choice.id, versionLetter(index)) });
    }
    if (!readOnly && running && originalWasTested) menu.push({ id: 'stay', testID: 'visitor-test.menu.stay',
        title: t('visitorVersions.stay'), onSelect: () => void stayNow() });
    if (!readOnly && running && onChangeShares) menu.push({ id: 'shares', testID: 'visitor-test.shares', title: t('visitorVersions.changeShares'), onSelect: onChangeShares });
    if (!readOnly && kept && !kept.original && onAnotherRound) menu.push({ id: 'round', testID: 'visitor-test.round', title: t('visitorVersions.round', { version: letterOf(kept.id) }), onSelect: () => onAnotherRound(kept.id) });
    if (onShare) menu.push({ id: 'share', testID: 'visitor-test.share', title: t('visitorVersions.shareTest'), onSelect: onShare });
    return (
        <NavigationBackChromeProvider control={backControl}>
            <ItemList testID="visitor-test" pageColumn="wide">
                <PageHeader testID="visitor-test.header" title={title} titleStatement alwaysShowTitle alwaysShowBack
                    description={status} actionsPlacement="page"
                    {...(readOnly ? {} : (running || awaitingClose)
                        ? { actions: <>{running && onTellMe && counted && !test?.countedCloseUnavailable ? <RoundButton testID="visitor-test.tell" display="secondary" leading={<Icon name="bell" size={14} />} title={t('visitorVersions.tellMe')} onPress={onTellMe} /> : null}
                            <RoundButton testID="visitor-test.stop" display="secondary" title={t('visitorVersions.stop')} loading={busy === 'stop'} onPress={() => void stop()} /></> }
                        : over && !stopped ? {} : stopped ? { actions: <RoundButton testID="visitor-test.again" display="secondary" title={t('visitorVersions.tryAgain')} onPress={onStart} /> }
                        : { primaryAction: { title: t('visitorVersions.start'), testID: 'visitor-test.start', onPress: onStart } })}
                    {...(menu.length > 0 ? { menu: <PageHeaderMenu testID="visitor-test.menu" actions={menu} /> } : {})} />
                <ItemGroup surface="none" header="none"><BareSectionContent><View style={styles.body}>
                    <VersionEffectLine note={note} onOpenApproval={onOpenApproval} />
                    {over ? <Text variant="label" style={styles.asked}>{changeTitle(change)}</Text> : null}
                    {stopped ? null : <TestSteps at={over ? 2 : running ? 1 : 0} chosen={kept !== null} />}
                    {canChoose && answer ? (
                        <View style={styles.choices}>
                            {answer.keep === 'keep' && keepRecommendation ? <RoundButton testID="visitor-test.keep" title={t('visitorVersions.keep', { version: letterOf(keepRecommendation) })}
                                loading={busy === keepRecommendation} onPress={() => void keep(keepRecommendation)} /> : null}
                            {answer.keep === 'keep' ? null : <RoundButton testID="visitor-test.stay" title={t('visitorVersions.stay')} loading={staying} onPress={() => void stay()} />}
                            {answer.next === 'round' && answer.versionId && onAnotherRound ? <RoundButton testID="visitor-test.round" display="secondary"
                                title={t('visitorVersions.round', { version: letterOf(answer.versionId) })} onPress={() => onAnotherRound(answer.versionId!)} /> : null}
                            {answer.next === 'again' ? <RoundButton testID="visitor-test.again" display="secondary" title={t('visitorVersions.tryAgain')} onPress={onStart} /> : null}
                            {answer.keep === 'keep' ? <RoundButton testID="visitor-test.stay" display="ghost" title={t('visitorVersions.stay')} loading={staying} onPress={() => void stay()} /> : null}
                            {answer.keep === 'anyway' && keepRecommendation && keepRecommendation !== originalId ? <RoundButton testID="visitor-test.keep" display="ghost"
                                title={t('visitorVersions.keepAnyway', { version: letterOf(keepRecommendation) })} loading={busy === keepRecommendation} onPress={() => void keep(keepRecommendation)} /> : null}
                        </View>
                    ) : null}
                    {canChoose && !answer ? (
                        <View style={styles.choices}>
                            {choices.map((choice, index) => choice.original || !tested.has(choice.id) ? null : <RoundButton key={choice.id} testID={`visitor-test.keep.${choice.id}`} display="secondary" title={t('visitorVersions.keep', { version: versionLetter(index) })}
                                loading={busy === choice.id} onPress={() => void keep(choice.id)} />)}
                            <RoundButton testID="visitor-test.stay" display="secondary" title={t('visitorVersions.stay')} loading={staying} onPress={() => void stay()} />
                        </View>
                    ) : null}
                    <VersionLanes testID="visitor-test.version" choices={choices} shares={percents} arriving={arriving} active={takesNew} line={line} weights={weights} winnerId={winnerId} replaced={kept !== null && !kept.original} below={below} foot={designLink} />
                    {reading && running && reading.comparison.cohorts.length > 0 ? <TestDays cohorts={reading.comparison.cohorts} startedAtMs={test?.startedAtMs ?? reading.comparison.cohorts[0]!.at}
                        newVisitorsUntilMs={test?.newVisitorsUntilMs ?? null} resultOnMs={test?.resultOnMs ?? null} day={formatDay} /> : null}
                    <VersionNotes notes={notes} />
                    <TestLinks links={links} />
                    {reading ? <TestNumbers reading={reading} choices={choices} over={over} /> : null}
                </View></BareSectionContent></ItemGroup>
            </ItemList>
        </NavigationBackChromeProvider>
    );
});

const styles = StyleSheet.create((theme) => ({
    asked: { color: theme.colors.text.secondary },
    choices: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    body: { gap: theme.space.s32, paddingTop: theme.space.s20, paddingBottom: theme.space.s40 },
}));
