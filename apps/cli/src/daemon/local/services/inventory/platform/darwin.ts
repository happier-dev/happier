import type { LocalServiceListenerFact } from '../scanner';
import type { LocalServiceInventoryDiagnostic } from '../scanner';
import type { LocalServiceProcessFact } from '../provenance';
import { projectLocalServiceProcessFacts } from '@/processes/census/projectLocalServiceProcessFacts';

export type DarwinExecFileBoundary = (
    command: string,
    args: readonly string[],
    options: Readonly<{ maxBuffer: number; env?: NodeJS.ProcessEnv }>,
) => Promise<Readonly<{ stdout: string | Buffer }>>;

export type DarwinLocalServiceScanResult = Readonly<{
    listeners: readonly LocalServiceListenerFact[];
    processes: ReadonlyMap<number, LocalServiceProcessFact>;
    readProcessFacts?: (additionalSeedPids?: readonly number[]) => Promise<ReadonlyMap<number, LocalServiceProcessFact>>;
    diagnostics: readonly LocalServiceInventoryDiagnostic[];
}>;

function parseLsofNameField(value: string): Readonly<{ address: string; port: number }> | null {
    let text = value.trim();
    const arrowIndex = text.indexOf('->');
    if (arrowIndex >= 0) text = text.slice(0, arrowIndex).trimEnd();
    if (
        text.length >= 4
        && (text[0] === 'T' || text[0] === 't')
        && (text[1] === 'C' || text[1] === 'c')
        && (text[2] === 'P' || text[2] === 'p')
        && (text[3] === ' ' || text[3] === '\t')
    ) {
        text = text.slice(4).trimStart();
    }
    const listenIndex = text.lastIndexOf('(');
    if (
        listenIndex > 0
        && (text[listenIndex - 1] === ' ' || text[listenIndex - 1] === '\t')
        && text.slice(listenIndex, listenIndex + 8).toLowerCase() === '(listen)'
    ) {
        text = text.slice(0, listenIndex).trimEnd();
    }
    const colonIndex = text.lastIndexOf(':');
    if (colonIndex < 0) return null;
    const portStr = text.slice(colonIndex + 1);
    if (portStr.length === 0) return null;
    for (let i = 0; i < portStr.length; i += 1) {
        const code = portStr.charCodeAt(i);
        if (code < 48 || code > 57) return null;
    }
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
    let addressRaw = text.slice(0, colonIndex).trim();
    if (addressRaw.startsWith('[')) addressRaw = addressRaw.slice(1);
    if (addressRaw.endsWith(']')) addressRaw = addressRaw.slice(0, -1);
    const address = addressRaw === '*' ? '0.0.0.0' : addressRaw;
    return { address, port };
}

function parseDarwinSocketFields(output: string) {
    const sockets: { pid?: number; name?: string; state?: string }[] = [];
    let pid: number | undefined;
    let socket: typeof sockets[number] | undefined;
    for (const rawLine of output.split('\n')) {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
        if (line.startsWith('p')) {
            const parsed = Number(line.slice(1));
            pid = Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
            socket = undefined;
        }
        if (line.startsWith('f')) { socket = { pid }; sockets.push(socket); }
        if (line.startsWith('n')) {
            if (!socket) { socket = { pid }; sockets.push(socket); }
            socket.name = line.slice(1);
        }
        if (line.startsWith('TST=') && socket) socket.state = line.slice(4);
    }
    return sockets;
}

export function parseDarwinLsofTcpListenOutput(output: string): LocalServiceListenerFact[] {
    return parseDarwinSocketFields(output).flatMap(socket => {
        const parsed = socket.name && !socket.name.includes('->') && (!socket.state || socket.state === 'LISTEN')
            ? parseLsofNameField(socket.name) : null;
        return parsed ? [{ ...parsed, protocol: 'tcp' as const, ...(socket.pid ? { pid: socket.pid } : {}) }] : [];
    });
}

const KNOWN_DARWIN_TCP_STATES = new Set([
    'CLOSED',
    'LISTEN',
    'SYN_SENT',
    'SYN_RCVD',
    'ESTABLISHED',
    'CLOSE_WAIT',
    'FIN_WAIT_1',
    'CLOSING',
    'LAST_ACK',
    'FIN_WAIT_2',
    'TIME_WAIT',
]);

type DarwinPortConnectionStats = {
    totalEstablished: number;
    establishedByAddress: Map<string, number>;
    hasUnknownState: boolean;
    unknownStateAddresses: Set<string>;
};

