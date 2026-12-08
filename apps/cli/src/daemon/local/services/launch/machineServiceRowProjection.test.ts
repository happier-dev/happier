import { describe, expect, it } from 'vitest';
import { MachineServiceRowV1Schema } from '@happier-dev/protocol/actions/specs/machine/services';
import { projectMachineServiceName } from './machineServiceRowProjection';
import { projectMachineServicePreflightRow } from './machineServicePreflightSelection';

describe('Machine native service display projection', () => {
    const adapter = { pluginId: 'happier.machine.services', localId: 'compose' };
    const hash = `happier-${'a'.repeat(64)}`;
    it('uses the admitted watch label and identity instead of the discovered native name', () => {
        const identity = { kind: 'adopted' as const, machineId: 'machine', serviceId: 'watch', watchId: 'watch', watchRevision: 'revision' };
        expect(projectMachineServiceName({ name: hash, adapter }, { name: 'Production database', identity }))
            .toEqual({ name: 'Production database', identity });
    });
    it('resolves a managed native hash through its Environment instance without parsing it', () => {
        const identity = { kind: 'deployment' as const, machineId: 'machine', environmentId: 'production',
            environmentInstanceId: 'production-instance', composeService: 'web', serviceId: 'production-instance/web' };
        expect(projectMachineServiceName({ name: hash, adapter }, { name: 'web', identity }))
            .toEqual({ name: 'web', identity });
    });
    it('keeps an adopted hash unresolved while retaining the adopted identity', () => {
        const identity = { kind: 'adopted' as const, machineId: 'machine', serviceId: 'watch', watchId: 'watch', watchRevision: 'revision' };
        expect(projectMachineServiceName({ name: hash, adapter }, { name: hash, identity }))
            .toEqual({ name: hash, identity, nameResolution: 'unresolved_environment' });
    });
    it('retains unowned project names and marks an unresolved Happier Environment without stripping its hash', () => {
        expect(projectMachineServiceName({ name: 'shop-api', adapter })).toEqual({ name: 'shop-api' });
        for (const name of [hash, `happier-g-${'b'.repeat(64)}`]) {
            expect(projectMachineServiceName({ name, adapter })).toEqual({ name, nameResolution: 'unresolved_environment' });
        }
        expect(projectMachineServiceName({ name: hash, adapter: { ...adapter, localId: 'systemd' } }))
            .toEqual({ name: hash });
    });
    it('projects a matched native container name onto native.displayName during preflight without altering unrelated rows (QA-CUT74-1202 Cut 81 R11)', () => {
        const base = MachineServiceRowV1Schema.parse({
            serviceId: 'svc-harbor',
            name: 'Harbor',
            authority: 'project',
            lifecyclePurpose: 'deployment',
            generation: 'gen-1',
            state: 'running',
            port: 18085,
            accounting: {},
            capabilities: { start: true, stop: true, restart: true, logs: true, accounting: false },
        });
        const projected = projectMachineServicePreflightRow(
            base,
            { ports: [], nativeNames: [], displayNames: ['cedar-ridge-harbor'] },
            ['cedar-ridge-harbor'],
        );
        expect(projected.native?.displayName).toBe('cedar-ridge-harbor');
        expect(projected.port).toBe(18085);
        expect(projectMachineServicePreflightRow(base, { ports: [18085], nativeNames: [], displayNames: [] }, ['cedar-ridge-harbor'])).toBe(base);
    });
});
