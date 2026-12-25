import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { accountSettingsParse, applyAccountSettingsSavedSecretMutation, FeaturesResponseSchema, formatSavedSecretCatalogReferenceV1,
    sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { createRequesterSessionCredentialCustody, readRequesterSessionCredentialsForChild } from '@/daemon/sessionEncryption/requesterSessionCredentials';
import { loadInstalledPlugins } from '@/plugins/discovery/load/installed';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot,
    type ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createCliPersonalSavedSecretActionExecute } from '@/settings/secrets/personalSavedSecretActionHost';
import { acquireSavedSecretMaterializerForOperation, withExactSavedSecretResourceForOperation } from '@/settings/secrets/savedSecretCatalogRead';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

const account = (sub: string) => ({ encryption: null,
    token: `e30.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.signature` });
const owner = account('machine-owner');
const guest = account('guest');
const pluginId = 'acme.vault';
const contribution = { pluginId, localId: 'vault' };
const linkedRef = formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: 'linked' });

// Stored sign-in and Account HTTP are the boundaries; registry, custody, settings decoding and acquisition stay real.
vi.mock('@/persistence', async importOriginal => ({ ...await importOriginal<typeof import('@/persistence')>(),
    readStoredCredentials: vi.fn(async () => owner) }));
vi.mock('axios', async importOriginal => {
    const actual = await importOriginal<typeof import('axios')>();
    return { ...actual, default: Object.assign(actual.default.create(), { get: vi.fn(), post: vi.fn(), request: vi.fn() }) };
});

type Person = Readonly<{ id: string; credentials: typeof owner; address: string | null; signIn: string | null }>;

function resources(person: Person) {
    const row = (resourceId: string, content: Parameters<typeof sealSavedSecretResourceStoredContentV1>[0]['content']) => ({
        resourceId, encryptionMode: 'plain' as const, ownerAccountId: person.id, relationship: 'owner' as const,
        displayName: content.name, kind: content.kind, revision: 1, materialStatus: 'ready' as const,
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain', content }) });
    return [
        row('linked', { v: 2, name: 'Linked', kind: 'password',
            source: { kind: 'external', contribution, account: 'team', reference: 'field' } }),
        ...(person.signIn ? [row(`${person.id}-sign-in`, { v: 1, name: 'Vault sign-in', kind: 'token', value: person.signIn })] : []),
    ];
}

function snapshotOf(person: Person): ActiveAccountSettingsSnapshot {
    return { source: 'network', settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], savedSecretCatalogState: 'ready',
        scopeKey: resolveAccountSettingsScopeKeyForToken(person.credentials.token), savedSecretResources: resources(person),
        settings: accountSettingsParse(person.signIn ? applyAccountSettingsSavedSecretMutation({}, { kind: 'replacePluginSecret',
            target: { pluginId, localId: 'token' }, expectedSecretId: null, expectedSecretUpdatedAt: null,
            secretId: formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: `${person.id}-sign-in` }) }).settings : {}) };
}

