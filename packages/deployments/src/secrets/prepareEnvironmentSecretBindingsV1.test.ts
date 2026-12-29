import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { prepareEnvironmentSecretBindingsV1 } from './prepareEnvironmentSecretBindingsV1.js';
import { sealMachineSecretGrantEnvelopeV1 } from './sealMachineSecretGrantEnvelopeV1.js';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

it('captures backup credential references before placement without acquiring material', async () => {
    const binding: EnvironmentSecretBindingV1 = { purpose: 'backupDestination', configKey: 'destination',
        role: 'repositoryPassword', source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('backup-password'), resourceRevision: 3 } };
    const prepared = await prepareEnvironmentSecretBindingsV1({ environmentId: 'environment', bindings: [binding],
        previousBindings: [binding], runtimeInstallations: [], existingGrants: [], async assertCurrent() {},
        async resolveSecret() { throw new Error('Unplaced references must not acquire secret material'); },
        sealGrant() { throw new Error('Unplaced references have no installation recipient'); } });
    expect(prepared).toMatchObject({ grants: [], referencedSavedSecretRevisions: [{ resourceId: 'backup-password', revision: 3 }] });
});

it('captures Build variables before a builder is selected without acquiring material', async () => {
    const bindings: EnvironmentSecretBindingV1[] = [
        { purpose: 'variable', name: 'BUILD_MODE', phase: 'build', grantRef: '00000000-0000-4000-8000-000000000001',
            source: { kind: 'value', value: 'production' } },
        { purpose: 'variable', name: 'BUILD_TOKEN', phase: 'build', grantRef: '00000000-0000-4000-8000-000000000002',
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('build-token'), resourceRevision: 3 } },
    ];
    const prepared = await prepareEnvironmentSecretBindingsV1({ environmentId: 'environment', bindings,
        previousBindings: [], runtimeInstallations: [], existingGrants: [], async assertCurrent() {},
        async resolveSecret() { throw new Error('Unplaced variables must not acquire secret material'); },
        sealGrant() { throw new Error('Unplaced variables have no installation recipient'); } });
    expect(prepared).toMatchObject({ grants: [], requiredSecretUses: [],
        referencedSavedSecretRevisions: [{ resourceId: 'build-token', revision: 3,
            requiredBindings: [{ purpose: 'variable', phase: 'build' }] }] });
});

type ReferenceComponent = Extract<EnvironmentSecretBindingV1['source'], { kind: 'reference' }>['component'];
const reference = (component: ReferenceComponent): EnvironmentSecretBindingV1 => ({
    purpose: 'variable', phase: 'runtime', name: 'DATABASE_CONNECTION',
    grantRef: '00000000-0000-4000-8000-000000000010',
    source: { kind: 'reference', environmentId: 'database-environment', export: 'database', via: 'privateNetwork',
        ...(component ? { component } : {}) },
});

describe('Machine reinstall re-seals every grant from sources the person still has', () => {
    const secret: EnvironmentSecretBindingV1 = { purpose: 'variable', phase: 'runtime', name: 'API_TOKEN',
        grantRef: '00000000-0000-4000-8000-000000000021', source: { kind: 'secret', ref: formatSharedSavedSecretRefV1('api-token'), resourceRevision: 2 } };
    const value: EnvironmentSecretBindingV1 = { purpose: 'variable', phase: 'runtime', name: 'MODE',
        grantRef: '00000000-0000-4000-8000-000000000020', source: { kind: 'value', value: 'production' } };
    const installation = (installationId: string) => [{ machineId: 'machine', installationId, publicKey: new Uint8Array(32), xWingPublicKey: new Uint8Array(1216) }];
    // The installation key adapter is the only substituted boundary: the subject names the recipient installation.
    const sealGrant: Parameters<typeof prepareEnvironmentSecretBindingsV1>[0]['sealGrant'] = input =>
        sealMachineSecretGrantEnvelopeV1({ ...input, seal: async plaintext => Buffer.from(plaintext).toString('base64') });
    const prepare = (installationId: string, existingGrants: Parameters<typeof prepareEnvironmentSecretBindingsV1>[0]['existingGrants'],
        resolveSecret: () => Promise<string>) => prepareEnvironmentSecretBindingsV1({ environmentId: 'environment',
        bindings: [secret, value], previousBindings: [secret, value], runtimeInstallations: installation(installationId),
        existingGrants, sealGrant, resolveSecret, async assertCurrent() {} });

    it('seals the Saved Secret and the Environment value to the current installation and keeps no retired grant', async () => {
        const retired = await prepare('retired', [], async () => 'token-v2');
        const resolved: string[] = [];
        const current = await prepare('current', retired.grants, async () => { resolved.push('api-token'); return 'token-v2'; });
        expect(resolved).toEqual(['api-token']);
        expect(current.grants).toHaveLength(2);
        expect(current.grants.map(grant => grant.installationId)).toEqual(['current', 'current']);
        expect(current.grants.some(grant => retired.grants.includes(grant))).toBe(false);
        expect(current.requiredSecretUses).toEqual([{ resourceId: 'api-token', resourceRevision: 2,
            machineId: 'machine', installationId: 'current' }]);
    });

    it('seals a reference again when only the names of its login variables changed', async () => {
        const address = (password: string): EnvironmentSecretBindingV1 => ({ ...value, name: 'DATABASE_URL', source: { kind: 'reference',
            environmentId: 'database', export: 'postgres', via: 'auto', login: { username: 'DB_USER', password } } });
        const save = (next: EnvironmentSecretBindingV1, previous: readonly EnvironmentSecretBindingV1[],
            existingGrants: Parameters<typeof prepareEnvironmentSecretBindingsV1>[0]['existingGrants']) => prepareEnvironmentSecretBindingsV1({
            environmentId: 'environment', bindings: [next], previousBindings: previous, runtimeInstallations: installation('current'),
            existingGrants, sealGrant, async resolveSecret() { return missing(); }, async assertCurrent() {} });
        const missing = (): never => { throw new Error('A reference opens no Saved Secret'); };
        const first = await save(address('DB_PASSWORD'), [], []);
        const same = await save(address('DB_PASSWORD'), [address('DB_PASSWORD')], first.grants);
        const renamed = await save(address('APP_PASSWORD'), [address('DB_PASSWORD')], first.grants);
        expect(same.grants[0]?.sealedContent).toEqual(first.grants[0]?.sealedContent);
        expect(renamed.grants[0]?.sealedContent).not.toEqual(first.grants[0]?.sealedContent);
    });

    it('refuses instead of dropping a secret the person can no longer open', async () => {
        const retired = await prepare('retired', [], async () => 'token-v2');
        await expect(prepare('current', retired.grants, async () => {
            throw createActionExecuteFailureError({ ok: false, errorCode: 'secret_missing', error: 'secret_missing' });
        })).rejects.toMatchObject({ code: 'secret_missing' });
    });
});

