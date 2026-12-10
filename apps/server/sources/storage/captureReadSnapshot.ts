import { AsyncLocalStorage } from "node:async_hooks";
import { inReadSnapshot, type InTxOptions, type Tx } from "./inTx";

export type ReadSnapshotOwnerAccountCurrentnessRow = Readonly<{
    publicKey: string | null;
    encryptionMode: string | null;
    contentPublicKey: Uint8Array | null;
    contentPublicKeySig: Uint8Array | null;
}>;

export type ReadSnapshotSessionRelationCounts = Readonly<{
    grants: number;
    followSourceEdges: number;
    followDestinationEdges: number;
}>;

type ReadSnapshotFacts = {
    ownerAccountCurrentness: Map<string, ReadSnapshotOwnerAccountCurrentnessRow>;
    zeroGrantSessionIds: Set<string>;
    zeroManagerEdgeSessionIds: Set<string>;
};

type ActiveReadSnapshotEntry = Readonly<{
    tx: object;
    facts: ReadSnapshotFacts;
}>;

// Strictly scoped to the async execution context of one read-only snapshot captured by
// captureReadSnapshot (REPEATABLE READ READ ONLY on PostgreSQL; read snapshot on SQLite),
// keyed by exact `tx` identity so concurrent snapshots never share facts even if a driver
// reuses a read client object, and write transactions or standalone `db` reads never hit it.
const activeReadSnapshotStorage = new AsyncLocalStorage<ActiveReadSnapshotEntry>();

function getReadSnapshotFacts(tx: unknown): ReadSnapshotFacts | undefined {
    if (tx === null || typeof tx !== "object") return undefined;
    const entry = activeReadSnapshotStorage.getStore();
    return entry !== undefined && entry.tx === tx ? entry.facts : undefined;
}

export function isActiveReadSnapshotTx(tx: unknown): boolean {
    return getReadSnapshotFacts(tx) !== undefined;
}

export function recordReadSnapshotOwnerAccountCurrentness(
    tx: unknown,
    accountId: string,
    row: ReadSnapshotOwnerAccountCurrentnessRow,
): void {
    const facts = getReadSnapshotFacts(tx);
    if (facts !== undefined) {
        facts.ownerAccountCurrentness.set(accountId, row);
    }
}

export function readSnapshotOwnerAccountCurrentness(
    tx: unknown,
    accountId: string,
): ReadSnapshotOwnerAccountCurrentnessRow | undefined {
    return getReadSnapshotFacts(tx)?.ownerAccountCurrentness.get(accountId);
}

export function recordReadSnapshotSessionRelationCounts(
    tx: unknown,
    sessionId: string,
    counts: ReadSnapshotSessionRelationCounts,
): void {
    const facts = getReadSnapshotFacts(tx);
    if (facts === undefined) return;
    if (counts.grants === 0) {
        facts.zeroGrantSessionIds.add(sessionId);
    }
    if (counts.followSourceEdges === 0 && counts.followDestinationEdges === 0) {
        facts.zeroManagerEdgeSessionIds.add(sessionId);
    }
}

export function hasReadSnapshotZeroGrants(tx: unknown, sessionId: string): boolean {
    return getReadSnapshotFacts(tx)?.zeroGrantSessionIds.has(sessionId) === true;
}

export function hasReadSnapshotZeroManagerEdges(tx: unknown, sessionId: string): boolean {
    return getReadSnapshotFacts(tx)?.zeroManagerEdgeSessionIds.has(sessionId) === true;
}

function runWithReadSnapshotFacts<T>(tx: Tx, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const existing = activeReadSnapshotStorage.getStore();
    if (existing !== undefined && existing.tx === tx) {
        return fn(tx);
    }
    return activeReadSnapshotStorage.run({
        tx,
        facts: {
            ownerAccountCurrentness: new Map(),
            zeroGrantSessionIds: new Set(),
            zeroManagerEdgeSessionIds: new Set(),
        },
    }, () => fn(tx));
}

/** Admit and capture a finite read once; materialize only those captured facts outside the snapshot. */
export async function captureReadSnapshot<T, Capture = T>(
    read: ((tx: Tx) => Promise<T>) | Readonly<{
        capture: (tx: Tx) => Promise<Capture>;
        materialize: (captured: Capture) => Promise<T>;
    }>,
    options?: Pick<InTxOptions, "transactionClass">,
): Promise<T> {
    if (typeof read === "function") {
        return inReadSnapshot(tx => runWithReadSnapshotFacts(tx, read), options);
    }
    const captured = await inReadSnapshot(tx => runWithReadSnapshotFacts(tx, read.capture), options);
    return read.materialize(captured);
}
