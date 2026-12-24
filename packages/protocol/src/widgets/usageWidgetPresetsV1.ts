import { lazyZodSchema } from '../lazyZodSchema.js';
import * as z from '../zodRuntimePolicy.js';
import { zodSchemaToJsonSchemaObject } from '../actions/actionInputJsonSchema.js';
import { instantiateWidgetLayoutFragmentGroupV1, type WidgetLayoutFragmentDraftV1, type WidgetLayoutFragmentGroupV1 } from './widgetLayoutFragmentV1.js';
import { readBuiltinWidgetDescriptorV1 } from './builtinWidgetDescriptorV1.js';
import type { WidgetAreaPresetV1 } from './widgetSurfaceArtifactV1.js';
import { USAGE_QUERY_INPUT_FIELDS, UsageQuerySchema, type UsageQuery } from '../inputs/usageQuery.js';
import { PluginJsonSchemaV2Schema } from '../plugins/contributions/jsonSchema.js';
import type { UsageAnalyticsBreakdownDimension } from '../usage/usageAnalyticsContracts.js';
import type { WidgetSizeV1 } from './widgetPresentationV1.js';
import { proposeWidgetInputDefaultBindingsV1, type WidgetInputDescriptorV1 } from './widgetInputAdmissionV1.js';
import type { WidgetInputBindingsV1, WidgetSurfaceRefV1 } from './widgetInstanceV1.js';

export function isUsageMainWidgetSurfaceV1(surface: WidgetSurfaceRefV1): boolean {
    const { owner } = surface;
    return owner.kind === 'corePage' && owner.pageId === 'usage' && owner.area === 'main';
}

/** Both Usage hosts supply declared follow inputs, including the Session period. */
export function isUsageWidgetFollowSurfaceV1(surface: WidgetSurfaceRefV1): boolean {
    const { owner } = surface;
    return owner.kind === 'corePage' && owner.pageId === 'usage' && (owner.area === 'main' || owner.area === USAGE_SESSION_WIDGET_AREA);
}

/** A Usage page copy follows the fields declared by its widget, as its stock placement does. */
export function readUsagePageWidgetFollowBindingsV1(descriptor: WidgetInputDescriptorV1): WidgetInputBindingsV1 {
    const fields = descriptor.inputs?.fields ?? [];
    return Object.fromEntries(fields.flatMap(field => {
        if (field.contextMode !== 'follow') return [];
        const type = field.inputType;
        const scope = scopes.find(scope => {
            if (type) return 'hostType' in type && type.hostType === 'usageQuery' && type.field === scope.path;
            if (scope.inputType || (field.path !== scope.path && field.path !== `query.${scope.path}`)) return false;
            if (scope.optionsSourceId) {
                // The SDK Usage query declares these string lists as text_list when no host inventory is used.
                return (field.widget === scope.widget && field.optionsSourceId === scope.optionsSourceId)
                    || (scope.widget === 'multiselect' && field.widget === 'text_list' && field.path === `query.${scope.path}`);
            }
            const options = field.options;
            return field.widget === scope.widget && scope.options && options?.length === scope.options.length
                && scope.options.every(choice => options.some(option => option.value === choice.value));
        });
        return scope ? [[field.path, { kind: 'context' as const, slot: scope.path }]] : [];
    }));
}

export const USAGE_WIDGET_PRESET_IDS = ['overview', 'costs', 'work', 'usage', 'plans', 'coach', 'how-you-work', 'sources', 'agents', 'recap'] as const;
export type UsageWidgetPresetId = typeof USAGE_WIDGET_PRESET_IDS[number];
const defaultNames: Readonly<Record<UsageWidgetPresetId, string>> = {
    overview: 'Overview', costs: 'Costs', work: 'Work', usage: 'Usage', plans: 'Plans', coach: 'Coach',
    'how-you-work': 'How you work', sources: 'Sources', agents: 'Agents', recap: 'Recap',
};

