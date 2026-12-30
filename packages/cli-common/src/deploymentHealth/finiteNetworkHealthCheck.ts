import { Resolver } from 'node:dns/promises';
import { isPluginError } from '../plugins/errors.js';
import type { HealthCheckResultV1, HealthCheckTcpConfigV1, HealthCheckDnsConfigV1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { finiteHealthCheckResult, type HealthCheckObservationBasisV1 } from './finiteHealthCheckResult.js';
import { healthEndpointFailureFactsV1 } from './finiteHttpHealthCheck.js';

type Context = Readonly<{
    signal: AbortSignal;
    now(): number;
    reportIncomplete?(kind: 'tcp' | 'dns', error: unknown): void;
}>;

type TcpContext = Context & Readonly<{
    connectTcp(check: HealthCheckTcpConfigV1, signal: AbortSignal): Promise<void>;
}>;
type DnsContext = Context & Readonly<{
    resolveDns(check: HealthCheckDnsConfigV1, signal: AbortSignal): Promise<unknown>;
}>;

export async function resolveHealthDnsRecords(check: HealthCheckDnsConfigV1, signal: AbortSignal, servers?: readonly string[]) {
    signal.throwIfAborted();
    const resolver = new Resolver();
    if (servers) resolver.setServers([...servers]);
    const cancel = () => resolver.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try {
        return await resolver.resolve(check.hostname, check.recordType);
    } finally {
        signal.removeEventListener('abort', cancel);
    }
}

function nativeCode(error: unknown): string | undefined {
    return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
}

/** Exactly one native connection, released on connect, failure or caller cancellation.
 * The OS and containing finite invocation own its lifetime; no probe-local timeout. */
export async function readTcpHealthCheckV1(check: HealthCheckObservationBasisV1 & HealthCheckTcpConfigV1,
    context: TcpContext): Promise<HealthCheckResultV1> {
    context.signal.throwIfAborted();
    const startedAt = context.now();
    let status: HealthCheckResultV1['status'] = 'up';
    let reason = 'connected';
    try {
        await context.connectTcp(check, context.signal);
    } catch (error) {
        context.signal.throwIfAborted();
        if (isPluginError(error)) throw error;
        const code = nativeCode(error);
        status = code !== undefined && ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code) ? 'down' : 'unknown';
        reason = status === 'down' ? 'connection_failed' : 'connection_unavailable';
        if (status === 'unknown') context.reportIncomplete?.('tcp', error);
    }
    context.signal.throwIfAborted();
    return finiteHealthCheckResult(check, 'tcp', context.now(), startedAt, status,
        { reason, ...(status === 'down' ? { remedy: healthEndpointFailureFactsV1('connection').remedy } : {}) });
}

function answerStrings(value: unknown): readonly string[] {
    if (typeof value === 'string') return [value];
    // TXT chunks comprise one record, rather than independently matching chunks.
    if (Array.isArray(value)) return value.every(item => typeof item === 'string') ? [value.join('')] : [];
    if (!value || typeof value !== 'object') return [];
    const record = value as Record<string, unknown>;
    return ['address', 'exchange', 'name', 'nsname', 'replacement', 'issue', 'issuewild', 'iodef']
        .flatMap(key => typeof record[key] === 'string' ? [record[key]] : []);
}

function dnsNameForComparison(value: string): string {
    return value.toLowerCase().replace(/\.$/u, '');
}

/** One native resolver request. Cancellation tears down this request's resolver,
 * never another source's DNS query. Missing/mismatch differs from unavailable DNS. */
export async function readDnsHealthCheckV1(check: HealthCheckObservationBasisV1 & HealthCheckDnsConfigV1,
    context: DnsContext): Promise<HealthCheckResultV1> {
    return (await readDnsAnswerHealthCheckV1(check, context)).health;
}

export async function readDnsAnswerHealthCheckV1(check: HealthCheckObservationBasisV1 & HealthCheckDnsConfigV1,
    context: DnsContext): Promise<{ health: HealthCheckResultV1; answers: string[] | null }> {
    context.signal.throwIfAborted();
    const startedAt = context.now();
    let status: HealthCheckResultV1['status'];
    let reason: string;
    let answers: string[] | null;
    try {
        const resolved = await context.resolveDns(check, context.signal);
        context.signal.throwIfAborted();
        answers = (Array.isArray(resolved) ? resolved : [resolved]).flatMap(answerStrings);
        const expected = check.expectedAnswer;
        const matched = expected === undefined || (check.recordType === 'CNAME'
            ? answers.some(answer => dnsNameForComparison(answer) === dnsNameForComparison(expected))
            : answers.includes(expected));
        status = answers.length > 0 && matched ? 'up' : 'down';
        reason = answers.length === 0 ? 'dns_missing' : matched ? 'dns_matched' : 'dns_mismatch';
    } catch (error) {
        context.signal.throwIfAborted();
        if (isPluginError(error)) throw error;
        const code = nativeCode(error);
        status = code === 'ENODATA' || code === 'ENOTFOUND' ? 'down' : 'unknown';
        answers = status === 'down' ? [] : null;
        reason = status === 'down' ? 'dns_missing' : 'resolver_unavailable';
        if (status === 'unknown') context.reportIncomplete?.('dns', error);
    }
    const remedy = reason === 'dns_missing' ? 'Configure the DNS record, then verify again.'
        : reason === 'dns_mismatch' ? 'Correct the DNS record, then verify again.'
        : reason === 'resolver_unavailable' ? 'Restore DNS resolver access, then verify again.' : undefined;
    return { answers, health: finiteHealthCheckResult(check, 'dns', context.now(), startedAt, status,
        { reason, recordType: check.recordType, ...(remedy ? { remedy } : {}) }) };
}
