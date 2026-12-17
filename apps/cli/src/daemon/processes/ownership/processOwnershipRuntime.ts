import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createProcessCensusReader, readProcessCensus, type ProcessCensusDependencies, type ProcessCensusField, type ProcessCensusFreshness, type ProcessCensusSnapshot } from '@/processes/census/processCensus';
import { resolveProcessOwnership } from './resolveProcessOwnership';
import type { HappierProcessRoot, ListenerFact } from './types';
import { logger } from '@/ui/logger';

const SHARED_AGENT_USERNAME = 'happier-agent';
const MEMBER_USERNAME_PATTERN = /^hpm-[a-f0-9]{24}$/u;

/**
 * Resolves the exact set of Linux UIDs that can belong to Happier on this daemon
 * (`selfUid`, `sharedAgent`, and provisioned `linuxUsersV1` members).
 * Fails open (`undefined`) whenever coverage is incomplete or unreadable so
 * full-host procfs scans never hide a live survivor.
 */
export async function resolveLinuxHappierAllowedUids(input: Readonly<{
    selfUid?: number;
    isolationStatusKind?: string;
    expectSharedAgentUid?: boolean;
    sharedAgentUid?: number;
    activeServerDir?: string;
    readMemberBindings?: () => Promise<Readonly<{
        bindings: readonly Readonly<{ uid: number }>[];
        coverage: 'complete' | 'unknown';
    }> | undefined>;
    passwdPath?: string;
}>): Promise<ReadonlySet<number> | undefined> {
    if (typeof input.selfUid !== 'number' || !Number.isSafeInteger(input.selfUid) || input.selfUid < 0) {
        return undefined;
    }
    if (
        input.isolationStatusKind !== undefined
        && input.isolationStatusKind !== 'disabled'
        && input.isolationStatusKind !== 'effective'
    ) {
        return undefined;
    }
    const uids = new Set<number>([input.selfUid]);
    let resolvedSharedAgentUid = false;
    if (typeof input.sharedAgentUid === 'number' && Number.isSafeInteger(input.sharedAgentUid) && input.sharedAgentUid > 0) {
        uids.add(input.sharedAgentUid);
        resolvedSharedAgentUid = true;
    }
    try {
        const passwd = await readFile(input.passwdPath ?? '/etc/passwd', 'utf8');
        for (const line of passwd.split('\n')) {
            if (!line || line.startsWith('#')) continue;
            const firstColon = line.indexOf(':');
            if (firstColon <= 0) continue;
            const username = line.slice(0, firstColon);
            if (username !== SHARED_AGENT_USERNAME && !MEMBER_USERNAME_PATTERN.test(username)) continue;
            const parts = line.split(':');
            const uid = Number(parts[2]);
            if (Number.isSafeInteger(uid) && uid > 0) {
                uids.add(uid);
                if (username === SHARED_AGENT_USERNAME) {
                    resolvedSharedAgentUid = true;
                }
            }
        }
    } catch {
        return undefined;
    }
    if (input.expectSharedAgentUid === true && !resolvedSharedAgentUid) {
        return undefined;
    }
    if (input.activeServerDir && input.readMemberBindings) {
        let membersDirExists = false;
        try {
            const stat = await lstat(join(input.activeServerDir, 'agent-isolation', 'members'));
            if (!stat.isDirectory()) return undefined;
            membersDirExists = true;
        } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') return undefined;
        }
        if (membersDirExists) {
            try {
                const inventory = await input.readMemberBindings();
                if (!inventory || inventory.coverage !== 'complete') return undefined;
                for (const binding of inventory.bindings) {
                    if (Number.isSafeInteger(binding.uid) && binding.uid > 0) uids.add(binding.uid);
                }
            } catch {
                return undefined;
            }
        }
    }
    return uids;
}

/** Physical custody needs retained lifecycle facts, never Account recovery. */
type ProcessOwnershipReadOptions = Readonly<{ requesterAttribution?: 'retained' }>;
type ProcessOwnershipReadRequest = Readonly<{
    freshness: ProcessCensusFreshness;
    fields?: readonly ProcessCensusField[];
    pids?: readonly number[];
    includeDescendants?: boolean;
    /** Restrict Linux full-host scans to Happier-owned UIDs when resolved; fails open to all UIDs if unavailable. */
    principalFilter?: 'all' | 'happier';
}> & ProcessOwnershipReadOptions;

type ProcessOwnershipRoots = readonly HappierProcessRoot[] | Readonly<{
    roots: readonly HappierProcessRoot[];
    bootTimeMs?: number;
}>;

