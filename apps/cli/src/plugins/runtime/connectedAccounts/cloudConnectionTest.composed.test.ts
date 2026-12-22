import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { PLUGIN_MANIFEST as DEVIN } from '@happier-dev/plugins-devin/manifest';
import { PLUGIN_MANIFEST as DROID } from '@happier-dev/plugins-droid/manifest';
import type { ActionId } from '@happier-dev/protocol';
import { ConnectedAccountAttemptResponseSchema } from '@happier-dev/protocol/connect/connectedAccountDaemonRpcV1';
import { resolveConnectedAccountAuthenticationModeMachineRequirement } from '@happier-dev/protocol/connect/pluginConnectedAccountAuthenticationV2';
import { QualifiedConnectedAccountCredentialHealthPatchV4Schema, QualifiedConnectedAccountRefreshLeaseV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import * as undici from 'undici';
import { expect, it, vi } from 'vitest';

import { ApiClient } from '@/api/api';
import {
    mutateQualifiedConnectedAccountCredentialHealthV4, mutateQualifiedConnectedAccountCredentialV4,
    readQualifiedConnectedAccountCredentialV4,
} from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { ConnectedServiceRefreshCoordinator } from '@/daemon/connectedServices/refresh/ConnectedServiceRefreshCoordinator';
import { createQualifiedConnectedAccountEstablishedRuntimeOwner } from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { ensureCliActionPolicySettings } from '@/session/actions/ensureCliActionPolicySettings';
import { createPortableConnectedAccountAuthenticationHttpFixture } from '@/testkit/connectedAccountAuthentication';
import { devinCloudAccountRuntime } from '../../../../../../packages/plugins/devin/src/connectedAccounts/cloudAccount.js';
import { factoryCloudAccountDescriptor } from '../../../../../../packages/plugins/droid/src/connectedAccounts/cloudAccount.js';
import { FACTORY_CLOUD_ACCOUNT } from '../../../../../../packages/plugins/droid/src/connectedAccounts/cloudIdentity.js';

vi.mock('undici', async importOriginal => {
    const runtime = await importOriginal<typeof undici>();
    return { ...runtime, fetch: vi.fn(runtime.fetch) };
});

const orgId = 'qa-organization';
const vendors = [
    { name: 'Devin', directory: 'devin', manifest: DEVIN, serviceId: 'devin-cloud-account',
        entry: 'account.ts', endpoint: 'https://api.devin.ai/v3/self', codePrefix: 'devin_cloud',
        response: { principal_type: 'service_user', service_user_id: 'qa-service-user', org_id: orgId },
        token: 'synthetic-devin-key', native: devinCloudAccountRuntime, savedOrganization: orgId },
    { name: 'Factory Droid', directory: 'droid', manifest: DROID, serviceId: 'factory-cloud',
        entry: 'cloudAccount.ts', endpoint: 'https://api.factory.ai/api/v0/environments', codePrefix: 'factory_cloud',
        response: { environments: [] }, token: 'synthetic-factory-key', native: factoryCloudAccountDescriptor.runtime },
] as const;

it('uses a paired Machine for Factory Cloud Web sign-in and connection tests', () => {
    const service = DROID.contributes.connectedAccountDescriptors?.find(row => row.id === FACTORY_CLOUD_ACCOUNT.localId);
    const mode = service?.authentication.modes.find(candidate => candidate.id === service.authentication.defaultModeId);
    if (!mode) throw new Error('Expected the published Factory Cloud authentication mode');

    expect(resolveConnectedAccountAuthenticationModeMachineRequirement(mode, true)).toBe('browser_unreachable');
    expect(resolveConnectedAccountAuthenticationModeMachineRequirement(mode, true, 'testConnection')).toBe('browser_unreachable');
    expect(resolveConnectedAccountAuthenticationModeMachineRequirement(mode, false)).toBeNull();
    expect(resolveConnectedAccountAuthenticationModeMachineRequirement(mode, false, 'testConnection')).toBeNull();
});

it.each(vendors)('tests a saved $name Cloud account through the ordinary connection-test Action', async vendor => {
    const origin = `http://${vendor.directory}-saved-cloud-connection-test.test`;
    const projectRoot = resolve(import.meta.dirname, '../../../../../../packages/plugins', vendor.directory);
    const fixture = await createPortableConnectedAccountAuthenticationHttpFixture(origin, { additional: [{
        manifest: vendor.manifest, projectRoot, artifactId: 'connected-account-authentication',
        entryPath: resolve(projectRoot, 'src/connectedAccounts', vendor.entry), activateExport: 'activate', manifestExport: null,
    }] });
    const requests: { url: string; method: string | undefined; authorization: string | null }[] = [];
    let vendorResponse = { status: 200, body: JSON.stringify(vendor.response) };
    const fetch = vi.mocked(undici.fetch).mockImplementation(async (resource, options) => {
        requests.push({ url: String(resource), method: options?.method,
            authorization: new Headers(options?.headers as HeadersInit).get('authorization') });
        return new Response(vendorResponse.body, { status: vendorResponse.status });
    });
    try {
        await runWithServerHttpBaseUrl(origin, async () => {
            await ensureCliActionPolicySettings(fixture.credentials, origin);
            const executor = createCliActionExecutorFromCredentials({ credentials: fixture.credentials,
                serverHttpBaseUrl: origin, pluginActionExecutionOwner: 'current_process' });
            const runAction = (id: ActionId, input: unknown) => executor.execute(id, input,
                { surface: 'cli', actionRequestId: randomUUID() });
            const executeConnect = async (id: ActionId, input: unknown) => {
                const action = await runAction(id, input);
                if (!action.ok) throw new Error(`${id} refused: ${action.errorCode}`);
                return ConnectedAccountAttemptResponseSchema.parse(action.result);
            };
            const service = { pluginId: vendor.manifest.id, localId: vendor.serviceId };
            const begun = await executeConnect('connectedServices.authentication.beginConnect', { service, modeId: 'token' });
            if (begun.status !== 'awaitingManual' || !begun.attemptId) throw new Error('Expected a manual-token attempt');
            const connected = await executeConnect('connectedServices.authentication.submitManual', {
                attemptId: begun.attemptId, fields: { token: vendor.token },
            });
            if (connected.status !== 'connected') throw new Error(`Expected a saved Account, received ${connected.status}`);

            const account = connected.account;
            const saved = await fixture.readCredential(account);
            if (saved?.revisionSemantics !== 'revisioned') throw new Error('Expected the credential published by the Connect Actions');
            if (vendor.directory === 'devin') {
                expect(await fixture.reopenCredential(saved)).toMatchObject({ values: { organizationId: orgId } });
            }
            const check = () => runAction('connectedServices.accounts.testConnection', { account });
            const expectedRequest = { url: vendor.endpoint, method: 'GET', authorization: `Bearer ${vendor.token}` };
            expect(requests).toEqual([expectedRequest]);

            const connectedHealth = { v: 1, status: 'connected', reconnectRequired: false } as const;
            const unavailable = { ok: true, result: { status: 'networkUnavailable', code: `${vendor.codePrefix}_probe_http_403` } };
            vendorResponse = { status: 403, body: '' };
            await expect(check()).resolves.toMatchObject(unavailable);
            // Publishing the export projection can make implicit connected health explicit.
            expect(await fixture.readCredential(account)).toEqual({ ...saved, health: connectedHealth });

            const needsReauthHealth = { v: 1, status: 'needs_reauth', reconnectRequired: true, lastRefreshFailureKind: 'unknown' } as const;
            await mutateQualifiedConnectedAccountCredentialHealthV4({ token: fixture.credentials.token, patch: {
                ref: account, expectedCredentialRevision: saved.credentialRevision,
                expectedConfigurationRevision: saved.configurationRevision, health: needsReauthHealth,
            } });
            await expect(check()).resolves.toMatchObject(unavailable);
            expect(await fixture.readCredential(account)).toEqual({ ...saved, health: needsReauthHealth });

            vendorResponse = { status: 200, body: JSON.stringify(vendor.response) };
            await expect(check()).resolves.toMatchObject({ ok: true, result: { status: 'ok' } });
            expect(await fixture.readCredential(account)).toEqual({ ...saved, health: connectedHealth });

            vendorResponse = { status: 401, body: '' };
            await expect(check()).resolves.toMatchObject({ ok: true,
                result: { status: 'needsReauth', code: `${vendor.codePrefix}_invalid_token` } });

            expect(requests).toEqual(Array.from({ length: 5 }, () => expectedRequest));
            expect(await fixture.readCredential(account)).toEqual({ ...saved, health: connectedHealth });
        });
    } finally { fetch.mockRestore(); await fixture.close(); }
});

it.each(vendors)('keeps saved $name health unavailable on an ambiguous 403', async vendor => {
    const runtime = vendor.native;
    if (!runtime) throw new Error('Expected the shipped native Account runtime');
    const request = vi.fn(async ({ url }: HttpRequest) => ({
        status: 403, finalUrl: url, headers: {}, body: new Uint8Array(),
    }));
    // The full native host context has unrelated services. Only saved credential
    // storage and the vendor HTTP response are substituted at this owner boundary.
    const context = {
        credentials: { async get(key: string) {
            if (key === 'token') return vendor.token;
            return key === 'organizationId' && 'savedOrganization' in vendor ? vendor.savedOrganization : null;
        } },
        services: { http: { request } },
        signal: new AbortController().signal,
    } as unknown as Parameters<ConnectedAccountRuntime['refresh']>[0];

    const health = { status: 'unavailable', diagnostic: { code: `${vendor.codePrefix}_probe_http_403` } };
    await expect(runtime.refresh(context)).resolves.toMatchObject(health);
    if (vendor.directory === 'droid') await expect(runtime.status(context)).resolves.toMatchObject(health);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ url: vendor.endpoint, method: 'GET' }),
        expect.objectContaining({ signal: context.signal }));
});


