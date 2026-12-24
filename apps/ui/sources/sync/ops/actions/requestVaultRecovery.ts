import { DeploymentVaultRecoveryResultV1Schema, type DeploymentVaultRecoveryRequestV1, type DeploymentVaultRecoveryResultV1 } from '@happier-dev/protocol/deployments/deploymentVaultRecoveryV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { captureLazyActionAccountContext } from './actionAccountContext';
import { confidentialAccountRpc } from './confidentialAccountRpc';

/** Ask the backup Machine about this Account's Vault recovery phrase. The caller owns a shown phrase and must not keep it. */
export async function requestVaultRecovery(
    input: Readonly<{ lifetime: ServerAccountScopeLifetime; machineId: string; intent: DeploymentVaultRecoveryRequestV1['intent'] }>,
    signal?: AbortSignal,
): Promise<DeploymentVaultRecoveryResultV1> {
    const { scope } = input.lifetime;
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const result = await confidentialAccountRpc({ account, mode: await account.resolveAccountMode(signal), machineId: input.machineId,
            method: RPC_METHODS.DAEMON_DEPLOYMENT_VAULT_RECOVERY, payload: { intent: input.intent }, signal });
        account.assertCurrent();
        return DeploymentVaultRecoveryResultV1Schema.parse(result);
    } finally { account.dispose(); }
}
