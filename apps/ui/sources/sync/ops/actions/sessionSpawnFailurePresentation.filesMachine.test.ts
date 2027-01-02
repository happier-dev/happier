import { describe, expect, it } from 'vitest';
import { t } from '@/text';
import { MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC } from '@happier-dev/protocol/machines/machineAccessV1';
import { projectOpenProjectRefusalV1 } from '@happier-dev/protocol/projects/openProjectV1';
import { resolveSessionSpawnNewActionFailureMessage } from './sessionSpawnFailurePresentation';

describe('a start whose files are on a computer that is off', () => {
    const refusal = projectOpenProjectRefusalV1({ kind: 'refused', code: 'target_unavailable', effectAttempted: false,
        unavailableMachine: { machineId: 'laptop', diagnostic: MACHINE_OFFLINE_AVAILABILITY_DIAGNOSTIC } });

    it('names that computer and not the chosen one', () => {
        expect(resolveSessionSpawnNewActionFailureMessage(refusal, 'details', { displayName: 'Shared server',
            filesMachine: { machineId: 'laptop', displayName: 'Laptop' } })).toBe(t('errors.machineNotAnsweringNamed', { machine: 'Laptop' }));
    });

    it('never borrows the chosen computer\'s name for it', () => {
        expect(resolveSessionSpawnNewActionFailureMessage(refusal, 'details', { displayName: 'Shared server' }))
            .toBe(t('errors.machineNotAnswering'));
    });
});
