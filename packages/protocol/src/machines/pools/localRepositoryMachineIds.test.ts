import { describe, expect, it } from 'vitest';
import { deriveLocalRepositoryMachineIdsForRepositoryV1 } from './machinePoolPlacement.js';
import { MachinePoolResolveInputV1Schema, MachinePoolResolveResultV1Schema } from './v1.js';

const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'acme/repo' };
describe('Session Pool repository locality', () => {
    it('matches exact forge identities and deduplicates Machines across workspaces', () => {
        expect(deriveLocalRepositoryMachineIdsForRepositoryV1([
            { machineId: 'local', repositoryIdentity: repository },
            { machineId: 'local', repositoryIdentity: repository },
            { machineId: 'other', repositoryIdentity: { ...repository, deployment: 'https://forge.example' } },
            { machineId: 'different-repo', repositoryIdentity: { ...repository, repository: 'acme/other' } },
            { machineId: 'unknown' },
            { repositoryIdentity: repository },
        ], repository)).toEqual(['local']);
        expect(deriveLocalRepositoryMachineIdsForRepositoryV1([], repository)).toEqual([]);
    });
    it('accepts explicit empty locality hints and the no-match result', () => {
        const poolId = '99d55938-f860-4af8-8023-01fecec86f35';
        expect(MachinePoolResolveInputV1Schema.parse({ poolId, requestKey: 'draft', purpose: 'session',
            repository, localRepositoryMachineIds: [] })).toMatchObject({ localRepositoryMachineIds: [] });
        expect(MachinePoolResolveResultV1Schema.parse({ kind: 'resolved', poolId, machineId: 'local',
            priorityTier: 0, repositoryLocality: 'none' })).toMatchObject({ repositoryLocality: 'none' });
    });
});
