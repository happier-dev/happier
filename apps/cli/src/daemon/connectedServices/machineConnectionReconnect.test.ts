import { describe, expect, it } from 'vitest';
import {
    PluginConnectedAccountDescriptorContributionV2Schema,
    QualifiedConnectedAccountConfigurationPatchV4Schema,
    QualifiedConnectedAccountConfigurationSnapshotV4Schema,
    QualifiedConnectedAccountCredentialSnapshotV4Schema,
    QualifiedConnectedAccountProfileV4Schema,
    type StoredJsonContentEnvelope,
} from '@happier-dev/protocol';
import { createConnectedAccountAuthenticationAttemptOwner, createConnectedAccountConfigurationOwner, invokeConnectedAccountAuthenticationRuntime } from '@happier-dev/cli-common/connectedAccounts';
import { connectedAccountRuntime as flyRuntime } from '../../../../../packages/plugins/machine-fly/src/account';
import { manifest as flyManifest } from '../../../../../packages/plugins/machine-fly/src/index';
import { CRABBOX_CONNECTED_ACCOUNT_RUNTIME as crabboxRuntime } from '../../../../../packages/plugins/machine-crabbox/src/machine/connection';
import { connectedAccountRuntime as daytonaRuntime } from '../../../../../packages/plugins/machine-daytona/src/account';
import { connectedAccountRuntime as digitalOceanRuntime } from '../../../../../packages/plugins/machine-digitalocean/src/account';
import { DOCKER_CONNECTED_ACCOUNT_RUNTIME as dockerRuntime } from '../../../../../packages/plugins/machine-docker-sandboxes/src/machine/dockerAccount';
import { connectedAccountRuntime as railwayRuntime } from '../../../../../packages/plugins/machine-railway/src/account';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createAccountEncryptionCurrentnessRequestFixture } from '@/testkit/backends/sessionFixtures';
import { createConnectedAccountAttemptTransactionApiBoundary } from '@/testkit/connectedAccountAttemptTransactionApi';
import { createQualifiedConnectedAccountDaemonPersistence } from './qualifiedConnectedAccountDaemonPersistence';
import { createQualifiedConnectedAccountAttemptTransactionAdapters } from './qualifiedConnectedAccountAttemptTransactionAdapters';

const service = { pluginId: 'happier.machine.fly', localId: 'fly-account' };
const account = { service, accountId: 'fly-connection' };
const sourceCustody = { kind: 'managed', immutableGenerationId: 'fixture', installSource: 'archive' } as const;
type Snapshot = ReturnType<typeof QualifiedConnectedAccountCredentialSnapshotV4Schema.parse>;

