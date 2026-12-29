import { describe, expect, it } from 'vitest';

import {
    createConnectedAccountAuthenticationAttemptOwner,
    createConnectedAccountConfigurationOwner,
    invokeConnectedAccountAuthenticationRuntime,
} from '@happier-dev/cli-common/connectedAccounts';
import type { ConnectedAccountAuthenticationContext, ConnectedAccountAuthenticationModeRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import {
    GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID,
    PluginConnectedAccountDescriptorContributionV2Schema,
    QualifiedConnectedAccountConfigurationSnapshotV4Schema,
    QualifiedConnectedAccountCredentialMutationV4Schema,
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
} from '@happier-dev/protocol';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createConnectedAccountAttemptTransactionApiBoundary } from '@/testkit/connectedAccountAttemptTransactionApi';

import { neonConnectedAccountRuntime } from '../../../../../packages/plugins/deployment-neon/src/connectedAccounts/runtime';
import { PLUGIN_MANIFEST as neonManifest } from '../../../../../packages/plugins/deployment-neon/src/manifest';
import { supabaseOAuthMode } from '../../../../../packages/plugins/deployment-supabase/src/connectedAccounts/oauth';
import { PLUGIN_MANIFEST as supabaseManifest } from '../../../../../packages/plugins/deployment-supabase/src/manifest';
import { githubPortableAuthentication } from '../../../../../packages/plugins/scm-github/src/auth/authentication';
import { PLUGIN_MANIFEST as githubManifest } from '../../../../../packages/plugins/scm-github/src/manifest';
import { createQualifiedConnectedAccountAttemptTransactionAdapters } from './qualifiedConnectedAccountAttemptTransactionAdapters';
import { createQualifiedConnectedAccountDaemonPersistence } from './qualifiedConnectedAccountDaemonPersistence';

const home = 'https://home.example.test';
const now = () => 1_000;
const configurationRevision = 'configuration-1';
const selectedNeonSecret = { ref: formatSharedSavedSecretRefV1('11111111-2222-4333-8444-555555555555'), resourceRevision: 1 };
const neonToken = 'fixture-neon-token';
const firstGrantRevision = 'csr_0000000000000000000001';
const nextGrantRevision = 'csr_0000000000000000000002';
const configurationRefusal = { status: 'unavailable', code: 'connected_account_settlement_configuration_invalid' };