/** Consumer-owned demand calls the one census/ownership path; no successful table is retained. */
export function createProcessOwnershipRuntime(input: Readonly<{
    listRoots(snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }>, options: ProcessOwnershipReadOptions): ProcessOwnershipRoots | Promise<ProcessOwnershipRoots>;
    daemonScopeKey: string;
    selfPid?: number;
    platform?: NodeJS.Platform;
    listeners?: () => readonly ListenerFact[];
    /** Optional Linux UID pre-filter provider for `principalFilter: 'happier'`; returning `undefined` fails open to all host UIDs. */
    resolveAllowedUids?: () => ReadonlySet<number> | undefined | Promise<ReadonlySet<number> | undefined>;
    /** Genuine OS boundary injection for composed lifecycle tests. */
    censusDependencies?: ProcessCensusDependencies;
}>) {
    const census = input.censusDependencies ? createProcessCensusReader(input.censusDependencies) : readProcessCensus;
    async function observe<T>(phase: string, operation: () => T | Promise<T>, capturedAtMs?: number): Promise<T> {
        const startedAtMs = Date.now();
        logger.debug('[process-ownership] Observation phase started', { phase, capturedAtMs });
        try { return await operation(); }
        finally { logger.debug('[process-ownership] Observation phase settled', { phase, capturedAtMs, elapsedMs: Date.now() - startedAtMs }); }
    }
    const resolveSnapshot = async (
        snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }>,
        listeners = input.listeners?.(),
        options: ProcessOwnershipReadOptions = {},
        scopedToPids = false,
    ) => {
        let observation: ProcessOwnershipRoots;
        try { observation = await observe('lifecycle_roots', () => input.listRoots(snapshot, options), snapshot.capturedAtMs); }
        catch { return { status: 'unavailable' as const, reason: 'read_failed' as const }; }
        const roots = 'roots' in observation ? observation.roots : observation;
        const processBirthClock = { platform: input.platform ?? process.platform,
            bootTimeMs: 'roots' in observation ? observation.bootTimeMs : undefined };
        const rows = await observe('ownership_resolution', () => resolveProcessOwnership({ snapshot, roots,
            daemonPrincipal: snapshot.rows.find(row => row.pid === (input.selfPid ?? process.pid))?.principal ?? null,
            daemonScopeKey: input.daemonScopeKey, platform: input.platform, listeners }), snapshot.capturedAtMs);
        logger.debug('[process-ownership] Observation resolved', { capturedAtMs: snapshot.capturedAtMs,
            processCount: snapshot.rows.length, rootCount: roots.length, requesterAttribution: options.requesterAttribution ?? 'recover' });
        return { status: 'ok' as const, snapshot, roots, rows, processBirthClock, ...(scopedToPids ? { scopedToPids: true as const } : {}) };
    };
    const inFlight = new Map<string, Promise<Awaited<ReturnType<typeof readOwners>>>>();
    async function readOwners(request: ProcessOwnershipReadRequest) {
        const scopedToPids = Boolean(request.pids?.length);
        const allowedUids = !scopedToPids && request.principalFilter === 'happier' && input.resolveAllowedUids
            ? await Promise.resolve().then(() => input.resolveAllowedUids!()).catch(() => undefined)
            : undefined;
        const listeners = input.listeners?.();
        const listenerPids = listeners
            ? [...new Set(listeners.flatMap(item => item.pid === undefined ? [] : [item.pid]))]
            : [];
        const cwdPids = request.fields && request.fields.length > 0 && !request.fields.includes('cwd') && listenerPids.length > 0
            ? listenerPids
            : undefined;
        const snapshot = await observe('census_request', () => census({
            freshness: request.freshness, scope: 'all', fields: request.fields,
            ...(request.pids ? { pids: request.pids } : {}),
            ...(request.includeDescendants ? { includeDescendants: true } : {}),
            ...(allowedUids ? { allowedUids } : {}),
            ...(cwdPids ? { cwdPids } : {}),
        }));
        if (snapshot.status !== 'ok') return snapshot;
        return resolveSnapshot(snapshot, listeners, request, scopedToPids);
    }
    return {
        resolveSnapshot,
        readOwners(request: ProcessOwnershipReadRequest) {
            if (request.freshness === 'fresh') return readOwners(request);
            const key = JSON.stringify([request.fields ? [...new Set(request.fields)].sort() : null,
                request.pids ? [...new Set(request.pids)].sort((a, b) => a - b) : null,
                request.includeDescendants === true,
                request.requesterAttribution ?? 'recover',
                request.principalFilter ?? 'all']);
            const current = inFlight.get(key);
            if (current) return current;
            const pending = readOwners(request).finally(() => { if (inFlight.get(key) === pending) inFlight.delete(key); });
            inFlight.set(key, pending);
            return pending;
        },
        async readProcessMetrics(pids: readonly number[], allowInventoryFallback = false) {
            return census({ freshness: 'shared', scope: 'all', pids, fields: ['memory', 'cpuTimeUs'], allowInventoryFallback });
        },
    };
}
