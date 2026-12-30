import { readFile } from 'node:fs/promises';
import { configuration } from '@/configuration';
import type { ProcessCensusSnapshot, ProcessStartIdentity } from '@/processes/census/processCensus';
import { parseProcessOwnerTag, resolveProcessOwnerScopeKey, type ProcessOwnerRef } from '@/processes/ownerTag';
import { ancestorsOf, indexCensus } from '@/processes/tree/processTree';
import { compareProcessPrincipals } from '@/processes/ownership/principal';
import { parseHappierLinuxScopeName } from '@/processes/ownerTag';
import type { TerminalProcessRegistry } from '@/daemon/local/services/inventory/terminalRegistry';
import type { DaemonSessionMarker } from '@/daemon/sessionRegistry';
import { readSessionHeldAgents } from '@/daemon/local/services/sessionHeldAgents';
import type { TrackedSession } from '@/daemon/types';
import { equalProcessStart, processOwnerKey, type HappierProcessRoot } from '../ownership/types';

export type HappierProcessRootSource = Readonly<{
    owner: ProcessOwnerRef; pid: number; start?: ProcessStartIdentity;
    processStartTimeMs?: number; ownerCreatedAtMs?: number; ownerCreatedStartTimeMs?: number;
    live?: boolean; endedAtMs?: number; workspacePath?: string;
    state?: HappierProcessRoot['state'];
    hostedSession?: HappierProcessRoot['hostedSession'];
    heldAgents?: HappierProcessRoot['heldAgents'];
    serviceIds?: HappierProcessRoot['serviceIds'];
    ancestryOnly?: HappierProcessRoot['ancestryOnly'];
    containment?: HappierProcessRoot['containment']; stop?: HappierProcessRoot['stop'];
    /** Actual physical launch unit retained by the incumbent launch owner, not inferred from a Session ID. */
    linuxLaunchUnit?: string;
    startAgain?: HappierProcessRoot['startAgain'];
    requesterWorkAttributionV1?: HappierProcessRoot['requesterWorkAttributionV1'];
}>;
/** Current admitted engine observation; PID alone is not host process ownership. */
export type NativeContainerProcessSource = Readonly<{
    owner: Extract<ProcessOwnerRef, { kind: 'container' }>; pid: number;
    requesterWorkAttributionV1?: HappierProcessRoot['requesterWorkAttributionV1'];
    workspacePath?: string;
}>;
export type HappierProcessRootsInput = Readonly<{
    snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }>;
    selfPid?: number; happierHomeDir?: string; daemonScopeKey?: string; platform?: NodeJS.Platform; bootTimeMs?: number;
    trackedSessions?: Iterable<Readonly<{ pid: number; sessionRunnerPid?: number; happySessionId?: string;
        processStartTimeMs?: number; ownerCreatedAtMs?: number; ownerCreatedStartTimeMs?: number;
        linuxLaunchUnit?: string;
        runnerProcessIdentity?: Readonly<{ pid: number; processStartTimeMs: number }>;
        stopRequestedAtMs?: number;
        requesterWorkAttributionV1?: HappierProcessRoot['requesterWorkAttributionV1'];
        happySessionMetadataFromLocalWebhook?: Readonly<{ path?: string }>; spawnOptions?: Readonly<{ directory?: string }> }
        & Pick<TrackedSession, 'hostedSession' | 'scopedSessionRequester' | 'heldAgentsV1'>>>;
    /** The managed-service owner's saved records of which Session started which server. */
    sessionServices?: readonly Readonly<{ sessionId: string; instanceId: string }>[];
    terminalRegistry?: TerminalProcessRegistry;
    terminalRequesterAttribution?: (terminalId: string) => HappierProcessRoot['requesterWorkAttributionV1'];
    managedServices?: readonly HappierProcessRootSource[];
    nativeContainers?: readonly NativeContainerProcessSource[];
    executionRuns?: readonly HappierProcessRootSource[];
    helperProcesses?: readonly HappierProcessRootSource[];
    /** Existing lifecycle owners supply ended facts; an arbitrary tag is never proof of an owner. */
    endedRoots?: readonly HappierProcessRootSource[];
}>;

