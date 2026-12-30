import type { DeploymentVersionServingV1 } from '@happier-dev/protocol';

import type { DeploymentVersionChoiceView, DeploymentVersionView } from './deploymentVersionViews';

/** The version a flag gives out beside the original: what the widest rule serves, then any other rule, then what a test kept. */
export function servedChangeId({ rules, versions, originalVersionId, test }: Pick<DeploymentVersionServingV1, 'rules' | 'versions' | 'originalVersionId' | 'test'>): string | null {
    const given = rules.filter((rule) => !rule.off && rule.versionId !== originalVersionId);
    const wide = given.find((rule) => rule.kind === 'share' || rule.kind === 'everyone');
    const kept = test?.state === 'kept' && test.keptVersionId !== originalVersionId ? test.keptVersionId : null;
    return (wide ?? given[0])?.versionId ?? kept ?? versions.find((version) => version.id !== originalVersionId)?.id ?? null;
}

/** The new version as visitors get it: the one to show beside the original. */
export function servedChoice(version: Pick<DeploymentVersionView, 'choices' | 'serving'>): DeploymentVersionChoiceView | undefined {
    const id = servedChangeId(version.serving);
    return version.choices.find((choice) => choice.id === id) ?? version.choices[0];
}
