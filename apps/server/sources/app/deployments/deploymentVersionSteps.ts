import {
    decideDeploymentVersionV1,
    DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1,
    type DeploymentVersionStepHistoryKindV1,
    type DeploymentVersionRuleV1,
    type DeploymentVersionStepGuardReadingV1,
    type DeploymentVersionServingV1,
    type DeploymentVersionStepAudienceV1,
    type DeploymentVersionStepsInputV1,
    type DeploymentVersionStepsViewV1,
    type DeploymentVersionStoredStepsV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol';
import type { FlagVersionComparisonResult } from '@happier-dev/plugins-telemetry/analytics';
import { activeDeploymentVersionTest } from './deploymentVersionLifecycle';

function readStepAudience(rules: DeploymentVersionRuleV1[], ruleId: string): DeploymentVersionStepAudienceV1 | undefined {
    const rule = rules.find(candidate => candidate.id === ruleId);
    if (!rule) return { kind: 'off' };
    if (rule.kind === 'share') return { kind: rule.off ? 'off' : 'share', versionId: rule.versionId, percent: rule.percent };
    if (rule.kind === 'everyone') return { kind: rule.off ? 'off' : 'everyone', versionId: rule.versionId };
    return undefined;
}

function livePercent(audience: DeploymentVersionStepAudienceV1 | undefined, versionId: string) {
    if (!audience || audience.kind === 'off' || audience.versionId !== versionId) return undefined;
    return audience.kind === 'everyone' ? 100 : audience.percent;
}

function sameStepAudience(a: DeploymentVersionStepAudienceV1, b: DeploymentVersionStepAudienceV1): boolean {
    if (a.kind === 'off' || b.kind === 'off') return sameStrictJsonValue(a, b);
    return a.versionId === b.versionId && livePercent(a, a.versionId) === livePercent(b, a.versionId);
}

export function projectDeploymentVersionSteps(steps: DeploymentVersionStoredStepsV1, serving: DeploymentVersionServingV1,
    includeStepGuards?: true): DeploymentVersionStepsViewV1 {
    const { previous, look, guards, ruleId, versionId, percents, advance = 'manual', dueAtMs } = steps;
    const percent = livePercent(readStepAudience(serving.rules, ruleId), versionId);
    const index = percent === undefined ? -1 : percents.indexOf(percent);
    const testHold = activeDeploymentVersionTest(serving.test) ? DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 : null;
    const base: DeploymentVersionStepsViewV1 = { ruleId, versionId, percents, advance: includeStepGuards ? advance : 'manual',
        activeIndex: index < 0 ? null : index, restore: previous.at(-1) ?? null, hold: testHold };
    if (!includeStepGuards) return base;
    return { ...base, hold: look?.hold === 'restored' ? look.hold : testHold ?? look?.hold ?? null,
        ...(dueAtMs === undefined || percent === 100 ? {} : { dueAtMs }),
        ...(guards ? { guards: guards.map(guard => ({
            ...guard, last: look?.readings.find(reading => reading.measure.id === guard.measure.id) ?? null,
        })) } : {}),
        ...(look ? { lookedAtMs: look.lookedAtMs, nextLookAtMs: look.nextLookAtMs } : {}),
    };
}

export function retainsDeploymentVersionSteps(steps: DeploymentVersionStoredStepsV1, current: DeploymentVersionServingV1,
    proposed: DeploymentVersionServingV1): boolean {
    const rule = (serving: DeploymentVersionServingV1) => serving.rules.find(rule => rule.id === steps.ruleId);
    const versions = new Set(proposed.versions.map(version => version.id));
    return sameStrictJsonValue(rule(current), rule(proposed)) && versions.has(steps.versionId)
        && steps.previous.every(audience => !('versionId' in audience) || versions.has(audience.versionId));
}

type AudienceStepChange = { steps?: DeploymentVersionStoredStepsV1 | null; kind?: DeploymentVersionStepHistoryKindV1; restoredRuleId?: string };

export function changeDeploymentVersionSteps(current: DeploymentVersionServingV1, rules: DeploymentVersionRuleV1[],
    existing: DeploymentVersionStoredStepsV1 | undefined, input: DeploymentVersionStepsInputV1 | undefined): AudienceStepChange | null {
    if (input && !current.versions.some(version => version.id === input.versionId)) return null;
    const plan = input ?? existing;
    if (!plan) return {};
    const previous = existing?.ruleId === plan.ruleId && existing.versionId === plan.versionId ? existing.previous : [];
    const before = readStepAudience(current.rules, plan.ruleId);
    const after = readStepAudience(rules, plan.ruleId);
    if (!before || !after) return input ? null : { steps: null, kind: 'stepsEnded' };
    if (sameStepAudience(before, after)) return input ? { steps: { ...plan, previous } } : {};

    // A return to a checkpoint consumes it even when the slider sends the plan again.
    const checkpoint = previous.findIndex(audience => sameStepAudience(audience, after));
    if (checkpoint !== -1) return {
        steps: { ...plan, previous: previous.slice(0, checkpoint) }, kind: 'stepRestored', restoredRuleId: plan.ruleId,
    };

    const beforePercent = livePercent(before, plan.versionId);
    const afterPercent = livePercent(after, plan.versionId);
    const next = plan.percents.find(percent => beforePercent === undefined || percent > beforePercent);
    if (afterPercent === undefined || (input ? !plan.percents.includes(afterPercent) : next !== afterPercent)) {
        return input ? null : { steps: null, kind: 'stepsEnded' };
    }
    const advanced = beforePercent === undefined || afterPercent > beforePercent;
    const savesCheckpoint = previous.length === 0 || advanced;
    return { steps: { ...plan, previous: savesCheckpoint ? [...previous, before] : previous },
        ...(advanced ? { kind: 'stepAdvanced' } : {}) };
}

const guardLookIntervalMs = 60 * 60 * 1000;

export function armDeploymentVersionStep(steps: DeploymentVersionStoredStepsV1, serving: DeploymentVersionServingV1,
    key: string, publishedRevision: number, nowMs: number, previous?: DeploymentVersionStoredStepsV1): DeploymentVersionStoredStepsV1 {
    const rule = serving.rules.find(rule => rule.id === steps.ruleId);
    const percent = livePercent(readStepAudience(serving.rules, steps.ruleId), steps.versionId);
    if (!rule || percent === undefined || percent === 100) return { ...steps, dueAtMs: undefined, look: undefined };
    const advances = steps.advance === 'automatic' && steps.percents.some(next => next > percent);
    if (!advances && !steps.guards?.length) return { ...steps, dueAtMs: undefined, look: undefined };
    const fallback = decideDeploymentVersionV1({ key, revision: publishedRevision, serving: { ...serving, test: null } },
        { path: '/', consent: 'refused', pins: [] }, nowMs);
    const dueAtMs = advances && steps.dueAtMs !== undefined
        ? previous?.look && previous.dueAtMs === steps.dueAtMs
            ? nowMs + (steps.dueAtMs - previous.look.publishedAtMs)
            : steps.dueAtMs
        : undefined;
    const nextLookAtMs = Math.min(dueAtMs ?? Infinity, steps.guards?.length ? nowMs + guardLookIntervalMs : Infinity);
    const checkpoint = steps.previous.length || !steps.guards?.length ? steps.previous : [{ kind: 'off' as const }];
    return { ...steps, previous: checkpoint, dueAtMs, look: {
        publishedRevision, publishedAtMs: nowMs, rule, baselineVersionId: fallback?.versionId ?? serving.originalVersionId,
        gaps: [], readings: [], lookedAtMs: null, nextLookAtMs, hold: null,
    } };
}

export function deploymentVersionStepRules(steps: DeploymentVersionStoredStepsV1, serving: DeploymentVersionServingV1,
    action: 'restore' | 'advance'): DeploymentVersionRuleV1[] | null {
    if (!steps.look) return null;
    const current = steps.look.rule;
    if (current.kind !== 'share') return null;
    const next: DeploymentVersionStepAudienceV1 | number | undefined = action === 'restore'
        ? steps.previous.at(-1) : steps.percents.find(percent => percent > current.percent);
    if (next === undefined) return null;
    let replacement: DeploymentVersionRuleV1 | null = null;
    if (typeof next === 'number') {
        replacement = { ...current, percent: next };
    } else {
        const off = next.kind === 'off';
        if ('versionId' in next) {
            replacement = 'percent' in next && next.percent !== undefined
                ? { ...current, versionId: next.versionId, percent: next.percent, off }
                : { id: current.id, kind: 'everyone', versionId: next.versionId, off };
        }
    }
    return serving.rules.flatMap(rule => rule.id !== current.id ? [rule] : replacement ? [replacement] : []);
}

export function readDeploymentVersionStepJudgment(steps: DeploymentVersionStoredStepsV1,
    result: FlagVersionComparisonResult | undefined, nowMs: number) {
    const look = steps.look!;
    const readings = (steps.guards ?? []).map(({ measure }): DeploymentVersionStepGuardReadingV1 => {
        const limit = result?.limits.find(candidate => candidate.id === measure.id);
        const point = (versionId: string) => {
            const estimate = limit?.versions.find(version => version.version === versionId);
            return { versionId, value: estimate?.value ?? null, people: estimate?.n ?? 0 };
        };
        return { measure, judgment: limit?.judgment ?? 'uncertain',
            original: point(look.baselineVersionId), challenger: point(steps.versionId) };
    });
    let hold: NonNullable<DeploymentVersionStoredStepsV1['look']>['hold'] = null;
    if (!result) hold = 'evidence_unavailable';
    else if (result.gaps.length) hold = 'evidence_gap';
    else if (result.versions.some(version => !version.displayed)) hold = 'no_reading';
    else if (readings.some(reading => reading.judgment === 'uncertain')) hold = 'uncertain';
    const due = steps.advance === 'automatic' && steps.dueAtMs !== undefined && nowMs >= steps.dueAtMs;
    // Once due, a waiting step uses the same hourly look as a guarded step.
    const nextLookAtMs = Math.min(steps.dueAtMs !== undefined && !due ? steps.dueAtMs : Infinity, nowMs + guardLookIntervalMs);
    return { due, worse: readings.find(reading => reading.judgment === 'worse'),
        look: { ...look, lookedAtMs: nowMs, nextLookAtMs, readings, hold } };
}
