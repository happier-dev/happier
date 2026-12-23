import type { Prisma } from "@prisma/client";

import type { DbProvider } from "@/storage/prisma";

/**
 * Build the portable Prisma prefix filter used by Account directory searches.
 *
 * PostgreSQL and PGlite need an explicit case-insensitive mode. SQLite's LIKE
 * already provides the required ASCII-insensitive prefix behavior, while the
 * MySQL connector rejects Prisma's PostgreSQL-only `mode` argument and uses its
 * configured case-insensitive collation.
 */
export function buildAccountTextPrefixFilter(query: string, provider: DbProvider) {
    return provider === "postgres" || provider === "pglite"
        ? { startsWith: query, mode: "insensitive" as const }
        : { startsWith: query };
}

/**
 * The one rule for finding a person by typed text: the start of the username, or
 * the start of any word of the display name (so a full name and a surname match).
 *
 * It decides only how text matches. Which Accounts a caller may find stays with
 * that caller's own scope, which it combines with this filter.
 */
export function buildAccountPersonSearchFilter(query: string, provider: DbProvider): Prisma.AccountWhereInput {
    const prefix = buildAccountTextPrefixFilter(query, provider);
    const { startsWith, ...options } = prefix;
    return {
        OR: [
            { username: prefix },
            { name: prefix },
            { name: { ...options, contains: ` ${startsWith}` } },
        ],
    };
}
