import type { HomePlansEditorApplyInputV1, HomePlansEditorPreviewInputV1, HomePlansEditorReadV1 } from '@happier-dev/protocol/home/governance';
import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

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

function projectEffectivePlanConfig(
    base: PlansConfigV1, values: PlansOverrideValues, subscriberCaps: PlansOverrideDocument['subscriberCaps'],
): PlansConfigV1 {
    const config = applyPlansOverrideValues(base, values, subscriberCaps);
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
    const scheduled = document.scheduled;
    const matured = scheduled && Date.parse(scheduled.effectiveAt) <= now.getTime() ? scheduled : undefined;
    const activeValues = matured?.values ?? document.active;
    return { ok: true, state: {
        cloud: isCloudPlansCatalog(env), baseline: baseline.config, document, activeValues,
        effective: projectEffectivePlanConfig(baseline.config, activeValues, document.subscriberCaps), scheduled: matured ? undefined : scheduled,
    } };
}

function fieldsFor(base: PlansConfigV1, effective: PlansConfigV1, values: PlansOverrideValues): Field[] {
    const fields: Field[] = [{ path: 'graceDays', protocolDefault: base.graceDays,
        effectiveValue: effective.graceDays, isOverridden: hasOwn(values, 'graceDays'),
        ...(hasOwn(values, 'graceDays') && { overrideValue: values.graceDays! }) }];
    for (const plan of base.plans) {
        const live = effective.plans.find(candidate => candidate.id === plan.id)!;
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
    return fields;
}

export function projectPlanEditor(state: PlanEditorState, revision: number): HomePlansEditorReadV1 {
    const scheduledConfig = state.scheduled
        ? projectEffectivePlanConfig(state.baseline, state.scheduled.values, state.document.subscriberCaps) : null;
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
    const scheduledConfig = projectEffectivePlanConfig(baseline, scheduled.values, read.state.document.subscriberCaps);
    const prefix = `plans.${planId}.limits.`;
    const changes = findPlanReductions(read.state.effective, scheduledConfig).filter(({ path }) => {
        if (path === 'graceDays') return true;
        if (!path.startsWith(prefix)) return false;
        return !(viaTeam && read.state.cloud && hasOwn(CLOUD_TEAM_MEMBER_LIMITS, path.slice(prefix.length)));
    });
    return changes.length ? { effectiveAt: scheduled.effectiveAt, changes } : null;
}

export type PlanEditorCandidate = Readonly<{ ok: true; candidate: PlansConfigV1; document: PlansOverrideDocument }>
    | Readonly<{ ok: false; error: string }>;

/** A pending snapshot changes only the overrides that differ from its active snapshot. */
function rebaseScheduledValues(active: PlansOverrideValues, scheduled: PlansOverrideValues, next: PlansOverrideValues): PlansOverrideValues {
    const graceDays = scheduled.graceDays === active.graceDays ? next.graceDays : scheduled.graceDays;
    const plans: Record<string, Record<string, number | null>> = {};
    for (const id of new Set([...Object.keys(active.plans ?? {}), ...Object.keys(scheduled.plans ?? {}), ...Object.keys(next.plans ?? {})])) {
        const before = active.plans?.[id] ?? {};
        const pending = scheduled.plans?.[id] ?? {};
        const fields = { ...next.plans?.[id] };
        for (const key of new Set([...Object.keys(before), ...Object.keys(pending)])) {
            const value = pending[key];
            if (value === before[key]) continue;
            if (value === undefined) delete fields[key];
            else fields[key] = value;
        }
        if (Object.keys(fields).length) plans[id] = fields;
    }
    return { ...(graceDays !== undefined && { graceDays }), ...(Object.keys(plans).length > 0 && { plans }) };
}

/** A path is editable exactly when the catalog projects that field. */
export function preparePlanEditorChange(state: PlanEditorState, input: EditorChangeInput, now: Date): PlanEditorCandidate {
    const legal = new Set(fieldsFor(state.baseline, state.effective, state.activeValues).map(field => field.path));
    const next: { graceDays?: number; plans?: Record<string, Record<string, number | null>> } = input.resetAll
        ? {} : { ...state.activeValues, plans: Object.fromEntries(Object.entries(state.activeValues.plans ?? {})
            .map(([id, fields]) => [id, { ...fields }])) };
    for (const change of input.changes) {
        if (!legal.has(change.path)) return { ok: false, error: 'invalid_plan_field' };
        if (change.path === 'graceDays') {
            if ('reset' in change) delete next.graceDays;
            else if (change.value !== null) next.graceDays = change.value;
            else return { ok: false, error: 'invalid_plan_field' };
            continue;
        }
        const [, planId, , key] = change.path.split('.');
        if (!planId || !key) return { ok: false, error: 'invalid_plan_field' };
        const fields = next.plans?.[planId] ?? {};
        if ('reset' in change) delete fields[key];
        else fields[key] = change.value;
        if (Object.keys(fields).length) (next.plans ??= {})[planId] = fields;
        else if (next.plans) delete next.plans[planId];
    }
    if (next.plans && Object.keys(next.plans).length === 0) delete next.plans;
    const future = input.effectiveAt ? Date.parse(input.effectiveAt) : null;
    if (future !== null && future <= now.getTime()) return { ok: false, error: 'invalid_effective_at' };
    const pending = state.scheduled;
    const rebased = future === null && pending
        ? { effectiveAt: pending.effectiveAt, values: rebaseScheduledValues(state.activeValues, pending.values, next) }
        : undefined;
    const { subscriberCaps } = state.document;
    const document: PlansOverrideDocument = {
        v: 1, ...(subscriberCaps && { subscriberCaps }),
        ...(future === null
            ? { active: next, ...(rebased && { scheduled: rebased }) }
            : { active: state.activeValues, scheduled: { effectiveAt: input.effectiveAt!, values: next } }),
    };
    if (!parsePlansOverrideDocument(JSON.stringify(document), state.baseline)) {
        return { ok: false, error: 'invalid_plan_limit' };
    }
    const candidate = projectEffectivePlanConfig(state.baseline, next, subscriberCaps);
    // An undated preview only counts the impact. Applying or previewing a particular date checks the notice.
    if (state.cloud && (future !== null || 'expectedRevision' in input)) {
        const minEffectiveAt = now.getTime() + CLOUD_PLAN_LOWERING_NOTICE_MS;
        if ((future ?? now.getTime()) < minEffectiveAt && findPlanReductions(state.effective, candidate).length > 0) {
            return { ok: false, error: 'plan_lowering_notice_required' };
        }
        if (pending && rebased && Date.parse(rebased.effectiveAt) < minEffectiveAt) {
            const noticed = new Set(findPlanReductions(state.effective, projectEffectivePlanConfig(state.baseline, pending.values, subscriberCaps))
                .map(({ path }) => path));
            const lowerings = findPlanReductions(candidate,
                projectEffectivePlanConfig(state.baseline, rebased.values, subscriberCaps));
            if (lowerings.some(({ path }) => !noticed.has(path))) return { ok: false, error: 'plan_lowering_notice_required' };
        }
    }
    return { ok: true, candidate, document };
}
