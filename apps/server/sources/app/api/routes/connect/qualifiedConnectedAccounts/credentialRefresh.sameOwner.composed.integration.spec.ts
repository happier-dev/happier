import '../../../../../../../cli/src/testkit/http/vendorNetworkGuard';

import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { ApiClient } from '../../../../../../../cli/src/api/api';
import { acquireQualifiedConnectedAccountRefreshLeaseV4, readQualifiedConnectedAccountCredentialV4 } from '../../../../../../../cli/src/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '../../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { createAccountSettingsConnectedAccountSecrets, createQualifiedConnectedAccountDaemonPersistence } from '../../../../../../../cli/src/daemon/connectedServices/qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '../../../../../../../cli/src/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { refreshQualifiedConnectedAccount } from '../../../../../../../cli/src/daemon/connectedServices/refresh/refreshQualifiedConnectedAccount';
import type { StoredCredentials } from '../../../../../../../cli/src/persistence';
import { createAdmittedPluginRuntimeFixture } from '../../../../../../../cli/src/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKey } from '../../../../../../../cli/src/settings/accountSettings/accountSettingsScopeKey';
import { createDeferred } from '../../../../../../../cli/src/testkit/async/deferred';
import { withAuthenticatedTestApp } from '../../../testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from '../../account/registerAccountEncryptionRoutes';
import { mutateQualifiedConnectedServiceCredential } from './credentialRepository';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from './registerQualifiedConnectedAccountCredentialRoutesV4';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-same-owner-refresh-',
        initAuth: true,
        initEncrypt: true,
        env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_CREDENTIALS_AT_REST: 'none',
        },
    });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('renews once for two requester Sessions using the same daemon lease owner and Home Account', async () => {
    const home = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
    const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
    const created = await mutateQualifiedConnectedServiceCredential({
        accountId: home.id, ref, expectedCredentialRevision: null, authenticationModeId: 'oauth',
        content: { t: 'plain', v: { v: 1, values: { accessToken: 'synthetic-old', refreshToken: 'synthetic-single-use',
            idToken: 'synthetic-id', providerAccountId: 'work', expiresAtMs: '1' } } },
        metadata: { providerIdentity: { accountId: 'work' }, scopes: [] },
    });
    if (created.status !== 'written') throw new Error('Credential fixture could not be written');
    const runtime = await createAdmittedPluginRuntimeFixture({
        happyHomeDir: join(harness.baseDir, 'daemon'),
        runtimeOptions: { pluginIds: [ref.service.pluginId] },
    });

    try {
        await withAuthenticatedTestApp(app => {
            registerAccountEncryptionRoutes(app);
            registerQualifiedConnectedAccountCredentialRoutesV4(app);
        }, async app => {
            const serverUrl = await app.listen({ host: '127.0.0.1', port: 0 });
            await runWithServerHttpBaseUrl(serverUrl, async () => {
                const firstVendorCall = createDeferred();
                const releaseVendor = createDeferred();
                const secondVendorCall = createDeferred();
                const secondSeal = createDeferred();
                let secondLeaseRequested = false;
                let vendorCalls = 0;
                const homeFetch = globalThis.fetch;
                vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
                    const url = new URL(input instanceof Request ? input.url : input);
                    if (url.origin === serverUrl) return await homeFetch(input, init);
                    if (url.href !== 'https://auth.openai.com/oauth/token') throw new Error('Unexpected external request');
                    vendorCalls += 1;
                    if (vendorCalls > 1) {
                        secondVendorCall.resolve();
                        return Response.json({ error: 'invalid_grant' }, { status: 400 });
                    }
                    firstVendorCall.resolve();
                    await releaseVendor.promise;
                    return Response.json({ access_token: 'synthetic-new', refresh_token: 'synthetic-next', expires_in: 3600 });
                });

                async function requester(sessionId: string, second: boolean) {
                    const token = await auth.createToken(home.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });
                    const credentials: StoredCredentials = {
                        token, encryption: null,
                        requesterSessionCredentialScope: {
                            serverId: 'home', serverHttpBaseUrl: serverUrl,
                            requesterSession: { sessionId, attribution: {
                                serverId: 'home', accountId: home.id, machineId: 'machine', installationId: 'installation',
                            } },
                        },
                    };
                    const api = await ApiClient.create(credentials);
                    const getAccountEncryptionMode = () => api.getAccountEncryptionMode({ usage: 'fresh-authority' });
                    const configuration = createQualifiedConnectedAccountDaemonPersistence({
                        credentials, getAccountEncryptionMode,
                        secrets: createAccountSettingsConnectedAccountSecrets({ expectedScopeKey: resolveAccountSettingsScopeKey(credentials) }),
                    }).configuration;
                    const owner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
                        credentials, reloadController: runtime.controller, getAccountEncryptionMode, configuration,
                    });
                    const snapshot = await readQualifiedConnectedAccountCredentialV4({
                        token, ref, requestPurpose: 'connected-accounts:qualification',
                    });
                    if (snapshot?.revisionSemantics !== 'revisioned') throw new Error('Requester could not read the Home revision');
                    return {
                        token,
                        start: () => refreshQualifiedConnectedAccount({
                            account: ref, token, ownerId: 'machine:daemon-runtime', operationId: sessionId, leaseMs: 60_000,
                            expectedCredential: snapshot, resolveV4Support: () => 'advertised',
                            establishedRuntimeOwner: {
                                invokeWithReceipt: owner.invokeWithReceipt,
                                async admitCredentialSeal(...input) {
                                    const seal = await owner.admitCredentialSeal(...input);
                                    if (second) secondSeal.resolve();
                                    return seal;
                                },
                            },
                            acquireRefreshLease: input => {
                                secondLeaseRequested ||= second;
                                return acquireQualifiedConnectedAccountRefreshLeaseV4(input);
                            },
                        }),
                    };
                }

                const [first, second] = [await requester('requester-session-one', false), await requester('requester-session-two', true)];
                const firstRenewal = first.start();
                let secondRenewal: ReturnType<typeof first.start> | undefined;
                const mustReach = async (reached: Promise<void>, renewal: ReturnType<typeof first.start>) =>
                    Promise.race([reached, renewal.then(result => { throw new Error(`Renewal completed early: ${result.status}`); })]);
                try {
                    await mustReach(firstVendorCall.promise, firstRenewal);
                    secondRenewal = second.start();
                    await mustReach(secondSeal.promise, secondRenewal);
                    await setImmediate();
                    if (secondLeaseRequested) await Promise.race([secondVendorCall.promise, secondRenewal]);
                } finally {
                    releaseVendor.resolve();
                    await Promise.allSettled([firstRenewal, secondRenewal]);
                    vi.unstubAllGlobals();
                }

                expect(vendorCalls).toBe(1);
                const result = await firstRenewal;
                expect(result.status).toBe('refreshed');
                if (result.status !== 'refreshed') throw new Error('Renewal was not saved');
                await expect(secondRenewal).resolves.toMatchObject({ status: 'refreshed', credentialRevision: result.credentialRevision });
                await expect(readQualifiedConnectedAccountCredentialV4({
                    token: second.token, ref, requestPurpose: 'connected-accounts:qualification',
                })).resolves.toMatchObject({ credentialRevision: result.credentialRevision });
            });
        }, { authentication: 'real' });
    } finally {
        vi.unstubAllGlobals();
        await runtime.dispose();
    }
}, 30_000);
