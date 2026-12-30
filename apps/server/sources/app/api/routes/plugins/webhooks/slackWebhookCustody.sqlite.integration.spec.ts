import { createHmac, randomBytes, randomUUID } from 'node:crypto';

import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { SLACK_HOME_APP_INSTALLATION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { expect, it, vi } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { db } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerPluginWebhookIngressRoute } from './registerPluginWebhookIngressRoute';
import { registerSlackSharedInstallationOAuthRoutes } from './registerSlackSharedInstallationOAuthRoutes';

it('keeps Slack signing secrets out of the Home verifier after switching to a Broker', async () => {
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-slack-webhook-', initEncrypt: true });
    harness.resetEnv();
    const env: NodeJS.ProcessEnv = {
        HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
        HAPPIER_PUBLIC_SERVER_URL: 'https://happier.example',
        HAPPIER_ALWAYS_ON_SLACK_APP_ID: 'A123ABC456', HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID: 'fixture-client',
        HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: 'fixture-secret', HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES: 'chat:write',
        HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: 'wh_route_slack_custody',
        HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: 'fixture-signing-secret',
    };
    const startHome = (config: NodeJS.ProcessEnv) => {
        const app = createAuthenticatedTestApp();
        registerSlackSharedInstallationOAuthRoutes(app, { env: config });
        registerPluginWebhookIngressRoute(app, { env: config });
        return app;
    };
    const ownHome = startHome(env);
    const origin = 'https://broker.example.test';
    const signingSecret = 'broker-only-signing-secret';
    const submitToken = randomBytes(32).toString('base64url');
    const storage = await createBrokerTestDatabase();
    const recipient = await createXWingDraft11Recipient(randomBytes(32));
    const broker = await createPrivateDeploymentBroker({
        databaseUrl: storage.url,
        brokerId: 'slack-broker',
        key: { keyId: 'slack-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey },
        submissionTokens: [{ homeId: 'slack-home', token: submitToken }],
        slackWebhook: { opaqueRouteId: env.HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID!, signingSecret },
    });
    const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
        const url = new URL(String(target));
        expect(url.origin).toBe(origin);
        const response = await broker.app.inject({ method: 'POST', url: url.pathname,
            headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
        return new Response(response.body, { status: response.statusCode });
    });
    const brokerHome = startHome({ ...env,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
        HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: 'fixture-rotated-signing-secret',
    });
    try {
        const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        const start = () => ({ method: 'POST' as const, url: SLACK_HOME_APP_INSTALLATION_V1.installPath,
            headers: { 'x-test-user-id': id } });
        expect((await ownHome.inject(start())).statusCode).toBe(200);
        const challenge = (secret = env.HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET!) => {
            const payload = JSON.stringify({ type: 'url_verification', challenge: 'fixture-challenge' });
            const timestamp = String(Math.floor(Date.now() / 1000));
            const signature = createHmac('sha256', secret)
                .update(`v0:${timestamp}:${payload}`).digest('hex');
            return { method: 'POST' as const, url: `/v1/plugins/webhooks/${env.HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID}`,
                headers: { 'content-type': 'application/json', 'x-slack-request-timestamp': timestamp, 'x-slack-signature': `v0=${signature}` },
                payload };
        };
        const accepted = await ownHome.inject(challenge());
        expect(accepted.statusCode).toBe(200);
        expect(accepted.json()).toEqual({ challenge: 'fixture-challenge' });
        const route = await db.pluginWebhookRoute.findUniqueOrThrow({ where: { opaqueRouteId: env.HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID! } });
        const initialVersions = await db.pluginWebhookCredential.findMany({
            where: { routeId: route.id }, select: { id: true, state: true },
        });
        expect(initialVersions).toHaveLength(1);
        await ownHome.close();

        const refused = await brokerHome.inject(challenge());
        expect(refused.statusCode).toBe(401);
        expect(refused.body).toBe('');
        expect(await db.pluginWebhookCredential.findMany({
            where: { routeId: route.id }, select: { id: true, state: true },
        })).toEqual(initialVersions);
        const privateChallenge = await brokerHome.inject(challenge(signingSecret));
        expect(privateChallenge.statusCode).toBe(200);
        expect(privateChallenge.json()).toEqual({ challenge: 'fixture-challenge' });
        expect(relay).toHaveBeenCalledTimes(2);
        expect(await db.pluginWebhookCredential.findMany({ where: { routeId: route.id } })).toEqual([]);
        expect(await db.pluginWebhookRoute.findUniqueOrThrow({ where: { id: route.id } })).toMatchObject({
            currentCredentialId: null, previousCredentialId: null,
        });
    } finally {
        await brokerHome.close();
        await ownHome.close();
        relay.mockRestore();
        await broker.close();
        await storage.close();
        await harness.close();
    }
});
