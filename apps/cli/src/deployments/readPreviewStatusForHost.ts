import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { DeploymentActionOutputSchemasV1, DeploymentReceiptGetResultV1Schema, hasDeploymentReceiptContentV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentDomainArtifactV1, readDeploymentDomainServingUrlV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { isOwnServerPreviewTargetV1, isReadyDeploymentPreviewDomainV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import type { z } from 'zod/mini';
import type { readDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import { openDeploymentReceiptForHost } from './readReceiptForHost';

type Receipt = Extract<z.infer<typeof DeploymentReceiptGetResultV1Schema>, { ok: true }>;

/** Native Account storage reads the exact private documents and returns only publication facts. */
export async function readDeploymentPreviewStatusForHost(
    address: Readonly<{ serverId: string; deploymentId: string; environmentId?: string }>,
    detail: Receipt,
    context: ActionExecutorContext,
    host: Parameters<typeof openDeploymentReceiptForHost>[2] & Readonly<{
        readEnvironment(environmentId: string): ReturnType<typeof readDeploymentEnvironmentForHost>;
        listDomains(environmentId: string, cursor?: string): ReturnType<NonNullable<ActionExecutorDeps['deploymentAction']>>;
    }>,
) {
    const receipt = detail.deployment;
    if (receipt.id !== address.deploymentId || address.environmentId !== undefined && receipt.environmentId !== address.environmentId
        || !hasDeploymentReceiptContentV1(receipt)) return detail;
    const { environment, content, targetLinks } = await host.readEnvironment(receipt.environmentId);
    const preview = content.previewProvenance;
    const removed = receipt.operation === 'teardown' && receipt.state === 'succeeded';
    const link = targetLinks.find(value => value.id === receipt.targetLinkId);
    if (!preview || environment.id !== receipt.environmentId || environment.serverId !== address.serverId
        || environment.purpose !== 'preview' || !removed && environment.deletedAtMs !== undefined
        || environment.runtimeTargetLinkId !== receipt.targetLinkId || !link || link.environmentId !== environment.id
        || link.role !== 'runtime' || !isOwnServerPreviewTargetV1(link)
        || !removed && (link.deletedAtMs !== undefined || link.detachedAtMs !== undefined)
        || environment.previewTemplateEnvironmentId !== preview.templateEnvironmentId
        || environment.previewTargetLinkId !== preview.runtimeTargetLinkId
        || environment.previewPullRequestId !== preview.pullRequestId) return detail;

    const { sourceIntent } = (await openDeploymentReceiptForHost(receipt, context, host)).content;
    if (sourceIntent?.kind !== 'repository' || !sourceIntent.sha || sourceIntent.projectSourceId !== environment.projectSourceId
        || sourceIntent.pullRequestHead?.number !== preview.pullRequestNumber) return detail;

    let targetUrl: string | null = null;
    if (receipt.operation !== 'teardown' && receipt.state === 'succeeded' && link.activeDeploymentId === receipt.id) {
        let cursor: string | undefined;
        do {
            const raw = await host.listDomains(environment.id, cursor);
            if ('errorCode' in raw) return raw;
            const page = DeploymentActionOutputSchemasV1['deployments.domains.list'].parse(raw);
            if (!page.ok) return page;
            for (const domain of page.domains) {
                if (!isReadyDeploymentPreviewDomainV1(domain, link)) continue;
                const opened = readDeploymentDomainArtifactV1(domain, await host.open(domain.contentArtifactId, context));
                if (opened.ok) targetUrl = readDeploymentDomainServingUrlV1(opened.content);
                if (targetUrl !== null) break;
            }
            cursor = page.nextCursor ?? undefined;
        } while (targetUrl === null && cursor !== undefined);
    }
    return DeploymentReceiptGetResultV1Schema.parse({ ...detail, previewStatus: {
        templateEnvironmentId: preview.templateEnvironmentId, runtimeTargetLinkId: preview.runtimeTargetLinkId,
        repository: preview.repository, pullRequestId: preview.pullRequestId, pullRequestNumber: preview.pullRequestNumber,
        deployedSha: sourceIntent.sha, targetUrl,
    } });
}
