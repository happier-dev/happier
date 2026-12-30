import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1, HOME_CHANNEL_APP_PLUGIN_IDS_V1, SLACK_HOME_APP_INSTALLATION_V1 } from '@happier-dev/protocol/plugins/contributions/webhooks';
import { describe, expect, it, vi } from 'vitest';

import { DISCORD_HOME_GATEWAY_CONTRIBUTION } from '@happier-dev/plugins-channel-discord/home-gateway';
import { readHostedBrokerContributions } from '@/app/plugins/readHostedBrokerContributions';
import { readHostedBrokerOperatorApps } from '@/app/plugins/webhooks/readHostedBrokerOperatorApps';

const applicationId = '144000000000000000';
const userId = '144000000000000001';
const env = {
    HAPPIER_ALWAYS_ON_SLACK_APP_ID: 'A001',
    HAPPIER_ALWAYS_ON_SLACK_CLIENT_ID: 'slack-client',
    HAPPIER_ALWAYS_ON_SLACK_CLIENT_SECRET: 'slack-operator-secret',
    HAPPIER_ALWAYS_ON_SLACK_BOT_SCOPES: 'chat:write',
    HAPPIER_ALWAYS_ON_SLACK_WEBHOOK_ROUTE_ID: 'fixture-slack-route',
    HAPPIER_ALWAYS_ON_DISCORD_APPLICATION_ID: applicationId,
    HAPPIER_ALWAYS_ON_DISCORD_CLIENT_SECRET: 'discord-operator-secret',
    HAPPIER_ALWAYS_ON_DISCORD_BOT_TOKEN: 'discord-bot-password',
};

const base = {
    state: 'broker-state', callbackUrl: 'https://broker.example.test/v1/broker/oauth/callback',
    destination: null, signal: new AbortController().signal,
};
const { slack, discord } = HOME_CHANNEL_APP_PLUGIN_IDS_V1;
const loader = readHostedBrokerContributions([], { operatorApps: readHostedBrokerOperatorApps(env) });
const readMode = async (pluginId: string, localId: string) => (await loader.readOAuth({
    ref: { service: { pluginId, localId }, accountId: 'fixture' },
    authenticationModeId: HOME_CHANNEL_APP_BROKER_OAUTH_MODE_V1,
}))!;

describe('hosted Home channel app declarations', () => {
    it('uses the operator Slack OAuth app and projects the verified installation beside the stored credential', async () => {
        const fetchProvider = vi.fn<typeof fetch>(async () => Response.json({
            ok: true, token_type: 'bot', access_token: 'xoxb-custodied',
            app_id: 'A001', team: { id: 'T001' }, authed_user: { id: 'U001' },
        }));
        const mode = await readMode(slack, SLACK_HOME_APP_INSTALLATION_V1.account.localId);
        const input = {
            ...base, http: createFetchPluginHttpRuntime(fetchProvider),
            configurationValues: { appId: 'other-app', teamId: 'other-team' },
        };
        const begun = await mode.begin({
            ...input, pkce: { method: 'S256', challenge: 'fixture-challenge' }, configurationSecrets: { clientSecret: 'other-secret' },
        });
        expect(new URL(begun.authorizationUrl).searchParams.get('client_id')).toBe('slack-client');
        const result = await mode.complete({ ...input, code: 'code', pkceVerifier: 'verifier', attemptCredentials: begun.attemptCredentials });
        expect(result).toMatchObject({
            credentialValues: { botToken: 'xoxb-custodied' },
            installation: { teamId: 'T001', appId: 'A001', installerUserId: 'U001' },
        });
        expect(JSON.stringify(result.installation)).not.toContain('xoxb');
        expect(String(fetchProvider.mock.calls[0]?.[1]?.body)).toContain('slack-operator-secret');

        fetchProvider.mockResolvedValueOnce(Response.json({
            ok: true, token_type: 'bot', access_token: 'xoxb-other-app', app_id: 'A002', team: { id: 'T001' },
        }));
        await expect(mode.complete({ ...input, code: 'other-code', pkceVerifier: 'verifier', attemptCredentials: begun.attemptCredentials }))
            .rejects.toMatchObject({ code: 'installation_conflict' });
    });

    it('verifies a Discord installer against the operator bot and keeps no customer OAuth token', async () => {
        const fetchProvider = vi.fn<typeof fetch>(async (target, options) => {
            const path = new URL(String(target)).pathname;
            const authorization = new Headers(options?.headers).get('authorization');
            if (path.endsWith('/oauth2/applications/@me')) {
                expect(authorization).toBe('Bot discord-bot-password');
                return Response.json({ id: applicationId, flags: 0 });
            }
            if (path.endsWith('/oauth2/token')) return Response.json({ access_token: 'customer-discord-token', token_type: 'Bearer' });
            if (path.endsWith('/users/@me')) return authorization === 'Bearer customer-discord-token'
                ? Response.json({ id: userId, bot: false })
                : Response.json({ id: applicationId, bot: true, username: 'Home Bot' });
            throw new Error('Unexpected request');
        });
        const mode = await readMode(discord, DISCORD_HOME_GATEWAY_CONTRIBUTION.localId);
        const input = { ...base, http: createFetchPluginHttpRuntime(fetchProvider),
            configurationValues: { target: { kind: 'directMessage' } } };
        const begun = await mode.begin({ ...input, pkce: { method: 'S256', challenge: 'unused' }, configurationSecrets: {} });
        expect(new URL(begun.authorizationUrl).searchParams.get('client_id')).toBe(applicationId);
        const result = await mode.complete({ ...input, code: 'code', pkceVerifier: 'unused', attemptCredentials: begun.attemptCredentials });
        expect(result).toMatchObject({
            credentialValues: {},
            installation: { applicationId, scope: { kind: 'directMessage', userId }, installerUserId: userId },
        });
        expect(JSON.stringify(result)).not.toContain('customer-discord-token');
        expect(JSON.stringify(result)).not.toContain('discord-bot-password');
    });
});
