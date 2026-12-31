import { randomBytes, randomUUID } from 'node:crypto';

import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createBrokerEntrySealContextV1, type BrokerEntryHeaderV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { expect, it, vi } from 'vitest';

import { activateHomeCloudAgent } from '@/app/session/cloud/homeCloudAgentCatalog';
import { readHostedBrokerContributions } from '@/app/plugins/readHostedBrokerContributions';

import { bindPrivateBrokerCloudInvocation } from './openPrivateBrokerCloudRuntime';
import { createBrokerTestDatabase } from './privateBroker.testFixture';
import { createBrokerEntryRenewal } from './privateBrokerEntryRenewal';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { connectPrivateBrokerStore } from './privateBrokerStore';

it('masks each Cloud Session response and log when two invocations overlap during credential renewal', async () => {
    const database = await createBrokerTestDatabase();
    const lifetime = new AbortController();
    try {
        const store = await connectPrivateBrokerStore(database.url);
        try {
            const agent = await activateHomeCloudAgent(
                { pluginId: 'happier.agent.cursor', localId: 'cursor' }, lifetime.signal,
                error => { throw error; },
            );
            if (!agent) throw new Error('Expected the Cloud Agent to activate');
            try {
                const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
                const key = { keyId: 'fixture-wrapping-key', publicKey, privateKey };
                const accountId = 'fixture-owner';
                const scope = {
                    v: 1, brokerId: 'fixture-broker', homeId: 'fixture-home', accountId,
                    entryId: randomUUID(), entryVersion: 1, destination: null, settings: {},
                    ownerSigningPublicKey: 'fixture-signing-key', authenticationModeId: 'subscription',
                    ref: { service: agent.credentialService, accountId: 'fixture-account' },
                } satisfies BrokerEntryHeaderV1;
                const expires = 'fixture-expired-private-material';
                let renewed = 'fixture-renewed-private-material';
                const envelope = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId),
                    { credentialValues: { accessToken: expires }, configurationValues: {} });
                const digest = randomUUID();
                expect(await store.enrollEntry(scope, envelope, digest)).toBe(true);
                const [row] = await store.readEntries([digest]);
                if (!row) throw new Error('Expected the enrolled credential');
                const refreshStarted = Promise.withResolvers<void>();
                const releaseRefresh = Promise.withResolvers<void>();
                const headerFor = (requestId: string) => 'fixture-private-header-for-' + requestId;
                const refresh = vi.fn<typeof agent.credential.refresh>(async context => {
                    refreshStarted.resolve();
                    await releaseRefresh.promise;
                    await context.stagedCredentials.set('accessToken', renewed);
                    return { status: 'connected' };
                });
                // A synthetic renewable vendor credential issues a distinct header to each invocation.
                const credential: typeof agent.credential = {
                    async materialize(_request, context) {
                        if (await context.credentials.get('accessToken') !== renewed) {
                            throw new PluginError({ code: 'reconnect_required', effectAttempted: false });
                        }
                        if (!context.requestId) throw new Error('Expected the invocation request ID');
                        return { kind: 'httpHeaders', headers: { authorization: headerFor(context.requestId) } };
                    },
                    refresh,
                };
                const http = createFetchPluginHttpRuntime(async () => { throw new Error('Unexpected HTTP request'); });
                const materialize = createBrokerEntryRenewal(store, { key }, http);
                const invocation = bindPrivateBrokerCloudInvocation({
                    agent: { ...agent, credential }, row, materialize, http, accountId,
                    signal: lifetime.signal, sessionId: 'fixture-session', operationId: 'fixture-operation',
                });
                const call = (requestId: string) => invocation.run(async () => {
                    const grant = await invocation.services.services.connectedAccounts.materialize(agent.cloudPurpose.purpose, {
                        kind: 'httpHeaders', origin: 'https://api.cursor.com', headerNames: ['authorization'],
                    });
                    if (grant.kind !== 'httpHeaders') throw new Error('Expected provider headers');
                    const issuedHeader = grant.headers.authorization;
                    const observation = { text: 'Vendor reply ' + renewed + ' ' + issuedHeader };
                    invocation.services.services.logger.warn(observation.text);
                    return {
                        response: invocation.services.protectProviderObservation(observation),
                        correctHeader: issuedHeader === headerFor(requestId),
                    };
                }, lifetime.signal, requestId);
                const stderr = vi.spyOn(process.stderr, 'write');
                const stdout = vi.spyOn(process.stdout, 'write');
                const first = call('first');
                try {
                    await Promise.race([refreshStarted.promise, first.then(() => {
                        throw new Error('The first invocation finished without renewing the credential');
                    })]);
                    const second = call('second');
                    releaseRefresh.resolve();
                    const [firstResult, secondResult] = await Promise.all([first, second]);
                    const output = [...stderr.mock.calls, ...stdout.mock.calls].map(([chunk]) => String(chunk)).join('');
                    expect(refresh).toHaveBeenCalledOnce();
                    for (const value of [expires, renewed, headerFor('first'), headerFor('second')]) {
                        expect(output.includes(value)).toBe(false);
                    }
                    const maskedReply = '{"text":"Vendor reply [REDACTED] [REDACTED]"}';
                    expect(JSON.stringify(firstResult.response) === maskedReply, 'first response masks credential material').toBe(true);
                    expect(JSON.stringify(secondResult.response) === maskedReply, 'second response masks credential material').toBe(true);
                    expect([firstResult.correctHeader, secondResult.correctHeader]).toEqual([true, true]);

                    renewed = 'fixture-renewed-again';
                    const third = await call('third');
                    expect(third.correctHeader).toBe(true);
                    expect(JSON.stringify(third.response)).toBe(maskedReply);
                    expect(refresh).toHaveBeenCalledTimes(2);
                } finally {
                    releaseRefresh.resolve();
                    await first.catch(() => undefined);
                    stdout.mockRestore();
                    stderr.mockRestore();
                }
            } finally {
                lifetime.abort();
                await agent.dispose();
            }
        } finally {
            await store.close();
        }
    } finally {
        await database.close();
    }
});