function fixture(
    manifest: typeof neonManifest | typeof supabaseManifest | typeof githubManifest,
    modeId: string,
    mode: ConnectedAccountAuthenticationModeRuntime,
    http = createUnavailablePluginServices().http,
) {
    const contribution = PluginConnectedAccountDescriptorContributionV2Schema.parse(manifest.contributes.connectedAccountDescriptors?.[0]);
    const descriptor = contribution.authentication.modes.find(candidate => candidate.id === modeId);
    if (!descriptor) throw new Error('Missing fixture authentication declaration');
    const service = { pluginId: manifest.id, localId: contribution.id };
    const account = { service, accountId: 'account-1' };
    const credentials = { token: 'fixture-home', encryption: null };
    const api = createConnectedAccountAttemptTransactionApiBoundary();
    const transactions = createQualifiedConnectedAccountAttemptTransactionAdapters({
        credentials, getAccountEncryptionMode: async () => 'plain', getMachineId: () => 'machine-1',
        requestCurrentness: createAccountEncryptionCurrentnessRequestFixture(credentials), now, api,
    });
    let grant: ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse> | null = null;
    let config: ReturnType<typeof QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse> | null = null;
    // The test Home accepts only the current revision, and installs initial configuration
    // alongside the grant. The daemon still seals, settles and publishes the real mutation.
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
        credentials, getAccountEncryptionMode: async () => 'plain', attemptTransactions: transactions, now,
        readCredential: async () => grant,
        readConfiguration: async () => config,
        mutateCredential: async ({ mutation: input }) => {
            const mutation = QualifiedConnectedAccountCredentialMutationV4Schema.parse(input);
            const credentialRevision = grant ? nextGrantRevision : firstGrantRevision;
            expect(mutation.expectedCredentialRevision).toBe(grant?.credentialRevision ?? null);
            if (mutation.expectedCredentialRevision !== null) {
                expect(mutation.expectedConfigurationRevision).toBe(config?.configurationRevision);
                expect(mutation).not.toHaveProperty('initialConfiguration');
            } else if (mutation.initialConfiguration) {
                config = QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
                    target: { kind: 'account', ref: account }, authenticationModeId: modeId,
                    revisionSemantics: 'revisioned', credentialRevision, configurationRevision,
                    configurationContent: mutation.initialConfiguration.replacementContentEnvelope,
                });
            }
            grant = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
                ref: mutation.ref, authenticationModeId: modeId, revisionSemantics: 'revisioned', credentialRevision,
                configurationRevision: config?.configurationRevision ?? null, content: mutation.content, metadata: mutation.metadata,
            });
            return { success: true, credentialRevision, configurationRevision: grant.configurationRevision };
        },
        mutateCredentialHealth: async ({ patch }) => {
            if (!grant || grant.credentialRevision === null) throw new Error('Missing fixture grant');
            const credentialRevision = grant.credentialRevision;
            expect(patch.expectedCredentialRevision).toBe(credentialRevision);
            expect(patch.expectedConfigurationRevision).toBe(grant.configurationRevision);
            grant = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({ ...grant, health: patch.health });
            return { success: true, credentialRevision,
                configurationRevision: patch.expectedConfigurationRevision };
        },
        mutateConfiguration: async () => { throw new Error('Authentication cannot write standalone configuration'); },
        secrets: { admit: async () => undefined, has: async () => false, read: async () => null },
    });
    const configuration = createConnectedAccountConfigurationOwner({ ...persistence.configuration, isRuntimeCurrent: () => true });
    const services = { ...createUnavailablePluginServices(), http };
    let attemptNumber = 0;
    const owner = createConnectedAccountAuthenticationAttemptOwner({
        createAttemptId: () => `attempt-${++attemptNumber}`, createAccountId: () => account.accountId, now,
        readHomeWebappUrl: async () => home,
        accounts: persistence.attempts.accounts, configuration, attemptAddresses: transactions.address, oauth: transactions.oauth,
        settlement: persistence.attempts.settlement,
        async readSelectedSecrets(selections) {
            expect(selections).toEqual({ token: selectedNeonSecret });
            return { token: neonToken };
        },
        runtime: {
            admit: async () => ({ service, descriptor, occurrenceId: 'generation-1',
                sourceCustody: { kind: 'managed', immutableGenerationId: 'fixture', installSource: 'archive' } }),
            isCurrent: () => true,
            invoke: async ({ context, operation, signal }) => invokeConnectedAccountAuthenticationRuntime({
                descriptor, mode, operation, signal,
                context: { ...context, services, signal: signal ?? new AbortController().signal, invokedAtMs: now(),
                    plugin: { id: manifest.id, version: manifest.version }, surface: 'cli',
                    contribution: { id: service.localId, qualifiedId: `${service.pluginId}/${service.localId}` } },
                registerRawForRedaction: () => {}, invokeCallback: async work => work(),
            }),
        },
    });
    async function beginFirstConnection() {
        const begin = await owner.beginConnect({ service, modeId });
        if (begin.status === 'awaitingManual') return begin;
        if (begin.status !== 'configurationRequired') {
            throw new Error(`Expected draft configuration, received ${begin.status}`);
        }
        if (!begin.attemptId) throw new Error('Missing fixture draft attempt');
        const basis = await owner.resolveConfigurationControlTarget({ attemptId: begin.attemptId });
        if (!basis) throw new Error('Missing fixture draft configuration target');
        const saved = await configuration.replaceForControl({ ...basis, expectedRevision: null, values: {}, secretValues: {} });
        if (saved.status !== 'committed') throw new Error(`Could not save fixture draft: ${saved.status}`);
        return owner.continueConnect({ attemptId: begin.attemptId, expectedConfigurationRevision: saved.snapshot.revision });
    }
    return { account, owner, configuration, beginFirstConnection, readGrant: () => grant, readConfiguration: () => config };
}

