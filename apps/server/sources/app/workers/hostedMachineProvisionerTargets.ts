export const hostedMachineProvisionerTargets = {
    'happier.machine.e2b/sandbox': {
        origin: 'https://api.e2b.app', httpsHostSuffixes: ['e2b.app'], methods: ['GET', 'POST', 'DELETE'],
        headerName: 'x-api-key', headerPrefix: '', purpose: 'cloud-api', environmentKeys: [],
        localId: 'e2b',
        load: () => import('../../../../../packages/plugins/machine-e2b/src/index').then(module => module.PLUGIN),
    },
    'happier.machine.vercel/sandbox': {
        origin: 'https://api.vercel.com', httpsHostSuffixes: [], methods: ['GET', 'POST', 'DELETE', 'PATCH'],
        headerName: 'authorization', headerPrefix: 'Bearer ', purpose: 'cloud-api',
        environmentKeys: ['VERCEL_TEAM_ID', 'VERCEL_PROJECT_ID'],
        localId: 'vercel',
        load: () => import('../../../../../packages/plugins/machine-vercel/src/index').then(module => module.PLUGIN),
    },
} as const;

export type HostedMachineProvisionerTargetKey = keyof typeof hostedMachineProvisionerTargets;

export function readHostedMachineProvisionerTargetKey(pluginId: string, localId: string): HostedMachineProvisionerTargetKey | null {
    const key = `${pluginId}/${localId}`;
    return Object.hasOwn(hostedMachineProvisionerTargets, key) ? key as HostedMachineProvisionerTargetKey : null;
}
