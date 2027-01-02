import { addUsageMoney, usageMoneyFromDecimalText, usageMoneyToNumber, withUsageMoney, type ExactUsageMoney } from '@happier-dev/protocol/usage/usageMoney';
import { sqliteUsageBreakdownFunction } from '@/storage/sqliteUsageBreakdown';
import type { CountedSelection } from './readCountedUsage';

type Sql = CountedSelection['sql']['empty'];

/** Aggregate only inside the monetary group. Expanding keys alongside facts would
 * multiply events, tokens and other money when a fact has several parts. */
export function countedBreakdown({ sql, dialect }: CountedSelection, value: Sql): Sql {
    if (dialect === 'sqlite') {
        return sql.sql`${sql.raw(sqliteUsageBreakdownFunction)}(json_group_array(${value}) FILTER (WHERE ${value} IS NOT NULL))`;
    }
    if (dialect === 'mysql') return sql.sql`JSON_ARRAYAGG(${value})`;
    return sql.sql`CASE WHEN COUNT(${value}) > 0 THEN (
        SELECT json_object_agg(part, amount)::text FROM (
            SELECT p.key AS part, SUM(p.value::numeric)::text AS amount
            FROM unnest(array_agg(${value}) FILTER (WHERE ${value} IS NOT NULL)) AS items(obj)
            CROSS JOIN LATERAL jsonb_each_text(NULLIF(items.obj::jsonb, 'null'::jsonb)) AS p
            GROUP BY p.key
        ) AS sums
    ) END`;
}

/** MySQL DECIMAL has a maximum scale of 30. Sum integer coefficients per
 * key and decimal exponent, then combine the exact limbs like the pico columns.
 * JSON arrays stay in SQL. Compact queries have one additional time grouping.
 * Keep the derived row materialized so JSON_TABLE sees a column, never an
 * aggregate expression substituted by the MySQL derived-table optimizer. */
export function mysqlBreakdown({ sql, col }: CountedSelection, statement: Sql, columns: readonly string[], compact: boolean): Sql {
    const path = sql.raw(compact ? "'$[*][*]'" : "'$[*]'");
    return sql.sql`SELECT /*+ NO_MERGE(r) */ ${sql.join(columns.map(name => sql.sql`r.${col(name)}`))},
        (SELECT CAST(JSON_ARRAYAGG(JSON_ARRAY(CONVERT(part USING utf8mb4), CAST(total AS CHAR), power10)) AS CHAR)
         FROM (
            SELECT CAST(partName AS BINARY) AS part,
                CAST(IF(INSTR(amount, 'e'), SUBSTRING_INDEX(amount, 'e', -1), '0') AS SIGNED)
                    - IF(INSTR(mantissa, '.'), CAST(LENGTH(SUBSTRING_INDEX(mantissa, '.', -1)) AS SIGNED), 0) AS power10,
                SUM(CAST(REPLACE(mantissa, '.', '') AS DECIMAL(65,0))) AS total
            FROM JSON_TABLE(r.costBreakdown, ${path} COLUMNS (obj JSON PATH '$')) AS items
            JOIN JSON_TABLE(JSON_KEYS(items.obj), '$[*]' COLUMNS (pos FOR ORDINALITY)) AS parts
            JOIN LATERAL (SELECT JSON_UNQUOTE(JSON_EXTRACT(JSON_KEYS(items.obj), CONCAT('$[', pos - 1, ']'))) AS partName) AS names_
            JOIN LATERAL (SELECT LOWER(JSON_UNQUOTE(JSON_EXTRACT(items.obj, CONCAT('$.', JSON_QUOTE(partName))))) AS amount) AS numbers_
            JOIN LATERAL (SELECT SUBSTRING_INDEX(amount, 'e', 1) AS mantissa) AS coefficients
            GROUP BY 1, 2
         ) AS sums) AS costBreakdown
        FROM (${statement}) AS r`;
}

export function readCountedBreakdown(text: string | null): Record<string, number> | null {
    if (!text) return null;
    const amounts = JSON.parse(text) as Record<string, string> | [string, string, number][];
    const totals = new Map<string, ExactUsageMoney>();
    if (Array.isArray(amounts)) {
        for (const [key, coefficient, power] of amounts) {
            const amount = usageMoneyFromDecimalText(coefficient + 'e' + power);
            const previous = totals.get(key);
            totals.set(key, previous ? addUsageMoney(previous, amount) : amount);
        }
    } else {
        for (const [key, amount] of Object.entries(amounts)) totals.set(key, usageMoneyFromDecimalText(amount));
    }
    return withUsageMoney(Object.fromEntries(Array.from(totals, ([key, amount]) => [key, usageMoneyToNumber(amount)])),
        Object.fromEntries(totals));
}
