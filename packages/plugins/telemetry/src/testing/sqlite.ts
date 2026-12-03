import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DaemonDatabase, DaemonDatabaseRow, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';

function deferred() {
    let resolve = () => {};
    const promise = new Promise<void>(settle => { resolve = settle; });
    return { promise, resolve };
}

/** The genuine persistent-database boundary, with an optional barrier on a real open write transaction. */
export function createCaptureSqliteFixture(path = ':memory:') {
    const sqlite = new DatabaseSync(path);
    const statements: string[] = [];
    const queryRows: number[] = [];
    let writeFailureCode: string | null = null;
    let commitBarrier: { entered: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
    const db: DaemonDatabase = {
        async query<T extends DaemonDatabaseRow>(statement: string, params: readonly DaemonDatabaseValue[] = []) {
            statements.push(statement);
            if (writeFailureCode !== null && /^INSERT\b/i.test(statement)) {
                throw Object.assign(new Error('SQLite fixture write refused'), { code: writeFailureCode });
            }
            const rows = sqlite.prepare(statement).all(...params);
            queryRows.push(rows.length);
            return rows as unknown as readonly T[];
        },
        async execute(statement, params = []) {
            statements.push(statement);
            if (writeFailureCode !== null) throw Object.assign(new Error('SQLite fixture write refused'), { code: writeFailureCode });
            const result = sqlite.prepare(statement).run(...params);
            return { changes: Number(result.changes), lastInsertRowId: result.lastInsertRowid };
        },
        async transaction(operation) {
            sqlite.exec('BEGIN');
            try {
                const result = await operation(db);
                const held = commitBarrier;
                if (held) {
                    commitBarrier = undefined;
                    held.entered.resolve();
                    await held.release.promise;
                }
                sqlite.exec('COMMIT');
                return result;
            } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
        },
    };
    return {
        db, statements, queryRows, close: () => sqlite.close(),
        failWrites(code: string | null) { writeFailureCode = code; },
        holdNextCommit() {
            const held = { entered: deferred(), release: deferred() };
            commitBarrier = held;
            return { entered: held.entered.promise, release: held.release.resolve };
        },
    };
}

export async function createCaptureSqliteWalFixture() {
    const directory = await mkdtemp(join(tmpdir(), 'telemetry-analytics-'));
    let fixture: ReturnType<typeof createCaptureSqliteFixture> | undefined;
    const dispose = async () => {
        try { fixture?.close(); }
        finally { await rm(directory, { recursive: true, force: true }); }
    };
    try {
        fixture = createCaptureSqliteFixture(join(directory, 'analytics.sqlite'));
        const [mode] = await fixture.db.query<{ journal_mode: string }>('PRAGMA journal_mode = WAL');
        if (mode?.journal_mode !== 'wal') throw new Error('SQLite analytics test requires WAL mode');
        return { ...fixture, dispose };
    } catch (error) {
        await dispose();
        throw error;
    }
}