it.each([
    { savedOrganization: orgId, reason: 'devin_cloud_organization_mismatch', expectedRequests: 1 },
    { savedOrganization: null, reason: 'devin_cloud_organization_missing', expectedRequests: 0 },
])('settles Devin Cloud refresh as needs_reauth with $reason', async ({ savedOrganization, reason, expectedRequests }) => {
    const vendor = vendors[0];
    const origin = 'http://devin-cloud-refresh.test';
    const home = await createPortableConnectedAccountAuthenticationHttpFixture(origin);
    const native = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: [DEVIN.id] } });
    const fetch = vi.mocked(undici.fetch).mockImplementation(async (resource, options) => {
        expect(String(resource)).toBe(vendor.endpoint);
        expect(options?.method).toBe('GET');
        expect(new Headers(options?.headers as HeadersInit).get('authorization')).toBe(`Bearer ${vendor.token}`);
        return new Response(JSON.stringify({ ...vendor.response, org_id: 'another-org' }), { status: 200 });
    });
    try {
        await runWithServerHttpBaseUrl(origin, async () => {
            const { credentials } = home;
            const account = { service: { pluginId: DEVIN.id, localId: vendor.serviceId }, accountId: 'saved-cloud' };
            await mutateQualifiedConnectedAccountCredentialV4({ token: credentials.token, mutation: {
                ref: account, authenticationModeId: 'token', expectedCredentialRevision: null,
                content: { t: 'plain', v: { v: 1, values: { token: vendor.token,
                    ...(savedOrganization === null ? {} : { organizationId: savedOrganization }),
                } } },
                metadata: { kind: 'token', scopes: [] },
            } });
            const saved = await home.readCredential(account);
            if (saved?.revisionSemantics !== 'revisioned') throw new Error('Expected a revisioned Cloud credential');
            const establishedRuntimeOwner = createQualifiedConnectedAccountEstablishedRuntimeOwner({
                reloadController: native.controller, credentials, getAccountEncryptionMode: async () => 'plain',
                configuration: { read: async () => null, secrets: {
                    admit: async () => undefined, has: async () => false, read: async () => null,
                } },
            });
            const coordinator = new ConnectedServiceRefreshCoordinator({
                api: await ApiClient.create(credentials), credentials, machineIdProvider: () => 'refresh-machine',
                activeServerDir: join(native.happyHomeDir, 'active'), baseDir: native.happyHomeDir,
                refreshWindowMs: 60_000, refreshLeaseMs: 30_000, now: Date.now,
                qualifiedConnectedAccountRuntime: {
                    resolvePeerClass: () => 'advertised_v4', establishedRuntimeOwner,
                    readCredential: readQualifiedConnectedAccountCredentialV4,
                    async acquireRefreshLease({ lease }) {
                        const { ownerId, ttlMs, expectedCredentialRevision } = QualifiedConnectedAccountRefreshLeaseV4Schema.parse(lease);
                        // A second requester can publish reauth after qualification
                        // and before the leased refresh reads the same credential revision.
                        await mutateQualifiedConnectedAccountCredentialHealthV4({ token: credentials.token, patch: {
                            ref: account, expectedCredentialRevision, expectedConfigurationRevision: saved.configurationRevision,
                            health: { v: 1, status: 'needs_reauth', reconnectRequired: true,
                                lastRefreshFailureKind: 'unknown', providerErrorCode: 'connected_account_refresh_unsupported' },
                        } });
                        return { acquired: true, ownerId, leaseUntil: Date.now() + ttlMs, credentialRevision: expectedCredentialRevision };
                    },
                    mutateCredential: async () => { throw new Error('A manual-token refresh must never replace the credential'); },
                    mutateCredentialHealth: ({ token, patch, signal }) => mutateQualifiedConnectedAccountCredentialHealthV4({
                        token, patch: QualifiedConnectedAccountCredentialHealthPatchV4Schema.parse(patch), ...(signal ? { signal } : {}),
                    }),
                },
            });
            await expect(coordinator.refreshQualifiedConnectedAccountCredentialForRequestAuth({
                account, expectedCredentialRevision: saved.credentialRevision,
            })).resolves.toBe(false);
            expect(await home.readCredential(account)).toEqual({ ...saved, health: expect.objectContaining({
                status: 'needs_reauth', reconnectRequired: true, providerErrorCode: reason,
            }) });
            expect(fetch).toHaveBeenCalledTimes(expectedRequests);
        });
    } finally { fetch.mockRestore(); await native.dispose(); await home.close(); }
});