describe('Environment reference grant preparation', () => {
    it.each([
        { name: 'refreshes endpoint ciphertext when selecting host', previous: undefined, next: 'host' },
        { name: 'refreshes host ciphertext when selecting port', previous: 'host', next: 'port' },
        { name: 'retains ciphertext when the component is unchanged', previous: 'host', next: 'host' },
    ] as const)('$name', async ({ previous, next }) => {
        const key = randomBytes(32);
        // The host crypto adapter is the only substituted boundary; preparation
        // and the canonical envelope author both run unchanged.
        const sealGrant: Parameters<typeof prepareEnvironmentSecretBindingsV1>[0]['sealGrant'] = input =>
            sealMachineSecretGrantEnvelopeV1({ ...input, async seal(plaintext) {
                const iv = randomBytes(12);
                const cipher = createCipheriv('aes-256-gcm', key, iv);
                const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
                return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64');
            } });
        const open = (sealedContent: string): unknown => {
            const sealed = Buffer.from(sealedContent, 'base64');
            const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12));
            decipher.setAuthTag(sealed.subarray(12, 28));
            return JSON.parse(Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8'));
        };
        const input = { environmentId: 'application-environment',
            runtimeInstallations: [{ machineId: 'machine', installationId: 'installation', publicKey: new Uint8Array(32), xWingPublicKey: new Uint8Array(1216) }],
            sealGrant, async assertCurrent() {} };
        const previousBindings = [reference(previous)];
        const initial = await prepareEnvironmentSecretBindingsV1({ ...input, bindings: previousBindings,
            previousBindings: [], existingGrants: [] });
        const binding = reference(next);
        const prepared = await prepareEnvironmentSecretBindingsV1({ ...input, bindings: [binding],
            previousBindings, existingGrants: initial.grants });
        expect(prepared.grants).toHaveLength(1);
        expect(open(prepared.grants[0]!.sealedContent)).toMatchObject({
            subject: { kind: 'environmentValues', environmentId: input.environmentId,
                binding: { purpose: binding.purpose, phase: 'runtime', grantRef: binding.grantRef } },
            content: { kind: 'environmentValues', binding: { purpose: binding.purpose, phase: 'runtime', name: 'DATABASE_CONNECTION',
                grantRef: binding.grantRef }, definition: binding.source },
        });
        if (previous === next) expect(prepared.grants[0]!.sealedContent).toBe(initial.grants[0]!.sealedContent);
    });
});

