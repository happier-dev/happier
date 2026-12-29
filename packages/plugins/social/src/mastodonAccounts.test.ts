import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import {
    createConnectedAccountAttemptConfigurationStore, createConnectedAccountAttemptTransactionAdapters,
    createConnectedAccountAuthenticationAttemptOwner, createConnectedAccountConfigurationOwner,
    createConnectedAccountCredentialSettlement, generatePkceCodes, invokeConnectedAccountAuthenticationRuntime,
    type ConnectedAccountAttemptTransactionRecord, type ConnectedAccountAttemptTransactionStoreApi,
} from '@happier-dev/cli-common/connectedAccounts';
import { parseQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { parseOauthAuthorizationResponse } from '@happier-dev/protocol/connect/oauthAuthorizationResponse';
import { PluginConnectedAccountAuthenticationModeV2Schema } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import type { ConnectedAccountMutationContext } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { connectedAccounts, SOCIAL_GRANT_KEY } from './accounts.js';
import { publishFromAccount } from './accountPublications.js';
import { publishCompose } from './posting.js';

const origin = 'https://social.example.test';
const otherOrigin = 'https://other.example.test';
const service = { pluginId: 'happier.social', localId: 'mastodon' };
const runtime = connectedAccounts.mastodon.runtime;
const custody = { kind: 'managed', immutableGenerationId: 'fixture', installSource: 'archive' } as const;

async function fixture() {
    const vendor = { deny: false, rejectRegistration: false, oauthToken: 'oauth-token' };
    const providerIdsByToken = new Map([
        ['pasted-token', '42'], ['replacement-token', '42'], ['other-person-token', '43'],
    ]);
    const calls: { path: string; form: URLSearchParams; authorization?: string; body: string }[] = [];
    let challenge = '';
    let redirect = '';
    let scopes = '';
    const server = createServer(async (req, res) => {
        const url = new URL(req.url!, origin);
        const body = Buffer.concat(await Array.fromAsync(req)).toString();
        const form = new URLSearchParams(body);
        calls.push({ path: url.pathname, form, authorization: req.headers.authorization, body });
        const reply = (status: number, payload: unknown) =>
            res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
        const token = req.headers.authorization?.slice(7) ?? '';
        const providerId = providerIdsByToken.get(token) ?? (token === vendor.oauthToken ? '42' : undefined);
        switch (url.pathname) {
        case '/api/v1/apps':
            redirect = form.get('redirect_uris') ?? '';
            scopes = form.get('scopes') ?? '';
            return vendor.rejectRegistration ? reply(503, { error: 'private upstream response' })
                : reply(200, { client_id: 'fixture-app', client_secret: 'fixture-secret' });
        case '/oauth/authorize': {
            if (url.searchParams.get('redirect_uri') !== redirect || url.searchParams.get('scope') !== scopes
                || url.searchParams.get('client_id') !== 'fixture-app' || url.searchParams.get('code_challenge_method') !== 'S256'
                || url.searchParams.has('client_secret')) return reply(400, {});
            challenge = url.searchParams.get('code_challenge') ?? '';
            const callback = new URL(redirect);
            callback.searchParams.set('state', url.searchParams.get('state')!);
            callback.searchParams.set(vendor.deny ? 'error' : 'code', vendor.deny ? 'access_denied' : 'fixture-code');
            return res.writeHead(302, { location: callback.href }).end();
        }
        case '/oauth/token':
            return form.get('grant_type') === 'authorization_code' && form.get('code') === 'fixture-code'
                && form.get('client_id') === 'fixture-app' && form.get('client_secret') === 'fixture-secret'
                && form.get('redirect_uri') === redirect
                && createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') === challenge
                ? reply(200, { access_token: vendor.oauthToken, scope: scopes, token_type: 'Bearer' }) : reply(400, {});
        case '/api/v1/accounts/verify_credentials':
            return providerId
                ? reply(200, { id: providerId, acct: 'fixture', display_name: 'Fixture', url: 'https://' + req.headers.host + '/@fixture' }) : reply(401, {});
        case '/api/v2/instance':
            return reply(200, { configuration: { statuses: { max_characters: 720 } } });
        case '/api/v1/statuses':
            return providerId && req.method === 'POST'
                ? reply(200, { id: '101', url: origin + '/@fixture/101' }) : reply(401, {});
        case '/oauth/revoke':
            return form.get('client_id') === 'fixture-app' && form.get('client_secret') === 'fixture-secret'
                && form.get('token') === 'oauth-token' ? res.writeHead(200).end() : reply(401, {});
        default:
            return reply(404, {});
        }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const local = (url: string) => {
        const requestOrigin = new URL(url).origin;
        expect([origin, otherOrigin]).toContain(requestOrigin);
        return url.replace(requestOrigin, 'http://127.0.0.1:' + (server.address() as AddressInfo).port);
    };
    const http = { async request(request: HttpRequest, options?: { signal?: AbortSignal }) {
        const response = await fetch(local(request.url), {
            method: request.method, headers: { ...request.headers, host: new URL(request.url).host }, redirect: 'manual', signal: options?.signal,
            body: request.body && Uint8Array.from(request.body),
        });
        return { status: response.status, finalUrl: request.url, headers: Object.fromEntries(response.headers),
            body: new Uint8Array(await response.arrayBuffer()) };
    } };

    const records = new Map<string, ConnectedAccountAttemptTransactionRecord>();
    const transactions = createConnectedAccountAttemptTransactionAdapters({
        api: {
            async read({ attemptId }) { return records.get(attemptId) ?? null; },
            async create(input) {
                const record = { ...input, expiresAtMs: input.expiresAtMs ?? 60_000, revision: 1 };
                records.set(input.attemptId, record);
                return record;
            },
            async replace(input) {
                const current = records.get(input.attemptId);
                expect(current?.revision).toBe(input.expectedRevision);
                expect(input.scope?.intent).toBe(current?.scope?.intent);
                const record = { ...input, revision: input.expectedRevision + 1 };
                records.set(input.attemptId, record);
                return record;
            },
            async delete({ attemptId }) { records.delete(attemptId); },
            async listPending() { return []; },
        } satisfies ConnectedAccountAttemptTransactionStoreApi,
        now: () => 1000, randomBytes, generatePkceCodes: () => generatePkceCodes({
            randomBytes, sha256: bytes => createHash('sha256').update(bytes).digest(),
        }),
        seal: async payload => ({ t: 'plain', v: payload }),
        open: async entry => entry.content.t === 'plain' ? entry.content.v : null,
    });
    const attemptConfiguration = createConnectedAccountAttemptConfigurationStore({ createRevision: () => 'fixture-config', transactions });
    type Account = NonNullable<Awaited<ReturnType<Parameters<typeof createConnectedAccountAuthenticationAttemptOwner>[0]['accounts']['readExact']>>>;
    const accounts = new Map<string, Account>();
    const grants = new Map<string, Readonly<Record<string, string>>>();
    const configuration = createConnectedAccountConfigurationOwner({
        read: async target => {
            if (target.kind === 'attempt') return attemptConfiguration.read(target);
            if (target.kind !== 'account') return null;
            const savedOrigin = grants.get(target.account.accountId)?.origin;
            return savedOrigin ? { revision: 'fixture-config', values: { origin: savedOrigin }, secretRefs: {} } : null;
        },
        replace: async input => {
            if (input.target.kind !== 'attempt') throw new Error('Expected attempt configuration');
            return attemptConfiguration.replace({ ...input, target: input.target });
        },
        destroyAttempt: attemptConfiguration.destroy,
        secrets: { admit: async () => {}, has: async () => false, read: async () => null }, isRuntimeCurrent: () => true,
    });
    let grantRevision = 0;
    let beforeCredentialWrite: (() => void) | undefined;
    const settlement = createConnectedAccountCredentialSettlement({
        now: () => 1000, resolveAccountMode: async () => 'plain',
        seal: (_kind, _mode, payload) => ({ t: 'plain', v: payload }),
        open: (_kind, _mode, envelope) => envelope.t === 'plain' ? envelope.v : null,
        parseConfigurationContent: value => value,
        async mutateCredential(mutation) {
            expect(mutation.content.t).toBe('plain');
            if (mutation.content.t !== 'plain') throw new Error('Expected plaintext fixture credentials');
            const { values } = parseQualifiedConnectedAccountCredentialPlaintextV1({
                ref: mutation.ref, authenticationModeId: mutation.authenticationModeId, plaintext: mutation.content.v,
            });
            const id = mutation.ref.accountId;
            const onWrite = beforeCredentialWrite;
            beforeCredentialWrite = undefined;
            onWrite?.();
            if (mutation.expectedCredentialRevision !== (accounts.get(id)?.credentialRevision ?? null)) {
                throw new Error('revision_conflict');
            }
            const credentialRevision = 'csr_' + String(++grantRevision).padStart(22, '0');
            const configurationRevision = 'fixture-config';
            accounts.set(id, { account: mutation.ref, authenticationModeId: mutation.authenticationModeId,
                credentialRevision, configurationRevision, providerIdentity: mutation.metadata.providerIdentity });
            grants.set(id, values);
            return { success: true, credentialRevision, configurationRevision };
        },
        mutateCredentialHealth: async () => {}, readCredential: async () => null, readConfiguration: async () => null,
        readHttpStatus: () => null,
        readFailureCode: error => error instanceof Error && error.message === 'revision_conflict' ? error.message : null,
    });
    let count = 0;
    let failNextProfileRead = false;
    const owner = createConnectedAccountAuthenticationAttemptOwner({
        createAttemptId: () => 'fixture-attempt-' + (++count), createAccountId: () => 'fixture-account-' + count, now: () => 1000,
        attemptAddresses: transactions.address, oauth: transactions.oauth, deviceTransactions: transactions.device,
        configuration, readHomeWebappUrl: () => 'https://happier.example.test',
        accounts: {
            readExact: async ref => accounts.get(ref.accountId) ?? null,
            async listProfiles() {
                if (failNextProfileRead) {
                    failNextProfileRead = false;
                    throw new Error('Profile lookup unavailable');
                }
                return Array.from(accounts.values(), ({ account, ...profile }) =>
                    QualifiedConnectedAccountProfileV4Schema.parse({
                        ...profile, ref: account, revisionSemantics: 'revisioned', status: 'connected', configurationReady: true,
                    }));
            },
        },
        settlement,
        runtime: {
            admit: async ({ modeId }) => ({
                service, serviceName: 'Mastodon', occurrenceId: 'fixture', sourceCustody: custody,
                descriptor: PluginConnectedAccountAuthenticationModeV2Schema.parse(
                    connectedAccounts.mastodon.declaration.authentication.modes.find(mode => mode.id === modeId)),
            }),
            isCurrent: () => true,
            invoke: async ({ admission, context, operation, signal }) => invokeConnectedAccountAuthenticationRuntime({
                mode: runtime.authentication.modes[admission.descriptor.id]!, descriptor: admission.descriptor,
                context: { ...context, signal: signal ?? new AbortController().signal, services: { http } } as Parameters<
                    typeof invokeConnectedAccountAuthenticationRuntime>[0]['context'], operation,
                registerRawForRedaction: () => {}, invokeCallback: async work => work(),
            }),
        },
    });
    async function begin(modeId: string, instance = origin) {
        const required = await owner.beginConnect({ service, modeId });
        expect(required).toMatchObject({ status: 'configurationRequired', missingFieldIds: ['origin'] });
        if (required.status !== 'configurationRequired' || !required.attemptId) throw new Error('Expected instance field');
        const target = await owner.resolveConfigurationControlTarget({ attemptId: required.attemptId });
        expect(await configuration.replaceForControl({ ...target!, expectedRevision: null, values: { origin: instance }, secretValues: {} }))
            .toMatchObject({ status: 'committed' });
        const started = await owner.continueConnect({ attemptId: required.attemptId });
        return started.status === 'starting'
            ? owner.read({ attemptId: required.attemptId, waitForProviderStart: true }) : started;
    }
    async function authorize(pending: Awaited<ReturnType<typeof begin>>) {
        expect(pending.status).toBe('awaitingOAuth');
        if (pending.status !== 'awaitingOAuth' || !pending.authorizationUrl) throw new Error('Expected browser authorization');
        const response = await fetch(local(pending.authorizationUrl), { redirect: 'manual' });
        expect(response.status).toBe(302);
        const callbackUrl = response.headers.get('location')!;
        const returned = parseOauthAuthorizationResponse({ input: callbackUrl, redirectUri: pending.callbackUrl });
        if (returned.kind !== 'callback' || !returned.state) throw new Error('Expected OAuth callback');
        const values = { state: returned.state, callbackUrl: pending.callbackUrl };
        return owner.completeOAuth({ attemptId: pending.attemptId, completion: returned.error
            ? { ...values, denial: { error: returned.error } } : { ...values, code: returned.code! } });
    }
    async function paste(token: string, instance = origin) {
        const pending = await begin('token', instance);
        if (pending.status !== 'awaitingManual') throw new Error('Expected pasted token prompt');
        return owner.submitManual({ attemptId: pending.attemptId, fields: { token } });
    }
    function accountContext(result: Awaited<ReturnType<typeof authorize>>) {
        expect(result).toMatchObject({ status: 'connected' });
        if (result.status !== 'connected') throw new Error('Expected settled account');
        const { account } = result;
        const retained = grants.get(account.accountId);
        expect(retained).toBeDefined();
        const signal = new AbortController().signal;
        const context = {
            signal, services: { http },
            credentials: { get: async (key: string) => retained?.[key] ?? null },
        } as unknown as ConnectedAccountMutationContext;
        return { account, context };
    }
    async function publish({ account, context }: ReturnType<typeof accountContext>) {
        const receipts: unknown[] = [];
        const invocation = {
            signal: context.signal, invocationId: 'fixture-compose', invokedAtMs: 1000,
            services: {
                http,
                connectedAccounts: {
                    async materialize(_purpose: unknown, request: Parameters<typeof runtime.materialize>[0], options: { expectedAccount: unknown }) {
                        expect(options.expectedAccount).toEqual(account);
                        expect(request).toEqual({ kind: 'environment', keys: [SOCIAL_GRANT_KEY] });
                        return runtime.materialize(request, context);
                    },
                },
                storage: { account: { collection: () => ({ put: async (value: unknown) => { receipts.push(value); } }) } },
            },
        } as unknown as Parameters<typeof publishCompose>[1];
        const outcome = await publishCompose({ targets: [{ account, parts: [{ text: 'Local fixture post' }] }] }, invocation);
        const posted = { status: 'published', posts: [{ id: '101' }] };
        expect(outcome).toMatchObject({ targets: [{ account, outcome: posted }] });
        expect(receipts).toMatchObject([{ account, outcome: posted }]);
        expect(receipts).toHaveLength(1);
    }
    return { begin, authorize, paste, accountContext, publish, owner, vendor, records, grants, accounts, calls,
        beforeNextCredentialWrite: (callback: () => void) => { beforeCredentialWrite = callback; },
        refuseNextProfileRead: () => { failNextProfileRead = true; },
        close: async () => { await owner.dispose(); await new Promise<void>(resolve => server.close(() => resolve())); } };
}

it('records the Broker’s confirmed publication through the existing compose history owner', async () => {
    const account = { service: { pluginId: 'happier.social', localId: 'x' }, accountId: 'broker-x' };
    const published = { status: 'published', posts: [{ id: 'one', url: 'https://x.com/fixture/status/one' }] };
    const receipts: unknown[] = [];
    const operationIds: string[] = [];
    const context = {
        invocationId: 'same-approved-publication', invokedAtMs: 1000, signal: new AbortController().signal,
        services: {
            connectedAccounts: { getBinding: async () => ({ account, secretLocation: 'broker' }) },
            actions: {
                cloudSocialSchedule: {
                    async publish(request: { operationId: string; targets: unknown }) {
                        expect(request.targets).toEqual([{ account, parts: [{ text: 'Broker text' }] }]);
                        operationIds.push(request.operationId);
                        return { operationId: request.operationId, targets: [{ entryDigest: 'broker-x-entry',
                            reviewedPartsDigest: 'broker-x-text', outcome: { ...published, publishedAt: 1000 } }] };
                    },
                },
                async execute() { throw new Error('Broker credential reached the local provider'); },
            },
            storage: { account: { collection: () => ({ put: async (value: unknown) => { receipts.push(value); } }) } },
        },
    } as unknown as Parameters<typeof publishFromAccount>[1];
    const request = { targets: [{ account, parts: [{ text: 'Broker text' }] }] };
    expect(await publishFromAccount(request, context)).toMatchObject({ targets: [{ account, outcome: published }] });
    expect(await publishFromAccount(request, context)).toMatchObject({ targets: [{ account, outcome: published }] });
    expect(operationIds).toEqual([expect.any(String), operationIds[0]]);
    expect(receipts).toMatchObject([{ account, outcome: published }, { account, outcome: published }]);
});

it('registers on the typed Mastodon instance, settles browser authorization and publishes once', async () => {
    const f = await fixture();
    try {
        expect(connectedAccounts.mastodon.declaration.authentication.defaultModeId).toBe('oauth');
        const result = await f.authorize(await f.begin('oauth'));
        const settled = f.accountContext(result);
        await f.publish(settled);
        const { context } = settled;
        await expect(runtime.refresh(context)).resolves.toMatchObject({ status: 'connected' });
        await expect(runtime.revoke(context)).resolves.toMatchObject({ status: 'remoteRevoked' });
        expect(f.calls.map(call => call.path)).toEqual([
            '/api/v1/apps', '/oauth/authorize', '/oauth/token',
            '/api/v1/accounts/verify_credentials', '/api/v2/instance', '/api/v1/statuses', '/oauth/revoke',
        ]);
        expect(f.calls[0]!.form.get('client_name')).toBe('Happier');
        expect(f.calls[0]!.form.get('scopes')?.split(' ').sort()).toEqual(['read:accounts', 'read:statuses', 'write:media', 'write:statuses']);
        expect(f.calls[5]).toMatchObject({ authorization: 'Bearer oauth-token', body: JSON.stringify({ status: 'Local fixture post' }) });
        expect(f.records.size).toBe(0);
    } finally { await f.close(); }
});

it('discards denied Mastodon consent and a failed registration and allows a second attempt', async () => {
    const f = await fixture();
    try {
        f.vendor.deny = true;
        await expect(f.authorize(await f.begin('oauth'))).resolves.toMatchObject({
            status: 'rejected', code: 'connected_account_oauth_denied', diagnostic: { denial: { error: 'access_denied' } },
        });
        expect(f.grants.size).toBe(0);
        expect(f.records.size).toBe(0);
        expect(f.calls.some(call => call.path === '/oauth/token')).toBe(false);
        f.vendor.deny = false;
        f.vendor.rejectRegistration = true;
        const failure = await f.begin('oauth');
        expect(failure).toMatchObject({
            status: 'unavailable', diagnostic: { code: 'mastodon_oauth_registration_failed', message: expect.stringContaining('register') },
        });
        expect(f.grants.size).toBe(0);
        expect(f.records.size).toBe(0);
        f.vendor.rejectRegistration = false;
        await expect(f.authorize(await f.begin('oauth'))).resolves.toMatchObject({ status: 'connected' });
    } finally { await f.close(); }
});

it('still connects and publishes with a pasted token', async () => {
    const f = await fixture();
    try {
        const manual = await f.begin('token');
        if (manual.status !== 'awaitingManual') throw new Error('Expected pasted token fallback');
        const result = await f.owner.submitManual({ attemptId: manual.attemptId, fields: { token: 'pasted-token' } });
        const settled = f.accountContext(result);
        await f.publish(settled);
        const { context } = settled;
        await expect(runtime.revoke(context)).resolves.toMatchObject({ status: 'remoteUnsupported' });
        expect(f.calls.map(call => call.path)).toEqual([
            '/api/v1/accounts/verify_credentials', '/api/v2/instance', '/api/v1/statuses',
        ]);
        expect(f.calls.at(-1)?.authorization).toBe('Bearer pasted-token');
    } finally { await f.close(); }
});

it.each(['token', 'oauth'] as const)('uses the new %s credential to publish from the same Mastodon destination', async mode => {
    const f = await fixture();
    try {
        const first = mode === 'oauth' ? await f.authorize(await f.begin('oauth')) : await f.paste('pasted-token');
        const { account } = f.accountContext(first);
        const initialRevision = f.accounts.get(account.accountId)?.credentialRevision;

        f.vendor.oauthToken = 'new-oauth-token';
        const second = mode === 'oauth' ? await f.authorize(await f.begin('oauth')) : await f.paste('replacement-token');
        expect(second).toMatchObject({ status: 'connected', account });
        expect([...f.accounts.keys()]).toEqual([account.accountId]);

        await f.publish(f.accountContext(first));
        expect(f.calls.filter(call => call.path === '/api/v1/statuses').map(call => call.authorization))
            .toEqual([mode === 'oauth' ? 'Bearer new-oauth-token' : 'Bearer replacement-token']);
        expect(f.accounts.get(account.accountId)?.credentialRevision).not.toBe(initialRevision);
    } finally { await f.close(); }
});

it('reports a lost credential revision race without adding a Mastodon destination', async () => {
    const f = await fixture();
    try {
        const first = await f.paste('pasted-token');
        const { account } = f.accountContext(first);
        const credentialRevision = 'csr_9999999999999999999999';
        f.beforeNextCredentialWrite(() => {
            const saved = f.accounts.get(account.accountId)!;
            f.accounts.set(account.accountId, { ...saved, credentialRevision });
        });

        await expect(f.paste('replacement-token')).resolves.toMatchObject({
            status: 'conflict', code: 'connected_account_settlement_conflict',
        });
        expect([...f.accounts.keys()]).toEqual([account.accountId]);
        expect(f.accounts.get(account.accountId)?.credentialRevision).toBe(credentialRevision);
        await f.publish(f.accountContext(first));
        expect(f.calls.at(-1)?.authorization).toBe('Bearer pasted-token');
    } finally { await f.close(); }
});

it('cleans up an OAuth sign-in when the profile lookup fails and lets a fresh sign-in replace the grant', async () => {
    const f = await fixture();
    try {
        const first = await f.authorize(await f.begin('oauth'));
        const { account } = f.accountContext(first);
        const initialRevision = f.accounts.get(account.accountId)?.credentialRevision;

        f.vendor.oauthToken = 'new-oauth-token';
        f.refuseNextProfileRead();
        await expect(f.authorize(await f.begin('oauth'))).resolves.toMatchObject({
            status: 'unavailable', code: 'connected_account_attempt_internal_unavailable',
        });
        expect(f.records.size).toBe(0);
        expect([...f.accounts.keys()]).toEqual([account.accountId]);
        expect(f.accounts.get(account.accountId)?.credentialRevision).toBe(initialRevision);

        await expect(f.authorize(await f.begin('oauth'))).resolves.toMatchObject({ status: 'connected', account });
        expect([...f.accounts.keys()]).toEqual([account.accountId]);
        await f.publish(f.accountContext(first));
        expect(f.calls.at(-1)?.authorization).toBe('Bearer new-oauth-token');
    } finally { await f.close(); }
});

it('keeps another instance and another provider account on the same instance separate', async () => {
    const f = await fixture();
    try {
        const first = f.accountContext(await f.paste('pasted-token'));
        const instance = f.accountContext(await f.paste('pasted-token', otherOrigin));
        const person = f.accountContext(await f.paste('other-person-token'));
        expect(new Set([first.account.accountId, instance.account.accountId, person.account.accountId]).size).toBe(3);
        expect([...f.accounts.values()].map(account => account.providerIdentity)).toEqual([
            { accountId: '42', organizationId: origin },
            { accountId: '42', organizationId: otherOrigin },
            { accountId: '43', organizationId: origin },
        ]);
    } finally { await f.close(); }
});

it('settles matching Mastodon local IDs on two instances and preserves the legacy account on reconnect', async () => {
    const f = await fixture();
    try {
        // A saved token connection from before instance-qualified provider identity.
        const legacyRef = { service, accountId: '42' };
        f.accounts.set(legacyRef.accountId, { account: legacyRef, authenticationModeId: 'token',
            credentialRevision: 'csr_0000000000000000000000', configurationRevision: 'fixture-config', providerIdentity: { accountId: '42' } });
        f.grants.set(legacyRef.accountId, { token: 'pasted-token', origin, providerId: '42', handle: 'fixture',
            displayName: 'Fixture', profileUrl: origin + '/@fixture' });

        const connect = async (instance: string) => {
            const started = await f.begin('token', instance);
            if (started.status !== 'awaitingManual') throw new Error('Expected token prompt');
            const result = await f.owner.submitManual({ attemptId: started.attemptId, fields: { token: 'pasted-token' } });
            expect(result.status, 'A different instance must not collide with the saved local number').toBe('connected');
            return f.accountContext(result);
        };
        const other = await connect(otherOrigin);
        const first = await connect(origin);
        expect(new Set([legacyRef.accountId, other.account.accountId, first.account.accountId]).size).toBe(3);
        await expect(runtime.status(other.context)).resolves.toMatchObject({
            status: 'connected', providerIdentity: { accountId: '42', organizationId: otherOrigin },
        });

        const pending = await f.owner.beginReconnect({ account: legacyRef });
        if (pending.status !== 'awaitingManual') throw new Error('Expected reconnect token prompt: ' + pending.status);
        const reconnected = f.accountContext(await f.owner.submitManual({
            attemptId: pending.attemptId, fields: { token: 'replacement-token' },
        }));
        expect(reconnected.account).toEqual(legacyRef);
        expect(f.accounts.get(legacyRef.accountId)?.providerIdentity).toEqual({ accountId: '42', organizationId: origin });
        expect(f.grants.get(other.account.accountId)?.token).toBe('pasted-token');
        await f.publish(reconnected);
        expect(f.calls.at(-1)?.authorization).toBe('Bearer replacement-token');
    } finally { await f.close(); }
});