const scopes = USAGE_QUERY_INPUT_FIELDS.filter(field => field.contextMode === 'follow');
let cachedScopeSchema: ReturnType<typeof PluginJsonSchemaV2Schema.parse> | undefined;
const scopeSchema = () => (cachedScopeSchema ??= PluginJsonSchemaV2Schema.parse(zodSchemaToJsonSchemaObject(lazyZodSchema(() => z.pick(UsageQuerySchema, {
    period: true, agents: true, machines: true, projects: true, sources: true, session: true, costBasis: true,
})), { target: 'draft-7' })));

type CachedUsageWidgetMeta = Readonly<{
    defaults: WidgetInputBindingsV1;
    followBindings: WidgetInputBindingsV1;
    ownFieldPaths: readonly string[];
}>;
const cachedUsageWidgetMetaById = new Map<string, CachedUsageWidgetMeta>();

function readCachedUsageWidgetMeta(widgetId: string): CachedUsageWidgetMeta {
    const existing = cachedUsageWidgetMetaById.get(widgetId);
    if (existing) return existing;
    const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: widgetId })!;
    const meta: CachedUsageWidgetMeta = {
        defaults: proposeWidgetInputDefaultBindingsV1(descriptor),
        followBindings: readUsagePageWidgetFollowBindingsV1(descriptor),
        ownFieldPaths: descriptor.inputs!.fields.filter(field => field.contextMode === 'own').map(field => field.path),
    };
    cachedUsageWidgetMetaById.set(widgetId, meta);
    return meta;
}

type PresetWidget = Readonly<{ id: string; size: WidgetSizeV1; metric?: UsageQuery['metric']; style?: string; colourBy?: 'intensity' | 'leadingAgent';
    breakdown?: readonly UsageAnalyticsBreakdownDimension[] }>;
type Arrangement = Readonly<{ width: 'half' | 'full'; widgets: readonly PresetWidget[] }>;
const w = (id: string, size: WidgetSizeV1, extra?: Omit<PresetWidget, 'id' | 'size'>): PresetWidget => ({ id, size, ...extra });
/**
 * Each host view is one Card · Lines group (lab `d2views`, `wgusage-CD`): declared sizes pack into the
 * group's two columns — Overview's period figures lead as one band, then the tall daily bars beside
 * capacity (lab d2views-OV) — and a phone stacks the same children in reading order.
 */
