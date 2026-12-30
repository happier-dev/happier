import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';

import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { waitOnceForSilentHomes } from '@/api/client/silentHomeWait';
import { refreshServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { StoredCredentials } from '@/persistence';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createCliConnectedAccountCatalogStore } from '@/settings/connectedAccounts/connectedAccountCatalogStore';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { readCurrentAccountPluginIntent, readNamedAccountPluginIntentReads } from './accountReads';

it('ends an unanswered plugin read on the command wait and skips subsequent Home reads until the next command', async () => {
    const requests: string[] = [];
    let answering = false;
    const home = createServer(async (request, response) => {
        const path = request.url ?? '';
        requests.push(path);
        if (!answering) return;
        let body = '';
        for await (const chunk of request) body += String(chunk);
        const answer = absentAccountPluginAvailabilityHttpResponse('http://127.0.0.1' + path, JSON.parse(body));
        if (answer) response.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.data));
        else response.writeHead(404).end();
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    const env = createEnvKeyScope(['HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS']);
    env.patch({ HAPPIER_CONNECTED_SERVICES_API_TIMEOUT_MS: '1000' });
    const serverUrl = 'http://127.0.0.1:' + (home.address() as AddressInfo).port;
    const credentials: StoredCredentials = { token: 'fixture', encryption: null };
    const pluginId = 'happier.agent.claude';
    const listPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'];
    const readPath = PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'];
    const endFirstCommand = waitOnceForSilentHomes();
    try {
        try {
            // The test watchdog settles the RED even while the transport has no deadline.
            await expect(readNamedAccountPluginIntentReads({ credentials, serverUrl,
                pluginIds: [pluginId], signal: AbortSignal.timeout(3_000) })).rejects.toMatchObject({ code: 'ECONNABORTED' });
            await expect(readCurrentAccountPluginIntent({ credentials, serverUrl,
                pluginId, signal: AbortSignal.timeout(3_000) })).rejects.toMatchObject({ code: 'ECONNABORTED' });
            await expect(refreshServerFeaturesSnapshot({ serverUrl, token: credentials.token }))
                .resolves.toMatchObject({ status: 'error', reason: 'timeout' });
            await expect(fetchAccountEncryptionCurrentness({ token: credentials.token, serverBaseUrl: serverUrl,
                signal: AbortSignal.timeout(3_000) }))
                .rejects.toMatchObject({ cause: { code: 'ECONNABORTED' } });
            await runWithServerHttpBaseUrl(serverUrl, async () => {
                setActiveAccountSettingsSnapshot({ source: 'cache', settings: accountSettingsParse({}), settingsVersion: 1,
                    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials) });
                const catalog = createCliConnectedAccountCatalogStore({ credentials, signal: AbortSignal.timeout(3_000) });
                await expect(catalog.readRow('purposes')).rejects.toMatchObject({ code: 'ECONNABORTED' });
            });
            expect(requests).toEqual([listPath]);
        } finally {
            endFirstCommand();
        }

        answering = true;
        const endSecondCommand = waitOnceForSilentHomes();
        try {
            await expect(readCurrentAccountPluginIntent({ credentials, serverUrl, pluginId }))
                .resolves.toMatchObject({ intent: null });
            expect(requests).toEqual([listPath, readPath]);
        } finally {
            endSecondCommand();
        }
    } finally {
        resetActiveAccountSettingsSnapshotForTests();
        env.restore();
        await new Promise<void>(resolve => {
            home.close(() => resolve());
            home.closeAllConnections();
        });
    }
}, 10_000);
