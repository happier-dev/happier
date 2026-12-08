import {
    PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits, type DaemonDatabase, type DaemonDatabaseMigration, type DaemonDatabaseRow,
    type DaemonDatabaseValue,
} from '@happier-dev/plugin-sdk/storage';
import type { PluginEventObservationV1 } from '@happier-dev/plugin-sdk/events';
import { captureUpsert, writeCaptureRows } from './writeRows.js';

export const productionFindingRetention = { table: 'captureFindingRepresentatives', timeColumn: 'at', changeKeyColumn: 'worktree' } as const;
const retainProductionFinding = captureUpsert(productionFindingRetention.table, ['worktree', 'occurrenceId', 'at', 'body'],
    'ON CONFLICT(worktree,occurrenceId) DO NOTHING');

export const productionFindingMigration: DaemonDatabaseMigration = {
    version: 10,
    id: 'production-finding-representatives',
    async up(tx) {
        await tx.execute(`CREATE TABLE captureFindingRepresentatives (
            worktree TEXT NOT NULL, occurrenceId TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL, published INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY(worktree, occurrenceId))`);
        await tx.execute('CREATE INDEX captureFindingRepresentativePending ON captureFindingRepresentatives(worktree, published, at, occurrenceId)');
    },
};

export const databaseFindingRetention = { table: 'captureDatabaseFindings', timeColumn: 'at', changeKeyColumn: 'worktree' } as const;
const retainDatabaseFindingUpsert = captureUpsert(databaseFindingRetention.table, ['worktree', 'findingId', 'at'],
    'ON CONFLICT(worktree,findingId) DO UPDATE SET at = excluded.at WHERE excluded.at > captureDatabaseFindings.at');
const existingDatabaseFindingsSql = `SELECT findingId FROM captureDatabaseFindings WHERE worktree = ? AND findingId IN (SELECT value FROM json_each(?))`;

export const databaseFindingMigration: DaemonDatabaseMigration = {
    version: 12,
    id: 'database-finding-occurrences',
    async up(tx) {
        await tx.execute(`CREATE TABLE captureDatabaseFindingOccurrences (
            worktree TEXT NOT NULL, findingId TEXT NOT NULL, traceId TEXT NOT NULL, at INTEGER NOT NULL,
            PRIMARY KEY(worktree, findingId, traceId))`);
        await tx.execute('CREATE INDEX captureDatabaseFindingOccurrenceTime ON captureDatabaseFindingOccurrences(at)');
    },
};

export const compactDatabaseFindingsMigration: DaemonDatabaseMigration = {
    version: 14,
    id: 'compact-database-findings',
    async up(tx) {
        await tx.execute(`CREATE TABLE captureDatabaseFindings (
            worktree TEXT NOT NULL, findingId TEXT NOT NULL, at INTEGER NOT NULL,
            PRIMARY KEY(worktree, findingId))`);
        let cursor: { worktree: string; findingId: string } | undefined;
        for (;;) {
            const result = await tx.execute(`INSERT INTO captureDatabaseFindings(worktree,findingId,at)
                SELECT worktree,findingId,MAX(at) FROM captureDatabaseFindingOccurrences
                ${cursor ? 'WHERE (worktree,findingId) > (?,?)' : ''}
                GROUP BY worktree,findingId ORDER BY worktree,findingId LIMIT ?`,
                cursor ? [cursor.worktree, cursor.findingId, limits.maximumAffectedRows] : [limits.maximumAffectedRows]);
            if (result.changes < limits.maximumAffectedRows) break;
            [cursor] = await tx.query<{ worktree: string; findingId: string }>(
                'SELECT worktree,findingId FROM captureDatabaseFindings ORDER BY worktree DESC,findingId DESC LIMIT 1');
        }
        await tx.execute('DROP TABLE captureDatabaseFindingOccurrences');
        await tx.execute('CREATE INDEX captureDatabaseFindingTime ON captureDatabaseFindings(at)');
    },
};

export function createProductionFindingStore(
    db: DaemonDatabase,
    queryPage: <T extends DaemonDatabaseRow>(sql: string, params: readonly DaemonDatabaseValue[], requested: number)
        => Promise<{ rows: readonly T[]; pageSize: number }>,
) {
    return {
        async existingDatabaseFindings(worktree: string, findingIds: readonly string[]): Promise<ReadonlySet<string>> {
            const unique = [...new Set(findingIds)];
            if (unique.length === 0) return new Set();
            const found = new Set<string>();
            const budget = limits.maximumInputBytes - Buffer.byteLength(existingDatabaseFindingsSql) - Buffer.byteLength(worktree) - 16;
            let chunk: string[] = [];
            let bytes = 2;
            const flush = async () => {
                if (chunk.length === 0) return;
                const rows = await db.query<{ findingId: string }>(existingDatabaseFindingsSql, [worktree, JSON.stringify(chunk)]);
                for (const row of rows) found.add(String(row.findingId));
                chunk = [];
                bytes = 2;
            };
            for (const id of unique) {
                const entryBytes = Buffer.byteLength(JSON.stringify(id)) + (chunk.length > 0 ? 1 : 0);
                if (chunk.length > 0 && (chunk.length >= limits.maximumResultRows || bytes + entryBytes > budget)) {
                    await flush();
                }
                chunk.push(id);
                bytes += entryBytes;
            }
            await flush();
            return found;
        },
        async retainDatabaseFindings(worktree: string, findings: readonly Readonly<{ findingId: string; at: number }>[]) {
            if (findings.length === 0) return;
            const maxAtById = new Map<string, number>();
            for (const { findingId, at } of findings) {
                const previous = maxAtById.get(findingId);
                if (previous === undefined || at > previous) maxAtById.set(findingId, at);
            }
            await db.transaction(async tx => {
                function* rows() {
                    for (const [findingId, at] of maxAtById) {
                        yield [worktree, findingId, at];
                    }
                }
                await writeCaptureRows(tx, retainDatabaseFindingUpsert, rows());
            });
        },
        async retainProductionFindings(worktree: string, observations: readonly PluginEventObservationV1[]) {
            if (observations.length === 0) return;
            await db.transaction(async tx => {
                function* rows() {
                    for (const observation of observations) {
                        yield [worktree, observation.occurrenceId, observation.occurredAt, JSON.stringify(observation)];
                    }
                }
                await writeCaptureRows(tx, retainProductionFinding, rows());
            });
        },
        async pendingProductionFindings(worktree: string): Promise<readonly PluginEventObservationV1[]> {
            const { rows } = await queryPage<{ body: string }>(`SELECT body FROM captureFindingRepresentatives
                WHERE worktree = ? AND published = 0 ORDER BY at, occurrenceId LIMIT ?`, [worktree],
                Math.min(limits.maximumResultRows, limits.maximumAffectedRows));
            return rows.map(row => JSON.parse(row.body));
        },
        async settleProductionFindings(worktree: string, observationIds: readonly string[]) {
            await db.execute(`UPDATE captureFindingRepresentatives SET published = 1
                WHERE worktree = ? AND occurrenceId IN (SELECT value FROM json_each(?))`,
                [worktree, JSON.stringify(observationIds)]);
        },
    };
}
