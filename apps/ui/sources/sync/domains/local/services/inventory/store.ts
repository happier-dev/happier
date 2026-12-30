import {
    projectLocalServiceMachineSummaryV1,
    type LocalServiceInventorySnapshotDeltaV1,
    type LocalServiceInventorySnapshotV1,
    type LocalServiceMachineSummaryV1,
    type SessionBackgroundProgramV1,
} from '@happier-dev/protocol/local/services/inventory/v1';

export type LocalServiceBackgroundProgram = SessionBackgroundProgramV1 & Readonly<{
    uptimeStartedAt?: number;
}>;

const EMPTY_BACKGROUND_PROGRAMS: readonly LocalServiceBackgroundProgram[] = Object.freeze([]);

function materialBackgroundProgram(program: LocalServiceBackgroundProgram) {
    const { uptimeMs: _uptimeMs, uptimeStartedAt: _uptimeStartedAt, ...facts } = program;
    return facts;
}

export type LocalServiceInventoryRow = Readonly<{
    id: string;
    machineId: string;
    address: Readonly<{
        kind: 'loopback' | 'wildcard' | 'lan' | 'unknown';
        host: string;
        family: 'ipv4' | 'ipv6' | 'unknown';
    }>;
    endpoint?: Readonly<{
        scheme: 'http' | 'https' | 'unknown';
        host: string;
        port: number;
        probeState: 'ready' | 'unknown';
        probedAt: number;
        reasonCode?: string;
    }>;
    port: number;
    protocol: 'tcp';
    detectedAt: number;
    lastSeenAt: number;
    state: 'listening' | 'stale' | 'gone' | 'unknown';
    source: 'detected';
    closingTerminalId?: LocalServiceInventorySnapshotV1['entries'][number]['closingTerminalId'];
    labels: readonly unknown[];
    confidence: 'high' | 'medium' | 'low';
    processOwnershipConfidence: 'high' | 'medium' | 'low';
    workspaceAssociationConfidence: 'high' | 'medium' | 'low';
    diagnostics: readonly unknown[];
    provenance?: unknown;
    classification?: unknown;
    presentation?: unknown;
}>;

export type LocalServiceInventorySnapshot = Readonly<{
    v: 1;
    machineId: string;
    generatedAt: number;
    previewChangedAt?: number;
    refreshState: 'idle' | 'refreshing' | 'error';
    entries: readonly LocalServiceInventoryRow[];
    backgroundPrograms?: readonly SessionBackgroundProgramV1[];
    recordedProgramFailures?: Readonly<NonNullable<LocalServiceInventorySnapshotV1['recordedProgramFailures']>>;
    diagnostics: readonly unknown[];
}>;

/** A watch delta exactly as the daemon's watch response schema parses it. */
export type LocalServiceInventorySnapshotDelta = Readonly<LocalServiceInventorySnapshotDeltaV1>;

/**
 * The snapshot a watch delta describes, rebuilt from the rows this state holds. Null when the
 * state no longer holds the delta's base snapshot; the caller then reads the whole inventory.
 */
export function resolveLocalServiceInventorySnapshotDelta(
    state: LocalServiceInventoryState,
    delta: LocalServiceInventorySnapshotDelta,
): LocalServiceInventorySnapshot | null {
    if (state.machineId !== delta.machineId || state.generatedAt !== delta.baseGeneratedAt) return null;
    const upserts = new Map(delta.upserts.map(row => [row.id, row]));
    const removed = new Set(delta.removedIds);
    const order = delta.order ?? [...state.rowIds.filter(id => !removed.has(id)),
        ...delta.upserts.filter(row => !state.rowsById.has(row.id)).map(row => row.id)];
    const entries: LocalServiceInventoryRow[] = [];
    for (const id of order) {
        const row = upserts.get(id) ?? state.rowsById.get(id);
        if (!row) return null;
        entries.push(row);
    }
    return { v: 1, machineId: delta.machineId, generatedAt: delta.generatedAt,
        ...(delta.previewChangedAt === undefined ? {} : { previewChangedAt: delta.previewChangedAt }),
        refreshState: delta.refreshState, entries,
        ...(delta.backgroundPrograms !== undefined
            ? { backgroundPrograms: delta.backgroundPrograms }
            : state.backgroundPrograms && state.backgroundPrograms.length > 0
                ? { backgroundPrograms: state.backgroundPrograms }
                : {}),
        recordedProgramFailures: delta.recordedProgramFailures ?? state.recordedProgramFailures,
        diagnostics: delta.diagnostics };
}