it('renews a saved Codex sign-in at the Broker and projects only the access lease for computers', async () => {
    const database = await createBrokerTestDatabase();
    const store = await connectPrivateBrokerStore(database.url);
    try {
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'fixture-wrapping-key', publicKey, privateKey };
        let refreshes = 0;
        const renewed = randomUUID();
        const renewable = randomUUID();
        const idToken = randomUUID();
        const http = createFetchPluginHttpRuntime(async (url, init) => {
            expect(new URL(String(url)).pathname).toBe('/oauth/token');
            const body = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init?.body);
            expect(new URLSearchParams(body).get('refresh_token') === renewable).toBe(true);
            refreshes++;
            return Response.json({ access_token: renewed, refresh_token: randomUUID(), expires_in: 3600 });
        });
        const scope = {
            v: 1, brokerId: 'fixture-broker', homeId: 'fixture-home', accountId: 'fixture-owner',
            entryId: randomUUID(), entryVersion: 1, destination: null, settings: {},
            ownerSigningPublicKey: 'fixture-signing-key', authenticationModeId: 'oauth',
            ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'fixture-account' },
        } satisfies BrokerEntryHeaderV1;
        const envelope = await sealBrokerEntrySecret(key, createBrokerEntrySealContextV1(scope, key.keyId), {
            credentialValues: { accessToken: randomUUID(), expiresAtMs: '1', idToken, refreshToken: renewable }, configurationValues: {},
        });
        const digest = randomUUID();
        expect(await store.enrollEntry(scope, envelope, digest)).toBe(true);
        const [row] = await store.readEntries([digest]);
        if (!row) throw new Error('Expected the enrolled credential');
        const contributions = readHostedBrokerContributions([]);
        const lifecycle = await contributions.readPersonalSessionCredential({ row, placement: 'rented',
            requester: { accountId: scope.accountId, requestId: 'run-start', authority: 'present_user' },
        });
        expect(lifecycle !== undefined, 'the Broker loads the installed plugin renewal declaration').toBe(true);
        if (!lifecycle) return;
        const materialize = createBrokerEntryRenewal(store, { key }, http);
        const first = await materialize(row, lifecycle, 'run-start', new AbortController().signal);
        expect(first.ok ? 'ok' : first.errorCode).toBe('ok');
        if (!first.ok) return;
        expect(first.grant.values.accessToken === renewed).toBe(true);
        expect(Object.hasOwn(first.grant.values, 'refreshToken')).toBe(false);
        const [saved] = await store.readEntries([digest]);
        if (!saved) throw new Error('Expected the settled credential');
        const next = await materialize(saved, lifecycle, 'own-start', new AbortController().signal);
        expect(next.ok && next.grant.values.accessToken === renewed).toBe(true);
        expect(refreshes).toBe(1);
    } finally {
        try { await store.close(); } finally { await database.close(); }
    }
});
