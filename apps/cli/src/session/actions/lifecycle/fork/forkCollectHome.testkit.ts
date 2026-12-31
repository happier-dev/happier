import { createServer } from 'node:http';

import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';

function accountCredentials(accountId: string) {
    return { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.fixture`, encryption: null };
}

export const sourceAccountCollect = { afterMinutes: 11 };
export const startingAccountCollect = { afterMinutes: 7 };

export async function withStartingAccountHome<T>(
    run: (credentials: ReturnType<typeof accountCredentials>) => Promise<T>,
): Promise<T> {
    const installed = accountCredentials('installed-source-account');
    const requester = accountCredentials('starting-account');
    const server = createServer((request, response) => {
        let body: object;
        if (request.method === 'GET' && request.url === '/v2/account/settings' && request.headers.authorization === `Bearer ${requester.token}`) {
            body = { version: 1, content: { t: 'plain', v: { sessionMessageCollect: startingAccountCollect } } };
        } else if (request.method === 'GET' && request.url === '/v1/account/encryption/currentness' && request.headers.authorization === `Bearer ${requester.token}`) {
            body = { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
        } else if (request.method === 'POST' && request.url === '/v2/sessions/lookup-by-tags') {
            body = { sessions: [] };
        } else {
            response.writeHead(404).end();
            return;
        }
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
        const address = server.address();
        if (address === null || typeof address === 'string') throw new Error('Expected a loopback listener');
        return await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, async () => {
            const rawSettings = { sessionMessageCollect: sourceAccountCollect };
            setActiveAccountSettingsSnapshot({
                source: 'network', scopeKey: resolveAccountSettingsScopeKey(installed),
                settings: accountSettingsParse(rawSettings), rawSettings,
                settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
            });
            return await run(requester);
        });
    } finally {
        resetActiveAccountSettingsSnapshotForTests();
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
}
