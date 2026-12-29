import { getSocketAdapterFromEnv, resolveDefaultSocketAdapter, resolveServerFlavorFromEnv } from '@/config/backends';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { readServerConfig, type ServerConfigEnv } from '@happier-dev/protocol/serverConfig/serverConfigCodec';

export type HomeIrohTopologyFailure = 'iroh_multi_instance_unsupported';

type HomeIrohTopology = 'standalone' | 'holder' | 'follower';

/** Redis deployments designate one holder; followers serve through HTTPS. */
export function readHomeIrohTopology(env: ServerConfigEnv): HomeIrohTopology {
    const flavor = resolveServerFlavorFromEnv(env, 'full');
    if (getSocketAdapterFromEnv(env, resolveDefaultSocketAdapter(flavor)) !== 'redis-streams') return 'standalone';
    return readServerConfig(env, SERVER_CONFIG.HAPPIER_HOME_IROH_HOLDER) === true ? 'holder' : 'follower';
}

export function readHomeIrohTopologyFailure(env: ServerConfigEnv): HomeIrohTopologyFailure | null {
    return readHomeIrohTopology(env) === 'follower' ? 'iroh_multi_instance_unsupported' : null;
}
