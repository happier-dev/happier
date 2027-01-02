import { processGenerationProvesReuse } from '@happier-dev/cli-common/processInstance';
import { isDeepStrictEqual } from 'node:util';
import type { ListenerSocket } from '@happier-dev/deployment-protocol/v1/machineServiceAdapters';

import {
    terminateProcessTree,
    type ProcessTreeTerminationInput,
    type ProcessTreeTerminationOutcome,
    type ProcessTreeTerminationResult,
} from '@/processes/terminate/terminateProcessTree';

import { buildLocalServiceEndpointUrl } from './endpoint';
import {
    createLocalServiceInventoryLabelStore,
    type LocalServiceInventoryDurableLabelEntry,
    type LocalServiceInventoryLabelPatchResult,
    type LocalServiceInventoryLabelSource,
} from './labels';
import type { LocalServiceProcessFact } from './provenance';
import type { SessionBackgroundProgramPortV1, SessionBackgroundProgramV1 } from '@happier-dev/protocol/local/services/inventory/v1';
import type { HappierProcessRoot, ResolvedProcessOwnership } from '@/daemon/processes/ownership/types';
import { classifyProcessRole } from '@/processes/classification/classifyProcessRole';
import type { ProcessRoleCatalog } from '@/processes/classification/processRoleCatalog';
import { isProvenProcessOwnership } from '@/daemon/processes/ownership/levelRules';
import { resolveLocalServiceOwnership } from '@/daemon/processes/ownership/resolveLocalServiceOwnership';
import { redactProcessCommand } from '@/processes/redaction/redactProcessCommand';
import type {
    NormalizedLocalServiceInventoryEntry,
    NormalizedLocalServiceInventorySnapshot,
    NormalizedSessionBackgroundProgram,
} from './scanner';
import { describeSessionProgram } from './sessionProgramLabel';
import type { TerminalProcessRegistry, TerminalSessionRecord } from './terminalRegistry';
import { indexSessionHeldAgentProcesses, type SessionHeldAgentProcesses } from '../sessionHeldAgents';

export type LocalServiceInventorySubscriber = () => void;

/** Omit entries for metadata updates that do not observe listeners. */
export type LocalServiceInventoryPublication = Omit<NormalizedLocalServiceInventorySnapshot, 'entries'> &
    Partial<Pick<NormalizedLocalServiceInventorySnapshot, 'entries'>>;

export type LocalServiceInventoryScanScope = 'listeners' | 'summary' | 'full';

const PARTIAL_LISTENER_SCAN_CODES = new Set(['darwin_lsof_scan_partial', 'windows_netstat_scan_partial']);
type LocalServiceListenerScan = Readonly<{
    entries: readonly NormalizedLocalServiceInventoryEntry[];
    coverage: 'unavailable' | 'partial' | 'complete';
}>;

export type LocalServiceInventoryRegistry = Readonly<{
    getSnapshot(): NormalizedLocalServiceInventorySnapshot;
    /** Native projection input, including hidden entries; never a visible inventory response. */
    readScannedEntries(): readonly NormalizedLocalServiceInventoryEntry[];
    /** Latest usable scan result, before Forget is applied. */
    readListenerScan(): LocalServiceListenerScan | undefined;
    readScannedEntryLabels(entry: NormalizedLocalServiceInventoryEntry): NormalizedLocalServiceInventoryEntry['labels'];
    readObservationAt(scope: 'listeners' | 'full'): number | undefined;
    /** Wake derived projections without replacing listener or forgotten-entry facts. */
    invalidate(reason?: 'preview'): void;
    replaceSnapshot(snapshot: LocalServiceInventoryPublication, options?: Readonly<{
        /** A material launcher change shares this Machine's existing inventory watch. */
        invalidate?: boolean;
        scanScope?: LocalServiceInventoryScanScope;
        scanUnavailable?: true;
    }>): void;
    forgetEntry(input: Readonly<{
        inventoryId: string;
        updatedAt: number;
    }>): Readonly<{ ok: true; undoKey: string } | { ok: false; reason: 'unknown_inventory_entry' }>;
    undoForget(undoKey: string): Readonly<{ ok: true } | { ok: false; reason: 'unknown_inventory_entry' }>;
    applyLabelPatch(input: Readonly<{
        inventoryId: string;
        text: string;
        source: LocalServiceInventoryLabelSource;
        updatedAt: number;
    }>): LocalServiceInventoryLabelPatchResult;
    subscribe(subscriber: LocalServiceInventorySubscriber): () => void;
}>;

