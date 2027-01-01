import type { Pool, PoolClient } from 'pg';
import type { BrokerMachineRepairRestartV1, BrokerMachineRepairScopeV1, BrokerMachineRepairSetupV1 } from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';

const kind = 'machine-repair';
const target = { kind };
type RepairTarget = Pick<BrokerMachineRepairRestartV1, 'installationId' | 'target'>;

export async function readBrokerMachineRepairBinding(
    client: Pool | PoolClient, scope: BrokerMachineRepairScopeV1,
) {
    const { rows } = await client.query<{
        signing_public_key: string;
        target: { repair?: RepairTarget };
    }>(`
        SELECT signing_public_key, target FROM broker_credential_binding
        WHERE resource_id = $1 AND target->>'kind' = $2 AND NOT withdrawn
    `, [repairResourceId(scope), kind]);
    return rows[0];
}

export async function rememberBrokerMachineRepairTarget(
    client: Pool | PoolClient, scope: BrokerMachineRepairScopeV1 & RepairTarget,
) {
    const repair = { installationId: scope.installationId, target: scope.target };
    await client.query(`
        UPDATE broker_credential_binding SET target = target || $2::jsonb
        WHERE resource_id = $1 AND target->>'kind' = $3 AND NOT withdrawn
    `, [repairResourceId(scope), { repair }, kind]);
}

function repairResourceId({ homeId, accountId, machineId }: BrokerMachineRepairScopeV1): string {
    return 'machine-repair:' + computeCanonicalDomainSeparatedDigest('happier:broker:machine-repair-resource:v1', [homeId, accountId, machineId]);
}

/** First authenticated setup pins the signer before the App can receive an installable key. */
export async function pinBrokerMachineRepairSigner(client: PoolClient, input: BrokerMachineRepairSetupV1): Promise<boolean> {
    const { brokerId, homeId, accountId, machineId, signingPublicKey } = input;
    await client.query(`INSERT INTO broker_credential_binding (resource_id, revision, scope, target, signing_public_key)
        VALUES ($1, 1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [repairResourceId(input), { brokerId, homeId, accountId, machineId }, target, signingPublicKey]);
    return await readBrokerMachineRepairSigner(client, input) === signingPublicKey;
}

export async function readBrokerMachineRepairSigner(client: PoolClient, scope: BrokerMachineRepairScopeV1): Promise<string | undefined> {
    return (await readBrokerMachineRepairBinding(client, scope))?.signing_public_key;
}

export async function consumeBrokerMachineRepairPress(client: PoolClient, input: BrokerMachineRepairRestartV1, digest: string) {
    const result = await client.query(`INSERT INTO broker_operation (operation_id, resource_id, credential_revision, digest)
        SELECT $1, resource_id, revision, $2 FROM broker_credential_binding WHERE resource_id = $3 AND target->>'kind' = $4 AND NOT withdrawn
        ON CONFLICT (operation_id) DO NOTHING`, [input.operationId, digest, repairResourceId(input), kind]);
    return result.rowCount === 1 ? true : undefined;
}