function parseDarwinListenersWithConnections(
    output: string,
    degraded: boolean,
): LocalServiceListenerFact[] {
    // lsof -F's f record delimits one socket and TST carries its native TCP state.
    // Parse each socket and its endpoint once in O(S), indexing connection stats by port.
    const sockets = parseDarwinSocketFields(output);
    const listeners: LocalServiceListenerFact[] = [];
    const statsByPort = new Map<number, DarwinPortConnectionStats>();

    for (const socket of sockets) {
        if (!socket.name) continue;
        const endpoint = parseLsofNameField(socket.name);
        if (!endpoint) continue;

        let stats = statsByPort.get(endpoint.port);
        if (!stats) {
            stats = {
                totalEstablished: 0,
                establishedByAddress: new Map(),
                hasUnknownState: false,
                unknownStateAddresses: new Set(),
            };
            statsByPort.set(endpoint.port, stats);
        }

        if (!socket.state || !KNOWN_DARWIN_TCP_STATES.has(socket.state)) {
            stats.hasUnknownState = true;
            stats.unknownStateAddresses.add(endpoint.address);
        } else if (socket.state === 'ESTABLISHED') {
            stats.totalEstablished += 1;
            stats.establishedByAddress.set(
                endpoint.address,
                (stats.establishedByAddress.get(endpoint.address) ?? 0) + 1,
            );
        }

        if (!socket.name.includes('->') && (!socket.state || socket.state === 'LISTEN')) {
            listeners.push({
                ...endpoint,
                protocol: 'tcp' as const,
                ...(socket.pid ? { pid: socket.pid } : {}),
            });
        }
    }

    return listeners.map((listener) => {
        if (degraded || listener.pid === undefined) {
            return { ...listener, establishedConnections: null };
        }
        const stats = statsByPort.get(listener.port);
        if (!stats) {
            return { ...listener, establishedConnections: 0 };
        }
        // Accepted sockets can move to workers; PID equality would invent a false zero.
        const isWildcard = listener.address === '0.0.0.0' || listener.address === '::';
        const hasUnknown = isWildcard
            ? stats.hasUnknownState
            : stats.unknownStateAddresses.has(listener.address);
        if (hasUnknown) {
            return { ...listener, establishedConnections: null };
        }
        return {
            ...listener,
            establishedConnections: isWildcard
                ? stats.totalEstablished
                : (stats.establishedByAddress.get(listener.address) ?? 0),
        };
    });
}

function stdoutTextFromExecFileResult(result: Readonly<{ stdout: string | Buffer }>): string {
    return typeof result.stdout === 'string' ? result.stdout : result.stdout.toString('utf8');
}

function stdoutTextFromExecFileError(error: unknown): string {
    const stdout = (error as { stdout?: unknown } | null | undefined)?.stdout;
    if (typeof stdout === 'string') return stdout;
    if (Buffer.isBuffer(stdout)) return stdout.toString('utf8');
    return '';
}

/**
 * `lsof` exits non-zero whenever *any* file could not be accessed while still printing every
 * listener it did resolve. Discarding that stdout turned a degraded scan into a successful
 * empty one, which is worse than the failure: the inventory's stale-while-revalidate design
 * reads an authoritative empty result as "every service went away".
 */
async function readDarwinTcpListenOutput(
    execFile: DarwinExecFileBoundary,
): Promise<Readonly<{ output: string; degraded: boolean }>> {
    try {
        const result = await execFile('lsof', ['-nP', '-iTCP', '-F', 'pcfnT'], {
            maxBuffer: Number.POSITIVE_INFINITY,
        });
        return { output: stdoutTextFromExecFileResult(result), degraded: false };
    } catch (error) {
        const output = stdoutTextFromExecFileError(error);
        const failure = error as { code?: unknown; stderr?: unknown; killed?: unknown; signal?: unknown } | null;
        const stderr = failure?.stderr;
        // lsof also exits 1 when no files match. Empty stderr distinguishes that result.
        const noMatches = failure?.code === 1 && !failure.killed && !failure.signal && output.length === 0
            && (stderr === '' || (Buffer.isBuffer(stderr) && stderr.length === 0));
        return { output, degraded: !noMatches };
    }
}

export async function readDarwinLocalServiceListeners(input: Readonly<{
    execFile: DarwinExecFileBoundary;
    includeProcessFacts?: boolean;
}>): Promise<DarwinLocalServiceScanResult> {
    const listenOutput = await readDarwinTcpListenOutput(input.execFile);
    const parsed = { listeners: parseDarwinListenersWithConnections(listenOutput.output, listenOutput.degraded) };
    if (parsed.listeners.length === 0 && listenOutput.degraded) {
        return {
            listeners: [],
            processes: new Map(),
            diagnostics: [{
                code: 'darwin_lsof_scan_failed',
                severity: 'warning',
                message: 'Darwin local-service listener scan failed.',
            }],
        };
    }

    const diagnostics: LocalServiceInventoryDiagnostic[] = listenOutput.degraded
        ? [{
            code: 'darwin_lsof_scan_partial',
            severity: 'warning',
            message: 'Darwin local-service listener scan was incomplete; recovered partial output.',
        }]
        : [];
    const listenerPids = [...new Set(parsed.listeners
        .map((listener) => listener.pid)
        .filter((pid): pid is number => typeof pid === 'number' && Number.isInteger(pid) && pid > 0))];
    const readProcessFacts = async (additionalSeedPids: readonly number[] = []): Promise<ReadonlyMap<number, LocalServiceProcessFact>> => listenerPids.length > 0 || additionalSeedPids.length > 0
        ? await projectLocalServiceProcessFacts({
            seedPids: [...listenerPids, ...additionalSeedPids],
            onReadFailure: () => diagnostics.push({
                code: 'darwin_process_fact_scan_failed',
                severity: 'warning',
                message: 'Darwin process fact scan failed.',
            }),
        })
        : new Map<number, LocalServiceProcessFact>();
    return {
        listeners: parsed.listeners,
        processes: input.includeProcessFacts === false ? new Map<number, LocalServiceProcessFact>() : await readProcessFacts(),
        ...(input.includeProcessFacts === false ? { readProcessFacts } : {}),
        diagnostics,
    };
}