describe('managed database login replacement', () => {
    const controller = { machineId: 'controller', installationId: 'controller-installation', publicKey: new Uint8Array(32), xWingPublicKey: new Uint8Array(1216) };
    const login = (resourceId: string): Extract<EnvironmentSecretBindingV1, { purpose: 'dataRole' }> => ({ purpose: 'dataRole', targetLinkId: 'database-link', role: 'write',
        source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision: 1 } });
    const sealGrant: Parameters<typeof prepareEnvironmentSecretBindingsV1>[0]['sealGrant'] = input =>
        sealMachineSecretGrantEnvelopeV1({ ...input, seal: async plaintext => Buffer.from(plaintext).toString('base64') });
    const prepare = (operationalDestinations: readonly ReturnType<typeof login>[], resolved: string[]) =>
        prepareEnvironmentSecretBindingsV1({ environmentId: 'environment', bindings: [login('public-login')],
            previousBindings: [login('private-login')], runtimeInstallations: [], existingGrants: [], sealGrant,
            // The host admission names the controller for the incumbent and the replacement use of one Link role.
            operationalDestinations: operationalDestinations.map(binding => ({ binding, installations: [controller] })),
            async resolveSecret(source) { resolved.push(source.ref); return 'login-url'; }, async assertCurrent() {} });

    it('seals the replacement Saved Secret to the admitted controller', async () => {
        const resolved: string[] = [];
        const prepared = await prepare([login('public-login'), login('private-login')], resolved);
        expect(resolved).toEqual([formatSharedSavedSecretRefV1('public-login')]);
        expect(prepared.requiredSecretUses).toEqual([{ resourceId: 'public-login', resourceRevision: 1,
            machineId: 'controller', installationId: 'controller-installation' }]);
    });

    it('never seals a replacement through the incumbent login destination alone', async () => {
        const resolved: string[] = [];
        await expect(prepare([login('private-login')], resolved)).rejects.toMatchObject({ code: 'secret_missing',
            failureCause: { phase: 'deployment.bindings.prepare.destination' } });
        expect(resolved).toEqual([]);
    });
});

describe('concurrent secret resolution', () => {
    it('resolves unique unretained secrets concurrently with one post-resolution assertCurrent before sealing', async () => {
        const sealGrant: Parameters<typeof prepareEnvironmentSecretBindingsV1>[0]['sealGrant'] = input =>
            sealMachineSecretGrantEnvelopeV1({ ...input, seal: async plaintext => Buffer.from(plaintext).toString('base64') });
        const installations = [
            { machineId: 'machine-a', installationId: 'inst-a', publicKey: new Uint8Array(32), xWingPublicKey: new Uint8Array(1216) },
            { machineId: 'machine-b', installationId: 'inst-b', publicKey: new Uint8Array(32), xWingPublicKey: new Uint8Array(1216) },
        ];
        const secretBinding = (name: string, resourceId: string, grantRef: string): EnvironmentSecretBindingV1 => ({
            purpose: 'variable', phase: 'runtime', name, grantRef,
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision: 1 },
        });
        const retainedBinding = secretBinding('RETAINED', 'retained-secret', '00000000-0000-4000-8000-000000000030');
        const secretA = secretBinding('SECRET_A', 'secret-a', '00000000-0000-4000-8000-000000000031');
        const secretB = secretBinding('SECRET_B', 'secret-b', '00000000-0000-4000-8000-000000000032');
        const secretC = secretBinding('SECRET_C', 'secret-c', '00000000-0000-4000-8000-000000000033');
        const initial = await prepareEnvironmentSecretBindingsV1({
            environmentId: 'env-1',
            bindings: [retainedBinding],
            previousBindings: [],
            runtimeInstallations: installations,
            existingGrants: [],
            sealGrant,
            async resolveSecret() { return 'retained-value'; },
            async assertCurrent() {},
        });
        const resolvers = new Map<string, () => void>();
        const gates = new Map<string, Promise<void>>();
        for (const id of ['secret-a', 'secret-b', 'secret-c']) {
            gates.set(formatSharedSavedSecretRefV1(id), new Promise<void>(resolve => { resolvers.set(id, resolve); }));
        }
        let inFlight = 0;
        let maxInFlight = 0;
        const assertCurrent = vi.fn(async () => {});
        const resolveSecret = vi.fn(async (source: Extract<EnvironmentSecretBindingV1['source'], { kind: 'secret' }>) => {
            inFlight++;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await gates.get(source.ref);
            inFlight--;
            return `val:${source.ref}`;
        });
        const promise = prepareEnvironmentSecretBindingsV1({
            environmentId: 'env-1',
            bindings: [retainedBinding, secretA, secretB, secretC],
            previousBindings: [retainedBinding],
            runtimeInstallations: installations,
            existingGrants: initial.grants,
            sealGrant,
            resolveSecret,
            assertCurrent,
        });
        await vi.waitFor(() => expect(maxInFlight).toBe(3));
        for (const resolve of resolvers.values()) resolve();
        const prepared = await promise;
        expect(resolveSecret).toHaveBeenCalledTimes(3);
        // 1 initial assertCurrent at entry + 1 post-resolution assertCurrent before sealing.
        expect(assertCurrent).toHaveBeenCalledTimes(2);
        expect(prepared.grants).toHaveLength(8);
    });
});
