import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import {
    DeploymentActionOutputSchemasV1,
    DeploymentEnvironmentListResultV1Schema,
    DeploymentReceiptGetResultV1Schema,
    hasDeploymentReceiptContentV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    readDeploymentEnvironmentArtifactV1,
    type DeploymentArtifactDocumentV1,
} from '@happier-dev/deployments';
import { readDeploymentReceiptArtifactV1 } from '@happier-dev/deployment-protocol';
import { refuseDeploymentArtifactRead } from '@/deployments/deploymentFailure';
import { readDeploymentDomainArtifactV1, readDeploymentDomainServingUrlV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { isOwnServerPreviewTargetV1, isReadyDeploymentPreviewDomainV1 } from '@happier-dev/protocol/deployments/deploymentPreviewProvenanceV1';
import type { z } from 'zod/mini';
import type { readDeploymentEnvironmentForHost } from './readEnvironmentForHost';
import { openDeploymentReceiptForHost } from './readReceiptForHost';

type Receipt = Extract<z.infer<typeof DeploymentReceiptGetResultV1Schema>, { ok: true }>;
type EnvironmentListPage = Extract<z.infer<typeof DeploymentEnvironmentListResultV1Schema>, { ok: true }>;
type OpenedEnvironment = Awaited<ReturnType<typeof readDeploymentEnvironmentForHost>>;

type PreviewHealth = 'healthy' | 'unhealthy';

function nonEmptyServices(values: readonly string[] | undefined): readonly string[] {
    if (!values || values.length === 0) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const value of values) {
        const trimmed = value.trim();
        if (trimmed.length === 0 || seen.has(trimmed)) continue;
        seen.add(trimmed);
        result.push(trimmed);
    }
    return result;
}

/** Project Machine, health, and services synchronously from the already-opened receipt and runtime link. */
function projectPreviewRuntimeFacts(
    link: OpenedEnvironment['targetLinks'][number],
    receiptContent: Awaited<ReturnType<typeof openDeploymentReceiptForHost>>['content'],
): Readonly<{ machineId?: string; health?: PreviewHealth; services?: readonly string[] }> {
    const machineId = receiptContent.machines[0] ?? link.machines[0];
    let health: PreviewHealth | undefined;
    if (receiptContent.machineResults.length > 0) {
        if (receiptContent.machineResults.every(member => member.health === 'healthy')) health = 'healthy';
        else if (receiptContent.machineResults.some(member => member.health === 'unhealthy')) health = 'unhealthy';
    }
    const composeServices = receiptContent.sourceIntent?.kind === 'repository'
        ? receiptContent.sourceIntent.compose?.services
        : undefined;
    const services = [
        nonEmptyServices(receiptContent.ownServer?.approvedInputBasis.services),
        nonEmptyServices(receiptContent.services),
        nonEmptyServices(composeServices),
        nonEmptyServices(receiptContent.images.map(image => image.service)),
    ].find(list => list.length > 0);
    return {
        ...(machineId ? { machineId } : {}),
        ...(health ? { health } : {}),
        ...(services ? { services } : {}),
    };
}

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

/** Native Account storage reads the exact private documents and returns only the serving preview head. */
export async function readDeploymentPreviewHeadForHost(
    detail: Receipt,
    context: ActionExecutorContext,
    host: Parameters<typeof openDeploymentReceiptForHost>[2] & Readonly<{
        readEnvironment(environmentId: string): ReturnType<typeof readDeploymentEnvironmentForHost>;
    }>,
) {
    const serving = detail.deployment;
    if (serving.state !== 'succeeded' || serving.operation === 'teardown' || !hasDeploymentReceiptContentV1(serving)) return detail;
    const child = await host.readEnvironment(serving.environmentId);
    const preview = child.content.previewProvenance;
    if (!preview || child.environment.purpose !== 'preview' || child.environment.deletedAtMs !== undefined
        || child.environment.runtimeTargetLinkId !== serving.targetLinkId
        || !child.targetLinks.some(link => link.id === serving.targetLinkId && link.activeDeploymentId === serving.id)
        || child.environment.previewTemplateEnvironmentId !== preview.templateEnvironmentId
        || child.environment.previewPullRequestId !== preview.pullRequestId) return detail;
    const { sourceIntent } = (await openDeploymentReceiptForHost(serving, context, host)).content;
    if (sourceIntent?.kind !== 'repository' || !sourceIntent.sha
        || sourceIntent.projectSourceId !== child.environment.projectSourceId) return detail;
    return DeploymentReceiptGetResultV1Schema.parse({ ...detail,
        previewHead: { templateEnvironmentId: preview.templateEnvironmentId, repository: preview.repository,
            pullRequestId: preview.pullRequestId, pullRequestNumber: preview.pullRequestNumber,
            deployedSha: sourceIntent.sha } });
}

