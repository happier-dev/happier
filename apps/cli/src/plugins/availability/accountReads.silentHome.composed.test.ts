import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import nacl from 'tweetnacl';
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

it.each(['plain', 'encrypted'])('reads newer Home plugin intent answers for a %s Account', async mode => {
    const pluginId = 'happier.agent.claude';
    const { publicKey, secretKey } = nacl.box.keyPair();
    const credentials: StoredCredentials = {
        token: 'fixture',
        encryption: mode === 'plain' ? null : { type: 'dataKey', machineKey: secretKey, publicKey },
    };
    const intent = {
        pluginId, enabled: true, desiredVersion: null, offlineUiHosting: 'disabled', writableCollections: [],
        projectScope: { kind: 'only', projectKeys: ['project-a'] }, revision: '1',
    };
    const answer = { availabilityCursor: 1, hostingCapability: { enabled: false },
        intent, release: null, uiArtifacts: [], packageAssets: [] };
    const page = { availabilityCursor: 1, pluginIds: [pluginId], failedPluginIds: [],
        intentReads: [{ pluginId, response: answer }] };
    const siblingId = 'happier.agent.codex';
    const siblingAnswer = { ...answer, intent: null };
    let variant: 'current' | 'newer' | 'unknown-restriction' | 'duplicate' | 'bad-plugin' | 'bad-cursor' = 'current';
    const home = createServer((request, response) => {
        const responseBody = request.url === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']
            ? {
                ...page, pluginIds: [pluginId, siblingId], intentReads: [
                    ...(variant === 'bad-plugin' ? [{ pluginId: '!', response: answer }] : page.intentReads),
                    { pluginId: siblingId, response: siblingAnswer },
                ],
                ...(variant === 'duplicate' ? { failedPluginIds: [pluginId] } : {}),
                ...(variant === 'bad-cursor' ? { nextCursor: siblingId } : {}),
            } : answer;
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(responseBody, (key, value) => {
            if (variant === 'current' || !value || typeof value !== 'object' || Array.isArray(value)) return value;
            return { ...value, zzNewField: true,
                ...(key === 'projectScope' && variant === 'unknown-restriction' ? { kind: 'newer-restriction' } : {}) };
        }));
    });
    await new Promise<void>(resolve => home.listen(0, '127.0.0.1', resolve));
    try {
        const address = home.address();
        if (!address || typeof address === 'string') throw new Error('Expected a TCP test server');
        const serverUrl = 'http://127.0.0.1:' + address.port;
        const read = () => readCurrentAccountPluginIntent({ credentials, serverUrl, pluginId });
        const list = (failedPluginIds?: Set<string>) => readNamedAccountPluginIntentReads({
            credentials, serverUrl, pluginIds: [pluginId, siblingId], failedPluginIds,
        });
        for (const additive of [false, true]) {
            variant = additive ? 'newer' : 'current';
            await expect(read()).resolves.toEqual(answer);
            await expect(list()).resolves.toEqual(new Map([[pluginId, answer], [siblingId, siblingAnswer]]));
        }
        variant = 'unknown-restriction';
        await expect(read()).rejects.toMatchObject({ issues: expect.arrayContaining([
            expect.objectContaining({ path: ['intent', 'projectScope', 'kind'] }),
        ]) });
        const failedPluginIds = new Set<string>();
        await expect(list(failedPluginIds)).resolves.toEqual(new Map([[siblingId, siblingAnswer]]));
        expect([...failedPluginIds]).toEqual([pluginId]);
        await expect(list()).rejects.toThrow('plugin_account_execution_unavailable');
        for (const invalidPage of ['duplicate', 'bad-plugin', 'bad-cursor'] as const) {
            variant = invalidPage;
            await expect(list(new Set())).rejects.toThrow();
        }
    } finally {
        await new Promise<void>(resolve => {
            home.close(() => resolve());
            home.closeAllConnections();
        });
    }
});
