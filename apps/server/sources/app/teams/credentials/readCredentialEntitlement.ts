import type { Fastify } from '@/app/api/types';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { inReadSnapshot } from '@/storage/inTx';
import type { TeamCredentialResourceDiscoverInputV1, TeamCredentialResourceReadInputV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { projectTeamCredentialCatalogBrokerReadiness } from './brokerReadiness';
import { projectTeamCredentialCatalogApplications, projectTeamCredentialCatalogModels } from './catalogModels';
import { isTeamCredentialModelAllowed } from './providerModelProjection';
import { readTeamCredentialCatalogInTx, readTeamCredentialDiscoveryInTx, type TeamCredentialCatalogProjectionRequest } from './resourceRead';

function isSelectedBrokerModelDenied(
    requests: readonly TeamCredentialCatalogProjectionRequest[],
    selection: TeamCredentialResourceDiscoverInputV1['brokerModel'],
): boolean {
    if (!selection) return false;
    const source = requests.find(request => request.resourceId === selection.resourceId && request.deliveryMode === 'brokered');
    return source !== undefined && !isTeamCredentialModelAllowed(source.allowedModelIds, selection.modelId);
}

export async function readCredentialEntitlement(
    app: Fastify,
    input: TeamCredentialResourceReadInputV1,
    actorAccountId: string,
    authentication: TeamOperationAuthenticationContext,
) {
    const { brokerModelId, ...selection } = input;
    const catalog = await inReadSnapshot(tx => readTeamCredentialCatalogInTx(tx, {
        ...selection,
        actorAccountId,
        authentication,
    }));
    if (!catalog.ok) return catalog;
    const brokerModel = brokerModelId && input.resourceId ? { resourceId: input.resourceId, modelId: brokerModelId } : undefined;
    if (isSelectedBrokerModelDenied(catalog.projectionRequests, brokerModel)) {
        return { ok: false, error: 'model_not_allowed' } as const;
    }
    const current = await projectTeamCredentialCatalogBrokerReadiness(app, catalog);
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
    // A list of several accounts keeps the others; its projection leaves the denied model out.
    if (input.resourceIds?.length === 1 && isSelectedBrokerModelDenied(catalog.projectionRequests, brokerModel)) {
        return { ok: false, error: 'model_not_allowed' } as const;
    }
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
