import type { SystemTaskRunState, SystemTaskRunner } from '@/components/systemTasks/types';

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
