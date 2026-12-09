import { compareSemVer } from '@happier-dev/protocol/updates/semverComparison';
import { MachineSetupEffectError, type createMachineSetupNativeBackend, type MachineSetupStepObservationV1 } from '@happier-dev/cli-common/machineSetup';

type ArchiveEffects = NonNullable<NonNullable<Parameters<typeof createMachineSetupNativeBackend>[0]>['cloudflaredArchive']>;

export function createCloudflaredArchiveEffects(input: Readonly<{ platform?: string; arch?: string; signal?: AbortSignal }>): ArchiveEffects {
    return {
        async observe(step): Promise<MachineSetupStepObservationV1> {
            const facts = {};
            if (step.version !== 'latest') return { stepId: step.id, status: 'unsupported',
                reason: 'required_fact_unavailable', facts: { ...facts, requiredFact: 'cloudflared_version' } };
            const { resolveCloudflaredExecutable } = await import('@/packagedRuntime/installables/sourceAdapters/cloudflared');
            const observed = await resolveCloudflaredExecutable(input);
            if (observed.ok) {
                const status = step.updateTo && compareSemVer(observed.version, step.updateTo) === -1 ? 'drifted' : 'satisfied';
                return { stepId: step.id, status, facts: { version: observed.version } };
            }
            if (observed.errorCode === 'cloudflared_unsupported_platform') {
                return { stepId: step.id, status: 'unsupported', reason: 'platform_unsupported', facts };
            }
            return { stepId: step.id, status: 'drifted', facts };
        },
        async apply(step) {
            const { installCloudflaredArchive } = await import('@/packagedRuntime/installables/sourceAdapters/cloudflared');
            const installed = await installCloudflaredArchive({ ...input, version: step.version, updateTo: step.updateTo });
            if (!installed.ok) throw new MachineSetupEffectError(installed.errorCode === 'verification-failed' ? 'validation_failed' : 'native_effect_failed');
        },
    };
}
