import { CONNECTED_SERVICES_SAVE_CREDENTIALS_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { SHARED_SAVED_SECRET_PROMOTE_ACTION_ID_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionIdsV1';
import {
    SHARED_SAVED_SECRET_ACTION_METHODS_V1, SHARED_SAVED_SECRET_ACTION_PATHS_V1, SharedSavedSecretPromoteInputV1Schema,
} from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';

/** The signed Save spends its requester's authority only on the private credential promotion. */
export function isExternalActionConnectedCredentialPromotionHttpPurpose(
    rootActionId: string, effectActionId: string,
    proof: Readonly<{ method: string; path: string; body?: unknown; routeInput?: unknown }>,
): boolean {
    const promote = SHARED_SAVED_SECRET_PROMOTE_ACTION_ID_V1;
    if (rootActionId !== CONNECTED_SERVICES_SAVE_CREDENTIALS_ACTION_ID_V1 || effectActionId !== promote
        || proof.method.toUpperCase() !== SHARED_SAVED_SECRET_ACTION_METHODS_V1[promote]
        || proof.path !== SHARED_SAVED_SECRET_ACTION_PATHS_V1[promote]
        || (proof.routeInput !== undefined && !sameStrictJsonValue(proof.routeInput, proof.body))) return false;

    const parsed = SharedSavedSecretPromoteInputV1Schema.safeParse(proof.body);
    if (!parsed.success) return false;
    const body = parsed.data;
    // The promotion schema already excludes Settings, Profiles and personal
    // source rewrites when a Connected Account credential is included.
    return body.connectedAccountCredentialMutation !== undefined
        && body.catalogMutations === undefined && body.remoteHostMutation === undefined
        && body.notificationChannelMutation === undefined
        && [body, ...(body.additionalSavedSecretResources ?? [])].every(resource =>
            resource.kind === 'apiKey' && resource.termsAcceptance === undefined
            && !resource.accountGrants?.length && !resource.teamGrants?.length && !resource.groupGrants?.length
            && (resource.storedContent.storage === undefined || resource.storedContent.storage.kind === 'value')
            && (resource.storedContent.t === 'encrypted' || (resource.storedContent.v.v === 1
                && !resource.storedContent.v.hostedWorkerConsents?.length && !resource.storedContent.v.allowHostedWorkerUse)));
}
