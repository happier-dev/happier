import { getAppFormattingLocale } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { formatHappierDataExactValue, type HappierChartDatum } from '@happier-dev/plugin-ui/presentation';
import { UsageAccountingMetricSchema, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { readUsageSessionToMerge, readUsageWorkCheckoutFacts, type UsageQueryResultSlice, type UsageWorkCheckoutFact } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';
import type { UsageWorkContribution } from '@happier-dev/protocol/usage/usageOutcomeAllocation';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { useMachineDisplayById } from '@/sync/store/hooks';
import { getSessionMachineLabel, isMachineDisplayNamePending, resolveMachineDisplayNames, type MachineNameSource } from '@/utils/sessions/machineDisplayNames';
import { formatUsageCalendarDate } from '@/sync/domains/usage/usageCalendarPresentation';
import { projectSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';
import { useSessionDisplayNameProjections } from '@/sync/domains/state/storage';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { formatTokenCount, formatUsageCost, formatUsageCostShort } from '@/utils/format/usageNumbers';
import { t } from '@/text';
import {
  summarizeUsageWork,
  type UsageWorkSummary,
  type UsageWorkMoneyBasis,
  type UsageWorkSessionIdentity,
} from './usageWorkPresentation';
import { useUsageAnalyticsView, useUsageCardCaptionFacts, useUsagePageCostBasisKind, useUsageProjectAnchorOf, useUsageProjectNames, usageMachinePlace, useUsageSessionRows } from './usageBodyKit';
import { buildUsageRouteParams } from '../usageRouteParams';
import { usageCostKindPhrase } from '../usageCostPresentation';
import { usageCostBasisRepeatsSelector } from '@/sync/domains/usage/resolveUsageCostModeLabel';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

function countLabels(labels: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return counts;
}

const summaries = new WeakMap<object, {
  contributions: readonly UsageWorkContribution[];
  checkoutFacts: readonly UsageWorkCheckoutFact[] | undefined;
  byKey: Map<string, UsageWorkSummary>;
}>();
const EMPTY_SESSION_IDENTITIES: readonly UsageWorkSessionIdentity[] = Object.freeze([]);
const EMPTY_MACHINE_IDS: readonly string[] = Object.freeze([]);
const NO_SESSION_ADDRESSES: Parameters<typeof useSessionContentDemand>[0] = Object.freeze([]);

const sameMoneyBasis = (left: UsageWorkMoneyBasis | null | undefined, right: UsageWorkMoneyBasis | null | undefined) =>
  !!left && !!right && left.kind === right.kind && left.currency === right.currency;

/**
 * The Work bodies' shared reading of one slice: U7's allocation grouped once, labels and drill. A card that puts
 * `basisCaption` in its caption (`captionsBasis`) says the whole's one cost basis there: its amounts in that basis are
 * bare, and only an amount in another basis names its own. A list read at a glance asks for `shortMoney` ("$38"): its
 * rows' readings (`datum`) and `formatExact` keep the cents.
 */
export function useUsageWork(
  slice: UsageQueryResultSlice,
  query: UsageQuery,
  serverId: string,
  options?: Readonly<{ captionsBasis?: boolean; shortMoney?: boolean }>,
) {
  const money = options?.shortMoney === true ? formatUsageCostShort : formatUsageCost;
  const captionsBasis = options?.captionsBasis === true;
  const work = slice.work;
  const checkoutFacts = readUsageWorkCheckoutFacts(slice);
  const contributions = slice.accounting?.contributions;
  const view = useUsageAnalyticsView(slice, query);
  const projectNames = useUsageProjectNames(serverId, view?.breakdowns.projects);
  const projectLabels = projectNames.labels;
  const namedProjectKeys = React.useMemo(() => new Set(projectLabels.keys()), [projectLabels]);
  // Usage stamped by a checkout before it joined a Project counts under that Project (owner 11-08).
  const anchorOf = useUsageProjectAnchorOf(serverId);
  const namesKey = JSON.stringify([...namedProjectKeys].sort());
  const summary = React.useMemo(() => {
    if (!work || !contributions) return null;
    const key = `${query.metric}\u0000${query.costBasis}\u0000${namesKey}\u0000${anchorOf.joinedKey}`;
    let cachedInput = summaries.get(work);
    if (cachedInput?.contributions !== contributions || cachedInput?.checkoutFacts !== checkoutFacts) {
      cachedInput = { contributions, checkoutFacts, byKey: new Map() };
      summaries.set(work, cachedInput);
    }
    const cached = cachedInput.byKey.get(key);
    if (cached) return cached;
    const built = summarizeUsageWork(work, contributions, {
      metric: query.metric,
      costBasis: query.costBasis,
    }, namedProjectKeys, anchorOf.resolve, checkoutFacts);
    cachedInput.byKey.set(key, built);
    return built;
  }, [work, contributions, checkoutFacts, query.metric, query.costBasis, namesKey, namedProjectKeys, anchorOf]);
  // Money in the basis the page's selector names is bare; the selector says that basis once (clarity 1203 #9).
  const selectorKind = useUsagePageCostBasisKind();
  const formatWith = React.useCallback(
    (cost: (usd: number, currency: string) => string, value: number | null, moneyBasis: UsageWorkMoneyBasis | null) =>
      // An unknown amount is unpriced money, or a token count not measured: never "no API price" for tokens.
      value === null ? t(query.metric === 'cost' ? 'usage.board.recap.money_unpriced' : 'usage.board.page.notMeasuredYet') : query.metric === 'cost'
        ? moneyBasis ? usageCostBasisRepeatsSelector(moneyBasis.kind, selectorKind)
          || captionsBasis && sameMoneyBasis(moneyBasis, summary?.moneyBasis) ? cost(value, moneyBasis.currency)
          : `${cost(value, moneyBasis.currency)} ${usageCostKindPhrase(moneyBasis.kind)}`
          // No usage at all is a real zero and has no basis to name; usage without a price arrives as null.
          : value === 0 ? cost(0, summary?.moneyBasis?.currency ?? 'USD') : t('usage.board.recap.money_unpriced')
        : formatTokenCount(value),
    [summary?.moneyBasis, query.metric, selectorKind, captionsBasis],
  );
  const format = React.useCallback((value: number | null, moneyBasis: UsageWorkMoneyBasis | null = summary?.moneyBasis ?? null) =>
    formatWith(money, value, moneyBasis), [formatWith, money, summary?.moneyBasis]);
  /** The amount with its cents, for an opened row. */
  const formatExact = React.useCallback((value: number | null, moneyBasis: UsageWorkMoneyBasis | null = summary?.moneyBasis ?? null) =>
    formatWith(formatUsageCost, value, moneyBasis), [formatWith, summary?.moneyBasis]);
  const cell = React.useCallback((value: number | null, moneyBasis: UsageWorkMoneyBasis | null) =>
    query.metric !== 'cost' || sameMoneyBasis(moneyBasis, summary?.moneyBasis) ? value ?? format(null) : format(value, moneyBasis),
    [format, query.metric, summary?.moneyBasis]);
  // A mixed whole has no numeric column formatter; retain each admitted row's own exact amount and basis.
  const datum = React.useCallback((
    label: string,
    value: number | null,
    moneyBasis: UsageWorkMoneyBasis | null = summary?.moneyBasis ?? null,
    qualifier?: string,
  ): HappierChartDatum | null => {
    if (value === null || query.metric === 'cost' && moneyBasis === null) return null;
    const exact = formatHappierDataExactValue(value, getAppFormattingLocale());
    const visible = format(value, moneyBasis);
    if (!qualifier && visible.includes(exact)) return null;
    const exactAmount = query.metric === 'cost' ? `${moneyBasis!.currency} ${exact}` : `${exact} ${t('usage.board.page.tokensUnit')}`;
    return {
      label,
      value: exactAmount,
      subtitle: qualifier ? `${visible} · ${qualifier}` : visible,
      ...(qualifier ? { accessibilityLabel: `${label}: ${exactAmount} · ${qualifier}` } : {}),
    };
  }, [format, query.metric, summary?.moneyBasis]);
  const basisLabel = React.useCallback((moneyBasis: UsageWorkMoneyBasis | null) => moneyBasis
    ? `${usageCostKindPhrase(moneyBasis.kind)} · ${moneyBasis.currency}` : undefined, []);
  // The label a card or list still owes its amounts: none where the page's selector or its lead money's chip said this basis.
  const { basisSaid } = useUsageCardCaptionFacts(query);
  const basisToSay = React.useCallback((moneyBasis: UsageWorkMoneyBasis | null) => query.metric !== 'cost' || !moneyBasis
    || usageCostBasisRepeatsSelector(moneyBasis.kind, selectorKind) || basisSaid && sameMoneyBasis(moneyBasis, summary?.moneyBasis)
    ? undefined : basisLabel(moneyBasis), [basisLabel, basisSaid, query.metric, selectorKind, summary?.moneyBasis]);
  const basisCaption = basisToSay(summary?.moneyBasis ?? null);
  // An amount under `basisLabel`'s caption is bare: the caption names its basis once (acceptance r224 #47, r227 #70).
  const captioned = React.useCallback((value: number, moneyBasis: UsageWorkMoneyBasis | null) =>
    query.metric === 'cost' && moneyBasis ? money(value, moneyBasis.currency) : format(value, moneyBasis),
    [format, money, query.metric]);
  const projectMachineIds = React.useMemo(() => summary?.projects.flatMap(row => row.machineIds) ?? EMPTY_MACHINE_IDS, [summary]);
  const { machineNames, machinePlace, sessionLabel, navigateSession } = useUsageWorkSessionNavigation(
    summary?.sessions ?? EMPTY_SESSION_IDENTITIES, query, serverId, projectMachineIds,
  );
  const projectName = projectNames.label;
  // The title's generated qualifier can speak for one Machine; the row still says where else work ran.
  const qualifiedMachineIds = projectNames.qualifiedMachineIds;
  const projectPlaces = React.useMemo(() => new Map<string | null, string>((summary?.projects ?? []).map(row => {
    if (row.projectKey === null) return [null, ''] as const;
    const qualifiedMachineId = qualifiedMachineIds.get(row.projectKey);
    const ids = qualifiedMachineId === undefined ? row.machineIds : row.machineIds.filter(id => id !== qualifiedMachineId);
    return [row.projectKey, machinePlace(ids)] as const;
  })), [summary, machinePlace, qualifiedMachineIds]);
  const projectPlace = React.useCallback((projectKey: string | null) => projectPlaces.get(projectKey) ?? '', [projectPlaces]);
  return { summary, sessionToMerge: readUsageSessionToMerge(slice), format, formatExact, cell, datum, basisLabel, basisToSay, basisCaption, captioned, projectLabel: projectName, projectPlace, machinePlace, sessionLabel, navigateSession, machineNames };
}

/** Session controls need identity and labels even when an empty body consumes no Work amounts. */
export function useUsageWorkSessionNavigation(
  sessions: readonly UsageWorkSessionIdentity[],
  query: UsageQuery,
  serverId: string,
  machineIds: readonly string[] = EMPTY_MACHINE_IDS,
) {
  const metric = UsageAccountingMetricSchema.parse(query.metric);
  const sessionIds = React.useMemo(() => sessions.map(row => row.sessionId), [sessions]);
  const renderables = useUsageSessionRows(serverId, sessionIds);
  // The display owner retains opened names through an unavailable inventory.
  // A cold read can still name the exact Machine from its retained Session host.
  const selectedMachineNames = useMachineDisplayById(React.useCallback(displays => {
    const referenced = new Set([...machineIds, ...sessions.flatMap(row => row.machineIds)]);
    const sessionMachines = new Map(sessions.flatMap(row => {
      const metadata = renderables?.[row.sessionId]?.metadata;
      return metadata?.machineId && metadata.host?.trim() ? [[metadata.machineId, metadata] as const] : [];
    }));
    const candidates = new Map<string, MachineNameSource>(Object.entries(displays));
    for (const id of referenced) {
      const display = displays[id];
      if (display && !isMachineDisplayNamePending(display)) continue;
      const session = sessionMachines.get(id);
      if (session) {
        candidates.set(id, { id, metadata: { displayName: getSessionMachineLabel({ machineId: id, machine: null, session }) } });
      } else if (display) {
        // A Work fact line can omit the place while its name is unknown.
        candidates.delete(id);
      } else {
        candidates.set(id, { id, absence: 'unlisted' });
      }
    }
    return Object.fromEntries([...resolveMachineDisplayNames([...candidates.values()])].filter(([id]) => referenced.has(id)));
  }, [sessions, machineIds, renderables]));
  // Fact lines retain the Machine owner's distinction between same-named registrations.
  const machinePlace = React.useCallback((ids: readonly string[]) =>
    usageMachinePlace(ids, selectedMachineNames), [selectedMachineNames]);
  const isSessionVisible = useSessionRecordingVisibility();
  // Every Session of the reading is named from what is open; only the drawn rows ask for their content (below).
  const titles = useSessionDisplayNameProjections(React.useMemo(() => sessionIds.map(sessionId => ({ sessionId, serverId })), [sessionIds, serverId]), projectSessionDisplayTitle);
  const displaySessionLabels = React.useMemo(() => {
    const bases = sessions.map((row, index) => !isSessionVisible({ sessionId: row.sessionId, serverId }) ? t('session.untitled')
      : titles[index] ?? t('notifications.activity.defaultSessionTitle'));
    const counts = countLabels(bases);
    return new Map(sessions.map((row, index) => {
      const label = bases[index]!;
      // A name this device does not hold yet is the plain word told apart by when and where it ran, never "Untitled".
      const unnamed = (titles[index] ?? null) === null;
      if (!isSessionVisible({ sessionId: row.sessionId, serverId }) || !unnamed && counts.get(label)! < 2) return [row.sessionId, label] as const;
      const when = row.lastObservedAtMs > 0 ? formatUsageCalendarDate(row.lastObservedAtMs, query.timeZoneOffsetMinutes ?? 0,
        { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
      return [row.sessionId, [label, when, machinePlace(row.machineIds)].filter(Boolean).join(' · ')] as const;
    }));
  }, [sessions, titles, serverId, machinePlace, query.timeZoneOffsetMinutes, isSessionVisible]);
  const sessionLabel = React.useCallback(
    (sessionId: string) => !isSessionVisible({ sessionId, serverId }) ? t('session.untitled')
      : displaySessionLabels.get(sessionId) ?? t('session.untitled'),
    [displaySessionLabels, serverId, isSessionVisible],
  );
  const router = useRouter();
  const navigateSession = React.useCallback(
    (sessionId: string) => {
      router.push(
        buildScopedSessionRouteHref({ sessionId, serverId, suffix: '/usage', query: buildUsageRouteParams({
          metric,
          costMode: query.costBasis,
        }) }) as Parameters<
          typeof router.push
        >[0],
      );
    },
    [router, serverId, query, metric],
  );
  return { sessionLabel, navigateSession, machinePlace, machineNames: selectedMachineNames };
}

export function useUsageWorkSessionCommands(
  sessions: readonly Readonly<{ sessionId: string }>[],
  sessionLabel: (sessionId: string) => string,
  navigateSession: (sessionId: string) => void,
  /** The Home whose drawn rows these are: their names are read together, only for the rows on screen. */
  drawnRowsServerId?: string,
) {
  useSessionContentDemand(
    drawnRowsServerId === undefined ? NO_SESSION_ADDRESSES : sessions.map(({ sessionId }) => ({ sessionId, serverId: drawnRowsServerId })),
    { tag: 'usage.work.sessionNames', hydrate: 'unsettled', contentDemand: 'list-display' },
  );
  const { invoke } = useCurrentUiContextLocalCommands(sessions.map(({ sessionId }) => ({
    key: sessionId,
    title: `${t('common.open')}: ${sessionLabel(sessionId)}`,
    invoke: () => navigateSession(sessionId),
  })));
  return React.useCallback((sessionId: string) => { void invoke(sessionId); }, [invoke]);
}
