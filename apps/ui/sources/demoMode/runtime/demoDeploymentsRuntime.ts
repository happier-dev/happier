import {
    DeploymentEnvironmentGetInputV1Schema, DeploymentEnvironmentListInputV1Schema,
    DeploymentReceiptGetInputV1Schema, DeploymentReceiptListInputV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1, DEPLOYMENT_LOGS_READ_ACTION_ID_V1, DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentDomainListInputV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';
import { DeploymentLogsReadInputV1Schema } from '@happier-dev/protocol/deployments/deploymentReadsV1';
import type { DemoStory } from '@happier-dev/protocol/demo/story';
import type { DemoBackend } from './demoBackend';

const missing = { ok: false as const, errorCode: 'not_found', error: 'not_found' };

export function registerDemoDeployments(backend: DemoBackend, story: DemoStory) {
    const { environment: detail, targetLink, receipt, logPages } = story.deployment;
    const { environment } = detail;
    const { deployment } = receipt;
    backend.registerAction('deployments.environments.list', input => {
        const query = DeploymentEnvironmentListInputV1Schema.parse(input);
        const matches = query.serverId === story.serverId && (!query.projectSourceId || query.projectSourceId === environment.projectSourceId)
            && (!query.machineId || query.machineId === environment.controllerMachineId)
            && (!query.environmentIds || query.environmentIds.includes(environment.id))
            && !query.previewPullRequestIds && !query.previewTemplateEnvironmentId && !query.previewCompanionOfEnvironmentId;
        const visible = matches && !query.cursor && query.projection !== 'activity';
        return { ok: true, result: { ok: true, items: visible ? [environment] : [],
            runtimeTargetLinks: visible ? [targetLink] : [], currentDeployments: visible ? [deployment] : [],
            servingDeployments: visible ? [deployment] : [], dataTargetLinks: [], liveAddressDomains: [],
            projectSources: visible ? story.projects.sources.map(({ id, name }) => ({ id, name })) : [],
            coverage: 'complete', nextCursor: null, ...(query.includeTotal ? { totalCount: Number(matches) } : {}),
            activity: { running: false, failed: false, attentionCount: 0, environmentCount: Number(matches) },
        } };
    });
    backend.registerAction('deployments.environments.get', input => {
        const query = DeploymentEnvironmentGetInputV1Schema.parse(input);
        return query.serverId === story.serverId && query.environmentId === environment.id ? { ok: true, result: detail } : missing;
    });
    backend.registerAction(DEPLOYMENT_RECEIPT_LIST_ACTION_ID_V1, input => {
        const query = DeploymentReceiptListInputV1Schema.parse(input);
        if (query.serverId !== story.serverId || query.environmentId !== environment.id) return missing;
        const visible = !query.cursor && (!query.state || query.state === deployment.state)
            && (!query.actorAccountId || query.actorAccountId === deployment.requestedByAccountId)
            && (!query.teardownRequestKey || query.teardownRequestKey === deployment.requestKey)
            && (query.requestedAtFromMs === undefined || query.requestedAtFromMs <= deployment.requestedAtMs)
            && (query.requestedAtToMs === undefined || query.requestedAtToMs >= deployment.requestedAtMs);
        return { ok: true, result: { ok: true, items: visible ? [deployment] : [], nextCursor: null } };
    });
    backend.registerAction('deployments.receipts.get', input => {
        const query = DeploymentReceiptGetInputV1Schema.parse(input);
        return query.serverId === story.serverId && query.environmentId === environment.id && query.deploymentId === deployment.id
            ? { ok: true, result: receipt } : missing;
    });
    backend.registerAction(DEPLOYMENT_DOMAIN_LIST_ACTION_ID_V1, input => {
        const query = DeploymentDomainListInputV1Schema.parse(input);
        return query.serverId === story.serverId && query.environmentId === environment.id
            ? { ok: true, result: { ok: true, environmentId: environment.id, revision: environment.revision, domains: [], nextCursor: null } } : missing;
    });
    backend.registerAction(DEPLOYMENT_LOGS_READ_ACTION_ID_V1, input => {
        const query = DeploymentLogsReadInputV1Schema.parse(input);
        if (query.kind === 'build' && (query.ref || query.machineId || query.installationId)) {
            const retained = story.deployment.receiptContent.ownServer?.stageLogs?.find(log =>
                (!query.machineId || query.machineId === log.machineId)
                && (!query.installationId || query.installationId === log.installationId)
                && (!query.ref || log.steps?.some(step => step.ref === query.ref)));
            if (!retained) return missing;
        }
        const pages = logPages.filter(page => page.kind === query.kind);
        const cursor = query.cursor;
        const index = cursor ? pages.findIndex(page => page.logs.kind === 'page'
            && page.logs.page.nextCursor?.token === cursor.token
            && page.logs.page.nextCursor?.sourceRevision === cursor.sourceRevision) : -1;
        const page = cursor && index < 0 ? undefined : pages[index + 1];
        return page && query.serverId === story.serverId && query.environmentId === page.environmentId
            && query.deploymentId === page.deploymentId && (!query.targetLinkId || query.targetLinkId === page.targetLinkId)
            ? { ok: true, result: page } : missing;
    });
}