export type LocalServiceInventoryState = Readonly<{
    summary: LocalServiceMachineSummaryV1 | null;
    machineId: string | null;
    generatedAt: number | null;
    previewChangedAt?: number;
    refreshState: 'idle' | 'refreshing' | 'error' | 'unavailable';
    rowIds: readonly string[];
    rowsById: ReadonlyMap<string, LocalServiceInventoryRow>;
    backgroundPrograms?: readonly LocalServiceBackgroundProgram[];
    recordedProgramFailures?: LocalServiceInventorySnapshot['recordedProgramFailures'];
    diagnostics: readonly unknown[];
}>;

// Receipt identity orders passive Machine observations, but is not a changed display fact.
const machineSummarySources = new WeakMap<LocalServiceInventoryState, object | null>();
export function readLocalServiceInventoryMachineSummarySource(state: LocalServiceInventoryState): object | null {
    return machineSummarySources.get(state) ?? null;
}
function carryMachineSummarySource(previous: LocalServiceInventoryState, next: LocalServiceInventoryState): LocalServiceInventoryState {
    machineSummarySources.set(next, readLocalServiceInventoryMachineSummarySource(previous));
    return next;
}
export function applyLocalServiceInventoryMachineSummary(
    state: LocalServiceInventoryState, summary: LocalServiceMachineSummaryV1, source: object | null,
): LocalServiceInventoryState {
    const next = applyLocalServiceInventorySummary(state, summary);
    machineSummarySources.set(next, source);
    return next;
}

export function applyLocalServiceInventorySummary(state: LocalServiceInventoryState, summary: LocalServiceMachineSummaryV1): LocalServiceInventoryState {
    const previous = state.summary;
    if (previous?.state === summary.state && (summary.state !== 'ready'
        || (previous.state === 'ready' && previous.runningCount === summary.runningCount))) return state;
    return carryMachineSummarySource(state, { ...state, summary });
}

function areJsonValuesEqual(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
    if (Array.isArray(a)) {
        if (!Array.isArray(b) || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i += 1) {
            if (!areJsonValuesEqual(a[i], b[i])) return false;
        }
        return true;
    }
    if (Array.isArray(b)) return false;
    const recA = a as Record<string, unknown>;
    const recB = b as Record<string, unknown>;
    let countA = 0;
    for (const key in recA) {
        if (!Object.prototype.hasOwnProperty.call(recA, key)) continue;
        const valA = recA[key];
        if (valA === undefined) continue;
        countA += 1;
        if (!Object.prototype.hasOwnProperty.call(recB, key) || !areJsonValuesEqual(valA, recB[key])) return false;
    }
    let countB = 0;
    for (const key in recB) {
        if (!Object.prototype.hasOwnProperty.call(recB, key)) continue;
        if (recB[key] !== undefined) countB += 1;
    }
    return countA === countB;
}

function areRowsEquivalent(a: LocalServiceInventoryRow | undefined, b: LocalServiceInventoryRow): boolean {
    if (!a) return false;
    if (a === b) return true;
    if (a.lastSeenAt !== b.lastSeenAt || a.state !== b.state || a.port !== b.port || a.detectedAt !== b.detectedAt) return false;
    return areJsonValuesEqual(a, b);
}

/** Scan observations stay in raw state; rows render only these material service facts. */
export type LocalServiceInventoryPresentationRow = Omit<LocalServiceInventoryRow, 'lastSeenAt' | 'endpoint'> & {
    endpoint?: Omit<NonNullable<LocalServiceInventoryRow['endpoint']>, 'probedAt'>;
};
const selectedRows = new WeakMap<LocalServiceInventoryState['rowsById'], readonly LocalServiceInventoryRow[]>();
const presentationRows = new WeakMap<LocalServiceInventoryState['rowsById'], readonly LocalServiceInventoryPresentationRow[]>();

function presentationRow(row: LocalServiceInventoryRow): LocalServiceInventoryPresentationRow {
    const { lastSeenAt: _lastSeenAt, endpoint, ...material } = row;
    if (!endpoint) return material;
    const { probedAt: _probedAt, ...materialEndpoint } = endpoint;
    return { ...material, endpoint: materialEndpoint };
}

