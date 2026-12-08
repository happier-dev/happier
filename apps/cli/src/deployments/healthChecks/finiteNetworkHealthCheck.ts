import { createConnection } from 'node:net';
import {
    readDnsAnswerHealthCheckV1 as readDnsAnswer,
    readDnsHealthCheckV1 as readDns,
    readTcpHealthCheckV1 as readTcp,
    resolveHealthDnsRecords,
} from '@happier-dev/cli-common/deploymentHealth';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

type DnsContext = Parameters<typeof readDnsAnswer>[1];
type TcpContext = Parameters<typeof readTcp>[1];

const connectTcp: TcpContext['connectTcp'] = (check, signal) => new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host: check.host, port: check.port, signal });
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('error', error => { socket.destroy(); reject(error); });
});

function reportIncomplete(kind: 'tcp' | 'dns', error: unknown): void {
    logger.warnLocalFile(`[Deployment health] ${kind.toUpperCase()} observation unavailable`,
        projectActionFailureCauseV1(error, `deployment.health.${kind}`, { allowUnknownErrorCode: false }));
}

export function readDnsAnswerHealthCheckV1(check: Parameters<typeof readDnsAnswer>[0], context: Omit<DnsContext, 'resolveDns' | 'reportIncomplete'>) {
    return readDnsAnswer(check, { ...context, resolveDns: resolveHealthDnsRecords, reportIncomplete });
}

export function readDnsHealthCheckV1(check: Parameters<typeof readDns>[0], context: Omit<DnsContext, 'resolveDns' | 'reportIncomplete'>) {
    return readDns(check, { ...context, resolveDns: resolveHealthDnsRecords, reportIncomplete });
}

export function readTcpHealthCheckV1(check: Parameters<typeof readTcp>[0], context: Omit<TcpContext, 'connectTcp' | 'reportIncomplete'>) {
    return readTcp(check, { ...context, connectTcp, reportIncomplete });
}
