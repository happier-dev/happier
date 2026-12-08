import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import type { InitializeResponse } from '@agentclientprotocol/sdk';

import type { TransportHandler } from '@/agent/transport';
import { withInitializedAcpAgentProcess } from '@/agent/acp/connection/withInitializedAcpAgentProcess';
import { AsyncTtlCache } from '@happier-dev/protocol';

export type AcpProbeResult =
    | { ok: true; checkedAt: number; agentCapabilities: InitializeResponse['agentCapabilities'] }
    | { ok: false; checkedAt: number; error: { message: string } };

const ACP_PROBE_SUCCESS_TTL_MS = 5 * 60_000;
const ACP_PROBE_ERROR_TTL_MS = 30_000;

const acpProbeCache = new AsyncTtlCache<AcpProbeResult>({
    successTtlMs: ACP_PROBE_SUCCESS_TTL_MS,
    errorTtlMs: ACP_PROBE_ERROR_TTL_MS,
});

function buildAcpProbeCacheKey(params: {
    command: string;
    args: ReadonlyArray<string>;
    cwd: string;
    timeoutMs: number;
    agentName: string;
    env: NodeJS.ProcessEnv;
    executableIdentity: string;
}): string {
    const command = String(params.command ?? '').trim();
    const cwd = String(params.cwd ?? '').trim();
    const agentName = String(params.agentName ?? '').trim();
    const timeoutMs = Number.isFinite(params.timeoutMs) ? String(params.timeoutMs) : '';
    const args = Array.isArray(params.args) ? params.args.map((a) => String(a ?? '')).join('\u0000') : '';
    // Profile credentials and runtime selectors can change the handshake. Keep values
    // out of the cache key itself, and canonicalize insertion order and unset entries.
    const environment = Object.entries(params.env)
        .filter((entry): entry is [string, string] => entry[1] !== undefined)
        .sort(([left], [right]) => left.localeCompare(right));
    const envIdentity = createHash('sha256').update(JSON.stringify(environment)).digest('hex');
    return `${agentName}:${timeoutMs}:${command}:${cwd}:${args}:${envIdentity}:${params.executableIdentity}`;
}

export async function probeAcpAgentCapabilities(params: {
    command: string;
    args: ReadonlyArray<string>;
    cwd: string;
    env: Record<string, string | undefined>;
    transport: TransportHandler;
    timeoutMs?: number;
}): Promise<AcpProbeResult> {
    const timeoutMs = typeof params.timeoutMs === 'number' ? params.timeoutMs : 2500;
    const env = { ...process.env, ...params.env };
    // Replacing/upgrading an executable at the same path invalidates its handshake.
    // If it cannot be inspected (including a bare PATH command), probe normally
    // without caching; a stat failure is not evidence about ACP capabilities.
    const executableIdentity = await stat(params.command).then((entry) =>
        JSON.stringify([entry.dev, entry.ino, entry.size, entry.mtimeMs, entry.ctimeMs]),
    ).catch(() => null);
    const cacheKey = executableIdentity === null ? null : buildAcpProbeCacheKey({
        command: params.command,
        args: params.args,
        cwd: params.cwd,
        timeoutMs,
        agentName: params.transport.agentName,
        env,
        executableIdentity,
    });
    const cached = cacheKey === null ? undefined : acpProbeCache.get(cacheKey);
    if (cached?.kind === 'success' && acpProbeCache.isFresh(cached)) return cached.value;

    const runProbe = async (): Promise<AcpProbeResult> => {
        const cached2 = cacheKey === null ? undefined : acpProbeCache.get(cacheKey);
        if (cached2?.kind === 'success' && acpProbeCache.isFresh(cached2)) return cached2.value;

    const checkedAt = Date.now();
    try {
        const agentCapabilities = await withInitializedAcpAgentProcess({
            command: params.command,
            args: params.args,
            cwd: params.cwd,
            env,
            transport: params.transport,
            clientName: 'happier-cli-capabilities',
            initializeTimeoutMs: timeoutMs,
        }, async ({ initialized }) => initialized.agentCapabilities);
        const result: AcpProbeResult = { ok: true, checkedAt, agentCapabilities };
        if (cacheKey !== null) acpProbeCache.setSuccess(cacheKey, result, { ttlMs: ACP_PROBE_SUCCESS_TTL_MS });
        return result;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const result: AcpProbeResult = { ok: false, checkedAt, error: { message } };
        if (cacheKey !== null) acpProbeCache.setSuccess(cacheKey, result, { ttlMs: ACP_PROBE_ERROR_TTL_MS });
        return result;
    }
    };
    return cacheKey === null ? await runProbe() : await acpProbeCache.runDedupe(cacheKey, runProbe);
}
