import {
    DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1,
    type DeploymentVersionStepHistoryKindV1,
    type DeploymentVersionRuleV1,
    type DeploymentVersionServingV1,
    type DeploymentVersionStepAudienceV1,
    type DeploymentVersionStepsInputV1,
    type DeploymentVersionStoredStepsV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol';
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

export function projectDeploymentVersionSteps(steps: DeploymentVersionStoredStepsV1, serving: DeploymentVersionServingV1) {
    const { previous, ...plan } = steps;
    const percent = livePercent(readStepAudience(serving.rules, plan.ruleId), plan.versionId);
    const index = percent === undefined ? -1 : plan.percents.indexOf(percent);
    return { ...plan, advance: 'manual' as const, activeIndex: index < 0 ? null : index, restore: previous.at(-1) ?? null,
        hold: activeDeploymentVersionTest(serving.test) ? DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 : null };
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
    if (input?.advance === 'automatic' || (input && !current.versions.some(version => version.id === input.versionId))) return null;
    const plan = input ? { ruleId: input.ruleId, versionId: input.versionId, percents: input.percents } : existing;
    if (!plan) return {};
    const previous = existing?.ruleId === plan.ruleId ? existing.previous : [];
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
