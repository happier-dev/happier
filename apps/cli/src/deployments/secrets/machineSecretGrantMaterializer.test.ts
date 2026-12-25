import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';
import type { EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { machineSecretGrantXWingContextV1, sealMachineSecretGrantBoxV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { createSavedSecretMaterializerV1, type SavedSecretCatalogResourceInputV1 } from '@/settings/secrets/savedSecretCatalog';
import { prepareEnvironmentSecretBindings } from './environmentSecretBindingService';
import { prepareEnvironmentSecretBindingsForLaunch } from './prepareEnvironmentSecretBindingsForLaunch';
import * as custody from './machineSecretGrant';
import { projectDeploymentFailure } from '@/deployments/deploymentFailure';
import { machineSecretGrantTestKeys } from '@/deployments/secrets/machineSecretGrant.testkit';

afterEach(() => vi.restoreAllMocks());

const seed = new Uint8Array(32).fill(42);
const issuer = { homeId: 'environment-home', accountId: 'issuing-member' };
const installation = { machineId: 'runtime', installationId: 'installed', publicKey: nacl.sign.keyPair.fromSeed(seed).publicKey };
const assertCurrent = async () => {};
const ref = formatSharedSavedSecretRefV1('credential');
const binding: EnvironmentSecretBindingV1 = { purpose: 'variable', phase: 'runtime', name: 'PASSWORD',
    grantRef: '00000000-0000-4000-8000-000000000001', source: { kind: 'secret', ref, resourceRevision: 3 } };

function resource(mode: 'plain' | 'e2ee'): SavedSecretCatalogResourceInputV1 {
    const key = new Uint8Array(32).fill(9);
    const content = { v: 1 as const, name: 'Database credential', kind: 'password' as const, value: 'materializer-sentinel-83bf' };
    return {
        resourceId: 'credential', ownerAccountId: 'resource-owner', displayName: content.name,
        kind: content.kind, encryptionMode: mode, revision: 3, materialStatus: 'ready', capabilities: { use: true },
        ...(mode === 'e2ee' ? { resourceDataKey: key } : {}),
        storedContent: mode === 'plain' ? { t: 'plain', v: content }
            : sealSavedSecretResourceStoredContentV1({ resourceId: 'credential', mode, resourceDataKey: key,
                content, randomBytes: length => new Uint8Array(length).fill(17) }),
    };
}

function materializer(row: SavedSecretCatalogResourceInputV1) {
    return createSavedSecretMaterializerV1({ accountSettings: {}, settingsSecretsReadKeys: [],
        resources: [row], resourceCatalogState: 'ready', isCurrent: () => true });
}

async function prepare(row: SavedSecretCatalogResourceInputV1, bindings = [binding]) {
    return prepareEnvironmentSecretBindings({ issuer, environmentId: 'environment', bindings, previousBindings: [],
        runtimeInstallations: [{ ...installation, xWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey }],
        ...(bindings.some(binding => binding.purpose === 'variable' && binding.phase === 'build')
            ? { buildInstallation: { ...installation, xWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey } } : {}),
        existingGrants: [], materializer: materializer(row), assertCurrent });
}

describe('exact installation grant materialization through Saved Secrets', () => {
    it('requires a new grant for subject-only seals and replaces one through an unchanged Environment save', async () => {
        const keys = await machineSecretGrantTestKeys(seed);
        const subject = { v: 1 as const, kind: 'secret' as const, environmentId: 'environment',
            machineId: installation.machineId, installationId: installation.installationId, resourceId: 'credential', resourceRevision: 3 };
        const content = { kind: 'secret', value: 'materializer-sentinel-83bf' };
        const legacyGrant = { ...subject, sealedContent: await sealMachineSecretGrantBoxV1({
            plaintext: new TextEncoder().encode(JSON.stringify({ subject, content })),
            recipientXWingPublicKey: keys.xWingPublicKey, context: machineSecretGrantXWingContextV1(subject),
            randomBytes: length => new Uint8Array(randomBytes(length)),
        }) };
        const launch = { environmentId: subject.environmentId, machineId: installation.machineId,
            installationId: installation.installationId, installationXWingSeed: keys.xWingSeed, phase: 'runtime' as const,
            bindings: [binding], assertCurrent };
        const save = { environmentId: subject.environmentId, bindings: [binding], previousBindings: [binding],
            runtimeInstallations: [{ ...installation, xWingPublicKey: keys.xWingPublicKey }], existingGrants: [legacyGrant],
            materializer: materializer(resource('e2ee')), assertCurrent, issuer };

        const oldLaunch = await prepareEnvironmentSecretBindingsForLaunch({ ...launch, grants: [legacyGrant] }).then(prepared => {
            prepared.dispose();
            return { opened: true };
        }, error => error);
        const { grants } = await prepareEnvironmentSecretBindings(save);
        expect.soft(oldLaunch).toMatchObject({ data: { code: 'client_required' } });
        expect(grants).toHaveLength(1);
        expect(grants[0]).toMatchObject(subject);
        expect(grants[0]?.sealedContent).not.toEqual(legacyGrant.sealedContent);
        const prepared = await prepareEnvironmentSecretBindingsForLaunch({ ...launch, grants });
        expect(prepared.env).toEqual({ PASSWORD: content.value });
        prepared.dispose();
    });

    it('recognizes unchanged mounted files on one installation without a fingerprint another reader can reproduce', async () => {
        const fingerprint = async (installationXWingSeed: Uint8Array, content: string) => {
            const prepared = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: 'environment',
                machineId: installation.machineId, installationId: installation.installationId, installationXWingSeed,
                phase: 'runtime', bindings: [], grants: [], assertCurrent });
            try { return prepared.fingerprintMountedFiles(content); } finally { prepared.dispose(); }
        };
        const own = new Uint8Array(32).fill(1);
        const first = await fingerprint(own, 'password');
        expect(await fingerprint(own, 'password')).toBe(first);
        expect(await fingerprint(own, 'renewed')).not.toBe(first);
        expect(await fingerprint(new Uint8Array(32).fill(2), 'password')).not.toBe(first);
    });

    it('names unavailable bound secrets without disclosing their references or values', async () => {
        const emptyGrant = await custody.sealMachineSecretGrant({ issuer, subject: { v: 1, kind: 'secret', environmentId: 'environment',
            machineId: installation.machineId, installationId: installation.installationId, resourceId: 'credential', resourceRevision: 3 },
            installationXWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey, content: { kind: 'secret', value: '' } });
        for (const grants of [[], [emptyGrant]]) {
            const error = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: 'environment', machineId: installation.machineId,
                installationId: installation.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, phase: 'runtime',
                bindings: [binding], grants, assertCurrent }).catch(error => error);
            expect(error).toMatchObject({ data: { code: 'secret_missing', details: { missingRequiredSecretNames: ['PASSWORD'], deployable: false } } });
            expect(projectDeploymentFailure('secret_missing', error)).toMatchObject({ ok: false, errorCode: 'secret_missing',
                details: { missingRequiredSecretNames: ['PASSWORD'], deployable: false } });
            expect(JSON.stringify(error)).not.toMatch(/credential|materializer-sentinel/);
        }
    });

    it('reports required project declarations that have no runtime secret binding', async () => {
        await expect(prepareEnvironmentSecretBindingsForLaunch({ environmentId: 'environment', machineId: installation.machineId,
            installationId: installation.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, phase: 'runtime',
            requirements: [{ name: 'MISSING', kind: 'secret', required: true }, { name: 'OPTIONAL', kind: 'secret', required: false },
                { name: 'CONFIG', kind: 'config', required: true }],
            bindings: [], grants: [], assertCurrent })).rejects.toMatchObject({ data: { code: 'secret_missing',
                details: { missingRequiredSecretNames: ['MISSING'], deployable: false } } });
    });

    it('refuses wrong-mode, inaccessible, stale and missing-key material with the deployment secret refusal', async () => {
        const plain = resource('plain');
        const encrypted = resource('e2ee');
        for (const row of [
            { ...plain, encryptionMode: 'e2ee' as const },
            { ...encrypted, encryptionMode: 'plain' as const },
            { ...plain, capabilities: { use: false } },
            { ...plain, revision: 4 },
            { ...encrypted, resourceDataKey: undefined },
        ]) {
            await expect(prepare(row)).rejects.toMatchObject({ data: { code: 'secret_missing' } });
        }
    });

    it.each(['plain', 'e2ee'] as const)('opens one %s revision for two exact names, without Account keys on the target', async mode => {
        const row = resource(mode);
        const second: EnvironmentSecretBindingV1 = { ...binding, name: 'PASSWORD_ALIAS',
            grantRef: '00000000-0000-4000-8000-000000000002' };
        const bindings = [binding, second];
        const prepared = await prepare(row, bindings);
        expect(prepared.grants).toHaveLength(1);
        expect(prepared.referencedSavedSecretRevisions).toEqual([{ resourceId: 'credential', revision: 3,
            requiredBindings: [{ purpose: 'variable', phase: 'runtime' }] }]);
        expect(JSON.stringify(prepared)).not.toContain('materializer-sentinel-83bf');
        // Call-through instrumentation measures the explicit once-per-revision
        // cost contract; the opener and all crypto/domain logic stay real.
        const opens = vi.spyOn(custody, 'openMachineSecretGrant');
        const launch = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: 'environment', machineId: installation.machineId,
            installationId: installation.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, phase: 'runtime',
            bindings, grants: prepared.grants, assertCurrent });
        expect(launch.env).toEqual({ PASSWORD: 'materializer-sentinel-83bf', PASSWORD_ALIAS: 'materializer-sentinel-83bf' });
        expect(opens).toHaveBeenCalledTimes(1);
        expect(launch.secretValues).toEqual(['materializer-sentinel-83bf']);
        expect(launch.refs).toEqual([{ resourceId: 'credential', resourceRevision: 3 }]);
        launch.dispose();
        expect(Object.keys(launch.env)).toEqual([]);
        await expect(launch.recheck()).rejects.toMatchObject({ data: { code: 'secret_missing' } });
    });

    it('keeps non-secret variable names inside the installation envelope while the daemon still injects them', async () => {
        const bindings: EnvironmentSecretBindingV1[] = [
            { purpose: 'variable', phase: 'runtime', name: 'PUBLIC_ENDPOINT', grantRef: '00000000-0000-4000-8000-000000000003',
                source: { kind: 'value', value: 'https://api.example.test' } },
            { purpose: 'variable', phase: 'runtime', name: 'PUBLIC_REGION', grantRef: '00000000-0000-4000-8000-000000000004',
                source: { kind: 'value', value: 'eu-west-1' } },
        ];
        const prepared = await prepareEnvironmentSecretBindings({ issuer, environmentId: 'environment', bindings, previousBindings: [],
            runtimeInstallations: [{ ...installation, xWingPublicKey: (await machineSecretGrantTestKeys(seed)).xWingPublicKey }], existingGrants: [], assertCurrent });

        expect(JSON.stringify(prepared.grants)).not.toContain('PUBLIC_ENDPOINT');
        expect(JSON.stringify(prepared.grants)).not.toContain('PUBLIC_REGION');

        const launch = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: 'environment', machineId: installation.machineId,
            installationId: installation.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, phase: 'runtime',
            bindings, grants: prepared.grants, assertCurrent });
        expect(launch.env).toEqual({ PUBLIC_ENDPOINT: 'https://api.example.test', PUBLIC_REGION: 'eu-west-1' });
        launch.dispose();
    });

    type Variable = Extract<EnvironmentSecretBindingV1, { purpose: 'variable' }>;
    const variable = (name: string, source: Variable['source'], index: number): Variable =>
        ({ purpose: 'variable', phase: 'runtime', name, grantRef: `00000000-0000-4000-8000-0000000001${index}0`, source });
    const launchWithLogin = async (input: Readonly<{ address: string; password: string; login: Readonly<{ username?: string; password?: string; database?: string }>;
        without?: string }>) => {
        const row = resource('plain');
        if (row.storedContent?.t !== 'plain') throw new Error('Expected a plain Saved Secret fixture');
        const stored = { ...row, storedContent: { t: 'plain' as const, v: { ...row.storedContent.v, value: input.password } } };
        const source = { kind: 'reference' as const, environmentId: 'database', export: 'db', via: 'auto' as const, login: input.login };
        const bindings = [variable('DATABASE_URL', source, 1), variable('DB_USER', { kind: 'value', value: 'app user' }, 2),
            variable('DB_NAME', { kind: 'value', value: 'shop/eu' }, 3), { ...binding, name: 'DB_PASSWORD' }]
            .filter(entry => entry.purpose === 'variable' && entry.name !== input.without);
        const { grants } = await prepare(stored, bindings);
        return prepareEnvironmentSecretBindingsForLaunch({ environmentId: 'environment', machineId: installation.machineId,
            installationId: installation.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, phase: 'runtime',
            bindings, grants, assertCurrent, resolveNonSecret: async () => input.address });
    };

    it.each([
        ['postgres', 'postgres://10.0.0.4:5432', { username: 'DB_USER', password: 'DB_PASSWORD', database: 'DB_NAME' },
            'postgres://app%20user:p%40ss%3A%2F%23%3F@10.0.0.4:5432/shop%2Feu'],
        ['mysql without a database name', 'mysql://10.0.0.4:3306', { username: 'DB_USER', password: 'DB_PASSWORD' },
            'mysql://app%20user:p%40ss%3A%2F%23%3F@10.0.0.4:3306'],
        ['mongodb, whose user belongs to the admin database', 'mongodb://10.0.0.4:27017', { username: 'DB_USER', password: 'DB_PASSWORD', database: 'DB_NAME' },
            'mongodb://app%20user:p%40ss%3A%2F%23%3F@10.0.0.4:27017/shop%2Feu?authSource=admin'],
        ['redis, which has a password alone', 'redis://10.0.0.4:6379', { password: 'DB_PASSWORD' },
            'redis://:p%40ss%3A%2F%23%3F@10.0.0.4:6379'],
    ])('gives the app one address with its login for %s and keeps the login out of the recorded address', async (_engine, address, login, joined) => {
        const launch = await launchWithLogin({ address, password: 'p@ss:/#?', login });
        try {
            expect(launch.env.DATABASE_URL).toBe(joined);
            expect(launch.env.DB_PASSWORD).toBe('p@ss:/#?');
            expect(launch.referenceAddresses).toEqual([expect.objectContaining({ name: 'DATABASE_URL', address })]);
            expect(JSON.stringify(launch.referenceAddresses)).not.toMatch(/p@ss|p%40ss/);
            expect(launch.secretValues).toEqual(expect.arrayContaining([joined, 'p@ss:/#?', 'p%40ss%3A%2F%23%3F']));
            // A plain word such as a user name is not hidden from the app's log on its own.
            expect(launch.secretValues).not.toContain('app user');
        } finally { launch.dispose(); }
    });

    it('delivers just the selected alias with login from its own build phase', async () => {
        const row = resource('plain');
        const build = (...args: Parameters<typeof variable>): EnvironmentSecretBindingV1 => ({ ...variable(...args), phase: 'build' });
        const bindings = [
            build('DIRECT_URL', { kind: 'reference', environmentId: 'database', export: 'direct', via: 'auto',
                login: { username: 'DB_USER', database: 'DB_NAME' } }, 1),
            build('DB_USER', { kind: 'value', value: 'build-user' }, 2),
            build('DB_NAME', { kind: 'value', value: 'build-db' }, 3),
            variable('DB_USER', { kind: 'value', value: 'runtime-user' }, 4),
        ];
        const { grants } = await prepare(row, bindings);
        const launch = await prepareEnvironmentSecretBindingsForLaunch({ environmentId: 'environment', machineId: installation.machineId,
            installationId: installation.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed,
            phase: 'build', railpack: true, buildVariableAliases: new Map([['DIRECT_URL', 'BUILD_DATABASE_URL']]),
            bindings, grants, assertCurrent, resolveNonSecret: async () => 'postgres://10.0.0.4:5432' });
        try {
            expect(launch.env).toEqual({ BUILD_DATABASE_URL: 'postgres://build-user@10.0.0.4:5432/build-db' });
        } finally { launch.dispose(); }
    });

    it('names the login variable the Environment no longer has instead of starting the app without a login', async () => {
        await expect(launchWithLogin({ address: 'postgres://10.0.0.4:5432', password: 'p@ss', login: { username: 'DB_USER', password: 'DB_PASSWORD' },
            without: 'DB_PASSWORD' })).rejects.toMatchObject({ data: { code: 'secret_missing',
                details: { missingRequiredSecretNames: ['DB_PASSWORD'], deployable: false } } });
    });

    it('rejects replaced installation, withdrawn grants and tampered ciphertext before returning an overlay', async () => {
        const row = resource('e2ee');
        const prepared = await prepare(row);
        const input = { environmentId: 'environment', machineId: installation.machineId,
            installationId: installation.installationId, installationXWingSeed: (await machineSecretGrantTestKeys(seed)).xWingSeed, phase: 'runtime' as const,
            bindings: [binding], grants: prepared.grants, assertCurrent };
        for (const changed of [
            { installationId: 'replacement' },
            { environmentId: 'another-environment' },
            { installationXWingSeed: new Uint8Array(32).fill(4) },
            // Withdrawal deletes the installation row. The authenticated private
            // reader can return an empty set; this owner still knows the binding.
            { grants: [] },
            { grants: prepared.grants.map(grant => ({ ...grant, sealedContent: grant.sealedContent.slice(0, -8) })) },
        ]) {
            await expect(prepareEnvironmentSecretBindingsForLaunch({ ...input, ...changed }))
                .rejects.toMatchObject({ data: { code: 'secret_missing' } });
        }
    });
});