/** An exact retained marker supplies ended-owner facts without adopting a native PID. */
export function reconstructEndedSessionProcessRoot(input: Readonly<{
    marker: Pick<DaemonSessionMarker, 'pid' | 'happySessionId' | 'processStartTimeMs' | 'createdAt' | 'cwd' | 'requesterWorkAttributionV1' | 'scopedSessionRequester' | 'hostedCommandEnded'>;
    session?: Readonly<{ pid: number; sessionId: string; processStartTimeMs?: number; recoveredLiveSession?: boolean }>;
    endedAtMs: number;
}>): HappierProcessRootSource | null {
    const { marker, session } = input;
    if (marker.hostedCommandEnded || marker.processStartTimeMs === undefined || (session && (session.recoveredLiveSession
        || marker.pid !== session.pid || marker.happySessionId !== session.sessionId || marker.processStartTimeMs !== session.processStartTimeMs))) return null;
    const requesterWorkAttributionV1 = marker.requesterWorkAttributionV1 ?? marker.scopedSessionRequester?.attribution;
    return { owner: { kind: 'session', sessionId: marker.happySessionId }, pid: marker.pid,
        start: { startTimeMs: marker.processStartTimeMs },
        processStartTimeMs: marker.processStartTimeMs, ownerCreatedAtMs: marker.createdAt,
        ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
        live: false, endedAtMs: input.endedAtMs, ...(marker.cwd ? { workspacePath: marker.cwd } : {}) };
}

/** A promoted runner never borrows its wrapper's process birth. */
export function readTrackedSessionProcessIdentity(session: Readonly<{ pid: number; sessionRunnerPid?: number;
    processStartTimeMs?: number; runnerProcessIdentity?: Readonly<{ pid: number; processStartTimeMs: number }> }>) {
    const pid = session.sessionRunnerPid ?? session.pid;
    const processStartTimeMs = session.runnerProcessIdentity?.pid === pid
        ? session.runnerProcessIdentity.processStartTimeMs : pid === session.pid ? session.processStartTimeMs : undefined;
    return { pid, processStartTimeMs };
}

