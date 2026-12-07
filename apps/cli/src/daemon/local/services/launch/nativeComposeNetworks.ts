import { disconnectNativeCaddyNetworks } from '@happier-dev/cli-common/machineSetup';

/** Release project-owned networks without disturbing another running or stopped workload. */
export async function removeUnusedNativeComposeNetworks(input: Readonly<{
    projects: readonly string[];
    retainedNetworkNames?: ReadonlySet<string>;
    run(args: readonly string[]): Promise<Readonly<{ exitCode: number | null; stdout: string; stderr?: string }>>;
}>): Promise<string | null> {
    const networkIds = new Set<string>();
    const projectSet = new Set(input.projects);
    if (!projectSet.size) return null;
    const format = input.retainedNetworkNames
        ? '{{.ID}}\t{{.Name}}\t{{.Label "com.docker.compose.project"}}'
        : '{{.ID}}\t{{.Label "com.docker.compose.project"}}';
    const networks = await input.run(['network', 'ls', '--no-trunc', '--filter',
        'label=com.docker.compose.project', '--format', format]);
    if (networks.exitCode !== 0) return 'network_observation_unavailable';
    for (const row of networks.stdout.trim().split(/\r?\n/u).filter(Boolean)) {
        const parts = row.split('\t');
        const id = parts[0];
        const name = input.retainedNetworkNames ? parts[1] : undefined;
        const project = input.retainedNetworkNames ? parts[2] : parts[1];
        if (!id || (input.retainedNetworkNames && !name)) return 'network_observation_unavailable';
        if (!project || !projectSet.has(project)) continue;
        // An external declaration can reference a native network by ID.
        if (name && (input.retainedNetworkNames?.has(name) || input.retainedNetworkNames?.has(id))) continue;
        networkIds.add(id);
    }
    if (!networkIds.size) return null;
    const detached = await disconnectNativeCaddyNetworks({ networkIds: [...networkIds], onlyUnused: true }, {
        run: async command => {
            const result = await input.run(command.args);
            return { code: result.exitCode, stdout: result.stdout, stderr: result.stderr ?? '' };
        },
    });
    if (detached.status !== 'ready') return detached.reason;
    const removals = await Promise.all([...networkIds].map(async id => {
        // Network inspect omits stopped containers. Docker's all-state listing
        // is the holder authority, including another retained generation.
        const holders = await input.run(['ps', '--all', '--no-trunc', '--filter', `network=${id}`, '--format', '{{.ID}}']);
        if (holders.exitCode !== 0) return 'network_observation_unavailable';
        if (holders.stdout.trim()) return null;
        const removal = await input.run(['network', 'rm', id]);
        if (removal.exitCode !== 0) return removal.exitCode === null ? 'network_removal_unproved' : 'network_removal_failed';
        return null;
    }));
    return removals.find(result => result !== null) ?? null;
}
