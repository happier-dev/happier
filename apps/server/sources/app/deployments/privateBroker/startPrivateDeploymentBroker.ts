import { readFile } from 'node:fs/promises';
import { z } from 'zod/mini';

import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { DeploymentBrokerEnrollmentPackageV1Schema, PrivateBrokerCredentialBindingV1Schema,
    PrivateBrokerTargetPinV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { PrivateBrokerDataViewEnrollmentPackageV1Schema, PrivateBrokerDataViewPinV1Schema } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { awaitShutdown, onShutdown } from '@/utils/process/shutdown';
import { createPrivateDeploymentBroker, registerPrivateBrokerCredential } from './privateDeploymentBroker';

export async function startPrivateDeploymentBroker(env: NodeJS.ProcessEnv): Promise<void> {
    const databaseUrl = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL?.trim();
    const brokerId = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ID?.trim();
    const keyId = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_ID?.trim();
    const keyFile = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE?.trim();
    const submissionTokens = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ACCEPT_TOKENS?.trim().split(/\s+/u) ?? [];
    const pinFile = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PIN_FILE?.trim();
    const portText = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PORT?.trim();
    const port = Number(portText);
    if (!databaseUrl || !brokerId || !keyId || !keyFile || submissionTokens.length === 0
        || submissionTokens.some(token => !/^[A-Za-z0-9_-]{43}$/u.test(token))
        || (!pinFile && (!portText || !/^\d+$/u.test(portText) || port < 1 || port > 65535))) {
        throw new Error('Private deployment broker worker configuration is incomplete');
    }

    const encodedSeed = (await readFile(keyFile, 'utf8')).trim();
    const seed = decodeBase64(encodedSeed, 'base64url');
    try {
        if (seed.length !== 32 || encodeBase64(seed, 'base64url') !== encodedSeed) {
            throw new Error('Private deployment broker key file is invalid');
        }
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(seed);
        try {
            if (pinFile) {
                const instructions = z.strictObject({ binding: PrivateBrokerCredentialBindingV1Schema,
                    target: z.union([PrivateBrokerTargetPinV1Schema, PrivateBrokerDataViewPinV1Schema]),
                    proofLifetimeMs: DeploymentBrokerEnrollmentPackageV1Schema.shape.proofLifetimeMs,
                    accountRecoveryPublicKey: z.string(), enrollment: z.unknown(),
                }).parse(JSON.parse(await readFile(pinFile, 'utf8')));
                if (instructions.binding.brokerId !== brokerId) throw new Error('Operator package targets another broker');
                const pinned = await registerPrivateBrokerCredential(databaseUrl, instructions);
                const schema = 'kind' in pinned.target ? PrivateBrokerDataViewEnrollmentPackageV1Schema : DeploymentBrokerEnrollmentPackageV1Schema;
                const enrollment = schema.parse({
                    ...pinned, v: 1,
                    wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                });
                process.stdout.write(`${JSON.stringify(enrollment)}\n`);
                return;
            }
            const broker = await createPrivateDeploymentBroker({ databaseUrl, brokerId, key: { keyId, publicKey, privateKey }, submissionTokens,
                analyticsEnv: {
                    HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL,
                    HAPPIER_ANALYTICS_RETENTION_DAYS: env.HAPPIER_ANALYTICS_RETENTION_DAYS,
                },
                databaseEnv: { HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: env.HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST },
            });
            try {
                await broker.app.listen({ host: '127.0.0.1', port });
            } catch (error) {
                await broker.close();
                throw error;
            }
            const unregister = onShutdown('api:http', broker.close);
            try {
                await awaitShutdown();
            } finally {
                unregister();
            }
        } finally {
            privateKey.fill(0);
        }
    } finally {
        seed.fill(0);
    }
}
