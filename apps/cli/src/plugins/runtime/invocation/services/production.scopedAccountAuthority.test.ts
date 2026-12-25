import fastify from 'fastify';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import { accountSettingsParse, normalizeActionsSettingsV1, type PluginSettingsContributionV2 } from '@happier-dev/protocol';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { createPluginAccountActionSettingsService } from '@happier-dev/cli-common/plugins/registration';
import { clearActiveAccountSettingsSnapshot, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createAccountPluginSettingsRecordStorage } from '../../context/accountPluginSettingsRecordStorage';

import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { homeSavedSecretFixture } from '@/settings/secrets/savedSecretCatalog.testkit';
import { configuration } from '@/configuration';
import { prepareRequesterSessionBootstrap } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import type { StoredCredentials } from '@/persistence';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';

import { createProductionPluginInvocationServiceOwners } from './production';

const accountSettingsDeclaration: PluginSettingsContributionV2 = {
    id: 'account-preferences',
    version: 1,
    title: 'Account preferences',
    target: { kind: 'plugin' },
    scope: 'account',
    fields: [{
        id: 'endpoint',
        title: 'Endpoint',
        schema: { type: 'string' },
    }],
    presentation: { sections: [], subagentSections: [] },
};

describe('production invocation services for a scoped principal', () => {
    afterEach(() => clearActiveAccountSettingsSnapshot());

    it('constructs Machine services with withheld requester Settings and refuses a private secret read on demand', async () => {
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'unrelated-installed-account' });
        const credentials = { token: 'requester-token', encryption: null };
        const operationContext = createInvocationSavedSecretOperationContextV1({
            credentials, snapshot: null, serverHttpBaseUrl: 'https://requester.example', isCurrent: async () => true,
        });
        const owners = createProductionPluginInvocationServiceOwners({
            loggerSink: { write: () => {} },
            accountCredentialAuthority: {
                readCredentials: async () => credentials,
                actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1(undefined) },
                savedSecretOperationContext: operationContext,
            },
            secretDeclarations: [{ pluginId: 'acme.plugin', declaration: { id: 'account-token', custody: 'account' } }],
        });
        try {
            const services = owners.createServices({
                plugin: { id: 'acme.plugin', version: '1.0.0' },
                contribution: { id: 'status', qualifiedId: 'acme.plugin/actions/status' },
                occurrenceId: 'member-status', correlationId: 'member-status', surface: 'ui',
                signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            }, owners.createOrdinaryServiceBinding('member-status', 'member-status-binding'));
            await expect(services.secrets.get('account-token'))
                .rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
        } finally { await owners.dispose(); }
    });

    it('uses the admitted Agent Session binding and refuses withheld private Settings on the same host', async () => {
        const pluginId = 'acme.plugin';
        const secretId = 'account-token';
        const serverId = 'secret-custody-home';
        const custodianAccountId = 'installed-account';
        const requesterAccountId = 'agent-requester';
        const outsiderAccountId = 'outsider-account';
        const testCredential = (id: string, encryption: StoredCredentials['encryption'] = null): StoredCredentials => ({
            token: `header.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`,
            credentialProvenance: 'stored_session',
            encryption,
        });
        const installed = testCredential(custodianAccountId);
        const requester = testCredential(requesterAccountId);
        const outsider = testCredential(outsiderAccountId, { type: 'legacy', secret: new Uint8Array(32).fill(28) });
        const accountByAuthorization = new Map([
            [`Bearer ${installed.token}`, custodianAccountId],
            [`Bearer ${requester.token}`, requesterAccountId],
            [`Bearer ${outsider.token}`, outsiderAccountId],
        ]);
        const requesterSecret = homeSavedSecretFixture({ resourceId: 'requester-owned-resource', name: 'Requester fixture',
            value: 'requester-fixture-value', ownerAccountId: requesterAccountId });
        const requesterSettings = { pluginSecretBindingsV1: { [JSON.stringify([pluginId, 'account', secretId])]: {
            pluginId, custody: 'account', localId: secretId, savedSecretId: requesterSecret.ref, createdForBinding: true } } };
        const home = fastify();
        const channel = await createRequesterCurrentnessSocketHarness();
        onTestFinished(() => channel.close());
        home.addHook('onRequest', async (request, reply) => {
            if (!accountByAuthorization.has(request.headers.authorization ?? '')) {
                return reply.code(401).send({ error: 'invalid_token' });
            }
        });
        home.get('/v1/account/profile', async request => ({ id: accountByAuthorization.get(request.headers.authorization!) }));
        home.get('/v1/account/encryption/currentness', async request => {
            const protectedAccount = accountByAuthorization.get(request.headers.authorization!) === outsiderAccountId;
            return { mode: protectedAccount ? 'e2ee' : 'plain', accountScopedWriteV2At: protectedAccount ? 1 : null,
                settingsVersion: 1, version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null };
        });
        let outsiderSettingsReads = 0;
        home.get('/v2/account/settings', async request => {
            const accountId = accountByAuthorization.get(request.headers.authorization!);
            if (accountId === outsiderAccountId) outsiderSettingsReads += 1;
            return { version: 1, content: { t: 'plain', v: accountId === requesterAccountId ? requesterSettings : {} } };
        });
        home.get('/v1/account/saved-secrets/resources/materials', async request =>
            accountByAuthorization.get(request.headers.authorization!) === requesterAccountId ? requesterSecret.materials : { resources: [] });
        const serverHttpBaseUrl = await home.listen({ host: '127.0.0.1', port: 0 });
        onTestFinished(() => home.close());
        const prepareSession = async (accountId: string, credentials: StoredCredentials) => {
            const machineAdmission = { actorAccountId: accountId, custodianAccountId, role: 'manage' as const,
                machineId: 'installed-machine', installationId: 'installed-slot',
                encryptionMode: credentials.encryption ? 'e2ee' as const : 'plain' as const };
            const sessionId = `c-${accountId}-test-session`;
            const session = await prepareRequesterSessionBootstrap({ ownRequestEvidence: { kind: 'admitted' }, credentials, machineAdmission,
                attribution: { serverId, accountId, machineId: machineAdmission.machineId, installationId: machineAdmission.installationId },
                boundary: { serverId, serverHttpBaseUrl, happyHomeDir: configuration.happyHomeDir,
                    getObservedServerIdentityId: () => 'srv_secret_custody_home' },
                boundSessionId: sessionId, verifyMachineAdmissionCurrent: async () => true,
            });
            if (!session) throw new Error(`Failed to admit the ${accountId} fixture Session`);
            onTestFinished(() => session.cleanupOnFailure());
            return { sessionId, bootstrap: session.admitted };
        };
        const incumbent = await prepareSession(custodianAccountId, installed);
        const guest = await prepareSession(requesterAccountId, requester);
        const withheld = await prepareSession(outsiderAccountId, outsider);
        const owners = createProductionPluginInvocationServiceOwners({
            loggerSink: { write: () => {} },
            accountCredentialAuthority: {
                readCredentials: async () => installed,
                actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1(undefined) },
                savedSecretOperationContext: incumbent.bootstrap.savedSecretOperationContext,
            },
            secretDeclarations: [{ pluginId, declaration: { id: secretId, custody: 'account' } }],
        });
        onTestFinished(() => owners.dispose());
        const servicesFor = (source: typeof guest, useInstalledAccount = false) => owners.createServices({
            plugin: { id: pluginId, version: '1.0.0' },
            contribution: { id: 'status', qualifiedId: `${pluginId}/actions/status` },
            occurrenceId: source.sessionId, correlationId: source.sessionId, surface: 'agent',
            session: { id: source.sessionId },
            signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            ...(useInstalledAccount ? {} : { requesterAccount: source.bootstrap.savedSecretOperationContext }),
        }, owners.createOrdinaryServiceBinding(source.sessionId, source.sessionId));
        await expect(servicesFor(incumbent, true).secrets.status(secretId)).resolves.toMatchObject({ state: 'missing' });
        await expect(servicesFor(guest).secrets.status(secretId)).resolves.toMatchObject({ state: 'configured' });
        await expect(servicesFor(guest).secrets.get(secretId)).resolves.toBe('requester-fixture-value');
        await expect(servicesFor(withheld).secrets.get(secretId))
            .rejects.toMatchObject({
                code: 'requester_account_material_unavailable',
                effectAttempted: false,
                failureCause: { nativeErrorReason: REQUESTER_ACCOUNT_SETTINGS_WITHHELD_V1 },
            });
        expect(outsiderSettingsReads).toBe(0);
    });

    it('binds declared Account Settings only through the captured persistence producer', async () => {
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'unrelated-ambient-account' });
        const readCredentials = async () => ({ token: 'captured-token', encryption: null });
        let recordReads = 0;
        const owners = createProductionPluginInvocationServiceOwners({
            loggerSink: { write: () => {} },
            accountCredentialAuthority: { readCredentials,
                actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1(undefined) } },
            settingsDeclarations: [{ pluginId: 'acme.plugin', contribution: accountSettingsDeclaration }],
            accountSettingsRecordAdapter: createAccountPluginSettingsRecordStorage({
                readCredentials, isCurrentAccount: () => true, resolveBaseUrl: () => 'https://captured.example',
                http: {
                    get: async (url, config) => {
                        expect(config.headers).toMatchObject({ Authorization: 'Bearer captured-token' });
                        if (url.endsWith('/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
                        expect(url).toBe('https://captured.example/v1/account/plugin-settings/acme.plugin');
                        recordReads++;
                        return { status: 200, data: { status: 'present', revision: 4,
                            content: { t: 'plain', v: { v: 1, values: { endpoint: 'https://configured.example' } } } } };
                    },
                    post: async () => { throw new Error('Account Actions must expose only Settings reads'); },
                },
            }),
        });
        try {
            const services = owners.createServices({
                plugin: { id: 'acme.plugin', version: '1.0.0' },
                contribution: { id: 'run', qualifiedId: 'acme.plugin/actions/run' },
                occurrenceId: '1', correlationId: 'captured-settings', surface: 'cli',
                signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            }, owners.createOrdinaryServiceBinding('1', 'captured-settings'));
            const reader = createPluginAccountActionSettingsService(services.settings).forScope({ kind: 'account' });
            await expect(reader.get('endpoint')).resolves.toBe('https://configured.example');
            expect(Object.keys(reader).sort()).toEqual(['describe', 'get', 'snapshot', 'watch']);
            expect(recordReads).toBe(1);
        } finally { await owners.dispose(); }
    });

    it('keeps ambient Account settings and secret reads unavailable without a scoped Account-state producer', async () => {
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), settingsVersion: 1,
            loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: 'unrelated-ambient-account' });
        const actionsSettingsProvider = {
            getActionsSettings: () => normalizeActionsSettingsV1({ v: 1, actions: {} }),
        };
        const owners = createProductionPluginInvocationServiceOwners({
            loggerSink: { write: () => {} },
            accountCredentialAuthority: {
                readCredentials: async () => ({ token: 'scoped-token', encryption: null }),
                actionsSettingsProvider,
            },
            settingsDeclarations: [{
                pluginId: 'acme.plugin',
                contribution: accountSettingsDeclaration,
            }],
            secretDeclarations: [{
                pluginId: 'acme.plugin',
                declaration: { id: 'account-token', custody: 'account' },
            }],
        });
        const services = owners.createServices({
            plugin: { id: 'acme.plugin', version: '1.0.0' },
            contribution: { id: 'run', qualifiedId: 'acme.plugin/actions/run' },
            occurrenceId: 'occurrenceId-1',
            correlationId: 'correlation-1',
            surface: 'cli',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        }, owners.createOrdinaryServiceBinding('occurrenceId-1', 'binding-1'));

        expect(services.availability('settings')).toEqual({
            status: 'unavailable',
            code: 'plugin_service_unavailable',
        });
        try {
            await expect(services.secrets.status('account-token')).resolves.toMatchObject({ state: 'unavailable' });
            await expect(services.secrets.get('account-token'))
                .rejects.toMatchObject({ code: 'plugin_secret_custody_unavailable' });
            await expect(services.secrets.readSavedSecret(formatSharedSavedSecretRefV1('missing-authority-resource')))
                .rejects.toMatchObject({ code: 'plugin_secret_custody_unavailable' });
        } finally { await owners.dispose(); }
    });
});
