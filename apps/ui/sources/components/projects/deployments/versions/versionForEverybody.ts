import type { DeploymentVersionServingV1 } from '@happier-dev/protocol';

/** The one version every visitor gets; null while it depends on who asks. */
export function versionForEverybody({ rules, originalVersionId, test }: Pick<DeploymentVersionServingV1, 'rules' | 'originalVersionId' | 'test'>): string | null {
    if (test?.state === 'running') return null;
    const given = new Set(rules.map((rule) => rule.off ? originalVersionId : rule.versionId));
    // Whoever no rule reaches gets the original.
    if (!rules.some((rule) => !rule.within && (rule.kind === 'everyone' || (rule.kind === 'share' && rule.percent === 100)))) given.add(originalVersionId);
    return given.size === 1 ? [...given][0]! : null;
}
