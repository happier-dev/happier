import type { ActionExecutorContext } from '@happier-dev/protocol';
import { hasDeploymentArtifactContentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1, deploymentOperationForRootActionV1, isDeploymentDataSizeActionIdV1, isDeploymentDomainChildActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { createDeploymentEnvironmentOwnerDeployRefusalV1, createDeploymentOwnEnvironmentClosedToComputerRefusalV1, deploymentEnvironmentNeedsOwnerV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { createActionExecuteFailureError, readActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DeploymentArtifactDocumentV1 } from '@happier-dev/deployments';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { admitEnvironmentDatabaseReadersV1, admitEnvironmentDeployersV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import { ArtifactEncryptionMaterialUnavailableError, createCredentialedAccountArtifactStore, type AccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { readItemShareAdmissionsIfReadable } from '@/api/client/readShareRecord';
import { hasResourceContentRoot } from '@/api/encryption/resourceDataKey';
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

type DatabaseContentAdmission = NonNullable<NonNullable<Parameters<AccountArtifactStore['read']>[1]>['admitOpened']>;
type DatabaseReadEnvironment = Parameters<typeof admitEnvironmentDatabaseReadersV1>[0]['environment'];
type DatabaseReadLink = Readonly<{ id: string; contentArtifactId: string | null }>;

export function createEnvironmentDatabaseReaderAdmission(input: Readonly<{
    credentials?: StoredCredentials;
    serverHttpBaseUrl: string;
    context: ActionExecutorContext;
}>) {
    const { credentials, context, serverHttpBaseUrl } = input;
    const binding = context.externalActionExecutionAuthorization?.binding;
    if (!credentials?.encryption || !binding || !isEligibleForeignDatabaseRead(context)
        || readAccountIdFromToken(credentials.token) !== binding.custodianAccountId) return undefined;
    const { accountId: readerAccountId, custodianAccountId: accountId, deploymentReadAdmission } = binding;
    const targetLinkId = deploymentReadAdmission && 'targetLinkId' in deploymentReadAdmission ? deploymentReadAdmission.targetLinkId : undefined;
    const isList = !!deploymentReadAdmission && 'databaseEnvironment' in deploymentReadAdmission;
    const artifacts = createCredentialedAccountArtifactStore(credentials);
    const { signal } = context;
    let recorded: ReturnType<typeof readItemShareAdmissionsIfReadable> | undefined;
    const proofs = new Map<string, Promise<Parameters<DatabaseContentAdmission>[0] | null>>();
    const readLinkProof = (artifactId: string) => {
        let pending = proofs.get(artifactId);
        if (!pending) {
            pending = runWithServerHttpBaseUrl(serverHttpBaseUrl, async () => {
                let proof: Parameters<DatabaseContentAdmission>[0] | null = null;
                const artifact = await artifacts.read(artifactId, {
                    signal, ownerOnly: true, prepareRecipients: false, includeSharedAudience: false,
                    admitOpened: async opened => { proof = opened; },
                });
                return artifact ? proof : null;
            }).catch(error => {
                signal?.throwIfAborted();
                if (isCustodianFallbackRefusal(error)) return null;
                throw error;
            });
            proofs.set(artifactId, pending);
        }
        return pending;
    };
    return {
        isList,
        targetLinkId,
        forContent(environment: DatabaseReadEnvironment, links: readonly DatabaseReadLink[], linkId?: string): DatabaseContentAdmission {
            return async opened => {
                const candidates = links.filter(hasDeploymentArtifactContentV1).filter(link => link.id === (targetLinkId ?? linkId)
                    || linkId === undefined && isList);
                const admits = await admitEnvironmentDatabaseReadersV1({
                    accountId, readerAccountId, environment, opened,
                    readRecorded: () => recorded ??= readItemShareAdmissionsIfReadable({ credentials, serverBaseUrl: serverHttpBaseUrl, signal }, 'artifact'),
                    readLinks: async names => {
                        const openedLinks = await Promise.all(candidates.filter(link => names(link.contentArtifactId))
                            .map(link => link.contentArtifactId === opened.sealedFor?.artifactId ? opened : readLinkProof(link.contentArtifactId)));
                        return openedLinks.filter(link => link !== null);
                    },
                });
                if (!admits) throw createActionExecuteFailureError({
                    ok: false, errorCode: 'deployment_content_unavailable', error: 'deployment_content_unavailable',
                });
            };
        },
    };
}

/**
 * Where a deployment, or a change of the variables, that somebody else starts on this computer finds its content, when that person's own keys stay
 * away: what it can't open is read with the computer owner's keys, if the owner lets that person deploy the
 * Environment named in the content's own encrypted header. The deployment's record belongs to the person and can be
 * opened again here after a restart. A build log the Home admitted opens the same way, without a way to save. Null when
 * this computer has nothing to open for them.
 */
export function createEnvironmentDeployerArtifactStore(input: Readonly<{
    requester: StoredCredentials;
    installed?: StoredCredentials;
    serverHttpBaseUrl: string;
    context: ActionExecutorContext;
    /** Only the caller reading this existing Environment may opt in from Create. */
    createSourceEnvironmentId?: string;
}>): AccountArtifactStore | null {
    const { requester, installed, serverHttpBaseUrl, context, createSourceEnvironmentId } = input;
    const binding = context.externalActionExecutionAuthorization?.binding;
    const accountId = installed ? readAccountIdFromToken(installed.token) : null;
    // A Plain Account would keep a readable record of the owner's encrypted Environment.
    if (!binding || !installed?.encryption || !accountId || accountId === binding.accountId || requester.encryption
        || binding.accountEncryptionMode !== 'e2ee' || !hasResourceContentRoot(installed.encryption)) return null;
    const preparation = binding.deploymentPreparationAdmission;
    const readAdmission = binding.deploymentReadAdmission;
    const buildLog = readAdmission?.actionId === 'deployments.logs.read' && readAdmission.kind === 'build' ? readAdmission : undefined;
    if (createSourceEnvironmentId !== undefined) {
        if (binding.actionId !== DEPLOYMENT_ENVIRONMENT_CREATE_ACTION_ID_V1 || preparation?.operation !== 'create'
            || (createSourceEnvironmentId !== preparation.copyFrom?.environmentId
                && createSourceEnvironmentId !== preparation.preview?.templateEnvironmentId
                && createSourceEnvironmentId !== preparation.previewCompanionOfEnvironmentId)) return null;
    // Saving the variables also starts from what the Environment and its target hold now.
    } else if (!buildLog && binding.actionId !== DEPLOYMENT_BINDINGS_SET_ACTION_ID_V1 && !deploymentOperationForRootActionV1(binding.actionId, preparation)) return null;
    const native = binding.deploymentNativeAdmission;
    const environmentId = createSourceEnvironmentId ?? buildLog?.environmentId ?? binding.environmentId ?? binding.deploymentCandidatePublication?.environmentId;
    if (!environmentId) return null;
    const admittedIds = [environmentId, ...(native && 'kind' in native && native.kind === 'promote' ? [native.sourceEnvironmentId] : [])];
    const { signal } = context;
    let recorded: ReturnType<typeof readItemShareAdmissionsIfReadable> | undefined;
    const admitOpened: NonNullable<NonNullable<Parameters<AccountArtifactStore['read']>[1]>['admitOpened']> = async opened => {
        const named = admittedIds.find(id => id === opened.header.environmentId);
        const admits = named ? await admitEnvironmentDeployersV1({ accountId, environmentId: named, opened,
            readRecorded: () => recorded ??= readItemShareAdmissionsIfReadable({ credentials: installed, serverBaseUrl: serverHttpBaseUrl, signal }, 'artifact') }) : null;
        if (!admits?.(binding.accountId)) throw new ArtifactEncryptionMaterialUnavailableError();
    };
    const own = createCredentialedAccountArtifactStore(installed, { serverIdentityId: binding.serverIdentityId });
    const { encryption } = installed;
    const requestedFor = (receipts: boolean) => createCredentialedAccountArtifactStore(requester, { serverIdentityId: binding.serverIdentityId,
        ...(receipts ? { deploymentReceipts: { accountId, encryption, environmentId } } : {}) });
    const requested = requestedFor(createSourceEnvironmentId === undefined && !buildLog);
    // A log opens the person's own record too, but only for reading: the store that could save one never gets its key.
    const reader = buildLog ? requestedFor(true) : requested;
    /** The Home has just answered the person's own request for this content, so only its key is missing. */
    const openWithOwnKeys = async <T>(openOwn: (artifactId: string, options: Parameters<AccountArtifactStore['read']>[1]) => Promise<T | null>,
        artifactId: string, locked: unknown, options?: Parameters<AccountArtifactStore['read']>[1]) => {
        if (!(locked instanceof ArtifactEncryptionMaterialUnavailableError)) throw locked;
        const opened = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => openOwn(artifactId, {
            signal: options?.signal, prepareRecipients: false, includeSharedAudience: false, admitOpened,
            ...(options?.expectedOwner ? { expectedOwner: options.expectedOwner } : {}),
            authorizationHeaders: async () => ({ ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${installed.token}` }),
        }));
        if (!opened) throw locked;
        return opened;
    };
    const read: AccountArtifactStore['read'] = async (artifactId, options) => await reader.read(artifactId, { ...options, admitOpened })
        .catch(error => openWithOwnKeys(own.read, artifactId, error, options));
    /** A waiting deployment is sealed with the Environment's key. This person can keep and open it here, and save nothing else. */
    const readForUpdate: AccountArtifactStore['readForUpdate'] = async (artifactId, options) => await requested.readForUpdate(artifactId, { ...options, admitOpened })
        .catch(async error => {
            const refuseSave = (): never => { throw new ArtifactEncryptionMaterialUnavailableError(); };
            return { ...await openWithOwnKeys(own.readForUpdate, artifactId, error, options),
                prepareJsonUpdate: async () => refuseSave(), sealArtifactJsonBody: refuseSave, update: async () => refuseSave() };
        });
    const readMany: AccountArtifactStore['readMany'] = async (artifactIds, options) => {
        const opened = await reader.readMany(artifactIds, { ...options, admitOpened });
        return await Promise.allSettled(opened.map(async (result, index) => result.status === 'fulfilled' ? result.value
            : await openWithOwnKeys(own.read, artifactIds[index]!, result.reason, options)));
    };
    return { ...requested, read, readForUpdate, readMany, readArtifactContents: readMany };
}

/**
 * A deploy or address change the Home admitted for somebody else may have no way to open an encrypted Environment:
 * its owner recorded no choice for that person, or this computer can't read it. Its locked content is refused with the ask for the owner; every other error stays as it is.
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
 * That ask makes no sense to the Environment's own owner: they share the Project with whoever owns this computer.
 * An address change keeps it, because this computer uses its own keys for a deployment only.
 */
export function explainLockedEnvironmentToItsOwner(error: unknown, context: ActionExecutorContext, owner: ArtifactOwnerV1): unknown {
    const binding = context.externalActionExecutionAuthorization?.binding;
    const details = error instanceof Error && 'details' in error ? error.details : undefined;
    return binding && owner.kind === 'account' && owner.accountId === binding.accountId && !isDeploymentDomainChildActionIdV1(binding.actionId)
        && details && typeof details === 'object' && 'requiredFact' in details && details.requiredFact === deploymentEnvironmentNeedsOwnerV1.requiredFact
        ? createActionExecuteFailureError(createDeploymentOwnEnvironmentClosedToComputerRefusalV1()) : error;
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
    expectedOwner?: ArtifactOwnerV1;
    openAsRequester: () => Promise<DeploymentArtifactDocumentV1 | null>;
    assertRequesterCurrent: () => Promise<void>;
    custodian?: CustodianEnvironmentArtifactFallback;
    admitOpened?: DatabaseContentAdmission;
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
        admitOpened: input.admitOpened, expectedOwner: input.expectedOwner,
        authorizationHeaders: async () => ({
            ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
            Authorization: `Bearer ${custodian!.credentials.token}`,
        }),
    }));
    return { document, custodianOpened: true };
}