const arrangements: Readonly<Record<UsageWidgetPresetId, readonly Arrangement[]>> = {
    // The top band (lab d2top-A, PLAN U5): the daily bars take the left half and the period's figures over
    // Capacity the right half; a phone stacks them in that reading order. Efficiency beside Rhythm (both fill
    // from sessions), so on a first run both partners are empty together.
    overview: [{ width: 'full', widgets: [w('usage_daily', 'tall'), w('usage_period_summary', 'medium'),
        w('usage_capacity', 'medium'), w('usage_projections', 'full'), w('usage_coach', 'full'),
        w('usage_efficiency', 'medium'),
        // Preserve the persisted Reset layout from when stock Overview was seeded with Tokens.
        w('usage_rhythm', 'medium', { metric: 'tokens' })] }],
    // Cost facts holds the money facts and the prices line behind them, so it takes the full band. The daily
    // cost bars sit beside the agents' costs (lab d2views-COST 2-up), two lists of the same height; Efficiency is
    // one compact band, as on Usage, so no column runs past the chart beside it. Plan fit and Outcomes follow.
    costs: [{ width: 'full', widgets: [w('usage_cost_facts', 'full', { metric: 'cost' }), w('usage_daily', 'tall', { metric: 'cost' }),
        w('usage_breakdowns', 'tall', { metric: 'cost', breakdown: ['agent'] }), w('usage_efficiency', 'wide', { metric: 'cost' }),
        w('usage_plan_fit', 'full', { metric: 'cost' }), w('usage_outcomes', 'full', { metric: 'cost' })] }],
    // The flow closes the view with the ledger's own sums drawn from Agent to Project to outcome (lab `d2work` A); a phone
    // keeps the ledger's rows and leaves it out.
    work: [{ width: 'full', widgets: [w('usage_project_ledger', 'large'), w('usage_session_value', 'tall'), w('usage_outcomes', 'tall'),
        w('usage_project_ledger', 'full', { style: 'workFlow' })] }],
    // Daily beside the model breakdown; Efficiency is one compact band, so a period without a basis
    // costs a line, never a tall empty cell beside the chart.
    usage: [{ width: 'full', widgets: [w('usage_daily', 'tall'), w('usage_breakdowns', 'tall', { breakdown: ['model'] }),
        w('usage_efficiency', 'wide'), w('usage_flow', 'full'), w('usage_breakdowns', 'full', { breakdown: ['machine'] })] }],
    // Lab p2sheet-D, a two-column sheet: Limits leads as a view of its own (large: the pool's cells and its order; a
    // full band elsewhere, such as Home, is the compact tile), then where each live window lands beside what each plan
    // is worth (two short lists: Plan fit is one line until a plan has a price), then the reset planner across the
    // coming days as its own band (acceptance 11-21 #3).
    plans: [{ width: 'full', widgets: [w('usage_capacity', 'large'), w('usage_projections', 'medium'), w('usage_plan_fit', 'medium'),
        w('usage_resets', 'full')] }],
    coach: [{ width: 'full', widgets: [w('usage_coach', 'large')] }],
    // Lab u3how: Sky of days leads, Steering by Agent takes its own band (its figures column needs the width), then A day in
    // agents beside Run length (both a row per Agent), Your planet beside Personal records (both short summaries of you),
    // and the typical week beside the typical day. Pairing like heights leaves no gap in either column (R4 leftover).
    // The three charts open on Tokens, the page's choice, so what is shown as chosen is what they draw, also for usage from
    // outside Happier. Busy time is a card's own Metric: only Happier Sessions record it.
    'how-you-work': [{ width: 'full', widgets: [w('usage_rhythm', 'full', { style: 'sky', metric: 'tokens', colourBy: 'leadingAgent' }),
        w('usage_human_loop', 'full', { style: 'tide' }), w('usage_parallel', 'medium', { style: 'lanes' }), w('usage_run_length', 'medium'),
        w('usage_planet', 'medium'), w('usage_recap', 'medium', { style: 'personalRecords' }),
        w('usage_rhythm', 'medium', { style: 'weekTide', metric: 'tokens' }), w('usage_rhythm', 'medium', { style: 'daylight', metric: 'tokens' })] }],
    sources: [{ width: 'full', widgets: [w('usage_sources', 'large'), w('usage_source_coverage', 'medium'), w('usage_unpriced', 'medium')] }],
    // Lab u3ens: the week's Score leads, Orbit beside Crew, the Agent river, Constellation and Shipped as bands.
    agents: [{ width: 'full', widgets: [w('usage_score', 'full'), w('usage_orbit', 'medium'),
        w('usage_breakdowns', 'medium', { style: 'crew', breakdown: ['agent'] }), w('usage_flow', 'full', { style: 'agentRiver' }),
        w('usage_constellation', 'full'), w('usage_outcomes', 'full', { style: 'shipped' })] }],
    // Lab urecap-M (PLAN §4.7 `urecap`, monthly/year report) is one report: the period's sentence, its one fact row, the
    // period by Agent second (the Recap draws the stock Usage flow body inside it, so its highlights can follow the chart),
    // its highlights, Play and Share in its header; then night work. Period summary is not mounted: its figures are the
    // Recap's fact row. The page's period picks the month or the year (acceptance 78 N4).
    recap: [{ width: 'full', widgets: [w('usage_recap', 'full'), w('usage_night_shift', 'full')] }],
};

/**
 * One Session's usage is its own question (why did it cost this): the autopsy, then what shaped it. Efficiency is not
 * mounted: its per-merged-PR and kept-change ratios are per period, and one Session has none (acceptance 11-21 #15).
 */
export const USAGE_SESSION_WIDGET_PRESET_ID = 'session';
export const USAGE_SESSION_WIDGET_AREA = 'session';
const sessionArrangement: Arrangement = { width: 'full', widgets: [w('usage_session_value', 'large'),
    w('usage_breakdowns', 'full', { breakdown: ['model'] })] };