/** The computer belongs to `machine-owner`, whose own vault is always set up. */
async function setup({ settingsWithheld, ...requester }: Readonly<Pick<Person, 'address' | 'signIn'> & { settingsWithheld?: true }>) {
    const people: readonly Person[] = [
        { id: 'machine-owner', credentials: owner, address: 'https://owner-vault.test', signIn: 'owner-vault-token' },
        { id: 'guest', credentials: guest, ...requester },
    ];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} }))));
    vi.mocked(axios.get).mockImplementation(async (rawUrl, config) => {
        const path = new URL(String(rawUrl)).pathname;
        const person = people.find(candidate => JSON.stringify(config?.headers ?? {}).includes(candidate.credentials.token));
        if (!person) throw new Error(`Unexpected caller for ${path}`);
        if (path.endsWith('/currentness')) return { status: 200, data: { mode: 'plain', version: 1, settingsVersion: 1,
            signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
        if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 1 } };
        if (path.startsWith('/v1/account/plugin-settings/')) return person.address === null ? { status: 503, data: {} }
            : { status: 200, data: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, values: { address: person.address } } } } };
        if (path.endsWith('/resources/materials')) return { status: 200, data: { resources: resources(person)
            .filter(row => (config?.params as { resourceIds?: readonly string[] } | undefined)?.resourceIds?.includes(row.resourceId) ?? true)
            .map(row => ({ resourceId: row.resourceId, encryptionMode: 'plain', recipientEnvelope: null, storedContent: row.storedContent,
                entry: { ref: formatSavedSecretCatalogReferenceV1({ kind: 'shared_resource', id: row.resourceId }), source: 'shared_resource',
                    relationship: 'owner', ownerAccountId: person.id, name: row.displayName, kind: row.kind, revision: 1, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } })) } };
        throw new Error(`Unexpected Account request ${path}`);
    });
    setActiveAccountSettingsSnapshot(snapshotOf(people[0]!));

    /** Every sign-in the source was handed, in order. */
    const signedIn: string[] = [];
    const signIn = async (context: Parameters<NonNullable<Parameters<typeof definePlugin>[0]['secretSources']>[string]['runtime']['acquire']>[1]) => {
        const address = await context.services.settings.forScope({ kind: 'account' }).get('address').catch(() => undefined);
        if (address === undefined) return null;
        const used = `${address} ${await context.services.secrets.get('token', { sourceKind: 'inline' })}`;
        signedIn.push(used);
        return used;
    };
    const plugin = definePlugin({
        id: pluginId, version: '1.0.0', displayName: 'Vault', entrypoints: { daemon: './daemon.mjs' },
        settings: { connection: { version: 1, title: 'Vault', target: { kind: 'plugin' }, scope: 'account', fields: [
            { id: 'address', title: 'Address', schema: { type: 'string' } },
            { id: 'token', title: 'Token', schema: { type: 'string' }, secret: true },
        ] } },
        secretSources: { vault: { declaration: { title: 'Vault' }, runtime: {
            async acquire(_input, context) { const value = await signIn(context); return value === null ? unavailable : { ok: true, value }; },
            async list(input, context) { return await signIn(context) === null ? unavailable : { ok: true, fields: [{ account: input.account, reference: 'field',
                vault: { id: 'v', name: 'Work' }, item: { id: 'i', title: 'Item' }, field: { id: 'f', title: 'Field', kind: 'CONCEALED' } }] }; },
            async store(input, context) { return await signIn(context) === null ? unavailable : { ok: true, account: input.account, reference: 'field' }; },
        } } },
    });
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
        plugins: [{ manifest: plugin.manifest, files: { 'daemon.mjs': 'export function activate() {}' },
            instantiateCommittedModule: () => ({ activate: plugin.activate }) }],
        coldStart: true,
        async resolveContributes(happyHomeDir) {
            return createResolvedContributionRegistry(projectLoadedPluginContributes({
                loadResult: await loadInstalledPlugins({ happyHomeDir }), provenance: 'external' }));
        },
    });
    const sources = fixture.registry.secretSources;
    if (!sources) throw new Error('Secret source host is missing');
    const snapshot = snapshotOf(people[1]!);
    const machineAdmission = { actorAccountId: 'guest', custodianAccountId: 'machine-owner', role: 'manage' as const };
    // The computer's own runtime, as a Start on somebody else's computer receives it.
    const requesterContext = createInvocationSavedSecretOperationContextV1({ snapshot, settingsWithheld, credentials: guest, machineAdmission,
        serverHttpBaseUrl: 'https://home.example.test', isCurrent: async () => true, secretSources: sources });
    return { fixture, sources, signedIn, snapshot, machineAdmission, requesterContext };
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.mocked(axios.get).mockReset();
    resetActiveAccountSettingsSnapshotForTests();
});

const ownVault = { address: 'https://guest-vault.test', signIn: 'guest-vault-token' };
const unavailable = { ok: false, code: 'source_unavailable', repair: 'configure' } as const;
const sourceFailure = { code: 'source_unavailable', repair: 'configure' };
const target = { account: 'team', vaultId: 'v', title: 'Token', value: 'stored-value' };

