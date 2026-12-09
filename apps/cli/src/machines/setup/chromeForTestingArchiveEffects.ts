import { MachineSetupEffectError, type createMachineSetupNativeBackend, type MachineSetupStepObservationV1 } from '@happier-dev/cli-common/machineSetup';
import {
    installChromiumForTesting, resolveChromeStableVersion, resolveInstalledChromiumForTesting,
} from '@/packagedRuntime/installables/sourceAdapters/chromiumForTesting';

type Effects = NonNullable<NonNullable<Parameters<typeof createMachineSetupNativeBackend>[0]>['chromeForTestingArchive']>;
type Step = Parameters<Effects['observe']>[0];

function isOlder(installed: string, stable: string): boolean {
    const current = installed.split('.').map(Number);
    const target = stable.split('.').map(Number);
    const index = current.findIndex((component, index) => component !== target[index]);
    return index >= 0 && current[index]! < target[index]!;
}

export function createChromeForTestingArchiveEffects(target: Readonly<{
    platform?: string; arch?: string; signal?: AbortSignal;
}>): Effects & { checkForUpdate(): Promise<{ update: Step | null } | null> } {
    return {
        async checkForUpdate() {
            const installed = await resolveInstalledChromiumForTesting(target);
            if (!installed) return null;
            const stable = await resolveChromeStableVersion(target);
            if (!stable) throw new MachineSetupEffectError('required_fact_unavailable');
            return { update: isOlder(installed.pinnedVersion, stable)
                ? { id: 'update-chrome-for-testing', kind: 'chromeForTestingArchive', updateTo: stable }
                : null };
        },
        async observe(step): Promise<MachineSetupStepObservationV1> {
            const installed = await resolveInstalledChromiumForTesting(target);
            if (!installed) return { stepId: step.id, status: 'unavailable', reason: 'required_fact_unavailable', facts: {} };
            const version = installed.pinnedVersion;
            return { stepId: step.id, status: isOlder(version, step.updateTo) ? 'drifted' : 'satisfied', facts: { version } };
        },
        async apply(step) {
            const result = await installChromiumForTesting({ ...target, updateTo: step.updateTo });
            if (!result.ok) throw new MachineSetupEffectError(result.errorCode === 'verification-failed' ? 'validation_failed' : 'native_effect_failed');
        },
    };
}
