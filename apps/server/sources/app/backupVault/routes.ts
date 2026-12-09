import type { Fastify } from '@/app/api/types';
import { z } from 'zod/mini';
import { HostedTermsAcceptanceSchema } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { readAccountBackupVaultInTx } from '@/app/plans/accountPlanAddOns';
import { readBackupVaultConfig } from '@/app/plans/backupVaultConfig';
import { readPlansConfig } from '@/app/plans/plansConfig';
import { openBackupVaultB2, readBackupVaultB2Config } from './b2';
import { isBackupVaultInReadGraceInTx, markBackupVaultAttachedInTx, readBackupVaultPrefixInTx } from './lifecycle';
import { acceptHostedTermsOptInInTx, HostedTermsOptInRequiredError, requiresHappierCloudTerms } from '@/app/legal/termsAcceptance';
import { isPresentUserAuthTokenKind, requirePresentUser } from '@/app/api/utils/requirePresentUser';

const RequestSchema = z.union([
    z.strictObject({
        requestedBytes: z.number().check(z.int(), z.minimum(0)),
        termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
    }),
    z.strictObject({
        requestedBytes: z.literal(0),
        operation: z.enum(['prune', 'recover']),
        termsAcceptance: z.optional(HostedTermsAcceptanceSchema),
    }),
]);

export function registerBackupVaultRoutes(app: Fastify, deps: Readonly<{ env: NodeJS.ProcessEnv; fetchImpl?: typeof fetch }>): void {
    app.post('/v1/account/backup-vault/credentials', {
        preHandler: app.authenticate,
        schema: { body: RequestSchema },
    }, async (request, reply) => {
        const requestsBackup = request.body.requestedBytes > 0;
        const operation = 'operation' in request.body ? request.body.operation : null;
        const scope = requestsBackup || operation === 'prune' ? 'write' : 'read';
        const tierConfig = readBackupVaultConfig(deps.env);
        const b2Config = readBackupVaultB2Config(deps.env);
        const plansConfig = tierConfig.ok && !tierConfig.config ? readPlansConfig(deps.env) : null;
        if (!tierConfig.ok || !b2Config || (plansConfig && (!plansConfig.ok || (plansConfig.config?.plans.length ?? 0) > 0))) {
            return reply.code(503).send({ error: 'vault_unavailable' });
        }
        const vaultConfig = tierConfig.config;
        const readEntitlement = async (tx: Tx) => {
            const account = await tx.account.findUnique({ where: { id: request.userId }, select: { status: true } });
            if (account?.status !== 'active') return null;
            if (!vaultConfig) return { storageBytes: null, readOnly: false, prefix: await readBackupVaultPrefixInTx(tx, request.userId) };
            const active = await readAccountBackupVaultInTx(tx, request.userId, vaultConfig);
            if (active) return { storageBytes: active.storageBytes, readOnly: false, prefix: await readBackupVaultPrefixInTx(tx, request.userId) };
            return await isBackupVaultInReadGraceInTx(tx, request.userId, new Date())
                ? { storageBytes: null, readOnly: true, prefix: await readBackupVaultPrefixInTx(tx, request.userId) } : null;
        };
        if (request.body.termsAcceptance && requiresHappierCloudTerms(deps.env)
            && !isPresentUserAuthTokenKind(request.authTokenKind)) {
            return requirePresentUser(request, reply);
        }
        try {
            const entitlement = await inTx(async tx => {
                const entitled = await readEntitlement(tx);
                if (!entitled || (entitled.readOnly && scope === 'write')) return null;
                await acceptHostedTermsOptInInTx(tx, { accountId: request.userId, context: 'backup_vault',
                    acceptance: request.body.termsAcceptance, env: deps.env });
                await markBackupVaultAttachedInTx(tx, request.userId);
                return entitled;
            });
            if (!entitlement) return reply.code(403).send({ error: 'vault_entitlement_required' });
            const { prefix } = entitlement;
            const b2 = await openBackupVaultB2(b2Config, deps.fetchImpl);
            const { usageBytes, repositoryPrefix } = await b2.readStorage(prefix, operation === 'recover');
            if (requestsBackup && entitlement.storageBytes !== null && usageBytes + request.body.requestedBytes > entitlement.storageBytes) {
                return reply.code(409).send({ error: 'vault_quota_exceeded', usageBytes, storageBytes: entitlement.storageBytes });
            }
            const key = await b2.createScopedKey(prefix, scope);
            // Cancellation can finish while B2 is minting the key. Close that
            // boundary before handing the credential to the requester.
            const stillEntitled = await inReadSnapshot(readEntitlement);
            if (!stillEntitled || stillEntitled.prefix !== prefix || (stillEntitled.readOnly && scope === 'write')) {
                await b2.revokeKey(key.accessKeyId);
                return reply.code(403).send({ error: 'vault_entitlement_required' });
            }
            return reply.send({ endpoint: b2Config.endpoint, region: b2Config.region, bucket: b2Config.bucket,
                prefix: prefix.slice(0, -1), usageBytes, storageBytes: entitlement.storageBytes, ...key,
                ...(operation === 'recover' ? { repositoryPrefix } : {}) });
        } catch (error) {
            if (error instanceof HostedTermsOptInRequiredError) {
                return reply.code(403).send({ error: 'terms_acceptance_required' });
            }
            request.log.error({ err: error }, 'Backup Vault B2 admission failed');
            return reply.code(503).send({ error: 'vault_unavailable' });
        }
    });
}
