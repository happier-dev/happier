import { readFile } from 'node:fs/promises';
import { z } from 'zod/mini';

import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';

import { DeploymentBrokerEnrollmentPackageV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { PrivateWebhookEnrollmentPackageV1Schema } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';
import { PrivateBrokerDataViewEnrollmentPackageV1Schema } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { DeploymentIdentifierV1Schema, DeploymentRevisionV1Schema } from '@happier-dev/protocol/deployments/deploymentIdentifiersV1';
import { readHostedBrokerOperatorApps } from '@/app/plugins/webhooks/readHostedBrokerOperatorApps';
import { readGscOAuthWebClient } from '@/app/growth/gscOAuth';
import { awaitShutdown, onShutdown } from '@/utils/process/shutdown';
import { readPinnedBrokerReceiptSeed } from './privateBrokerReceiptSigning';
import { connectPrivateBrokerStore } from './privateBrokerStore';
import { createPrivateGscOAuth } from './privateGscOAuth';
import { createPrivateDeploymentBroker, registerPrivateBrokerCredential } from './privateDeploymentBroker';

/** One key file: the 32 bytes its X-Wing pair comes from. */
async function readBrokerKey(keyId: string, keyFile: string) {
    const encodedSeed = (await readFile(keyFile, 'utf8')).trim();
    const seed = decodeBase64(encodedSeed, 'base64url');
    try {
        if (seed.length !== 32 || encodeBase64(seed, 'base64url') !== encodedSeed) {
            throw new Error('Private deployment broker key file is invalid');
        }
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(seed);
        return { keyId, publicKey, privateKey };
    } finally {
        seed.fill(0);
    }
}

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
    const proofLifetimeText = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PROOF_LIFETIME_MS?.trim();
    const proofLifetimeMs = proofLifetimeText === undefined ? undefined : DeploymentRevisionV1Schema.parse(Number(proofLifetimeText));
    const rentalOperatorSigningPublicKey = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_OPERATOR_SIGNING_PUBLIC_KEY?.trim() || undefined;
    const rentalReceiptSeedFile = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RENTAL_RECEIPT_SEED_FILE?.trim();
    const restoredAtText = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_RESTORED_AT?.trim();
    const restoredAt = restoredAtText === undefined ? undefined : Number(restoredAtText);
    if (restoredAt !== undefined && (!/^\d+$/u.test(restoredAtText ?? '')
        || !Number.isSafeInteger(restoredAt) || restoredAt < 1 || restoredAt > Date.now())) {
        throw new Error('Private deployment broker restore time must be a past epoch millisecond');
    }
    if (!databaseUrl || !brokerId || !keyId || !keyFile || !submissionTokens.success || submissionTokens.data.length === 0
        || (!pinFile && (!portText || !/^\d+$/u.test(portText) || port < 1 || port > 65535))) {
        throw new Error('Private deployment broker worker configuration is incomplete');
    }

    if (gscCallbackUri && (!gscOAuth || (!pinFile && (!Number.isInteger(gscCallbackPort)
        || gscCallbackPort < 1 || gscCallbackPort > 65535 || gscCallbackPort === port)))) {
        throw new Error('Private Search Console OAuth requires a distinct callback listener and its provider client');
    }
    const previous = env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_PREVIOUS_KEYS?.split(/\s+/u).filter(Boolean) ?? [];
    const key = await readBrokerKey(keyId, keyFile);
    const previousKeys: Awaited<ReturnType<typeof readBrokerKey>>[] = [];
    let rentalReceiptSeed: Uint8Array | undefined;
    try {
        for (const assignment of previous) {
            const separator = assignment.indexOf('=');
            const previousId = DeploymentIdentifierV1Schema.parse(assignment.slice(0, Math.max(separator, 0)));
            if ([key, ...previousKeys].some(known => known.keyId === previousId)) {
                throw new Error('Private deployment broker keys must have different names');
            }
            previousKeys.push(await readBrokerKey(previousId, assignment.slice(separator + 1)));
        }
        if (pinFile) {
            const operatorInput: unknown = JSON.parse(await readFile(pinFile, 'utf8'));
            const kind = operatorInput && typeof operatorInput === 'object' && 'kind' in operatorInput ? operatorInput.kind : undefined;
            if (kind === 'gsc-oauth') {
                if (!gscOAuth) throw new Error('Private Search Console OAuth is unavailable');
                const input = z.strictObject({ kind: z.literal('gsc-oauth'), enrollment: z.unknown() }).parse(operatorInput);
                const store = await connectPrivateBrokerStore(databaseUrl);
                try {
                    const enrollment = await createPrivateGscOAuth(store, { ...gscOAuth, brokerId,
                        key, fetcher: globalThis.fetch });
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
            const pinned = await registerPrivateBrokerCredential(databaseUrl, operatorInput, brokerId);
            const schema = 'provider' in pinned.target ? PrivateWebhookEnrollmentPackageV1Schema
                : 'kind' in pinned.target ? PrivateBrokerDataViewEnrollmentPackageV1Schema : DeploymentBrokerEnrollmentPackageV1Schema;
            const enrollment = schema.parse({
                ...pinned, v: 1,
                wrappingKey: { keyId, publicKey: encodeBase64(key.publicKey, 'base64url') },
            });
            process.stdout.write(`${JSON.stringify(enrollment)}\n`);
            return;
        }
        const oauthCallbackUrl = env.HAPPIER_PRIVATE_BROKER_OAUTH_CALLBACK_URL?.trim();
        const oauthAppCallbackUrl = env.HAPPIER_PRIVATE_BROKER_OAUTH_APP_CALLBACK_URL?.trim();
        const operatorApps = proofLifetimeMs !== undefined && oauthCallbackUrl && oauthAppCallbackUrl
            ? readHostedBrokerOperatorApps(env) : undefined;
        const installedPinJson = env.HAPPIER_CLOUD_BROKER_PIN_JSON;
        if (rentalReceiptSeedFile && installedPinJson) {
            const receiptPin = z.object({
                brokerId: DeploymentIdentifierV1Schema,
                rentalReceiptPublicKey: z.optional(z.string()),
            }).parse(JSON.parse(installedPinJson));
            if (receiptPin.rentalReceiptPublicKey !== undefined) {
                if (receiptPin.brokerId !== brokerId) throw new Error('Broker rental receipt pin has a different Broker ID');
                rentalReceiptSeed = await readPinnedBrokerReceiptSeed(
                    (await readFile(rentalReceiptSeedFile, 'utf8')).trim(), receiptPin.rentalReceiptPublicKey,
                ) ?? undefined;
                if (!rentalReceiptSeed) throw new Error('Broker rental receipt seed does not match the installed pin');
            }
        }
        const broker = await createPrivateDeploymentBroker({
            databaseUrl, brokerId, key, previousKeys, submissionTokens: submissionTokens.data,
            analyticsEnv: {
                HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: env.HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL,
                HAPPIER_ANALYTICS_RETENTION_DAYS: env.HAPPIER_ANALYTICS_RETENTION_DAYS,
            },
            databaseEnv: { HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST: env.HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST },
            computeEnv: {
                HAPPIER_COMPUTE_PROVIDERS: env.HAPPIER_COMPUTE_PROVIDERS,
                HAPPIER_COMPUTE_PROVIDER_KEYS: env.HAPPIER_COMPUTE_PROVIDER_KEYS,
            },
            gscOAuth,
            operatorApps, oauthCallbackUrl, oauthAppCallbackUrl,
            restoredAt, proofLifetimeMs, rentalOperatorSigningPublicKey, rentalReceiptSeed,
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
        rentalReceiptSeed?.fill(0);
        for (const { privateKey } of [key, ...previousKeys]) privateKey.fill(0);
    }
}