export type ProjectSessionBackgroundProgramsInput = Readonly<{
    accountId: string | undefined;
    terminalRegistry: TerminalProcessRegistry;
    snapshot: NormalizedLocalServiceInventorySnapshot;
    ownership?: readonly ResolvedProcessOwnership[];
    processRoots?: readonly HappierProcessRoot[];
    sessionRunnerChildPids?: ReadonlySet<number>;
    processBirthClock?: Readonly<{ platform: NodeJS.Platform; bootTimeMs?: number }>;
    processRoleCatalog?: ProcessRoleCatalog;
    processes: ReadonlyMap<number, LocalServiceProcessFact>;
    /** Each tracked Session's holder and held Agent, from its record: they, and the holder's own MCP relay, are the Session, not programs it started. */
    sessionHeldAgents?: readonly SessionHeldAgentProcesses[];
    now?: number;
}>;

export type StopSessionBackgroundProgramInput = Readonly<{
    program: Pick<SessionBackgroundProgramV1, 'pid' | 'startedAt'>;
    force?: boolean;
    terminateTree?: (input: ProcessTreeTerminationInput) => Promise<ProcessTreeTerminationResult>;
}>;

export type StopSessionBackgroundProgramResult =
    | Readonly<{
        ok: true;
        pid: number;
        status: ProcessTreeTerminationResult['status'];
        outcomes: readonly ProcessTreeTerminationOutcome[];
    }>
    | Readonly<{
        ok: false;
        reasonCode: 'unsafe_pid' | 'terminate_failed' | 'process_tree_unresolved';
        outcomes?: readonly ProcessTreeTerminationOutcome[];
    }>;

/**
 * The user-authored half of the inventory: names people gave services, and services they told us
 * to stop showing. Everything else here is rediscovered by the next scan, so this is the only
 * state a daemon restart could destroy (tunnels audit §4.8) — and it is first-class user content,
 * not a cache.
 *
 * Keyed by the stable address tuple rather than the per-scan inventory id, because an id minted by
 * one daemon run means nothing to the next one.
 */
export type LocalServiceInventoryAnnotationsV1 = Readonly<{
    v: 1;
    labelsByFallbackKey: readonly LocalServiceInventoryDurableLabelEntry[];
    forgottenFallbackKeys: readonly (readonly [string, ForgottenSuppression])[];
}>;

/**
 * Storage boundary for the annotations. A genuine system boundary (the filesystem), so the
 * registry stays pure and testable and the daemon supplies the real file-backed adapter.
 */
export type LocalServiceInventoryAnnotationStore = Readonly<{
    read(): LocalServiceInventoryAnnotationsV1 | null;
    write(annotations: LocalServiceInventoryAnnotationsV1): void;
}>;

export type LocalServiceInventoryRegistryOptions = Readonly<{
    annotations?: LocalServiceInventoryAnnotationStore;
}>;

type ForgottenSuppression = Readonly<{
    forgottenAt: number;
    runIdentity: InventoryRunIdentity;
}>;

type InventoryRunIdentity = Readonly<{
    kind: 'process';
    pid: number;
    processStartTimeMs: number | null;
}> | Readonly<{
    kind: 'unattributed';
}>;

function createEmptySnapshot(): NormalizedLocalServiceInventorySnapshot {
    return {
        v: 1,
        machineId: 'unknown',
        generatedAt: 0,
        refreshState: 'idle',
        entries: [],
        diagnostics: [],
    };
}

function attachStoredLabels(
    entry: NormalizedLocalServiceInventoryEntry,
    labels: ReturnType<ReturnType<typeof createLocalServiceInventoryLabelStore>['labelsFor']>,
): NormalizedLocalServiceInventoryEntry {
    return labels.length > 0 ? { ...entry, labels } : entry;
}

/** The facts a consumer reads; scan observations change on every scan and are not material. */
export function materialEntry(entry: NormalizedLocalServiceInventoryEntry) {
    // Connection counts are private Guard observations, stripped by Inventory V1 egress.
    const { lastSeenAt: _lastSeenAt, establishedConnections: _connections, endpoint, ...facts } = entry;
    if (!endpoint) return facts;
    const { probedAt: _probedAt, ...endpointFacts } = endpoint;
    return { ...facts, endpoint: endpointFacts };
}

