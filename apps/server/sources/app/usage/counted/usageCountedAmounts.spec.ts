import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { storageSql } from '@/storage/storageSql';
import { countedAmountSelections, readCountedAmount } from './usageCountedAmounts';

it('keeps regrouped pico sums exact beyond SQLite integer range and preserves unknown amounts', () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'sqlite');
    const database = new DatabaseSync(':memory:');
    try {
        const { sql, dialect, identifier } = storageSql();
        const storage = { sql, dialect, col: identifier };
        const column = 'reportedPicoUsd';
        const value = identifier(column);
        const first = sql.join(countedAmountSelections(storage, [column], 'facts', identifier, false));
        const second = sql.join(countedAmountSelections(storage, [column], 'regroup', identifier, true));
        const query = sql.sql`
            WITH facts(description, area, ${value}) AS (VALUES
                (1, 'positive', 9223372036854775807), (1, 'positive', 4),
                (2, 'positive', 5), (1, 'negative', -9223372036854775808), (2, 'negative', -7),
                (1, 'zero', -1), (2, 'zero', 1), (1, 'unknown', NULL), (2, 'unknown', NULL)
            ), grouped AS (SELECT area, ${first} FROM facts GROUP BY description, area)
            SELECT area, ${second} FROM grouped GROUP BY area`;
        const statement = database.prepare(query.sql);
        statement.setReadBigInts(true);
        const rows = statement.all();
        const amountByArea = new Map(rows.map(row => [row.area, readCountedAmount(storage, row, column)]));
        expect(amountByArea).toEqual(new Map([
            ['negative', -9223372036854775815n],
            ['positive', 9223372036854775816n],
            ['unknown', null],
            ['zero', 0n],
        ]));
    } finally {
        database.close();
        vi.unstubAllEnvs();
    }
});
