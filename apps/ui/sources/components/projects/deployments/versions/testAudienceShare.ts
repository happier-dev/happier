import type { DeploymentVersionRuleV1, DeploymentVersionServingV1 } from '@happier-dev/protocol';

const isWide = (rule: DeploymentVersionRuleV1) => rule.kind === 'everyone' || rule.kind === 'share';

/** The rule a test runs on when nobody chose: the one that reaches most visitors. */
export function widestRule(rules: readonly DeploymentVersionRuleV1[]): DeploymentVersionRuleV1 | null {
    return rules.find((rule) => rule.kind === 'share' && rule.percent === 100) ?? rules.find((rule) => rule.kind === 'everyone')
        ?? rules.find((rule) => rule.kind === 'share') ?? rules[0] ?? null;
}

/** Everybody whom another rule than the tested one gives the new version: they see it anyway and aren't counted. */
export function rulesBesideTest({ rules, originalVersionId }: Pick<DeploymentVersionServingV1, 'rules' | 'originalVersionId'>, ruleId: string | null, continuedShareRuleId: string | undefined): readonly DeploymentVersionRuleV1[] {
    return rules.filter((rule) => rule.id !== ruleId && rule.id !== continuedShareRuleId && !rule.off && rule.versionId !== originalVersionId);
}

/** Of 100 visitors, those who get another version than the original while `newShare` of 100 of the tested rule's visitors do; null when the rule reaches people by name only. */
export function shareDuringTest({ rules, originalVersionId }: Pick<DeploymentVersionServingV1, 'rules' | 'originalVersionId'>, ruleId: string | null, newShare: number, continuedShareRuleId: string | undefined): number | null {
    if (continuedShareRuleId !== undefined) return newShare;
    const tested = rules.find((rule) => rule.id === ruleId) ?? null;
    if (tested && !isWide(tested)) return null;
    // As the Home decides: the first share is asked before the rule for everybody.
    const share = rules.find((rule) => rule.kind === 'share') ?? null;
    const everyone = rules.find((rule) => rule.kind === 'everyone') ?? null;
    const reach = share?.kind === 'share' ? share.percent : 0;
    const given = (rule: DeploymentVersionRuleV1 | null) => rule === null ? 0 : rule === tested ? newShare : !rule.off && rule.versionId !== originalVersionId ? 100 : 0;
    return Math.round((reach * given(share) + (100 - reach) * given(everyone)) / 100);
}