/** Inventory keeps missing rows for history. Only current sockets witness presence. */
export function projectScannedListenerSocket(entry: NormalizedLocalServiceInventoryEntry): ListenerSocket | undefined {
    if (entry.state !== 'listening') return undefined;
    return { protocol: entry.protocol, address: entry.address.host, port: entry.port, pid: entry.provenance?.process?.pid };
}

function materialBackgroundProgram(program: NormalizedSessionBackgroundProgram) {
    // A clock correction moves the wall-clock start; the native startedAt identifies the process.
    const { uptimeMs: _uptimeMs, startedAtEpochMs: _startedAtEpochMs, ...facts } = program;
    return facts;
}

function inventoryFallbackKey(entry: Pick<NormalizedLocalServiceInventoryEntry, 'machineId' | 'address' | 'port' | 'protocol'>): string {
    return `${entry.machineId}:${entry.protocol}:${entry.address.kind}:${entry.address.host}:${entry.port}`;
}

function inventoryRunIdentity(entry: NormalizedLocalServiceInventoryEntry): InventoryRunIdentity {
    const process = entry.provenance?.process;
    if (process) {
        const processStartTimeMs = typeof process.processStartTimeMs === 'number' && Number.isFinite(process.processStartTimeMs)
            ? Math.max(0, Math.trunc(process.processStartTimeMs))
            : null;
        return {
            kind: 'process',
            pid: process.pid,
            processStartTimeMs,
        };
    }
    return { kind: 'unattributed' };
}

function isDefinitelyDifferentRun(
    forgotten: InventoryRunIdentity,
    current: InventoryRunIdentity,
): boolean {
    if (forgotten.kind !== 'process' || current.kind !== 'process') {
        return false;
    }
    if (forgotten.pid !== current.pid) {
        return true;
    }
    return processGenerationProvesReuse(
        forgotten.processStartTimeMs ?? undefined,
        current.processStartTimeMs ?? undefined,
    );
}

