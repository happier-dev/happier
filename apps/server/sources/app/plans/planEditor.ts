import type { HomePlansEditorApplyInputV1, HomePlansEditorPreviewInputV1, HomePlansEditorReadV1 } from '@happier-dev/protocol/home/governance';
import { hasPaidPlanPrices, type PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { findPlanReductions } from '@happier-dev/protocol/plans/planLowerings';

import { readPlansFeatureEnv } from '@/app/features/catalog/readFeatureEnv';

import { CLOUD_TEAM_MEMBER_LIMITS } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { capPinLimit } from './accountLimits';
import { applyPlansOverrideValues, isCloudPlansCatalog, parsePlansOverrideDocument, readPlansBaselineConfig,
    type PlansOverrideDocument, type PlansOverrideValues } from './plansConfig';

type EditorChangeInput = HomePlansEditorPreviewInputV1 | HomePlansEditorApplyInputV1;
type PlanEditorState = Readonly<{
    cloud: boolean;
    baseline: PlansConfigV1;
    document: PlansOverrideDocument;
    activeValues: PlansOverrideValues;
    effective: PlansConfigV1;
    scheduled: PlansOverrideDocument['scheduled'];
}>;
type ReadResult = Readonly<{ ok: true; state: PlanEditorState }> | Readonly<{ ok: false; error: string }>;
type Field = HomePlansEditorReadV1['fields'][number];

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const CLOUD_PLAN_LOWERING_NOTICE_MS = 30 * 24 * 60 * 60 * 1000;
const TEAM_SUBSCRIBER_CAP_PATH = 'teams.maxActiveSubscribers';
const SUBSCRIBER_CAP_SUFFIX = '.maxActiveSubscribers';

function projectEffectivePlanConfig(base: PlansConfigV1, values: PlansOverrideValues): PlansConfigV1 {
    const config = applyPlansOverrideValues(base, values);
    return { ...config, plans: config.plans.map(plan => ({
        ...plan, limits: { ...plan.limits, pinnedSessions: capPinLimit(plan.limits.pinnedSessions) },
    })) };
}

/** One editor state derived from the same Plans config owner all consumers use. */
export function readPlanEditorState(env: NodeJS.ProcessEnv, now: Date): ReadResult {
    const baseline = readPlansBaselineConfig(env);
    if (!baseline.ok || !baseline.config) return { ok: false, error: 'plans_unavailable' };
    const raw = readPlansFeatureEnv(env).plansOverridesRaw;
    const document = raw === null ? { v: 1 as const, active: {} } : parsePlansOverrideDocument(raw, baseline.config);
    if (!document) return { ok: false, error: 'plans_overrides_invalid' };
    return { ok: true, state: planEditorState(isCloudPlansCatalog(env), baseline.config, document, now) };
}

function planEditorState(cloud: boolean, baseline: PlansConfigV1, document: PlansOverrideDocument, now: Date): PlanEditorState {
    const { scheduled } = document;
    const matured = scheduled && Date.parse(scheduled.effectiveAt) <= now.getTime() ? scheduled : undefined;
    const activeValues = matured?.values ?? document.active;
    return { cloud, baseline, document, activeValues, effective: projectEffectivePlanConfig(baseline, activeValues),
        scheduled: matured ? undefined : scheduled };
}

function subscriberCapField(path: string, protocolDefault: number | null | undefined,
    effectiveValue: number | null | undefined, overrideValue: number | null | undefined): Field {
    return { path, protocolDefault: protocolDefault ?? null, effectiveValue: effectiveValue ?? null,
        isOverridden: overrideValue !== undefined, ...(overrideValue !== undefined && { overrideValue }) };
}

function fieldsFor(base: PlansConfigV1, effective: PlansConfigV1, values: PlansOverrideValues): Field[] {
    const fields: Field[] = [{ path: 'graceDays', protocolDefault: base.graceDays,
        effectiveValue: effective.graceDays, isOverridden: hasOwn(values, 'graceDays'),
        ...(hasOwn(values, 'graceDays') && { overrideValue: values.graceDays! }) }];
    for (const plan of base.plans) {
        const live = effective.plans.find(candidate => candidate.id === plan.id)!;
        if (hasPaidPlanPrices(plan.prices)) {
            fields.push(subscriberCapField(`plans.${plan.id}${SUBSCRIBER_CAP_SUFFIX}`, plan.maxActiveSubscribers,
                live.maxActiveSubscribers, values.subscriberCaps?.plans?.[plan.id]));
        }
        const overrides = values.plans?.[plan.id];
        for (const [key, protocolDefault] of Object.entries(plan.limits)) {
            if (protocolDefault === undefined || key === 'managedServers' || key === 'serverMonitors') continue;
            const isOverridden = !!overrides && hasOwn(overrides, key);
            const effectiveValue = live.limits[key as keyof typeof live.limits] ?? null;
            fields.push({ path: `plans.${plan.id}.limits.${key}`,
                protocolDefault: key === 'pinnedSessions' ? capPinLimit(protocolDefault) : protocolDefault,
                effectiveValue, isOverridden, ...(isOverridden && {
                    overrideValue: key === 'pinnedSessions' ? effectiveValue : overrides![key]!,
                }) });
        }
    }
    if (base.teams && hasPaidPlanPrices(base.teams.seatPrices)) {
        fields.push(subscriberCapField(TEAM_SUBSCRIBER_CAP_PATH, base.teams.maxActiveSubscribers,
            effective.teams?.maxActiveSubscribers, values.subscriberCaps?.team));
    }
    return fields;
}

export function projectPlanEditor(state: PlanEditorState, revision: number): HomePlansEditorReadV1 {
    const scheduledConfig = state.scheduled
        ? projectEffectivePlanConfig(state.baseline, state.scheduled.values) : null;
    return { revision, catalog: state.baseline, effective: state.effective,
        fields: fieldsFor(state.baseline, state.effective, state.activeValues),
        scheduled: state.scheduled && scheduledConfig ? {
            effectiveAt: state.scheduled.effectiveAt,
            fields: fieldsFor(state.baseline, scheduledConfig, state.scheduled.values),
        } : null };
}

/** Only a scheduled reduction in the current plan needs a person-facing notice. */
export function readScheduledPlanLowering(env: NodeJS.ProcessEnv, now: Date, planId: string | null, viaTeam: boolean) {
    if (!planId || readPlansFeatureEnv(env).plansOverridesRaw === null) return null;
    const read = readPlanEditorState(env, now);
    if (!read.ok) return null;
    const { baseline, scheduled } = read.state;
    if (!scheduled) return null;
    const scheduledConfig = projectEffectivePlanConfig(baseline, scheduled.values);
    const prefix = `plans.${planId}.limits.`;
    const changes = findPlanReductions(read.state.effective, scheduledConfig).filter(({ path }) => {
        if (path === 'graceDays') return true;
        if (!path.startsWith(prefix)) return false;
        return !(viaTeam && read.state.cloud && hasOwn(CLOUD_TEAM_MEMBER_LIMITS, path.slice(prefix.length)));
    });
    return changes.length ? { effectiveAt: scheduled.effectiveAt, changes } : null;
}

export type PlanEditorCandidate = Readonly<{ ok: true; candidate: PlansConfigV1; state: PlanEditorState }>
    | Readonly<{ ok: false; error: string }>;

function rebasePlanFields(active: Readonly<Record<string, number | null>> = {},
    scheduled: Readonly<Record<string, number | null>> = {}, next: Readonly<Record<string, number | null>> = {}) {
    const fields = { ...next };
    for (const key of new Set([...Object.keys(active), ...Object.keys(scheduled)])) {
        const value = scheduled[key];
        if (value === active[key]) continue;
        if (value === undefined) delete fields[key];
        else fields[key] = value;
    }
    return fields;
}

/** A pending snapshot changes only the overrides that differ from its active snapshot. */
function rebaseScheduledValues(active: PlansOverrideValues, scheduled: PlansOverrideValues, next: PlansOverrideValues): PlansOverrideValues {
    const graceDays = scheduled.graceDays === active.graceDays ? next.graceDays : scheduled.graceDays;
    const plans: Record<string, Record<string, number | null>> = {};
    for (const id of new Set([...Object.keys(active.plans ?? {}), ...Object.keys(scheduled.plans ?? {}), ...Object.keys(next.plans ?? {})])) {
        const fields = rebasePlanFields(active.plans?.[id], scheduled.plans?.[id], next.plans?.[id]);
        if (Object.keys(fields).length) plans[id] = fields;
    }
    const planCaps = rebasePlanFields(active.subscriberCaps?.plans, scheduled.subscriberCaps?.plans, next.subscriberCaps?.plans);
    const teamCap = scheduled.subscriberCaps?.team === active.subscriberCaps?.team
        ? next.subscriberCaps?.team : scheduled.subscriberCaps?.team;
    const subscriberCaps = planSubscriberCaps(planCaps, teamCap);
    return { ...(graceDays !== undefined && { graceDays }), ...(Object.keys(plans).length > 0 && { plans }),
        ...(subscriberCaps && { subscriberCaps }) };
}

function planSubscriberCaps(plans: Record<string, number | null>, team: number | null | undefined) {
    const hasPlanCaps = Object.keys(plans).length !== 0;
    return hasPlanCaps || team !== undefined
        ? { ...(hasPlanCaps && { plans }), ...(team !== undefined && { team }) } : undefined;
}

/** A path is editable exactly when the catalog projects that field. */
export function preparePlanEditorChange(state: PlanEditorState, input: EditorChangeInput, now: Date): PlanEditorCandidate {
    const legal = new Set(fieldsFor(state.baseline, state.effective, state.activeValues).map(field => field.path));
    const next: { graceDays?: number; plans?: Record<string, Record<string, number | null>>;
        subscriberCaps?: PlansOverrideValues['subscriberCaps'] } = input.resetAll
        ? {} : { ...state.activeValues, plans: Object.fromEntries(Object.entries(state.activeValues.plans ?? {})
            .map(([id, fields]) => [id, { ...fields }])) };
    const planCaps = { ...next.subscriberCaps?.plans };
    let teamCap = next.subscriberCaps?.team;
    for (const change of input.changes) {
        if (!legal.has(change.path)) return { ok: false, error: 'invalid_plan_field' };
        if (change.path === 'graceDays') {
            if ('reset' in change) delete next.graceDays;
            else if (change.value !== null) next.graceDays = change.value;
            else return { ok: false, error: 'invalid_plan_field' };
            continue;
        }
        if (change.path === TEAM_SUBSCRIBER_CAP_PATH) {
            teamCap = 'reset' in change ? undefined : change.value;
            continue;
        }
        if (change.path.endsWith(SUBSCRIBER_CAP_SUFFIX)) {
            const planId = change.path.slice('plans.'.length, -SUBSCRIBER_CAP_SUFFIX.length);
            if ('reset' in change) delete planCaps[planId];
            else planCaps[planId] = change.value;
            continue;
        }
        const limitSeparator = change.path.lastIndexOf('.limits.');
        const planId = change.path.slice('plans.'.length, limitSeparator);
        const key = change.path.slice(limitSeparator + '.limits.'.length);
        const fields = next.plans?.[planId] ?? {};
        if ('reset' in change) delete fields[key];
        else fields[key] = change.value;
        if (Object.keys(fields).length) (next.plans ??= {})[planId] = fields;
        else if (next.plans) delete next.plans[planId];
    }
    const subscriberCaps = planSubscriberCaps(planCaps, teamCap);
    if (subscriberCaps) next.subscriberCaps = subscriberCaps;
    else delete next.subscriberCaps;
    if (next.plans && Object.keys(next.plans).length === 0) delete next.plans;
    const future = input.effectiveAt ? Date.parse(input.effectiveAt) : null;
    if (future !== null && future <= now.getTime()) return { ok: false, error: 'invalid_effective_at' };
    const pending = state.scheduled;
    const rebased = future === null && pending
        ? { effectiveAt: pending.effectiveAt, values: rebaseScheduledValues(state.activeValues, pending.values, next) }
        : undefined;
    const document: PlansOverrideDocument = {
        v: 1,
        ...(future === null
            ? { active: next, ...(rebased && { scheduled: rebased }) }
            : { active: state.activeValues, scheduled: { effectiveAt: new Date(future).toISOString(), values: next } }),
    };
    const validated = parsePlansOverrideDocument(JSON.stringify(document), state.baseline);
    if (!validated) {
        return { ok: false, error: 'invalid_plan_limit' };
    }
    const candidate = projectEffectivePlanConfig(state.baseline, next);
    // An undated preview only counts the impact. Applying or previewing a particular date checks the notice.
    if (state.cloud && (future !== null || 'expectedRevision' in input)) {
        const minEffectiveAt = now.getTime() + CLOUD_PLAN_LOWERING_NOTICE_MS;
        if ((future ?? now.getTime()) < minEffectiveAt && findPlanReductions(state.effective, candidate).length > 0) {
            return { ok: false, error: 'plan_lowering_notice_required' };
        }
        if (pending && rebased && Date.parse(rebased.effectiveAt) < minEffectiveAt) {
            const noticed = new Set(findPlanReductions(state.effective, projectEffectivePlanConfig(state.baseline, pending.values))
                .map(({ path }) => path));
            const lowerings = findPlanReductions(candidate,
                projectEffectivePlanConfig(state.baseline, rebased.values));
            if (lowerings.some(({ path }) => !noticed.has(path))) return { ok: false, error: 'plan_lowering_notice_required' };
        }
    }
    return { ok: true, candidate, state: planEditorState(state.cloud, state.baseline, validated, now) };
}
