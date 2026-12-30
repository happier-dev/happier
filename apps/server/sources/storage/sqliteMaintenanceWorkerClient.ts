import { Worker } from "node:worker_threads";

import type { SqliteMaintenanceClient } from "./prismaClientConstruction";
import { resolveNodeSqliteOpenPath } from "./resolveNodeSqliteOpenPath";

export type SqliteMaintenanceWorkerOptions = Readonly<{
    path: string;
    busyTimeoutMs: number;
}>;

type WorkerReadyMessage =
    | Readonly<{ kind: "ready" }>
    | Readonly<{ kind: "initError"; message: string; code?: number | null }>;

type WorkerReplyMessage =
    | Readonly<{ kind: "reply"; id: number; ok: true; rows?: readonly Record<string, unknown>[]; changes?: number }>
    | Readonly<{ kind: "reply"; id: number; ok: false; message: string; code?: number | null }>;

type WorkerMessage = WorkerReadyMessage | WorkerReplyMessage;

// Self-contained inline worker script (binary-safe across Node and Bun compiled runtimes)
// so synchronous SQLite WAL checkpoints and incremental vacuum page moves never stall
// the main HTTP/WebSocket request event loop.
const SQLITE_MAINTENANCE_WORKER_SCRIPT = `
"use strict";
const { parentPort, workerData } = require("node:worker_threads");

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const BUSY_DELAYS_MS = [1, 2, 5, 10, 15, 20, 25, 25, 25, 50, 50, 100];

function readExtendedCode(error) {
    if (!error || typeof error !== "object") return null;
    const code = typeof error.errcode === "number" ? error.errcode : error.errno;
    return typeof code === "number" && Number.isInteger(code) ? code : null;
}

function isSqliteBusy(error) {
    const code = readExtendedCode(error);
    return code !== null && ((code & 0xff) === SQLITE_BUSY || (code & 0xff) === SQLITE_LOCKED);
}

function normalizeCell(value) {
    if (typeof value === "bigint") {
        const asNumber = Number(value);
        return Number.isSafeInteger(asNumber) ? asNumber : value.toString();
    }
    return value;
}

function openBinding(dbPath) {
    if (typeof process.versions.bun === "string") {
        const { Database } = require("bun:sqlite");
        const db = new Database(dbPath, { safeIntegers: true });
        return {
            exec: (sql) => db.exec(sql),
            query: (sql) => {
                const stmt = db.prepare(sql);
                const cols = stmt.columnNames;
                if (cols.length === 0) {
                    stmt.run();
                    return [];
                }
                const rows = stmt.values();
                return rows.map((row) => {
                    const obj = {};
                    for (let i = 0; i < cols.length; i += 1) {
                        obj[cols[i]] = normalizeCell(row[i]);
                    }
                    return obj;
                });
            },
            execute: (sql) => Number(db.prepare(sql).run().changes ?? 0),
            close: () => db.close(),
        };
    }
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(dbPath, { readBigInts: true });
    return {
        exec: (sql) => db.exec(sql),
        query: (sql) => {
            const stmt = db.prepare(sql);
            const cols = stmt.columns().map((c) => c.name);
            if (cols.length === 0) {
                stmt.run();
                return [];
            }
            stmt.setReturnArrays(true);
            const rows = stmt.all();
            return rows.map((row) => {
                const obj = {};
                for (let i = 0; i < cols.length; i += 1) {
                    obj[cols[i]] = normalizeCell(row[i]);
                }
                return obj;
            });
        },
        execute: (sql) => {
            // This PRAGMA frees one page per step, and run() takes a single step here; exec() finishes it.
            if (/^PRAGMA incremental_vacuum\\b/i.test(sql)) {
                db.exec(sql);
                return 0;
            }
            return Number(db.prepare(sql).run().changes ?? 0);
        },
        close: () => db.close(),
    };
}

async function retryWhileBusy(busyTimeoutMs, attempt, isBusyResult = () => false) {
    let deadlineAtMs = null;
    for (let retry = 0; ; retry += 1) {
        const delayMs = BUSY_DELAYS_MS[Math.min(retry, BUSY_DELAYS_MS.length - 1)];
        const expired = () => Date.now() + delayMs > (deadlineAtMs ??= Date.now() + busyTimeoutMs);
        try {
            const result = attempt();
            if (!isBusyResult(result) || expired()) return result;
        } catch (error) {
            if (!isSqliteBusy(error) || expired()) throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
}

// This checkpoint reports a reader in its way as a row. SQLite's own wait would hold up every writer.
function isBusyTruncate(sql) {
    return (rows) => /^PRAGMA wal_checkpoint\\(TRUNCATE\\)/i.test(sql) && Number(Object.values(rows[0] ?? {})[0]) === 1;
}

let db = null;
try {
    db = openBinding(workerData.path);
    db.exec("PRAGMA busy_timeout=0;");
    db.exec("PRAGMA foreign_keys=ON;");
    parentPort.postMessage({ kind: "ready" });
} catch (error) {
    try { db?.close(); } catch {}
    parentPort.postMessage({
        kind: "initError",
        message: error instanceof Error ? error.message : String(error),
        code: readExtendedCode(error),
    });
    process.exit(0);
}

let queue = Promise.resolve();
let closed = false;

parentPort.on("message", (msg) => {
    queue = queue.then(async () => {
        try {
            if (msg.op === "close") {
                if (!closed) {
                    closed = true;
                    db.close();
                }
                parentPort.postMessage({ kind: "reply", id: msg.id, ok: true });
                return;
            }
            if (closed) {
                throw new Error("SQLite maintenance connection is closed");
            }
            if (msg.op === "query") {
                const rows = await retryWhileBusy(workerData.busyTimeoutMs, () => db.query(msg.sql), isBusyTruncate(msg.sql));
                parentPort.postMessage({ kind: "reply", id: msg.id, ok: true, rows });
                return;
            }
            if (msg.op === "execute") {
                const changes = await retryWhileBusy(workerData.busyTimeoutMs, () => db.execute(msg.sql));
                parentPort.postMessage({ kind: "reply", id: msg.id, ok: true, changes });
                return;
            }
            throw new Error("Unknown SQLite maintenance worker operation: " + String(msg.op));
        } catch (error) {
            parentPort.postMessage({
                kind: "reply",
                id: msg.id,
                ok: false,
                message: error instanceof Error ? error.message : String(error),
                code: readExtendedCode(error),
            });
        }
    });
});
`;

