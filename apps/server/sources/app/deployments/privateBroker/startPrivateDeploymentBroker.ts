import { readFile } from 'node:fs/promises';
import { z } from 'zod/mini';

import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { DeploymentBrokerEnrollmentPackageV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { PrivateWebhookEnrollmentPackageV1Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { PrivateBrokerDataViewEnrollmentPackageV1Schema } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { DeploymentIdentifierV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { MachineRepairBrokerGuestEnrollmentPinV1Schema } from '@happier-dev/protocol/machines/managed/repairBrokerV1';
import { readGscOAuthWebClient } from '@/app/growth/gscOAuth';
import { awaitShutdown, onShutdown } from '@/utils/process/shutdown';
import { connectPrivateBrokerStore } from './privateBrokerStore';
import { createPrivateGscOAuth } from './privateGscOAuth';
import { createPrivateDeploymentBroker, registerPrivateBrokerCredential } from './privateDeploymentBroker';
import { pinPrivateProvisionBrokerFromOperator } from './privateProvisionBrokerOperator';
import { pinPrivateRepairBrokerFromOperator } from './privateRepairBrokerFamily';

export async function startPrivateDeploymentBroker(env: NodeJS.ProcessEnv): Promise<void> {
    const databaseUrl = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_DB_URL?.trim();
    const brokerId = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ID?.trim();
    const keyId = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_ID?.trim();
    const keyFile = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_KEY_FILE?.trim();
    const configuredTokens = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ACCEPT_TOKENS?.trim().split(/\s+/u) ?? [];
    const submissionTokens = z.array(z.strictObject({
        homeId: DeploymentIdentifierV1Schema,
        token: z.string().check(z.regex(/^[A-Za-z0-9_-]{43}$/u)),
    })).safeParse(configuredTokens.map(assignment => {
        const separator = assignment.indexOf('=');
        return separator === -1
            ? { homeId: '', token: '' }
            : { homeId: assignment.slice(0, separator), token: assignment.slice(separator + 1) };
    }));
    const gscCallbackUri = env.HAPPIER_PRIVATE_GSC_OAUTH_CALLBACK_URI?.trim();
    const gscCallbackPort = Number(env.HAPPIER_PRIVATE_GSC_OAUTH_CALLBACK_PORT?.trim());
    const gscClient = gscCallbackUri && readGscOAuthWebClient(env);
    const gscOAuth = gscClient && gscCallbackUri ? { redirectUri: gscCallbackUri, client: gscClient, env } : undefined;
    const pinFile = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PIN_FILE?.trim();
    const portText = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PORT?.trim();
    const port = Number(portText);
    if (!databaseUrl || !brokerId || !keyId || !keyFile || !submissionTokens.success || submissionTokens.data.length === 0
        || (!pinFile && (!portText || !/^\d+$/u.test(portText) || port < 1 || port > 65535))) {
        throw new Error('Private deployment broker worker configuration is incomplete');
    }

    if (gscCallbackUri && (!gscOAuth || (!pinFile && (!Number.isInteger(gscCallbackPort)
        || gscCallbackPort < 1 || gscCallbackPort > 65535 || gscCallbackPort === port)))) {
        throw new Error('Private Search Console OAuth requires a distinct callback listener and its provider client');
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
                const operatorInput: unknown = JSON.parse(await readFile(pinFile, 'utf8'));
                const kind = operatorInput && typeof operatorInput === 'object' && 'kind' in operatorInput ? operatorInput.kind : undefined;
                if (kind === 'gsc-oauth') {
                    if (!gscOAuth) throw new Error('Private Search Console OAuth is unavailable');
                    const input = z.strictObject({ kind: z.literal('gsc-oauth'), enrollment: z.unknown() }).parse(operatorInput);
                    const store = await connectPrivateBrokerStore(databaseUrl);
                    try {
                        const enrollment = await createPrivateGscOAuth(store, { ...gscOAuth, brokerId,
                            key: { keyId, publicKey, privateKey }, fetcher: globalThis.fetch });
                        try {
                            process.stdout.write(`${await enrollment.beginEnrollment(input.enrollment)}\n`);
                        } finally {
                            await enrollment.callback.close();
                        }
                    } finally {
                        await store.close();
                    }
                    return;
                }
                if (kind === 'managed_provision' || kind === 'machine_repair') {
                    const store = await connectPrivateBrokerStore(databaseUrl);
                    try {
                        const enrollment = kind === 'managed_provision'
                            ? await pinPrivateProvisionBrokerFromOperator(store.pool, {
                                brokerId, key: { keyId, publicKey, privateKey }, instructions: operatorInput,
                            })
                            : await pinPrivateRepairBrokerFromOperator(store.pool, { brokerId, env, instructions: operatorInput })
                                .then(enrollment => MachineRepairBrokerGuestEnrollmentPinV1Schema.parse({
                                    v: 1, operatorBrokerPublicKey: enrollment.brokerDispatchPublicKey, enrollment,
                                }));
                        process.stdout.write(`${JSON.stringify(enrollment)}\n`);
                        return;
                    } finally {
                        await store.close();
                    }
                }
                const pinned = await registerPrivateBrokerCredential(databaseUrl, operatorInput, brokerId);
                const schema = 'provider' in pinned.target ? PrivateWebhookEnrollmentPackageV1Schema
                    : 'kind' in pinned.target ? PrivateBrokerDataViewEnrollmentPackageV1Schema : DeploymentBrokerEnrollmentPackageV1Schema;
                const enrollment = schema.parse({
                    ...pinned, v: 1,
                    wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                });
                process.stdout.write(`${JSON.stringify(enrollment)}\n`);
                return;
            }
            const broker = await createPrivateDeploymentBroker({
                databaseUrl, brokerId, key: { keyId, publicKey, privateKey }, submissionTokens: submissionTokens.data,
                analyticsEnv: {
                    HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL,
                    HAPPIER_ANALYTICS_RETENTION_DAYS: env.HAPPIER_ANALYTICS_RETENTION_DAYS,
                },
                databaseEnv: { HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: env.HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST },
                repairEnv: env, gscOAuth,
            });
            try {
                if (broker.gscOAuth) await broker.gscOAuth.callback.listen({ host: '127.0.0.1', port: gscCallbackPort });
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
