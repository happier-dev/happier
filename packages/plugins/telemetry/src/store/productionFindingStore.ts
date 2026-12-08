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
        async hasDatabaseFinding(worktree: string, findingId: string): Promise<boolean> {
            const rows = await db.query(`SELECT 1 FROM captureDatabaseFindings WHERE worktree = ? AND findingId = ?`,
                [worktree, findingId]);
            return rows.length > 0;
        },
        async retainDatabaseFinding(worktree: string, findingId: string, at: number) {
            await db.execute(`INSERT INTO captureDatabaseFindings(worktree,findingId,at) VALUES(?,?,?)
                ON CONFLICT(worktree,findingId) DO UPDATE SET at = excluded.at
                WHERE excluded.at > captureDatabaseFindings.at`, [worktree, findingId, at]);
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
