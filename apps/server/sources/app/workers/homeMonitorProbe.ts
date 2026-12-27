import {
    healthEndpointFailureFactsV1,
    readCertificateHealthCheckV1,
    readDnsHealthCheckV1,
    readHealthEndpointFailureV1,
    readHeartbeatHealthCheckV1,
    readHttpHealthCheckV1,
    readTcpHealthCheckV1,
    resolveHealthDnsRecords,
} from '@happier-dev/cli-common/deploymentHealth';
import type { HealthCheckCauseV1, HealthCheckResultV1, HealthCheckStatusV1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { MAX_HOME_MONITOR_PROBE_TIMEOUT_MS, type HomeMonitorDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';

import { parseIpAddress } from '@/app/net/addressPolicy';
import {
    assertPublicMonitorAddresses,
    createOutboundFetch,
    probeOutboundTcp,
    probeOutboundTls,
    publicMonitorNetworkPolicy,
    settleBeforeAbort,
} from '@/app/net/outboundIdentityFetch';
import { normalizeOutboundHostname, OutboundIdentityEndpointError } from '@/app/net/outboundIdentityNetworkPolicy';
import { isMachinePresenceFresh } from '@/app/presence/timeout';

/** `cause` says why a check fails; one that passes or has no result carries none. */
type ProbeOutcome = { status: HealthCheckStatusV1; cause?: HealthCheckCauseV1 } | { status: 'unavailable'; reason: string };
const vantage = { observer: 'home', vantage: 'outside' } as const;
// Query the public DNS view even when Home itself uses a split-horizon resolver.
const PUBLIC_DNS_RESOLVERS = ['1.1.1.1', '1.0.0.1'];

type ProbeInput = Readonly<{
    now(): number;
    signal: AbortSignal;
    lastAcceptedAt?: number | null;
    machinePresence?: Parameters<typeof isMachinePresenceFresh>[0] | null;
    http?: (url: string, signal: AbortSignal) => Promise<number>;
}>;

export async function probeHomeMonitor(definition: HomeMonitorDefinitionV1, input: ProbeInput): Promise<ProbeOutcome> {
    input.signal.throwIfAborted();
    if (definition.kind === 'daemon_offline') {
        return { status: input.machinePresence && isMachinePresenceFresh(input.machinePresence, input.now()) ? 'up' : 'down' };
    }
    if (definition.kind === 'heartbeat') {
        if (input.lastAcceptedAt === undefined) return { status: 'unavailable', reason: 'heartbeat_endpoint_unavailable' };
        const { result } = readHeartbeatHealthCheckV1({ ...vantage, graceMs: definition.target.graceMs, periodMs: definition.intervalSeconds * 1_000,
            lastAcceptedAt: input.lastAcceptedAt }, input.now());
        return { status: result.status };
    }
    const timeout = AbortSignal.timeout(Math.min(definition.timeoutMs, MAX_HOME_MONITOR_PROBE_TIMEOUT_MS));
    const signal = AbortSignal.any([input.signal, timeout]);
    try {
        // Bound the caller's wait even if a transport operation or its teardown is slow to settle.
        return await settleBeforeAbort(probeNetworkMonitor(definition, input, signal), signal);
    } catch (error) {
        input.signal.throwIfAborted();
        if (timeout.aborted) return unreachable(definition.kind, 'timeout');
        throw error;
    }
}

function unreachable(kind: HealthCheckCauseV1['kind'], failure: Parameters<typeof healthEndpointFailureFactsV1>[0]): ProbeOutcome {
    const facts = healthEndpointFailureFactsV1(failure);
    return { status: 'down', cause: { kind, vantage: vantage.vantage, ...facts,
        reason: failure === 'connection' ? 'connection_failed' : facts.reason } };
}

async function probeNetworkMonitor(
    definition: Exclude<HomeMonitorDefinitionV1, { kind: 'heartbeat' | 'daemon_offline' }>,
    input: Pick<ProbeInput, 'now' | 'http'>,
    signal: AbortSignal,
): Promise<ProbeOutcome> {
    let refusal: OutboundIdentityEndpointError | undefined;
    const context = {
        signal, now: input.now,
        reportIncomplete: (_kind: string, error: unknown) => {
            if (error instanceof OutboundIdentityEndpointError) refusal = error;
        },
    };
    let result: HealthCheckResultV1;
    switch (definition.kind) {
        case 'tcp':
            result = await readTcpHealthCheckV1({ ...vantage, ...definition.target }, {
                ...context, connectTcp: (target, signal) => probeOutboundTcp({ ...target, signal }),
            });
            break;
        case 'dns':
            result = await readDnsHealthCheckV1({ ...vantage, ...definition.target }, {
                ...context,
                resolveDns: async (target, signal) => {
                    const hostname = normalizeOutboundHostname(target.hostname);
                    const literal = parseIpAddress(hostname);
                    if (literal) assertPublicMonitorAddresses([literal.address], '<dns probe>');
                    const result = await resolveHealthDnsRecords({ ...target, hostname: hostname + '.' }, signal, PUBLIC_DNS_RESOLVERS);
                    const addresses = Array.isArray(result)
                        ? result.filter((item): item is string => typeof item === 'string' && parseIpAddress(item) !== null)
                        : [];
                    if (addresses.length) assertPublicMonitorAddresses(addresses, '<dns probe>');
                    return result;
                },
            });
            break;
        case 'certificate':
            result = await readCertificateHealthCheckV1({ ...vantage, target: definition.target,
                minimumValidForMs: definition.target.minimumValidForMs }, {
                ...context,
                http: {
                    request: async ({ url }) => ({ status: 0, headers: {}, body: new Uint8Array(), finalUrl: url,
                        tlsPeer: await probeOutboundTls(new URL(url), signal) }),
                    requestStream: () => { throw new Error('Certificate checks use the TLS peer'); },
                },
            });
            break;
        case 'http': {
            const transport = input.http ? null : createOutboundFetch({ policy: publicMonitorNetworkPolicy, statusOnly: true });
            try {
                result = await readHttpHealthCheckV1({ ...vantage, target: definition.target }, {
                    ...context,
                    http: {
                        requestStream: async ({ url, method, headers }) => {
                            const status = transport ? (await transport.fetch(url, { method, headers, signal })).status
                                : await input.http!(url, signal);
                            return { status, finalUrl: url, headers: {},
                                chunks: (async function* () {})(), dispose: async () => {} };
                        },
                        request: () => { throw new Error('Home HTTP checks use status-only streaming'); },
                    },
                });
            } finally {
                await transport?.close();
            }
            break;
        }
    }
    if (refusal) {
        if (refusal.code === 'outbound_dns_unresolved') return unreachable(definition.kind, 'dns');
        if (refusal.code === 'outbound_transport_failed') {
            const encrypted = 'endpoint' in definition.target && definition.target.endpoint.startsWith('https:');
            return unreachable(definition.kind, readHealthEndpointFailureV1(refusal.reason ?? '', encrypted) ?? 'connection');
        }
        return { status: 'unavailable', reason: refusal.code };
    }
    const { status, cause } = result;
    return { status, ...(cause && (status === 'down' || status === 'degraded') && { cause }) };
}
