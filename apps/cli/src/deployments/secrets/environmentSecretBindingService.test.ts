import { machineSecretGrantTestIssuer } from '@/deployments/secrets/machineSecretGrant.testkit';
import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { prepareEnvironmentSecretBindings } from './environmentSecretBindingService';
import { machineSecretGrantTestKeys } from '@/deployments/secrets/machineSecretGrant.testkit';

describe('prepareEnvironmentSecretBindings single-flight materializer', () => {
    it('invokes an async materializer factory only once when resolving multiple unique secrets concurrently', async () => {
        const { publicKey } = generateKeyPairSync('ed25519');
        const rawEd25519PublicKey = new Uint8Array(publicKey.export({ format: 'der', type: 'spki' }).subarray(-32));
        const secretBinding = (name: string, resourceId: string, grantRef: string): EnvironmentSecretBindingV1 => ({
            purpose: 'variable',
            phase: 'runtime',
            name,
            grantRef,
            source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(resourceId), resourceRevision: 1 },
        });
        const values = new Map([
            [formatSharedSavedSecretRefV1('secret-1'), 'value-1'],
            [formatSharedSavedSecretRefV1('secret-2'), 'value-2'],
            [formatSharedSavedSecretRefV1('secret-3'), 'value-3'],
        ]);
        let releaseFactory!: () => void;
        const factoryGate = new Promise<void>(resolve => { releaseFactory = resolve; });
        const materializerFactory = vi.fn(async () => {
            await factoryGate;
            return {
                readSharedResourceRevisionRefusal: () => null,
                resolve: (ref: string) => {
                    const value = values.get(ref);
                    return value ? { status: 'ready' as const, value } : { status: 'missing' as const };
                },
            } as never;
        });
        const assertCurrent = vi.fn(async () => {});
        const promise = prepareEnvironmentSecretBindings({ issuer: machineSecretGrantTestIssuer,
            environmentId: 'env-1',
            bindings: [
                secretBinding('ONE', 'secret-1', '00000000-0000-4000-8000-000000000041'),
                secretBinding('TWO', 'secret-2', '00000000-0000-4000-8000-000000000042'),
                secretBinding('THREE', 'secret-3', '00000000-0000-4000-8000-000000000043'),
            ],
            previousBindings: [],
            runtimeInstallations: [{ machineId: 'machine-1', installationId: 'inst-1', publicKey: rawEd25519PublicKey,
                xWingPublicKey: (await machineSecretGrantTestKeys()).xWingPublicKey }],
            existingGrants: [],
            materializer: materializerFactory,
            assertCurrent,
        });
        await vi.waitFor(() => expect(materializerFactory).toHaveBeenCalledTimes(1));
        releaseFactory();
        const prepared = await promise;
        expect(materializerFactory).toHaveBeenCalledTimes(1);
        expect(assertCurrent).toHaveBeenCalledTimes(2);
        expect(prepared.grants).toHaveLength(3);
    });
});
