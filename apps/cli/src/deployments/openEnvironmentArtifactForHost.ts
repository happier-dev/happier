import type { ActionExecutorContext } from '@happier-dev/protocol';
import { deploymentOperationForRootActionV1, isDeploymentDataSizeActionIdV1, isDeploymentDomainChildActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentEnvironmentOwnerDeployRefusalV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { createActionExecuteFailureError, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentArtifactDocumentV1 } from '@happier-dev/deployments';
import { ArtifactEncryptionMaterialUnavailableError, createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { isServerProfileHomeIdentity } from '@/server/serverProfiles';
import type { StoredCredentials } from '@/persistence';

export interface CustodianEnvironmentArtifactFallback {
    readonly credentials: StoredCredentials;
    readonly serverIdentityId?: string;
    readonly isCurrent?: () => Promise<boolean>;
}

function isCustodianFallbackRefusal(error: unknown): boolean {
    if (!error || typeof error !== 'object') return false;
    const status = 'status' in error && typeof error.status === 'number' ? error.status : undefined;
    if (status === 404 || status === 403) return true;
    const code = ('errorCode' in error && typeof error.errorCode === 'string' ? error.errorCode : undefined)
        ?? ('code' in error && typeof error.code === 'string' ? error.code : undefined)
        ?? readActionFailureCauseV1(error)?.errorCode;
    return code === 'artifact_not_found'
        || code === 'action_forbidden'
        || code === 'deployment_access_denied'
        || code === 'home_request_headers_refused'
        || code === 'artifact_encryption_material_unavailable'
        || code === 'artifact_content_unavailable';
}

function isEligibleForeignDatabaseRead(context: ActionExecutorContext): boolean {
    const binding = context.externalActionExecutionAuthorization?.binding;
    if (!binding || binding.accountId === binding.custodianAccountId) return false;
    if (isDeploymentDataSizeActionIdV1(binding.actionId)) return true;
    const read = binding.deploymentReadAdmission;
    return Boolean(read && ('databaseTarget' in read || 'databaseEnvironment' in read));
}

/**
 * Temporary: a deploy or address change the Home admitted for somebody else has no way to open an encrypted
 * Environment yet. Its locked content is refused with the ask for the owner; every other error stays as it is.
 * `installed` is the Account of the computer that opens it, when that is not the one the root was admitted on.
 */
export function explainEnvironmentLockedForAnotherPerson(error: unknown, context: ActionExecutorContext,
    installed?: StoredCredentials): unknown {
    const binding = context.externalActionExecutionAuthorization?.binding;
    if (!(error instanceof ArtifactEncryptionMaterialUnavailableError) || !binding) return error;
    const custodianAccountId = (installed && readAccountIdFromToken(installed.token)) ?? binding.custodianAccountId;
    if (binding.accountId === custodianAccountId) return error;
    const operation = deploymentOperationForRootActionV1(binding.actionId, binding.deploymentPreparationAdmission);
    return operation !== undefined && operation !== 'teardown' || isDeploymentDomainChildActionIdV1(binding.actionId)
        ? createActionExecuteFailureError(createDeploymentEnvironmentOwnerDeployRefusalV1()) : error;
}

/**
 * Open the Environment content artifact under the requester's own credentials first.
 * Only when a foreign Link-only Guest's admitted database read/list or `deployments.data.size`
 * is refused with not-found/forbidden does the serving host fall back to its own custodian
 * credentials, returning `custodianOpened: true` so callers never project Environment content
 * fields back to the Guest (Q020 M1).
 */
export async function openEnvironmentArtifactWithCustodianFallback(input: Readonly<{
    artifactId: string;
    serverId: string;
    serverHttpBaseUrl: string;
    context: ActionExecutorContext;
    openAsRequester: () => Promise<DeploymentArtifactDocumentV1 | null>;
    assertRequesterCurrent: () => Promise<void>;
    custodian?: CustodianEnvironmentArtifactFallback;
    onAuthorityChanged: () => never;
}>): Promise<Readonly<{ document: DeploymentArtifactDocumentV1 | null; custodianOpened: boolean }>> {
    const {
        artifactId, serverId, serverHttpBaseUrl, context,
        openAsRequester, assertRequesterCurrent, custodian, onAuthorityChanged,
    } = input;
    let requesterDocument: DeploymentArtifactDocumentV1 | null = null;
    let requesterError: unknown;
    let requesterThrew = false;
    try {
        requesterDocument = await openAsRequester();
    } catch (error) {
        requesterError = error;
        requesterThrew = true;
    }
    if (!requesterThrew && requesterDocument !== null) {
        return { document: requesterDocument, custodianOpened: false };
    }
    if (requesterThrew && !isCustodianFallbackRefusal(requesterError)) {
        throw requesterError;
    }
    const binding = context.externalActionExecutionAuthorization?.binding;
    const canFallback = Boolean(
        binding
        && isEligibleForeignDatabaseRead(context)
        && custodian
        && readAccountIdFromToken(custodian.credentials.token) === binding.custodianAccountId
        && await isServerProfileHomeIdentity(serverId, custodian.serverIdentityId ?? ''),
    );
    if (!canFallback) {
        if (requesterThrew) throw explainEnvironmentLockedForAnotherPerson(requesterError, context);
        return { document: null, custodianOpened: false };
    }
    await assertRequesterCurrent();
    if (custodian!.isCurrent && !await custodian!.isCurrent()) {
        return onAuthorityChanged();
    }
    const custodianArtifacts = createCredentialedAccountArtifactStore(custodian!.credentials);
    const document = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => custodianArtifacts.read(artifactId, {
        signal: context.signal,
        prepareRecipients: false,
        includeSharedAudience: false,
        authorizationHeaders: async () => ({
            ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
            Authorization: `Bearer ${custodian!.credentials.token}`,
        }),
    }));
    return { document, custodianOpened: true };
}
