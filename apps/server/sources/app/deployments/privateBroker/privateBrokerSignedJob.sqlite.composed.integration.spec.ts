import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
    BROKER_PERMISSIONS_PATH_V1, BrokerPersonJobSealedAnswerV1Schema, computeBrokerPermissionDelegateDigestV1,
    createBrokerPermissionDelegateContextV1, createBrokerPermissionSigningInputV1,
} from '@happier-dev/protocol/broker/brokerPermissionV1';

import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/actionInputApprovalDigestV1';
import { ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS } from '@happier-dev/protocol/auth/accountDirectory';
import { BrokerConnectedAccountCredentialV1Schema, createBrokerPermissionListSealContextV1, createBrokerPermissionListSigningInputV1, createBrokerPressSealContextV1, deriveBrokerApiKeySigningPublicKeyV1, readBrokerEntryHeaderV1, signBrokerApiKeyPressV1, BROKER_ENTRIES_PATH_V1, BROKER_JOBS_PATH_V1, BROKER_WITHDRAW_ENTRY_PATH_V1, HOME_BROKER_ENTRIES_PATH_V1, HOME_BROKER_JOBS_PATH_V1, HOME_BROKER_WITHDRAW_ENTRY_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { HOME_BROKER_PERMISSIONS_PATH_V1, HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { BrokerOAuthSealedCompletionAnswerV1Schema, BrokerOAuthSealedStartAnswerV1Schema } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import { registerHomeBrokerRoutes } from '@/app/api/routes/deployments/registerHomeBrokerRoutes';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db, initDbSqlite, shutdownDbClient } from '@/storage/db';
import { renderPrismaCompatibleSqliteDatabaseUrl } from '@happier-dev/cli-common/firstPartyRuntime/server';
import { createAccountTokenForTests, createLightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { createDesktopSecureStorageBoundary } from '../../../../../ui/sources/dev/testkit/mocks/desktopSecureStorage';
import { createAccountTokenForTests as createAppTokenFixture } from '../../../../../ui/sources/dev/testkit/fixtures/accountToken';
import {
    prepareInstalledBrokerEntry, prepareInstalledBrokerOAuthEntry, prepareInstalledBrokerPress, prepareInstalledBrokerWithdrawal, prepareInstalledScopedBrokerPress, signInstalledPrivateBrokerProof, verifyInstalledBrokerWithdrawalReceipt, withInstalledBrokerJobSigningSeed,
    type SelectedBrokerEntry,
} from '../../../../../ui/sources/sync/ops/actions/actionAccountAutomationArming';

import { prepareInstalledBrokerPermission, prepareInstalledBrokerPersonPress, prepareInstalledSealedResultBrokerPress, signInstalledBrokerPermissionWithdrawal } from '../../../../../ui/sources/sync/ops/actions/actionBrokerSchedulePermission';

import type { BrokerEntryRow } from './privateBrokerStore';
import { createPrivateDeploymentBroker } from './privateDeploymentBroker';
import { createBrokerTestDatabase, signBrokerSignerChange } from './privateBroker.testFixture';
import { sealBrokerEntrySecret } from './privateBrokerEntrySecret';
import { defineBrokerHostedOperation } from './privateBrokerJobs';
import { readPrivateDeploymentBrokerOrigin } from './submitPrivateBrokerOperation';

const configuredProofLifetimeMs = 55_000;
const brokerCallbackUrl = 'https://oauth-broker.example.test/v1/broker/oauth/callback';
const appCallbackUrl = 'https://app.example.test/oauth/connected-account/callback';
const postThroughAppReturn = async (
    attempt: NonNullable<Awaited<ReturnType<typeof prepareInstalledBrokerOAuthEntry>>>,
    enroll: (payload: object) => PromiseLike<{ statusCode: number; json(): unknown }>,
    callback: (url: string) => PromiseLike<{ statusCode: number; headers: Record<string, unknown> }>,
    code?: string,
) => {
    try {
        const started = await enroll(attempt.enrollment);
        expect(started.statusCode).toBe(201);
        const link = attempt.openUrl(started.json());
        if (!link) throw new Error('Expected to open the Broker start answer');
        const authorize = new URL(link);
        const url = new URL(brokerCallbackUrl);
        url.searchParams.set('state', authorize.searchParams.get('state')!);
        url.searchParams.set('code', code ?? authorize.searchParams.get('client_id')!);
        const returned = await callback(url.pathname + url.search);
        expect(returned.statusCode).toBe(303);
        const activation = attempt.prepareActivation(String(returned.headers.location));
        if (!activation) throw new Error('Expected to read the Broker browser return');
        const completed = await enroll(activation);
        expect(completed.statusCode).toBe(201);
        expect(attempt.readCompletion(completed.json())).not.toBeNull();
    } finally {
        attempt.close();
    }
};
const resolveProviderAddresses = async (hostname: string) => hostname === 'private-dns.example.test' ? ['10.0.0.2'] : ['1.1.1.1'];
const bytes = (value: unknown) => new TextEncoder().encode(createCanonicalJsonSigningInput(value));

describe('signed Broker jobs', () => {
    it('requires new signed Search Console consent after reconnecting as another Google identity', async () => {
        const submitToken = randomBytes(32).toString('base64url');
        const origin = 'https://gsc-broker-internal.example.test';
        const home = await createLightSqliteHarness({ initAuth: true, tempDirPrefix: 'broker-gsc-entry-', env: {
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: origin,
            HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
        } });
        const brokerDb = await createBrokerTestDatabase();
        const homeApi = createAuthenticatedTestApp({ authentication: 'real' });
        let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
        let restoreRelay: (() => void) | undefined;
        try {
            const homeId = await readCurrentServerIdentityId();
            if (!homeId) throw new Error('Expected the Home identity');
            const accountSecret = randomBytes(32);
            const signingPublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(accountSecret));
            const { id: accountId } = await db.account.create({ data: {
                encryptionMode: 'e2ee', pqSigningPublicKey: Buffer.from(signingPublicKey),
            } });
            const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
            const brokerId = 'search-console-broker';
            const keyId = 'search-console-key';
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            const { GSC_OAUTH_AUTHORIZE_URL, GSC_OAUTH_SCOPE, SEO_ACTION_IDS, SEO_PLUGIN_ID, gscServiceRef, seoActionId } = await import('@happier-dev/plugins-seo/identity');
            const providerRequests: URL[] = [];
            const property = 'sc-domain:fixture.test';
            const connectedAccountId = 'connected-search-console';
            const queries: unknown[] = [];
            const queryCredentials: string[] = [];
            const running = await createPrivateDeploymentBroker({
                databaseUrl: brokerDb.url, brokerId, key: { keyId, publicKey, privateKey },
                proofLifetimeMs: configuredProofLifetimeMs, submissionTokens: [{ homeId, token: submitToken }],
                oauthCallbackUrl: brokerCallbackUrl, oauthAppCallbackUrl: appCallbackUrl,
                operatorApps: { [SEO_PLUGIN_ID]: { clientId: 'fixture-google-client', clientSecret: 'fixture-google-client-secret' } },
                resolveProviderAddresses,
                fetchProvider: async (target, init) => {
                    const url = new URL(String(target));
                    providerRequests.push(url);
                    const body = await new Response(init?.body).text();
                    if (url.href === 'https://oauth2.googleapis.com/token') {
                        const form = new URLSearchParams(body);
                        expect(form.get('client_secret')).toBe('fixture-google-client-secret');
                        const otherGoogle = form.get('code') === 'other-google-login'
                            || form.get('refresh_token') === 'fixture-gsc-other-refresh';
                        const login = otherGoogle ? 'other' : 'original';
                        return Response.json({ access_token: 'fixture-gsc-' + login + '-access', refresh_token: 'fixture-gsc-' + login + '-refresh',
                            expires_in: 3600, token_type: 'Bearer', scope: GSC_OAUTH_SCOPE });
                    }
                    expect(url.href).toBe(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`);
                    queryCredentials.push(new Headers(init?.headers).get('authorization') ?? '');
                    queries.push(JSON.parse(body));
                    return Response.json({ rows: [] });
                },
            });
            broker = running;
            const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
                const url = new URL(String(target));
                expect(url.origin).toBe(origin);
                const result = await running.app.inject({ method: 'POST', url: url.pathname,
                    headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
                return new Response(result.body, { status: result.statusCode });
            });
            restoreRelay = () => relay.mockRestore();
            registerHomeBrokerRoutes(homeApi);
            const authority = { homeId, accountId, encryptionMode: 'e2ee' as const, isCurrent: () => true,
                credentials: { token, secret: encodeBase64(accountSecret, 'base64url') } };
            const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
            const connectGoogle = async (replaces?: string, code?: string) => {
                const entry = await prepareInstalledBrokerOAuthEntry(authority, {
                    brokerId, callbackUrl: brokerCallbackUrl, appCallbackUrl, authorizeOrigin: new URL(GSC_OAUTH_AUTHORIZE_URL).origin,
                    wrappingKey,
                    entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'oauth', destination: null,
                        ref: { service: gscServiceRef, accountId: connectedAccountId }, settings: {}, ...(replaces ? { replaces } : {}) },
                    configurationValues: {},
                });
                if (!entry) throw new Error('Expected the App to prepare the Search Console entry');
                await postThroughAppReturn(entry, async payload => {
                    const answer = await homeApi.inject({ method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1,
                        headers: { authorization: `Bearer ${token}` }, payload });
                    expect(answer.body).not.toContain('fixture-gsc-');
                    expect(answer.body).not.toContain('accounts.google.com');
                    return answer;
                }, url => running.app.inject({ method: 'GET', url }), code);
                return entry;
            };
            const original = await connectGoogle();
            expect(providerRequests).toHaveLength(1);

            const input = { property, accountId: connectedAccountId };
            const actionId = seoActionId(SEO_ACTION_IDS.gscSync);
            const startsAt = Date.now() + 10_000;
            const everyMs = 86_400_000;
            const subject = { kind: 'schedule', automationId: 'gsc-cloud-daily-workflow', triggerId: AutomationTriggerIdSchema.parse(randomUUID()), triggerRevision: 1,
                schedule: { kind: 'interval', scheduleExpr: null, timezone: null, everyMs } } as const;
            const permission = await prepareInstalledBrokerPermission(authority, {
                brokerId, wrappingKey, entries: [original], actionId, input, startsAt, endsAt: startsAt + everyMs * 3, subject,
            });
            if (!permission) throw new Error('Expected the App to sign Search Console consent');
            const fromHome = (url: string, payload: object) =>
                homeApi.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });
            const allowed = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, permission.enrollment);
            expect(allowed.statusCode, allowed.body).toBe(201);
            expect(allowed.json()).toMatchObject(permission.ref);

            const clock = vi.spyOn(Date, 'now').mockReturnValue(startsAt);
            try {
                const job = {
                    occurrence: { v: 1, brokerId, homeId, kind: 'schedule', permission: permission.ref,
                        ownerAccountId: accountId, actionId, scheduledFor: startsAt },
                    input,
                    runtime: { latestFinalDate: '2025-01-01', deployDays: [], coveredDeployPageStarts: [] },
                };
                const run = (payload: object) => fromHome(HOME_BROKER_JOBS_PATH_V1, payload);
                const forgeries = [
                    { ...job, input: { ...input, property: 'sc-domain:other.test' } },
                    { ...job, input: { ...input, accountId: 'other-connected-account' } },
                    { ...job, runtime: { ...job.runtime, property: 'sc-domain:other.test' } },
                    { ...job, occurrence: { ...job.occurrence, scheduledFor: startsAt - 1 } },
                ];
                for (const forged of forgeries) expect((await run(forged)).statusCode).toBe(403);
                expect(providerRequests).toHaveLength(1);

                const first = await run(job);
                expect(first.statusCode, first.body).toBe(200);
                expect(first.body).not.toContain('fixture-gsc-');
                expect(first.json()).toMatchObject({ ok: true, result: { daily: [], latestFinalDate: '2025-01-01' } });
                expect(queries).toEqual(expect.arrayContaining([
                    expect.objectContaining({ dimensions: ['date'], startDate: '2025-01-02' }),
                    expect.objectContaining({ dimensions: ['query', 'page'] }),
                ]));

                const firstReadCount = queries.length;
                expect((await run(job)).json()).toEqual(first.json());
                expect(queries).toHaveLength(firstReadCount);

                clock.mockReturnValue(startsAt + everyMs);
                const second = await run({ ...job, occurrence: { ...job.occurrence, scheduledFor: startsAt + everyMs },
                    runtime: { ...job.runtime, latestFinalDate: '2025-01-02' } });
                expect(second.statusCode, second.body).toBe(200);
                expect(second.json()).toMatchObject({ ok: true, result: { daily: [], latestFinalDate: '2025-01-02' } });
                expect(queries).toContainEqual(expect.objectContaining({ dimensions: ['date'], startDate: '2025-01-03' }));
                expect(new Set(queryCredentials)).toEqual(new Set(['Bearer fixture-gsc-original-access']));

                const other = await connectGoogle(original.entryDigest, 'other-google-login');
                const beforeRefusal = queries.length;
                const refusedAt = startsAt + 2 * everyMs;
                clock.mockReturnValue(refusedAt);
                const refused = await run({ ...job, occurrence: { ...job.occurrence, scheduledFor: refusedAt } });
                expect.soft(refused.statusCode, refused.body).toBe(403);
                expect.soft(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_replaced' });
                expect(queries).toHaveLength(beforeRefusal);
                expect((await run(job)).json()).toEqual(first.json());
                expect(queries).toHaveLength(beforeRefusal);

                const nextDue = startsAt + 3 * everyMs;
                const renewed = await prepareInstalledBrokerPermission(authority, {
                    brokerId, wrappingKey, entries: [other], actionId, input, startsAt: nextDue, endsAt: nextDue + everyMs,
                    subject: { ...subject, triggerRevision: 2 }, replaces: permission.ref, withdrawsPredecessor: true,
                });
                if (!renewed) throw new Error('Expected the App to sign renewed Search Console consent');
                const accepted = await fromHome(HOME_BROKER_PERMISSIONS_PATH_V1, renewed.enrollment);
                expect(accepted.statusCode, accepted.body).toBe(201);
                if (!permission.withdrawalSeed) throw new Error('Expected the former consent withdrawal key');
                const withdrawal = await signInstalledBrokerPermissionWithdrawal({ v: 1, brokerId, homeId, ownerAccountId: accountId,
                    ...permission.ref }, permission.withdrawalSeed);
                if (!withdrawal) throw new Error('Expected the App to sign withdrawal of the former Search Console consent');
                expect((await fromHome(HOME_BROKER_WITHDRAW_PERMISSION_PATH_V1, withdrawal)).statusCode).toBe(200);

                clock.mockReturnValue(nextDue);
                const next = await run({ ...job, occurrence: { ...job.occurrence, permission: renewed.ref, scheduledFor: nextDue } });
                expect(next.statusCode, next.body).toBe(200);
                expect(next.json()).toMatchObject({ ok: true, result: { daily: [] } });
                expect(queryCredentials.length).toBeGreaterThan(beforeRefusal);
                expect(new Set(queryCredentials.slice(beforeRefusal))).toEqual(new Set(['Bearer fixture-gsc-other-access']));
            } finally {
                clock.mockRestore();
            }
        } finally {
            restoreRelay?.();
            await homeApi.close();
            await broker?.close();
            await brokerDb.close();
            await home.close();
        }
    });

    it.each(['e2ee', 'plain'] as const)('connects, renews, publishes, replays and withdraws with an installed signer (%s)', async encryptionMode => {
        const homeDb = await createLightSqliteHarness({ tempDirPrefix: 'broker-installed-signer-' });
        const brokerDb = await createBrokerTestDatabase();
        const { Platform } = await import('../../../../../ui/sources/dev/reactNativeStub');
        const platformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');
        if (encryptionMode === 'plain') {
            Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
            vi.stubGlobal('location', new URL('http://tauri.localhost/'));
            vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        }
        try {
            const homeId = 'oauth-home';
            const accountId = 'oauth-account';
            const brokerId = 'oauth-broker';
            const callbackUrl = brokerCallbackUrl;
            const token = randomBytes(32).toString('base64url');
            const keyId = 'oauth-key';
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            const authority = { homeId, accountId, encryptionMode, isCurrent: () => true,
                credentials: { token: createAppTokenFixture(accountId, { currentAccount: true }),
                    ...(encryptionMode === 'e2ee' ? { secret: encodeBase64(randomBytes(32), 'base64url') } : {}) } };
            const providerRequests: { url: string; body: string }[] = [];
            const oldKey = { keyId, publicKey, privateKey };
            const nextRecipient = await createXWingDraft11Recipient(randomBytes(32));
            const rotatedKey = { keyId: 'rotated-oauth-key', publicKey: nextRecipient.publicKey, privateKey: nextRecipient.secretKey };
            const startBroker = (key = oldKey, previousKeys = [oldKey], databaseUrl = brokerDb.url, restoredAt?: number) => createPrivateDeploymentBroker({
                databaseUrl, brokerId, proofLifetimeMs: configuredProofLifetimeMs, key, previousKeys, restoredAt,
                submissionTokens: [{ homeId, token }], oauthCallbackUrl: callbackUrl, oauthAppCallbackUrl: appCallbackUrl,
                resolveProviderAddresses,
                fetchProvider: async (target, init) => {
                    const url = String(target);
                    providerRequests.push({ url, body: init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init?.body ?? '') });
                    if (url.endsWith('/oauth2/token')) {
                        const form = new URLSearchParams(providerRequests.at(-1)?.body);
                        return Response.json(form.get('grant_type') === 'refresh_token'
                            ? { access_token: 'renewed-token', refresh_token: 'rotated-refresh-token', expires_in: 3600 }
                            : { access_token: 'fixture-oauth-access-token', refresh_token: 'fixture-oauth-refresh-token', expires_in: 0.000001 });
                    }
                    if (url.endsWith('/2/tweets')) {
                        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer renewed-token');
                        return Response.json({ data: { id: 'published-after-renewal' } }, { status: 201 });
                    }
                    if (url.endsWith('/users/me')) return Response.json({
                        data: { id: 'fixture-oauth-user', username: 'broker-test', name: 'Broker Test' },
                    });
                    throw new Error('Unexpected provider request');
                },
            });
            let broker = await startBroker(oldKey, []);
            const homeApi = createAuthenticatedTestApp();
            const origin = 'https://oauth-broker-internal.example.test';
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', token);
            const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
                const url = new URL(String(target));
                expect(url.origin).toBe(origin);
                const result = await broker.app.inject({ method: 'POST', url: url.pathname,
                    headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
                return new Response(result.body, { status: result.statusCode });
            });
            try {
                registerHomeBrokerRoutes(homeApi);
                const prepare = () => prepareInstalledBrokerOAuthEntry(authority, {
                    brokerId, callbackUrl, appCallbackUrl, authorizeOrigin: 'https://x.com',
                    wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                    entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'oauth', destination: null,
                        ref: { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'oauth-connection' },
                        settings: { clientId: 'fixture-oauth-client' } },
                    configurationValues: { clientSecret: 'fixture-oauth-client-secret' },
                });
                const pending = await prepare();
                if (!pending) throw new Error('Expected App to prepare a pending entry');
                try {
                    const start = await homeApi.inject({ method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1,
                        headers: { 'x-test-user-id': accountId }, payload: pending.enrollment });
                    expect(start.statusCode).toBe(201);
                    expect(providerRequests).toHaveLength(0);
                    expect(start.json()).toMatchObject({ ok: true, status: 'awaitingOAuth', entryDigest: pending.entryDigest });
                    expect(start.body).not.toContain('x.com');
                    const sealedStart = BrokerOAuthSealedStartAnswerV1Schema.parse(start.json());
                    expect(await pending.openUrl({ ...sealedStart, sealedAnswer: 'invalid' })).toBeNull();
                    const link = await pending.openUrl(sealedStart);
                    if (!link) throw new Error('Expected App to authenticate the authorization link');
                    const authorize = new URL(link);
                    expect(authorize.searchParams.get('redirect_uri')).toBe(callbackUrl);
                    const state = authorize.searchParams.get('state');
                    if (!state) throw new Error('Expected App state in the authenticated authorization link');
                    expect(start.body).not.toContain(state);
                    const callback = new URL(callbackUrl);
                    callback.searchParams.set('state', state);
                    callback.searchParams.set('code', 'fixture-code');
                    await broker.close();
                    broker = await startBroker(rotatedKey);
                    const finish = await broker.app.inject({ method: 'GET', url: callback.pathname + callback.search });
                    expect(finish.statusCode).toBe(303);
                    const returned = new URL(String(finish.headers.location));
                    expect(returned.href.split('#')[0]).toBe(appCallbackUrl);
                    expect(finish.body).not.toContain('Broker Test');
                    const enroll = (payload: object) => homeApi.inject({ method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1,
                        headers: { 'x-test-user-id': accountId }, payload });
                    const waiting = await enroll(pending.signedEntry);
                    expect(waiting.json()).toEqual({ ok: true, status: 'awaitingOAuth', entryDigest: pending.entryDigest });
                    const { rows } = await brokerDb.database.query<Pick<BrokerEntryRow, 'envelope'> & { target: JsonValue }>(
                        'SELECT envelope, target FROM broker_credential_binding WHERE entry_digest = $1', [pending.entryDigest],
                    );
                    expect(rows[0]?.envelope).toBeNull();
                    expect(JSON.stringify(rows[0]?.target)).not.toContain('Broker Test');
                    const press = await prepareInstalledBrokerPress(authority, {
                        brokerId, entries: [pending], proofLifetimeMs: configuredProofLifetimeMs,
                        actionId: formatQualifiedPluginActionId({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publish }),
                        input: { parts: [{ text: 'Must wait for the starter' }] },
                    });
                    expect(press).not.toBeNull();
                    const premature = await homeApi.inject({ method: 'POST', url: HOME_BROKER_JOBS_PATH_V1,
                        headers: { 'x-test-user-id': accountId }, payload: press! });
                    expect(premature.statusCode).toBe(403);
                    expect(premature.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    expect(providerRequests).toHaveLength(2);
                    const wrong = await enroll({ ...pending.signedEntry, returnValue: randomBytes(32).toString('base64url') });
                    expect(wrong.statusCode).toBe(403);
                    const returnValue = returned.hash.split('.')[1];
                    expect(returnValue).toBeDefined();
                    const activated = await enroll({ ...pending.signedEntry, returnValue });
                    expect(activated.statusCode).toBe(201);
                    expect(activated.body).not.toContain('Broker Test');
                    const completion = BrokerOAuthSealedCompletionAnswerV1Schema.parse(activated.json());
                    expect(await pending.readCompletion({ ...completion, sealedAnswer: 'invalid' })).toBeNull();
                    expect(await pending.readCompletion(completion)).toEqual({ accountId: 'fixture-oauth-user', displayName: 'Broker Test' });
                    expect((await enroll(pending.signedEntry)).json()).toEqual(activated.json());
                    expect(providerRequests).toHaveLength(2);
                    const verifier = new URLSearchParams(providerRequests[0]?.body).get('code_verifier');
                    if (!verifier) throw new Error('Expected the Broker PKCE verifier in the provider request');
                    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(authorize.searchParams.get('code_challenge'));
                    const repeatedReturn = await broker.app.inject({ method: 'GET', url: callback.pathname + callback.search });
                    expect.soft(repeatedReturn.statusCode).toBe(303);
                    expect.soft(repeatedReturn.headers.location).toBe(appCallbackUrl);
                    expect(providerRequests).toHaveLength(2);
                    const postThroughHome = (url: string, payload: object) => homeApi.inject({ method: 'POST', url,
                        headers: { 'x-test-user-id': accountId }, payload });
                    const signed = await withInstalledBrokerJobSigningSeed(authority, false, async (_homeId, seed) => {
                        const sign = async (message: Uint8Array) => encodeBase64(await signAccountMlDsa65(message, seed, randomBytes), 'base64url');
                        const issuedAt = Date.now();
                        const signer = { brokerId, homeId, accountId, issuedAt, signingPublicKey: pending.signedEntry.entry.ownerSigningPublicKey };
                        const listHeader = { ...signer, v: 1 as const, expiresAt: issuedAt + configuredProofLifetimeMs };
                        const request = { ...listHeader, answerKey: await sealBrokerEntrySecret(oldKey,
                            createBrokerPermissionListSealContextV1(listHeader, keyId), randomBytes(32).toString('base64url')) };
                        return {
                            change: await signBrokerSignerChange({ ...signer,
                                nextSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(randomBytes(32)), 'base64url') }, sign),
                            list: { permissionList: { request, signature: await sign(createBrokerPermissionListSigningInputV1(request)) } },
                        };
                    });
                    if (!signed) throw new Error('Expected the App to sign with its current key');
                    // Only the switch of the signing key sends a change. The press below still works with the unchanged key.
                    const change = await postThroughHome(HOME_BROKER_ENTRIES_PATH_V1, signed.change);
                    expect(change.statusCode).toBe(403);
                    expect(change.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    const list = await postThroughHome(HOME_BROKER_ENTRIES_PATH_V1, signed.list);
                    expect(list.statusCode, list.body).toBe(200);
                    expect(list.json()).toEqual({ ok: true, sealedAnswer: expect.any(String) });
                    const foreignList = await homeApi.inject({ method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1,
                        headers: { 'x-test-user-id': 'another-account' }, payload: signed.list });
                    expect(foreignList.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    const published = await postThroughHome(HOME_BROKER_JOBS_PATH_V1, press!);
                    expect(published.statusCode).toBe(200);
                    expect(published.json()).toMatchObject({ ok: true });
                    const replay = await postThroughHome(HOME_BROKER_JOBS_PATH_V1, press!);
                    expect(replay.json()).toEqual(published.json());
                    expect(providerRequests).toHaveLength(4);
                    expect(new URLSearchParams(providerRequests[2]?.body).get('refresh_token')).toBe('fixture-oauth-refresh-token');
                    expect(JSON.parse(providerRequests[3]?.body ?? '')).toEqual({ text: 'Must wait for the starter' });
                    const homeBeforeWithdrawal = join(homeDb.baseDir, 'home-before-withdrawal.sqlite');
                    const snapshotSource = new DatabaseSync(homeDb.dbPath);
                    try {
                        snapshotSource.prepare('VACUUM INTO ?').run(homeBeforeWithdrawal);
                    } finally {
                        snapshotSource.close();
                    }
                    const brokerBeforeWithdrawal = await brokerDb.database.dumpDataDir('none', true);
                    const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                        brokerId, proofLifetimeMs: configuredProofLifetimeMs, entry: pending,
                        wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                    });
                    if (!withdrawal) throw new Error('Expected the App to sign withdrawal');
                    const withdrawn = await postThroughHome(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal);
                    expect(withdrawn.statusCode, withdrawn.body).toBe(200);
                    expect(await verifyInstalledBrokerWithdrawalReceipt(authority, withdrawal, withdrawn.json())).toBe(true);
                    const refused = await postThroughHome(HOME_BROKER_JOBS_PATH_V1, press!);
                    expect(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                    expect(providerRequests).toHaveLength(4);

                    const liveBroker = broker;
                    const liveHomeUrl = process.env.DATABASE_URL;
                    if (!liveHomeUrl) throw new Error('Expected the Home database URL');
                    const restoredAt = Date.now();
                    const restoredDb = await createBrokerTestDatabase(brokerBeforeWithdrawal);
                    try {
                        await shutdownDbClient();
                        process.env.DATABASE_URL = renderPrismaCompatibleSqliteDatabaseUrl({
                            dbPath: homeBeforeWithdrawal, platform: process.platform,
                        });
                        await initDbSqlite();
                        const homeOnly = await postThroughHome(HOME_BROKER_JOBS_PATH_V1, press!);
                        expect(homeOnly.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });

                        broker = await startBroker(rotatedKey, [oldKey], restoredDb.url, restoredAt);
                        const clock = vi.spyOn(Date, 'now').mockReturnValue(restoredAt + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS + 1);
                        try {
                            const both = await postThroughHome(HOME_BROKER_JOBS_PATH_V1, press!);
                            expect(both.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                            await shutdownDbClient();
                            process.env.DATABASE_URL = liveHomeUrl;
                            await initDbSqlite();
                            const brokerOnly = await postThroughHome(HOME_BROKER_JOBS_PATH_V1, press!);
                            expect(brokerOnly.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                        } finally {
                            clock.mockRestore();
                        }
                    } finally {
                        if (broker !== liveBroker) await broker.close();
                        broker = liveBroker;
                        await restoredDb.close();
                        if (process.env.DATABASE_URL !== liveHomeUrl) {
                            await shutdownDbClient();
                            process.env.DATABASE_URL = liveHomeUrl;
                            await initDbSqlite();
                        }
                    }
                    expect(providerRequests).toHaveLength(4);
                } finally {
                    pending.close();
                }

                const interrupted = await prepare();
                if (!interrupted) throw new Error('Expected App to prepare another entry');
                try {
                    const enroll = (payload: object) => homeApi.inject({ method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1,
                        headers: { 'x-test-user-id': accountId }, payload });
                    const start = await enroll(interrupted.enrollment);
                    expect(start.statusCode).toBe(201);
                    const link = interrupted.openUrl(start.json());
                    if (!link) throw new Error('Expected App to authenticate the authorization link');
                    const state = new URL(link).searchParams.get('state');
                    if (!state) throw new Error('Expected App state in the authenticated authorization link');

                    // The running Broker can no longer open the staged attempt after a key is retired.
                    await broker.close();
                    broker = await startBroker(oldKey, []);
                    const failed = await broker.app.inject({ method: 'GET', url: new URL(callbackUrl).pathname,
                        query: { state, code: 'interrupted-code' } });
                    expect.soft(failed.statusCode).toBe(303);
                    expect.soft(failed.headers.location).toEqual(expect.stringContaining(appCallbackUrl + '#'));
                    const status = await enroll(interrupted.signedEntry);
                    expect.soft(status.statusCode).toBe(403);
                    expect.soft(status.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    const activation = interrupted.prepareActivation(String(failed.headers.location));
                    if (!activation) throw new Error('Expected the App to authenticate the failed return for its attempt');
                    expect((await enroll(activation)).json()).toEqual(status.json());
                    expect(providerRequests).toHaveLength(4);
                } finally {
                    interrupted.close();
                }

                const expired = await prepare();
                if (!expired) throw new Error('Expected a separate pending entry');
                try {
                    const start = await homeApi.inject({ method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1,
                        headers: { 'x-test-user-id': accountId }, payload: expired.enrollment });
                    expect(start.statusCode).toBe(201);
                    const link = await expired.openUrl(start.json());
                    if (!link) throw new Error('Expected App to authenticate the authorization link');
                    const state = new URL(link).searchParams.get('state');
                    if (!state) throw new Error('Expected App state in the authenticated authorization link');
                    const resourceId = expired.signedEntry.entry.entryId;
                    await brokerDb.database.query('UPDATE broker_gsc_oauth_attempt SET expires_at = 0 WHERE resource_id = $1', [resourceId]);
                    const next = await prepare();
                    if (!next) throw new Error('Expected App to prepare the next entry');
                    try {
                        expect((await homeApi.inject({ method: 'POST', url: HOME_BROKER_ENTRIES_PATH_V1,
                            headers: { 'x-test-user-id': accountId }, payload: next.enrollment })).statusCode).toBe(201);
                        const { rows } = await brokerDb.database.query('SELECT 1 FROM broker_gsc_oauth_attempt WHERE resource_id = $1', [resourceId]);
                        expect.soft(rows).toEqual([]);
                    } finally {
                        next.close();
                    }
                    const callback = new URL(callbackUrl);
                    callback.searchParams.set('state', state);
                    callback.searchParams.set('code', 'expired-code');
                    const lateReturn = await broker.app.inject({ method: 'GET', url: callback.pathname + callback.search });
                    expect(lateReturn.statusCode).toBe(303);
                    expect(lateReturn.headers.location).toBe(appCallbackUrl);
                    expect(providerRequests).toHaveLength(4);
                    const { rows } = await brokerDb.database.query('SELECT 1 FROM broker_gsc_oauth_attempt WHERE resource_id = $1', [resourceId]);
                    expect(rows).toEqual([]);
                } finally {
                    expired.close();
                }
            } finally {
                relay.mockRestore();
                vi.unstubAllEnvs();
                await homeApi.close();
                await broker.close();
            }
        } finally {
            vi.unstubAllGlobals();
            if (platformDescriptor) Object.defineProperty(Platform, 'OS', platformDescriptor);
            await brokerDb.close();
            await homeDb.close();
        }
    });

    it.each([
        { title: 'renews a saved login after encryption was turned on', signers: ['plain', 'e2ee'] },
        { title: 'renews a saved login after encryption was turned off', signers: ['e2ee', 'plain'] },
        { title: 'renews a saved login after encryption was turned on and off again', signers: ['plain', 'e2ee', 'plain'] },
        { title: 'renews a saved login and a connected sign-in after a new recovery key', signers: ['e2ee', 'nextRecoveryKey'] },
    ] as const)('$title', async ({ signers }) => {
        const storage = await createBrokerTestDatabase();
        const { Platform } = await import('../../../../../ui/sources/dev/reactNativeStub');
        const platformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS');
        // Only the installed App may sign for an Account without encryption.
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        vi.stubGlobal('location', new URL('http://tauri.localhost/'));
        vi.stubGlobal('__TAURI_INTERNALS__', createDesktopSecureStorageBoundary());
        try {
            const homeId = 'signer-change-home';
            const accountId = 'signer-change-account';
            const brokerId = 'signer-change-broker';
            const token = randomBytes(32).toString('base64url');
            const keyId = 'signer-change-key';
            const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
            const wrappingKey = { keyId, publicKey: encodeBase64(publicKey, 'base64url') };
            const appToken = createAppTokenFixture(accountId, { currentAccount: true });
            const signer = (encryptionMode: 'plain' | 'e2ee') => ({ homeId, accountId, encryptionMode, isCurrent: () => true,
                credentials: { token: appToken, ...(encryptionMode === 'e2ee' ? { secret: encodeBase64(randomBytes(32), 'base64url') } : {}) } });
            const authorities = { plain: signer('plain'), e2ee: signer('e2ee'), nextRecoveryKey: signer('e2ee') };
            const pluginId = 'test.broker-signer-change';
            const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'describe' });
            let renewals = 0;
            const broker = await createPrivateDeploymentBroker({
                databaseUrl: storage.url, brokerId, key: { keyId, publicKey, privateKey }, proofLifetimeMs: configuredProofLifetimeMs,
                submissionTokens: [{ homeId, token }], resolveProviderAddresses,
                hostedContributions: [{
                    pluginId,
                    operations: [defineBrokerHostedOperation({
                        id: 'describe', actionId, inputSchema: z.strictObject({}), effect: 'read',
                        authenticationModeIds: { fixture: ['token'] },
                        async run({ credentials }) { return credentials.map(entry => entry.grant); },
                    })],
                    readCredentialLifecycle: () => ({
                        async materialize({ credentialValues }) {
                            if (credentialValues.label === 'expired') {
                                throw new PluginError({ code: 'reconnect_required', message: 'Fixture credential expired' });
                            }
                            return credentialValues.label ?? '';
                        },
                        async refresh(context) {
                            renewals += 1;
                            await context.stagedCredentials.set('label', 'renewed');
                            return { status: 'connected' };
                        },
                    }),
                }],
            });
            try {
                const send = (url: string, payload: object) => broker.app.inject({
                    method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload,
                });
                const savedSecret = randomUUID();
                // The same two App calls that Renew makes for a saved login.
                const saveLogin = (authority: ReturnType<typeof signer>, revision: number, previous?: SelectedBrokerEntry) =>
                    prepareInstalledBrokerEntry(authority, {
                        brokerId, wrappingKey, secret: `fixture-login-${revision}`,
                        renews: Boolean(previous),
                        entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'savedSecret', destination: null, settings: {},
                            ref: { savedSecret, revision } },
                    });
                const publicKeyOf = (authority: ReturnType<typeof signer>) => withInstalledBrokerJobSigningSeed(authority, true,
                    async (_homeId, seed) => encodeBase64(await deriveAccountMlDsa65PublicKey(seed), 'base64url'));

                let login = await saveLogin(authorities[signers[0]], 1);
                if (!login) throw new Error('Expected the App to sign the saved login');
                expect((await send(BROKER_ENTRIES_PATH_V1, login.enrollment)).statusCode).toBe(201);
                const connected = await prepareInstalledBrokerEntry(authorities[signers[0]], {
                    brokerId, wrappingKey,
                    entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                        ref: { service: { pluginId, localId: 'fixture' }, accountId: 'connected-sign-in' } },
                    secret: { credentialValues: { label: 'expired' }, configurationValues: {} },
                });
                if (!connected) throw new Error('Expected the App to sign the connected sign-in');
                expect((await send(BROKER_ENTRIES_PATH_V1, connected.enrollment)).statusCode).toBe(201);

                for (const [index, name] of signers.slice(1).entries()) {
                    const former = authorities[signers[index]!];
                    const next = authorities[name];
                    const step = `${signers[index]} to ${name}`;
                    const signingPublicKey = await publicKeyOf(former);
                    const nextSigningPublicKey = await publicKeyOf(next);
                    if (!signingPublicKey || !nextSigningPublicKey) throw new Error('Expected both signing keys on this device');
                    const change = await withInstalledBrokerJobSigningSeed(former, false, (_homeId, seed) => signBrokerSignerChange(
                        { brokerId, homeId, accountId, signingPublicKey, nextSigningPublicKey, issuedAt: Date.now() },
                        async message => encodeBase64(await signAccountMlDsa65(message, seed, randomBytes), 'base64url'),
                    ));
                    if (!change) throw new Error('Expected the former key to sign the change');
                    const changed = await send(BROKER_ENTRIES_PATH_V1, change);
                    expect.soft(changed.statusCode, `${step}: the service accepts the change: ${changed.body}`).toBe(200);

                    const previous = login;
                    const renewed = await saveLogin(next, index + 2, previous);
                    expect.soft(renewed, `${step}: Renew seals the login under the next key`).not.toBeNull();
                    if (!renewed) continue;
                    expect.soft((await send(BROKER_ENTRIES_PATH_V1, renewed.enrollment)).statusCode, `${step}: the renewed login is saved`).toBe(201);
                    const ending = await prepareInstalledBrokerWithdrawal(next, {
                        brokerId, proofLifetimeMs: configuredProofLifetimeMs, wrappingKey, entry: previous, replacementEntryDigest: renewed.entryDigest,
                    });
                    expect.soft(ending, `${step}: the next key ends the replaced login`).not.toBeNull();
                    if (ending) {
                        const ended = await send(BROKER_WITHDRAW_ENTRY_PATH_V1, ending);
                        expect.soft(ended.statusCode, `${step}: ${ended.body}`).toBe(200);
                    }
                    login = renewed;
                }

                const describeWith = async (authority: ReturnType<typeof signer>) => {
                    const job = await prepareInstalledScopedBrokerPress(authority, {
                        brokerId, proofLifetimeMs: configuredProofLifetimeMs, actionId, input: {}, entryDigest: connected.entryDigest,
                    });
                    if (!job) throw new Error('Expected a signed press');
                    return (await send(BROKER_JOBS_PATH_V1, job)).json();
                };
                expect.soft(await describeWith(authorities[signers.at(-1)!]), 'The connected sign-in renews for the last key')
                    .toMatchObject({ ok: true, result: ['renewed'] });
                expect.soft(renewals).toBe(1);
                expect.soft(await describeWith(authorities[signers.at(-2)!]), 'The former key signs nothing any more')
                    .toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
            } finally {
                await broker.close();
            }
        } finally {
            vi.unstubAllGlobals();
            if (platformDescriptor) Object.defineProperty(Platform, 'OS', platformDescriptor);
            await storage.close();
        }
    });

    it('uses the single saved X renewal for two jobs admitted before the provider answers', async () => {
        const storage = await createBrokerTestDatabase();
        const homeId = 'renewal-home';
        const accountId = 'renewal-account';
        const brokerId = 'renewal-broker';
        const token = randomBytes(32).toString('base64url');
        const keyId = 'renewal-key';
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const authority = { homeId, accountId, isCurrent: () => true,
            credentials: { token: createAppTokenFixture(accountId, { currentAccount: true }), secret: encodeBase64(randomBytes(32), 'base64url') } };
        const exchangeStarted = Promise.withResolvers<void>();
        const exchangeAnswer = Promise.withResolvers<Response>();
        const posts: (string | null)[] = [];
        const renewalForms: URLSearchParams[] = [];
        const broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId, proofLifetimeMs: configuredProofLifetimeMs, key: { keyId, publicKey, privateKey }, submissionTokens: [{ homeId, token }],
            resolveProviderAddresses, oauthCallbackUrl: brokerCallbackUrl, oauthAppCallbackUrl: appCallbackUrl,
            fetchProvider: async (target, init) => {
                const url = new URL(String(target));
                if (url.pathname.endsWith('/users/me')) return Response.json({ data: { id: 'renewal-user', username: 'renewal-user', name: 'Renewal account' } });
                if (url.pathname.endsWith('/oauth2/token')) {
                    const body = init?.body;
                    const form = new URLSearchParams(body instanceof Uint8Array ? new TextDecoder().decode(body) : String(body));
                    if (form.get('grant_type') === 'authorization_code') return Response.json({
                        access_token: 'expired-token', refresh_token: form.get('code'), expires_in: 0.000001,
                    });
                    renewalForms.push(form);
                    if (renewalForms.at(-1)?.get('refresh_token') === 'unknown-refresh') {
                        throw new Error('Connection lost after request dispatch');
                    }
                    if (form.get('refresh_token') === 'rate-limited-refresh') {
                        if (renewalForms.filter(attempt => attempt.get('refresh_token') === 'rate-limited-refresh').length === 1) {
                            return Response.json({ error: 'temporarily_unavailable' }, { status: 429 });
                        }
                        return Response.json({ access_token: 'saved-access-token', refresh_token: 'saved-refresh-token', expires_in: 3600 });
                    }
                    if (renewalForms.length > 1) return Response.json({ error: 'invalid_grant' }, { status: 400 });
                    exchangeStarted.resolve();
                    return exchangeAnswer.promise;
                }
                if (url.pathname === '/2/tweets') {
                    posts.push(new Headers(init?.headers).get('authorization'));
                    return Response.json({ data: { id: `renewed-post-${posts.length}` } }, { status: 201 });
                }
                throw new Error('Unexpected provider request');
            },
        });
        const send = (url: string, payload: object) => broker.app.inject({
            method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload,
        });
        const queries = vi.spyOn(Pool.prototype, 'query');
        const pending: Promise<unknown>[] = [];
        try {
            const prepare = (refreshToken = 'expired-token-refresh') => prepareInstalledBrokerOAuthEntry(authority, {
                brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                callbackUrl: brokerCallbackUrl, appCallbackUrl, authorizeOrigin: 'https://x.com',
                entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'oauth', destination: null,
                    ref: { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'renewable-x' },
                    settings: { clientId: refreshToken } },
                configurationValues: { clientSecret: 'fixture-secret' },
            });
            const activate = (entry: NonNullable<Awaited<ReturnType<typeof prepare>>>) =>
                postThroughAppReturn(entry, payload => send(BROKER_ENTRIES_PATH_V1, payload),
                    url => broker.app.inject({ method: 'GET', url }));
            const entry = await prepare();
            if (!entry) throw new Error('Expected App enrollment');
            await activate(entry);
            const actionId = formatQualifiedPluginActionId({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publish });
            const press = async (text: string, selected = entry) => {
                const job = await prepareInstalledBrokerPress(authority, { brokerId, proofLifetimeMs: configuredProofLifetimeMs, entries: [selected], actionId,
                    input: { parts: [{ text }] } });
                if (!job) throw new Error('Expected App press');
                return job;
            };
            const first = send(BROKER_JOBS_PATH_V1, await press('First post'));
            pending.push(first);
            expect(await Promise.race([exchangeStarted.promise.then(() => 'refresh'), first.then(reply => reply.json())])).toBe('refresh');
            const second = send(BROKER_JOBS_PATH_V1, await press('Second post'));
            pending.push(second);
            await vi.waitFor(() => {
                expect(queries.mock.calls.filter(([sql]) => typeof sql === 'string' && sql.includes('INSERT INTO broker_operation'))).toHaveLength(2);
            });
            expect(renewalForms).toHaveLength(1);
            expect(posts).toEqual([]);
            expect(renewalForms[0]?.get('refresh_token')).toBe('expired-token-refresh');
            exchangeAnswer.resolve(Response.json({ access_token: 'saved-access-token', refresh_token: 'saved-refresh-token', expires_in: 3600 }));
            const results = await Promise.all([first, second]);
            expect(results.map(response => response.json())).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
            expect(posts).toEqual(['Bearer saved-access-token', 'Bearer saved-access-token']);
            expect(renewalForms).toHaveLength(1);
            expect((await send(BROKER_JOBS_PATH_V1, await press('Later post'))).json()).toMatchObject({ ok: true });
            expect(posts).toHaveLength(3);
            expect(renewalForms).toHaveLength(1);

            const unknownAtProvider = await prepare('unknown-refresh');
            if (!unknownAtProvider) throw new Error('Expected App enrollment for the unknown exchange');
            await activate(unknownAtProvider);
            const unknownRenewal = await press('Do not post after unknown renewal', unknownAtProvider);
            for (const job of [unknownRenewal, unknownRenewal, await press('No second exchange while leased', unknownAtProvider)]) {
                const refused = await send(BROKER_JOBS_PATH_V1, job);
                expect.soft(refused.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                expect(posts).toHaveLength(3);
                expect(renewalForms).toHaveLength(2);
            }

            const revokedAtProvider = await prepare();
            if (!revokedAtProvider) throw new Error('Expected another App enrollment');
            await activate(revokedAtProvider);
            for (const text of ['Refused renewal', 'Use after refusal']) {
                const refusal = await send(BROKER_JOBS_PATH_V1, await press(text, revokedAtProvider));
                expect(refusal.json()).toMatchObject({ ok: false, errorCode: 'reauth_required' });
                expect(posts).toHaveLength(3);
                expect(renewalForms).toHaveLength(3);
            }

            const rateLimited = await prepare('rate-limited-refresh');
            if (!rateLimited) throw new Error('Expected App enrollment for the rate-limited exchange');
            await activate(rateLimited);
            expect((await send(BROKER_JOBS_PATH_V1, await press('Rate-limited post', rateLimited))).json())
                .toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
            expect(posts).toHaveLength(3);
            expect((await send(BROKER_JOBS_PATH_V1, await press('Post after rate limit', rateLimited))).json())
                .toMatchObject({ ok: true });
            expect(posts).toHaveLength(4);
            expect(renewalForms).toHaveLength(5);
        } finally {
            exchangeAnswer.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }));
            await Promise.allSettled(pending);
            queries.mockRestore();
            await broker.close();
            await storage.close();
        }
    });

    it('moves standing pins across OAuth reconnects, and lets Disconnect win either order', async () => {
        const storage = await createBrokerTestDatabase();
        const homeId = 'reconnect-home';
        const accountId = 'reconnect-account';
        const brokerId = 'reconnect-broker';
        const token = randomBytes(32).toString('base64url');
        const keyId = 'reconnect-key';
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const authority = { homeId, accountId, isCurrent: () => true,
            credentials: { token: createAppTokenFixture(accountId, { currentAccount: true }), secret: encodeBase64(randomBytes(32), 'base64url') } };
        const pluginId = 'test.broker-reconnect';
        const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'describe' });
        const postId = formatQualifiedPluginActionId({ pluginId, localId: 'post-group' });
        const proofLifetimeMs = configuredProofLifetimeMs;
        const providerPosts: { pin: string; authorization: string | null }[] = [];
        const providerOrigin = 'https://reconnect-provider.example.test';
        const broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId, key: { keyId, publicKey, privateKey }, proofLifetimeMs,
            submissionTokens: [{ homeId, token }], oauthCallbackUrl: brokerCallbackUrl, oauthAppCallbackUrl: appCallbackUrl,
            resolveProviderAddresses,
            async fetchProvider(target, init) {
                providerPosts.push({ pin: new URL(String(target)).pathname.slice(1), authorization: new Headers(init?.headers).get('authorization') });
                return Response.json({ accepted: true });
            },
            hostedContributions: [{
                pluginId,
                operations: [defineBrokerHostedOperation({
                    id: 'describe', actionId, inputSchema: z.strictObject({}), effect: 'read',
                    authenticationModeIds: { fixture: ['oauth'] },
                    async run({ credentials }) { return credentials.map(entry => entry.grant); },
                }), defineBrokerHostedOperation({
                    id: 'post-group', actionId: postId, inputSchema: z.strictObject({ pins: z.array(z.string()) }),
                    effect: 'write', authenticationModeIds: { fixture: ['oauth'] },
                    async run({ credentials, input, http, signal }) {
                        for (const pin of input.pins) {
                            const credential = credentials.find(entry => entry.entryDigest === pin);
                            if (!credential) return { missing: pin };
                            await http.request({
                                url: new URL('/' + pin, providerOrigin).href, method: 'POST', redirect: 'follow',
                                headers: { authorization: `Bearer ${credential.grant}` },
                            }, { signal });
                        }
                        return { pins: credentials.map(entry => entry.entryDigest) };
                    },
                })],
                readOAuth: () => ({
                    async begin({ state, callbackUrl, configurationValues }) {
                        const url = new URL('/authorize', providerOrigin);
                        url.search = new URLSearchParams({ state, redirect_uri: callbackUrl,
                            client_id: String(configurationValues.clientId) }).toString();
                        return { authorizationUrl: url.href, attemptCredentials: {} };
                    },
                    async complete({ code }) {
                        return {
                            providerAccountId: code === 'no-subject' ? null : code === 'other-account' || code === 'untouched' ? 'other' : 'same',
                            providerIssuer: code === 'other-issuer' ? 'https://other.example.test' : providerOrigin,
                            displayName: null, configurationValues: {}, credentialValues: { label: code },
                        };
                    },
                }),
                readCredentialLifecycle: () => ({
                    async materialize({ credentialValues }) {
                        if (credentialValues.label === 'refused') {
                            throw new PluginError({ code: 'reconnect_required', message: 'Fixture credential refused' });
                        }
                        return credentialValues.label ?? '';
                    },
                    async refresh() { return { status: 'reconnectRequired', diagnostic: { code: 'reauth_required', severity: 'error', message: 'Refused' } }; },
                }),
            }],
        });
        const send = (url: string, payload: object) => broker.app.inject({
            method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload,
        });
        async function stage(code: string, replaces?: string, pickDigest: (digest: string) => boolean = () => true) {
            async function prepare() {
                const attempt = await prepareInstalledBrokerOAuthEntry(authority, {
                    brokerId, callbackUrl: brokerCallbackUrl, appCallbackUrl, authorizeOrigin: providerOrigin,
                    wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                    entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'oauth', destination: null,
                        ref: { service: { pluginId, localId: 'fixture' }, accountId: code === 'untouched' ? 'untouched-account' : 'kept-account' },
                        settings: { clientId: code }, ...(replaces ? { replaces } : {}) },
                    configurationValues: {},
                });
                if (!attempt) throw new Error('Expected to prepare the OAuth entry');
                return attempt;
            }
            let attempt = await prepare();
            while (!pickDigest(attempt.entryDigest)) {
                attempt.close();
                attempt = await prepare();
            }
            try {
                const started = await send(BROKER_ENTRIES_PATH_V1, attempt.enrollment);
                expect(started.statusCode).toBe(201);
                const link = attempt.openUrl(started.json());
                if (!link) throw new Error('Expected the App to open the authorization URL');
                const state = new URL(link).searchParams.get('state')!;
                const callback = await broker.app.inject({ method: 'GET',
                    url: `/v1/broker/oauth/callback?${new URLSearchParams({ state, code })}` });
                expect(callback.statusCode).toBe(303);
                const activation = attempt.prepareActivation(String(callback.headers.location));
                if (!activation) throw new Error('Expected the App to prepare activation');
                return { ...attempt, activation };
            } finally { attempt.close(); }
        }
        async function connect(code: string, replaces?: string, pickDigest?: (digest: string) => boolean) {
            const entry = await stage(code, replaces, pickDigest);
            expect((await send(BROKER_ENTRIES_PATH_V1, entry.activation)).statusCode).toBe(201);
            return entry;
        }
        type Entry = Awaited<ReturnType<typeof connect>>;
        async function signRead(entries: Entry[]) {
            const job = await prepareInstalledBrokerPress(authority, { entries, brokerId, proofLifetimeMs, actionId, input: {} });
            if (!job) throw new Error('Expected a signed standing pin');
            return job;
        }
        async function expectGroup(entries: Entry[], grants: [string, string]) {
            const pins = entries.map(entry => entry.entryDigest).sort();
            const job = await prepareInstalledBrokerPress(authority, {
                entries, brokerId, proofLifetimeMs, actionId: postId, input: { pins },
            });
            if (!job) throw new Error('Expected a signed group press');
            providerPosts.length = 0;
            const response = await send(BROKER_JOBS_PATH_V1, job);
            expect(response.json()).toEqual({ ok: true, result: { pins } });
            expect(providerPosts).toEqual(pins.map((pin, index) => ({ pin, authorization: `Bearer ${grants[index]}` })));
        }
        async function signDisconnect(entry: Entry) {
            const withdrawal = await prepareInstalledBrokerWithdrawal(authority, {
                entry, brokerId, proofLifetimeMs,
                wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
            });
            if (!withdrawal) throw new Error('Expected a signed Disconnect');
            return withdrawal;
        }
        try {
            const first = await connect('refused', undefined, digest => digest < 'A');
            const pinnedRead = await signRead([first]);
            expect((await send(BROKER_JOBS_PATH_V1, pinnedRead)).json()).toMatchObject({ errorCode: 'reauth_required' });
            const untouched = await connect('untouched', undefined, digest => digest >= 'A' && digest < 'a');
            const second = await connect('second', first.entryDigest, digest => digest >= 'a');
            expect((await send(BROKER_JOBS_PATH_V1, pinnedRead)).json()).toEqual({ ok: true, result: ['second'] });
            await expectGroup([first, untouched], ['second', 'untouched']);
            const third = await connect('third', second.entryDigest, digest => digest < 'A');
            expect((await send(BROKER_JOBS_PATH_V1, pinnedRead)).json()).toEqual({ ok: true, result: ['third'] });
            await expectGroup([first, untouched], ['third', 'untouched']);
            // Distinct signed pins keep both slots even when they resolve to the same entry.
            await expectGroup([first, second], ['third', 'third']);

            const pins = [first, second];
            for (let count = 2; count < 20; count++) pins.push(await connect('third'));
            const queries = vi.spyOn(Pool.prototype, 'query');
            try {
                for (const count of [2, 20]) {
                    const read = await signRead(pins.slice(0, count));
                    queries.mockClear();
                    const response = await send(BROKER_JOBS_PATH_V1, read);
                    expect(response.json()).toEqual({ ok: true, result: Array(count).fill('third') });
                    expect(queries.mock.calls).toHaveLength(1);
                }
            } finally { queries.mockRestore(); }

            expect((await send(BROKER_WITHDRAW_ENTRY_PATH_V1, await signDisconnect(first))).statusCode).toBe(200);
            expect((await send(BROKER_JOBS_PATH_V1, await signRead([third]))).json()).toMatchObject({ errorCode: 'broker_credential_withdrawn' });
            expect((await send(BROKER_JOBS_PATH_V1, pinnedRead)).json()).toMatchObject({ errorCode: 'broker_credential_withdrawn' });

            const withdrawn = { ok: false, error: 'broker_credential_withdrawn', errorCode: 'broker_credential_withdrawn' };
            const readGrant = async (entry: Entry) => (await send(BROKER_JOBS_PATH_V1, await signRead([entry]))).json();
            for (const code of ['replacement', 'other-account', 'other-issuer', 'no-subject']) {
                const retained = await connect('incumbent');
                const interrupted = await connect('interrupted', retained.entryDigest);
                expect(await readGrant(retained)).toEqual({ ok: true, result: ['interrupted'] });
                // Broker activation succeeded, but Home still has the first pin.
                const replacement = await connect(code, retained.entryDigest);
                const expected = code === 'replacement' ? { ok: true, result: [code] } : withdrawn;
                expect.soft(await readGrant(retained), `${code}: original pin`).toEqual(expected);
                expect.soft(await readGrant(interrupted), `${code}: interrupted pin`).toEqual(expected);
                expect(await readGrant(replacement)).toEqual({ ok: true, result: [code] });
                expect((await send(BROKER_WITHDRAW_ENTRY_PATH_V1, await signDisconnect(replacement))).statusCode).toBe(200);
                expect.soft(await readGrant(retained), `${code}: original pin after Disconnect`).toEqual(withdrawn);
                expect.soft(await readGrant(interrupted), `${code}: interrupted pin after Disconnect`).toEqual(withdrawn);
            }

            for (const withdrawFirst of [true, false]) {
                const incumbent = await connect('incumbent');
                await connect('interrupted', incumbent.entryDigest);
                const replacement = await stage('replacement', incumbent.entryDigest);
                const withdrawal = await signDisconnect(incumbent);
                const activate = () => send(BROKER_ENTRIES_PATH_V1, replacement.activation);
                const disconnect = () => send(BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal);
                const [withdrawResult, activationResult] = withdrawFirst
                    ? [await disconnect(), await activate()]
                    : await Promise.all([disconnect(), activate()]);
                expect(withdrawResult.statusCode).toBe(200);
                if (withdrawFirst) expect(activationResult.statusCode).toBe(403);
                expect((await send(BROKER_JOBS_PATH_V1, await signRead([incumbent]))).json()).toMatchObject({ errorCode: 'broker_credential_withdrawn' });
                expect((await send(BROKER_JOBS_PATH_V1, await signRead([replacement]))).json()).toMatchObject({ errorCode: 'broker_credential_withdrawn' });
            }
        } finally {
            await broker.close();
            await storage.close();
        }
    }, 60_000);

    it('runs a declared operation for a second plugin through the same Broker route', async () => {
        const homeDb = await createLightSqliteHarness({ tempDirPrefix: 'broker-second-plugin-' });
        const storage = await createBrokerTestDatabase();
        const homeId = 'plugin-home';
        const accountId = 'plugin-account';
        const brokerId = 'plugin-broker';
        const token = randomBytes(32).toString('base64url');
        const keyId = 'plugin-key';
        const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
        const authority = { homeId, accountId, isCurrent: () => true,
            credentials: { token: createAppTokenFixture(accountId, { currentAccount: true }), secret: encodeBase64(randomBytes(32), 'base64url') } };
        const pluginId = 'test.broker-fixture';
        const actionId = formatQualifiedPluginActionId({ pluginId, localId: 'describe' });
        const proofLifetimeMs = configuredProofLifetimeMs;
        const readId = formatQualifiedPluginActionId({ pluginId, localId: 'read' });
        const scheduledId = formatQualifiedPluginActionId({ pluginId, localId: 'scheduled' });
        const scheduledEffects: string[] = [];
        const inputSchema = z.strictObject({ text: z.string(), endpoint: z.optional(z.url()) });
        const runs: string[] = [];
        const providerRequests: string[] = [];
        let fixtureRenewals = 0;
        const oldKey = { keyId, publicKey, privateKey };
        const rotatedRecipient = await createXWingDraft11Recipient(randomBytes(32));
        const rotatedKey = { keyId: 'rotated-entry-key', publicKey: rotatedRecipient.publicKey, privateKey: rotatedRecipient.secretKey };
        let currentKey = oldKey;
        let tokenDeclaredOAuth = false;
        const start = (restoredAt?: number, databaseUrl = storage.url) => createPrivateDeploymentBroker({
            restoredAt, proofLifetimeMs,
            databaseUrl, brokerId, key: currentKey, previousKeys: currentKey === oldKey ? [] : [oldKey], submissionTokens: [{ homeId, token }],
            resolveProviderAddresses, oauthCallbackUrl: brokerCallbackUrl, oauthAppCallbackUrl: appCallbackUrl,
            async fetchProvider(target, init) {
                providerRequests.push(String(target));
                expect(init?.method).toBe('POST');
                if (String(target).endsWith('/redirect')) {
                    const location = 'https://outside-provider.example.test/post';
                    if (init?.redirect === 'follow') providerRequests.push(location);
                    return new Response(null, { status: 307, headers: { location } });
                }
                return Response.json({ accepted: true });
            },
            hostedContributions: [{
                pluginId,
                operations: [defineBrokerHostedOperation({
                    id: 'describe-text', actionId, inputSchema, effect: 'write', authenticationModeIds: { fixture: ['token'] },
                    async run({ credentials, input, http, signal }) {
                        await http.request({ url: input.endpoint ?? 'https://plugin-provider.example.test/post', method: 'POST',
                            redirect: 'follow', headers: { authorization: 'Bearer fixture-token' } }, { signal });
                        runs.push(input.text);
                        return { text: input.text, labels: credentials.map(entry => entry.grant) };
                    },
                }), defineBrokerHostedOperation({
                    id: 'read-labels', actionId: readId, inputSchema, effect: 'read', allowsSessionRequester: true, authenticationModeIds: { fixture: ['token'] },
                    async run({ credentials, input }) {
                        return { text: input.text, labels: credentials.map(entry => entry.grant) };
                    },
                }), defineBrokerHostedOperation({
                    id: 'scheduled-text', actionId: scheduledId, inputSchema, effect: 'write',
                    supportsRepeatingSchedule: true, authenticationModeIds: { fixture: ['token'] },
                    async run({ operationId, input, http, signal }) {
                        await http.request({ url: 'https://plugin-provider.example.test/post', method: 'POST', redirect: 'error',
                            headers: { authorization: 'Bearer fixture-token' } }, { signal });
                        scheduledEffects.push(operationId);
                        return { text: input.text, operationId };
                    },
                })],
                readOAuth(service, mode) {
                    if (service !== 'fixture' || mode !== 'token' || !tokenDeclaredOAuth) return;
                    return {
                        async begin({ state, callbackUrl, configurationValues }) {
                            const url = new URL('https://plugin-provider.example.test/authorize');
                            url.search = new URLSearchParams({ state, redirect_uri: callbackUrl,
                                client_id: String(configurationValues.clientId) }).toString();
                            return { authorizationUrl: url.href, attemptCredentials: {} };
                        },
                        async complete() {
                            return { providerAccountId: 'private-test-oauth-id', displayName: 'Private fixture name',
                                credentialValues: { label: 'completed-grant' }, configurationValues: {},
                                installation: { subject: 'test-organization' } };
                        },
                    };
                },
                readCredentialLifecycle(service: string, mode: string) {
                    if (service !== 'fixture' || mode !== 'token') return;
                    return {
                        async materialize({ credentialValues }: { credentialValues: Readonly<Record<string, string | null>> }) {
                            if (credentialValues.label === 'expired-grant') {
                                throw new PluginError({ code: 'reconnect_required', message: 'Fixture credential expired' });
                            }
                            return credentialValues.label ?? '';
                        },
                        async refresh({ stagedCredentials, signal }) {
                            fixtureRenewals += 1;
                            await stagedCredentials.set('label', 'renewed-grant', { signal });
                            return { status: 'connected', displayName: 'Fixture', scopes: [] };
                        },
                    };
                },
            }],
        });
        let broker = await start();
        let restoredStorage: Awaited<ReturnType<typeof createBrokerTestDatabase>> | undefined;
        try {
            const send = (url: string, payload: object) => broker.app.inject({
                method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload,
            });
            const makeEntry = async (label = 'fixture-grant', replaces?: string) => {
                const entry = await prepareInstalledBrokerEntry(authority, {
                    brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                    entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                        ref: { service: { pluginId, localId: 'fixture' }, accountId: 'fixture-ref' }, ...(replaces ? { replaces } : {}) },
                    secret: { credentialValues: { label }, configurationValues: {} },
                });
                if (!entry) throw new Error('Expected App enrollment');
                expect((await send(BROKER_ENTRIES_PATH_V1, entry.enrollment)).statusCode).toBe(201);
                return entry;
            };
            const entry = await makeEntry();
            const memberAccountId = 'plugin-member';
            const memberSecret = randomBytes(32);
            const memberAuthority = { ...authority, accountId: memberAccountId, credentials: {
                token: createAppTokenFixture(memberAccountId, { currentAccount: true }),
                secret: encodeBase64(memberSecret, 'base64url'),
            } };
            const memberPublicKey = encodeBase64(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(memberSecret)), 'base64url');
            const teamId = randomUUID();
            const resourceId = randomUUID();
            const ownerSigningPublicKey = entry.signedEntry.entry.ownerSigningPublicKey;
            for (const computerStart of [false, true]) {
                const receiptSeed = randomBytes(32);
                const now = Date.now();
                const header = {
                    v: 1 as const, homeId, brokerId, permissionId: randomUUID(), ownerAccountId: accountId,
                    subject: { kind: 'person' as const, rule: 'entry_hosted_operations' as const,
                        teamId, resourceId, accountId: memberAccountId, signingPublicKey: memberPublicKey },
                    entries: [{ entryDigest: entry.entryDigest }], issuedAt: now, startsAt: now,
                    withdrawalPublicKey: ownerSigningPublicKey,
                    receiptPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(receiptSeed), 'base64url'),
                    ...(computerStart ? { computerStart: true as const } : {}),
                };
                const sealedDelegate = await sealBrokerEntrySecret(oldKey, createBrokerPermissionDelegateContextV1(header, keyId),
                    { receiptSeed: encodeBase64(receiptSeed, 'base64url') });
                const permission = { ...header, sealedDelegateDigest: computeBrokerPermissionDelegateDigestV1(sealedDelegate) };
                const signature = await signInstalledPrivateBrokerProof(authority, ownerSigningPublicKey,
                    createBrokerPermissionSigningInputV1(permission));
                if (!signature) throw new Error('Expected the App to sign the member permission');
                const enrollment = { permission, signature, sealedDelegate };
                const enrolled = await send(BROKER_PERMISSIONS_PATH_V1, enrollment);
                if (computerStart) {
                    expect(enrolled.statusCode, enrolled.body).toBe(403);
                    expect(enrolled.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                    continue;
                }
                expect(enrolled.statusCode, enrolled.body).toBe(201);

                const input = { text: 'Read through member permission' };
                const prepared = await prepareInstalledBrokerPersonPress(memberAuthority, {
                    enrollment, ownerSigningPublicKey, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                    actionId: readId, operationId: randomUUID(), sessionId: null, input, expiresAt: Date.now() + proofLifetimeMs,
                });
                if (!prepared) throw new Error('Expected the same member to sign a hosted read press');
                try {
                    const response = await send(BROKER_JOBS_PATH_V1, prepared.job);
                    expect(response.statusCode, response.body).toBe(200);
                    expect(prepared.openResult(response.json().result)).toEqual({ result: { ...input, labels: ['fixture-grant'] } });
                } finally {
                    prepared.close();
                }
            }

            const interval = 60_000;
            const initialNow = Date.now();
            const startsAt = Math.ceil(initialNow / interval) * interval + interval;
            const second = startsAt + interval;
            const endsAt = Number.MAX_SAFE_INTEGER;
            const input = { text: 'Approved recurring text' };
            const scheduled = await prepareInstalledBrokerPermission(authority, {
                brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                entries: [entry], actionId: scheduledId, input, startsAt, endsAt,
                subject: { kind: 'schedule', automationId: 'fixture-automation', triggerId: AutomationTriggerIdSchema.parse(randomUUID()), triggerRevision: 7,
                    schedule: { kind: 'interval', everyMs: interval, scheduleExpr: null, timezone: null } },
            });
            if (!scheduled) throw new Error('Expected the App to sign the repeating permission');
            const permission = await send(BROKER_PERMISSIONS_PATH_V1, scheduled.enrollment);
            expect(permission.statusCode, permission.body).toBe(201);
            expect(scheduled.enrollment.permission).toMatchObject({ startsAt, endsAt });
            const { permission: scheduledPermission } = scheduled.enrollment;
            if (!('endsAt' in scheduledPermission)) throw new Error('Expected the signed schedule permission');
            const { subject } = scheduledPermission;
            async function stage(
                replaces: NonNullable<Parameters<typeof prepareInstalledBrokerPermission>[1]['replaces']>,
                triggerRevision: number,
                schedule = subject.schedule,
            ) {
                const successor = await prepareInstalledBrokerPermission(authority, {
                    brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                    entries: [entry], actionId: scheduledId, input, startsAt, endsAt, replaces, withdrawsPredecessor: true,
                    subject: { kind: 'schedule', automationId: subject.automationId, triggerId: subject.triggerId,
                        triggerRevision, schedule },
                });
                if (!successor) throw new Error('Expected a signed successor');
                const response = await send(BROKER_PERMISSIONS_PATH_V1, successor.enrollment);
                expect(response.statusCode, response.body).toBe(201);
                return successor.ref;
            }
            const firstEdit = await stage(scheduled.ref, 8, {
                kind: 'cron', scheduleExpr: '* * * * *', everyMs: null, timezone: 'UTC',
            });
            const concurrentEdit = await stage(scheduled.ref, 8);
            const nextEdit = await stage(firstEdit, 9);
            const occurrence = (scheduledFor: number, operand = input, ref = scheduled.ref) => send(BROKER_JOBS_PATH_V1, {
                occurrence: { v: 1, brokerId, homeId, ownerAccountId: accountId, kind: 'schedule',
                    permission: ref, actionId: scheduledId, scheduledFor },
                input: operand,
            });
            expect((await occurrence(startsAt)).json()).toMatchObject({ ok: false, errorCode: 'not_due' });
            const scheduleClock = vi.spyOn(Date, 'now').mockReturnValue(second);
            try {
                expect((await occurrence(startsAt - interval)).json()).toMatchObject({ ok: false, errorCode: 'scheduled_occurrence_mismatch' });
                expect((await occurrence(startsAt + 1)).json()).toMatchObject({ ok: false, errorCode: 'scheduled_occurrence_mismatch' });
                expect((await occurrence(startsAt, { text: 'Changed by Home' })).json())
                    .toMatchObject({ ok: false, errorCode: 'scheduled_parts_mismatch' });
                expect(scheduledEffects).toHaveLength(0);
                const first = await occurrence(startsAt);
                expect(first.statusCode, first.body).toBe(200);
                expect((await occurrence(startsAt)).json()).toEqual(first.json());
                expect((await occurrence(second)).statusCode).toBe(200);
                expect(scheduledEffects).toHaveLength(2);
                expect(scheduledEffects[0]).not.toEqual(scheduledEffects[1]);
                for (const edit of [firstEdit, concurrentEdit, nextEdit]) {
                    await occurrence(startsAt, input, edit);
                    await occurrence(second, input, edit);
                }
                expect(scheduledEffects).toHaveLength(2);
                const third = second + interval;
                scheduleClock.mockReturnValue(third);
                expect((await occurrence(third, input, nextEdit)).statusCode).toBe(200);
                await occurrence(third, input, firstEdit);
                await occurrence(third, input, scheduled.ref);
                expect(scheduledEffects).toHaveLength(3);
            } finally {
                scheduleClock.mockRestore();
            }
            expect(providerRequests.splice(0)).toHaveLength(3);

            const job = await prepareInstalledBrokerPress(authority, { brokerId, proofLifetimeMs, entries: [entry], actionId, input: { text: 'Approved text' } });
            if (!job) throw new Error('Expected App press');
            expect.soft(job.press.request.expiresAt - job.press.request.issuedAt).toBe(proofLifetimeMs);
            const shorterLifetime = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs: 50_000, entries: [entry], actionId: readId, input: { text: 'Installed shorter lifetime' },
            });
            if (!shorterLifetime) throw new Error('Expected App to sign the shorter proof');
            expect.soft((await send(BROKER_JOBS_PATH_V1, shorterLifetime)).statusCode).toBe(200);

            const apiKeySecret = randomBytes(32);
            try {
                const tokenId = randomUUID();
                const apiKeyPermission = await prepareInstalledBrokerPermission(authority, {
                    brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') }, entries: [entry],
                    subject: { kind: 'apiKey', accountId, tokenId,
                        signingPublicKey: await deriveBrokerApiKeySigningPublicKeyV1(apiKeySecret) },
                });
                if (!apiKeyPermission) throw new Error('Expected the App to enroll the API key');
                const enrolled = await send(BROKER_PERMISSIONS_PATH_V1, apiKeyPermission.enrollment);
                expect(enrolled.statusCode, enrolled.body).toBe(201);
                const input = { text: 'Approved API key read' };
                const issuedAt = Date.now();
                const apiKeyPress = { tokenId, request: {
                    ...shorterLifetime.press.request, issuedAt, expiresAt: issuedAt + proofLifetimeMs,
                    operationId: randomUUID(), inputDigest: computeActionInputApprovalDigestV1(readId, input),
                } };
                const signature = await signBrokerApiKeyPressV1(apiKeyPress, apiKeySecret, randomBytes);
                const response = await send(BROKER_JOBS_PATH_V1, { apiKeyPress: { ...apiKeyPress, signature }, input });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toEqual({ ok: true, result: { text: input.text, labels: ['fixture-grant'] } });
            } finally {
                apiKeySecret.fill(0);
            }

            const badLifetime = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs: 60_000, entries: [entry], actionId, input: { text: 'Wrong lifetime' },
            });
            if (!badLifetime) throw new Error('Expected a signed press with a different configured lifetime');
            expect.soft((await send(BROKER_JOBS_PATH_V1, badLifetime)).statusCode).toBe(403);
            expect.soft(providerRequests).toHaveLength(0);
            expect((await send(BROKER_JOBS_PATH_V1, job)).json()).toEqual({
                ok: true, result: { text: 'Approved text', labels: ['fixture-grant'] },
            });

            const sessionId = 'calling-session';
            const refusedSessionWrite = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs, entries: [entry], actionId, sessionId, input: { text: 'Session write' },
            });
            if (!refusedSessionWrite) throw new Error('Expected App to sign the Session write');
            expect((await send(BROKER_JOBS_PATH_V1, refusedSessionWrite)).json()).toMatchObject({
                ok: false, errorCode: 'broker_operation_unavailable',
            });
            expect(runs).toEqual(['Approved text']);

            const oauthHeader = { entryVersion: 1, authenticationModeId: 'token', destination: null,
                ref: entry.signedEntry.entry.ref, settings: { clientId: 'fixture' } };
            tokenDeclaredOAuth = true;
            const forged = await prepareInstalledBrokerEntry(authority, {
                brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                entry: { ...oauthHeader, entryId: randomUUID() },
                secret: { credentialValues: { label: 'unverified' }, configurationValues: {} },
            });
            if (!forged) throw new Error('Expected to sign a detached envelope without OAuth completion');
            expect((await send(BROKER_ENTRIES_PATH_V1, forged.enrollment)).statusCode).toBe(403);
            expect((await send(BROKER_JOBS_PATH_V1, shorterLifetime)).statusCode).toBe(403);
            const oauthEntry = await prepareInstalledBrokerOAuthEntry(authority, {
                brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                callbackUrl: brokerCallbackUrl, appCallbackUrl, authorizeOrigin: 'https://plugin-provider.example.test',
                entry: { ...oauthHeader, entryId: randomUUID() },
                configurationValues: {},
            });
            if (!oauthEntry) throw new Error('Expected the fake plugin OAuth attempt');
            await postThroughAppReturn(oauthEntry, async payload => {
                const response = await send(BROKER_ENTRIES_PATH_V1, payload);
                if ('returnValue' in payload) {
                    expect(response.json()).toMatchObject({ installation: { subject: 'test-organization' } });
                    expect(response.body).not.toContain('Private fixture name');
                }
                return response;
            }, url => broker.app.inject({ method: 'GET', url }));
            tokenDeclaredOAuth = false;
            const expired = await makeEntry('expired-grant');
            await broker.close();
            currentKey = rotatedKey;
            broker = await start();
            const renewedRead = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs, entries: [expired], actionId: readId, sessionId, input: { text: 'Read an expired grant' },
            });
            if (!renewedRead) throw new Error('Expected App to sign the read');
            expect((await send(BROKER_JOBS_PATH_V1, renewedRead)).json()).toEqual({
                ok: true, result: { text: 'Read an expired grant', labels: ['renewed-grant'] },
            });
            expect(fixtureRenewals).toBe(1);
            const renewedBinding = await storage.database.query('SELECT envelope FROM broker_credential_binding WHERE entry_digest = $1',
                [expired.entryDigest]);
            expect(renewedBinding.rows).toMatchObject([{ envelope: { keyId: rotatedKey.keyId } }]);
            const readLedger = await storage.database.query('SELECT operation_id FROM broker_operation WHERE operation_id = $1',
                [renewedRead.press.request.operationId]);
            expect(readLedger.rows).toEqual([]);

            const entries = [entry];
            for (let count = 1; count < 20; count++) entries.push(await makeEntry());
            const homeApi = createAuthenticatedTestApp();
            const origin = 'https://plugin-broker.example.test';
            let relays = 0;
            const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
                const url = new URL(String(target));
                expect(url.origin).toBe(origin);
                relays += 1;
                const result = await broker.app.inject({
                    method: 'POST', url: url.pathname, headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body),
                });
                return new Response(result.body, { status: result.statusCode });
            });
            const queries = vi.spyOn(Pool.prototype, 'query');
            try {
                registerHomeBrokerRoutes(homeApi);
                const fromHome = (payload: object) => homeApi.inject({
                    method: 'POST', url: HOME_BROKER_JOBS_PATH_V1,
                    headers: { 'x-test-user-id': accountId }, payload,
                });
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', '');
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', '');
                expect((await fromHome(job)).statusCode).toBe(503);
                expect(relays).toBe(0);
                expect(queries.mock.calls).toHaveLength(0);
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', token);
                const launch = await prepareInstalledSealedResultBrokerPress(authority, {
                    brokerId, proofLifetimeMs, entries: [entry], actionId: readId, operationId: randomUUID(),
                    wrappingKey: { keyId: currentKey.keyId, publicKey: encodeBase64(currentKey.publicKey, 'base64url') },
                    input: { text: 'Confidential launch' },
                });
                if (!launch) throw new Error('Expected the installed App to prepare the sealed launch');
                try {
                    const response = await fromHome(launch.job);
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.body).not.toContain('Confidential launch');
                    const answer = BrokerPersonJobSealedAnswerV1Schema.parse(response.json().result);
                    expect(launch.openResult(answer)).toEqual({ result: { text: 'Confidential launch', labels: ['fixture-grant'] } });
                } finally {
                    launch.close();
                }
                for (const operation of [{ id: actionId, statements: 3, providerCalls: 1 }, { id: readId, statements: 1, providerCalls: 0 }]) {
                    for (const count of [2, 20]) {
                        const signed = await prepareInstalledBrokerPress(authority, {
                            brokerId, proofLifetimeMs, entries: entries.slice(0, count), actionId: operation.id, input: { text: 'Counted approval' },
                        });
                        if (!signed) throw new Error('Expected App to sign the counted entry set');
                        queries.mockClear();
                        const beforeRelays = relays;
                        const beforeProvider = providerRequests.length;
                        const response = await fromHome(signed);
                        expect(response.statusCode).toBe(200);
                        expect(response.json()).toEqual({ ok: true, result: { text: 'Counted approval', labels: Array(count).fill('fixture-grant') } });
                        expect(relays - beforeRelays).toBe(1);
                        expect(providerRequests.length - beforeProvider).toBe(operation.providerCalls);
                        expect(queries.mock.calls).toHaveLength(operation.statements);
                    }
                }
            } finally {
                queries.mockRestore();
                relay.mockRestore();
                vi.unstubAllEnvs();
                await homeApi.close();
            }
            expect(runs.splice(1)).toEqual(['Counted approval', 'Counted approval']);

            const staleEntry = await makeEntry('expired-grant');
            const staleRead = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs, entries: [staleEntry], actionId: readId, input: { text: 'Read the old row' },
            });
            const renewingRead = await prepareInstalledBrokerPress(authority, {
                brokerId, proofLifetimeMs, entries: [staleEntry], actionId: readId, input: { text: 'Save the new row' },
            });
            if (!staleRead || !renewingRead) throw new Error('Expected App to sign both reads');
            const readStaleRow = Promise.withResolvers<void>();
            const releaseStaleRow = Promise.withResolvers<void>();
            // Pause delivery of one real query result after the database has returned the old version.
            const query = Pool.prototype.query;
            const stalledQuery = vi.spyOn(Pool.prototype, 'query').mockImplementationOnce((async function (this: Pool, sql: string, values: unknown[]) {
                expect(sql).toContain('entry_digest = ANY');
                const result = await query.bind(this)(sql, values);
                readStaleRow.resolve();
                await releaseStaleRow.promise;
                return result;
            }) as typeof query);
            const staleReply = send(BROKER_JOBS_PATH_V1, staleRead);
            try {
                expect(await Promise.race([readStaleRow.promise.then(() => 'stalled'), staleReply.then(reply => reply.json())])).toBe('stalled');
                expect((await send(BROKER_JOBS_PATH_V1, renewingRead)).json()).toMatchObject({
                    ok: true, result: { labels: ['renewed-grant'] },
                });
                releaseStaleRow.resolve();
                expect((await staleReply).json()).toMatchObject({
                    ok: true, result: { labels: ['renewed-grant'] },
                });
                expect(fixtureRenewals).toBe(2);
                expect(stalledQuery.mock.calls.filter(([sql]) => typeof sql === 'string' && sql.includes('WHERE pin.entry_digest = ANY'))).toHaveLength(3);
            } finally {
                releaseStaleRow.resolve();
                await Promise.allSettled([staleReply]);
                stalledQuery.mockRestore();
            }

            const beforeOutboundProbes = providerRequests.length;
            for (const endpoint of [
                'https://127.0.0.1/post', 'https://10.0.0.1/post', 'https://169.254.169.254/post',
                'https://private-dns.example.test/post', 'https://plugin-provider.example.test/redirect',
            ]) {
                const signed = await prepareInstalledBrokerPress(authority, {
                    brokerId, proofLifetimeMs, entries: [entry], actionId, input: { text: 'Address policy', endpoint },
                });
                if (!signed) throw new Error('Expected App to sign the outbound operation');
                expect.soft((await send(BROKER_JOBS_PATH_V1, signed)).json()).toMatchObject({ ok: false });
            }
            expect(providerRequests.slice(beforeOutboundProbes)).toEqual(['https://plugin-provider.example.test/redirect']);

            const snapshot = await storage.database.dumpDataDir('none', true);
            const restoredAt = Date.now();
            const clock = vi.spyOn(Date, 'now').mockReturnValue(restoredAt - 1);
            try {
                const beforeRestore = await prepareInstalledBrokerPress(authority, {
                    brokerId, proofLifetimeMs, entries: [entry], actionId, input: { text: 'Original approval' },
                });
                if (!beforeRestore) throw new Error('Expected the original App press');
                const withdrawn = await prepareInstalledBrokerWithdrawal(authority, {
                    brokerId, proofLifetimeMs, entry,
                    wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                });
                if (!withdrawn) throw new Error('Expected the App to sign withdrawal after the backup');
                expect((await send(BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawn)).statusCode).toBe(200);
                await broker.close();
                restoredStorage = await createBrokerTestDatabase(snapshot);
                const restoredBinding = await restoredStorage.database.query(
                    'SELECT withdrawn FROM broker_credential_binding WHERE entry_digest = $1', [entry.entryDigest],
                );
                expect(restoredBinding.rows).toEqual([{ withdrawn: false }]);
                broker = await start(restoredAt, restoredStorage.url);
                clock.mockReturnValue(restoredAt + ACCOUNT_DIRECTORY_ASSERTION_CLOCK_SKEW_MS + 1);
                for (const original of [beforeRestore, job]) {
                    const stale = await send(BROKER_JOBS_PATH_V1, original);
                    expect.soft(stale.statusCode).toBe(403);
                    expect.soft(stale.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_unavailable' });
                }
                expect.soft(runs).toEqual(['Approved text']);

                const fresh = await prepareInstalledBrokerPress(authority, {
                    brokerId, proofLifetimeMs, entries: entries.slice(1, 2), actionId, input: { text: 'Fresh approval' },
                });
                if (!fresh) throw new Error('Expected the new App press');
                expect.soft((await send(BROKER_JOBS_PATH_V1, fresh)).json()).toEqual({
                    ok: true, result: { text: 'Fresh approval', labels: ['fixture-grant'] },
                });
                expect.soft(runs).toEqual(['Approved text', 'Fresh approval']);

                const original = entries[1]!;
                const foreign = await prepareInstalledBrokerEntry(authority, {
                    brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                    entry: { ...readBrokerEntryHeaderV1(original.signedEntry.entry), entryId: randomUUID(), replaces: original.entryDigest,
                        ref: { service: { pluginId, localId: 'fixture' }, accountId: 'other-fixture-ref' } },
                    secret: { credentialValues: { label: 'other-grant' }, configurationValues: {} },
                });
                if (!foreign) throw new Error('Expected App enrollment');
                expect((await send(BROKER_ENTRIES_PATH_V1, foreign.enrollment)).statusCode).toBe(403);

                const replacement = await makeEntry('replacement-grant', original.entryDigest);
                expect((await send(BROKER_ENTRIES_PATH_V1, replacement.enrollment)).json()).toEqual({
                    ok: true, entryDigest: replacement.entryDigest,
                });
                const kept = BrokerConnectedAccountCredentialV1Schema.parse({
                    v: 1, entryDigest: replacement.entryDigest,
                    signedEntry: { entry: replacement.enrollment.entry, signature: replacement.enrollment.signature },
                });
                expect(kept.completion).toBeUndefined();
                const stale = await prepareInstalledBrokerPress(authority, {
                    brokerId, proofLifetimeMs, entries: [original], actionId: readId, input: { text: 'Old entry' },
                });
                const current = await prepareInstalledBrokerPress(authority, {
                    brokerId, proofLifetimeMs, entries: [replacement], actionId: readId, input: { text: 'Current entry' },
                });
                if (!stale || !current) throw new Error('Expected App presses');
                expect((await send(BROKER_JOBS_PATH_V1, stale)).statusCode).toBe(403);
                expect((await send(BROKER_JOBS_PATH_V1, current)).json()).toEqual({
                    ok: true, result: { text: 'Current entry', labels: ['replacement-grant'] },
                });
            } finally {
                clock.mockRestore();
            }
        } finally {
            await broker.close();
            await restoredStorage?.close();
            await storage.close();
            await homeDb.close();
        }
    });

    async function startSealedPressFixture() {
        const storage = await createBrokerTestDatabase();
        const homeId = 'sealed-home';
        const brokerId = 'sealed-broker';
        const token = randomBytes(32).toString('base64url');
        const recipient = await createXWingDraft11Recipient(randomBytes(32));
        const key = { keyId: 'sealed-key', publicKey: recipient.publicKey, privateKey: recipient.secretKey };
        const wrappingKey = { keyId: key.keyId, publicKey: encodeBase64(key.publicKey, 'base64url') };
        const pluginId = 'test.sealed-fixture';
        const publishId = formatQualifiedPluginActionId({ pluginId, localId: 'publish' });
        const previousId = formatQualifiedPluginActionId({ pluginId, localId: 'previous' });
        const inputSchema = z.strictObject({ text: z.string() });
        const authenticationModeIds = { fixture: ['token'] };
        // What the store holds while the provider is working: the progress record of the running job.
        const recordsAtProvider: string[] = [];
        const readRecords = async () => JSON.stringify((await storage.database.query('SELECT * FROM broker_operation')).rows);
        const broker = await createPrivateDeploymentBroker({
            databaseUrl: storage.url, brokerId, key, proofLifetimeMs: configuredProofLifetimeMs,
            submissionTokens: [{ homeId, token }], resolveProviderAddresses,
            async fetchProvider() {
                recordsAtProvider.push(await readRecords());
                return Response.json({ accepted: true });
            },
            hostedContributions: [{
                pluginId,
                operations: [defineBrokerHostedOperation({
                    id: 'publish', actionId: publishId, inputSchema, effect: 'write', authenticationModeIds,
                    async run({ credentials, http, signal, publishProgress }) {
                        const answer = { launch: `private-launch-${credentials[0]?.grant}` };
                        await publishProgress(answer);
                        await http.request({ url: 'https://plugin-provider.example.test/post', method: 'POST', redirect: 'error' }, { signal });
                        return answer;
                    },
                }), defineBrokerHostedOperation({
                    id: 'previous', actionId: previousId, inputSchema, effect: 'read', authenticationModeIds,
                    async run({ input, readRetainedResult }) {
                        return { previous: await readRetainedResult(input.text) ?? null };
                    },
                })],
                readCredentialLifecycle(service: string, mode: string) {
                    if (service !== 'fixture' || mode !== 'token') return;
                    return {
                        async materialize({ credentialValues }: { credentialValues: Readonly<Record<string, string | null>> }) {
                            return credentialValues.label ?? '';
                        },
                        async refresh() {
                            throw new PluginError({ code: 'reconnect_required', message: 'This fixture credential does not renew' });
                        },
                    };
                },
            }],
        });
        const send = (url: string, payload: object) => broker.app.inject({
            method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload,
        });
        const connect = async (accountId: string) => {
            const authority = { homeId, accountId, isCurrent: () => true, credentials: {
                token: createAppTokenFixture(accountId, { currentAccount: true }), secret: encodeBase64(randomBytes(32), 'base64url'),
            } };
            const entry = await prepareInstalledBrokerEntry(authority, {
                brokerId, wrappingKey,
                entry: { entryId: randomUUID(), entryVersion: 1, authenticationModeId: 'token', destination: null, settings: {},
                    ref: { service: { pluginId, localId: 'fixture' }, accountId: `${accountId}-ref` } },
                secret: { credentialValues: { label: `${accountId}-grant` }, configurationValues: {} },
            });
            if (!entry) throw new Error('Expected App enrollment');
            const enrolled = await send(BROKER_ENTRIES_PATH_V1, entry.enrollment);
            expect(enrolled.statusCode, enrolled.body).toBe(201);
            const press = { brokerId, proofLifetimeMs: configuredProofLifetimeMs, entries: [entry] };
            return {
                async sealed(operationId: string, text: string) {
                    const prepared = await prepareInstalledSealedResultBrokerPress(authority, {
                        ...press, wrappingKey, actionId: publishId, operationId, input: { text },
                    });
                    if (!prepared) throw new Error('Expected the App to prepare the sealed press');
                    return prepared;
                },
                async readPrevious(operationId: string) {
                    const prepared = await prepareInstalledBrokerPress(authority, { ...press, actionId: previousId, input: { text: operationId } });
                    if (!prepared) throw new Error('Expected the App to sign the read');
                    return prepared;
                },
            };
        };
        return { homeId, token, key, broker, send, connect, recordsAtProvider, readRecords,
            async close() {
                await broker.close();
                await storage.close();
            } };
    }

    it('refuses a sealed press whose answer key the Home removed or replaced, before any provider call', async () => {
        const fixture = await startSealedPressFixture();
        try {
            const owner = await fixture.connect('sealed-owner');
            const launch = await owner.sealed(randomUUID(), 'Open the document');
            try {
                const { press, input } = launch.job;
                const homeAnswerKey = randomBytes(32);
                const tampered = {
                    removed: { press, input },
                    replaced: { press, input, sealedInput: await sealBrokerEntrySecret(fixture.key,
                        createBrokerPressSealContextV1(press.request, fixture.key.keyId), encodeBase64(homeAnswerKey, 'base64url')) },
                };
                for (const [change, job] of Object.entries(tampered)) {
                    const response = await fixture.send(BROKER_JOBS_PATH_V1, job);
                    expect.soft(response.statusCode, change).toBe(403);
                    expect.soft(response.json(), change).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    expect.soft(response.body, change).not.toContain('private-launch');
                }
                expect.soft(fixture.recordsAtProvider).toEqual([]);
                expect.soft(await fixture.readRecords()).toBe('[]');

                // The same press runs once its own key is back, so only the change was refused.
                const response = await fixture.send(BROKER_JOBS_PATH_V1, launch.job);
                expect(response.statusCode, response.body).toBe(200);
                expect(launch.openResult(response.json().result)).toEqual({ result: { launch: 'private-launch-sealed-owner-grant' } });
                expect(fixture.recordsAtProvider).toHaveLength(1);
            } finally {
                launch.close();
            }
        } finally {
            await fixture.close();
        }
    });

    it('keeps a sealed press and its retained answer from another Account', async () => {
        const homeDb = await createLightSqliteHarness({ tempDirPrefix: 'broker-sealed-press-' });
        const fixture = await startSealedPressFixture();
        const homeApi = createAuthenticatedTestApp();
        const origin = 'https://sealed-broker.example.test';
        let relays = 0;
        const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
            const url = new URL(String(target));
            expect(url.origin).toBe(origin);
            relays += 1;
            const result = await fixture.broker.app.inject({
                method: 'POST', url: url.pathname, headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body),
            });
            return new Response(result.body, { status: result.statusCode });
        });
        const prepared: { close(): void }[] = [];
        try {
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', origin);
            vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', fixture.token);
            registerHomeBrokerRoutes(homeApi);
            const fromHome = (accountId: string, payload: object) => homeApi.inject({
                method: 'POST', url: HOME_BROKER_JOBS_PATH_V1, headers: { 'x-test-user-id': accountId }, payload,
            });
            const owner = await fixture.connect('sealed-owner');
            const other = await fixture.connect('sealed-other');
            const operationId = randomUUID();
            const launch = await owner.sealed(operationId, 'Open the document');
            prepared.push(launch);
            const expected = { result: { launch: 'private-launch-sealed-owner-grant' } };
            const answer = await fromHome('sealed-owner', launch.job);
            expect(answer.statusCode, answer.body).toBe(200);
            expect.soft(launch.openResult(answer.json().result)).toEqual(expected);
            expect(fixture.recordsAtProvider).toHaveLength(1);
            for (const record of [...fixture.recordsAtProvider, await fixture.readRecords()]) {
                expect.soft(record).toContain('sealedAnswer');
                expect.soft(record).not.toContain('private-launch');
            }

            const beforeReplay = relays;
            const replayed = await fromHome('sealed-other', launch.job);
            expect.soft(replayed.statusCode).toBe(403);
            expect.soft(replayed.json()).toEqual({ ok: false, error: 'broker_signer_unavailable', errorCode: 'broker_signer_unavailable' });
            expect.soft(relays).toBe(beforeReplay);

            const { request, signature } = launch.job.press;
            const claimed = await fromHome('sealed-other', { ...launch.job, press: {
                request: { ...request, requester: { ...request.requester, accountId: 'sealed-other' } }, signature,
            } });
            expect.soft(claimed.statusCode).toBe(403);
            expect.soft(claimed.json()).toEqual({ ok: false, error: 'broker_signer_unavailable', errorCode: 'broker_signer_unavailable' });

            // Its own valid press under the same operation must not be answered with the retained result.
            const sameOperation = await other.sealed(operationId, 'Open the document');
            prepared.push(sameOperation);
            const retained = await fromHome('sealed-other', sameOperation.job);
            expect.soft(retained.statusCode).toBe(409);
            expect.soft(retained.json()).toEqual({ ok: false, error: 'broker_operation_unavailable', errorCode: 'broker_operation_unavailable' });

            // An operation may read an earlier result by its id. It finds only the sealed answer.
            const previous = await fromHome('sealed-other', await other.readPrevious(operationId));
            expect(previous.statusCode, previous.body).toBe(200);
            expect.soft(previous.body).not.toContain('private-launch');
            expect.soft(sameOperation.openResult(previous.json().result.previous)).toBeNull();

            expect.soft(fixture.recordsAtProvider).toHaveLength(1);
            const again = await fromHome('sealed-owner', launch.job);
            expect.soft(again.json()).toEqual(answer.json());
            expect.soft(launch.openResult(again.json().result)).toEqual(expected);
            expect.soft(fixture.recordsAtProvider).toHaveLength(1);
        } finally {
            for (const press of prepared) press.close();
            relay.mockRestore();
            vi.unstubAllEnvs();
            await homeApi.close();
            await fixture.close();
            await homeDb.close();
        }
    });

    it('requires an owner press for the exact entry and input, executes once, and replays the result', async () => {
        const submitToken = randomBytes(32).toString('base64url');
        const home = await createLightSqliteHarness({
            initAuth: true,
            tempDirPrefix: 'broker-signed-job-',
            env: {
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN: 'https://broker.example.test',
                HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN: submitToken,
            },
        });
        try {
            const homeId = await readCurrentServerIdentityId();
            const origin = readPrivateDeploymentBrokerOrigin(home.envBase);
            const bearer = home.envBase.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN;
            if (!homeId || !origin || !bearer) throw new Error('Home fixture missing identity or Broker settings');

            const brokerDb = await createBrokerTestDatabase();
            try {
                const brokerId = 'private-broker';
                const keyId = 'broker-signed-job-key';
                const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
                const recoverySecret = randomBytes(32);
                const ownerSigningPublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
                const { id: accountId } = await db.account.create({
                    data: { encryptionMode: 'e2ee', pqSigningPublicKey: Buffer.from(ownerSigningPublicKey) },
                });
                const { id: otherAccountId } = await db.account.create({ data: { encryptionMode: 'e2ee' } });
                const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
                const otherToken = await createAccountTokenForTests(otherAccountId, { kind: 'account', authority: 'present_user' });
                const installedAuthority = (secret: Uint8Array) => ({
                    homeId, accountId, isCurrent: () => true,
                    credentials: { token, secret: encodeBase64(secret, 'base64url') },
                });
                const sign = async (value: unknown, secret: Uint8Array = recoverySecret) => {
                    const signature = await signInstalledPrivateBrokerProof(installedAuthority(secret), null, bytes(value));
                    if (!signature) throw new Error('Expected the installed App signer');
                    return signature;
                };
                const entryHeader = {
                    entryId: randomUUID(), entryVersion: 1,
                    ref: { service: { pluginId: SOCIAL_PLUGIN_ID, localId: 'x' }, accountId: 'connected-x' },
                    authenticationModeId: 'oauth', destination: null, settings: { clientId: 'fixture-client' },
                };
                const sealEntry = async (accessToken: string, entryId = entryHeader.entryId, secret = recoverySecret) => {
                    const selected = await prepareInstalledBrokerOAuthEntry(installedAuthority(secret), {
                        brokerId, wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                        callbackUrl: brokerCallbackUrl, appCallbackUrl, authorizeOrigin: 'https://x.com',
                        entry: { ...entryHeader, entryId, settings: { clientId: accessToken } },
                        configurationValues: { clientSecret: 'fixture-client-secret' },
                    });
                    if (!selected) throw new Error('Expected App to prepare the entry');
                    return selected;
                };
                const enrolled = await sealEntry('fixture-x-access-token');
                const different = await sealEntry('fixture-different-access-token');
                const otherEntry = await sealEntry('fixture-other-access-token', randomUUID());
                const rotatedKey = randomBytes(32);
                const entryByAnotherOwner = await sealEntry('fixture-other-owner-access-token', randomUUID(), rotatedKey);
                const actionId = formatQualifiedPluginActionId({ pluginId: SOCIAL_PLUGIN_ID, localId: SOCIAL_ACTIONS.publish });
                const input = { parts: [{ text: 'Approved post' }] };
                const signPress = async (entryDigest: string, signer?: Uint8Array) => {
                    const issuedAt = Date.now();
                    const request = {
                        v: 1, brokerId, homeId, entries: [{ entryDigest }], actionId,
                        inputDigest: computeActionInputApprovalDigestV1(actionId, input),
                        requester: { accountId, sessionId: null }, operationId: randomUUID(), issuedAt,
                        expiresAt: issuedAt + configuredProofLifetimeMs,
                    };
                    return { request, signature: await sign({ domain: 'happier:broker:press:v1', request }, signer) };
                };
                const pressSelected = (entry: SelectedBrokerEntry = enrolled, secret = recoverySecret) => prepareInstalledBrokerPress(
                    installedAuthority(secret), { brokerId, proofLifetimeMs: configuredProofLifetimeMs, entries: [entry], actionId, input },
                );
                const withdrawSelected = (entry: SelectedBrokerEntry = enrolled) => prepareInstalledBrokerWithdrawal(
                    installedAuthority(recoverySecret), {
                        brokerId, proofLifetimeMs: configuredProofLifetimeMs, entry,
                        wrappingKey: { keyId, publicKey: encodeBase64(publicKey, 'base64url') },
                    },
                );
                const swapped = { signedEntry: otherEntry.signedEntry, entryDigest: enrolled.entryDigest };
                expect(await pressSelected(swapped)).toBeNull();
                expect(await withdrawSelected(swapped)).toBeNull();

                const providerRequests: { url: string; method: string | undefined; authorization: string | null; body: unknown }[] = [];
                const broker = await createPrivateDeploymentBroker({
                    databaseUrl: brokerDb.url, brokerId, proofLifetimeMs: configuredProofLifetimeMs, key: { keyId, publicKey, privateKey },
                    submissionTokens: [{ homeId, token: submitToken }],
                    resolveProviderAddresses, oauthCallbackUrl: brokerCallbackUrl, oauthAppCallbackUrl: appCallbackUrl,
                    fetchProvider: async (target, init) => {
                        const url = new URL(String(target));
                        const raw = init?.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init?.body);
                        if (url.pathname.endsWith('/oauth2/token')) return Response.json({
                            access_token: new URLSearchParams(raw).get('code'), refresh_token: 'fixture-refresh-token', expires_in: 3600,
                        });
                        if (url.pathname.endsWith('/users/me')) return Response.json({ data: { id: 'fixture-x-user', username: 'fixture-x', name: 'Fixture X' } });
                        const body = JSON.parse(raw);
                        providerRequests.push({
                            url: String(target), method: init?.method,
                            authorization: new Headers(init?.headers).get('authorization'), body,
                        });
                        if (body.text === 'Lost reply') throw new Error('Provider response lost after dispatch');
                        return Response.json({ data: { id: 'fixture-x-post' } }, { status: 201 });
                    },
                });
                const homeApi = createAuthenticatedTestApp({ authentication: 'real' });
                let relays = 0;
                const relay = vi.spyOn(globalThis, 'fetch').mockImplementation(async (target, init) => {
                    const url = new URL(String(target));
                    expect(url.origin).toBe(origin);
                    relays += 1;
                    const result = await broker.app.inject({ method: 'POST', url: url.pathname,
                        headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
                    return new Response(result.body, { status: result.statusCode });
                });
                try {
                    registerHomeBrokerRoutes(homeApi);
                    const send = (path: string, payload: object) => broker.app.inject({
                        method: 'POST', url: new URL(path, origin).pathname,
                        headers: { authorization: `Bearer ${bearer}` }, payload,
                    });
                    const fromHome = (url: string, payload: object, bearer = token) => homeApi.inject({
                        method: 'POST', url, headers: { authorization: `Bearer ${bearer}` }, payload,
                    });
                    const wrongHomeAccount = await fromHome(HOME_BROKER_ENTRIES_PATH_V1, enrolled.enrollment, otherToken);
                    expect.soft(wrongHomeAccount.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    expect(relays).toBe(0);
                    const substituted = await fromHome(HOME_BROKER_ENTRIES_PATH_V1, {
                        ...enrolled.enrollment, sealedSecret: otherEntry.enrollment.sealedSecret,
                    });
                    expect.soft(substituted.statusCode, 'detached envelope mismatches its signed digest').toBe(403);
                    const activate = (entry: typeof enrolled) => postThroughAppReturn(entry,
                        payload => fromHome(HOME_BROKER_ENTRIES_PATH_V1, payload), url => broker.app.inject({ method: 'GET', url }));
                    await activate(enrolled);
                    const replaced = await fromHome(HOME_BROKER_ENTRIES_PATH_V1, different.enrollment);
                    expect.soft(replaced.statusCode, 'occupied entry ID').toBe(403);
                    await activate(entryByAnotherOwner);
                    // The App can't tell a former key of this person from a foreign one. The service knows which keys it let take over.
                    for (const foreign of [await pressSelected(enrolled, rotatedKey), await pressSelected(entryByAnotherOwner)]) {
                        if (!foreign) throw new Error('Expected a signed press');
                        expect((await fromHome(HOME_BROKER_JOBS_PATH_V1, foreign)).json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    }

                    const reference = { v: 1, kind: 'broker', brokerId, entryId: entryHeader.entryId,
                        entryVersion: entryHeader.entryVersion, entryDigest: enrolled.entryDigest };
                    await db.savedSecretResource.create({
                        data: {
                            id: entryHeader.entryId, ownerAccountId: accountId, displayName: 'X', kind: 'token',
                            encryptionMode: 'e2ee', storedContent: JSON.stringify(reference),
                        },
                    });

                    const sendJob = (payload: object) => send('/v1/private/broker/jobs', payload);
                    const signStartedAt = performance.now();
                    const approved = await pressSelected();
                    if (!approved) throw new Error('Expected App to sign the selected entry');
                    const signingMs = performance.now() - signStartedAt;
                    const signedBytes = Buffer.byteLength(JSON.stringify(approved));
                    const inputBytes = Buffer.byteLength(JSON.stringify(approved.input));
                    console.info('Warm signed text press', {
                        signatureBytes: Buffer.byteLength(approved.press.signature), signedBytes, addedBytes: signedBytes - inputBytes, signingMs,
                    });
                    const { press } = approved;
                    const differentPress = await signPress(different.entryDigest);
                    for (const [label, payload] of [
                        ['Home bearer alone', { input }],
                        ['changed input', { press, input: { parts: [{ text: 'Changed post' }] } }],
                        ['another signed entry under the same ID', { press: differentPress, input }],
                    ] as const) {
                        const refused = await sendJob(payload);
                        expect.soft(refused.statusCode, label).toBe(403);
                        expect.soft(refused.json(), label).toEqual({
                            ok: false, error: 'broker_operation_unavailable', errorCode: 'broker_operation_unavailable',
                        });
                        expect(providerRequests, label).toHaveLength(0);
                    }

                    const wrongSigner = await sendJob({ press: await signPress(enrolled.entryDigest, rotatedKey), input });
                    expect.soft(wrongSigner.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    const wrongEntry = await sendJob({ press: await signPress(entryByAnotherOwner.entryDigest, recoverySecret), input });
                    expect.soft(wrongEntry.json()).toMatchObject({ ok: false, errorCode: 'broker_signer_unavailable' });
                    expect(providerRequests).toHaveLength(0);

                    const first = await fromHome(HOME_BROKER_JOBS_PATH_V1, approved);
                    expect.soft(first.statusCode, 'valid press').toBe(200);
                    expect.soft(first.json()).toMatchObject({ ok: true, result: { status: 'published', posts: [expect.objectContaining({ id: 'fixture-x-post' })] } });
                    expect.soft(providerRequests).toEqual([{
                        url: 'https://api.x.com/2/tweets', method: 'POST',
                        authorization: 'Bearer fixture-x-access-token', body: { text: 'Approved post' },
                    }]);
                    const repeated = await fromHome(HOME_BROKER_JOBS_PATH_V1, approved);
                    expect.soft(repeated.statusCode, 'replayed press').toBe(200);
                    expect.soft(repeated.json()).toEqual(first.json());
                    expect.soft(providerRequests).toHaveLength(1);
                    const lostReply = await prepareInstalledBrokerPress(installedAuthority(recoverySecret), {
                        brokerId, proofLifetimeMs: configuredProofLifetimeMs, entries: [enrolled], actionId,
                        input: { parts: [{ text: 'Lost reply' }] },
                    });
                    if (!lostReply) throw new Error('Expected a signed press for the lost-reply case');
                    for (const approval of [lostReply, lostReply]) {
                        const response = await fromHome(HOME_BROKER_JOBS_PATH_V1, approval);
                        expect.soft(response.statusCode).toBe(409);
                        expect.soft(response.json()).toMatchObject({ ok: false, errorCode: 'broker_operation_outcome_uncertain' });
                        expect.soft(providerRequests).toHaveLength(2);
                    }
                    const withdrawal = await withdrawSelected();
                    if (!withdrawal) throw new Error('Expected App to sign withdrawal');
                    const { answerKey: _answerKey, ...legacy } = withdrawal.request;
                    const legacyReply = await fromHome(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, {
                        request: legacy, signature: await sign({ domain: 'happier:broker:withdrawal:v1', request: legacy }),
                    });
                    expect(legacyReply.statusCode, legacyReply.body).toBe(403);
                    expect(legacyReply.json()).toMatchObject({ ok: false, errorCode: 'client_update_required' });
                    expect((await brokerDb.database.query('SELECT withdrawn FROM broker_credential_binding WHERE entry_digest = $1',
                        [enrolled.entryDigest])).rows).toEqual([{ withdrawn: false }]);

                    const withdrawn = await fromHome(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal);
                    expect.soft(withdrawn.statusCode, 'signed withdrawal').toBe(200);
                    const application = installedAuthority(recoverySecret);
                    expect(await verifyInstalledBrokerWithdrawalReceipt(application, withdrawal, withdrawn.json())).toBe(true);
                    const replayed = await fromHome(HOME_BROKER_WITHDRAW_ENTRY_PATH_V1, withdrawal);
                    expect(replayed.statusCode, replayed.body).toBe(200);
                    expect(replayed.json()).toEqual(withdrawn.json());
                    const another = await withdrawSelected();
                    if (!another) throw new Error('Expected App to sign another withdrawal');
                    expect(await verifyInstalledBrokerWithdrawalReceipt(application, another, replayed.json())).toBe(false);
                    const newPress = await pressSelected();
                    if (!newPress) throw new Error('Expected a new App press');
                    const afterWithdrawal = await fromHome(HOME_BROKER_JOBS_PATH_V1, newPress);
                    expect.soft(afterWithdrawal.json()).toMatchObject({ ok: false, errorCode: 'broker_credential_withdrawn' });
                    expect.soft(providerRequests).toHaveLength(2);
                    const { rows } = await brokerDb.database.query('SELECT envelope FROM broker_credential_binding WHERE resource_id = $1',
                        [entryHeader.entryId]);
                    expect.soft(rows).toEqual([{ envelope: null }]);

                } finally {
                    relay.mockRestore();
                    await homeApi.close();
                    await broker.close();
                }
            } finally {
                await brokerDb.close();
            }
        } finally {
            await home.close();
        }
    });
});
