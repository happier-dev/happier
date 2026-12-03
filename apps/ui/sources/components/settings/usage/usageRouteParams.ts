import type { Href } from 'expo-router';
import { omit, pick } from 'zod/mini';

import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';

import type { UsageDimension } from '@/sync/api/account/usageAnalytics';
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

type RouteParamValue = string | string[] | undefined;

export type UsageRouteSearchParams = Readonly<Record<string, RouteParamValue>>;
export type UsageRouteWritableParams = Readonly<Record<
    'period' | 'metric' | 'costMode' | 'focusDimension' | 'focusKey' | 'focusLabel' | 'scope' | 'layoutId' | 'queryOverrides',
    string | undefined
>>;

const VALID_DIMENSIONS = new Set<UsageDimension>([
    'agent',
    'model',
    'session',
    'project',
    'workspace',
    'backendMode',
    'source',
]);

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
    const focusDimensionValue = readSingleParam(params.focusDimension);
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
    let scope: ReturnType<typeof parseUsageWidgetPageScope> = null;
    if (scopeValue !== null) {
        try { scope = parseUsageWidgetPageScope(JSON.parse(scopeValue)); } catch { /* Malformed route input has no admitted scope. */ }
    }

    // A route without a period leaves it to the page's one default (`resolveUsagePageDefaultPeriod`).
    const period = isUsagePeriod(periodValue) ? periodValue : undefined;
    const parsedCostMode = UsageQuerySchema.shape.costBasis.safeParse(costModeValue ?? undefined);
    const costMode = parsedCostMode.success ? parsedCostMode.data : UsageQuerySchema.shape.costBasis.parse(undefined);

    const focus = VALID_DIMENSIONS.has(focusDimensionValue as UsageDimension)
        && typeof focusKey === 'string'
        && typeof focusLabel === 'string'
        ? {
            dimension: focusDimensionValue as UsageDimension,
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
    };
}