/** Home storage and Fly's HTTP are the only substituted boundaries. Every key sees only its own organization. */
function flyConnections(organizationByToken: Readonly<Record<string, string>>) {
    const mode = PluginConnectedAccountDescriptorContributionV2Schema.parse(
        normalizePluginManifestV2(flyManifest).contributes.connectedAccountDescriptors[0]).authentication.modes[0]!;
    if (mode.kind !== 'manual') throw new Error('Expected the Fly token mode');
    // Production's Saved Secret transport is tested separately; the fixture keeps the key inline.
    const descriptor = { ...mode, fields: mode.fields.map(field => ({ ...field, secret: false })) };
    const records = new Map<string, Snapshot>();
    const configurations = new Map<string, StoredJsonContentEnvelope>();
    let revisions = 0;
    let attempts = 0;
    const revision = () => `csr_${String(++revisions).padStart(22, '0')}`;
    const credentials = { token: 'fixture-home-token', encryption: null };
    const transactions = createQualifiedConnectedAccountAttemptTransactionAdapters({
        credentials, getAccountEncryptionMode: async () => 'plain', getMachineId: () => 'machine-1',
        requestCurrentness: createAccountEncryptionCurrentnessRequestFixture(credentials),
        now: () => 1_000, api: createConnectedAccountAttemptTransactionApiBoundary(),
    });
    const persistence = createQualifiedConnectedAccountDaemonPersistence({
        credentials, getAccountEncryptionMode: async () => 'plain', attemptTransactions: transactions,
        listProfiles: async () => ({ service, accounts: [...records.values()].map(record =>
            QualifiedConnectedAccountProfileV4Schema.parse({ ...record.metadata, ref: record.ref,
                authenticationModeId: record.authenticationModeId, status: 'connected', revisionSemantics: 'revisioned',
                credentialRevision: record.credentialRevision, configurationReady: true,
                configurationRevision: record.configurationRevision })) }),
        readCredential: async ({ ref }) => records.get(ref.accountId) ?? null,
        readConfiguration: async ({ target }) => {
            const record = records.get(target.ref.accountId);
            const configurationContent = configurations.get(target.ref.accountId);
            return record?.configurationRevision && configurationContent ? QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse({
                target, authenticationModeId: record.authenticationModeId, revisionSemantics: record.revisionSemantics,
                credentialRevision: record.credentialRevision, configurationRevision: record.configurationRevision, configurationContent }) : null;
        },
        mutateConfiguration: async input => {
            const patch = QualifiedConnectedAccountConfigurationPatchV4Schema.parse(input.patch);
            const record = records.get(patch.target.ref.accountId)!;
            const configurationRevision = revision();
            configurations.set(patch.target.ref.accountId, patch.replacementContentEnvelope);
            records.set(patch.target.ref.accountId, { ...record, configurationRevision });
            return { success: true, credentialRevision: patch.expectedCredentialRevision, configurationRevision };
        },
        mutateCredential: async ({ mutation }) => {
            const { accountId } = mutation.ref;
            const initial = 'initialConfiguration' in mutation ? mutation.initialConfiguration : undefined;
            if (initial) configurations.set(accountId, initial.replacementContentEnvelope);
            const configurationRevision = initial ? revision() : records.get(accountId)?.configurationRevision ?? null;
            const credentialRevision = revision();
            records.set(accountId, QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
                ref: mutation.ref, authenticationModeId: mutation.authenticationModeId, revisionSemantics: 'revisioned',
                credentialRevision, configurationRevision, content: mutation.content, metadata: mutation.metadata,
            }));
            return { success: true, credentialRevision, configurationRevision };
        },
        mutateCredentialHealth: async ({ patch }) => ({ success: true, credentialRevision: records.get(patch.ref.accountId)!.credentialRevision!,
            configurationRevision: records.get(patch.ref.accountId)!.configurationRevision }),
        secrets: { admit: async () => {}, has: async () => false, read: async () => null },
    });
    const unavailable = createUnavailablePluginServices();
    const services = { ...unavailable, http: { ...unavailable.http, request: async (request: Parameters<typeof unavailable.http.request>[0]) => {
        const url = new URL(request.url);
        const token = new Headers(request.headers).get('authorization')?.replace(/^Bearer /u, '') ?? '';
        const allowed = url.pathname === '/v1/apps' && organizationByToken[token] === url.searchParams.get('org_slug');
        return { status: allowed ? 200 : 403, headers: {}, finalUrl: request.url,
            body: new TextEncoder().encode(JSON.stringify(allowed ? { total_apps: 0, apps: [] } : { error: 'unauthorized' })) };
    } } };
    const configuration = createConnectedAccountConfigurationOwner({ ...persistence.configuration, isRuntimeCurrent: () => true });
    const owner = createConnectedAccountAuthenticationAttemptOwner({
        createAttemptId: () => `attempt-${++attempts}`, createAccountId: () => account.accountId, now: () => 1_000,
        accounts: persistence.attempts.accounts, configuration,
        attemptAddresses: transactions.address, deviceTransactions: transactions.device, oauth: transactions.oauth,
        settlement: persistence.attempts.settlement,
        runtime: {
            admit: async () => ({ service, occurrenceId: 'generation-1', descriptor, sourceCustody }),
            isCurrent: () => true,
            invoke: async ({ admission, context, operation, signal }) => invokeConnectedAccountAuthenticationRuntime({
                descriptor: admission.descriptor, mode: flyRuntime.authentication!.modes.token, operation,
                context: { ...context, services, signal: signal ?? new AbortController().signal, invokedAtMs: 1_000,
                    plugin: { id: service.pluginId, version: '1.0.0' }, surface: 'cli',
                    contribution: { id: service.localId, qualifiedId: `${service.pluginId}/connectedAccounts/${service.localId}` } },
                signal, registerRawForRedaction: () => {}, invokeCallback: async work => work(),
            }),
        },
    });
    async function connect(organizationSlug: string, token: string) {
        const attemptId = 'attempt-1';
        expect(await owner.beginConnect({ service, modeId: 'token' })).toMatchObject({ status: 'configurationRequired', attemptId });
        const control = await owner.resolveConfigurationControlTarget({ attemptId });
        expect(await configuration.replaceForControl({ ...control!, expectedRevision: null, values: { organizationSlug }, secretValues: {} }))
            .toMatchObject({ status: 'committed' });
        expect(await owner.continueConnect({ attemptId })).toMatchObject({ status: 'awaitingManual' });
        return owner.submitManual({ attemptId, fields: { token } });
    }
    /** Connection settings: the organization is one form, the key another. */
    async function chooseOrganization(organizationSlug: string) {
        return configuration.replaceForControl({ target: { kind: 'account', account, modeId: 'token' }, mode: descriptor,
            occurrenceId: 'generation-1', sourceCustody, expectedRevision: records.get(account.accountId)!.configurationRevision,
            values: { organizationSlug }, secretValues: {} });
    }
    async function replaceKey(token: string) {
        const begun = await owner.beginReconnect({ account });
        if (begun.status !== 'awaitingManual' || !begun.attemptId) throw new Error(`Reconnect did not ask for a key: ${begun.status}`);
        return owner.submitManual({ attemptId: begun.attemptId, fields: { token } });
    }
    return { owner, records, connect, chooseOrganization, replaceKey };
}