/** Projection of current lifecycle owners and their exact census generations, never another root store. */
export function listHappierProcessRoots(input: HappierProcessRootsInput): readonly HappierProcessRoot[] {
    const platform = input.platform ?? process.platform;
    const selfPid = input.selfPid ?? process.pid;
    const index = indexCensus(input.snapshot.rows);
    const self = index.byPid.get(selfPid);
    const scope = input.daemonScopeKey ?? resolveProcessOwnerScopeKey(input.happierHomeDir ?? configuration.happyHomeDir, platform);
    const sources: HappierProcessRootSource[] = [];
    if (self) sources.push({ owner: { kind: 'happier' }, pid: selfPid, start: self.start });
    for (const session of input.trackedSessions ?? []) {
        if (!session.happySessionId) continue;
        const { pid, processStartTimeMs } = readTrackedSessionProcessIdentity(session);
        // A scoped start leaves no sign-in here, but the Home signed who it runs for.
        const requesterWorkAttributionV1 = session.requesterWorkAttributionV1 ?? session.scopedSessionRequester?.attribution;
        const heldAgents = session.heldAgentsV1?.length ? readSessionHeldAgents([session]) : undefined;
        sources.push({ owner: { kind: 'session', sessionId: session.happySessionId },
            ...(heldAgents?.length ? { heldAgents } : {}),
            pid, processStartTimeMs,
            ...(session.linuxLaunchUnit === undefined ? {} : { linuxLaunchUnit: session.linuxLaunchUnit }),
            ownerCreatedAtMs: session.ownerCreatedAtMs, ownerCreatedStartTimeMs: session.ownerCreatedStartTimeMs,
            ...(typeof session.stopRequestedAtMs === 'number' && Number.isFinite(session.stopRequestedAtMs) ? { state: 'stopping' as const } : {}),
            // The host outlives this Session, so its process says nothing about the Session's end; the host's report does.
            ...(session.hostedSession ? { hostedSession: true, ...(session.hostedSession.hasReportedCommandEnd() ? { live: false } : {}) } : {}),
            ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}),
            workspacePath: session.happySessionMetadataFromLocalWebhook?.path ?? session.spawnOptions?.directory });
        if (session.hostedSession) {
            // The admitted host is a Happier process even while it serves just one Session.
            // Its exact native birth is separate from the logical Session roots at that PID.
            const host = index.byPid.get(session.pid);
            if (host && self && host.start.startTimeMs === session.processStartTimeMs
                && compareProcessPrincipals(host.principal, self.principal) === 'self') {
                sources.push({ owner: { kind: 'happier' }, pid: host.pid, start: host.start });
            }
        }
    }
    for (const terminal of input.terminalRegistry?.listProcesses() ?? []) {
        const native = index.byPid.get(terminal.pid);
        const tag = parseProcessOwnerTag(native?.ownerTag);
        // Registry terminalId is the incumbent launch identity, not native PID
        // custody. Join it to the native private marker before borrowing birth.
        if (!native || !tag || tag.daemonScopeKey !== scope || tag.owner.kind !== 'terminal'
            || tag.owner.terminalId !== terminal.terminalId || !self
            || compareProcessPrincipals(native.principal, self.principal) !== 'self') continue;
        const requesterWorkAttributionV1 = input.terminalRequesterAttribution?.(terminal.terminalId);
        sources.push({ owner: { kind: 'terminal', terminalId: terminal.terminalId, ...(terminal.sessionId ? { sessionId: terminal.sessionId } : {}) },
            pid: terminal.pid, start: native.start, workspacePath: terminal.workspacePath,
            ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}) });
    }
    const executionRuns = input.executionRuns ?? [];
    const executionRunByOwner = new Map(executionRuns.map(source => [processOwnerKey(source.owner), source]));
    sources.push(...input.managedServices ?? [], ...executionRuns, ...input.helperProcesses ?? [], ...input.endedRoots ?? []);
    if (platform === 'linux') for (const source of input.nativeContainers ?? []) {
        const row = index.byPid.get(source.pid);
        if (!row?.cgroup?.startsWith('/') || !/^[a-f0-9]{64}$/u.test(source.owner.containerId)) continue;
        const parts = row.cgroup.split('/');
        if (parts.some(part => part === '.' || part === '..')) continue;
        // Docker's full-ID cgroupfs/systemd contract (observed 2026-10-27):
        // https://docs.docker.com/engine/containers/runmetrics/#find-the-cgroup-for-a-given-container
        // Match the complete native ID at a path boundary; a remote/Desktop PID or prefix is no proof.
        const boundary = parts.findIndex((part, index) => part === `docker-${source.owner.containerId}.scope`
            || part === source.owner.containerId && parts[index - 1] === 'docker');
        if (boundary < 0) continue;
        sources.push({ ...source, start: row.start, containment: { kind: 'linux_container', prefix: parts.slice(0, boundary + 1).join('/') } });
    }
    // The component tag is written only by the named spawn owner. A current daemon chain
    // supplies its live lifetime without a parallel registration collection.
    for (const row of input.snapshot.rows) {
        const tag = parseProcessOwnerTag(row.ownerTag);
        if (!tag || tag.daemonScopeKey !== scope || !self || row.pid === selfPid
            || compareProcessPrincipals(row.principal, self.principal) !== 'self') continue;
        const parent = index.byPid.get(row.ppid ?? -1);
        if (tag.owner.kind === 'run') {
            // A hosted Run's activity marker names the host. Its first tagged child
            // supplies the native root while the marker supplies the lifecycle owner.
            const run = executionRunByOwner.get(processOwnerKey(tag.owner));
            if (!run || run.live === false || run.pid === row.pid || parent?.ownerTag === row.ownerTag) continue;
            const host = ancestorsOf(index, row.pid).find(ancestor => ancestor.pid === run.pid);
            if (!host || compareProcessPrincipals(host.principal, self.principal) !== 'self'
                || row.start.startTimeMs < host.start.startTimeMs
                || (run.start !== undefined && !equalProcessStart(run.start, host.start))
                || (run.processStartTimeMs !== undefined && host.start.startTimeMs !== run.processStartTimeMs)) continue;
            sources.push({ ...run, pid: row.pid, start: row.start, processStartTimeMs: row.start.startTimeMs, ancestryOnly: true });
            continue;
        }
        if (tag.owner.kind !== 'happier' && tag.owner.kind !== 'workspace_sync' && tag.owner.kind !== 'browser_sidecar') continue;
        const underCurrentDaemon = ancestorsOf(index, row.pid).some(ancestor => ancestor.pid === selfPid && equalProcessStart(ancestor.start, self.start));
        // Fixed daemon/helper tags identify previous incumbents only when the native
        // generation predates this daemon. Post-start detached tags remain unknown.
        if (!underCurrentDaemon && row.start.startTimeMs >= self.start.startTimeMs) continue;
        // Inherited helper tags name one root; descendants remain members of that root.
        if (parent?.ownerTag === row.ownerTag) continue;
        sources.push({ owner: tag.owner, pid: row.pid, start: row.start,
            ...(!underCurrentDaemon ? { live: false, endedAtMs: platform === 'linux'
                ? input.bootTimeMs === undefined ? undefined : input.bootTimeMs + self.start.startTimeMs
                : self.start.startTimeMs } : {}) });
    }
    const servicesBySession = new Map<string, string[]>();
    for (const service of input.sessionServices ?? []) {
        const services = servicesBySession.get(service.sessionId);
        if (services) services.push(service.instanceId);
        else servicesBySession.set(service.sessionId, [service.instanceId]);
    }
    const out = new Map<string, HappierProcessRoot>();
    for (const source of sources) {
        // An ended Session keeps the servers seen before its Stop; the saved records name them again after a daemon restart.
        const recordedServices = source.owner.kind === 'session' ? servicesBySession.get(source.owner.sessionId) : undefined;
        const serviceIds = source.serviceIds && recordedServices
            ? [...new Set([...source.serviceIds, ...recordedServices])] : source.serviceIds ?? recordedServices;
        const row = index.byPid.get(source.pid);
        if (source.start === undefined && source.processStartTimeMs === undefined
            && (source.owner.kind === 'service' || source.owner.kind === 'run')) {
            const tag = parseProcessOwnerTag(row?.ownerTag);
            if (!tag || tag.daemonScopeKey !== scope || processOwnerKey(tag.owner) !== processOwnerKey(source.owner)
                || !self || compareProcessPrincipals(row?.principal ?? null, self.principal) !== 'self') continue;
        }
        const witnessedStart = source.start ?? (source.processStartTimeMs === undefined ? row?.start : { startTimeMs: source.processStartTimeMs });
        if (!witnessedStart) continue;
        const currentGeneration = row !== undefined && equalProcessStart(witnessedStart, row.start);
        // Lifecycle timestamps admit the birth; the matching native observation
        // supplies its complete identity to every consumer, including Guard refs.
        const start = currentGeneration && row ? row.start : witnessedStart;
        const live = source.live !== false && currentGeneration;
        const nativeCreatedAt = platform === 'linux' && input.bootTimeMs !== undefined
            ? input.bootTimeMs + start.startTimeMs : platform === 'linux' ? input.snapshot.capturedAtMs : start.startTimeMs;
        // Initial marker persistence can follow child launch; the native runner birth
        // is the earlier authoritative floor. Original creation still survives resume.
        const createdAt = source.ownerCreatedAtMs === undefined ? nativeCreatedAt : Math.min(source.ownerCreatedAtMs, nativeCreatedAt);
        const root: HappierProcessRoot = { owner: source.owner, pid: source.pid, start, live, ownerCreatedAtMs: createdAt,
            ...(live && source.state ? { state: source.state } : {}),
            ...(source.hostedSession ? { hostedSession: true } : {}),
            ...(live && source.heldAgents ? { heldAgents: source.heldAgents } : {}),
            ...(serviceIds ? { serviceIds } : {}),
            ...(platform === 'linux' ? { ownerCreatedStartTimeMs: Math.min(start.startTimeMs, source.ownerCreatedStartTimeMs
                ?? (source.ownerCreatedAtMs !== undefined && input.bootTimeMs !== undefined ? Math.max(0, createdAt - input.bootTimeMs) : start.startTimeMs)) } : {}),
            ...(source.endedAtMs === undefined ? {} : { endedAtMs: source.endedAtMs }),
            ...(source.workspacePath ? { workspacePath: source.workspacePath } : {}),
            ...(source.requesterWorkAttributionV1 ? { requesterWorkAttributionV1: source.requesterWorkAttributionV1 } : {}),
            ...(source.startAgain ? { startAgain: source.startAgain } : {}),
            ...(source.ancestryOnly ? { ancestryOnly: true } : {}), ...(source.stop ? { stop: source.stop } : {}) };
        // Fence membership is observed on the real root and then checked by every row.
        const parts = row?.cgroup?.split('/') ?? [];
        const canObserveUnit = platform === 'linux' && currentGeneration && self
            && compareProcessPrincipals(row?.principal ?? null, self.principal) === 'self'
            && row?.cgroup?.startsWith('/') && !parts.some(part => part === '.' || part === '..');
        const unitIndex = canObserveUnit ? parts.findIndex(part => {
            const parsed = parseHappierLinuxScopeName(part);
            if (parsed?.daemonScopeKey !== scope) return false;
            // A fresh runner reports its canonical Session only after launch. Its
            // physical unit may encode the launching Happier owner instead. Exact
            // launch custody + witnessed runner birth + native membership is the
            // join; a shared cgroup or a recycled PID cannot substitute for it.
            return source.linuxLaunchUnit === undefined
                ? processOwnerKey(parsed.owner) === processOwnerKey(root.owner)
                : part === source.linuxLaunchUnit && (source.start !== undefined || source.processStartTimeMs !== undefined);
        }) : -1;
        const containment = source.ancestryOnly ? undefined : source.containment ?? (unitIndex >= 0
            ? { kind: 'linux_unit' as const, prefix: parts.slice(0, unitIndex + 1).join('/') } : undefined);
        const key = `${processOwnerKey(root.owner)}:${root.pid}`;
        const previous = out.get(key);
        if (!previous?.live || root.live) {
            // Native helper discovery enriches the same root; its inferred row cannot
            // erase the actual launch owner's Stop or lend it to a recycled PID.
            const stop = root.stop ?? (previous && equalProcessStart(previous.start, root.start) ? previous.stop : undefined);
            const startAgain = root.startAgain ?? (previous && equalProcessStart(previous.start, root.start) ? previous.startAgain : undefined);
            const requesterWorkAttributionV1 = root.requesterWorkAttributionV1
                ?? (previous && equalProcessStart(previous.start, root.start) ? previous.requesterWorkAttributionV1 : undefined);
            out.set(key, { ...root, ...(containment ? { containment } : {}), ...(stop ? { stop } : {}),
                ...(startAgain ? { startAgain } : {}),
                ...(requesterWorkAttributionV1 ? { requesterWorkAttributionV1 } : {}) });
        }
    }
    return [...out.values()];
}

/** Linux's boot wall-time is an OS observation, not a changed persisted identity derivation. */
export async function readProcessOwnershipBootTimeMs(platform: NodeJS.Platform = process.platform): Promise<number | undefined> {
    if (platform !== 'linux') return undefined;
    try {
        const stat = await readFile('/proc/stat', 'utf8');
        const value = /^btime\s+(\d+)$/mu.exec(stat)?.[1];
        return value === undefined ? undefined : Number(value) * 1000;
    } catch { return undefined; }
}
