import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { projectDeploymentFailure } from './deploymentFailure';

type AccountMode = Awaited<ReturnType<typeof resolveCliAccountContentStorageContext>>['mode'];

type DeploymentTeamPublisher = Readonly<{
    content: Readonly<{ owner: ArtifactOwnerV1; savedBy: null }>;
    artifacts: ReturnType<typeof createCredentialedAccountArtifactStore>;
    requireCreation: () => Promise<void>;
}>;

const refuseEncryption = (error?: unknown): never => {
    throw createActionExecuteFailureError({ ...projectDeploymentFailure('deployment_create_machine_encryption_unavailable', error), effectAttempted: false });
};

/**
 * Whose sign-in saves what a Team owns when somebody else's action runs on this computer: the computer owner's, whose
 * own right to create for that Team the Home checks. The requester's private key stays away from this computer.
 * Undefined when the requester saves it: a personal owner, or the requester's own computer.
 */
export function readDeploymentTeamCustodian(context: ActionExecutorContext, owner: ArtifactOwnerV1,
    installed: StoredCredentials | undefined): StoredCredentials | undefined {
    const binding = context.externalActionExecutionAuthorization?.binding;
    if (owner.kind !== 'team' || !binding || binding.accountId === binding.custodianAccountId) return undefined;
    if (!installed || readAccountIdFromToken(installed.token) !== binding.custodianAccountId) return refuseEncryption();
    return installed;
}

/** New content is stored directly under the Team, so it needs no grant of its own. */
export function createDeploymentTeamPublisher(context: ActionExecutorContext, owner: ArtifactOwnerV1,
    custodian: StoredCredentials, mode: AccountMode): DeploymentTeamPublisher {
    const binding = context.externalActionExecutionAuthorization?.binding;
    // An encrypted requester's content is never saved readable.
    if (mode === 'e2ee' ? !custodian.encryption : binding?.accountEncryptionMode !== 'plain') return refuseEncryption();
    const artifacts = createCredentialedAccountArtifactStore(custodian, {
        serverIdentityId: binding?.serverIdentityId, getAccountEncryptionMode: async () => mode });
    return { content: { owner, savedBy: null }, artifacts,
        /** The Home's refusal to this computer's owner, before something outside the Home changes. */
        requireCreation: async () => { if (owner.kind === 'team') await artifacts.requireTeamCreation(owner.teamId, context.signal); } };
}

/**
 * The publisher for a writer that doesn't already hold the computer owner's Account mode. Call it at the Home's address.
 * A plain requester needs no key to save and share it here, so they keep saving it themselves.
 */
export async function resolveDeploymentTeamPublisher(context: ActionExecutorContext, owner: ArtifactOwnerV1,
    installed: StoredCredentials | undefined): Promise<DeploymentTeamPublisher | undefined> {
    if (context.externalActionExecutionAuthorization?.binding.accountEncryptionMode === 'plain') return undefined;
    const custodian = readDeploymentTeamCustodian(context, owner, installed);
    if (!custodian) return undefined;
    const { mode } = await resolveCliAccountContentStorageContext({ credentials: custodian, signal: context.signal, usage: 'identity' })
        .catch((error: unknown) => {
            // This computer doesn't hold its owner's current keys.
            if (!context.signal?.aborted && error instanceof Error && 'code' in error && error.code === 'account_storage_currentness_unavailable') return refuseEncryption(error);
            throw error;
        });
    return createDeploymentTeamPublisher(context, owner, custodian, mode);
}
