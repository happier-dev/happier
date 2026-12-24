import { readServerConfig } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';
import { isIP } from 'node:net';

import { parseIpCidr } from '@/app/net/addressPolicy';
import { hostedDatabaseOutboundNetworkPolicy, normalizeOutboundHostname,
    type OutboundNetworkPolicy } from '@/app/net/outboundIdentityNetworkPolicy';

type DatabaseEngine = 'postgresql' | 'mysql';
type TcpPolicy = OutboundNetworkPolicy & Readonly<{ allowedPorts: readonly number[] }>;

/** Read the Private Broker operator's setting; malformed input keeps the public default. */
export function readHostedDatabaseNetworkPolicy(env: NodeJS.ProcessEnv, engine: DatabaseEngine): TcpPolicy {
    const publicPolicy = hostedDatabaseOutboundNetworkPolicy(engine);
    const value: unknown = readServerConfig(env, SERVER_CONFIG.HAPPIER_HOSTED_DATABASE_PRIVATE_ALLOWLIST);
    if (!value || typeof value !== 'object' || Array.isArray(value)
        || Object.keys(value).some(key => key !== 'hostnames' && key !== 'cidrs')
        || !('hostnames' in value) || !Array.isArray(value.hostnames) || value.hostnames.length === 0
        || !('cidrs' in value) || !Array.isArray(value.cidrs) || value.cidrs.length === 0) {
        return publicPolicy;
    }
    const hostnames: unknown[] = value.hostnames;
    const cidrs: unknown[] = value.cidrs;
    if (!hostnames.every((host): host is string => typeof host === 'string'
            && (isIP(normalizeOutboundHostname(host)) !== 0
                || /^[a-z0-9.-]+$/u.test(normalizeOutboundHostname(host))))
        || !cidrs.every((cidr): cidr is string => typeof cidr === 'string' && parseIpCidr(cidr) !== null)) {
        return publicPolicy;
    }
    return { ...publicPolicy, address: { kind: 'privateAllowlist',
        hostnames: hostnames.map(normalizeOutboundHostname), cidrs } };
}
