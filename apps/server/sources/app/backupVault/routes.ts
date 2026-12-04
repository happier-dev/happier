import type { Fastify } from '@/app/api/types';
import { z } from 'zod/mini';
import { inReadSnapshot } from '@/storage/inTx';
import { readAccountBackupVaultInTx } from '@/app/plans/accountPlanAddOns';
import { readBackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { backupVaultPrefix, openBackupVaultB2, readBackupVaultB2Config } from './b2';
import { eraseBackupVaultForAccount, markBackupVaultAttached } from './lifecycle';

const RequestSchema = z.strictObject({ requestedBytes: z.number().check(z.int(), z.minimum(0)) });

export function registerBackupVaultRoutes(app: Fastify, deps: Readonly<{ env: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }>): void {
    app.post('/v1/account/backup-vault/credentials', {
        preHandler: app.authenticate,
        schema: { body: RequestSchema },
    }, async (request, reply) => {
        const tierConfig = readBackupVaultConfig(deps.env);
        const b2Config = readBackupVaultB2Config(deps.env);
        if (!tierConfig.ok || !tierConfig.config || !b2Config) return reply.code(503).send({ error: 'vault_unavailable' });
        const entitlement = await inReadSnapshot(async tx => {
            const account = await tx.account.findUnique({ where: { id: request.userId }, select: { status: true } });
            if (account?.status !== 'active') return null;
            return await readAccountBackupVaultInTx(tx, request.userId, tierConfig.config);
        });
        if (!entitlement) return reply.code(403).send({ error: 'vault_entitlement_required' });
        const prefix = backupVaultPrefix(request.userId);
        try {
            await markBackupVaultAttached(request.userId);
            const b2 = await openBackupVaultB2(b2Config, deps.fetchImpl);
            const usageBytes = await b2.usageBytes(prefix);
            if (usageBytes + request.body.requestedBytes > entitlement.storageBytes) {
                return reply.code(409).send({ error: 'vault_quota_exceeded', usageBytes, storageBytes: entitlement.storageBytes });
            }
            const key = await b2.createScopedKey(prefix, request.body.requestedBytes === 0 ? 'read' : 'write');
            // Cancellation can finish while B2 is minting the key. Close that
            // boundary before handing the credential to the requester.
            const stillEntitled = await inReadSnapshot(async tx => {
                const account = await tx.account.findUnique({ where: { id: request.userId }, select: { status: true } });
                return account?.status === 'active'
                    ? await readAccountBackupVaultInTx(tx, request.userId, tierConfig.config) : null;
            });
            if (!stillEntitled) {
                await markBackupVaultAttached(request.userId);
                if (!await eraseBackupVaultForAccount(request.userId, deps.env, deps.fetchImpl)) {
                    return reply.code(503).send({ error: 'vault_unavailable' });
                }
                return reply.code(403).send({ error: 'vault_entitlement_required' });
            }
            return reply.send({ endpoint: b2Config.endpoint, region: b2Config.region, bucket: b2Config.bucket,
                prefix: prefix.slice(0, -1), usageBytes, storageBytes: entitlement.storageBytes, ...key });
        } catch (error) {
            request.log.error({ err: error }, 'Backup Vault B2 admission failed');
            return reply.code(503).send({ error: 'vault_unavailable' });
        }
    });
}