describe('discovered Account configuration settlement', () => {
    it.each(['one organization', 'organization choice'] as const)('settles a Neon key with %s and pins it on reconnect', async scenario => {
        const first = { id: 'org-first', name: 'First' };
        const selected = { id: 'org-selected', name: 'Selected' };
        const organizations = scenario === 'one organization' ? [selected] : [first, selected];
        const http = { ...createUnavailablePluginServices().http, async request(
            request: Parameters<ReturnType<typeof createUnavailablePluginServices>['http']['request']>[0],
        ) {
            expect(request.headers?.authorization).toBe(`Bearer ${neonToken}`);
            const path = new URL(request.url).pathname;
            const body = path === '/api/v2/users/me/organizations' ? { organizations }
                : path === '/api/v2/organizations/org-selected' ? selected : null;
            if (!body) throw new Error(`Unexpected fixture endpoint: ${path}`);
            return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), finalUrl: request.url };
        } };
        const mode = neonConnectedAccountRuntime.authentication.modes.token;
        if (!mode) throw new Error('Missing Neon token mode');
        const h = fixture(neonManifest, 'token', mode, http);
        const submittedKey = { fields: {}, selectedSecrets: { token: selectedNeonSecret } };
        try {
            const begin = await h.beginFirstConnection();
            if (begin.status !== 'awaitingManual') throw new Error(`Expected Neon token input, received ${begin.status}`);
            let result = await h.owner.submitManual({ attemptId: begin.attemptId, ...submittedKey });
            if (scenario === 'organization choice') {
                expect(result).toMatchObject({ status: 'configurationRequired', missingFieldIds: ['organizationId'] });
                expect(h.readGrant()).toBeNull();
                expect(h.readConfiguration()).toBeNull();
                const basis = await h.owner.resolveConfigurationControlTarget({ attemptId: begin.attemptId });
                if (!basis) throw new Error('Missing Neon organization choice');
                const previous = await h.configuration.inspect(basis);
                const saved = await h.configuration.replaceForControl({ ...basis, expectedRevision: previous.revision,
                    values: { organizationId: selected.id }, secretValues: {} });
                if (saved.status !== 'committed') throw new Error(`Could not save chosen organization: ${saved.status}`);
                result = await h.owner.continueConnect({ attemptId: begin.attemptId, expectedConfigurationRevision: saved.snapshot.revision });
            }
            expect(result, JSON.stringify(result)).toMatchObject({ status: 'connected', account: h.account });
            expect(h.readGrant()?.metadata.providerIdentity?.organizationId).toBe(selected.id);
            expect(h.readConfiguration()?.configurationContent)
                .toMatchObject({ t: 'plain', v: { values: { organizationId: selected.id } } });
            organizations.push({ id: 'org-new', name: 'New membership' });
            const reconnect = await h.owner.beginReconnect({ account: h.account });
            if (reconnect.status !== 'awaitingManual') throw new Error(`Expected Neon reconnect, received ${reconnect.status}`);
            const reconnected = await h.owner.submitManual({ attemptId: reconnect.attemptId, ...submittedKey });
            expect(reconnected, JSON.stringify(reconnected)).toMatchObject({ status: 'connected', account: h.account });
            expect(h.readGrant()?.metadata.providerIdentity?.organizationId).toBe(selected.id);
        } finally { await h.owner.dispose(); }
    });

    it.each(['unchanged', 'changed secret'] as const)('settles Supabase OAuth with %s configuration', async scenario => {
        let registrationCount = 0;
        let grants = 0;
        const tokenClientAuthorizations: (string | undefined)[] = [];
        const organizationAuthorizations: (string | undefined)[] = [];
        const http = { ...createUnavailablePluginServices().http, async request(
            request: Parameters<ReturnType<typeof createUnavailablePluginServices>['http']['request']>[0],
        ) {
            let body: unknown;
            if (request.url.endsWith('/platform/oauth/apps/register')) {
                registrationCount++;
                const { redirect_uris } = JSON.parse(new TextDecoder().decode(request.body));
                body = { id: 'registration-1', client_id: 'client-1', client_secret: 'fixture-secret',
                    client_secret_expires_at: 0, redirect_uris };
            } else if (request.url.endsWith('/v1/oauth/token')) {
                tokenClientAuthorizations.push(request.headers?.authorization);
                grants++;
                body = { access_token: `fixture-access-${grants}`, refresh_token: `fixture-refresh-${grants}`,
                    token_type: 'Bearer', expires_in: 3600, scope: 'organizations:read' };
            } else if (request.url.endsWith('/v1/organizations')) {
                organizationAuthorizations.push(request.headers?.authorization);
                body = [{ id: 'acme', slug: 'acme', name: 'Acme' }];
            } else {
                throw new Error('Unexpected fixture provider endpoint');
            }
            return { status: request.url.endsWith('/register') ? 201 : 200,
                headers: {}, body: new TextEncoder().encode(JSON.stringify(body)), finalUrl: request.url };
        } };
        // A provider fixture can propose a new client secret on reconnect while all
        // public fields stay equal. The OAuth exchange and discovery still run.
        const mode = scenario === 'unchanged' ? supabaseOAuthMode : {
            ...supabaseOAuthMode,
            complete: (input: Parameters<typeof supabaseOAuthMode.complete>[0], context: ConnectedAccountAuthenticationContext,
                options: Parameters<typeof supabaseOAuthMode.complete>[2]) => supabaseOAuthMode.complete(input, {
                ...context,
                stageAccountConfiguration: context.attempt.kind === 'connect' ? context.stageAccountConfiguration
                    : async replacement => context.stageAccountConfiguration!({
                        ...replacement, secretValues: { oauthClientSecret: 'changed-fixture-secret' },
                    }),
            }, options),
        };
        const h = fixture(supabaseManifest, 'oauth', mode, http);
        async function complete(intent: 'connect' | 'reconnect') {
            let result = intent === 'connect'
                ? await h.beginFirstConnection()
                : await h.owner.beginReconnect({ account: h.account });
            if (result.status === 'starting') {
                result = await h.owner.read({ attemptId: result.attemptId, waitForProviderStart: true });
            }
            if (result.status !== 'awaitingOAuth' || !result.authorizationUrl) {
                expect(result).toMatchObject({ status: 'awaitingOAuth' });
                throw new Error('Fixture authorization URL was missing');
            }
            const authorization = new URL(result.authorizationUrl);
            return h.owner.completeOAuth({ attemptId: result.attemptId, completion: {
                code: 'fixture-code', state: authorization.searchParams.get('state')!, callbackUrl: result.callbackUrl,
                iss: authorization.origin,
            } });
        }
        try {
            expect(await complete('connect')).toMatchObject({ status: 'connected', account: h.account });
            expect(h.readGrant()?.credentialRevision).toBe(firstGrantRevision);
            const savedConfiguration = h.readConfiguration();
            expect(savedConfiguration?.configurationContent).toMatchObject({ t: 'plain', v: { values: { organizationSlug: 'acme' } } });
            expect(savedConfiguration?.configurationRevision).toBe(configurationRevision);
            const reconnected = await complete('reconnect');
            if (scenario === 'unchanged') {
                expect(reconnected, 'code' in reconnected ? reconnected.code : undefined)
                    .toMatchObject({ status: 'connected', account: h.account });
            } else {
                expect(reconnected).toMatchObject(configurationRefusal);
            }
            expect(registrationCount).toBe(1);
            const registeredClient = `Basic ${Buffer.from('client-1:fixture-secret').toString('base64')}`;
            expect(tokenClientAuthorizations).toEqual([registeredClient, registeredClient]);
            expect(organizationAuthorizations).toEqual(['Bearer fixture-access-1', 'Bearer fixture-access-2']);
            expect(h.readGrant()?.credentialRevision).toBe(scenario === 'unchanged' ? nextGrantRevision : firstGrantRevision);
            if (scenario === 'unchanged') expect(h.readGrant()?.health).toMatchObject({ status: 'connected', reconnectRequired: false });
            expect(h.readConfiguration()).toBe(savedConfiguration);
        } finally { await h.owner.dispose(); }
    });

    it('saves GitHub App manual setup and reconnects only for the same installation and repository', async () => {
        const modeId = GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID;
        const h = fixture(githubManifest, modeId, githubPortableAuthentication.modes[modeId]);
        const fields = { installationId: 'fixture-installation', repositoryId: '77' };
        async function submit(
            begin: ReturnType<typeof h.owner.beginConnect>, submittedFields: typeof fields,
        ) {
            const result = await begin;
            if (result.status !== 'awaitingManual') {
                throw new Error(`Expected manual input, received ${result.status}`);
            }
            return h.owner.submitManual({ attemptId: result.attemptId, fields: submittedFields });
        }
        try {
            expect(await submit(h.beginFirstConnection(), fields))
                .toMatchObject({ status: 'connected', account: h.account });
            const savedConfiguration = h.readConfiguration();
            expect(savedConfiguration?.configurationContent).toMatchObject({ t: 'plain', v: { values: { repositoryId: 77 } } });
            expect(savedConfiguration?.configurationRevision).toBe(configurationRevision);
            const reconnected = await submit(h.owner.beginReconnect({ account: h.account }), fields);
            expect(reconnected, 'code' in reconnected ? reconnected.code : undefined)
                .toMatchObject({ status: 'connected', account: h.account });
            const reconnectedGrant = h.readGrant();
            expect(reconnectedGrant?.credentialRevision).toBe(nextGrantRevision);
            expect(reconnectedGrant?.health).toMatchObject({ status: 'connected', reconnectRequired: false });
            expect(await submit(h.owner.beginReconnect({ account: h.account }), { ...fields, repositoryId: '78' }))
                .toMatchObject(configurationRefusal);
            expect(h.readGrant()).toBe(reconnectedGrant);
            expect(h.readConfiguration()).toBe(savedConfiguration);
        } finally { await h.owner.dispose(); }
    });
});
