import { HappierListDetailLayout } from '@happier-dev/plugin-ui/presentation';
import { resolveDeploymentVersionTestRuleV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { useNavigationTitleChromePublisher, useNavigationTitleChromeShowsTitle } from '@/components/ui/layout/navigationTitleChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { ItemList } from '@/components/ui/lists/ItemList';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatMoment } from '@/utils/datetime/formatMoment';

import type { DeploymentChangeView, DeploymentVersionActions, DeploymentVersionChoiceView, DeploymentVersionTestView, DeploymentVersionView } from './deploymentVersionViews';
import { TestDays } from './TestDays';
import { TestLinks, VersionDesignLink } from './TestLinks';
import { TestNumbers, type TestNumberParts } from './TestNumbers';
import { TestVersionPane, versionPaneTitle } from './TestVersionPane';
import { moreAWeek, measureOf, readingTrouble, testAnswer, visitorsPerWeek, type DeploymentTestReading } from './testReading';
import { TestSteps, testSteps } from './TestSteps';
import { GoalCheckLine, type GoalCheck } from './GoalCheckLine';
import { KeptBand } from './KeptBand';
import { RoundsApart, roundsApart } from './RoundsApart';
import { choiceByResults, testDayWords, testDaysRun, testJustBegun, testPaused, testProgressWords, testWeekdayWords, versionsKeptUntil } from './testNow';
import { fallbackWords, testFallbackId, todayWords } from './testFallback';
import type { DeploymentTestLink } from './useDeploymentTestLinks';
import { comparedVersionChoices, testVersionChoices } from './testVersionChoices';
import { useNarrowPage } from './useNarrowPage';
import { useVersionEffect } from './useVersionEffect';
import { VersionFigure } from './VersionFigure';
import { shareLine, VersionLanes, type VersionLaneLine } from './VersionLanes';
import { VersionEffectLine, VersionNotes, type VersionNote } from './VersionNotes';
import { audienceWords, changeTitle, testLeavesSomeOut, testTakingPartWords, versionLetter, versionTestRuns, whoHasWords } from './versionWords';
import { joinList } from '@/utils/text/joinList';

const formatDay = testDayWords;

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
// A version opens beside the test where both can be read, and as a page of its own elsewhere.
const TEST_MIN_WIDTH_PX = 560;
const VERSION_MIN_WIDTH_PX = 380;
const TEST_WIDTH_RATIO = 0.62;

/** One test: which versions there are, who gets which, and the one thing to do now. */
export const DeploymentTestView = React.memo(function DeploymentTestView({ change, version, actions, counted, reading = null, behind, behindNotKept = false, readOnly = false, nowMs, fromEvent = false, onBack, onStart, anotherRound, onChangeShares, onTellMe, told = false, onShare, onTakeOut, onPage, links = NO_LINKS, onTurnOnInsights, onOpenApproval, onAskAboutEvent, check = null }: Readonly<{
    change: DeploymentChangeView;
    version: DeploymentVersionView;
    actions: Pick<DeploymentVersionActions, 'pause' | 'stop' | 'keep' | 'turnOff'>;
    /** Insights counts in this Environment. */
    counted: boolean;
    /** The newest reading; null when nothing was counted yet. */
    reading?: DeploymentTestReading | null;
    /** Who the visitors were and how they got there, read when it is looked at. */
    behind?: TestNumberParts;
    /** This round was saved without what stands behind its numbers. */
    behindNotKept?: boolean;
    readOnly?: boolean;
    nowMs: number;
    /** Opened from an event, where Back leads again. */
    fromEvent?: boolean;
    onBack: () => void;
    onStart?: () => void;
    /** Goes on from this version with a new one. */
    anotherRound?: (versionId: string) => (() => Promise<void>) | null;
    /** New shares for new visitors; the comparison starts anew. */
    onChangeShares?: () => void;
    /** Asks what somebody wants to hear about this test. */
    onTellMe?: () => void;
    /** Something was chosen there. */
    told?: boolean;
    onShare?: () => void;
    /** Shows which code nobody uses any more and hands it to an agent. */
    onTakeOut?: () => void;
    /** The versions lie over the live page and aren't in the code. */
    onPage?: Readonly<{ onMakePartOfCode?: () => void }>;
    /** Where this change came from. */
    links?: readonly DeploymentTestLink[];
    onTurnOnInsights: () => void;
    onOpenApproval: (approvalId: string) => void;
    /** Lets an agent look at how this measure's event is sent. */
    onAskAboutEvent?: (measureId: string) => void;
    /** Whether somebody is told later when the goal goes wrong. */
    check?: GoalCheck | null;
}>) {
    const { test, environmentId, environmentName, key, revision } = version;
    // The result date has passed: the Home serves what the test falls back to until there is a choice.
    const choose = test?.state === 'decide';
    const awaitingClose = choose && test.countedClosePending === true;
    const canChoose = choose && !readOnly;
    const testVersions = reading?.comparison.versions;
    // It starts by itself on its first day; until then nobody is in it.
    const planned = test?.state === 'planned';
    const ordinaryId = test ? resolveDeploymentVersionTestRuleV1(version.serving, version.serving.test?.ruleId)?.baselineVersionId : undefined;
    const choices = React.useMemo(() => {
        if (testVersions) return comparedVersionChoices(version.choices, testVersions);
        if (test && version.serving.test?.id === test.id) {
            const ordinary = resolveDeploymentVersionTestRuleV1(version.serving, version.serving.test.ruleId, test.shares)?.baselineVersionId;
            // What people had before the test is today's version, also when another one than the original was on.
            const replaced = test.state !== 'kept' && ordinary !== version.serving.originalVersionId;
            if (ordinary && (awaitingClose || test.countedCloseUnavailable || replaced)) return testVersionChoices(version.choices, [
                ordinary, ...test.shares.filter(({ versionId }) => versionId !== ordinary).map(({ versionId }) => versionId),
            ]);
        }
        return version.choices;
    }, [awaitingClose, test, testVersions, version.choices, version.serving]);
    const tested = new Set(test?.shares.map(({ versionId }) => versionId));
    const phone = useNarrowPage();
    const [openId, setOpenId] = React.useState<string | null>(null);
    const closeVersion = React.useCallback(() => setOpenId(null), []);
    const { busy, note, run } = useVersionEffect(environmentName);
    const backControl = usePageBackControl('visitor-test.back', onBack, t(fromEvent ? 'visitorVersions.events' : 'visitorVersions.tests'));
    const versionBackControl = usePageBackControl('visitor-test.version.close', closeVersion);
    // A phone's app bar takes the page's name and Back, so an opened version puts its own there.
    const publishesTitle = useNavigationTitleChromePublisher() !== null, showsTitle = useNavigationTitleChromeShowsTitle();
    const inBar = publishesTitle && showsTitle;
    const inTest = versionTestRuns(version);
    const stopped = test?.state === 'stopped';
    const original = choices.find((choice) => choice.original) ?? choices[0]!;
    // Turned off after it was kept: everybody has the original again.
    const kept = test?.state !== 'kept' ? null : version.off ? original : choices.find((choice) => choice.id === test.keptVersionId) ?? null;
    const found = React.useMemo(() => reading ? testAnswer(reading, choices, formatDay, test?.shares) : null, [choices, reading, test?.shares]);
    // A finding while visitors are still being shared out is a warning; the answer waits for its date.
    const answer = inTest || awaitingClose ? null : found;
    const over = answer !== null || kept !== null || stopped || choose;
    const running = inTest;
    const paused = testPaused(test);
    const beforeLastDay = test?.state === 'running';
    const takesNew = beforeLastDay && !paused;
    const fallbackId = planned && ordinaryId ? ordinaryId : testFallbackId(version.serving), today = todayWords(version.serving), fallback = fallbackWords(version.serving);
    const percents = React.useMemo(() => choices.map((choice) => running
        ? test?.shares.find((share) => share.versionId === choice.id)?.percent ?? 0
        : kept ? (choice.id === kept.id ? 100 : 0) : choice.id === fallbackId ? 100 : 0), [choices, fallbackId, kept, running, test]);
    // Paused, and after the last day for new visitors, new ones get what the test falls back to while the others keep theirs.
    const arriving = React.useMemo(() => running && !takesNew ? choices.map((choice) => choice.id === fallbackId ? 100 : 0) : percents, [choices, fallbackId, percents, running, takesNew]);
    const setPaused = (enrollmentPaused: boolean) => void run('pause', () => actions.pause({ environmentId, key, expectedRevision: revision, enrollmentPaused }));
    const endTest = React.useCallback(() => run('stop', () => actions.stop({ environmentId, key, expectedRevision: revision })), [actions, environmentId, key, revision, run]);
    const stop = React.useCallback(async () => {
        const confirmed = await Modal.confirm(t('visitorVersions.stopTitle'), planned ? undefined : t('visitorVersions.stopBody', { version: today }), {
            confirmText: t('visitorVersions.stop'), cancelText: t('visitorVersions.stopKeep'),
        });
        if (confirmed) await endTest();
    }, [endTest, planned, today]);
    const keep = React.useCallback((versionId: string) => run(versionId, () => actions.keep({ environmentId, key, expectedRevision: revision, versionId })), [actions, environmentId, key, revision, run]);
    const keepNow = React.useCallback(async (versionId: string, letter: string) => {
        const confirmed = await Modal.confirm(t('visitorVersions.keepNowTitle', { version: letter }), t('visitorVersions.keepNowBody', { version: letter }), {
            confirmText: t('visitorVersions.keep', { version: letter }), cancelText: t('visitorVersions.stopKeep'),
        });
        if (confirmed) await keep(versionId);
    }, [keep]);
    // On its first day the shares stand where the numbers will be.
    const begun = testJustBegun(test, nowMs);
    const read = begun ? null : reading;
    const leavesSomeOut = testLeavesSomeOut(version);
    const whoHas = React.useMemo(() => whoHasWords(version, kept?.id ?? fallbackId), [fallbackId, kept?.id, version]);
    const line = React.useCallback((choice: DeploymentVersionChoiceView, index: number): VersionLaneLine | null => {
        if (read) return null;
        if (running) return shareLine(percents[index]!, takesNew, leavesSomeOut);
        return { text: whoHas(choice.id) ?? t(over ? 'visitorVersions.nobody' : 'visitorVersions.onlyBeforeStart') };
    }, [leavesSomeOut, over, percents, read, running, takesNew, whoHas]);

    const originalId = original.id;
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
    // Its numbers were never compared, so no version is called close.
    const endedEarly = reading?.comparison.case === 'stopped';
    const contrasts = read?.comparison.goals.find((goal) => goal.purpose === 'main')?.contrasts;
    const below = React.useMemo(() => read ? (choice: DeploymentVersionChoiceView, _: number, laneWidthPx: number) => (
        <VersionFigure reading={read} versionId={choice.id} widthPx={laneWidthPx} winner={choice.id === winnerId}
            over={over} size={!over ? 'normal' : aboutId === null ? 'even' : choices.length < 3 || choice.original || choice.id === aboutId ? 'large' : 'normal'}
            close={over && !endedEarly && contrasts?.find((contrast) => contrast.version === choice.id)?.difference !== null && !choice.original && choice.id !== aboutId && !read.comparison.qualifyingVersions.includes(choice.id)} />
    ) : undefined, [aboutId, choices.length, contrasts, endedEarly, over, read, winnerId]);

    const designLink = React.useMemo(() => links.some((link) => link.kind === 'design')
        ? (choice: DeploymentVersionChoiceView, narrow: boolean) => <VersionDesignLink links={links} versionId={choice.id} short={narrow} /> : undefined, [links]);

    // The last numbers are on their way, or Insights is away while the Home keeps trying.
    const closeAway = test?.countedCloseRefusal === 'analytics_store_unavailable';
    const keepsUntil = versionsKeptUntil(test, nowMs);
    const everybody = kept !== null && audienceWords(version) === t('visitorVersions.everybody');
    const byResults = kept !== null && !kept.original && choiceByResults(test) === 'kept';
    const title = awaitingClose ? t(closeAway ? 'visitorVersions.closeAway' : 'visitorVersions.closePending') : kept ? kept.original ? t('visitorVersions.stayedTitle') : t(everybody ? 'visitorVersions.chosenTitle' : byResults ? 'visitorVersions.clearlyBetter' : 'visitorVersions.youChose', { version: letterOf(kept.id) })
        : answer?.title ?? (stopped ? t('visitorVersions.stoppedTitle') : choose ? t('visitorVersions.chooseTitle') : changeTitle(change));
    const ran = stopped && test ? testDaysRun(test) : null;
    // Only a version the finished numbers named as better is promised to bring more.
    const more = kept && !kept.original && reading && answer?.winner && answer.versionId === kept.id ? moreAWeek(reading, kept.id, originalId) : null;
    const nothingWorse = Boolean(kept && reading?.comparison.limits.length && reading.comparison.limits.every((limit) => limit.contrasts.some((contrast) => contrast.version === kept.id && contrast.judgment === 'within')));
    const status = awaitingClose ? t(keepsUntil === null ? closeAway ? 'visitorVersions.closeAwayBody' : 'visitorVersions.closePendingBody' : closeAway ? 'visitorVersions.closeAwayNew' : 'visitorVersions.closePendingNew', { version: today }) : byResults ? [answer?.description, t(everybody && nothingWorse ? 'visitorVersions.keptByResults' : 'visitorVersions.keptByResultsPlain', { version: letterOf(kept!.id) })].filter(Boolean).join(' ')
        : kept ? more ? t('visitorVersions.moreIfItStays', more) : answer?.description
        : choose ? [answer?.description ?? (test.countedCloseUnavailable ? closeWords(test.countedCloseRefusal) : null), keepsUntil !== null ? t(canChoose ? 'visitorVersions.overKeepsVersions' : 'visitorVersions.overKeepsToEnd', { end: formatDay(keepsUntil), version: today }) : canChoose ? t('visitorVersions.overUntilYouChoose', { version: today }) : null].filter(Boolean).join(' ')
        : (running || planned) && test ? [testProgressWords(test, version.serving, nowMs, false, roundsApart(version).length > 0) ?? t('visitorVersions.startedAt', { when: formatMoment(test.startedAtMs ?? version.changedAtMs, nowMs) }),
            testTakingPartWords(version)].filter(Boolean).join(' ')
        : stopped ? ran && reading ? t('visitorVersions.stoppedAfter', { ...ran, version: today }) : t('visitorVersions.stoppedLine', { when: formatMoment(test?.endedAtMs ?? version.changedAtMs, nowMs), version: today })
            : t('visitorVersions.readyLine');
    const notes: VersionNote[] = [];
    if (running) {
        const came = reading?.comparison.versions.reduce((sum, entry) => sum + entry.assigned, 0) ?? 0;
        if (reading && found && readingTrouble(reading.comparison)) notes.push({ id: 'trouble', icon: 'warning-circle', text: `${found.title}. ${found.description}` });
        const chance = [
            ...(reading ? [begun || came < 100 ? t('visitorVersions.firstVisitors') : t('visitorVersions.peopleSoFar', { people: formatWithCachedNumberFormatter(Math.round(came / 100) * 100) }),
                test?.resultOnMs ? t('visitorVersions.chanceUntil', { result: formatDay(test.resultOnMs) }) : t('visitorVersions.chance'),
                ...(!begun && reading.comparison.cohorts.some((cohort) => cohort.versions.some((entry) => entry.waiting > 0)) ? [t('visitorVersions.stripedDays')] : [])] : []),
            ...(!beforeLastDay ? reading ? [] : [t('visitorVersions.newGetToday', { version: today })] : [test?.newVisitorsUntilMs ? keepsUntil !== null ? t(version.testReading?.decision === 'automatic' ? 'visitorVersions.afterLastDayToEnd' : 'visitorVersions.afterLastDayWhole', { last: formatDay(test.newVisitorsUntilMs), end: formatDay(keepsUntil), version: fallback }) : t(version.testReading?.decision === 'automatic' ? 'visitorVersions.afterLastDayResults' : 'visitorVersions.afterLastDay', { last: formatDay(test.newVisitorsUntilMs), version: fallback }) : paused ? '' : t('visitorVersions.keepsTheirs')]),
        ].filter(Boolean).join(' ');
        // Paused without a last day, the line under the title says it all.
        if (chance) notes.push({ id: 'chance', icon: 'hourglass', text: chance });
        const limits = reading?.comparison.limits ?? [];
        if (reading && begun) {
            if (limits.length > 0) notes.push({ id: 'limits', icon: 'check-circle', text: t('visitorVersions.checksLimits', { limits: joinList(limits.map((limit) => measureOf(reading, limit.id).title)) }) });
        } else if (reading && limits.length > 0 && limits.every((limit) => limit.contrasts.length > 0 && limit.contrasts.every((contrast) => contrast.judgment === 'within'))) {
            notes.push({ id: 'limits', icon: 'check-circle', text: t('visitorVersions.withinLimits', { limits: joinList(limits.map((limit) => measureOf(reading, limit.id).title)) }) });
        }
    }
    if (test?.countedCloseUnavailable && running) {
        notes.push({ id: 'uncounted', icon: 'info', text: t('visitorVersions.countedCloseUnavailable') });
    } else if (!counted && !over) {
        notes.push({ id: 'uncounted', icon: 'info', text: t(running ? 'visitorVersions.notCounted' : 'visitorVersions.tryUncountedBody'),
            action: { label: t('visitorVersions.turnOnInsights'), onPress: onTurnOnInsights } });
    }

    const menu: PageHeaderMenuAction[] = [];
    const shareRow: PageHeaderMenuAction = { id: 'share', category: 'test', icon: 'link', testID: 'visitor-test.share', title: t('visitorVersions.shareTest'), subtitle: t('visitorVersions.shareHint'), onSelect: () => onShare?.() };
    const stopRow: PageHeaderMenuAction = { id: 'stop', category: 'stop', icon: 'stop', testID: 'visitor-test.stop', title: t('visitorVersions.stop'), ...(planned ? {} : { subtitle: t('visitorVersions.stopHint', { version: today }) }), loading: busy === 'stop', onSelect: () => void stop() };
    if (readOnly) { if (onShare) menu.push(shareRow); } else if (running) {
        if (onChangeShares && beforeLastDay) menu.push({ id: 'shares', category: 'test', icon: 'sliders-horizontal', testID: 'visitor-test.shares', title: t('visitorVersions.changeShares'), subtitle: t('visitorVersions.changeSharesHint'), onSelect: onChangeShares });
        if (beforeLastDay) menu.push(paused ? { id: 'pause', category: 'test', icon: 'play', testID: 'visitor-test.goOn', title: t('visitorVersions.goOn'), subtitle: t('visitorVersions.goOnHint'), loading: busy === 'pause', onSelect: () => setPaused(false) }
            : { id: 'pause', category: 'test', icon: 'pause', testID: 'visitor-test.pause', title: t('visitorVersions.pause'), subtitle: t('visitorVersions.pauseHint'), loading: busy === 'pause', onSelect: () => setPaused(true) });
        if (onTellMe && counted && !test?.countedCloseUnavailable && (phone || paused)) menu.push({ id: 'tell', category: 'test', icon: 'bell', testID: 'visitor-test.tell', title: t('visitorVersions.tellMe'), ...(told ? { subtitle: t('visitorVersions.tellOn') } : {}), onSelect: onTellMe });
        if (onShare) menu.push(shareRow);
        // Nobody has to wait for numbers or a date to keep a version.
        for (const [index, choice] of choices.entries()) {
            if (!choice.original && tested.has(choice.id)) menu.push({ id: `keep:${choice.id}`, category: 'keep', icon: 'check', testID: `visitor-test.keep.${choice.id}`, title: t('visitorVersions.keep', { version: versionLetter(index) }), onSelect: () => void keepNow(choice.id, versionLetter(index)) });
        }
        if (originalWasTested) menu.push({ id: 'stay', category: 'keep', icon: 'arrow-counter-clockwise', testID: 'visitor-test.menu.stay', title: t('visitorVersions.stay'), onSelect: () => void stayNow() });
        menu.push(stopRow);
    } else {
        if (onShare) menu.push(shareRow);
        if (awaitingClose || planned) menu.push(stopRow);
    }
    const perWeek = React.useMemo(() => reading ? visitorsPerWeek(reading.comparison) : null, [reading]);
    // Beside the days that have come: how long new visitors come in.
    const days = test?.startedAtMs && test.newVisitorsUntilMs ? Math.max(1, Math.round((test.newVisitorsUntilMs - test.startedAtMs) / 86_400_000)) : 0;
    // The ruler needs no numbers: its dates are known from the start.
    const cohorts = begun ? [] : reading?.comparison.cohorts ?? [];
    const firstDayMs = !running || !(cohorts.length > 0 || test?.newVisitorsUntilMs || (reading && begun)) ? null : test?.startedAtMs ?? cohorts[0]?.at ?? null;
    const steps = testSteps(links);
    const making = steps.includes('hidden') ? links.some((link) => link.kind === 'release') ? 'hidden' as const : 'built' as const : 'ready' as const;
    const grid = React.useMemo(() => phone && over ? [originalId, ...(aboutId === null ? [] : [aboutId])] : undefined, [aboutId, originalId, over, phone]);
    // What nobody gets any more: a value is changed in its flag, code is taken out.
    const typed = kept?.value.kind === 'text' || kept?.value.kind === 'number' || kept?.value.kind === 'page';
    // Only a version Happier can go on from has this way.
    const [goingOn, setGoingOn] = React.useState(false);
    const roundButton = (versionId: string) => {
        const goOn = anotherRound?.(versionId);
        return goOn ? <RoundButton testID="visitor-test.round" style={phone ? styles.choicePhone : undefined} display="secondary" loading={goingOn}
            title={t('visitorVersions.round', { version: letterOf(versionId) })} onPress={() => { setGoingOn(true); void goOn().finally(() => setGoingOn(false)); }} /> : null;
    };
    const goBack = () => void run('back', () => actions.turnOff({ environmentId, key, expectedRevision: revision }));
    const kinds = behind?.kinds, partsOf = behind?.parts;
    const openParts = React.useMemo(() => kinds && partsOf ? [{ kind: kinds.devices, part: partsOf.devices }, { kind: kinds.sources, part: partsOf.sources }] : undefined, [kinds, partsOf]);
    const keepOpen = canChoose && answer?.keep === 'keep' && openId !== null && tested.has(openId) && reading?.comparison.qualifyingVersions.includes(openId)
        ? { title: t('visitorVersions.keep', { version: letterOf(openId) }), busy: busy === openId, onPress: () => void keep(openId) } : undefined;
    const openPlace = choices.findIndex((choice) => choice.id === openId);
    const pane = openId === null || openPlace < 0 ? null : (
        <TestVersionPane inBar={inBar} choices={choices} versionId={openId} reading={reading} over={over} replaced={kept !== null && !kept.original} {...(openParts ? { parts: openParts } : {})} onSelect={setOpenId} onClose={closeVersion}
            {...(behind ? { onOpenProduct: () => behind.onOpenProduct(undefined, openId) } : {})} {...(keepOpen ? { keep: keepOpen } : {})} />
    );
    const page = (versionInBar: boolean) => (
        <NavigationBackChromeProvider control={versionInBar ? versionBackControl : backControl}>
            <ItemList testID="visitor-test" pageColumn="wide">
                <PageHeader testID="visitor-test.header" title={title} titleStatement alwaysShowTitle alwaysShowBack
                    description={status} actionsPlacement="page" {...(versionInBar ? { navigationTitle: versionPaneTitle(choices[openPlace]!, openPlace) } : {})}
                    {...(readOnly || versionInBar ? {} : running
                        ? phone ? { actions: <PageHeaderMenu testID="visitor-test.menu" actions={menu} triggerLabel={t('visitorVersions.changeIt')} /> }
                            : paused ? { primaryAction: { title: t('visitorVersions.goOn'), testID: 'visitor-test.goOnNow', loading: busy === 'pause', onPress: () => setPaused(false) } }
                            : onTellMe && counted && !test?.countedCloseUnavailable ? { actions: <RoundButton testID="visitor-test.tell" display="secondary" leading={<Icon name="bell" size={14} />} title={t('visitorVersions.tellMe')} onPress={onTellMe} /> } : {}
                        : over || planned || !onStart ? {}
                        : { primaryAction: { title: t('visitorVersions.start'), testID: 'visitor-test.start', onPress: onStart } })}
                    {...(menu.length > 0 && !versionInBar && !(running && phone) ? { menu: <PageHeaderMenu testID="visitor-test.menu" actions={menu} /> } : {})} />
                <ItemGroup surface="none" header="none"><BareSectionContent><View style={styles.body}>
                    <VersionEffectLine note={note} onOpenApproval={onOpenApproval} />
                    <TestSteps steps={steps} at={over ? 'decided' : running ? 'running' : making} chosen={kept !== null || stopped || choiceByResults(test) === 'nothingKept'} />
                    {!readOnly && onStart && (stopped || kept?.original) ? <View style={styles.choices}><RoundButton testID="visitor-test.again" style={phone ? styles.choicePhone : undefined} display="secondary" title={t('visitorVersions.tryAgain')} onPress={onStart} /></View> : null}
                    {kept && !kept.original ? <>
                        {readOnly ? null : <View style={styles.choices}>
                            <RoundButton testID="visitor-test.back-to-original" style={phone ? styles.choicePhone : undefined} display="secondary" title={t('visitorVersions.goBack')} loading={busy === 'back'} onPress={goBack} />
                            {roundButton(kept.id)}
                        </View>}
                        <View style={styles.facts}>
                            <KeptBand letter={letterOf(kept.id)} byResults={byResults} chosenWhen={formatMoment(test?.endedAtMs ?? version.changedAtMs, nowMs)} everybody={everybody} who={audienceWords(version)}
                                left={typed ? null : everybody ? choices.length - 1 : 0} {...(onPage ? { page: readOnly ? {} : onPage } : {})} onTakeOut={readOnly ? undefined : onTakeOut} phone={phone} />
                            <VersionNotes notes={[{ id: 'open', icon: 'globe', text: t('visitorVersions.openPagesLater') }]} />
                        </View>
                    </> : null}
                    {canChoose && answer ? (
                        <View style={styles.choices}>
                            {answer.keep === 'keep' && keepRecommendation ? <RoundButton testID="visitor-test.keep" style={phone ? styles.choiceFirst : undefined} title={t('visitorVersions.keep', { version: letterOf(keepRecommendation) })}
                                loading={busy === keepRecommendation} onPress={() => void keep(keepRecommendation)} /> : null}
                            {answer.keep === 'keep' ? null : <RoundButton testID="visitor-test.stay" style={phone ? styles.choiceFirst : undefined} title={t('visitorVersions.stay')} loading={staying} onPress={() => void stay()} />}
                            {answer.next === 'round' && answer.versionId ? roundButton(answer.versionId) : null}
                            {answer.next === 'again' && onStart ? <RoundButton testID="visitor-test.again" style={phone ? styles.choicePhone : undefined} display="secondary" title={t('visitorVersions.tryAgain')} onPress={onStart} /> : null}
                            {answer.keep === 'keep' ? <RoundButton testID="visitor-test.stay" style={phone ? styles.choicePhone : undefined} display="ghost" title={t('visitorVersions.stay')} loading={staying} onPress={() => void stay()} /> : null}
                            {answer.keep === 'anyway' && keepRecommendation && keepRecommendation !== originalId ? <RoundButton testID="visitor-test.keep" style={phone ? styles.choicePhone : undefined} display="ghost"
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
                    <VersionLanes testID="visitor-test.version" choices={choices} shares={percents} arriving={arriving} active={takesNew} line={line} weights={weights} winnerId={winnerId} replaced={kept !== null && !kept.original} below={below} foot={designLink} perWeek={perWeek} grid={grid} onOpen={setOpenId} openId={openId} />
                    {firstDayMs !== null ? <TestDays cohorts={cohorts} startedAtMs={firstDayMs}
                        newVisitorsUntilMs={test?.newVisitorsUntilMs ?? null} resultOnMs={test?.resultOnMs ?? null} endsAtMs={test?.endsAtMs} day={formatDay} /> : null}
                    {readOnly ? null : <RoundsApart version={version} />}
                    {check && kept && !kept.original && !readOnly ? <GoalCheckLine check={check} environmentName={environmentName} /> : null}
                    <VersionNotes notes={notes} />
                    {reading ? <TestNumbers reading={reading} choices={choices} over={over} winnerId={winnerId} replaced={kept !== null && !kept.original} days={days} day={formatDay} spokenDay={testWeekdayWords} notKept={behindNotKept} begun={begun} onAskAboutEvent={readOnly ? undefined : onAskAboutEvent} {...(behind ? { behind } : {})} /> : null}
                    <TestLinks links={links} />
                </View></BareSectionContent></ItemGroup>
            </ItemList>
        </NavigationBackChromeProvider>
    );
    return (
        <HappierListDetailLayout testID="visitor-test.layout" minListWidth={TEST_MIN_WIDTH_PX} minDetailWidth={VERSION_MIN_WIDTH_PX} preferredListRatio={TEST_WIDTH_RATIO}
            listStyle={pane ? styles.beside : undefined} list={(layout) => page(inBar && pane !== null && layout?.mode === 'stacked')} detail={pane} />
    );
});

const styles = StyleSheet.create((theme) => ({
    beside: { borderRightWidth: 1, borderRightColor: theme.colors.border.default },
    facts: { gap: theme.space.s12 },
    choicePhone: { flexGrow: 1 },
    choiceFirst: { flexBasis: '100%' },
    choices: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    body: { gap: theme.space.s32, paddingTop: theme.space.s20, paddingBottom: theme.space.s40 },
}));
