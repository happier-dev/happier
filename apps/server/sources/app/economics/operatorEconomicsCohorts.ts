import { SETTLED_POLAR_ORDER, SETTLED_REVENUECAT_PURCHASE } from '@/app/billing/revenueLedger';
import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';

import { dayBounds } from './operatorCosts';

type CohortCounts = { signupAccounts: number; convertedAccounts: number };
type SqlCount = bigint | number | string;
type CohortCountRow = { month: string; signupAccounts: SqlCount; convertedAccounts: SqlCount };

/** Read the signup denominator and the existence of a first payment in one indexed, set-wise read. */
export async function readCohortSignupsInTx(tx: Tx, firstMonth: string, toDay: string): Promise<Map<string, CohortCounts>> {
    const { sql, identifier: id, dialect } = storageSql();
    const bound = (day: string) => {
        const date = dayBounds(day).start;
        if (dialect === 'sqlite') return sql.sql`${date.getTime()}`;
        if (dialect === 'mysql') return sql.sql`${date}`;
        return sql.sql`CAST(${date.toISOString()} AS TIMESTAMP)`;
    };
    const created = id('createdAt');
    const startDay = firstMonth + '-01';
    const end = bound(toDay);
    const matchAccounts = (start: ReturnType<typeof bound>, stop: ReturnType<typeof bound>) => sql.sql`
        SELECT ${id('id')}, ${created} FROM ${id('Account')} WHERE ${created} >= ${start} AND ${created} < ${stop}
    `;
    const numericOrNativeAccounts = matchAccounts(bound(startDay), end);
    // SQLite's migrated DEFAULT CURRENT_TIMESTAMP can also leave ISO day-prefixed strings.
    // The two ranges preserve the signup date index for each representation.
    const accounts = dialect === 'sqlite' ? sql.sql`
        ${numericOrNativeAccounts} UNION ALL ${matchAccounts(sql.sql`${startDay}`, sql.sql`${toDay}`)}
    ` : numericOrNativeAccounts;
    const month = dialect === 'sqlite' ? sql.sql`CASE WHEN typeof(${created}) = 'text' THEN substr(${created}, 1, 7)
        ELSE strftime('%Y-%m', ${created} / 1000, 'unixepoch') END`
        : dialect === 'mysql' ? sql.sql`DATE_FORMAT(${created}, '%Y-%m')`
            : sql.sql`TO_CHAR(${created}, 'YYYY-MM')`;
    const rows = await tx.$queryRaw<CohortCountRow[]>(sql.sql`
        SELECT ${month} AS ${id('month')}, COUNT(*) AS ${id('signupAccounts')},
            SUM(CASE WHEN EXISTS (
                SELECT 1 FROM ${id('BillingRevenueEntry')} AS payment
                WHERE payment.${id('accountId')} = a.${id('id')}
                  AND payment.${id('occurredAt')} < ${end}
                  AND payment.${id('grossCents')} > 0
                  AND ((payment.${id('provider')} = 'polar' AND payment.${id('kind')} = ${SETTLED_POLAR_ORDER})
                    OR (payment.${id('provider')} = 'revenuecat' AND payment.${id('kind')} = ${SETTLED_REVENUECAT_PURCHASE}))
            ) THEN 1 ELSE 0 END) AS ${id('convertedAccounts')}
        FROM (${accounts}) AS a
        GROUP BY ${month}
    `);
    return new Map(rows.map(row => [row.month, {
        signupAccounts: Number(row.signupAccounts),
        convertedAccounts: Number(row.convertedAccounts),
    }]));
}