/** Batch-open serving preview heads on the Account host for one `deployments.environments.list` page (0 extra receipt Actions). */
export async function readDeploymentEnvironmentListPreviewHeadsForHost(
    page: EnvironmentListPage,
    context: ActionExecutorContext,
    host: Parameters<typeof openDeploymentReceiptForHost>[2] & Readonly<{
        openMany?: (ids: readonly string[], context: ActionExecutorContext) =>
            Promise<readonly PromiseSettledResult<DeploymentArtifactDocumentV1 | null>[]>;
    }>,
) {
    if (!page.servingDeployments?.length) return page;
    const environmentsById = new Map(page.items.map(item => [item.id, item]));
    const runtimeLinksById = new Map(page.runtimeTargetLinks?.map(link => [link.id, link]));
    const eligible: Array<Readonly<{
        servingIndex: number;
        child: EnvironmentListPage['items'][number];
        serving: Omit<NonNullable<EnvironmentListPage['servingDeployments']>[number], 'contentArtifactId'> & { contentArtifactId: string };
    }>> = [];
    for (const [servingIndex, serving] of page.servingDeployments.entries()) {
        if (serving.state !== 'succeeded' || serving.operation === 'teardown' || !hasDeploymentReceiptContentV1(serving)) continue;
        const child = environmentsById.get(serving.environmentId);
        if (!child || child.purpose !== 'preview' || child.deletedAtMs !== undefined || !child.capabilities.read
            || child.runtimeTargetLinkId !== serving.targetLinkId) continue;
        const runtimeLink = runtimeLinksById.get(serving.targetLinkId);
        if (!runtimeLink || runtimeLink.environmentId !== child.id || runtimeLink.activeDeploymentId !== serving.id
            || !serving.contentArtifactId) continue;
        eligible.push({ servingIndex, child, serving: { ...serving, contentArtifactId: serving.contentArtifactId } });
    }
    if (!eligible.length) return page;
    const artifactIds = [...new Set(eligible.flatMap(({ child, serving }) => [child.contentArtifactId, serving.contentArtifactId]))];
    const opened = host.openMany
        ? await host.openMany(artifactIds, context)
        : await Promise.allSettled(artifactIds.map(id => host.open(id, context)));
    await host.assertCurrent(context);
    const documentsById = new Map<string, DeploymentArtifactDocumentV1 | null>();
    for (const [index, id] of artifactIds.entries()) {
        const result = opened[index];
        if (!result) continue;
        if (result.status === 'rejected') throw result.reason;
        documentsById.set(id, result.value);
    }
    const servingDeployments = [...page.servingDeployments];
    for (const { servingIndex, child, serving } of eligible) {
        const envContent = readDeploymentEnvironmentArtifactV1(child, documentsById.get(child.contentArtifactId) ?? null);
        if (!envContent.ok) return refuseDeploymentArtifactRead(envContent);
        const preview = envContent.content.previewProvenance;
        if (!preview || child.previewTemplateEnvironmentId !== preview.templateEnvironmentId
            || child.previewPullRequestId !== preview.pullRequestId) continue;
        const receiptContent = readDeploymentReceiptArtifactV1(serving, documentsById.get(serving.contentArtifactId) ?? null);
        if (!receiptContent.ok) return refuseDeploymentArtifactRead(receiptContent);
        const { sourceIntent } = receiptContent.content;
        if (sourceIntent?.kind !== 'repository' || !sourceIntent.sha
            || sourceIntent.projectSourceId !== child.projectSourceId) continue;
        servingDeployments[servingIndex] = {
            ...serving,
            previewHead: {
                templateEnvironmentId: preview.templateEnvironmentId,
                repository: preview.repository,
                pullRequestId: preview.pullRequestId,
                pullRequestNumber: preview.pullRequestNumber,
                deployedSha: sourceIntent.sha,
            },
        };
    }
    return DeploymentEnvironmentListResultV1Schema.parse({ ...page, servingDeployments });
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

    const receiptContent = (await openDeploymentReceiptForHost(receipt, context, host)).content;
    const { sourceIntent } = receiptContent;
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
    const runtimeFacts = projectPreviewRuntimeFacts(link, receiptContent);
    return DeploymentReceiptGetResultV1Schema.parse({ ...detail, previewStatus: {
        templateEnvironmentId: preview.templateEnvironmentId, runtimeTargetLinkId: preview.runtimeTargetLinkId,
        repository: preview.repository, pullRequestId: preview.pullRequestId, pullRequestNumber: preview.pullRequestNumber,
        deployedSha: sourceIntent.sha, targetUrl, ...(domainless ? { domainless: true } : {}),
        ...runtimeFacts,
    } });
}
