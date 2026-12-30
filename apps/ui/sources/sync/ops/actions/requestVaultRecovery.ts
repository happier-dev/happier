import { proveMachineRpcAccountRequestV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { DeploymentVaultRecoveryResultV1Schema, type DeploymentVaultRecoveryRequestV1, type DeploymentVaultRecoveryResultV1 } from '@happier-dev/protocol/deployments/deploymentVaultRecoveryV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { captureLazyActionAccountContext } from './actionAccountContext';
import { confidentialAccountRpc } from './confidentialAccountRpc';
import { resolveAccountProofKeys } from './requesterSessionSpawnPreparation';

/** Ask the backup Machine about this Account's Vault recovery phrase. The caller owns a shown phrase and must not keep it. */
export async function requestVaultRecovery(
    input: Readonly<{ lifetime: ServerAccountScopeLifetime; machineId: string; intent: DeploymentVaultRecoveryRequestV1['intent'] }>,
    signal?: AbortSignal,
): Promise<DeploymentVaultRecoveryResultV1> {
    const { scope } = input.lifetime;
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const mode = await account.resolveAccountMode(signal);
        const { machineId, intent } = input;
        const method = RPC_METHODS.DAEMON_DEPLOYMENT_VAULT_RECOVERY;
        const request = { intent };
        const payload = mode === 'e2ee' && intent !== 'status'
            ? proveMachineRpcAccountRequestV1({ machineId, method }, request, resolveAccountProofKeys(account.credentials))
            : request;
        const result = await confidentialAccountRpc({ account, mode, machineId, method, payload, signal });
        account.assertCurrent();
        return DeploymentVaultRecoveryResultV1Schema.parse(result);
    } finally { account.dispose(); }
}
