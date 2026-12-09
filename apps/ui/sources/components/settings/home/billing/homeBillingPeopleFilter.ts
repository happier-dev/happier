import type { CollectionConditionBindings } from '@happier-dev/plugin-ui/components';
import {
  createEntityFilterConditionCodecV1,
  defineEntityFilterFieldV1,
  type EntityFilterRegistryV1,
} from '@happier-dev/protocol/collections/filter/fieldRegistryV1';
import { matchEntityFilterKnownV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';

import { HAPPIER_CLOUD_PLANS_CATALOG_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';

import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import { t } from '@/text';

import {
  HOME_BILLING_SOURCES,
  homeBillingPlanIds,
  homeBillingPlanName,
  homeBillingSourceLabel,
  type HomeBillingPeopleFilter,
  type HomeBillingPerson,
} from './homeBillingPresentation';

type Facts = Pick<HomeBillingPerson, 'planId' | 'source'>;

function scalarField(
  id: 'planId' | 'source',
  options: () => readonly string[],
  fact: (facts: Facts) => string | null,
) {
  return defineEntityFilterFieldV1<HomeBillingPeopleFilter, Facts, string>({
    id,
    kind: 'domain',
    evaluators: ['list'],
    readSelection: (filter) => filter[id],
    replaceSelection: (filter, selection) => {
      const { [id]: _removed, ...rest } = filter;
      return selection === undefined ? rest : { ...rest, [id]: selection };
    },
    match: (selection, facts) => (fact(facts) === selection ? 'match' : 'miss'),
    conditions: createEntityFilterConditionCodecV1({
      encoding: 'value',
      parseValue: (value) => {
        if (typeof value !== 'string' || !options().includes(value))
          throw new TypeError('Not a choice of this filter');
        return value;
      },
      valueOptions: options,
    }),
  });
}

/**
 * The People billing filter: exactly what `home.billing.people.list` evaluates (one plan, one billing source, near a
 * limit). The Plan choices include the base plan and the Home's published plans. The Home applies the filter before
 * paging, so the page never filters rows it holds; `match` only serves the shared editor's own bookkeeping.
 */
export function homeBillingPeopleFilterRegistry(
  plans: HomePlans | null,
): EntityFilterRegistryV1<HomeBillingPeopleFilter, Facts> {
  const planIds = homeBillingPlanIds(plans);
  return [
    scalarField('planId', () => planIds, (facts) => facts.planId ?? HAPPIER_CLOUD_PLANS_CATALOG_V1.free.id),
    scalarField(
      'source',
      () => HOME_BILLING_SOURCES,
      (facts) => facts.source,
    ),
    defineEntityFilterFieldV1<HomeBillingPeopleFilter, Facts, true>({
      id: 'nearLimit',
      kind: 'boolean',
      evaluators: ['list'],
      readSelection: (filter) => (filter.nearLimit === true ? true : undefined),
      replaceSelection: (filter, selection) => {
        const { nearLimit: _removed, ...rest } = filter;
        return selection === true ? { ...rest, nearLimit: true } : rest;
      },
      // Near a limit is the Home's quota fact; the list never holds it, so it never decides here.
      match: () => matchEntityFilterKnownV1(undefined),
      conditions: createEntityFilterConditionCodecV1({
        encoding: 'value',
        parseValue: (value) => {
          if (value !== true)
            throw new TypeError('Remove the condition to show everyone');
          return value;
        },
        valueOptions: () => [true],
      }),
    }),
  ];
}

/** Each field's words and choices in the shared filter editor. */
export function homeBillingPeopleFilterBindings(
  plans: HomePlans | null,
): CollectionConditionBindings {
  const nearLimit = t('homeGovernance.billing.filters.nearLimit');
  return {
    fields: {
      planId: {
        label: t('homeGovernance.billing.filters.plan'),
        icon: 'tag',
        valueOptions: homeBillingPlanIds(plans).map((value) => ({
          value,
          label: homeBillingPlanName(value, plans),
        })),
      },
      source: {
        label: t('homeGovernance.billing.filters.source'),
        icon: 'link',
        valueOptions: HOME_BILLING_SOURCES.map((value) => ({
          value,
          label: homeBillingSourceLabel(value) ?? value,
        })),
      },
      nearLimit: {
        label: nearLimit,
        icon: 'warning',
        valueOptions: [{ value: true, label: nearLimit }],
      },
    },
  };
}
