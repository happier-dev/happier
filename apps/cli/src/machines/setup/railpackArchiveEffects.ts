import { MachineSetupEffectError, type createMachineSetupNativeBackend } from '@happier-dev/cli-common/machineSetup';
import { RAILPACK_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';

type ArchiveEffects = NonNullable<NonNullable<Parameters<typeof createMachineSetupNativeBackend>[0]>['railpackArchive']>;

export function createRailpackArchiveEffects(input: Readonly<{
    platform?: string; arch?: string; machineStateRoot?: string; signal?: AbortSignal;
}>): ArchiveEffects {
    return {
        async observe(step) {
            if (step.version !== RAILPACK_RECIPE_REF_V1.revision) return { stepId: step.id, status: 'unsupported',
                reason: 'required_fact_unavailable', facts: { requiredFact: 'railpack_version' } };
            const { resolveRailpackExecutable } = await import('@/packagedRuntime/installables/sourceAdapters/railpack');
            const availability = await resolveRailpackExecutable(input);
            const facts = { version: step.version };
            if (availability.ok) return { stepId: step.id, status: 'satisfied', facts };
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
            const result = await installRailpackArchive({ ...input, version: step.version });
            if (!result.ok) throw new MachineSetupEffectError(result.errorCode === 'verification-failed' ? 'validation_failed' : 'native_effect_failed');
        },
    };
}