describe('vault sources on somebody else\'s computer', () => {
    it('starts, lists and stores with the requester\'s own address and sign-in', async () => {
        const { fixture, sources, signedIn, snapshot, requesterContext } = await setup(ownVault);
        try {
            expect(await sources.acquire({ contribution, account: 'team', reference: 'field' }))
                .toEqual({ ok: true, value: 'https://owner-vault.test owner-vault-token' });
            signedIn.length = 0;
            const own = 'https://guest-vault.test guest-vault-token';
            const started = await acquireSavedSecretMaterializerForOperation({ snapshot, operationContext: requesterContext, references: [{ ref: linkedRef }] });
            expect(started.resolve(linkedRef)).toMatchObject({ status: 'ready', value: own });
            expect(await createCliPersonalSavedSecretActionExecute({ credentials: guest, operationContext: requesterContext,
                home: async () => { throw new Error('Browsing must not mutate'); } })(
                { actionId: 'secrets.list', input: { source: { contribution, account: 'team' } }, context: { surface: 'cli' } }))
                .toMatchObject({ fields: [{ reference: 'field' }] });
            expect(await sources.store(contribution, target, { requester: requesterContext })).toMatchObject({ ok: true });
            expect(signedIn).toEqual([own, own, own]);
        } finally { await fixture.dispose(); }
    });

    it.each([
        ['has no sign-in of their own', { ...ownVault, signIn: null }],
        ['has a sign-in but the plugin settings can\'t be read', { ...ownVault, address: null }],
        ['has an encrypted Account, whose settings stay off this computer', { ...ownVault, settingsWithheld: true as const }],
    ])('refuses instead of using the computer\'s sign-in when the requester %s', async (_label, requester) => {
        const { fixture, sources, signedIn, snapshot, requesterContext } = await setup(requester);
        try {
            const started = await acquireSavedSecretMaterializerForOperation({ snapshot, operationContext: requesterContext, references: [{ ref: linkedRef }] });
            expect(started.resolve(linkedRef)).toMatchObject({ status: 'temporarily_unavailable', sourceFailure,
                failureCause: { phase: 'secrets.vault_read', errorCode: 'source_unavailable' } });
            expect(await sources.listFields(contribution, { account: 'team' }, { requester: requesterContext })).toEqual(unavailable);
            expect(await sources.store(contribution, target, { requester: requesterContext })).toEqual(unavailable);
            expect(signedIn).toEqual([]);
        } finally { await fixture.dispose(); }
    });

    it('gives an Agent in the requester\'s Session the requester\'s own sign-in', async () => {
        const { fixture, sources, signedIn, snapshot, machineAdmission } = await setup(ownVault);
        const directory = await mkdtemp(join(tmpdir(), 'vault-session-'));
        try {
            // The daemon keeps the admitted requester in the Session's private file; the runner that serves the Agent reads only that.
            const custody = await createRequesterSessionCredentialCustody({ happyHomeDir: directory, sessionId: 'guest-session', credentials: guest,
                attribution: { serverId: configuration.activeServerId, accountId: 'guest', machineId: 'owner-machine', installationId: 'installation' },
                machineAdmission });
            vi.stubEnv('HAPPIER_SESSION_REQUESTER_SESSION_ID', 'guest-session');
            const credentials = await readRequesterSessionCredentialsForChild(custody.path);
            if (!credentials) throw new Error('Missing requester runner credentials');
            const operationContext = createInvocationSavedSecretOperationContextV1({ snapshot, credentials,
                serverHttpBaseUrl: 'https://home.example.test', isCurrent: async () => true, secretSources: sources });
            const own = 'https://guest-vault.test guest-vault-token';
            expect((await acquireSavedSecretMaterializerForOperation({ snapshot, operationContext, references: [{ ref: linkedRef }] }))
                .resolve(linkedRef)).toMatchObject({ status: 'ready', value: own });
            expect(await createCliPersonalSavedSecretActionExecute({ credentials, operationContext,
                home: async () => { throw new Error('Browsing must not mutate'); } })({ actionId: 'secrets.list',
                input: { source: { contribution, account: 'team' } }, context: { surface: 'agent', actionCaller: { kind: 'session', sessionId: 'guest-session' } } }))
                .toMatchObject({ fields: [{ reference: 'field' }] });
            expect(signedIn).toEqual([own, own]);
        } finally {
            vi.unstubAllEnvs();
            await fixture.dispose();
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('keeps the computer\'s own sign-in for its owner when only one resource is read', async () => {
        const { fixture, sources } = await setup(ownVault);
        try {
            expect(await withExactSavedSecretResourceForOperation({ credentials: owner, serverHttpBaseUrl: 'https://home.example.test',
                resourceId: 'linked', secretSources: sources, isCurrent: () => true }, material => material.value))
                .toBe('https://owner-vault.test owner-vault-token');
        } finally { await fixture.dispose(); }
    });

    it('is unavailable to admitted work that carries no requester Account', async () => {
        const { fixture, sources, signedIn, snapshot, machineAdmission } = await setup(ownVault);
        try {
            const started = await acquireSavedSecretMaterializerForOperation({ snapshot, machineAdmission, secretSources: sources,
                isCurrent: () => true, references: [{ ref: linkedRef }] });
            expect(started.resolve(linkedRef)).toMatchObject({ status: 'temporarily_unavailable', sourceFailure,
                failureCause: { phase: 'secrets.vault_read', errorCode: 'source_unavailable' } });
            expect(signedIn).toEqual([]);
        } finally { await fixture.dispose(); }
    });
});
