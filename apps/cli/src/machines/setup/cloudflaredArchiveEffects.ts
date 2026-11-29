import { MachineSetupEffectError, type createMachineSetupNativeBackend } from '@happier-dev/cli-common/machineSetup';
import { CLOUDFLARED_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';

type ArchiveEffects = NonNullable<NonNullable<Parameters<typeof createMachineSetupNativeBackend>[0]>['cloudflaredArchive']>;

export function createCloudflaredArchiveEffects(input: Readonly<{ platform?: string; arch?: string; signal?: AbortSignal }>): ArchiveEffects {
    return {
        async observe(step) {
            const facts = { version: step.version };
            if (step.version !== CLOUDFLARED_RECIPE_REF_V1.revision) return { stepId: step.id, status: 'unsupported',
                reason: 'required_fact_unavailable', facts: { ...facts, requiredFact: 'cloudflared_version' } };
            const { resolveCloudflaredExecutable } = await import('@/packagedRuntime/installables/sourceAdapters/cloudflared');
            const observed = await resolveCloudflaredExecutable(input);
            if (observed.ok) return { stepId: step.id, status: 'satisfied', facts };
            if (observed.errorCode === 'cloudflared_unsupported_platform') {
                return { stepId: step.id, status: 'unsupported', reason: 'platform_unsupported', facts };
            }
            return { stepId: step.id, status: 'drifted', facts };
        },
        async apply(step) {
            const { installCloudflaredArchive } = await import('@/packagedRuntime/installables/sourceAdapters/cloudflared');
            const installed = await installCloudflaredArchive({ ...input, version: step.version });
            if (!installed.ok) throw new MachineSetupEffectError(installed.errorCode === 'verification-failed' ? 'validation_failed' : 'native_effect_failed');
        },
    };
}
