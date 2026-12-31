import type { Prisma } from '@prisma/client';
import { storageSql } from '@/storage/storageSql';

/** Both policy settings carriers use the same JSON leaf and exact Account IDs. */
export function reviewPolicyContainsAccountSql(document: Prisma.Sql, accountId: string): Prisma.Sql {
    const { dialect, sql } = storageSql();
    if (dialect === 'postgres') {
        return sql.sql`${document} @> ${JSON.stringify({ requiredReviewerAccountIds: [accountId] })}::jsonb`;
    }
    if (dialect === 'mysql') {
        return sql.sql`JSON_CONTAINS(${document}, ${JSON.stringify([accountId])}, '$.requiredReviewerAccountIds')`;
    }
    return sql.sql`EXISTS (SELECT 1 FROM json_each(${document}, '$.requiredReviewerAccountIds') policy_reviewer
        WHERE policy_reviewer.value = ${accountId})`;
}