export function createLocalServiceInventoryRegistry(
    options: LocalServiceInventoryRegistryOptions = {},
): LocalServiceInventoryRegistry {
    const subscribers = new Set<LocalServiceInventorySubscriber>();
    const restored = options.annotations?.read() ?? null;
    let labels = createLocalServiceInventoryLabelStore(restored?.labelsByFallbackKey ?? []);
    // One address-keyed decision survives restart and expires only on a proven new run.
    let forgottenFallbackKeys = new Map<string, ForgottenSuppression>(
        (restored?.forgottenFallbackKeys ?? []).map(([key, suppression]) => [key, suppression] as const),
    );
    let snapshot = createEmptySnapshot();
    // Keep the scan's current facts at this owner so Undo never revives an obsolete row.
    let scannedEntries = snapshot.entries;
    // The scan's time and coverage are independent of the public watch cursor.
    let observation: (LocalServiceListenerScan & Readonly<{ at: number; scope: LocalServiceInventoryScanScope }>) | undefined;

    const persistAnnotations = (nextLabels = labels, nextForgotten = forgottenFallbackKeys): void => {
        options.annotations?.write({
            v: 1,
            labelsByFallbackKey: nextLabels.snapshotDurableLabels(),
            forgottenFallbackKeys: [...nextForgotten.entries()].map(([key, value]) => [key, value] as const),
        });
    };

    const publish = () => {
        for (const subscriber of subscribers) {
            subscriber();
        }
    };

    return {
        getSnapshot() {
            return snapshot;
        },
        readScannedEntries() {
            return scannedEntries;
        },
        readListenerScan() {
            return observation?.coverage === 'unavailable' ? undefined : observation;
        },
        readScannedEntryLabels(entry) {
            return labels.labelsFor(entry);
        },
        readObservationAt(scope) {
            return scope === 'listeners' || observation?.scope === 'full' ? observation?.at : undefined;
        },
        invalidate(reason) {
            const generatedAt = snapshot.generatedAt + 1;
            snapshot = { ...snapshot, generatedAt, ...(reason === 'preview' ? { previewChangedAt: generatedAt } : {}) };
            publish();
        },
        replaceSnapshot(nextSnapshot, replaceOptions) {
            const { entries: observedEntries = scannedEntries, recordedProgramFailures, ...nextFacts } = nextSnapshot;
            const scope = replaceOptions?.scanScope ?? (nextSnapshot.entries ? 'full' : undefined);
            const previousObservation = observation;
            const previousObservedEntries = previousObservation?.entries ?? scannedEntries;
            if (scope) {
                const coverage = replaceOptions?.scanUnavailable || !nextSnapshot.entries || nextSnapshot.refreshState === 'error'
                    ? 'unavailable'
                    : nextSnapshot.diagnostics.some(item => PARTIAL_LISTENER_SCAN_CODES.has(item.code)) ? 'partial' : 'complete';
                observation = { at: nextSnapshot.generatedAt, scope, coverage, entries: observedEntries };
            }
            const listenerScanChanged = () => scope !== undefined && (
                previousObservation?.coverage !== observation?.coverage
                || (observation?.coverage !== 'unavailable' && !isDeepStrictEqual(
                    previousObservedEntries.map(projectScannedListenerSocket).filter(Boolean),
                    observedEntries.map(projectScannedListenerSocket).filter(Boolean),
                ))
            );
            if (scope === 'listeners') {
                if (listenerScanChanged()) publish();
                return;
            }
            scannedEntries = observedEntries;
            const visibleEntries = observedEntries.filter((entry) => {
                const fallbackKey = inventoryFallbackKey(entry);
                const fallbackSuppression = forgottenFallbackKeys.get(fallbackKey);
                if (!fallbackSuppression) {
                    return true;
                }
                if (entry.state === 'listening' && isDefinitelyDifferentRun(fallbackSuppression.runIdentity, inventoryRunIdentity(entry))) {
                    forgottenFallbackKeys.delete(fallbackKey);
                    return true;
                }
                return false;
            });
            const previousById = new Map(snapshot.entries.map(entry => [entry.id, entry]));
            let entriesChanged = snapshot.entries.length !== visibleEntries.length;
            const entries = visibleEntries.map((scanned, index) => {
                const entry = attachStoredLabels(scanned, labels.labelsFor(scanned));
                const previous = previousById.get(entry.id);
                if (snapshot.entries[index]?.id !== entry.id) entriesChanged = true;
                if (!previous || !isDeepStrictEqual(materialEntry(previous), materialEntry(entry))) {
                    entriesChanged = true;
                    return entry;
                }
                // Keep material nested identities; observations remain current for on-demand reads
                // and, critically, for the scanner's next missing-listener deadline.
                return { ...previous, lastSeenAt: entry.lastSeenAt, establishedConnections: entry.establishedConnections,
                    ...(previous.endpoint && entry.endpoint ? { endpoint: { ...previous.endpoint, probedAt: entry.endpoint.probedAt } } : {}) };
            });
            const previousBg = snapshot.backgroundPrograms ?? [];
            const nextBg = nextSnapshot.backgroundPrograms ?? [];
            const bgChanged = previousBg.length !== nextBg.length
                || previousBg.some((item, index) => !isDeepStrictEqual(
                    materialBackgroundProgram(item),
                    materialBackgroundProgram(nextBg[index]!),
                ));
            let backgroundPrograms = previousBg;
            if (bgChanged) {
                const previousProgramsById = new Map(previousBg.map(program => [program.id, program]));
                backgroundPrograms = nextBg.map(program => {
                    const previous = previousProgramsById.get(program.id);
                    return previous && isDeepStrictEqual(materialBackgroundProgram(previous), materialBackgroundProgram(program))
                        ? previous : program;
                });
            }
            const previousFailures = snapshot.recordedProgramFailures ?? [];
            const nextFailures = recordedProgramFailures ?? [];
            const failuresChanged = !isDeepStrictEqual(previousFailures, nextFailures);
            const changed = replaceOptions?.invalidate === true || entriesChanged || bgChanged || failuresChanged
                || snapshot.machineId !== nextSnapshot.machineId || snapshot.refreshState !== nextSnapshot.refreshState
                || !isDeepStrictEqual(snapshot.diagnostics, nextSnapshot.diagnostics);
            snapshot = {
                ...nextFacts,
                generatedAt: changed ? Math.max(nextSnapshot.generatedAt, snapshot.generatedAt + 1) : snapshot.generatedAt,
                entries,
                ...(backgroundPrograms.length > 0 ? { backgroundPrograms } : {}),
                ...(nextFailures.length > 0 ? { recordedProgramFailures: failuresChanged ? nextFailures : previousFailures } : {}),
                ...(snapshot.previewChangedAt !== undefined ? { previewChangedAt: snapshot.previewChangedAt } : {}),
            };
            if (changed || listenerScanChanged()) publish();
        },
        forgetEntry(input) {
            const target = snapshot.entries.find((entry) => entry.id === input.inventoryId);
            if (!target) {
                return { ok: false, reason: 'unknown_inventory_entry' };
            }
            const suppression = {
                forgottenAt: input.updatedAt,
                runIdentity: inventoryRunIdentity(target),
            };
            const nextForgotten = new Map(forgottenFallbackKeys);
            nextForgotten.set(inventoryFallbackKey(target), suppression);
            persistAnnotations(labels, nextForgotten);
            forgottenFallbackKeys = nextForgotten;
            snapshot = {
                ...snapshot,
                generatedAt: Math.max(input.updatedAt, snapshot.generatedAt + 1),
                entries: snapshot.entries.filter((entry) => entry.id !== target.id),
            };
            publish();
            return { ok: true, undoKey: inventoryFallbackKey(target) };
        },
        undoForget(undoKey) {
            if (!forgottenFallbackKeys.has(undoKey)) {
                return { ok: false, reason: 'unknown_inventory_entry' };
            }
            const nextForgotten = new Map(forgottenFallbackKeys);
            nextForgotten.delete(undoKey);
            persistAnnotations(labels, nextForgotten);
            forgottenFallbackKeys = nextForgotten;
            snapshot = {
                ...snapshot,
                generatedAt: snapshot.generatedAt + 1,
                entries: scannedEntries
                    .filter((entry) => !forgottenFallbackKeys.has(inventoryFallbackKey(entry)))
                    .map((entry) => attachStoredLabels(entry, labels.labelsFor(entry))),
            };
            publish();
            return { ok: true };
        },
        applyLabelPatch(input) {
            const nextLabels = createLocalServiceInventoryLabelStore(labels.snapshotDurableLabels());
            const result = nextLabels.applyPatch({ ...input, knownEntries: snapshot.entries });
            if (!result.ok) {
                return result;
            }
            persistAnnotations(nextLabels);
            labels = nextLabels;
            const nextEntries = snapshot.entries.map((entry) => (
                entry.id === input.inventoryId ? attachStoredLabels(entry, labels.labelsFor(entry)) : entry
            ));
            const nextEntry = nextEntries.find((entry) => entry.id === input.inventoryId);
            snapshot = {
                ...snapshot,
                generatedAt: Math.max(input.updatedAt, snapshot.generatedAt + 1),
                entries: nextEntries,
            };
            if (nextEntry) {
                publish();
            }
            return result;
        },
        subscribe(subscriber) {
            subscribers.add(subscriber);
            return () => {
                subscribers.delete(subscriber);
            };
        },
    };
}