export function createLocalServiceInventoryState(): LocalServiceInventoryState {
    return {
        summary: null,
        machineId: null,
        generatedAt: null,
        refreshState: 'idle',
        rowIds: [],
        rowsById: new Map(),
        backgroundPrograms: EMPTY_BACKGROUND_PROGRAMS,
        diagnostics: [],
    };
}

/**
 * A refresh is in flight; the rows on screen are still the previous generation's.
 *
 * `generatedAt` is the daemon generation these rows came from, so starting a refresh must not
 * write one: no generation has been produced yet. It deliberately takes no clock. Stamping the
 * local clock here fabricated a generation change on every mount — `LocalServicesSurfaceHost`
 * re-read the launcher feed for a scan that never happened, and the inventory watch's
 * `sinceGeneratedAt` cursor became a client clock reading rather than the daemon's own.
 */
export function applyLocalServiceInventoryRefreshStarted(
    state: LocalServiceInventoryState,
    machineId: string,
): LocalServiceInventoryState {
    if (state.machineId !== null && state.machineId !== machineId) {
        return {
            summary: null,
            machineId,
            generatedAt: null,
            refreshState: 'refreshing',
            rowIds: [],
            rowsById: new Map(),
            diagnostics: [],
        };
    }

    if (state.machineId === machineId && state.refreshState === 'refreshing') return state;
    return carryMachineSummarySource(state, {
        ...state,
        machineId,
        refreshState: 'refreshing',
    });
}

/**
 * A refresh failed; keep the last good rows and the generation they actually came from.
 *
 * Same contract as `applyLocalServiceInventoryRefreshStarted`, and it takes no clock for the same
 * reason: a failed read produces no daemon generation. This previously went through a synthetic
 * "fail-closed snapshot" carrying `Date.now()`, which re-created the fabricated-generation defect on
 * the error path — a phantom rescan for `LocalServicesSurfaceHost` and a client clock in the watch's
 * `sinceGeneratedAt` cursor. `refreshState: 'error'` is the honest signal for the failure.
 */
export function applyLocalServiceInventoryRefreshFailed(
    state: LocalServiceInventoryState,
    machineId: string,
    failure: 'error' | 'unavailable' = 'error',
): LocalServiceInventoryState {
    if (state.machineId !== null && state.machineId !== machineId) {
        return {
            summary: null,
            machineId,
            generatedAt: null,
            refreshState: failure,
            rowIds: [],
            rowsById: new Map(),
            diagnostics: [],
        };
    }

    const summaryState = failure === 'unavailable' ? 'unknown' : 'error';
    if (state.machineId === machineId && state.refreshState === failure && state.summary?.state === summaryState) return state;
    return applyLocalServiceInventorySummary(carryMachineSummarySource(state, {
        ...state,
        machineId,
        refreshState: failure,
    }), { v: 1, state: summaryState });
}

