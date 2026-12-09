import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';
import { MachineSetupEffectError, type createMachineSetupNativeBackend, type MachineSetupStepObservationV1 } from '@happier-dev/cli-common/machineSetup';

type ArchiveEffects = NonNullable<NonNullable<Parameters<typeof createMachineSetupNativeBackend>[0]>['railpackArchive']>;

export function createRailpackArchiveEffects(input: Readonly<{
    platform?: string; arch?: string; machineStateRoot?: string; signal?: AbortSignal;
}>): ArchiveEffects {
    return {
        async observe(step): Promise<MachineSetupStepObservationV1> {
            if (step.version !== 'latest') return { stepId: step.id, status: 'unsupported',
                reason: 'required_fact_unavailable', facts: { requiredFact: 'railpack_version' } };
            const { resolveRailpackExecutable } = await import('@/packagedRuntime/installables/sourceAdapters/railpack');
            const availability = await resolveRailpackExecutable(input);
            const facts = { version: step.version };
            if (availability.ok) {
                const status = step.updateTo && compareSemVer(availability.version, step.updateTo) === -1 ? 'drifted' : 'satisfied';
                return { stepId: step.id, status, facts: { version: availability.version } };
            }
            switch (availability.errorCode) {
                case 'railpack_setup_required': return { stepId: step.id, status: 'drifted', facts };
                case 'railpack_unsupported_platform': return { stepId: step.id, status: 'unsupported',
                    reason: 'required_fact_unavailable', facts: { ...facts, requiredFact: 'railpack_linux_x64_or_arm64' } };
                case 'railpack_install_conflict': return { stepId: step.id, status: 'unavailable',
                    reason: 'foreign_effect_conflict', facts };
            }
        },
        async apply(step) {
            const { installRailpackArchive } = await import('@/packagedRuntime/installables/sourceAdapters/railpack');
            const result = await installRailpackArchive({ ...input, version: step.version, updateTo: step.updateTo });
            if (!result.ok) throw new MachineSetupEffectError(result.errorCode === 'verification-failed' ? 'validation_failed' : 'native_effect_failed');
        },
    };
}
