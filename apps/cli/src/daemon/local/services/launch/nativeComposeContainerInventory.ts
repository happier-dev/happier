import { isNativeDefinitionRecord as record } from '@/workspaces/projectSetup/nativePackageScripts';
import type { ProjectNativeContainerObservation, ProjectNativeRuntimeFacts } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { nativeComposeContainerDnsName } from './nativeComposeDnsName';
import { isNativeComposeOneOff } from './nativeComposeGeneration';

export type NativeComposeContainer = ProjectNativeContainerObservation & Readonly<{
    replica?: number;
    cpuLimit?: number;
    state: string; health: string; ports: Readonly<Record<string, unknown>>; workingDirectory?: string;
    startedAtMs?: number; healthSince?: number; oneOff?: true;
    configurationDetails?: NonNullable<ProjectNativeRuntimeFacts['configurationDetails']>[number];
}>;

/** Docker 29.9 inspect arrays retain immutable IDs even after the Compose YAML is removed. */
export function projectNativeComposeContainers(value: unknown, project?: string): readonly NativeComposeContainer[] | null {
    if (!Array.isArray(value)) return null;
    const result: NativeComposeContainer[] = [];
    for (const item of value) {
        if (!record(item) || typeof item.Id !== 'string' || !/^[a-f0-9]{64}$/u.test(item.Id)
            || !record(item.Config) || !record(item.Config.Labels)
            || typeof item.Config.Labels['com.docker.compose.project'] !== 'string'
            || !item.Config.Labels['com.docker.compose.project']
            || project !== undefined && item.Config.Labels['com.docker.compose.project'] !== project
            || typeof item.Config.Labels['com.docker.compose.service'] !== 'string'
            || !record(item.State) || typeof item.State.Status !== 'string'
            || !record(item.NetworkSettings) || item.NetworkSettings.Ports !== null && !record(item.NetworkSettings.Ports)) return null;
        if (item.State.Health !== undefined && (!record(item.State.Health) || typeof item.State.Health.Status !== 'string')) return null;
        const host = record(item.HostConfig) ? item.HostConfig : {};
        const policy = record(host.RestartPolicy) ? host.RestartPolicy : undefined;
        const cpuLimit = typeof host.NanoCpus === 'number' && host.NanoCpus > 0 ? host.NanoCpus / 1e9
            : typeof host.CpuQuota === 'number' && host.CpuQuota > 0 && typeof host.CpuPeriod === 'number' && host.CpuPeriod > 0
                ? host.CpuQuota / host.CpuPeriod : undefined;
        const startedAtMs = typeof item.State.StartedAt === 'string' ? Date.parse(item.State.StartedAt) : NaN;
        const healthSince = record(item.State.Health) ? item.State.Health.Since : undefined;
        const configurationMatches = typeof item.configurationMatches === 'boolean' ? item.configurationMatches : undefined;
        const networkNames = record(item.NetworkSettings.Networks) ? Object.keys(item.NetworkSettings.Networks) : undefined;
        const number = item.Config.Labels['com.docker.compose.container-number'];
        const replica = typeof number === 'string' && /^[1-9]\d*$/u.test(number) ? Number(number) : NaN;
        const nativeImageId = typeof item.Image === 'string' && /^sha256:[a-f0-9]{64}$/u.test(item.Image) ? item.Image : undefined;
        result.push({ ...(cpuLimit === undefined ? {} : { cpuLimit }),
            ...(configurationMatches === undefined ? {} : { configurationMatches }), id: item.Id,
            ...(item.configurationDetails ? { configurationDetails: item.configurationDetails as NonNullable<ProjectNativeRuntimeFacts['configurationDetails']>[number] } : {}),
            composeProject: item.Config.Labels['com.docker.compose.project'], service: item.Config.Labels['com.docker.compose.service'], state: item.State.Status,
            ...(isNativeComposeOneOff(item.Config.Labels) ? { oneOff: true } : Number.isSafeInteger(replica) ? { replica } : {}),
            ...(Number.isSafeInteger(startedAtMs) && startedAtMs > 0 && item.State.Status === 'running' ? { startedAtMs } : {}),
            ...(typeof healthSince === 'number' && Number.isSafeInteger(healthSince) && healthSince > 0 ? { healthSince } : {}),
            ...(typeof item.Name === 'string' && item.Name.startsWith('/') && item.Name.length > 1
                ? { containerName: nativeComposeContainerDnsName(item.Id, item.Name.slice(1)) } : {}),
            ...(networkNames ? { networkNames } : {}),
            ...(typeof item.Config.Labels['com.docker.compose.project.working_dir'] === 'string'
                ? { workingDirectory: item.Config.Labels['com.docker.compose.project.working_dir'] } : {}),
            ...(nativeImageId ? { nativeImageId } : {}),
            ...(typeof item.State.Pid === 'number' && Number.isSafeInteger(item.State.Pid) && item.State.Pid > 0 ? { pid: item.State.Pid } : {}),
            ...(typeof item.RestartCount === 'number' && Number.isSafeInteger(item.RestartCount) && item.RestartCount >= 0 ? { restartCount: item.RestartCount } : {}),
            ...(policy && typeof policy.Name === 'string' ? { restartPolicy: { name: policy.Name,
                ...(typeof policy.MaximumRetryCount === 'number' && Number.isSafeInteger(policy.MaximumRetryCount) && policy.MaximumRetryCount >= 0
                    ? { maximumRetryCount: policy.MaximumRetryCount } : {}) } } : {}),
            health: record(item.State.Health) ? String(item.State.Health.Status) : '', ports: item.NetworkSettings.Ports ?? {} });
    }
    return new Set(result.map(item => item.id)).size === result.length ? result : null;
}
