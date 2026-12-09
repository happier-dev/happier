import type { Fastify } from '@/app/api/types';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { inReadSnapshot } from '@/storage/inTx';
import type { TeamCredentialResourceDiscoverInputV1, TeamCredentialResourceReadInputV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';

import { projectTeamCredentialCatalogBrokerReadiness } from './brokerReadiness';
import { projectTeamCredentialCatalogModels } from './catalogModels';
import { isTeamCredentialModelAllowed } from './providerModelProjection';
import { readTeamCredentialCatalogInTx, readTeamCredentialDiscoveryInTx } from './resourceRead';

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
    if (brokerModelId !== undefined) {
        const brokerModel = catalog.projectionRequests.find(request =>
            request.resourceId === input.resourceId && request.deliveryMode === 'brokered');
        if (brokerModel && !isTeamCredentialModelAllowed(brokerModel.allowedModelIds, brokerModelId)) {
            return { ok: false, error: 'model_not_allowed' } as const;
        }
    }
    const current = await projectTeamCredentialCatalogBrokerReadiness(app, catalog);
    const page = input.application && current.projectionRequests.length > 0
        ? await projectTeamCredentialCatalogModels(app, current, input.application)
        : current.page;
    return { ok: true, page } as const;
}

export async function discoverCredentialEntitlements(
    app: Fastify,
    input: TeamCredentialResourceDiscoverInputV1,
    actorAccountId: string,
    authentication: TeamOperationAuthenticationContext,
) {
    const catalog = await inReadSnapshot(tx => readTeamCredentialDiscoveryInTx(tx, {
        ...input,
        actorAccountId,
        authentication,
    }));
    if (!catalog.ok) return catalog;
    const current = await projectTeamCredentialCatalogBrokerReadiness(app, catalog);
    if (input.applications) {
        const applicationPages = await Promise.all(input.applications.map(application => {
            // Each application projector owns its mutable rows and refusals.
            const page = { nextCursor: current.page.nextCursor, resources: current.page.resources.map(resource => ({
                ...resource,
                providerModels: [...resource.providerModels],
                ...(catalog.unavailableNativeResourceIds.has(resource.id) ? {
                    deliveryUnavailableReason: 'provider_credential_transport_unavailable' as const,
                    recoveryAction: 'choose_another_resource' as const,
                } : {}),
            })) };
            return current.projectionRequests.length > 0
                ? projectTeamCredentialCatalogModels(app, { ...current, page }, application)
                : page;
        }));
        return { ok: true, page: { ...current.page, failures: catalog.page.failures, applicationPages } } as const;
    }
    const page = input.application && current.projectionRequests.length > 0
        ? await projectTeamCredentialCatalogModels(app, current, input.application)
        : current.page;
    return { ok: true, page: { ...page, failures: catalog.page.failures } } as const;
}
