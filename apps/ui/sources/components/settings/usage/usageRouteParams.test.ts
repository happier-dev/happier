import { describe, expect, it } from 'vitest';
import { buildUsageRouteParams, resolveUsagePageInitialFilters } from './usageRouteParams';
import { applyUsageWidgetPageScope, readUsageWidgetPageContext, readUsageWidgetPageScope, resolveUsageWidgetPageInitialQuery,
    resolveUsageWidgetPeriod, describeUsageWidgetSlotValue } from './usageWidgetPageContext';
import { formatUsageCalendarPeriod } from '@/sync/domains/usage/usageCalendarPresentation';
import { t } from '@/text';
import { UsageQuerySchema } from '@happier-dev/protocol/inputs/usageQuery';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

describe('Usage route filter owner', () => {
    it('projects optional undefined calendar bounds into strict JSON context without changing the period', () => {
        const query = UsageQuerySchema.parse({ period: { startMs: 1000, endMs: undefined } });
        const context = readUsageWidgetPageContext(readUsageWidgetPageScope(query));
        expect(normalizeStrictJsonValue(context)).toMatchObject({ period: [{ startMs: 1000 }] });
    });
    it('labels followed period slots by their admitted value rather than the toolbar preset', () => {
        expect(describeUsageWidgetSlotValue('period', { relative: '30days' })).toBe(t('usage.last30Days'));
        const absolute = { startMs: 1000, endMs: 2000 };
        expect(describeUsageWidgetSlotValue('period', absolute)).toBe(formatUsageCalendarPeriod(absolute));
    });
    it('retains the exact query calendar and supported clauses through a scoped Session detail route', () => {
        const route = resolveUsagePageInitialFilters({ metric: 'cost', scope: JSON.stringify({ period: { startMs: 1000, endMs: 2000 }, costBasis: 'reported', session: 's1' }),
            queryOverrides: JSON.stringify({ timeZoneOffsetMinutes: -330, granularity: 'week', modelIds: ['specific-model'], workspaceIds: ['workspace'], backendModes: ['acp'], includeActivity: true }) });
        const query = resolveUsageWidgetPageInitialQuery({ initialFilters: route, sessionId: 's1', nowMs: Date.parse('2026-10-09T12:00:00Z'), timeZoneOffsetMinutes: 120 });
        expect(query).toMatchObject({ period: { startMs: 1000, endMs: 2000 }, session: 's1', costBasis: 'reported', metric: 'cost',
            timeZoneOffsetMinutes: -330, granularity: 'week', modelIds: ['specific-model'], workspaceIds: ['workspace'], backendModes: ['acp'], includeActivity: true });
        const roundtrip = resolveUsagePageInitialFilters(buildUsageRouteParams(route));
        expect(roundtrip).toEqual(route);
        expect(resolveUsagePageInitialFilters({ queryOverrides: JSON.stringify({ session: 'other', timeZoneOffsetMinutes: -330 }) })).not.toHaveProperty('queryOverrides');
    });
    it('preserves existing route initialization and rejects malformed scope', () => {
        expect(resolveUsagePageInitialFilters({ period: ['today', 'year'], metric: 'cost', costMode: 'reported', scope: '{broken' })).toEqual({
            period: 'today', metric: 'cost', costMode: 'reported', focus: null,
        });
    });

    it('keeps retained machine focus through the route and into the admitted query', () => {
        const first = { focusDimension: 'machine', focusKey: 'machine-a', focusLabel: 'Studio' };
        const second = { ...first, focusKey: 'machine-b', focusLabel: 'Travel' };
        for (const [params, key] of [[first, 'machine-a'], [second, 'machine-b']] as const) {
            const filters = resolveUsagePageInitialFilters(params);
            expect(resolveUsageWidgetPageInitialQuery({ initialFilters: filters, nowMs: 2000, timeZoneOffsetMinutes: 0 }).machines)
                .toEqual([key]);
            expect(buildUsageRouteParams(filters)).toMatchObject(params);
        }
    });

    it('roundtrips independently selected scope fields without turning metric into page context', () => {
        const scope = { period: { startMs: 1000, endMs: 2000 }, agents: ['codex'], machines: ['machine-a'],
            projects: ['opaque-project'], sources: ['native'], session: null, costBasis: 'estimated' as const };
        const filters = { period: '7days' as const, metric: 'cost' as const, costMode: 'estimated' as const,
            focus: null, scope, layoutId: 'my-view' };
        const params = buildUsageRouteParams(filters);
        const parsed = resolveUsagePageInitialFilters(params);
        expect(parsed).toEqual(filters);
        expect(JSON.parse(params.scope!)).not.toHaveProperty('metric');
        expect(JSON.parse(params.scope!)).not.toHaveProperty('breakdown');
    });

    it('roundtrips explicit unfiltered arrays and the absent Session value', () => {
        const scope = { period: {}, agents: [], machines: [], projects: [], sources: [], session: null, costBasis: 'auto' as const };
        expect(resolveUsagePageInitialFilters(buildUsageRouteParams({ scope })).scope).toEqual(scope);
    });

    it('uses admitted Session scalar and cannot widen it through route or filter input', () => {
        const query = resolveUsageWidgetPageInitialQuery({ sessionId: 'admitted-session', nowMs: Date.parse('2026-10-09T12:00:00Z'),
            timeZoneOffsetMinutes: 120, initialFilters: resolveUsagePageInitialFilters({ metric: 'cost',
                scope: JSON.stringify({ session: 'other-session' }) }) });
        expect(query.session).toBe('admitted-session');
        expect(query.metric).toBe('cost');
        const next = applyUsageWidgetPageScope(query, { session: null, machines: ['machine-a'], costBasis: 'reported' }, 'admitted-session');
        expect(next.session).toBe('admitted-session');
        expect(next.machines).toEqual(['machine-a']);
        expect(next.costBasis).toBe('reported');
        expect(next.metric).toBe('cost');
    });

    it('opens a Session route that carries no period over the whole Session, and keeps a narrowed route period (review F-02)', () => {
        const nowMs = Date.parse('2026-10-09T12:00:00Z');
        const plain = resolveUsageWidgetPageInitialQuery({ sessionId: 's1', nowMs, timeZoneOffsetMinutes: 120,
            initialFilters: resolveUsagePageInitialFilters({ id: 's1' }) });
        expect(plain.period).toEqual({ relative: 'all' });
        const narrowed = resolveUsageWidgetPageInitialQuery({ sessionId: 's1', nowMs, timeZoneOffsetMinutes: 120,
            initialFilters: resolveUsagePageInitialFilters({ id: 's1', period: '30days', scope: JSON.stringify({ agents: ['codex'] }) }) });
        expect(narrowed.period).toEqual({ relative: '30days' });
        expect(narrowed.granularity).toBe('day');
        const account = resolveUsageWidgetPageInitialQuery({ nowMs, timeZoneOffsetMinutes: 120, initialFilters: resolveUsagePageInitialFilters({}) });
        expect(account.period).toEqual({ relative: '7days' });
    });

    it('reads a Session over its whole life unless its route narrowed the period (USAGE-ACCEPT 1118 #17)', () => {
        const query = resolveUsageWidgetPageInitialQuery({ sessionId: 'admitted-session', nowMs: Date.parse('2026-10-09T12:00:00Z'), timeZoneOffsetMinutes: 120 });
        expect(query.period).toEqual({ relative: 'all' });
        const account = resolveUsageWidgetPageInitialQuery({ nowMs: Date.parse('2026-10-09T12:00:00Z'), timeZoneOffsetMinutes: 120 });
        expect(account.period).toEqual({ relative: '7days' });
    });

    it('offers every unfiltered scope as a value while presentation stays widget owned', () => {
        const query = resolveUsageWidgetPageInitialQuery({ nowMs: Date.parse('2026-10-09T12:00:00Z'), timeZoneOffsetMinutes: 120 });
        expect(query.period).toEqual({ relative: '7days' });
        expect(readUsageWidgetPageContext(readUsageWidgetPageScope(query))).toEqual({ period: [query.period], agents: [[]], machines: [[]],
            projects: [[]], sources: [[]], session: [null], costBasis: ['auto'] });
        const today = resolveUsageWidgetPeriod('today', Date.parse('2026-10-09T00:30:00Z'), 120);
        expect(today).toEqual({ period: { relative: 'today' }, granularity: 'hour' });
        expect(resolveUsageWidgetPeriod('year', Date.parse('2026-10-09T12:00:00Z'), 120).granularity).toBe('week');
        expect(resolveUsageWidgetPeriod('all', Date.parse('2026-10-09T12:00:00Z'), 120).granularity).toBe('week');
    });

    it('requests the real series, rhythm, insights and model timeline facts consumed by the widget inventory', () => {
        const query = resolveUsageWidgetPageInitialQuery({ nowMs: Date.parse('2026-10-09T12:00:00Z'), timeZoneOffsetMinutes: 120 });
        expect(query).toMatchObject({ includeSeries: true, includeInsights: true, includeActivity: true, includeLeaders: true,
            includeModelTimeline: true, includeMessageStats: true, activityResolution: 'both' });
    });
});
