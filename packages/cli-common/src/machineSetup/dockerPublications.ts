import type { MachineSetupNativeCommandResult } from './nativeBackend.js';

/** One container port that Docker publishes on this computer. */
export type DockerPublication = Readonly<{
    containerName?: string;
    /** Compose's own labels; they say where a container came from, they prove nothing. */
    composeService?: string; composeWorkingDirectory?: string;
    protocol: 'tcp' | 'udp'; hostAddress: string; hostPort: number; containerPort: number;
}>;

const label = (name: string) => `{{json (index .Config.Labels "com.docker.compose.${name}")}}`;
const format = `{"name":{{json .Name}},"ports":{{json .NetworkSettings.Ports}},"service":${label('service')},"directory":${label('project.working_dir')}}`;

/** What running containers publish. Docker can enforce a publication by address
 * translation with no listening process. Only this projection is read, never a
 * container's environment or logs. Undefined when Docker does not answer. */
export async function readDockerPublications(docker: (args: readonly string[]) => Promise<MachineSetupNativeCommandResult>,
    exceptContainerId?: string): Promise<DockerPublication[] | undefined> {
    const listed = await docker(['container', 'ls', '--no-trunc', '--format', '{{json .ID}}']);
    if (listed.code !== 0) return;
    let ids: unknown[];
    try { ids = listed.stdout.trim() ? listed.stdout.trim().split('\n').map(line => JSON.parse(line) as unknown) : []; } catch { return; }
    if (!ids.every((id): id is string => typeof id === 'string' && id !== '')) return;
    ids = ids.filter(id => id !== exceptContainerId);
    if (!ids.length) return [];
    // A container that ended meanwhile makes Docker exit non-zero beside the others' answers.
    const inspected = await docker(['container', 'inspect', '--format', format, '--', ...ids.map(String)]);
    return inspected.stdout.trim().split('\n').flatMap(line => {
        let value: unknown;
        try { value = JSON.parse(line); } catch { return []; }
        if (!value || typeof value !== 'object' || !('ports' in value)
            || !value.ports || typeof value.ports !== 'object') return [];
        const text = (key: string) => { const found: unknown = Reflect.get(value, key); return typeof found === 'string' && found ? found : undefined; };
        const containerName = text('name')?.replace(/^\//, ''), composeService = text('service'), composeWorkingDirectory = text('directory');
        const container = { ...(containerName ? { containerName } : {}), ...(composeService ? { composeService } : {}),
            ...(composeWorkingDirectory ? { composeWorkingDirectory } : {}) };
        return Object.entries(value.ports).flatMap(([key, endpoints]) => {
            const match = /^(\d+)\/(tcp|udp)$/.exec(key);
            return match && Array.isArray(endpoints) ? endpoints.flatMap(endpoint => endpoint && typeof endpoint === 'object'
                && typeof endpoint.HostIp === 'string' && Number(endpoint.HostPort) > 0 ? [{ ...container,
                    protocol: match[2] as 'tcp' | 'udp', hostAddress: endpoint.HostIp as string, hostPort: Number(endpoint.HostPort),
                    containerPort: Number(match[1]) }] : []) : [];
        });
    });
}
