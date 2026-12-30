import type { SystemTaskRunState, SystemTaskRunner } from '@/components/systemTasks/types';
import { resolveSetupSurfacePolicy } from '@/sync/domains/server/setup/setupSurfacePolicy';

/** Why this App can't run SSH setup, or null when it can. The setup Actions and their approval both read it. */
export function readMachineAddSshRefusal(runner: SystemTaskRunner): 'browser' | 'unavailable' | null {
    if (!resolveSetupSurfacePolicy().machine.allowRemoteSshMachineSetup) return 'unavailable';
    if (runner.mode === 'unavailable') return 'browser';
    return runner.mode === 'native' && runner.capabilities?.nativeSsh?.available === false ? 'unavailable' : null;
}

/** The native runner has no SSH-agent transport; UI and Action admission consume this capability fact. */
export function getMachineAddSshSupportedAuthModes(runner: SystemTaskRunner) {
    return runner.mode === 'native' ? ['keyfile', 'password'] as const : ['agent', 'keyfile', 'password'] as const;
}

export function readMachineAddSshResultMachineId(result: SystemTaskRunState['result'] | undefined): string | null {
    const data: unknown = result?.ok ? result.data : null;
    return data && typeof data === 'object' && !Array.isArray(data) && 'machineId' in data && typeof data.machineId === 'string'
        ? data.machineId || null
        : null;
}