describe('Fly connection reconnect', () => {
    // The Fly provider reads "not found" as deleted. With another organization's key on the same connection,
    // Delete and the ordinary look would report a Machine gone that still runs and costs.
    it('replaces the key of its organization, and refuses to move to another organization', async () => {
        const h = flyConnections({ 'key-one': 'org-one', 'key-one-rotated': 'org-one', 'key-two': 'org-two' });
        try {
            expect(await h.connect('org-one', 'key-one')).toMatchObject({ status: 'connected', account });
            expect(await h.replaceKey('key-one-rotated')).toMatchObject({ status: 'connected', account });
            const { content } = h.records.get(account.accountId)!;
            expect(await h.chooseOrganization('org-two')).toMatchObject({ status: 'committed' });
            expect(await h.replaceKey('key-two'))
                .toMatchObject({ status: 'rejected', code: 'connected_account_reconnect_identity_mismatch' });
            // The key that knows the Machine is still the saved one.
            expect(h.records.get(account.accountId)!.content).toEqual(content);
        } finally { await h.owner.dispose(); }
    });

    it('accepts the key of a connection saved before it recorded its organization, and records it', async () => {
        const h = flyConnections({ 'key-one': 'org-one', 'key-one-rotated': 'org-one' });
        try {
            await h.connect('org-one', 'key-one');
            const saved = h.records.get(account.accountId)!;
            const { providerIdentity: _identity, ...metadata } = saved.metadata;
            h.records.set(account.accountId, { ...saved, metadata });
            expect(await h.replaceKey('key-one-rotated')).toMatchObject({ status: 'connected', account });
            expect(h.records.get(account.accountId)!.metadata.providerIdentity).toMatchObject({ accountId: 'org-one' });
        } finally { await h.owner.dispose(); }
    });
});

describe('machine connections whose provider names the owner of a key', () => {
    type Provider = Readonly<{ runtime: { authentication?: typeof flyRuntime.authentication }; mode: string;
        values?: (owner: string) => Record<string, string>; reply?: (owner: string, body: string) => unknown }>;
    const providers: Readonly<Record<string, Provider>> = {
        Crabbox: { runtime: crabboxRuntime, mode: 'token',
            values: () => ({ endpoint: 'https://crabbox.example.test', namespace: 'team' }),
            reply: owner => ({ owner, org: 'team', auth: 'github' }) },
        Daytona: { runtime: daytonaRuntime, mode: 'token', reply: owner => ({ name: 'Key', organizationId: owner }) },
        DigitalOcean: { runtime: digitalOceanRuntime, mode: 'token',
            reply: owner => ({ account: { status: 'active', uuid: 'same-person', team: { uuid: owner, name: 'Team' } } }) },
        // Docker's key names nobody; the connection signs in with the Docker ID saved beside it.
        'Docker Sandboxes': { runtime: dockerRuntime, mode: 'pat', values: owner => ({ username: owner }) },
        'Railway workspace': { runtime: railwayRuntime, mode: 'token', reply: (owner, body) => body.includes('apiToken {')
            ? { data: { apiToken: { workspaces: [{ id: owner, name: 'Workspace' }] } } }
            : { errors: [{ message: 'Not Authorized', extensions: { code: 'INTERNAL_SERVER_ERROR' } }] } },
    };

    // Reconnect compares only a reported account id; without one another owner's key replaces the saved one,
    // and these providers read its "not found" as a deleted Machine.
    it.each(Object.entries(providers))('%s reports whose key was connected', async (_name, provider) => {
        const declared = provider.runtime.authentication?.modes[provider.mode];
        if (declared?.kind !== 'manual') throw new Error('Expected a key mode');
        const mode = declared;
        async function reportedAccountId(owner: string, token: string) {
            const context = {
                signal: new AbortController().signal, attempt: { kind: 'connect', attemptId: 'attempt-1' },
                configuration: { values: provider.values?.(owner) ?? {} }, attemptCredentials: { set: async () => {} },
                services: { http: { request: async (request: Readonly<{ url: string; body?: Uint8Array }>) => ({ status: 200, headers: {}, finalUrl: request.url,
                    body: new TextEncoder().encode(JSON.stringify(provider.reply?.(owner, new TextDecoder().decode(request.body)))) }) } },
            } as unknown as Parameters<typeof mode.complete>[1];
            const result = await mode.complete({ fields: { token } }, context);
            if (result.status !== 'connected') throw new Error(`Expected a connection: ${JSON.stringify(result)}`);
            return result.providerIdentity?.accountId ?? null;
        }
        const first = await reportedAccountId('owner-one', 'key-one');
        expect(first).not.toBeNull();
        expect(await reportedAccountId('owner-one', 'key-one-rotated')).toBe(first);
        expect(await reportedAccountId('owner-two', 'key-two')).not.toBe(first);
    });
});
