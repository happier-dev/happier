import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Slider } from '@/components/ui/forms/Slider';
import { NavigationBackChromeProvider } from '@/components/ui/layout/NavigationBackChrome';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { PageHeaderMenu, type PageHeaderMenuAction } from '@/components/ui/layout/PageHeaderEntityParts';
import { usePageBackControl } from '@/components/ui/layout/usePageBackControl';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';
import { formatCalendarDate, formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { formatMoment } from '@/utils/datetime/formatMoment';

import { Crowd } from './Crowd';
import { CrowdFaces, type FlagUs } from './CrowdFaces';
import type { DeploymentChangeView, DeploymentClosedEnvironmentView, DeploymentVersionActions, DeploymentVersionAudienceView, DeploymentVersionHistoryView, DeploymentVersionView } from './deploymentVersionViews';
import { planDeploymentVersionAudienceMove, sameDeploymentVersionAudience, visitorSelectionKey } from './deploymentVersionAudienceRules';
import { audienceAt, FLAG_PLACES, flagPlaceEffect, flagPlaceName, flagPlaceShare, flagPosition, hasChosen, hasNames, type FlagPlace } from './flagPlaces';
import { FlagAbout, type FlagCodeLine, type FlagPageChange } from './FlagAbout';
import { FlagFaces } from './FlagFaces';
import { FlagGuardBand, FlagGuardReport, FlagGuardSentence } from './FlagGuard';
import { flagGuardChoices, goesOnByItself, guardTitles, stepLooksOn, type FlagGuards, nameInSentence } from './flagGuards';
import { FlagPanel, SIDE_GAP_PHONE_PX, SIDE_GAP_PX } from './FlagPanel';
import { flagKeptEnvironments, flagTidy } from './flagTidy';
import { servedChoice } from './servedChange';
import { NumberStepper } from './NumberStepper';
import { TestLinks, VersionDesignLink } from './TestLinks';
import type { TestMakingFacts } from './TestMaking';
import { TEST_DAY_MS, type TestStartNumbers } from './testPlan';
import { testMakingLinks, TestNextStepLine, testNextStepAction } from './TestNextStepLine';
import { testProgressWords } from './testNow';
import { useNarrowPage } from './useNarrowPage';
import { useVersionEffect, versionEffectNote } from './useVersionEffect';
import { shareLine } from './VersionLanes';
import { VersionEffectLine, VersionNotes, type VersionNote } from './VersionNotes';
import { Icon } from '@/components/ui/icons/Icon';
import { audienceWords, backWords, changeTitle, chosenAudienceWords, chosenWords, conditionWords, offForWords, offInTest, ruleWords, sentenceStart, testLeavesSomeOut, versionLetter, versionName, versionTestHolds } from './versionWords';

/** When a step comes. On a phone the clock stands under the day, so two dates beside each other don't meet. */
function stepMoment(atMs: number, phone: boolean): string {
    if (!phone) return formatWithCachedDateTimeFormatter(atMs, undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' });
    return `${formatWithCachedDateTimeFormatter(atMs, undefined, { weekday: 'short' })}\n${formatWithCachedDateTimeFormatter(atMs, undefined, { timeStyle: 'short' })}`;
}

function lastAskedWords(day: string | null, nowMs: number): string {
    if (day === null) return t('visitorVersions.notSeenYet');
    const today = new Date(nowMs).toISOString().slice(0, 10);
    if (day === today) return t('visitorVersions.lastAskedToday');
    if (day === new Date(nowMs - TEST_DAY_MS).toISOString().slice(0, 10)) return t('visitorVersions.lastAskedYesterday');
    return formatCalendarDate(new Date(`${day}T12:00:00`), undefined, nowMs);
}

const NO_GROUPS: readonly Readonly<{ id: string; name: string }>[] = [];
const NO_CLOSED: readonly DeploymentClosedEnvironmentView[] = [];
const NO_HISTORY: readonly DeploymentVersionHistoryView[] = [];

/** One flag: what it shows, who gets it in each Environment, and one line to move it on. */
export const DeploymentFlagView = React.memo(function DeploymentFlagView({ change, environmentId, actions, nowMs, onBack, onSelectEnvironment, closedEnvironments = NO_CLOSED, complete = closedEnvironments.length === 0, groups = NO_GROUPS, groupsAgain, onSetUpGroups, us, history = NO_HISTORY, historyAgain, code = null, pageChange, onWhy, onTryWithVisitors, onRemoveFromCode, guarding: looked, numbersComputer, onLookInto, onTurnOnInsights, making: made, onOpenPage, onOpenTest, onOpenApproval }: Readonly<{
    change: DeploymentChangeView;
    environmentId: string;
    actions: Pick<DeploymentVersionActions, 'setAudience' | 'moveStep' | 'turnOff' | 'save' | 'keepOnPurpose'>;
    nowMs: number;
    onBack: () => void;
    onSelectEnvironment: (environmentId: string) => void;
    closedEnvironments?: readonly DeploymentClosedEnvironmentView[];
    /** Every Environment of the app was read. */
    complete?: boolean;
    /** Groups the app itself knows. */
    groups?: readonly Readonly<{ id: string; name: string }>[];
    /** They couldn't be read; asks for them again. */
    groupsAgain?: () => void;
    /** The app never named a group: shows how its server can. */
    onSetUpGroups?: () => void;
    /** Who "us" is; undefined while they are read, null when that can't be said. */
    us?: FlagUs | null;
    history?: readonly DeploymentVersionHistoryView[];
    /** It couldn't be read; asks for it again. */
    historyAgain?: () => void;
    code?: readonly FlagCodeLine[] | null;
    /** It lies over the live page and isn't in the code. */
    pageChange?: FlagPageChange;
    onWhy?: () => void;
    /** Opens a test from who sees it now. */
    onTryWithVisitors?: () => void;
    onRemoveFromCode?: () => void;
    /** What a step can be checked with here; undefined while it is read, null where nothing can be read. */
    guarding?: Readonly<{ counted: boolean; numbers: TestStartNumbers | null | undefined }>;
    /** The computer that keeps the numbers, so that no step goes on or back by itself; null while it has no name. */
    numbersComputer?: string | null;
    /** An agent finds out why a step went back or has no numbers. */
    onLookInto?: () => void;
    onTurnOnInsights?: () => void;
    /** Where the change is being made and what comes next. */
    making?: TestMakingFacts;
    /** Opens the page so that it knows this person on this device. */
    onOpenPage?: () => void;
    onOpenTest: () => void;
    onOpenApproval: (approvalId: string) => void;
}>) {
    const version = change.environments.find((candidate) => candidate.environmentId === environmentId) ?? change.environments[0]!;
    const { theme } = useUnistyles();
    const phone = useNarrowPage();
    const backControl = usePageBackControl('visitor-flag.back', onBack, t('visitorVersions.flags'));
    const { busy, note, run, setNote } = useVersionEffect(version.environmentName, undefined, numbersComputer);
    const [choosing, setChoosing] = React.useState(false);
    const [draft, setDraft] = React.useState<FlagPlace | null>(null);
    /** A number tried with − and +; visitors get it only after Save. */
    const [number, setNumber] = React.useState<number | null>(null);
    React.useEffect(() => { setDraft(null); setNumber(null); }, [version.environmentId, version.revision]);
    const { audience, key, revision, choices } = version;
    const testRuns = versionTestHolds(version);
    // Until its name is read, an Environment is only an ID.
    const environmentRead = version.environmentName !== version.environmentId;
    const position = flagPosition(version);
    // What only the server asks for has nothing to see.
    const serverOnly = version.askedBy?.length === 1 && version.askedBy[0] === 'server';
    const named = hasNames(audience);
    const original = choices.find((choice) => choice.original) ?? choices[0]!;
    const changed = servedChoice(version) ?? original;
    const share = draft ? flagPlaceShare(draft) : version.off ? 0 : audience.share;
    // Once visitors get it or a test was started, that it is online is no news and starting no longer comes next.
    const making = made?.nextStep.kind === 'deployed' && (version.test || (!version.off && audience.share > 0)) ? { ...made, nextStep: { kind: 'none' as const } } : made;
    const startsHere = making?.nextStep.kind === 'deployed' && Boolean(making.nextStep.start);
    // A page changed by hand goes from its first visitors to everybody; the line still offers 50.
    const next = pageChange && !version.off && audience.share >= 10 && audience.share < 100 ? 'everybody' : FLAG_PLACES.find((place, index) => index > position) ?? null;
    const target = draft ?? next;

    const pick = (place: FlagPlace) => {
        setNote(null);
        setNumber(null);
        setDraft(FLAG_PLACES.indexOf(place) === position ? null : place);
    };
    const setChosen = (next: DeploymentVersionAudienceView) => void run('people', () => actions.setAudience({ environmentId: version.environmentId, key, expectedRevision: revision, audience: next }));
    /** Visitors by condition for whom it is off; only their saved rule knows who they are, so they can only be given it again. */
    const offConditions = [
        ...(version.offFor?.visitors ?? []).map((visitors) => ({ id: `visitors:${visitorSelectionKey(visitors)}`, name: conditionWords({ visitors: [visitors] })[0]!, visitors, restricted: undefined })),
        ...(version.offFor?.restricted ?? []).map((restricted) => ({ id: `restricted:${restricted.rule.id}`, name: conditionWords({ restricted: [restricted] })[0]!, visitors: undefined, restricted })),
    ];
    const choose = async (id: string) => {
        if (id === 'setUpGroups') {
            onSetUpGroups?.();
            return;
        }
        const base = version.off ? { us: false, people: [], groups: [], share: 0 } : audience;
        if (id === 'us') {
            setChosen({ ...base, us: !base.us });
            return;
        }
        const group = groups.find((candidate) => `group:${candidate.id}` === id);
        if (group) {
            setChosen({ ...base, groups: [...base.groups, group] });
            return;
        }
        const again = offConditions.find((entry) => entry.id === id);
        if (again) {
            setChosen({ ...base, ...(again.visitors ? { visitors: [...(base.visitors ?? []), again.visitors] } : { restricted: [...(base.restricted ?? []), again.restricted] }) });
            return;
        }
        const entered = (await Modal.prompt(t('visitorVersions.somebody'), t('visitorVersions.somebodyBody'), { confirmText: t('visitorVersions.somebodyAdd') }))?.trim();
        if (entered && !base.people.some((person) => person.id === entered)) setChosen({ ...base, people: [...base.people, { id: entered, name: null }] });
    };
    const chooseItems: DropdownMenuItem[] = [
        { id: 'us', title: t('visitorVersions.us'), checked: audience.us && !version.off, icon: <Icon name="user-circle" size={16} color={theme.colors.text.secondary} /> },
        ...groups.filter((group) => !audience.groups.some((chosen) => chosen.id === group.id)).map((group) => ({ id: `group:${group.id}`, title: group.name, icon: <Icon name="users" size={16} color={theme.colors.text.secondary} /> })),
        ...offConditions.map(({ id, name }) => ({ id, title: sentenceStart(name), icon: <Icon name="users" size={16} color={theme.colors.text.secondary} /> })),
        { id: 'person', title: t('visitorVersions.somebodyElse'), icon: <Icon name="user-plus" size={16} color={theme.colors.text.secondary} /> },
        ...(onSetUpGroups && groups.length === 0 ? [{ id: 'setUpGroups', title: t('visitorVersions.appGroups'), icon: <Icon name="users" size={16} color={theme.colors.text.secondary} /> }] : []),
    ];
    const typed = changed.value.kind === 'text' || changed.value.kind === 'number' ? changed.value : null;
    const saveValue = (value: Extract<DeploymentVersionView['choices'][number]['value'], { kind: 'number' | 'text' }>) => run('value', () => actions.save({ environmentId: version.environmentId, expectedRevision: revision, draft: { key, title: changeTitle(change), sentence: change.sentence,
        choices: choices.map((choice) => ({ id: choice.id, name: choice.name, sentence: choice.sentence, value: choice.id === changed.id ? value : choice.value })) } }));
    const tryNumber = (next: number) => {
        setNote(null);
        setDraft(null);
        setNumber(typed?.kind === 'number' && typed.number === next ? null : next);
    };
    const changeValue = async () => {
        if (!typed) return;
        const before = typed.kind === 'number' ? String(number ?? typed.number) : typed.text;
        const entered = (await Modal.prompt(t('visitorVersions.changeValue'), changeTitle(change), { defaultValue: before, confirmText: t(typed.kind === 'number' ? 'common.done' : 'common.save') }))?.trim();
        if (!entered || entered === before) return;
        if (typed.kind === 'text') {
            await saveValue({ kind: 'text', text: entered });
            return;
        }
        const next = Number(entered.replace(',', '.'));
        if (Number.isFinite(next)) tryNumber(next);
        else setNote({ tone: 'refused', text: t('visitorVersions.notANumber') });
    };
    // A page changed by hand has a line of its own, and an older Home can't look after a step.
    const guarding = pageChange || !version.supportsStepGuards ? undefined : looked;
    const numbers = guarding?.numbers;
    const { choices: guardChoices, usual } = React.useMemo(() => flagGuardChoices(numbers), [numbers]);
    const titles = React.useMemo(() => guardTitles(version, looked?.numbers), [looked?.numbers, version]);
    // The first step is looked after without asking, as soon as it is known what can be.
    const unasked = guarding?.counted && !version.steps ? usual : [];
    const setLine = (next: DeploymentVersionAudienceView, chosen?: Readonly<{ guards?: FlagGuards; automatic?: boolean }>) =>
        actions.setAudience({ environmentId: version.environmentId, key, expectedRevision: revision, ...planDeploymentVersionAudienceMove(version, next, chosen) });
    const apply = (place: FlagPlace) => void run('audience', async () => {
        if (place === 'nobody') return actions.turnOff({ environmentId: version.environmentId, key, expectedRevision: revision });
        const next = audienceAt(place, audience);
        const saved = version.steps;
        if (saved && saved.activeIndex !== null && next.share === saved.percents[saved.activeIndex + 1]) {
            return actions.moveStep({ environmentId: version.environmentId, key, expectedRevision: revision, direction: 'on' });
        }
        return setLine(next, unasked.length > 0 ? { guards: unasked } : undefined);
    }).then((result) => {
        // Nobody asked for the check, so the step itself isn't held up by it.
        if (unasked.length > 0 && result?.status === 'refused' && result.reason === 'stepCheckAway') return run('audience', () => setLine(audienceAt(place, audience), { guards: [] }))
            .then((again) => { if (again?.status === 'done') setNote(versionEffectNote(result, version.environmentName, undefined, numbersComputer)); });
    });
    // The Home keeps the version and the share from before the last step. Going back to nobody is Turn off.
    const earlier = version.steps?.restore ?? null;
    const before = { ...audience, share: earlier?.kind === 'everyone' ? 100 : earlier?.kind === 'share' ? earlier.percent : 0 };
    const goBack = earlier && !version.off && !testRuns && !draft && number === null && (before.share > 0 || hasChosen(before)) ? () => void run('back', () =>
        actions.moveStep({ environmentId: version.environmentId, key, expectedRevision: revision, direction: 'back' })) : null;
    const production = change.environments.find((candidate) => candidate.production && candidate.environmentId !== version.environmentId);
    const copyToProduction = async (to: DeploymentVersionView) => {
        const sameChosen = sameDeploymentVersionAudience(
            { off: false, audience: { ...to.audience, share: 0 }, offFor: to.offFor },
            { off: false, audience: { ...audience, share: 0 }, offFor: version.offFor });
        const who = sameChosen ? audienceWords : chosenAudienceWords;
        const confirmed = await Modal.confirm(t('visitorVersions.copyToProduction'), changeTitle(change), {
            confirmText: t('visitorVersions.copyToProduction'),
            facts: [{ label: to.environmentName, value: `${who(to)} → ${who(version)}` }],
        });
        if (confirmed) await run('copy', () => version.off
            ? actions.turnOff({ environmentId: to.environmentId, key, expectedRevision: to.revision })
            : actions.setAudience({ environmentId: to.environmentId, key, expectedRevision: to.revision, audience, copyFromEnvironmentId: version.environmentId }));
    };
    const menu: PageHeaderMenuAction[] = [];
    const tidy = flagTidy(change, nowMs, complete);
    const copyTo = production?.mayChange && !version.production && !testRuns && !draft && !versionTestHolds(production) && !sameDeploymentVersionAudience(production, version) ? production : null;
    // Everybody has it for good: what is left to do is the old code.
    const removes = onRemoveFromCode && tidy === 'removable' && !pageChange && !draft && !copyTo && !version.off && audience.share >= 100 ? onRemoveFromCode : null;
    if (onTryWithVisitors && !testRuns && !startsHere) menu.push({ id: 'try', testID: 'visitor-flag.try', title: `${t('visitorVersions.tryWithVisitors')}…`, subtitle: t('visitorVersions.tryHint'), onSelect: onTryWithVisitors });
    if (onRemoveFromCode && tidy === 'removable') menu.push({ id: 'remove', testID: 'visitor-flag.remove', title: t('visitorVersions.removeFromCode'), onSelect: onRemoveFromCode });
    const kept = flagKeptEnvironments(change);
    const isKept = kept.length > 0;
    const keepTargets = isKept ? kept.filter(candidate => candidate.mayChange) : [version];
    if (tidy || isKept) menu.push({ id: 'keep', testID: 'visitor-flag.keep', title: t('visitorVersions.keepOnPurpose'), checked: isKept,
        disabled: !version.mayChange || keepTargets.length === 0, onSelect: async () => {
            let effectEnvironment = version.environmentName;
            const result = await run('keep', async () => {
                for (const target of keepTargets) {
                    const result = await actions.keepOnPurpose({ environmentId: target.environmentId,
                        key: target.key, expectedRevision: target.revision, keep: !isKept });
                    if (result.status !== 'done') {
                        effectEnvironment = target.environmentName;
                        return result;
                    }
                }
                return { status: 'done' };
            });
            if (result && effectEnvironment !== version.environmentName) setNote(versionEffectNote(result, effectEnvironment));
        } });
    const somebody = testRuns || share >= 100 ? null : (
        <DropdownMenu testID="visitor-flag.people" open={choosing} onOpenChange={setChoosing} items={chooseItems} selectedId="" matchTriggerWidth={false} onSelect={(id) => { setChoosing(false); void choose(id); }}
            trigger={({ toggle }) => <TextLinkButton testID="visitor-flag.people" icon="plus" label={t('visitorVersions.somebody')} disabled={busy !== null} onPress={toggle} />} />
    );

    const environments = change.environments.length + closedEnvironments.length > 1 ? (
        <SegmentedTabBar<string> testIDPrefix="visitor-flag.environment" activeTabId={version.environmentId} onSelectTab={onSelectEnvironment} segmentSizing="content"
            accessibilityLabel={t('projects.deployments.environments')}
            tabs={[...change.environments, ...closedEnvironments].sort((a, b) => Number(b.production) - Number(a.production)).map((candidate) => ({ id: candidate.environmentId, label: candidate.environmentName }))} />
    ) : null;
    const tested = offInTest(version);
    const turnsOff = removes || (version.off && !tested) || (position === 0 && !testRuns && !tested) ? null : {
        testID: 'visitor-flag.off', title: t('visitorVersions.turnOff'), loading: busy === 'off',
        onPress: () => void run('off', () => actions.turnOff({ environmentId: version.environmentId, key, expectedRevision: revision })),
    };
    const shown = draft ? audienceAt(draft, audience) : audience;
    const names = [...(shown.us ? [t(named ? 'visitorVersions.us' : 'visitorVersions.onlyUs')] : []), ...shown.people.map((person) => person.name ?? person.id), ...shown.groups.map((group) => group.name)];
    const people = (draft || !version.off) ? chosenWords(names, shown) || null : null;
    // Before its first day a test changes nothing for anybody. Past its result date a test gives everybody the original until somebody chooses.
    const tests = !testRuns || version.test?.state === 'planned' ? null : version.test?.state === 'decide' ? 0 : version.test?.shares.find((part) => part.versionId === changed.id)?.percent ?? null;
    const ofThoseInTest = tests !== null && version.test?.state !== 'decide' && testLeavesSomeOut(version);
    const inTestWords = (count: number) => ofThoseInTest ? shareLine(count, true, true).text : t('visitorVersions.ofHundred', { count });
    const originalLabel = t(tests === null && share >= 100 ? 'visitorVersions.before' : 'visitorVersions.today');
    const sides = tests !== null ? [
        { choice: original, who: inTestWords(100 - tests), count: 100 - tests },
        { choice: changed, who: inTestWords(tests), count: tests },
    ] : [
        { choice: original, who: share >= 100 ? t('visitorVersions.nobody') : share > 0 ? t('visitorVersions.ofHundred', { count: 100 - share }) : t('visitorVersions.everybody'), count: 100 - share },
        { choice: changed, who: share >= 100 ? t('visitorVersions.everybody') : share > 0 ? t('visitorVersions.ofHundred', { count: share }) : people ?? t('visitorVersions.nobody'), count: share },
    ];
    // A number is its own picture, so its side is only named as now and new.
    const numberName = (isNow: boolean) => t(isNow ? phone ? 'visitorVersions.audienceNow' : 'visitorVersions.asNow' : phone ? 'visitorVersions.newOne' : 'visitorVersions.newNumber');
    const nameOf = (choice: (typeof choices)[number]) => choice.value.kind === 'number' && !versionName(choice) && (choice.original || choice === changed) ? numberName(choice.original) : pageChange && phone ? t(choice.original ? 'visitorVersions.today' : 'visitorVersions.newOne') : pageChange ? t(choice.original ? 'pageEditor.pictureToday' : 'pageEditor.pictureNew') : versionName(choice) || (choice.original ? originalLabel : t('visitorVersions.newOne'));
    // Only we, or whom we chose by name, get it.
    const chosenOnly = !version.off && position === 1;
    const earlierAt = goBack && before.share > 0 && earlier && earlier.kind !== 'off' && earlier.versionId !== changed.id ? choices.findIndex((choice) => choice.id === earlier.versionId) : -1;
    const backLabel = `${backWords(before)}${choices[earlierAt] ? ` (${versionName(choices[earlierAt]) || versionLetter(earlierAt)})` : ''}`;
    // What a code flag does now is said out loud; a page changed by hand only while some get it. Everything else is a hint.
    const quiet = draft !== null || number !== null || testRuns || removes !== null || copyTo !== null || (pageChange !== undefined && (share <= 0 || share >= 100));
    const pageMore = pageChange && !testRuns && !draft && share > 0 && share < 100 ? pageChange : null;
    const grow = phone ? styles.grow : undefined;
    const effect = target ? flagPlaceEffect(target, audience) : null;
    const testUntil = version.test?.state === 'running' ? version.test.resultOnMs : null;
    const testStarts = version.test?.state === 'planned' ? testProgressWords(version.test, version.serving, nowMs) : null;
    const oldName = versionName(original);
    const old = nameInSentence(original);
    const some = !version.off && !testRuns && audience.share > 0 && audience.share < 100;
    const byItself = !testRuns && goesOnByItself(version);
    // A share between the places, or one with groups, has no steps to look after.
    const guarded = some && guarding?.counted && numbers !== null && !draft && number === null && planDeploymentVersionAudienceMove(version, audience).steps ? guarding : null;
    const uncounted = some && guarding?.counted === false && !draft && number === null;
    const dueAtMs = byItself && !draft && version.steps?.hold !== 'evidence_gap' && version.steps?.hold !== 'evidence_unavailable' ? version.steps?.dueAtMs ?? 0 : 0;
    /** When it comes to a place by itself; each step waits a day. */
    const comesAt = (index: number) => dueAtMs > nowMs && index > position
        ? stepMoment(dueAtMs + (index - Math.floor(position) - 1) * TEST_DAY_MS, phone) : null;
    // While the change isn't online yet, that is the page's one button; moving the line makes that press the main one again.
    const nextStep = making && !draft ? testNextStepAction(making.nextStep) : undefined;
    const notes: VersionNote[] = [];
    if (groupsAgain) notes.unshift({ id: 'groups', icon: 'warning-circle', text: t('visitorVersions.groupsNotRead'), action: { label: t('common.retry'), onPress: groupsAgain } });
    // Somebody chosen by name can keep a third version, which the two pictures don't show.
    for (const rule of version.serving.rules) {
        if (rule.off || rule.versionId === changed.id || rule.versionId === original.id) continue;
        const at = choices.findIndex((choice) => choice.id === rule.versionId);
        notes.unshift({ id: `other:${rule.id}`, icon: 'users', text: `${sentenceStart(ruleWords(rule, version))}: ${(choices[at] && versionName(choices[at])) || versionLetter(at)}` });
    }
    const offFor = offForWords(version);
    if (uncounted) notes.unshift({ id: 'insights', icon: 'chart-line', text: t('visitorVersions.guardInsightsOff'), ...(onTurnOnInsights ? { action: { label: t('visitorVersions.turnOnInsights'), onPress: onTurnOnInsights } } : {}) });
    if (offFor) notes.unshift({ id: 'offFor', icon: 'minus-circle', text: t('visitorVersions.offForLine', { who: offFor }) });
    if (testRuns) notes.unshift({ id: 'off', icon: 'arrow-counter-clockwise', text: t(version.off ? 'visitorVersions.offBackAll' : 'visitorVersions.offBackThese') });
    if (onOpenPage && audience.us && !version.off && !testRuns && audience.share < 100) notes.unshift({ id: 'known', icon: 'user-circle', text: t('visitorVersions.openOnce'), ...(pageChange ? { action: { label: t('visitorVersions.openToLook'), onPress: onOpenPage } } : {}) });
    return (
        <NavigationBackChromeProvider control={backControl}>
            <ItemList testID="visitor-flag" pageColumn="wide">
                <PageHeader testID="visitor-flag.header" title={changeTitle(change)} alwaysShowTitle alwaysShowBack
                    {...(change.sentence ? { description: change.sentence } : {})}
                    {...(phone ? turnsOff ? { primaryAction: { ...turnsOff, presentation: 'secondary' as const } } : {}
                        : { actionsPlacement: 'page' as const, actions: <>{somebody}{environments}{turnsOff ? <RoundButton testID={turnsOff.testID} display="secondary" title={turnsOff.title} loading={turnsOff.loading} onPress={turnsOff.onPress} /> : null}</>, ...(nextStep ? { primaryAction: nextStep } : {}) })}
                    {...(menu.length > 0 ? { menu: <PageHeaderMenu testID="visitor-flag.menu" actions={menu} /> } : {})} />
                <ItemGroup surface="none" header="none"><BareSectionContent>
                    <View style={styles.page}>
                        <FlagGuardBand version={version} nowMs={nowMs} titles={titles} old={old} onLookInto={onLookInto} />
                        {phone && (environments || somebody) ? <View style={styles.headPhone}>{environments}{somebody}</View> : null}
                        <VersionEffectLine note={note} onOpenApproval={onOpenApproval} />
                        {making ? <TestNextStepLine making={making} startable={Boolean(onTryWithVisitors) && !testRuns} action={phone ? nextStep : undefined} /> : null}
                        <FlagPanel sides={sides.map(({ choice, who }) => ({ choice, who, whoWraps: ofThoseInTest, name: nameOf(choice), ...(choice === changed && number !== null ? { choice: { ...choice, value: { kind: 'number' as const, number } } } : {}),
                            control: choice === changed && !choice.original && typed?.kind === 'number' && !testRuns ? <NumberStepper testID="visitor-flag.number" label={changeTitle(change)} value={number ?? typed.number} disabled={busy !== null} onChange={tryNumber} onType={() => void changeValue()} /> : null, below: <>
                            {choice === changed && !choice.original && typed?.kind === 'text' && !testRuns ? <TextLinkButton testID="visitor-flag.value" label={t('visitorVersions.changeValue')} disabled={busy !== null} onPress={() => void changeValue()} /> : null}
                            {making ? <VersionDesignLink links={making.links} versionId={choice.id} /> : null}
                        </> }))}>
                            {testRuns ? null : <CrowdFaces us={us} end={shown.us && (draft !== null || !version.off) || share >= 100} gapPx={phone ? SIDE_GAP_PHONE_PX : SIDE_GAP_PX} phone={phone}>
                                {draft || !version.off ? <FlagFaces audience={shown} disabled={busy !== null || draft !== null} phone={phone}
                                    onRemove={setChosen} /> : null}
                            </CrowdFaces>}
                            <Crowd count={sides[1]!.count} gapPx={phone ? SIDE_GAP_PHONE_PX : SIDE_GAP_PX} phone={phone} />
                            {testRuns ? null : (
                                <View style={styles.line}>
                                    <View style={phone ? styles.trackPhone : styles.track}>
                                        <Slider stops testID="visitor-flag.line" min={0} max={FLAG_PLACES.length - 1} step={1} value={draft ? FLAG_PLACES.indexOf(draft) : position}
                                            onValueChange={(value) => pick(FLAG_PLACES[Math.round(value)]!)} disabled={busy !== null}
                                            accessibilityLabel={t('visitorVersions.whoSees', { name: changeTitle(change) })} formatValueText={(value) => flagPlaceName(FLAG_PLACES[Math.round(value)]!, named)} />
                                    </View>
                                    <View style={[phone ? styles.placesPhone : styles.places, dueAtMs > nowMs ? phone ? styles.placesDatedPhone : styles.placesDated : null]}>
                                        {FLAG_PLACES.map((place, index) => {
                                            const now = draft ? draft === place : position === index;
                                            const comes = comesAt(index);
                                            return (
                                                <Pressable key={place} testID={`visitor-flag.place.${place}`} accessibilityRole="button" accessibilityState={{ selected: now }}
                                                    disabled={busy !== null} onPress={() => pick(place)}
                                                    accessibilityLabel={[flagPlaceName(place, named), comes?.replace('\n', ' ')].filter(Boolean).join(', ')} style={[styles.place, { left: `${index * 25}%` }]}>
                                                    <Text variant="body" emphasis="medium" style={{ color: now ? theme.colors.text.primary : theme.colors.text.secondary }} numberOfLines={1}>{flagPlaceName(place, named, phone)}</Text>
                                                    {comes ? <Text testID={`visitor-flag.comes.${place}`} variant="meta" style={[styles.comes, phone ? null : styles.comesWide, !phone && place === 'everybody' ? styles.comesLast : null]} numberOfLines={phone ? 2 : 1}>{comes}</Text> : null}
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                </View>
                            )}
                            <View style={styles.footer}>
                            <View style={[styles.foot, phone ? styles.footPhone : null]}>
                                {guarded ? <FlagGuardSentence version={version} choices={guardChoices} titles={titles} old={old}
                                    onChange={({ guards, automatic }) => void run('steps', () => setLine(audience, { guards, automatic }))} />
                                : <Text testID="visitor-flag.sentence" variant={quiet ? 'body' : 'reading'} style={[styles.sentence, quiet ? styles.sentenceQuiet : null]}>
                                    {tested ? t('visitorVersions.offTestRuns') : testStarts ? testStarts : testRuns ? [!environmentRead ? null : testUntil === null ? t('visitorVersions.testDecides', { environment: version.environmentName })
                                        : t('visitorVersions.testDecidesUntil', { environment: version.environmentName, when: formatCalendarDate(new Date(testUntil), undefined, nowMs) }),
                                        version.steps?.advance === 'automatic' && stepLooksOn(version) ? t('visitorVersions.guardAfterTest') : null].filter(Boolean).join(' ') || '\u00a0'
                                        : removes ? `${t('visitorVersions.everybodySince', { when: formatCalendarDate(new Date(version.publishedAtMs ?? version.changedAtMs), undefined, nowMs) })} ${oldName ? t('visitorVersions.oldInCode', { name: oldName }) : t('visitorVersions.oldOneInCode')}`
                                        : number !== null ? t('visitorVersions.numberDraft') : draft && effect ? effect.sentence : pageChange && position <= 1 ? t(chosenOnly ? 'visitorVersions.lookAsThey' : 'visitorVersions.keptHere') : pageChange && share >= 100 ? t('visitorVersions.everybodyOnPage') : position === 0 ? t(serverOnly ? 'visitorVersions.offLineServer' : 'visitorVersions.offLine') : position <= 1 ? t(!audience.us ? 'visitorVersions.onlyChosen' : 'visitorVersions.lookFirst') : share >= 100 ? t('visitorVersions.everybodyNow') : pageChange ? t('visitorVersions.pullShare', { count: share }) : uncounted ? t(version.steps?.advance === 'automatic' ? 'visitorVersions.uncountedStaysAuto' : 'visitorVersions.uncountedStays', { count: share }) : t('visitorVersions.goesOn')}
                                </Text>}
                                {testRuns ? <RoundButton testID="visitor-flag.test" display="secondary" title={t('visitorVersions.openTest')} leading={<Icon name="flask" size={16} />} onPress={onOpenTest} />
                                    : number !== null ? <View style={phone ? styles.buttonsPhone : styles.buttons}>
                                        <RoundButton testID="visitor-flag.undo" style={grow} display="inverted" title={t('visitorVersions.pullBack')} disabled={busy !== null} onPress={() => setNumber(null)} />
                                        <RoundButton testID="visitor-flag.save" style={grow} title={t('common.save')} loading={busy === 'value'} onPress={() => void saveValue({ kind: 'number', number })} />
                                    </View> : <View style={phone ? styles.buttonsPhone : styles.buttons}>
                                        {pageChange ? pageChange.onLook && !draft && chosenOnly ? <RoundButton testID="visitor-flag.look" style={grow} display="secondary" title={t('visitorVersions.lookAsVisitor')} leading={<Icon name="eye" size={16} />} onPress={pageChange.onLook} /> : null
                                            : onOpenPage && !draft && audience.us && !version.off && audience.share < 100 ? <RoundButton testID="visitor-flag.openPage" style={grow} display="secondary" title={t('visitorVersions.openToLook')} onPress={onOpenPage} /> : null}
                                        {pageChange?.onMakePartOfCode && !draft && share >= 100 ? <RoundButton testID="visitor-flag.partOfCode" style={grow} display="secondary" title={t('visitorVersions.makePartOfCode')} onPress={pageChange.onMakePartOfCode} /> : null}
                                        {draft ? <RoundButton testID="visitor-flag.undo" style={grow} display="inverted" title={t('visitorVersions.pullBack')} disabled={busy !== null} onPress={() => setDraft(null)} /> : null}
                                        {copyTo ? <RoundButton testID="visitor-flag.copy" style={grow} display="secondary" title={t('visitorVersions.copyToProduction')} loading={busy === 'copy'} onPress={() => void copyToProduction(copyTo)} />
                                            : removes ? <RoundButton testID="visitor-flag.removeOld" style={grow} title={t('visitorVersions.removeFromCode')} onPress={removes} />
                                            : target && effect && (draft || !byItself) ? <RoundButton testID="visitor-flag.apply" style={grow} display={!draft && (nextStep || making?.nextStep.kind === 'running' || position === 0 || (share <= 0 && !audience.us)) ? 'secondary' : 'default'} title={effect.button} loading={busy === 'audience'} disabled={guarding?.counted === true && numbers === undefined && !version.steps} onPress={() => apply(target)} /> : null}
                                    </View>}
                            </View>
                            {pageMore || (goBack && !removes) ? <View style={[styles.beyond, phone ? styles.beyondPhone : null]}>
                                {goBack && !removes ? <TextLinkButton testID="visitor-flag.back-to" icon="arrow-counter-clockwise" label={backLabel} disabled={busy !== null} onPress={goBack} /> : null}
                                {pageMore?.onLook ? <TextLinkButton testID="visitor-flag.look" icon="eye" label={t('visitorVersions.lookAsVisitor')} onPress={pageMore.onLook} /> : null}
                                {pageMore && onTryWithVisitors ? <TextLinkButton testID="visitor-flag.compare" icon="flask" label={t('visitorVersions.compareToday')} onPress={onTryWithVisitors} /> : null}
                            </View> : null}
                            </View>
                        </FlagPanel>
                        {testRuns || draft || (uncounted && version.steps?.hold !== 'restored') ? null : <FlagGuardReport version={version} nowMs={nowMs} titles={titles} onLookInto={onLookInto} onTryWithVisitors={startsHere ? undefined : onTryWithVisitors} />}
                        {made ? <TestLinks links={testMakingLinks(made)} /> : null}
                        <VersionNotes notes={notes} />
                        <FlagAbout history={history} historyAgain={historyAgain} code={code} page={pageChange} asked={!environmentRead ? null : { where: version.environmentName, when: lastAskedWords(version.lastAskedOnDay, nowMs) }} flagKey={key} nowMs={nowMs} onWhy={onWhy} eventTitles={titles} />
                    </View>
                </BareSectionContent></ItemGroup>
            </ItemList>
        </NavigationBackChromeProvider>
    );
});

const styles = StyleSheet.create((theme) => ({
    page: { gap: theme.space.s24, paddingTop: theme.space.s16, paddingBottom: theme.space.s40 },
    headPhone: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s12 },
    line: { gap: 0 },
    footer: { gap: theme.space.s8 },
    beyond: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s24, rowGap: theme.space.s8 },
    beyondPhone: { columnGap: theme.space.s12 },
    // The thumb's own margin inside the slider is 9.
    track: { marginHorizontal: 25 },
    trackPhone: { marginHorizontal: 11 },
    places: { height: 32, marginHorizontal: 34 },
    placesPhone: { height: 32, marginHorizontal: 20 },
    placesDated: { height: 48 },
    placesDatedPhone: { height: 62 },
    comes: { color: theme.colors.text.secondary, textAlign: 'center' },
    comesWide: { width: 140 },
    // The last date stays inside the panel.
    comesLast: { right: 14 },
    place: { position: 'absolute', top: 0, width: 120, marginLeft: -60, minHeight: 32, alignItems: 'center', paddingVertical: theme.space.s2 },
    foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s16, borderTopWidth: 1, borderTopColor: theme.colors.border.divider, paddingTop: theme.space.s14 },
    footPhone: { flexDirection: 'column', alignItems: 'stretch' },
    sentence: { flex: 1, color: theme.colors.text.primary },
    sentenceQuiet: { color: theme.colors.text.secondary },
    // Beside each other; a long word takes its own row.
    buttonsPhone: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.space.s10 },
    grow: { flexGrow: 1 },
    buttons: { flexDirection: 'row', gap: theme.space.s8, justifyContent: 'flex-end' },
}));
