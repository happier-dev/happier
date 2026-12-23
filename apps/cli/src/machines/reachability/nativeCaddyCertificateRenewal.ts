import { isIP } from 'node:net';
import { connect, type ConnectionOptions } from 'node:tls';
import type { NativeCaddyPublishedEndpoint } from '@happier-dev/cli-common/machineSetup';
import { isRecord } from '@happier-dev/protocol/common/records';
import { readTlsLeafFacts } from '../../utils/readTlsLeafFacts';
import type { DeploymentDomainCertificateRenewalObservationV1 } from '@happier-dev/protocol/deployments/deploymentDomainV1';

type Attempt = Readonly<{
    lastAttemptAt: number;
    failureCode: 'certificate_renewal_failed' | null;
}>;

/** Caddy v2.10.2 / CertMagic v0.24.0 logs the retry once after all issuers fail.
 * An individual issuer error also occurs when a later issuer succeeds. */
export function readCaddyCertificateRenewalAttempt(text: string, hostname: string): Attempt | null {
    let latest: Attempt | null = null;
    let latestTimestamp = -1;
    const renewalPrefix = `[${hostname}] Renew:`;
    for (const line of text.split('\n')) {
        let entry: unknown;
        try { entry = JSON.parse(line); } catch { continue; }
        if (!isRecord(entry) || entry.logger !== 'tls.renew' || typeof entry.ts !== 'number'
            || !Number.isSafeInteger(Math.floor(entry.ts * 1000)) || entry.ts <= latestTimestamp) continue;
        const failed = entry.msg === 'will retry' && typeof entry.error === 'string' && entry.error.startsWith(renewalPrefix);
        if (!failed && (entry.msg !== 'certificate renewed successfully' || entry.identifier !== hostname)) continue;
        latestTimestamp = entry.ts;
        latest = { lastAttemptAt: Math.floor(entry.ts * 1000), failureCode: failed ? 'certificate_renewal_failed' : null };
    }
    return latest;
}

function readCurrentTlsLeaf(hostname: string, endpoint: NativeCaddyPublishedEndpoint, signal: AbortSignal):
    Promise<NonNullable<ReturnType<typeof readTlsLeafFacts>> | null> {
    const { hostAddress, hostPort } = endpoint;
    const host = hostAddress === '0.0.0.0' ? '127.0.0.1' : hostAddress === '::' ? '::1' : hostAddress;
    if (!isIP(host)) return Promise.resolve(null);
    return new Promise(resolve => {
        // This address comes from the already inspected installed listener.
        // Normal certificate chain and SNI validation apply to the saved Domain.
        // Node forwards the connection options, including the signal, to the underlying socket.
        const options: ConnectionOptions & { signal: AbortSignal } = {
            host, port: hostPort, servername: hostname, signal, rejectUnauthorized: true,
        };
        const socket = connect(options);
        socket.once('error', () => resolve(null));
        socket.once('close', () => resolve(null));
        socket.once('secureConnect', () => {
            const certificate = socket.getPeerCertificate();
            const leaf = readTlsLeafFacts(certificate?.fingerprint256, certificate?.valid_from, certificate?.valid_to);
            socket.destroy();
            resolve(leaf ?? null);
        });
    });
}

export async function readNativeCaddyCertificateRenewal(input: Readonly<{
    hostname: string; endpoint: NativeCaddyPublishedEndpoint; signal: AbortSignal;
    readLogs(): Promise<Readonly<{ text: string; truncated: boolean }> | null>;
}>): Promise<DeploymentDomainCertificateRenewalObservationV1> {
    const { hostname, endpoint, signal } = input;
    signal.throwIfAborted();
    const [logs, currentLeaf] = await Promise.all([input.readLogs(), readCurrentTlsLeaf(hostname, endpoint, signal)]);
    signal.throwIfAborted();
    let attempt: Attempt | null = null;
    if (logs !== null) {
        const firstNewline = logs.truncated ? logs.text.indexOf('\n') : -1;
        const completeLines = logs.truncated && firstNewline === -1 ? '' : logs.text.slice(firstNewline + 1);
        attempt = readCaddyCertificateRenewalAttempt(completeLines, hostname);
    }
    return attempt || currentLeaf
        ? { kind: 'observed', observedAt: Date.now(), lastAttemptAt: attempt?.lastAttemptAt ?? null,
            failureCode: attempt?.failureCode ?? null, currentLeaf }
        : { kind: 'unknown' };
}
