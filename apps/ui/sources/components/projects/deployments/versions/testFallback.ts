import { resolveDeploymentVersionTestFallbackV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { t } from '@/text';

import type { DeploymentVersionView } from './deploymentVersionViews';

type Serving = DeploymentVersionView['serving'];

/** The version everybody gets again when a test takes its versions away: the one kept before it, otherwise the original. */
export function testFallbackId(serving: Serving, ruleId: string | null | undefined = serving.test?.ruleId): string {
    return ruleId ? resolveDeploymentVersionTestFallbackV1(serving, ruleId) : serving.originalVersionId;
}

/** That version inside "new visitors get …": the original, or the one somebody kept. */
export function fallbackWords(serving: Serving): string {
    return t(testFallbackId(serving) === serving.originalVersionId ? 'visitorVersions.backOriginal' : 'visitorVersions.backKept');
}

/** The rule gave out another version that nobody kept, so the original comes back and not what people had before the test. */
export function fallsBehindToday(serving: Serving, ruleId: string | null | undefined = serving.test?.ruleId): boolean {
    const rule = serving.rules.find((candidate) => candidate.id === ruleId);
    return rule !== undefined && rule.versionId !== serving.originalVersionId && testFallbackId(serving, ruleId) === serving.originalVersionId;
}

/** The same version where people know it as today's. */
export function todayWords(serving: Serving, ruleId: string | null | undefined = serving.test?.ruleId): string {
    return t(fallsBehindToday(serving, ruleId) ? 'visitorVersions.backOriginal' : 'visitorVersions.backToday');
}
