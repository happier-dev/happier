import { processGenerationProvesReuse } from '@happier-dev/cli-common/processInstance';
import { isDeepStrictEqual } from 'node:util';

import {
    terminateProcessTree,
    type ProcessTreeTerminationInput,
    type ProcessTreeTerminationOutcome,
    type ProcessTreeTerminationResult,
} from '@/processes/terminate/terminateProcessTree';

import { buildLocalServiceEndpointUrl } from './endpoint';
import {
    createLocalServiceInventoryEntryRemovedEvent,
    createLocalServiceInventoryEntryUpsertedEvent,
    createLocalServiceInventorySnapshotEvent,
    type LocalServiceInventoryRegistryEvent,
} from './events';
import {
    createLocalServiceInventoryLabelStore,
    type LocalServiceInventoryDurableLabelEntry,
    type LocalServiceInventoryLabelPatchResult,
    type LocalServiceInventoryLabelSource,
} from './labels';
import type { LocalServiceProcessFact } from './provenance';
import type { ResolvedProcessOwnership } from '@/daemon/processes/ownership/types';
import { redactProcessCommand } from '@/processes/redaction/redactProcessCommand';
import type {
    NormalizedLocalServiceInventoryEntry,
    NormalizedLocalServiceInventorySnapshot,
} from './scanner';
import type { TerminalProcessRegistration, TerminalProcessRegistry, TerminalSessionRecord } from './terminalRegistry';

export type LocalServiceInventorySubscriber = (event: LocalServiceInventoryRegistryEvent) => void;

