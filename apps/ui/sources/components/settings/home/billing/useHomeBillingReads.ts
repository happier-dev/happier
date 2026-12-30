import * as React from 'react';
import {
  HOME_ACCOUNT_PAGE_LIMIT_MAX_V1,
  type HomeBillingPersonGetResultV1,
} from '@happier-dev/protocol/home/governance';

import { useHomeAdministrationRead } from '@/hooks/home/useHomeAdministrationRead';
import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import { serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { homeBillingPersonRead, homePlansRead } from '@/sync/engine/home/governance/homeBillingReads';
import type { HomeActionFailure } from '@/sync/ops/home/homeActionOutcome';
import { listHomeBillingPeople } from '@/sync/ops/home/homeBillingOperations';

import type { HomeBillingPerson } from './homeBillingPresentation';

/**
 * The plans this Home sells, as the Home itself publishes them (its names, limits and prices), for the billing surfaces
 * of its console. The last answer stays through a failed read. Off (`enabled` false) it reads nothing, by the same
 * rule as the plan facts below.
 */
export function useHomePlans(
  scope: ServerAccountScope | null,
  enabled: boolean,
): HomePlans | null {
  return (
    useHomeAdministrationRead(enabled ? homePlansRead : null, scope).snapshot
      ?.data ?? null
  );
}

const NO_FACTS: ReadonlyMap<string, HomeBillingPerson> = new Map();

function withEffectivePlan(
  person: HomeBillingPerson,
  { planId, source, endsAt }: HomeBillingPersonGetResultV1['effective'],
): HomeBillingPerson {
  return person.planId === planId && person.source === source && person.planEndsAt === endsAt
    ? person
    : { ...person, planId, source, planEndsAt: endsAt };
}

export type HomeBillingPlanFacts = Readonly<{
  /** Each person's plan, once the read that covers their page has answered. */
  byAccountId: ReadonlyMap<string, HomeBillingPerson>;
  failure: HomeActionFailure | null;
  retry: () => void;
}>;

/**
 * The plan facts beside a People list: one `listHomeBillingPeople({ filter: { accountIds } })` for each page of
 * people the list loads, never one per row. A page already asked about is not asked again; a failed page is asked
 * again only on Retry. Off (`enabled` false) it reads nothing: a self-hosted Home or an admin who is not an owner
 * sends no billing request at all.
 */
export function useHomeBillingPlanFacts(
  scope: ServerAccountScope | null,
  accountIds: readonly string[],
  enabled: boolean,
): HomeBillingPlanFacts {
  const scopeKey =
    enabled && scope ? serverAccountScopeKeySuffix(scope) : null;
  const [state, setState] = React.useState(() => ({
    scopeKey,
    byAccountId: NO_FACTS,
    failure: null as HomeActionFailure | null,
    attempt: 0,
  }));
  const asked = React.useRef<{
    scopeKey: string | null;
    attempt: number;
    ids: Set<string>;
  }>({ scopeKey, attempt: 0, ids: new Set() });
  const current =
    state.scopeKey === scopeKey
      ? state
      : { scopeKey, byAccountId: NO_FACTS, failure: null, attempt: 0 };
  if (current !== state) setState(current);

  React.useEffect(() => {
    if (!scopeKey || !scope) return;
    // Listen to the detail owner's reads without starting one for each row.
    const unsubscribe = accountIds.map((id) => {
      const target = homeBillingPersonRead.targetFor(scope, id);
      return homeBillingPersonRead.subscribe(target, () => {
        const { data, loading, failure } = homeBillingPersonRead.get(target);
        if (!data || loading || failure) return;
        setState((previous) => {
          if (previous.scopeKey !== scopeKey) return previous;
          const person = previous.byAccountId.get(id);
          if (!person) return previous;
          const updated = withEffectivePlan(person, data.effective);
          if (updated === person) return previous;
          return { ...previous, byAccountId: new Map(previous.byAccountId).set(id, updated) };
        });
      });
    });
    return () => unsubscribe.forEach((stop) => stop());
  }, [accountIds, scope, scopeKey]);

  React.useEffect(() => {
    if (!scopeKey || !scope) return;
    if (
      asked.current.scopeKey !== scopeKey ||
      asked.current.attempt !== current.attempt
    ) {
      asked.current = { scopeKey, attempt: current.attempt, ids: new Set() };
    }
    const missing = accountIds.filter((id) => !asked.current.ids.has(id));
    if (missing.length === 0) return;
    for (const id of missing) asked.current.ids.add(id);
    const attempt = current.attempt;
    for (
      let start = 0;
      start < missing.length;
      start += HOME_ACCOUNT_PAGE_LIMIT_MAX_V1
    ) {
      const page = missing.slice(start, start + HOME_ACCOUNT_PAGE_LIMIT_MAX_V1);
      // A plan refreshed while this page is in flight also belongs on the arriving rows.
      const detailBeforePage = new Map(page.map((id) => [
        id, homeBillingPersonRead.get(homeBillingPersonRead.targetFor(scope, id)).data,
      ]));
      void listHomeBillingPeople({
        scope,
        filter: { accountIds: page },
        limit: page.length,
      }).then((outcome) => {
        const people = outcome.kind === 'failed' ? [] : outcome.value.items.map((person) => {
          const detail = homeBillingPersonRead.get(homeBillingPersonRead.targetFor(scope, person.accountId)).data;
          return detail && detail !== detailBeforePage.get(person.accountId)
            ? withEffectivePlan(person, detail.effective)
            : person;
        });
        setState((previous) => {
          if (previous.scopeKey !== scopeKey || previous.attempt !== attempt)
            return previous;
          if (outcome.kind === 'failed')
            return { ...previous, failure: outcome.failure };
          const next = new Map(previous.byAccountId);
          for (const person of people) next.set(person.accountId, person);
          return { ...previous, byAccountId: next };
        });
      });
    }
  }, [accountIds, current.attempt, scope, scopeKey]);

  const retry = React.useCallback(() => {
    setState((previous) => ({
      ...previous,
      failure: null,
      attempt: previous.attempt + 1,
    }));
  }, []);
  return React.useMemo(
    () => ({
      byAccountId: current.byAccountId,
      failure: current.failure,
      retry,
    }),
    [current.byAccountId, current.failure, retry],
  );
}
