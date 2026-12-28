import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readProvenMachineRpcAccountRequestV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { PAIRING_CONTENT_RELINK_REQUIRED } from '@happier-dev/protocol/crypto/pairingProvisioning';
import { DeploymentVaultRecoveryRequestV1Schema, type DeploymentVaultRecoveryResultV1 } from '@happier-dev/protocol/deployments/deploymentVaultRecoveryV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ACCOUNT_KEY_PROOF_REQUIRED } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';

import { requireOwnMachineAccountKeyProof } from '@/daemon/sessionEncryption/ownMachineAccountKeys';
import type { createVaultRepositoryPasswordCustody } from '@/deployments/backups/vaultRepositoryPassword';
import type { StoredCredentials } from '@/persistence';

import type { RpcHandlerRegistrar } from '../rpc/types';
import { readConfidentialAccountRpcRefusal } from './confidentialAccountRpc';

/** Shows this Machine's own Account its Vault recovery phrase in the App. Not an Action: no agent can call it. */
export function registerMachineVaultRecoveryRpcHandler(params: Readonly<{
    rpcHandlerManager: RpcHandlerRegistrar;
    machineId: string;
    installedCredentials: StoredCredentials | undefined;
    getCustody(): Pick<ReturnType<typeof createVaultRepositoryPasswordCustody>, 'readRecoveryState' | 'exportRecovery' | 'confirmRecovery'>;
    verifyRepository(input: Readonly<{ accountId: string; password: string; signal: AbortSignal }>): Promise<'verified' | 'incorrect' | 'empty'>;
}>): void {
    const method = RPC_METHODS.DAEMON_DEPLOYMENT_VAULT_RECOVERY;
    params.rpcHandlerManager.registerHandler(method,
        async (raw: unknown, context): Promise<DeploymentVaultRecoveryResultV1> => {
            const { intent } = DeploymentVaultRecoveryRequestV1Schema.parse(raw);
            const refusal = readConfidentialAccountRpcRefusal(context);
            const accountId = context?.machineAdmission?.custodianAccountId;
            if (!context || !accountId || refusal === 'access_removed') return { kind: 'refused', reason: 'access_removed' };
            if (intent !== 'status') {
                if (refusal) return { kind: 'refused', reason: refusal };
                if (!context.verifiedLocalPeer) {
                    const { machineId, installedCredentials } = params;
                    if (!installedCredentials) return { kind: 'refused', reason: 'confidential_path_unavailable' };
                    try {
                        requireOwnMachineAccountKeyProof(installedCredentials, readProvenMachineRpcAccountRequestV1({ machineId, method }, raw));
                    } catch (error) {
                        if (!isActionExecuteFailure(error)
                            || (error.errorCode !== ACCOUNT_KEY_PROOF_REQUIRED && error.errorCode !== PAIRING_CONTENT_RELINK_REQUIRED)) throw error;
                        return { kind: 'refused', reason: 'confidential_path_unavailable' };
                    }
                }
            }
            const custody = params.getCustody();
            const phrase = await custody.readRecoveryState(accountId);
            if (intent === 'status') return { kind: 'status', phrase, showable: refusal === null };
            // The first backup makes the key. Making one here would leave a new Machine with a key its Vault doesn't know.
            if (phrase === 'none') return { kind: 'refused', reason: 'phrase_unavailable' };
            if (intent === 'show') {
                const recovery = await custody.exportRecovery(accountId, password =>
                    params.verifyRepository({ accountId, password, signal: context.signal }));
                return recovery === null ? { kind: 'refused', reason: 'phrase_unavailable' } : { kind: 'phrase', phrase: recovery };
            }
            await custody.confirmRecovery(accountId);
            return { kind: 'status', phrase: 'saved', showable: true };
        });
}
