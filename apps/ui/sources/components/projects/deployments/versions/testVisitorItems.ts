import type { DeploymentVersionVisitorSelectionV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { deploymentVersionVisitorSelectionEntryV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { TestPlan, TestStartNumbers, TestVisitorChoice, TestVisitorChoices, TestVisitorDimension } from './testPlan';
import { directVisitors, visitorsWords } from './versionWords';

export type KnownVisitorChoices = Readonly<Record<TestVisitorDimension, TestVisitorChoices>>;
const NONE: TestVisitorChoices = { choices: [], nextOffset: null };
export const NO_VISITOR_CHOICES: KnownVisitorChoices = { device: NONE, source: NONE, campaign: NONE };

/** The rule the test runs with, when it is for some visitors only. */
export type TestRuleAudience = Readonly<{ words: string; visitors: readonly DeploymentVersionVisitorSelectionV1[] }>;

/** Nobody on a phone is also on a computer: a rule for one of a kind leaves no other of it to choose. */
export const setsVisitorsOf = (rule: TestRuleAudience['visitors'], dimension: TestVisitorDimension) =>
    rule.some((visitors) => deploymentVersionVisitorSelectionEntryV1(visitors)[0] === dimension);

/** So many sources or campaigns stand in the list itself; the others open beside it, with a search. */
const FIRST = 3;
const DEVICES: readonly DeploymentVersionVisitorSelectionV1[] = [{ device: 'phones' }, { device: 'computers' }];

const idOf = (visitors: DeploymentVersionVisitorSelectionV1) => `#${deploymentVersionVisitorSelectionEntryV1(visitors).join(':')}`;

/** Of a hundred visitors, in whole people where there is at least one. */
export function shareWords(share: number): string {
    return t('visitorVersions.ofHundred', { count: formatWithCachedNumberFormatter(share, undefined, { maximumFractionDigits: share < 1 ? 1 : 0 }) });
}

/** The chosen visitors after "With". */
export function pickedVisitorWords(visitors: DeploymentVersionVisitorSelectionV1): string {
    if (directVisitors(visitors)) return t('visitorVersions.comesTypedIn');
    return 'source' in visitors ? t('visitorVersions.comesFrom', { source: visitors.source })
        : 'campaign' in visitors ? t('visitorVersions.comesFromCampaign', { campaign: visitors.campaign }) : visitorsWords(visitors);
}

function visitorItem({ visitors, share }: TestVisitorChoice): DropdownMenuItem {
    return { id: idOf(visitors), title: pickedVisitorWords(visitors), ...(share !== null && share >= 0.05 ? { subtitle: shareWords(share) } : {}) };
}

type ChosenVisitors = Pick<TestPlan, 'visitors' | 'groupIds'>;

/** Who a test can be for, as rows with the chosen one checked, and what each row means for the plan. */
export function testVisitorItems({ visitors: chosen, groupIds }: ChosenVisitors, known: KnownVisitorChoices, groups: TestStartNumbers['groups'],
    within?: TestRuleAudience, ownSourceHosts?: ReadonlySet<string>) {
    const fixed = (dimension: TestVisitorDimension) => setsVisitorsOf(within?.visitors ?? [], dimension);
    const offered = {
        device: fixed('device') ? NONE : known.device,
        source: fixed('source') ? NONE : { ...known.source,
            choices: known.source.choices.filter(({ visitors }) => !('source' in visitors && ownSourceHosts?.has(visitors.source))) },
        campaign: fixed('campaign') ? NONE : known.campaign,
    };
    const devices = (fixed('device') ? [] : DEVICES).map((visitors) =>
        offered.device.choices.find((choice) => idOf(choice.visitors) === idOf(visitors)) ?? { visitors, share: null });
    const all = [...devices, ...offered.source.choices, ...offered.campaign.choices];
    // Several groups are no one row.
    const selectedId = chosen ? idOf(chosen) : groupIds?.length ? groupIds.length === 1 ? groupIds[0] : undefined : '';
    const withCheck = (item: DropdownMenuItem): DropdownMenuItem => ({ ...item, checked: item.id === selectedId });
    const some = (dimension: 'source' | 'campaign', title: string): readonly DropdownMenuItem[] => {
        const { choices, nextOffset } = offered[dimension];
        const items = choices.map(visitorItem).map(withCheck);
        if (items.length <= FIRST + 1 && nextOffset === null) return items;
        return [...items.slice(0, FIRST), { id: `#${dimension}`, title, submenu: { search: true,
            items: [...items, ...(nextOffset === null ? [] : [{ id: `#more:${dimension}`, title: t('common.loadMore'), keepMenuOpen: true, keepWhileSearching: true as const }])] } }];
    };
    const items: readonly DropdownMenuItem[] = [
        withCheck({ id: '', title: within?.words ?? t('visitorVersions.withEverybody') }),
        ...devices.map(visitorItem).map(withCheck),
        ...some('source', t('visitorVersions.moreSources')), ...some('campaign', t('visitorVersions.moreCampaigns')),
        ...groups.map(({ id, name }) => withCheck({ id, title: name, subtitle: t('visitorVersions.appGroup') })),
    ];
    return {
        items,
        selectedId,
        /** The next page of a list, when that is what the row asks for. */
        more: (id: string) => {
            const dimension = id === '#more:source' ? 'source' : id === '#more:campaign' ? 'campaign' : null;
            return dimension && { dimension, offset: offered[dimension].nextOffset ?? 0 } as const;
        },
        audience: (id: string): ChosenVisitors => {
            const visitors = all.find((choice) => idOf(choice.visitors) === id)?.visitors;
            return { visitors, groupIds: visitors || !id ? undefined : [id] };
        },
    };
}
