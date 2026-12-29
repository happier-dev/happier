import { ACTION_INVOKE_ACTION_ID_V1, REVIEW_ENGINES_LIST_ACTION_ID_V1, SESSION_SPAWN_CONNECTED_SERVICES_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ExternalActionSignedAuthenticationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { TEAM_ACTION_SPECS } from '@happier-dev/protocol/actions/specs/teams';
import { MACHINE_PROVISIONERS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { TEAM_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/teams/credentials/actionIdsV1';
import {
    TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1,
    TeamCredentialResourceDiscoverInputV1Schema,
    TeamCredentialResourceReadInputV1Schema,
} from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamsListInputV1Schema } from '@happier-dev/protocol/teams/projections';

/** Only metadata reads used by the controller form. Each route projects the signed actor's rows. */
export function isManagedProvisionerCatalogHttpPurpose(
    rootActionId: string, effectActionId: string, proof: Readonly<{ method: string; path: string; body?: unknown }>,
): boolean {
    if (rootActionId !== MACHINE_PROVISIONERS_LIST_ACTION_ID_V1) return false;
    if (effectActionId === rootActionId) {
        const [path, query] = proof.path.split('?');
        const pairs = new URLSearchParams(query);
        return proof.method.toUpperCase() === 'GET' && proof.body === undefined
            && path === '/v4/connect/qualified/accounts' && pairs.size === 1 && pairs.has('service');
    }
    if (effectActionId !== TEAM_LIST_ACTION_ID_V1 && effectActionId !== TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1) return false;
    const transport = TEAM_ACTION_SPECS.find((spec) => spec.id === effectActionId)?.serverTransport;
    const isDiscovery = effectActionId === TEAM_CREDENTIAL_ENTITLED_LIST_ACTION_ID_V1
        && proof.path === TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1;
    if (proof.method.toUpperCase() !== 'POST' || (!isDiscovery && proof.path !== transport?.path)) return false;
    if (effectActionId === TEAM_LIST_ACTION_ID_V1) {
        const request = TeamsListInputV1Schema.safeParse(proof.body);
        return request.success && request.data.scope === 'member' && request.data.archived === 'active';
    }
    if (isDiscovery) {
        const request = TeamCredentialResourceDiscoverInputV1Schema.safeParse(proof.body);
        return request.success
            && request.data.resourceIds === undefined && request.data.executionMachineId === undefined
            && request.data.sessionId === undefined && request.data.plannedSession === undefined
            && request.data.application === undefined && request.data.applications === undefined
            && request.data.brokerModel === undefined;
    }
    const request = TeamCredentialResourceReadInputV1Schema.safeParse(proof.body);
    return request.success && request.data.resourceId === undefined && request.data.executionMachineId === undefined
        && request.data.application === undefined && request.data.brokerModelId === undefined;
}

/** Read-only preparation under the original requester, never the Machine custodian. */
export function isExternalActionConnectedAccountInventoryHttpPurpose(
    binding: Readonly<{ actionId: string; authentication?: ExternalActionSignedAuthenticationV1 }>, effectActionId: string,
    proof: Readonly<{ method: string; path: string; body?: unknown; routeInput?: unknown }>,
): boolean {
    // Direct and contributed inventory Actions read the requester profile and
    // apply the qualified-service projection through the same inventory owner.
    if ((binding.actionId === CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1 || binding.actionId === ACTION_INVOKE_ACTION_ID_V1)
        && effectActionId === CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1) {
        return proof.method.toUpperCase() === 'GET' && proof.path === '/v1/account/profile'
            && proof.body === undefined
            && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, {}));
    }
    if (effectActionId !== binding.actionId || proof.method.toUpperCase() !== 'GET' || proof.body !== undefined) return false;
    const purposes = proof.path === `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`;
    // The Review inventory reads only the requester's default-route row.
    if (binding.actionId === REVIEW_ENGINES_LIST_ACTION_ID_V1) {
        return binding.authentication !== undefined && purposes
            && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, { key: 'purposes' }));
    }
    return binding.actionId === SESSION_SPAWN_CONNECTED_SERVICES_LIST_ACTION_ID_V1
        && (proof.routeInput === undefined || sameStrictJsonValue(proof.routeInput, {}))
        && (purposes || proof.path === '/v1/account/profile' || proof.path === '/v1/account/encryption/currentness'
            || proof.path === '/v2/account/settings');
}
