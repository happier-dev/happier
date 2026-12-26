import type { Fastify } from '@/app/api/types';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { inReadSnapshot } from '@/storage/inTx';
import type { TeamCredentialResourceDiscoverInputV1, TeamCredentialResourceReadInputV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { projectTeamCredentialCatalogBrokerReadiness } from './brokerReadiness';
import { projectTeamCredentialCatalogApplications, projectTeamCredentialCatalogModels } from './catalogModels';
import { isTeamCredentialModelAllowed } from './providerModelProjection';
import { readTeamCredentialCatalogInTx, readTeamCredentialDiscoveryInTx } from './resourceRead';

export async function readCredentialEntitlement(
    app: Fastify,
    input: TeamCredentialResourceReadInputV1,
    actorAccountId: string,
    authentication: TeamOperationAuthenticationContext,
) {
    const { brokerModelId, sessionId: _signedSession, ...selection } = input;
    const catalog = await inReadSnapshot(tx => readTeamCredentialCatalogInTx(tx, {
        ...selection,
        actorAccountId,
        authentication,
    }));
    if (!catalog.ok) return catalog;
    if (brokerModelId !== undefined) {
        const brokerModel = catalog.projectionRequests.find(request =>
            request.resourceId === input.resourceId && request.deliveryMode === 'brokered');
        if (brokerModel && !isTeamCredentialModelAllowed(brokerModel.allowedModelIds, brokerModelId)) {
            return { ok: false, error: 'model_not_allowed' } as const;
        }
    }
    const current = await projectTeamCredentialCatalogBrokerReadiness(app, catalog);
    const brokerModel = brokerModelId && input.resourceId ? { resourceId: input.resourceId, modelId: brokerModelId } : undefined;
    const page = input.application && current.projectionRequests.length > 0
        ? await projectTeamCredentialCatalogModels(app, { ...current, brokerModel }, input.application)
        : current.page;
    return { ok: true, page } as const;
}

export async function discoverCredentialEntitlements(
    app: Fastify,
    input: TeamCredentialResourceDiscoverInputV1,
    actorAccountId: string,
    authentication: TeamOperationAuthenticationContext,
) {
    const { brokerModel, ...selection } = input;
    const catalog = await inReadSnapshot(tx => readTeamCredentialDiscoveryInTx(tx, {
        ...selection,
        actorAccountId,
        authentication,
    }));
    if (!catalog.ok) return catalog;
    const current = await projectTeamCredentialCatalogBrokerReadiness(app, catalog);
    if (input.applications) {
        const applicationPages = await projectTeamCredentialCatalogApplications(app, { ...current, brokerModel }, input.applications);
        return { ok: true, page: { ...current.page, failures: catalog.page.failures, applicationPages } } as const;
    }
    const page = input.application && current.projectionRequests.length > 0
        ? await projectTeamCredentialCatalogModels(app, { ...current, brokerModel }, input.application)
        : current.page;
    return { ok: true, page: { ...page, failures: catalog.page.failures } } as const;
}
