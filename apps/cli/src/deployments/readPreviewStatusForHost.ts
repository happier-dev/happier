import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { DeploymentActionOutputSchemasV1, DeploymentReceiptGetResultV1Schema, hasDeploymentReceiptContentV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { readDeploymentDomainArtifactV1, readDeploymentDomainServingUrlV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { isOwnServerPreviewTargetV1, isReadyDeploymentPreviewDomainV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import type { z } from 'zod/mini';
import type { readDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import { openDeploymentReceiptForHost } from './readReceiptForHost';

type Receipt = Extract<z.infer<typeof DeploymentReceiptGetResultV1Schema>, { ok: true }>;
type OpenedEnvironment = Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>;

/** A live child owns its selected runtime. A completed teardown owns only its exact retained link. */
function findDeploymentPreviewReceiptRuntimeLinkV1(
    environment: OpenedEnvironment['environment'],
    receipt: Receipt['deployment'],
    links: OpenedEnvironment['targetLinks'],
) {
    const link = links.find(value => value.id === receipt.targetLinkId && value.environmentId === environment.id
        && value.role === 'runtime');
    if (!link || link.detachedAtMs !== undefined) return;
    if (environment.deletedAtMs === undefined) {
        return link.id === environment.runtimeTargetLinkId && link.deletedAtMs === undefined ? link : undefined;
    }
    if (receipt.operation === 'teardown' && receipt.state === 'succeeded'
        && environment.runtimeTargetLinkId === undefined && link.deletedAtMs !== undefined) return link;
    return undefined;
}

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
    const link = findDeploymentPreviewReceiptRuntimeLinkV1(environment, receipt, targetLinks);
    if (!preview || environment.id !== receipt.environmentId || environment.serverId !== address.serverId || environment.purpose !== 'preview'
        || !link || !isOwnServerPreviewTargetV1(link)
        || environment.previewTemplateEnvironmentId !== preview.templateEnvironmentId
        || environment.previewTargetLinkId !== preview.runtimeTargetLinkId
        || environment.previewPullRequestId !== preview.pullRequestId) return detail;

    const { sourceIntent } = (await openDeploymentReceiptForHost(receipt, context, host)).content;
    if (sourceIntent?.kind !== 'repository' || !sourceIntent.sha || sourceIntent.projectSourceId !== environment.projectSourceId
        || sourceIntent.pullRequestHead?.number !== preview.pullRequestNumber) return detail;

    let targetUrl: string | null = null;
    let domainless = false;
    if (receipt.operation !== 'teardown' && receipt.state === 'succeeded') {
        if (link.activeDeploymentId !== receipt.id) return detail;
        domainless = true;
        let cursor: string | undefined;
        do {
            const raw = await host.listDomains(environment.id, cursor);
            if ('errorCode' in raw) return raw;
            const page = DeploymentActionOutputSchemasV1['deployments.domains.list'].parse(raw);
            if (!page.ok) return page;
            for (const domain of page.domains) {
                if (domain.environmentId !== link.environmentId || domain.targetLinkId !== link.id || domain.deletedAtMs !== undefined) continue;
                domainless = false;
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
        deployedSha: sourceIntent.sha, targetUrl, ...(domainless ? { domainless: true } : {}),
    } });
}
