import { randomUUID } from 'node:crypto';

import { HOME_CHANNEL_APP_RETURN_PARAMS_V1, SLACK_HOME_APP_INSTALLATION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { registerDiscordSharedInstallationOAuthRoutes } from './registerDiscordSharedInstallationOAuthRoutes';
import { registerSlackSharedInstallationOAuthRoutes } from './registerSlackSharedInstallationOAuthRoutes';

const plans = JSON.stringify({
    v: 1, graceDays: 0, teams: null, supporter: null,
    plans: [{ id: 'pro', name: 'Pro', prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }], limits: {
        sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null,
        artifactStorageBytes: null, includedManagedServers: 3, includedServerMonitors: 25,
    } }],
    alwaysOn: { planId: 'pro', managedServers: { polarProductId: randomUUID(), amountMinor: 400 },
        serverMonitors: { polarProductId: randomUUID(), amountMinor: 900 } },
});

describe('shared app installation eligibility', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-shared-install-plans-', initEncrypt: true });
        harness.resetEnv();
    }, 120_000);

    afterAll(async () => { await harness?.close(); });

    it.each(['slack', 'discord'] as const)('checks the Home entitlement before creating a %s OAuth attempt', async (provider) => {
        const free = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const paid = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
        const defaults = {
            HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
            HAPPIER_PUBLIC_SERVER_URL: 'https://happier.example/proxy/home',
            HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID: '123456789012345678', HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN: 'fixture-token',
            HAPPIER_ALWAYS_ON_DISCORD_CLIENT_SECRET: 'fixture-secret',
            HAPPIER_ALWAYS_ON_SLACK_APP_ID: 'A123ABC456', HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID: 'fixture-client',
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: 'fixture-secret', HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES: 'chat:write',
            HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: 'wh_route_shared_plan', HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: 'fixture-signing-secret',
        };
        const install = async (accountId: string, planConfig?: string) => {
            const app = createAuthenticatedTestApp();
            const env = { ...defaults, HAPPIER_PLANS__CONFIG: planConfig };
            if (provider === 'slack') registerSlackSharedInstallationOAuthRoutes(app, { env });
            else registerDiscordSharedInstallationOAuthRoutes(app, { env });
            try {
                return await app.inject({ method: 'POST', url: `/v1/plugins/webhooks/${provider}/install`,
                    headers: { 'x-test-user-id': accountId }, ...(provider === 'discord' && { payload: { kind: 'directMessage' } }) });
            } finally {
                await app.close();
            }
        };
        // Establish that the fixture can complete an install start through the real route.
        const selfHosted = await install(free.id);
        expect(selfHosted.statusCode).toBe(200);
        const authorizeUrl = new URL(selfHosted.json().authorizeUrl);
        expect(authorizeUrl.searchParams.get('state')).toBeTruthy();
        expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(`https://happier.example/proxy/home/v1/plugins/webhooks/${provider}/callback`);
        const previousAttempts = await db.repeatKey.count();
        const refused = await install(free.id, plans);
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toEqual({ error: 'always_on_required' });
        const invalid = await install(paid.id, '{');
        expect(invalid.statusCode).toBe(503);
        expect(invalid.json()).toEqual({ error: 'plan_config_unavailable' });
        expect(await db.repeatKey.count()).toBe(previousAttempts);
        const admitted = await install(paid.id, plans);
        expect(admitted.statusCode).toBe(200);
        expect(new URL(admitted.json().authorizeUrl).searchParams.get('state')).toBeTruthy();
        expect(await db.repeatKey.count()).toBe(previousAttempts + 1);
    });

    it('refuses to open a pending local Slack token after the Home switches to its Broker', async () => {
        const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const env: NodeJS.ProcessEnv = {
            HAPPIER_FEATURE_PLUGINS__ENABLED: '1', HAPPIER_FEATURE_PLUGINS_WEBHOOKS__ENABLED: '1',
            HAPPIER_PUBLIC_SERVER_URL: 'https://happier.example',
            HAPPIER_ALWAYS_ON_SLACK_APP_ID: 'A123ABC456', HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID: 'fixture-client',
            HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: 'fixture-secret', HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES: 'chat:write',
            HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: 'wh_route_shared_plan', HAPPIER_ALWAYS_ON_SLACK_SIGNING_SECRET: 'fixture-signing-secret',
        };
        const app = createAuthenticatedTestApp();
        const headers = { 'x-test-user-id': id };
        registerSlackSharedInstallationOAuthRoutes(app, {
            env,
            request: async () => Response.json({
                ok: true, token_type: 'bot', access_token: 'xoxb-precutover',
                app_id: 'A123ABC456', team: { id: 'TCUTOVER' },
            }),
        });
        try {
            const start = await app.inject({ method: 'POST', url: SLACK_HOME_APP_INSTALLATION_V1.installPath, headers });
            expect(start.statusCode).toBe(200);
            const authorize = new URL(start.json().authorizeUrl);
            const callbackUrl = new URL(authorize.searchParams.get('redirect_uri')!);
            callbackUrl.searchParams.set('state', authorize.searchParams.get('state')!);
            callbackUrl.searchParams.set('code', 'provider-code');
            const callback = await app.inject({ method: 'GET', url: callbackUrl.pathname + callbackUrl.search });
            expect(callback.statusCode).toBe(302);
            const pending = new URL(callback.headers.location!).searchParams.get(HOME_CHANNEL_APP_RETURN_PARAMS_V1.installation);
            expect(pending).toBeTruthy();
            env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = 'https://broker.example.test';
            const complete = await app.inject({
                method: 'POST', url: SLACK_HOME_APP_INSTALLATION_V1.completePath, headers, payload: { pending },
            });
            expect(complete.statusCode).toBe(403);
            expect(complete.json()).toEqual({ error: 'installation_conflict' });
        } finally {
            await app.close();
        }
    });
});