function createWorkerError(message: string, code?: number | null): Error {
    const error = new Error(message) as Error & { errcode?: number };
    if (typeof code === "number") {
        error.errcode = code;
    }
    return error;
}

/**
 * Dedicated worker-thread SQLite maintenance connection so synchronous WAL checkpoints
 * and incremental vacuum batches execute off the main HTTP/WebSocket request event loop.
 */
export async function createSqliteMaintenanceWorkerClient(
    options: SqliteMaintenanceWorkerOptions,
): Promise<SqliteMaintenanceClient> {
    const worker = new Worker(SQLITE_MAINTENANCE_WORKER_SCRIPT, {
        eval: true,
        workerData: {
            path: typeof process.versions.bun === "string" ? options.path : resolveNodeSqliteOpenPath(options.path),
            busyTimeoutMs: options.busyTimeoutMs,
        },
    });

    type PendingEntry = Readonly<{
        resolve: (reply: Extract<WorkerReplyMessage, { ok: true }>) => void;
        reject: (error: Error) => void;
    }>;

    const pending = new Map<number, PendingEntry>();
    let nextId = 1;
    let disconnected = false;
    let exited = false;
    let disconnectPromise: Promise<void> | null = null;

    const failAllPending = (error: Error): void => {
        if (pending.size === 0) return;
        const entries = Array.from(pending.values());
        pending.clear();
        if (!exited) {
            worker.unref();
        }
        for (const entry of entries) {
            entry.reject(error);
        }
    };

    await new Promise<void>((resolveReady, rejectReady) => {
        let settled = false;
        const finishReady = (err?: Error) => {
            if (settled) return;
            settled = true;
            if (err) {
                exited = true;
                disconnected = true;
                void worker.terminate().catch(() => {});
                rejectReady(err);
            } else {
                resolveReady();
            }
        };

        worker.on("message", (msg: WorkerMessage) => {
            if (msg.kind === "ready") {
                finishReady();
                return;
            }
            if (msg.kind === "initError") {
                finishReady(createWorkerError(msg.message, msg.code));
                return;
            }
            if (msg.kind === "reply") {
                const entry = pending.get(msg.id);
                if (!entry) return;
                pending.delete(msg.id);
                if (pending.size === 0 && !exited) {
                    worker.unref();
                }
                if (msg.ok) {
                    entry.resolve(msg);
                } else {
                    entry.reject(createWorkerError(msg.message, msg.code));
                }
            }
        });

        worker.on("error", (error: Error) => {
            disconnected = true;
            finishReady(error);
            failAllPending(error);
        });

        worker.on("exit", (code: number) => {
            exited = true;
            disconnected = true;
            const exitError = new Error(`SQLite maintenance worker exited with code ${code}`);
            finishReady(exitError);
            failAllPending(exitError);
        });
    });

    worker.unref();

    const send = (
        op: "query" | "execute" | "close",
        sql?: string,
    ): Promise<Extract<WorkerReplyMessage, { ok: true }>> => {
        if (op !== "close" && (disconnected || exited)) {
            return Promise.reject(new Error("SQLite maintenance client is disconnected"));
        }
        if (exited) {
            return Promise.resolve({ kind: "reply", id: 0, ok: true });
        }
        const id = nextId++;
        return new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject });
            if (pending.size === 1) {
                worker.ref();
            }
            try {
                worker.postMessage(sql === undefined ? { id, op } : { id, op, sql });
            } catch (error) {
                pending.delete(id);
                if (pending.size === 0 && !exited) {
                    worker.unref();
                }
                reject(error instanceof Error ? error : new Error(String(error)));
            }
        });
    };

    return {
        async $queryRawUnsafe(sql: string): Promise<readonly Record<string, unknown>[]> {
            const reply = await send("query", sql);
            return reply.rows ?? [];
        },
        async $executeRawUnsafe(sql: string): Promise<number> {
            const reply = await send("execute", sql);
            return reply.changes ?? 0;
        },
        $disconnect(): Promise<void> {
            if (disconnectPromise) return disconnectPromise;
            disconnected = true;
            disconnectPromise = (async () => {
                if (!exited) {
                    try {
                        await send("close");
                    } catch {
                        // Worker may have already exited while closing; terminate still cleans up.
                    }
                    try {
                        await worker.terminate();
                    } catch {
                        // Best-effort worker cleanup.
                    }
                    exited = true;
                }
            })();
            return disconnectPromise;
        },
    };
}