/** Session-owned programs started directly by a live Session runner. */
export function indexSessionRunnerChildPids(input: Pick<ProjectSessionBackgroundProgramsInput,
    'processRoots' | 'ownership' | 'processes' | 'sessionHeldAgents' | 'processRoleCatalog'>): ReadonlySet<number> {
    const sessionIdsByRoot = new Map<number, Set<string>>();
    for (const root of input.processRoots ?? []) {
        if (!root.live || root.owner.kind !== 'session') continue;
        const sessionIds = sessionIdsByRoot.get(root.pid) ?? new Set<string>();
        sessionIds.add(root.owner.sessionId);
        sessionIdsByRoot.set(root.pid, sessionIds);
    }
    const result = new Set<number>();
    if (sessionIdsByRoot.size === 0) return result;
    const heldAgentPids = new Set(input.sessionHeldAgents?.map(agent => agent.agentPid));
    for (const row of input.ownership ?? []) {
        if (row.owner?.kind !== 'session' || !isProvenProcessOwnership(row) || heldAgentPids.has(row.pid)) continue;
        const proc = input.processes.get(row.pid);
        const parentPid = proc?.ppid ?? proc?.censusRow?.ppid;
        if (!proc || parentPid == null || !sessionIdsByRoot.get(parentPid)?.has(row.owner.sessionId)) continue;
        if (classifyProcessRole({ command: proc.command, argv: proc.censusRow?.argv, cwd: proc.cwd, ...input.processRoleCatalog }).role === 'agent') continue;
        // The Session waits for direct shell requests and handles their cancellation. Detached leftovers have a different parent.
        result.add(row.pid);
    }
    return result;
}