export type LocalServiceInventoryRegistry = Readonly<{
    getSnapshot(): NormalizedLocalServiceInventorySnapshot;
    /** Native projection input, including hidden entries; never a visible inventory response. */
    readScannedEntries(): readonly NormalizedLocalServiceInventoryEntry[];
    /** Wake derived projections without replacing listener or forgotten-entry facts. */
    invalidate(reason?: 'preview'): void;
    replaceSnapshot(snapshot: NormalizedLocalServiceInventorySnapshot, options?: Readonly<{
        /** A material launcher change shares this Machine's existing inventory watch. */
        invalidate?: boolean;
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
    /** Project Session-attributed background programs & correlated listening localhost ports. */
    projectSessionBackgroundPrograms(
        input: Omit<ProjectSessionBackgroundProgramsInput, 'snapshot'>,
    ): readonly SessionBackgroundProgramV1[];
}>;

export type SessionBackgroundProgramPortV1 = Readonly<{
    port: number;
    address: string;
    addressLabel: string;
    protocol: 'tcp';
    inventoryId: string;
    previewUrl?: string;
}>;

export type SessionBackgroundProgramV1 = Readonly<{
    id: string;
    sessionId: string;
    terminalId: string;
    workspacePath: string;
    pid: number;
    ppid?: number;
    command: string;
    label: string;
    startedAt?: number;
    uptimeMs?: number;
    status: 'running';
    ports: readonly SessionBackgroundProgramPortV1[];
    previewUrl?: string;
}>;

export type ProjectSessionBackgroundProgramsInput = Readonly<{
    sessionId: string;
    terminalRegistry: TerminalProcessRegistry;
    snapshot: NormalizedLocalServiceInventorySnapshot;
    retainedOwnership?: readonly ResolvedProcessOwnership[];
    processes: ReadonlyMap<number, LocalServiceProcessFact>;
    now?: number;
}>;

export type InspectSessionBackgroundProgramsInput = Readonly<{
    sessionId: string;
    terminalRegistry: TerminalProcessRegistry;
    inventoryRegistry: Pick<LocalServiceInventoryRegistry, 'projectSessionBackgroundPrograms'>;
    readProcesses: () => Promise<ReadonlyMap<number, LocalServiceProcessFact>> | ReadonlyMap<number, LocalServiceProcessFact>;
    now?: number;
}>;

export type StopSessionBackgroundProgramInput = Readonly<{
    sessionId: string;
    pid: number;
    terminalRegistry: TerminalProcessRegistry;
    processes: ReadonlyMap<number, LocalServiceProcessFact>;
    force?: boolean;
    graceMs?: number;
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
        reasonCode: 'unsafe_pid' | 'outside_session_custody' | 'terminate_failed' | 'process_tree_unresolved';
        outcomes?: readonly ProcessTreeTerminationOutcome[];
    }>;

export type StopAllSessionBackgroundProgramsInput = Readonly<{
    sessionId: string;
    terminalRegistry: TerminalProcessRegistry;
    inventoryRegistry: Pick<LocalServiceInventoryRegistry, 'projectSessionBackgroundPrograms'>;
    processes: ReadonlyMap<number, LocalServiceProcessFact>;
    force?: boolean;
    graceMs?: number;
    terminateTree?: (input: ProcessTreeTerminationInput) => Promise<ProcessTreeTerminationResult>;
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

function materialBackgroundProgram(program: SessionBackgroundProgramV1) {
    const { uptimeMs: _uptimeMs, ...facts } = program;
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

    const persistAnnotations = (nextLabels = labels, nextForgotten = forgottenFallbackKeys): void => {
        options.annotations?.write({
            v: 1,
            labelsByFallbackKey: nextLabels.snapshotDurableLabels(),
            forgottenFallbackKeys: [...nextForgotten.entries()].map(([key, value]) => [key, value] as const),
        });
    };

    const publish = (event: LocalServiceInventoryRegistryEvent) => {
        for (const subscriber of subscribers) {
            subscriber(event);
        }
    };

    return {
        getSnapshot() {
            return snapshot;
        },
        readScannedEntries() {
            return scannedEntries;
        },
        invalidate(reason) {
            const generatedAt = snapshot.generatedAt + 1;
            snapshot = { ...snapshot, generatedAt, ...(reason === 'preview' ? { previewChangedAt: generatedAt } : {}) };
            publish(createLocalServiceInventorySnapshotEvent(snapshot));
        },
        replaceSnapshot(nextSnapshot, replaceOptions) {
            scannedEntries = nextSnapshot.entries;
            const visibleEntries = nextSnapshot.entries.filter((entry) => {
                const fallbackKey = inventoryFallbackKey(entry);
                const fallbackSuppression = forgottenFallbackKeys.get(fallbackKey);
                if (!fallbackSuppression) {
                    return true;
                }
                if (isDefinitelyDifferentRun(fallbackSuppression.runIdentity, inventoryRunIdentity(entry))) {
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
            const changed = replaceOptions?.invalidate === true || entriesChanged || bgChanged
                || snapshot.machineId !== nextSnapshot.machineId || snapshot.refreshState !== nextSnapshot.refreshState
                || !isDeepStrictEqual(snapshot.diagnostics, nextSnapshot.diagnostics);
            snapshot = {
                ...nextSnapshot,
                generatedAt: changed ? Math.max(nextSnapshot.generatedAt, snapshot.generatedAt + 1) : snapshot.generatedAt,
                entries,
                ...(nextBg.length > 0 ? { backgroundPrograms: bgChanged ? nextBg : previousBg } : {}),
                ...(snapshot.previewChangedAt !== undefined ? { previewChangedAt: snapshot.previewChangedAt } : {}),
            };
            if (changed) publish(createLocalServiceInventorySnapshotEvent(snapshot));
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
            publish(createLocalServiceInventoryEntryRemovedEvent(snapshot, target.id));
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
            publish(createLocalServiceInventorySnapshotEvent(snapshot));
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
                publish(createLocalServiceInventoryEntryUpsertedEvent(snapshot, nextEntry));
            }
            return result;
        },
        subscribe(subscriber) {
            subscribers.add(subscriber);
            return () => {
                subscribers.delete(subscriber);
            };
        },
        projectSessionBackgroundPrograms(input) {
            return projectSessionBackgroundPrograms({ ...input, snapshot });
        },
    };
}

function compactProgramLabel(command: string): string {
    const trimmed = command.trim();
    if (!trimmed) return 'Background process';
    const parts = trimmed.split(/\s+/u);
    const head = parts[0]?.split(/[\\/]/u).at(-1) ?? trimmed;
    if (parts.length === 1) return head;
    const second = parts[1]?.split(/[\\/]/u).at(-1);
    return second ? `${head} ${second}` : head;
}

function resolveOwningTerminalForPid(
    pid: number,
    rootByPid: ReadonlyMap<number, TerminalSessionRecord>,
    processes: ReadonlyMap<number, LocalServiceProcessFact>,
): { record: TerminalSessionRecord; isRoot: boolean } | null {
    const direct = rootByPid.get(pid);
    if (direct) return { record: direct, isRoot: true };
    const visited = new Set<number>([pid]);
    let parent = processes.get(pid)?.ppid;
    while (typeof parent === 'number' && Number.isInteger(parent) && parent > 1 && !visited.has(parent)) {
        const owner = rootByPid.get(parent);
        if (owner) return { record: owner, isRoot: false };
        visited.add(parent);
        const nextParent = processes.get(parent)?.ppid;
        parent = typeof nextParent === 'number' && nextParent > 1 ? nextParent : undefined;
    }
    return null;
}

/**
 * Project non-listening background child processes left running by a Session PTY alongside
 * correlated listening localhost TCP ports from the existing local-services inventory snapshot.
 */
export function projectSessionBackgroundPrograms(
    input: ProjectSessionBackgroundProgramsInput,
): readonly SessionBackgroundProgramV1[] {
    const terminals = input.terminalRegistry.listSessionTerminals(input.sessionId);

    const rootByPid = new Map<number, TerminalSessionRecord>();
    for (const record of terminals) {
        for (const rootPid of record.pids) {
            rootByPid.set(rootPid, record);
        }
    }

    const listenersByPid = new Map<number, NormalizedLocalServiceInventoryEntry[]>();
    for (const entry of input.snapshot.entries) {
        if (entry.state !== 'listening') continue;
        const pid = entry.provenance?.process?.pid;
        if (typeof pid !== 'number') continue;
        const list = listenersByPid.get(pid) ?? [];
        list.push(entry);
        listenersByPid.set(pid, list);
    }

    const retainedByPid = new Map<number, TerminalProcessRegistration & { sessionId: string }>();
    for (const row of input.retainedOwnership ?? []) {
        const owner = row.owner;
        if (owner?.kind !== 'terminal' || owner.sessionId !== input.sessionId || !row.workspacePath) continue;
        retainedByPid.set(row.pid, { sessionId: owner.sessionId, terminalId: owner.terminalId, workspacePath: row.workspacePath });
    }
    const matched: Array<{ proc: LocalServiceProcessFact; record: TerminalProcessRegistration & { sessionId: string }; isRoot: boolean }> = [];
    const rootPidsWithDescendants = new Set<number>();

    for (const proc of input.processes.values()) {
        if (!Number.isInteger(proc.pid) || proc.pid <= 1) continue;
        const owner = resolveOwningTerminalForPid(proc.pid, rootByPid, input.processes);
        if (!owner) {
            const retained = retainedByPid.get(proc.pid);
            if (retained) matched.push({ proc, record: retained, isRoot: false });
            continue;
        }
        matched.push({ proc, record: owner.record, isRoot: owner.isRoot });
        if (!owner.isRoot) {
            for (const rootPid of owner.record.pids) {
                rootPidsWithDescendants.add(rootPid);
            }
        }
    }

    const now = typeof input.now === 'number' && Number.isFinite(input.now) ? Math.max(0, Math.trunc(input.now)) : Date.now();
    const programs: SessionBackgroundProgramV1[] = [];

    for (const { proc, record, isRoot } of matched) {
        const listenerEntries = listenersByPid.get(proc.pid) ?? [];
        // Skip wrapper PTY shells when they have live descendant programs and do not directly own a listener.
        if (isRoot && rootPidsWithDescendants.has(proc.pid) && listenerEntries.length === 0) {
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
        const command = redactProcessCommand(proc.censusRow?.argv ?? proc.command).trim()
            || proc.censusRow?.name.trim() || 'Background process';
        const label = primaryEntry?.presentation?.displayName
            ?? primaryEntry?.classification?.displayName
            ?? compactProgramLabel(command);
        const startedAt = typeof proc.processStartTimeMs === 'number' && Number.isFinite(proc.processStartTimeMs)
            ? Math.max(0, Math.trunc(proc.processStartTimeMs))
            : undefined;
        const uptimeMs = startedAt !== undefined ? Math.max(0, now - startedAt) : undefined;

        programs.push({
            id: `bg:${record.sessionId}:${record.terminalId}:${proc.pid}`,
            sessionId: record.sessionId,
            terminalId: record.terminalId,
            workspacePath: record.workspacePath,
            pid: proc.pid,
            ...(typeof proc.ppid === 'number' ? { ppid: proc.ppid } : {}),
            command,
            label,
            ...(startedAt !== undefined ? { startedAt } : {}),
            ...(uptimeMs !== undefined ? { uptimeMs } : {}),
            status: 'running',
            ports,
            ...(primaryPreviewUrl ? { previewUrl: primaryPreviewUrl } : {}),
        });
    }

    return programs.sort((a, b) => {
        const aPort = a.ports[0]?.port ?? Number.MAX_SAFE_INTEGER;
        const bPort = b.ports[0]?.port ?? Number.MAX_SAFE_INTEGER;
        return aPort - bPort || a.pid - b.pid;
    });
}

/**
 * Zero-idle-cost on-demand inspector: skips reading the host process table entirely when the
 * Session has no active PTYs registered in TerminalProcessRegistry.
 */
export async function inspectSessionBackgroundPrograms(
    input: InspectSessionBackgroundProgramsInput,
): Promise<readonly SessionBackgroundProgramV1[]> {
    if (!input.terminalRegistry.hasActiveSessionTerminals(input.sessionId)) {
        return [];
    }
    const processes = await input.readProcesses();
    return input.inventoryRegistry.projectSessionBackgroundPrograms({
        sessionId: input.sessionId,
        terminalRegistry: input.terminalRegistry,
        processes,
        ...(input.now !== undefined ? { now: input.now } : {}),
    });
}

async function terminateCustodyVerifiedProgram(
    input: Readonly<{
        pid: number;
        processes: ReadonlyMap<number, LocalServiceProcessFact>;
        force?: boolean;
        graceMs?: number;
        terminateTree?: (input: ProcessTreeTerminationInput) => Promise<ProcessTreeTerminationResult>;
    }>,
): Promise<StopSessionBackgroundProgramResult> {
    if (!Number.isInteger(input.pid) || input.pid <= 1 || input.pid === process.pid) {
        return { ok: false, reasonCode: 'unsafe_pid' };
    }
    const proc = input.processes.get(input.pid);
    const startTimeMs = typeof proc?.processStartTimeMs === 'number' && Number.isFinite(proc.processStartTimeMs)
        ? Math.max(0, Math.trunc(proc.processStartTimeMs))
        : undefined;
    const terminate = input.terminateTree ?? terminateProcessTree;
    try {
        const result = await terminate({
            targets: [{ pid: input.pid, ...(startTimeMs !== undefined ? { start: { startTimeMs } } : {}) }],
            tree: true,
            policy: input.force ? 'kill' : 'stop',
            rootKind: 'process',
            ...(input.graceMs !== undefined ? { graceMs: input.graceMs } : {}),
        });
        if (result.status === 'unavailable') {
            return { ok: false, reasonCode: 'process_tree_unresolved', outcomes: result.outcomes };
        }
        const failed = result.outcomes.some((o) => o.outcome === 'refused' || o.outcome === 'survived');
        if (failed) {
            return { ok: false, reasonCode: 'terminate_failed', outcomes: result.outcomes };
        }
        return { ok: true, pid: input.pid, status: result.status, outcomes: result.outcomes };
    } catch {
        return { ok: false, reasonCode: 'terminate_failed' };
    }
}

/**
 * Custody-scoped stop for a single Session background program using the canonical
 * `terminateProcessTree` owner. Refuses arbitrary PIDs outside the Session's PTY tree.
 */
export async function stopSessionBackgroundProgram(
    input: StopSessionBackgroundProgramInput,
): Promise<StopSessionBackgroundProgramResult> {
    if (!Number.isInteger(input.pid) || input.pid <= 1 || input.pid === process.pid) {
        return { ok: false, reasonCode: 'unsafe_pid' };
    }
    if (!input.terminalRegistry.isPidInSessionCustody({
        sessionId: input.sessionId,
        pid: input.pid,
        processes: input.processes,
    })) {
        return { ok: false, reasonCode: 'outside_session_custody' };
    }
    return terminateCustodyVerifiedProgram({
        pid: input.pid,
        processes: input.processes,
        force: input.force,
        graceMs: input.graceMs,
        terminateTree: input.terminateTree,
    });
}

export async function stopAllSessionBackgroundPrograms(
    input: StopAllSessionBackgroundProgramsInput,
): Promise<readonly StopSessionBackgroundProgramResult[]> {
    const programs = input.inventoryRegistry.projectSessionBackgroundPrograms({
        sessionId: input.sessionId,
        terminalRegistry: input.terminalRegistry,
        processes: input.processes,
    });
    return Promise.all(
        programs.map((program) =>
            terminateCustodyVerifiedProgram({
                pid: program.pid,
                processes: input.processes,
                force: input.force,
                graceMs: input.graceMs,
                terminateTree: input.terminateTree,
            }),
        ),
    );
}
