import type { Href } from 'expo-router';
import { object, omit, optional, pick, refine, string, type infer as Infer } from 'zod/mini';

import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';

import { UsageAnalyticsBreakdownDimensionSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { isUsagePeriod } from '@/sync/api/account/usagePeriods';
import { UsageAccountingMetricSchema, UsageQuerySchema } from '@happier-dev/protocol/inputs/usageQuery';
import type { UsageWidgetPageInitialFilters, UsageWidgetQueryOverrides } from './usageWidgetPageContext';

/** The route and page both project the same canonical input fields. */
export const UsageWidgetPageScopeSchema = pick(UsageQuerySchema, { period: true, agents: true, machines: true, projects: true, sources: true, session: true, costBasis: true });

const UsageWidgetPageScopeWithoutPeriodSchema = omit(UsageWidgetPageScopeSchema, { period: true });

export function parseUsageWidgetPageScope(value: unknown): UsageWidgetPageInitialFilters['scope'] | null {
    const schema = value !== null && typeof value === 'object' && Object.hasOwn(value, 'period')
        ? UsageWidgetPageScopeSchema : UsageWidgetPageScopeWithoutPeriodSchema;
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

/** The one allowance a usage notice is about: its service, the account and, when it names one, the window. */
const allowanceId = string().check(refine(value => value.trim().length > 0));
const UsageRouteAllowanceSchema = object({
    serviceId: allowanceId,
    profileId: allowanceId,
    meterId: optional(allowanceId),
});
export type UsageRouteAllowance = Readonly<Infer<typeof UsageRouteAllowanceSchema>>;

type RouteParamValue = string | string[] | undefined;

export type UsageRouteSearchParams = Readonly<Record<string, RouteParamValue>>;
export type UsageRouteWritableParams = Readonly<Record<
    'period' | 'metric' | 'costMode' | 'focusDimension' | 'focusKey' | 'focusLabel' | 'scope' | 'layoutId' | 'queryOverrides' | 'allowance',
    string | undefined
>>;

/** Route transport for the existing non-context clauses, not another filter grammar. */
const UsageWidgetQueryOverridesSchema = omit(UsageQuerySchema, { period: true, agents: true, machines: true, projects: true,
    sources: true, session: true, costBasis: true, metric: true, breakdown: true });

function readSingleParam(value: RouteParamValue): string | null {
    if (Array.isArray(value)) {
        return typeof value[0] === 'string' && value[0].trim().length > 0 ? value[0] : null;
    }
    return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export function resolveUsagePageInitialFilters(
    params: UsageRouteSearchParams,
): UsageWidgetPageInitialFilters {
    const periodValue = readSingleParam(params.period);
    const metric = UsageAccountingMetricSchema.safeParse(readSingleParam(params.metric));
    const costModeValue = readSingleParam(params.costMode);
    const focusDimension = UsageAnalyticsBreakdownDimensionSchema.safeParse(readSingleParam(params.focusDimension));
    const focusKey = readSingleParam(params.focusKey);
    const focusLabel = readSingleParam(params.focusLabel);
    const scopeValue = readSingleParam(params.scope);
    const layoutId = readSingleParam(params.layoutId);
    const overridesValue = readSingleParam(params.queryOverrides);
    let queryOverrides: UsageWidgetQueryOverrides | undefined;
    if (overridesValue !== null) {
        try {
            const parsed = UsageWidgetQueryOverridesSchema.safeParse(JSON.parse(overridesValue));
            if (parsed.success) queryOverrides = parsed.data;
        } catch { /* Malformed canonical query clauses do not alter the admitted query. */ }
    }
    let allowance: UsageRouteAllowance | undefined;
    const allowanceValue = readSingleParam(params.allowance);
    if (allowanceValue !== null) {
        try { allowance = UsageRouteAllowanceSchema.safeParse(JSON.parse(allowanceValue)).data; } catch { /* Plain Plans. */ }
    }
    let scope: ReturnType<typeof parseUsageWidgetPageScope> = null;
    if (scopeValue !== null) {
        try { scope = parseUsageWidgetPageScope(JSON.parse(scopeValue)); } catch { /* Malformed route input has no admitted scope. */ }
    }

    // A route without a period leaves it to the page's one default (`resolveUsagePageDefaultPeriod`).
    const period = isUsagePeriod(periodValue) ? periodValue : undefined;
    const parsedCostMode = UsageQuerySchema.shape.costBasis.safeParse(costModeValue ?? undefined);
    const costMode = parsedCostMode.success ? parsedCostMode.data : UsageQuerySchema.shape.costBasis.parse(undefined);

    const focus = focusDimension.success
        && typeof focusKey === 'string'
        && typeof focusLabel === 'string'
        ? {
            dimension: focusDimension.data,
            key: focusKey,
            label: focusLabel,
        }
        : null;

    return {
        ...(period === undefined ? {} : { period }),
        ...(metric.success ? { metric: metric.data } : {}),
        costMode,
        focus,
        ...(scope === null ? {} : { scope }),
        ...(layoutId === null ? {} : { layoutId }),
        ...(queryOverrides === undefined ? {} : { queryOverrides }),
        ...(allowance === undefined ? {} : { allowance }),
    };
}

export function buildUsageSettingsRouteTarget(
    filters: Partial<UsageWidgetPageInitialFilters>,
): Href {
    const writableParams = buildUsageRouteParams(filters);
    const params: Record<string, string> = {};

    for (const [key, value] of Object.entries(writableParams)) {
        if (typeof value === 'string' && value.length > 0) {
            params[key] = value;
        }
    }

    return {
        pathname: SETTINGS_ROUTES.usage,
        params,
    };
}

/** The same target as a path string, for owners that hand routes on as text (an Inbox notice's own page). */
export function buildUsageSettingsRoutePath(filters: Partial<UsageWidgetPageInitialFilters>): string {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(buildUsageRouteParams(filters))) {
        if (typeof value === 'string' && value.length > 0) query.set(key, value);
    }
    const search = query.toString();
    return search ? `${SETTINGS_ROUTES.usage}?${search}` : SETTINGS_ROUTES.usage;
}

export function buildUsageRouteParams(
    filters: Partial<UsageWidgetPageInitialFilters>,
): UsageRouteWritableParams {
    return {
        period: filters.period,
        metric: filters.metric,
        costMode: filters.costMode,
        focusDimension: filters.focus?.dimension,
        focusKey: filters.focus?.key,
        focusLabel: filters.focus?.label,
        scope: filters.scope === undefined ? undefined : JSON.stringify(filters.scope),
        layoutId: filters.layoutId,
        queryOverrides: filters.queryOverrides === undefined ? undefined : JSON.stringify(filters.queryOverrides),
        allowance: filters.allowance === undefined ? undefined : JSON.stringify(filters.allowance),
    };
}