/** Join Process Ownership's Session program occurrences to the same scan's listener facts. */
export function projectSessionBackgroundPrograms(
    input: ProjectSessionBackgroundProgramsInput,
): readonly NormalizedSessionBackgroundProgram[] {
    const terminals = new Map<string, TerminalSessionRecord>(
        input.terminalRegistry.listSessionTerminals().map(record => [record.terminalId, record]),
    );
    const terminalRoots = input.terminalRegistry.listTerminalRoots();

    const listenersByPid = new Map<number, NormalizedLocalServiceInventoryEntry[]>();
    for (const entry of input.snapshot.entries) {
        if (entry.state !== 'listening') continue;
        const pid = entry.provenance?.process?.pid;
        if (typeof pid !== 'number') continue;
        const list = listenersByPid.get(pid) ?? [];
        list.push(entry);
        listenersByPid.set(pid, list);
    }

    const now = typeof input.now === 'number' && Number.isFinite(input.now) ? Math.max(0, Math.trunc(input.now)) : Date.now();
    const ownership = input.ownership ?? resolveLocalServiceOwnership({ ...input, now, listeners: [] });
    const sessionRootPids = new Set(input.processRoots?.flatMap(root =>
        root.live && root.owner.kind === 'session' ? [root.pid] : [],
    ));
    const parentPidOf = (proc: LocalServiceProcessFact | undefined) => proc?.ppid ?? proc?.censusRow?.ppid;
    const heldAgents = indexSessionHeldAgentProcesses(input.sessionHeldAgents ?? [],
        pid => input.processes.get(pid)?.censusRow?.name);
    const programs: NormalizedSessionBackgroundProgram[] = [];

    for (const row of ownership) {
        const owner = row.owner;
        if ((owner?.kind !== 'terminal' && owner?.kind !== 'session') || !owner.sessionId || !row.workspacePath) continue;
        if (!isProvenProcessOwnership(row)) continue;
        const proc = input.processes.get(row.pid);
        if (!proc || proc.pid <= 1) continue;
        if (owner.kind === 'session') {
            if (sessionRootPids.has(row.pid) || input.sessionRunnerChildPids?.has(row.pid)) continue;
            if (heldAgents.agentPids.has(row.pid)
                || heldAgents.isHolderProcess(row.pid, parentPidOf(proc), proc.censusRow?.name)) continue;
            const { role } = classifyProcessRole({ command: proc.command, argv: proc.censusRow?.argv, cwd: proc.cwd, ...input.processRoleCatalog });
            if (role === 'agent' || role === 'mcp_server') continue;
        }
        const terminalId = owner.kind === 'terminal' ? owner.terminalId : undefined;
        const terminal = terminalId ? terminals.get(terminalId) : undefined;
        const listenerEntries = listenersByPid.get(proc.pid) ?? [];
        // The PTY root is the terminal itself unless it directly owns a listener.
        if (terminal && terminalRoots.get(proc.pid) === terminal.terminalId && listenerEntries.length === 0) {
            continue;
        }
        const ports: SessionBackgroundProgramPortV1[] = listenerEntries
            .slice()
            .sort((a, b) => a.port - b.port || a.id.localeCompare(b.id))
            .map((entry) => {
                const previewUrl = entry.endpoint ? buildLocalServiceEndpointUrl(entry.endpoint) ?? undefined : undefined;
                return {
                    port: entry.port,
                    address: entry.address.host,
                    addressLabel: entry.presentation?.addressLabel ?? `localhost:${entry.port}`,
                    protocol: entry.protocol,
                    inventoryId: entry.id,
                    ...(previewUrl ? { previewUrl } : {}),
                };
            });
        const primaryPreviewUrl = ports.find((p) => p.previewUrl)?.previewUrl;
        const primaryEntry = listenerEntries[0];
        // The row leaves this computer, so it carries the command only without its values.
        const command = describeSessionProgram({
            command: redactProcessCommand(proc.censusRow?.argv ?? proc.command).trim()
                || proc.censusRow?.name.trim() || 'Background process',
            argv: proc.censusRow?.argv, commandLine: proc.censusRow?.commandLine,
        });
        const label = primaryEntry?.presentation?.displayName
            ?? primaryEntry?.classification?.displayName
            ?? command;
        const startedAt = typeof proc.processStartTimeMs === 'number' && Number.isFinite(proc.processStartTimeMs)
            ? Math.max(0, Math.trunc(proc.processStartTimeMs))
            : undefined;
        const birthOrigin = input.processBirthClock?.platform === 'linux' ? input.processBirthClock.bootTimeMs : 0;
        const startedAtEpochMs = startedAt !== undefined && birthOrigin !== undefined ? birthOrigin + startedAt : undefined;
        const uptimeMs = startedAtEpochMs === undefined ? undefined : Math.max(0, now - startedAtEpochMs);

        programs.push({
            id: terminalId
                ? `bg:${owner.sessionId}:${terminalId}:${proc.pid}:start-${startedAt ?? 'unknown'}`
                : `bg:${owner.sessionId}:${proc.pid}:start-${startedAt ?? 'unknown'}`,
            sessionId: owner.sessionId,
            ...(terminalId ? { terminalId } : {}),
            ...(terminal?.restartTerminalKey && input.accountId && terminal.requesterAccountId === input.accountId
                ? { restartTerminalKey: terminal.restartTerminalKey } : {}),
            workspacePath: row.workspacePath,
            pid: proc.pid,
            ...(typeof proc.ppid === 'number' ? { ppid: proc.ppid } : {}),
            command,
            label,
            ...(startedAt !== undefined ? { startedAt } : {}),
            ...(startedAtEpochMs !== undefined ? { startedAtEpochMs, uptimeMs } : {}),
            status: 'running',
            ports,
            ...(primaryPreviewUrl ? { previewUrl: primaryPreviewUrl } : {}),
        });
    }

    // A launcher (a shell, a package manager) is seen through the listeners it started, not counted beside them.
    const launchers = new Set<string>();
    for (const program of programs) {
        if (program.ports.length === 0) continue;
        for (let pid = parentPidOf(input.processes.get(program.pid)); pid != null && pid > 1; pid = parentPidOf(input.processes.get(pid))) {
            const launcher = `${program.sessionId}:${pid}`;
            if (launchers.has(launcher)) break;
            launchers.add(launcher);
        }
    }

    const rows = new Map(programs.filter(program =>
        program.ports.length > 0 || !launchers.has(`${program.sessionId}:${program.pid}`),
    ).map(program => [`${program.sessionId}:${program.pid}`, program]));
    // One running command is one row: what it started without a port belongs to it, and its Stop ends the whole tree.
    const isPartOfAnotherRow = (program: NormalizedSessionBackgroundProgram): boolean => {
        const seen = new Set<number>();
        for (let pid = parentPidOf(input.processes.get(program.pid)); pid != null && pid > 1 && !seen.has(pid); pid = parentPidOf(input.processes.get(pid))) {
            if (rows.has(`${program.sessionId}:${pid}`)) return true;
            seen.add(pid);
        }
        return false;
    };

    return [...rows.values()].filter(program => program.ports.length > 0 || !isPartOfAnotherRow(program)).sort((a, b) => {
        const aPort = a.ports[0]?.port ?? Number.MAX_SAFE_INTEGER;
        const bPort = b.ports[0]?.port ?? Number.MAX_SAFE_INTEGER;
        return aPort - bPort || a.pid - b.pid;
    });
}

/** Terminate the inventory-admitted occurrence, including a proven survivor of an ended PTY. */
export async function stopSessionBackgroundProgram(
    input: StopSessionBackgroundProgramInput,
): Promise<StopSessionBackgroundProgramResult> {
    const { pid, startedAt } = input.program;
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) {
        return { ok: false, reasonCode: 'unsafe_pid' };
    }
    if (startedAt === undefined) return { ok: false, reasonCode: 'process_tree_unresolved' };
    const terminate = input.terminateTree ?? terminateProcessTree;
    try {
        const result = await terminate({
            targets: [{ pid, start: { startTimeMs: startedAt } }],
            tree: true,
            policy: input.force ? 'kill' : 'stop',
            rootKind: 'process',
        });
        if (result.status === 'unavailable') {
            return { ok: false, reasonCode: 'process_tree_unresolved', outcomes: result.outcomes };
        }
        const failed = result.outcomes.some((o) => o.outcome === 'refused' || o.outcome === 'survived');
        if (failed) {
            return { ok: false, reasonCode: 'terminate_failed', outcomes: result.outcomes };
        }
        return { ok: true, pid, status: result.status, outcomes: result.outcomes };
    } catch {
        return { ok: false, reasonCode: 'terminate_failed' };
    }
}
