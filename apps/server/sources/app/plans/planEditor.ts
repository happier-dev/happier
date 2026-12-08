import type { HomePlansEditorApplyInputV1, HomePlansEditorPreviewInputV1, HomePlansEditorReadV1 } from '@happier-dev/protocol/home/governance';
import type { PlansConfigV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { readPlansFeatureEnv } from '@/app/features/catalog/readFeatureEnv';

import { capPinLimit } from './accountLimits';
import { applyPlansOverrideValues, parsePlansOverrideDocument, readPlansBaselineConfig,
    type PlansOverrideDocument, type PlansOverrideValues } from './plansConfig';

type EditorChangeInput = HomePlansEditorPreviewInputV1 | HomePlansEditorApplyInputV1;
type PlanEditorState = Readonly<{
    baseline: PlansConfigV1;
    document: PlansOverrideDocument;
    activeValues: PlansOverrideValues;
    effective: PlansConfigV1;
    scheduled: PlansOverrideDocument['scheduled'];
}>;
type ReadResult = Readonly<{ ok: true; state: PlanEditorState }> | Readonly<{ ok: false; error: string }>;
type Field = HomePlansEditorReadV1['fields'][number];

const hasOwn = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);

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
    const scheduled = document.scheduled;
    const matured = scheduled && Date.parse(scheduled.effectiveAt) <= now.getTime() ? scheduled : undefined;
    const activeValues = matured?.values ?? document.active;
    return { ok: true, state: {
        baseline: baseline.config, document, activeValues,
        effective: projectEffectivePlanConfig(baseline.config, activeValues), scheduled: matured ? undefined : scheduled,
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
        ? projectEffectivePlanConfig(state.baseline, state.scheduled.values) : null;
    return { revision, catalog: state.baseline, effective: state.effective,
        fields: fieldsFor(state.baseline, state.effective, state.activeValues),
        scheduled: state.scheduled && scheduledConfig ? {
            effectiveAt: state.scheduled.effectiveAt,
            fields: fieldsFor(state.baseline, scheduledConfig, state.scheduled.values),
        } : null };
}

/** Only a scheduled reduction in the current plan needs a person-facing notice. */
export function readScheduledPlanLowering(env: NodeJS.ProcessEnv, now: Date, planId: string | null) {
    if (!planId || readPlansFeatureEnv(env).plansOverridesRaw === null) return null;
    const read = readPlanEditorState(env, now);
    if (!read.ok) return null;
    const { baseline, effective, activeValues, scheduled } = read.state;
    if (!scheduled) return null;
    const scheduledConfig = projectEffectivePlanConfig(baseline, scheduled.values);
    const currentFields = fieldsFor(baseline, effective, activeValues);
    const futureFields = new Map(fieldsFor(baseline, scheduledConfig, scheduled.values)
        .map(field => [field.path, field]));
    const changes = currentFields.flatMap(field => {
        if (field.path !== 'graceDays' && !field.path.startsWith(`plans.${planId}.limits.`)) return [];
        const next = futureFields.get(field.path)?.effectiveValue;
        const prior = field.effectiveValue;
        if (next === undefined || next === null || prior !== null && next >= prior) return [];
        return [{ path: field.path, from: prior, to: next }];
    });
    return changes.length ? { effectiveAt: scheduled.effectiveAt, changes } : null;
}

export type PlanEditorCandidate = Readonly<{ ok: true; candidate: PlansConfigV1; document: PlansOverrideDocument }>
    | Readonly<{ ok: false; error: string }>;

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
    const document: PlansOverrideDocument = future === null
        ? { v: 1, active: next }
        : { v: 1, active: state.activeValues, scheduled: { effectiveAt: input.effectiveAt!, values: next } };
    if (!parsePlansOverrideDocument(JSON.stringify(document), state.baseline)) {
        return { ok: false, error: 'invalid_plan_limit' };
    }
    return { ok: true, candidate: projectEffectivePlanConfig(state.baseline, next), document };
}
