import { describe, expect, it } from 'vitest';
import { applyEnvironmentSecretBindingsPatchV1, DeploymentBindingsPatchV1Schema } from './deploymentBindingPatchV1.js';

describe('Environment variable Machine-grant references', () => {
    it('defaults Railpack plain variables to both phases and honors explicit phase writes and removals', () => {
        const patch = DeploymentBindingsPatchV1Schema.parse({
            set: [
                { purpose: 'variable', name: 'VITE_API', source: { kind: 'value', value: 'default' } },
                { purpose: 'variable', name: 'VITE_API', phase: 'runtime', source: { kind: 'value', value: 'override' } },
                { purpose: 'variable', name: 'NEXT_PUBLIC_SITE', source: { kind: 'value', value: 'both' } },
                { purpose: 'variable', name: 'RUNTIME_ONLY', source: { kind: 'value', value: 'runtime' } },
            ],
            remove: [{ purpose: 'variable', name: 'RUNTIME_ONLY', phase: 'build' }],
        });
        let nextGrant = 0;
        const createGrantRef = () => `00000000-0000-4000-8000-${String(++nextGrant).padStart(12, '0')}`;
        const retained = { purpose: 'variable' as const, name: 'VITE_API', phase: 'runtime' as const,
            grantRef: '00000000-0000-4000-8000-000000000099', source: { kind: 'value' as const, value: 'previous' } };
        const rows = applyEnvironmentSecretBindingsPatchV1([retained], patch, createGrantRef, { railpack: true });
        expect(rows).toHaveLength(5);
        expect(new Set(rows.flatMap(row => row.purpose === 'variable' ? [row.grantRef] : [])).size).toBe(5);
        expect(rows).toEqual(expect.arrayContaining([
            expect.objectContaining({ ...retained, source: { kind: 'value', value: 'override' } }),
            expect.objectContaining({ name: 'VITE_API', phase: 'build', source: { kind: 'value', value: 'default' } }),
            expect.objectContaining({ name: 'NEXT_PUBLIC_SITE', phase: 'build', source: { kind: 'value', value: 'both' } }),
            expect.objectContaining({ name: 'NEXT_PUBLIC_SITE', phase: 'runtime', source: { kind: 'value', value: 'both' } }),
            expect.objectContaining({ name: 'RUNTIME_ONLY', phase: 'runtime', source: { kind: 'value', value: 'runtime' } }),
        ]));
        expect(() => applyEnvironmentSecretBindingsPatchV1([], patch, createGrantRef)).toThrow('deployment_invalid');
    });

    it('promotes retained variable addresses only during a normal binding save', () => {
        const legacy = { purpose: 'variable' as const, phase: 'runtime' as const, name: 'RETAINED',
            source: { kind: 'value' as const, value: 'retained' } };
        const grantRef = '00000000-0000-4000-8000-000000000003';
        expect(applyEnvironmentSecretBindingsPatchV1([legacy], { set: [], remove: [] }, () => grantRef))
            .toEqual([{ ...legacy, grantRef }]);
        expect(legacy).not.toHaveProperty('grantRef');
    });

    it('keeps the opaque reference across replacement and mints a new one for a renamed binding', () => {
        const retainedGrantRef = '00000000-0000-4000-8000-000000000001';
        const renamedGrantRef = '00000000-0000-4000-8000-000000000002';
        const current = [{ purpose: 'variable' as const, phase: 'runtime' as const, name: 'PUBLIC_ENDPOINT',
            grantRef: retainedGrantRef, source: { kind: 'value' as const, value: 'https://before.example.test' } }];
        const replaced = applyEnvironmentSecretBindingsPatchV1(current, {
            set: [{ purpose: 'variable', phase: 'runtime', name: 'PUBLIC_ENDPOINT',
                source: { kind: 'value', value: 'https://after.example.test' } }],
            remove: [],
        }, () => renamedGrantRef);
        expect(replaced).toEqual([{ ...current[0], source: { kind: 'value', value: 'https://after.example.test' } }]);

        const renamed = applyEnvironmentSecretBindingsPatchV1(replaced, {
            set: [{ purpose: 'variable', phase: 'runtime', name: 'PUBLIC_ORIGIN',
                // Editors commonly spread the old persisted value while changing
                // its identity. That stale reference must not transfer to the
                // newly named variable.
                grantRef: retainedGrantRef,
                source: { kind: 'value', value: 'https://after.example.test' } }],
            remove: [{ purpose: 'variable', phase: 'runtime', name: 'PUBLIC_ENDPOINT' }],
        }, () => renamedGrantRef);
        expect(renamed).toEqual([{ purpose: 'variable', phase: 'runtime', name: 'PUBLIC_ORIGIN',
            grantRef: renamedGrantRef, source: { kind: 'value', value: 'https://after.example.test' } }]);
    });
});
