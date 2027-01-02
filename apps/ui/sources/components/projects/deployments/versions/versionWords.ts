import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';
import type { DeploymentVersionRuleV1 } from '@happier-dev/protocol';
import type { DeploymentVersionVisitorSelectionV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { joinList } from '@/utils/text/joinList';

import type { DeploymentChangeView, DeploymentVersionChoiceView, DeploymentVersionTestView, DeploymentVersionView } from './deploymentVersionViews';
import { hasNames } from './flagPlaces';
import { hasPicturePlace } from './versionPictureBinding';

/** Two to twelve as a word, as prose writes them. */
export function countWord(count: number): string {
    return t('visitorVersions.smallNumbers').split(' ')[count - 2] ?? formatWithCachedNumberFormatter(count);
}

export function sentenceStart(words: string): string {
    return words.charAt(0).toLocaleUpperCase() + words.slice(1);
}

/** A, B, C for everything beside today's version. */
export function versionLetter(index: number): string {
    return String.fromCharCode(64 + index);
}

/** The page a test is on, as the list and its filter name it. */
export function testPagePath({ pageAddress }: Pick<DeploymentVersionView, 'pageAddress'>): string | null {
    return pageAddress ? new URL(pageAddress).pathname : null;
}

/** An experiment calls what it makes in the code by its ID. */
export function versionCodeIsId({ id, value }: Pick<DeploymentVersionChoiceView, 'id' | 'value'>): boolean {
    return value.kind === 'branch' && value.name === id;
}

/** A page's address and an ID in the code say nothing to anybody, so without a name such a version is only new, or the original. */
export function versionValueWords({ value, codeIsId, original }: Pick<DeploymentVersionChoiceView, 'value'> & Partial<Pick<DeploymentVersionChoiceView, 'codeIsId' | 'original'>>): string {
    switch (value.kind) {
        case 'text': return value.text;
        case 'number': return formatWithCachedNumberFormatter(value.number);
        case 'branch': return !codeIsId ? value.name : t(original ? 'visitorVersions.original' : 'visitorVersions.newOne');
        case 'page': return t(original ? 'visitorVersions.original' : 'visitorVersions.newOne');
    }
}

/** What a version is called: its own name, or its words where no picture already shows them. */
export function versionName(version: DeploymentVersionChoiceView): string {
    if (version.name) return version.name;
    if (!hasPicturePlace(version)) return '';
    if (version.original) return t('visitorVersions.original');
    return versionValueWords(version);
}

export function versionSpokenName(version: DeploymentVersionChoiceView, index: number): string {
    const words = versionName(version) || versionValueWords(version);
    return [version.original ? t('visitorVersions.today') : versionLetter(index), words].filter(Boolean).join('. ');
}

/** A version in a sentence, away from its picture. Of several new ones without a name, its letter says which. */
export function versionNameAlone(version: DeploymentVersionChoiceView, choices: readonly DeploymentVersionChoiceView[]): string {
    const onlyNew = !version.name && !version.original && (version.codeIsId === true || version.value.kind === 'page');
    return onlyNew && choices.filter((choice) => !choice.original).length > 1 ? versionSpokenName(version, choices.indexOf(version)) : versionName(version) || versionValueWords(version);
}

export function changeTitle(change: Pick<DeploymentChangeView, 'title' | 'key'>): string {
    return change.title?.trim() || change.key;
}

export function versionTestRuns(version: DeploymentVersionView): boolean {
    const state = version.test?.state;
    return state === 'running' || state === 'lastVisitors';
}

/** A test holds the rule: it is planned, it runs, or its result waits for somebody to choose. */
export function versionTestHolds(version: DeploymentVersionView): boolean {
    return versionTestRuns(version) || version.test?.state === 'planned' || version.test?.state === 'decide';
}

/** Off, while a test still decides for the people it runs on. */
export function offInTest(version: DeploymentVersionView): boolean {
    return version.off && versionTestRuns(version);
}

/** They came from no other site, and that is no name of a source. */
export function directVisitors(visitors: DeploymentVersionVisitorSelectionV1): boolean {
    return 'source' in visitors && visitors.source === ANALYTICS_DIRECT_SOURCE_KEY;
}

/** Visitors chosen by what they use or where they come from, inside a sentence. */
export function visitorsWords(visitors: DeploymentVersionVisitorSelectionV1): string {
    if ('device' in visitors) return t(visitors.device === 'phones' ? 'visitorVersions.peopleOnPhones' : 'visitorVersions.peopleOnComputers');
    if (directVisitors(visitors)) return t('visitorVersions.peopleTypedIn');
    return 'source' in visitors ? t('visitorVersions.peopleFrom', { source: visitors.source }) : t('visitorVersions.peopleFromCampaign', { campaign: visitors.campaign });
}

/** Visitors an audience has by what they use, where they come from or a group of theirs, each as it stands inside a sentence. */
export function conditionWords({ visitors, restricted }: Pick<DeploymentVersionView['audience'], 'visitors' | 'restricted'>): string[] {
    return [...(visitors ?? []).map(visitorsWords), ...(restricted ?? []).map(({ rule, groups }) => restrictedRuleWords(rule, groups))];
}

/** Names first, then chosen visitors, standing by themselves. */
export function chosenWords(names: readonly string[], audience: Pick<DeploymentVersionView['audience'], 'visitors' | 'restricted'>): string {
    const words = [...names, ...conditionWords(audience)].join(', ');
    return names.length > 0 ? words : sentenceStart(words);
}

/** Who a rule reaches, in the fewest words. */
export function whoWords(audience: DeploymentVersionView['audience']): string {
    if (audience.restricted?.length) return audienceNames(audience, true) ?? '';
    const named = audience.people.length + audience.groups.length + (audience.visitors?.length ?? 0);
    if (audience.share >= 100) return t('visitorVersions.everybody');
    if (audience.share > 0) return t('visitorVersions.ofHundred', { count: audience.share });
    if (audience.us && named === 0) return t('visitorVersions.onlyUs');
    if (!audience.us && audience.people.length === 0 && named > 0) return chosenWords(audience.groups.map((group) => group.name), audience);
    return t(named > 0 ? 'visitorVersions.byName' : 'visitorVersions.nobody');
}

/** Going back to an earlier audience, as the button and the history both say it. */
export function backWords(audience: DeploymentVersionView['audience']): string {
    if (audience.share >= 100) return t('visitorVersions.backToEverybody');
    if (audience.share > 0) return t('visitorVersions.backToShare', { count: audience.share });
    if (hasNames(audience)) return t('visitorVersions.backToChosen');
    return t(audience.us ? 'visitorVersions.backToUs' : 'visitorVersions.backToNobody');
}

/** Who gets the changed version, in the fewest words. */
export function audienceWords(version: DeploymentVersionView): string {
    if (versionTestHolds(version) && version.test?.state !== 'planned') return t(version.off ? 'visitorVersions.offInTest' : 'visitorVersions.inTest');
    return version.off ? t('visitorVersions.nobody') : whoWords(version.audience);
}

/** Who one rule is for, inside a sentence. */
export function ruleWords(rule: DeploymentVersionRuleV1, version: Pick<DeploymentVersionView, 'audience' | 'offFor' | 'serving'>, otherGroups: DeploymentVersionView['audience']['groups'] = []): string {
    const known = [version.audience, ...(version.offFor ? [version.offFor] : [])];
    const groups = [...known.flatMap(audience => [...audience.groups, ...(audience.restricted?.flatMap(entry => entry.groups) ?? [])]), ...otherGroups];
    const people = known.flatMap(audience => audience.people);
    if (rule.within) return restrictedRuleWords(rule, groups, people);
    const nameOf = (entries: typeof people, id: string) => entries.find(entry => entry.id === id)?.name ?? id;
    switch (rule.kind) {
        case 'team': return t('visitorVersions.us');
        case 'person': return joinList(rule.personIds.map(id => nameOf(people, id)));
        case 'visitors': return visitorsWords(rule.visitors);
        case 'group': return joinList(rule.groupIds.map(id => nameOf(groups, id)));
        case 'share': return t('visitorVersions.ofHundred', { count: rule.percent });
        case 'everyone': return t(version.serving.rules.length > 1 ? 'visitorVersions.everybodyElse' : 'visitorVersions.everybody');
    }
}

/**
 * Who has each version while no test shares them out, or null for a version nobody has. The tested rule gives `leftId`,
 * what its test leaves it; the others give what they gave before.
 */
export function whoHasWords(version: Pick<DeploymentVersionView, 'audience' | 'offFor' | 'serving'>, leftId: string): (versionId: string) => string | null {
    const { rules, test, originalVersionId } = version.serving;
    const given = rules.map((rule) => ({ rule, everybody: !rule.within && (rule.kind === 'everyone' || (rule.kind === 'share' && rule.percent === 100)),
        versionId: rule.id === test?.ruleId || rule.id === test?.continuedShareRuleId ? leftId : rule.off ? originalVersionId : rule.versionId }));
    const restId = given.find(({ everybody }) => everybody)?.versionId ?? (given.length > 0 ? originalVersionId : leftId);
    const some = given.filter(({ everybody, versionId }) => !everybody && versionId !== restId);
    return (versionId) => {
        if (versionId === restId) return t(some.length > 0 ? 'visitorVersions.everybodyElse' : 'visitorVersions.everybody');
        const words = some.flatMap((entry) => entry.versionId === versionId ? [ruleWords(entry.rule, version)] : []);
        return words.length > 0 ? sentenceStart(joinList(words)) : null;
    };
}

type Scope = NonNullable<DeploymentVersionRuleV1['within']>['scopes'][number];

/** Every condition a rule sets, its own kind's and those it was kept within: whoever it is for meets them all. */
export function ruleScopes(rule: DeploymentVersionRuleV1): readonly Scope[] {
    return [...(rule.kind === 'group' ? [{ groupIds: rule.groupIds }] : rule.kind === 'visitors' ? [{ visitors: rule.visitors }] : []), ...(rule.within?.scopes ?? [])];
}

/** The kinds of visitors a rule is only for. */
export const ruleVisitors = (rule: DeploymentVersionRuleV1) => ruleScopes(rule).flatMap((scope) => 'visitors' in scope ? [scope.visitors] : []);

/** Who a rule with several conditions is for, as one phrase: "phones in Group A who came from the campaign spring". */
function restrictedRuleWords(rule: DeploymentVersionRuleV1, groups: DeploymentVersionView['audience']['groups'], people: DeploymentVersionView['audience']['people'] = []): string {
    const scopes = ruleScopes(rule);
    const groupNames = scopes.flatMap((scope) => 'groupIds' in scope ? [testGroupWords(scope.groupIds, groups)] : []);
    const visitors = ruleVisitors(rule);
    const device = visitors.flatMap((selection) => 'device' in selection ? [selection.device] : [])[0];
    const origins = visitors.filter((selection) => !('device' in selection));
    const named = rule.kind === 'team' ? t('visitorVersions.us')
        : rule.kind === 'person' ? joinList(rule.personIds.map((id) => people.find((person) => person.id === id)?.name ?? id))
        : rule.kind === 'share' && rule.percent < 100 ? t('visitorVersions.scopedShare', { count: rule.percent }) : null;
    const who = named ?? (device === undefined ? t('visitorVersions.scopedPeople')
        : groupNames.length === 0 ? visitorsWords({ device }) : t(device === 'phones' ? 'visitorVersions.scopedPhones' : 'visitorVersions.scopedComputers'));
    const conditions = [
        ...groupNames.map((group, index) => t(index === 0 ? 'visitorVersions.scopedInGroup' : 'visitorVersions.scopedAlsoInGroup', { group })),
        ...(named !== null && device !== undefined ? [t(device === 'phones' ? 'visitorVersions.scopedOnPhones' : 'visitorVersions.scopedOnComputers')] : []),
        ...(origins.length > 0 ? [joinList(origins.map(originWords))] : []),
    ];
    return conditions.reduce((words, condition) => t('visitorVersions.scopedWith', { who: words, condition }), who);
}

function originWords(visitors: DeploymentVersionVisitorSelectionV1): string {
    if (directVisitors(visitors)) return t('visitorVersions.scopedTypedIn');
    return 'source' in visitors ? t('visitorVersions.scopedFrom', { source: visitors.source })
        : 'campaign' in visitors ? t('visitorVersions.scopedFromCampaign', { campaign: visitors.campaign }) : visitorsWords(visitors);
}

/** The groups of a test by name. An id says nothing to anybody, so without every name they are only groups of the app. */
export function testGroupWords(ids: readonly string[], groups: DeploymentVersionView['audience']['groups']): string {
    const names = ids.flatMap((id) => groups.find((group) => group.id === id)?.name ?? []);
    return names.length === ids.length ? joinList(names) : t('visitorVersions.whyGroups');
}

/** Who takes part in a test, in one sentence. Null when everybody does. */
export function takingPartWords({ participation = 100, groupIds = [], visitors }: Pick<DeploymentVersionTestView, 'participation' | 'groupIds' | 'visitors'>, groups: DeploymentVersionView['audience']['groups'] = []): string | null {
    if (!visitors && groupIds.length === 0) return participation < 100 ? t('visitorVersions.takePartOfHundred', { count: participation }) : null;
    const group = visitors ? visitorsWords(visitors) : testGroupWords(groupIds, groups);
    return participation < 100 ? t('visitorVersions.takePartGroupOfHundred', { group, count: participation }) : t('visitorVersions.takePartGroup', { group });
}

type TestedVersion = Pick<DeploymentVersionView, 'test' | 'serving' | 'audience' | 'offFor'>;

/** Who takes part in a version's test, in one sentence: whom its rule reaches, and how many of them. Null when everybody does. */
export function testTakingPartWords(version: TestedVersion): string | null {
    const { test, serving } = version;
    const { participation = 100, groupIds = [], visitors } = test ?? {};
    const rule = serving.rules.find((candidate) => candidate.id === serving.test?.ruleId);
    const some = (reach: number) => takingPartWords({ participation: Math.ceil(participation * reach / 100) });
    const named = (group: string) => participation < 100 ? t('visitorVersions.takePartGroupOfHundred', { group, count: participation }) : t('visitorVersions.takePartGroup', { group });
    if (rule?.within || (rule && rule.kind !== 'everyone' && (visitors || groupIds.length > 0))) {
        const scopes: Scope[] = [...(rule.within?.scopes ?? []), ...(visitors ? [{ visitors }] : groupIds.length > 0 ? [{ groupIds: [...groupIds] }] : [])];
        return named(ruleWords({ ...rule, within: { ...rule.within, scopes } }, version, test?.groups));
    }
    if (visitors || groupIds.length > 0) return takingPartWords({ participation, groupIds, visitors }, test?.groups);
    switch (rule?.kind) {
        case undefined: return some(100);
        case 'share': return some(rule.percent);
        case 'everyone': {
            // Whoever gets a share of their own is asked first, unless the test goes on with that share.
            const before = serving.rules.find((candidate) => !candidate.within && candidate.kind === 'share' && candidate.id !== serving.test?.continuedShareRuleId);
            return some(before?.kind === 'share' ? 100 - before.percent : 100);
        }
        case 'team': return participation < 100 ? some(100) : `${t('visitorVersions.onlyUs')}.`;
        case 'visitors':
        case 'person': return named(ruleWords(rule, version));
        case 'group': return named(testGroupWords(rule.groupIds, [...version.audience.groups, ...(version.offFor?.groups ?? [])]));
    }
}

/** Some visitors never come into the test. */
export function testLeavesSomeOut(version: TestedVersion): boolean {
    return testTakingPartWords(version) !== null;
}

/** Everybody an audience reaches, each by name. Standing by itself it starts like a sentence, but a given name stays as it was written. */
function audienceNames(audience: DeploymentVersionView['audience'], alone = false): string | null {
    const { us, people, groups, share } = audience;
    const names = [...(us ? [t('visitorVersions.us')] : []), ...people.map((person) => person.name ?? person.id), ...groups.map((group) => group.name),
        ...conditionWords(audience),
        ...(share >= 100 ? [t('visitorVersions.everybodyElse')] : share > 0 ? [t('visitorVersions.ofHundred', { count: share })] : [])];
    if (names.length === 0) return null;
    return alone && !us && people.length + groups.length === 0 ? sentenceStart(names.join(', ')) : names.join(', ');
}

/** For whom it is off while others have it. */
export function offForWords(version: DeploymentVersionView): string | null {
    return version.off || !version.offFor ? null : audienceNames(version.offFor);
}

/** Who gets it with everybody who was chosen, where the share alone wouldn't tell two audiences apart. */
export function chosenAudienceWords(version: DeploymentVersionView): string {
    const { off, audience } = version;
    const names = off ? null : audienceNames(audience, true);
    return !off && (hasNames(audience) || (audience.us && audience.share > 0 && audience.share < 100)) && names ? names : audienceWords(version);
}
