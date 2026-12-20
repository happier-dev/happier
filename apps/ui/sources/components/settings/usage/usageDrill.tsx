import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { CurrentUiContextCommandInvocation } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { UsageAccountingMetricSchema, type UsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { buildUsageSettingsRouteTarget } from './usageRouteParams';
import {
  readUsageWidgetPageScope,
  readUsageWidgetQueryOverrides,
} from './usageWidgetPageContext';
import type { UsageWidgetPageFilter } from './useUsageWidgetPageFilters';

/** The scope fields a chart segment, legend entry or ledger row can narrow (lab `kitstates` drill). */
export type UsageDrillField = UsageWidgetPageFilter['field'];

export type UsageDrill = Readonly<{
  /** Whether choosing a value of this field narrows what is shown from here. */
  available(field: UsageDrillField): boolean;
  /** Whether the one filter row already holds this value. */
  selected(field: UsageDrillField, id: string): boolean;
  /** Adds the value to the one filter row, or takes it back out. False when it is not offered. */
  toggle(field: UsageDrillField, id: string, callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation): boolean | Promise<boolean>;
}>;

type PageDrill = UsageDrill & Readonly<{
  selectLayout?: (layoutId: string) => Promise<boolean>;
}>;

type DrillSelection = Pick<UsageWidgetPageFilter, 'field' | 'selected'>;

/** Chart bodies use the filter bar's selected values and the page's current admitted filter command. */
export function useUsagePageDrill(
  filters: readonly DrillSelection[],
  selectFilter: UsageDrill['toggle'],
  selectLayout?: PageDrill['selectLayout'],
): PageDrill {
  const previous = React.useRef<readonly DrillSelection[] | undefined>(undefined);
  const selection = React.useMemo(() => {
    const next = retainDeep(previous.current, filters.map(({ field, selected }) => ({ field, selected })));
    previous.current = next;
    return next;
  }, [filters]);
  return React.useMemo(() => {
    const byField = new Map(selection.map(({ field, selected }) => [field, selected]));
    return {
      available: (field: UsageDrillField) => byField.has(field),
      selected: (field: UsageDrillField, id: string) => byField.get(field)?.includes(id) ?? false,
      toggle: (field: UsageDrillField, id: string, callerContext?: ActionExecutorContext, invocation?: CurrentUiContextCommandInvocation) =>
        byField.has(field) ? selectFilter(field, id, callerContext, invocation) : false,
      selectLayout,
    };
  }, [selection, selectFilter, selectLayout]);
}

const UsageDrillContext = React.createContext<PageDrill | null>(null);
export const UsageDrillProvider = UsageDrillContext.Provider;

/** A mounted Account Usage view lends its admitted layout command. Elsewhere, open the Usage destination. */
export function useUsageOpenView(layoutId: string): () => void {
  const selectLayout = React.useContext(UsageDrillContext)?.selectLayout;
  const router = useRouter();
  return React.useCallback(() => {
    if (selectLayout) void selectLayout(layoutId);
    else router.push(buildUsageSettingsRouteTarget({ layoutId }) as Parameters<typeof router.push>[0]);
  }, [selectLayout, router, layoutId]);
}

/**
 * A body's drill. On the Usage page it edits the page's filter row. Anywhere else (Home, a Project, a
 * Board) there is no filter row to edit, so it opens the Usage page already narrowed to that value
 * and this widget's own period and cost basis. A Session-scoped query has nothing wider to narrow.
 */
export function useUsageDrill(query: UsageQuery): UsageDrill {
  const page = React.useContext(UsageDrillContext);
  const router = useRouter();
  return React.useMemo((): UsageDrill => {
    if (page) return page;
    const metric = UsageAccountingMetricSchema.safeParse(query.metric);
    if (!metric.success) return { available: () => false, selected: () => false, toggle: () => false };
    const sessionScoped =
      query.session !== undefined &&
      query.session !== null &&
      (typeof query.session === 'string' || query.session.length > 0);
    return {
      available: (field) => !sessionScoped && field !== 'environments',
      selected: (field, id) =>
        field !== 'environments' && query[field].includes(id),
      toggle: (field, id) => {
        if (sessionScoped || field === 'environments') return false;
        router.push(
          buildUsageSettingsRouteTarget({
            scope: { ...readUsageWidgetPageScope(query), [field]: [id] },
            metric: metric.data,
            queryOverrides: readUsageWidgetQueryOverrides(query),
          }) as Parameters<typeof router.push>[0],
        );
        return true;
      },
    };
  }, [page, query, router]);
}