function usageFragmentGroup(arrangement: Arrangement, overrideMetric?: UsageQuery['metric']): WidgetLayoutFragmentGroupV1 {
    return {
        width: arrangement.width, frameStyle: 'card', dividers: 'hairline',
        children: arrangement.widgets.map(widget => {
            const { defaults, followBindings, ownFieldPaths } = readCachedUsageWidgetMeta(widget.id);
            const metric = overrideMetric ?? widget.metric;
            const bindings: Record<string, WidgetInputBindingsV1[string]> = { ...followBindings };
            // Legacy routes open Overview. Their presentation seed must
            // not replace the independent defaults of other named views.
            for (const path of ownFieldPaths) {
                const override = path === 'metric' ? metric : path === 'breakdown' && widget.breakdown ? [...widget.breakdown]
                    : path === 'style' ? widget.style : path === 'colourBy' ? widget.colourBy : undefined;
                const binding = override === undefined ? defaults[path] : { kind: 'value' as const, value: override };
                if (binding) bindings[path] = binding;
            }
            return { kind: 'widget', size: widget.size,
                frameStyle: 'plain', instance: { v: 1, definition: { kind: 'builtin', id: widget.id }, bindings } };
        }),
    };
}

function usageFragment(name: string, arrangement: Arrangement, overrideMetric?: UsageQuery['metric']): WidgetLayoutFragmentDraftV1 {
    const group = usageFragmentGroup(arrangement, overrideMetric);
    const applicableScopes = scopes.filter(field => group.children.some(child => Object.hasOwn(child.instance.bindings, field.path)));
    return { name, inputs: { fields: applicableScopes.map(field => ({ ...field, required: true })) }, inputSchema: scopeSchema(), group };
}

/** Portable fragments have no placement identities; the platform allocates each host occurrence. */
export function createUsageWidgetPresetFragments(names: Readonly<Record<UsageWidgetPresetId, string>>, options?: Readonly<{ initialMetric?: UsageQuery['metric'] }>):
    Readonly<Record<UsageWidgetPresetId, readonly WidgetLayoutFragmentDraftV1[]>> {
    const fragments: Partial<Record<UsageWidgetPresetId, readonly WidgetLayoutFragmentDraftV1[]>> = {};
    for (const id of USAGE_WIDGET_PRESET_IDS) fragments[id] = arrangements[id].map(arrangement =>
        usageFragment(names[id], arrangement, id === 'overview' ? options?.initialMetric : undefined));
    return fragments as Record<UsageWidgetPresetId, readonly WidgetLayoutFragmentDraftV1[]>;
}

/** The Session route's one view, in its own area so a Session never lists the Account's tabs. */
export function createUsageSessionWidgetPresets(name = 'Session'): readonly WidgetAreaPresetV1[] {
    const group = usageFragmentGroup(sessionArrangement);
    return [{ id: USAGE_SESSION_WIDGET_PRESET_ID, name, items: [instantiateWidgetLayoutFragmentGroupV1(group, {
        groupId: `${USAGE_SESSION_WIDGET_PRESET_ID}:group:0`,
        childIds: group.children.map((_, child) => `${USAGE_SESSION_WIDGET_PRESET_ID}:group:0:widget:${child}`) })] }];
}

/** Host metadata is localized by the mounted page, never read from a caller's layout input. */
export function createUsageWidgetPresets(names: Readonly<Record<UsageWidgetPresetId, string>> = defaultNames, options?: Readonly<{ initialMetric?: UsageQuery['metric'] }>): readonly WidgetAreaPresetV1[] {
    return USAGE_WIDGET_PRESET_IDS.map(id => ({ id, name: names[id], items: arrangements[id].map((arrangement, index) => {
        const group = usageFragmentGroup(arrangement, id === 'overview' ? options?.initialMetric : undefined);
        return instantiateWidgetLayoutFragmentGroupV1(group, { groupId: `${id}:group:${index}`,
            childIds: group.children.map((_, child) => `${id}:group:${index}:widget:${child}`) });
    }) }));
}
