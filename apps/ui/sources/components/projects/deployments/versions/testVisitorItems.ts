import type { DeploymentVersionVisitorSelectionV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { deploymentVersionVisitorSelectionEntryV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';

import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { TestPlan, TestStartNumbers, TestVisitorChoice, TestVisitorChoices, TestVisitorDimension } from './testPlan';
import { sentenceStart, visitorsWords } from './versionWords';

export type KnownVisitorChoices = Readonly<Record<TestVisitorDimension, TestVisitorChoices>>;
const NONE: TestVisitorChoices = { choices: [], nextOffset: null };
export const NO_VISITOR_CHOICES: KnownVisitorChoices = { device: NONE, source: NONE, campaign: NONE };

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
    return 'source' in visitors ? t('visitorVersions.comesFrom', { source: visitors.source })
        : 'campaign' in visitors ? t('visitorVersions.comesFromCampaign', { campaign: visitors.campaign }) : visitorsWords(visitors);
}

function visitorItem({ visitors, share }: TestVisitorChoice): DropdownMenuItem {
    return { id: idOf(visitors), title: sentenceStart(pickedVisitorWords(visitors)), ...(share !== null && share >= 0.05 ? { subtitle: shareWords(share) } : {}) };
}

/** Who a test can be for, as rows, and what each row means for the plan. */
export function testVisitorItems(known: KnownVisitorChoices, groups: TestStartNumbers['groups']) {
    const all = [
        ...DEVICES.map((visitors) => known.device.choices.find((choice) => idOf(choice.visitors) === idOf(visitors)) ?? { visitors, share: null }),
        ...known.source.choices, ...known.campaign.choices,
    ];
    const some = (dimension: 'source' | 'campaign', title: string): readonly DropdownMenuItem[] => {
        const { choices, nextOffset } = known[dimension];
        const items = choices.map(visitorItem);
        if (items.length <= FIRST + 1 && nextOffset === null) return items;
        return [...items.slice(0, FIRST), { id: `#${dimension}`, title, submenu: { search: true,
            items: [...items, ...(nextOffset === null ? [] : [{ id: `#more:${dimension}`, title: t('common.loadMore'), keepMenuOpen: true, keepWhileSearching: true as const }])] } }];
    };
    const items: readonly DropdownMenuItem[] = [
        { id: '', title: t('visitorVersions.everybody') },
        ...all.slice(0, DEVICES.length).map(visitorItem),
        ...some('source', t('visitorVersions.moreSources')), ...some('campaign', t('visitorVersions.moreCampaigns')),
        ...groups.map(({ id, name }) => ({ id, title: name, subtitle: t('visitorVersions.appGroup') })),
    ];
    return {
        items,
        selectedId: ({ visitors, groupIds }: Pick<TestPlan, 'visitors' | 'groupIds'>) => visitors ? idOf(visitors) : groupIds?.length ? groupIds.length === 1 ? groupIds[0] : undefined : '',
        /** The next page of a list, when that is what the row asks for. */
        more: (id: string) => {
            const dimension = id === '#more:source' ? 'source' : id === '#more:campaign' ? 'campaign' : null;
            return dimension && { dimension, offset: known[dimension].nextOffset ?? 0 } as const;
        },
        audience: (id: string): Pick<TestPlan, 'visitors' | 'groupIds'> => {
            const visitors = all.find((choice) => idOf(choice.visitors) === id)?.visitors;
            return { visitors, groupIds: visitors || !id ? undefined : [id] };
        },
    };
}