export function applyLocalServiceInventorySnapshot(
    state: LocalServiceInventoryState,
    snapshot: LocalServiceInventorySnapshot,
): LocalServiceInventoryState {
    if (state.machineId === snapshot.machineId && state.generatedAt !== null
        && snapshot.generatedAt < state.generatedAt) return state;
    const summaryState = applyLocalServiceInventorySummary(state, projectLocalServiceMachineSummaryV1(snapshot));
    const rowsById = new Map<string, LocalServiceInventoryRow>();
    const rowIds: string[] = [];
    for (const row of snapshot.entries) {
        rowIds.push(row.id);
        const previous = state.rowsById.get(row.id);
        rowsById.set(row.id, areRowsEquivalent(previous, row) ? previous as LocalServiceInventoryRow : row);
    }
    const sameIds = state.rowIds.length === rowIds.length && rowIds.every((id, index) => id === state.rowIds[index]);
    const sameRows = sameIds && rowIds.every(id => rowsById.get(id) === state.rowsById.get(id));
    const nextMap = sameRows ? state.rowsById : rowsById;
    const diagnostics = (state.diagnostics.length === 0 && snapshot.diagnostics.length === 0)
        || areJsonValuesEqual(state.diagnostics, snapshot.diagnostics)
        ? state.diagnostics
        : snapshot.diagnostics;
    const previousBg = state.machineId === snapshot.machineId ? state.backgroundPrograms ?? EMPTY_BACKGROUND_PROGRAMS : EMPTY_BACKGROUND_PROGRAMS;
    const incomingBg = snapshot.backgroundPrograms ?? EMPTY_BACKGROUND_PROGRAMS;
    const sameProgram = (held: LocalServiceBackgroundProgram, incoming: SessionBackgroundProgramV1) =>
        (held.uptimeStartedAt !== undefined || incoming.uptimeMs === undefined)
        && areJsonValuesEqual(materialBackgroundProgram(held), materialBackgroundProgram(incoming));
    const sameBg = previousBg === incomingBg
        || previousBg.length === incomingBg.length && previousBg.every((item, index) => sameProgram(item, incomingBg[index]!));
    let backgroundPrograms = previousBg;
    if (!sameBg) {
        const previousById = new Map(previousBg.map(program => [program.id, program]));
        backgroundPrograms = incomingBg.map(program => {
            const held = previousById.get(program.id);
            if (held && sameProgram(held, program)) return held;
            // The generation and uptime use the daemon's clock. Receipt time may be much later.
            const uptimeStartedAt = held?.uptimeStartedAt
                ?? (program.uptimeMs === undefined ? undefined : snapshot.generatedAt - program.uptimeMs);
            return uptimeStartedAt === undefined ? program : { ...program, uptimeStartedAt };
        });
    }
    const sameFailures = areJsonValuesEqual(state.recordedProgramFailures, snapshot.recordedProgramFailures);
    const recordedProgramFailures = sameFailures ? state.recordedProgramFailures : snapshot.recordedProgramFailures;
    if (state.machineId === snapshot.machineId && state.generatedAt === snapshot.generatedAt
        && state.previewChangedAt === snapshot.previewChangedAt
        && state.refreshState === snapshot.refreshState && sameRows && sameBg && sameFailures && diagnostics === state.diagnostics) return summaryState;
    if (!sameRows) {
        const previousPresentation = selectLocalServiceInventoryPresentationRows(state);
        const previousById = new Map(previousPresentation.map(row => [row.id, row]));
        const nextPresentation = snapshot.entries.map(row => {
            const material = presentationRow(row);
            const previous = previousById.get(row.id);
            return previous && areJsonValuesEqual(previous, material) ? previous : material;
        });
        presentationRows.set(nextMap, sameIds && nextPresentation.every((row, index) => row === previousPresentation[index])
            ? previousPresentation : nextPresentation);
    }
    return carryMachineSummarySource(state, {
        summary: summaryState.summary,
        machineId: snapshot.machineId,
        generatedAt: snapshot.generatedAt,
        ...(snapshot.previewChangedAt === undefined ? {} : { previewChangedAt: snapshot.previewChangedAt }),
        refreshState: snapshot.refreshState,
        rowIds: sameIds ? state.rowIds : rowIds,
        rowsById: nextMap,
        backgroundPrograms,
        recordedProgramFailures,
        diagnostics,
    });
}

/**
 * Dev-only invariant (L0-4): `rowsById` must be a real `Map` produced by
 * `createLocalServiceInventoryState` / `applyLocalServiceInventorySnapshot`. A rehydrated or
 * injected plain-object state would make `state.rowsById.get` throw mid-render and crash the
 * Local Services tab. We assert the contract instead of silently coercing, so the wrong
 * constructor is caught at its source rather than masked.
 */
function assertInventoryStateShape(state: LocalServiceInventoryState): void {
    if (typeof state.rowsById?.get === 'function') return;
    throw new TypeError(
        'LocalServiceInventoryState.rowsById must be a Map built by createLocalServiceInventoryState; '
        + `received ${Object.prototype.toString.call(state.rowsById)}`,
    );
}

export function selectLocalServiceInventoryRows(state: LocalServiceInventoryState): readonly LocalServiceInventoryRow[] {
    assertInventoryStateShape(state);
    const previous = selectedRows.get(state.rowsById);
    if (previous) return previous;
    const rows = state.rowIds
        .map((id) => state.rowsById.get(id))
        .filter((row): row is LocalServiceInventoryRow => Boolean(row));
    selectedRows.set(state.rowsById, rows);
    return rows;
}

export function selectLocalServiceInventoryPresentationRows(state: LocalServiceInventoryState): readonly LocalServiceInventoryPresentationRow[] {
    const previous = presentationRows.get(state.rowsById);
    if (previous) return previous;
    const rows = selectLocalServiceInventoryRows(state).map(presentationRow);
    presentationRows.set(state.rowsById, rows);
    return rows;
}
