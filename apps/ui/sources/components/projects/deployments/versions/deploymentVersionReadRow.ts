import type { DeploymentVersionDraftV1, DeploymentVersionServingV1 } from '@happier-dev/protocol';
import { projectDeploymentVersionAudiencesV1, type DeploymentVersionReadableItemV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { DeploymentVersionReadRowV1 } from '@happier-dev/deployments';

import { versionForEverybody } from './versionForEverybody';

export function projectDeploymentVersionReadRow(row: DeploymentVersionReadableItemV1, serving: DeploymentVersionServingV1,
    draft: DeploymentVersionDraftV1 | null): DeploymentVersionReadRowV1 {
    const { content: _content, serving: _serving, changedByName, keptOnPurpose, audience, offFor, latestPublication, ...environment } = row;
    const { rules, versions, originalVersionId, test } = serving;
    const summaries = audience !== undefined && offFor !== undefined
        ? { audience, offFor } : projectDeploymentVersionAudiencesV1(serving, new Map());
    const copy = new Map(draft?.choices.map(choice => [choice.id, choice]));
    return {
        title: draft?.title ?? null,
        sentence: draft?.sentence ?? null,
        environment: { ...environment, serving, off: rules.every(rule => rule.off), test,
            ...(draft?.links === undefined ? {} : { links: draft.links }),
            publishedAtMs: latestPublication?.publishedAtMs ?? null,
            changedByName: changedByName ?? null, keptOnPurpose: keptOnPurpose ?? false, oneVersionId: versionForEverybody(serving),
            ...summaries,
            choices: versions.map(({ id, value }) => {
                const choice = copy.get(id);
                return { id, original: id === originalVersionId, value, name: choice?.name || null,
                    sentence: choice?.sentence ?? null, picture: null };
            }),
        },
    };
}
