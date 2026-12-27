import { createHash } from 'node:crypto';
import { SESSION_METADATA_LAYOUT_VERSION_V1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { z } from 'zod/mini';
import {
    computeSessionLeavesAt,
    decodeV2SessionListCursorV1,
    encodeV2SessionListCursorV1,
    V2SessionRecordSchema,
} from '@happier-dev/protocol';
import { SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1, SESSION_RETENTION_SUMMARY_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isApiTokenGrantTargetMemberV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SESSION_RETENTION_SUMMARY_PATH_V1 } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';
import {
    SESSION_RETENTION_LEAVING_KEEP_PATH_V1,
    SessionLeavingCompactRowV1Schema,
    SessionLeavingKeepInputV1Schema,
    SessionLeavingKeepRefusalV1Schema,
    SessionLeavingKeepResultV1Schema,
} from '@happier-dev/protocol/retention/sessionLeavingV1';
import { SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1 } from '@happier-dev/protocol/sessions/organization/batch';
import { SESSION_MANAGED_TARGET_BUSY_CODE } from '@happier-dev/protocol/spawnSession';

import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { accountLeavingSessionWhere, latestActivityMs, readAccountLeavingNoticeInTx } from '@/app/retention/sessionRetentionNoticeProjection';
import { readSessionMetadataOwnerAccountMode } from '@/app/session/metadata/sessionMetadataRecipientProjection';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { storageSql, storedDateTimestamp } from '@/storage/storageSql';
import { retentionSessionStorageWhere } from '@/app/retention/retentionEligibleSessionWhere';
import { RETENTION_DAY_MS } from '@/app/retention/retentionNotice';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { db } from '@/storage/db';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { keepLeavingSession } from '@/app/session/retention/keepLeavingSession';
import {
    recordDeliveredSessionRetentionNotice,
} from '@/app/retention/sessionRetentionNoticeDelivery';

import type { Fastify } from '../../types';
import { createV2SessionOwnerRowSelect, mapV2SessionOwnerRow, readSessionResponsibilitySupporterDecision } from '@/app/session/listing/rows';

const SUMMARY_WINDOW_DAYS = 90;
const RULE_SCHEMA = z.object({
    retentionDays: z.int().check(z.positive()),
    noticeDays: z.int().check(z.positive()),
    floorAt: z.int(),
});
const ERROR_SCHEMA = z.object({ error: z.string() });
const PAGE_QUERY = z.optional(z.object({
    cursor: z.optional(z.string()),
    limit: z._default(z.coerce.number().check(z.int(), z.minimum(1), z.maximum(200)), 50),
    projection: z.optional(z.enum(["full", "ids"])),
}));

const SQLITE_HASH_P1 = 2_147_483_647n;
const SQLITE_HASH_P2 = 2_147_483_629n;
const SQLITE_HASH_PREFIX_LEN = 32;
const SQLITE_HASH_SUFFIX_LEN = 16;
const SQLITE_HASH_POSITIONS: readonly number[] = [
    ...Array.from({ length: SQLITE_HASH_PREFIX_LEN }, (_, index) => index + 1),
    ...Array.from({ length: SQLITE_HASH_SUFFIX_LEN }, (_, index) => -(index + 1)),
];

function buildSqlitePositionWeights(base: number, mod: number): readonly number[] {
    const weights: number[] = [];
    let current = base % mod;
    for (let index = 0; index < SQLITE_HASH_POSITIONS.length; index++) {
        weights.push(current);
        current = (current * base) % mod;
    }
    return weights;
}

const SQLITE_W1 = buildSqlitePositionWeights(131, 1_000_003);
const SQLITE_W2 = buildSqlitePositionWeights(257, 999_983);
const SQLITE_CHAR_SUM_1_SQL = SQLITE_HASH_POSITIONS
    .map((pos, index) => `COALESCE(UNICODE(SUBSTR(s."id", ${pos}, 1)), 0) * ${SQLITE_W1[index]!}`)
    .join(' + ');
const SQLITE_CHAR_SUM_2_SQL = SQLITE_HASH_POSITIONS
    .map((pos, index) => `COALESCE(UNICODE(SUBSTR(s."id", ${pos}, 1)), 0) * ${SQLITE_W2[index]!}`)
    .join(' + ');

type AccountLeavingNotice = NonNullable<Awaited<ReturnType<typeof readAccountLeavingNoticeInTx>>>;

interface LeavingSummaryRow {
    readonly id: string;
    readonly updatedAt: Date;
    readonly lastActiveAt: Date;
}

interface LeavingBatchSummary {
    readonly count: number;
    readonly newestLeavesAt: number | null;
    readonly batchId: string | null;
}

interface SqliteLeavingAggregateRow {
    count: bigint | number | string;
    maxUpdatedAt: Date | bigint | number | string | null;
    maxLastActiveAt: Date | bigint | number | string | null;
    h1: bigint | number | string | null;
    h2: bigint | number | string | null;
    h3: bigint | number | string | null;
    h4: bigint | number | string | null;
}

interface Md5XorLeavingAggregateRow {
    count: bigint | number | string;
    maxUpdatedAt: Date | bigint | number | string | null;
    maxLastActiveAt: Date | bigint | number | string | null;
    h1: bigint | number | string | null;
    h2: bigint | number | string | null;
    h3: bigint | number | string | null;
}

function positiveMod(value: bigint, modulus: bigint): bigint {
    return ((value % modulus) + modulus) % modulus;
}

function computeSqliteCohortDigest(rows: readonly LeavingSummaryRow[]): readonly [bigint, bigint, bigint, bigint] {
    let h1 = 0n;
    let h2 = 0n;
    let h3 = 0n;
    let h4 = 0n;
    for (const row of rows) {
        const codePoints = Array.from(row.id, (ch) => ch.codePointAt(0)!);
        const len = BigInt(codePoints.length);
        const u = BigInt(row.updatedAt.getTime());
        const a = BigInt(row.lastActiveAt.getTime());

        let sum1 = len * 1_000_033n
            + positiveMod(u, SQLITE_HASH_P1) * 3n
            + positiveMod(u / SQLITE_HASH_P1, SQLITE_HASH_P1) * 7n
            + positiveMod(a, SQLITE_HASH_P1) * 11n
            + positiveMod(a / SQLITE_HASH_P1, SQLITE_HASH_P1) * 13n;
        let sum2 = len * 1_000_037n
            + positiveMod(u, SQLITE_HASH_P2) * 5n
            + positiveMod(u / SQLITE_HASH_P2, SQLITE_HASH_P2) * 17n
            + positiveMod(a, SQLITE_HASH_P2) * 19n
            + positiveMod(a / SQLITE_HASH_P2, SQLITE_HASH_P2) * 23n;

        for (let index = 0; index < SQLITE_HASH_POSITIONS.length; index++) {
            const pos = SQLITE_HASH_POSITIONS[index]!;
            const cp = pos > 0
                ? (codePoints[pos - 1] ?? 0)
                : (codePoints[codePoints.length + pos] ?? 0);
            if (cp !== 0) {
                const cpBig = BigInt(cp);
                sum1 += cpBig * BigInt(SQLITE_W1[index]!);
                sum2 += cpBig * BigInt(SQLITE_W2[index]!);
            }
        }

        const r1 = sum1 % SQLITE_HASH_P1;
        const r2 = sum2 % SQLITE_HASH_P2;
        h1 += r1;
        h2 += r2;
        h3 += (r1 * r1 + r2) % SQLITE_HASH_P1;
        h4 += (r2 * r2 + r1) % SQLITE_HASH_P2;
    }
    return [h1, h2, h3, h4];
}

function computeMd5XorCohortDigest(rows: readonly LeavingSummaryRow[]): readonly [bigint, bigint, bigint] {
    let h1 = 0n;
    let h2 = 0n;
    let h3 = 0n;
    for (const row of rows) {
        const digest = createHash('md5')
            .update(`${row.id}:${row.updatedAt.getTime()}:${row.lastActiveAt.getTime()}`)
            .digest();
        const p1 = (BigInt(digest[0]!) << 48n)
            | (BigInt(digest[1]!) << 40n)
            | (BigInt(digest[2]!) << 32n)
            | (BigInt(digest[3]!) << 24n)
            | (BigInt(digest[4]!) << 16n)
            | (BigInt(digest[5]!) << 8n)
            | BigInt(digest[6]!);
        const p2 = (BigInt(digest[7]!) << 48n)
            | (BigInt(digest[8]!) << 40n)
            | (BigInt(digest[9]!) << 32n)
            | (BigInt(digest[10]!) << 24n)
            | (BigInt(digest[11]!) << 16n)
            | (BigInt(digest[12]!) << 8n)
            | BigInt(digest[13]!);
        const p3 = (BigInt(digest[14]!) << 8n) | BigInt(digest[15]!);
        h1 ^= p1;
        h2 ^= p2;
        h3 ^= p3;
    }
    return [h1, h2, h3];
}

function buildLeavingBatchId(
    rule: AccountLeavingNotice['rule'],
    count: number,
    newestLeavesAt: number,
    digestParts: readonly bigint[],
): string {
    const hash = createHash('sha256');
    hash.update(JSON.stringify([
        'v2',
        count,
        rule.retentionDays,
        rule.noticeDays,
        newestLeavesAt,
        ...digestParts.map((part) => part.toString()),
    ]));
    return hash.digest('base64url');
}

function summarizeLeavingCohortRows(
    rows: readonly LeavingSummaryRow[],
    rule: AccountLeavingNotice['rule'],
): LeavingBatchSummary {
    if (rows.length === 0) return { count: 0, newestLeavesAt: null, batchId: null };
    let latest = -Infinity;
    for (const row of rows) {
        latest = Math.max(latest, latestActivityMs(row.updatedAt, row.lastActiveAt));
    }
    const newestLeavesAt = computeSessionLeavesAt(latest, rule);
    const { dialect } = storageSql();
    const digestParts = dialect === 'sqlite'
        ? computeSqliteCohortDigest(rows)
        : computeMd5XorCohortDigest(rows);
    return {
        count: rows.length,
        newestLeavesAt,
        batchId: buildLeavingBatchId(rule, rows.length, newestLeavesAt, digestParts),
    };
}

function resolveLeavingWhereCutoff(
    where: ReturnType<typeof accountLeavingSessionWhere>,
    admission: AccountLeavingNotice,
    now: Date,
): Date {
    const updatedAt = where.updatedAt;
    if (updatedAt && typeof updatedAt === 'object' && 'lt' in updatedAt && updatedAt.lt instanceof Date) {
        return updatedAt.lt;
    }
    return new Date(now.getTime() + (admission.rule.noticeDays - admission.rule.retentionDays) * RETENTION_DAY_MS + 1);
}

async function readLeavingBatchSummaryInTx(
    tx: Tx,
    where: ReturnType<typeof accountLeavingSessionWhere>,
    admission: AccountLeavingNotice,
    userId: string,
    now: Date,
): Promise<LeavingBatchSummary> {
    const { sql, identifier: id, mysql, dialect } = storageSql();
    const cutoff = resolveLeavingWhereCutoff(where, admission, now);
    const cutoffParam = dialect === 'sqlite' ? cutoff.getTime() : cutoff;
    const storageFilter = admission.notice.mode === 'remove_cloud_copy'
        ? sql.sql`
            AND s.${id('cloudCopyLeftAt')} IS NULL
            AND s.${id('currentStorageState')} IN ('hosted', 'snapshot_complete')
            AND NOT (${mysql
                ? sql.sql`CAST(SUBSTR(s.${id('tag')}, 1, 10) AS BINARY) = CAST('direct:v1:' AS BINARY)`
                : sql.sql`SUBSTR(s.${id('tag')}, 1, 10) = 'direct:v1:'`} AND s.${id('seq')} = 0)
        `
        : sql.empty;
    const whereClause = sql.sql`
        s.${id('accountId')} = ${userId}
        AND s.${id('active')} = FALSE
        AND s.${id('updatedAt')} < ${cutoffParam}
        AND s.${id('lastActiveAt')} < ${cutoffParam}
        AND NOT EXISTS (
            SELECT 1 FROM ${id('SessionPin')} p WHERE p.${id('sessionId')} = s.${id('id')}
        )
        ${storageFilter}
    `;

    if (dialect === 'sqlite') {
        const [row] = await tx.$queryRaw<SqliteLeavingAggregateRow[]>(sql.sql`
            SELECT
                COUNT(*) AS ${id('count')},
                MAX(cohort.${id('updatedAt')}) AS ${id('maxUpdatedAt')},
                MAX(cohort.${id('lastActiveAt')}) AS ${id('maxLastActiveAt')},
                SUM(cohort.${id('r1')}) AS ${id('h1')},
                SUM(cohort.${id('r2')}) AS ${id('h2')},
                SUM((cohort.${id('r1')} * cohort.${id('r1')} + cohort.${id('r2')}) % 2147483647) AS ${id('h3')},
                SUM((cohort.${id('r2')} * cohort.${id('r2')} + cohort.${id('r1')}) % 2147483629) AS ${id('h4')}
            FROM (
                SELECT
                    s.${id('updatedAt')} AS ${id('updatedAt')},
                    s.${id('lastActiveAt')} AS ${id('lastActiveAt')},
                    (
                        LENGTH(s.${id('id')}) * 1000033
                        + (((s.${id('updatedAt')} % 2147483647) + 2147483647) % 2147483647) * 3
                        + ((((s.${id('updatedAt')} / 2147483647) % 2147483647) + 2147483647) % 2147483647) * 7
                        + (((s.${id('lastActiveAt')} % 2147483647) + 2147483647) % 2147483647) * 11
                        + ((((s.${id('lastActiveAt')} / 2147483647) % 2147483647) + 2147483647) % 2147483647) * 13
                        + ${sql.raw(SQLITE_CHAR_SUM_1_SQL)}
                    ) % 2147483647 AS ${id('r1')},
                    (
                        LENGTH(s.${id('id')}) * 1000037
                        + (((s.${id('updatedAt')} % 2147483629) + 2147483629) % 2147483629) * 5
                        + ((((s.${id('updatedAt')} / 2147483629) % 2147483629) + 2147483629) % 2147483629) * 17
                        + (((s.${id('lastActiveAt')} % 2147483629) + 2147483629) % 2147483629) * 19
                        + ((((s.${id('lastActiveAt')} / 2147483629) % 2147483629) + 2147483629) % 2147483629) * 23
                        + ${sql.raw(SQLITE_CHAR_SUM_2_SQL)}
                    ) % 2147483629 AS ${id('r2')}
                FROM ${id('Session')} s
                WHERE ${whereClause}
            ) cohort
        `);
        const count = row ? Number(row.count) : 0;
        if (count === 0 || !row || row.maxUpdatedAt === null || row.maxLastActiveAt === null) {
            return { count: 0, newestLeavesAt: null, batchId: null };
        }
        const latest = Math.max(
            storedDateTimestamp(row.maxUpdatedAt),
            storedDateTimestamp(row.maxLastActiveAt),
        );
        const newestLeavesAt = computeSessionLeavesAt(latest, admission.rule);
        return {
            count,
            newestLeavesAt,
            batchId: buildLeavingBatchId(admission.rule, count, newestLeavesAt, [
                BigInt(row.h1 ?? 0),
                BigInt(row.h2 ?? 0),
                BigInt(row.h3 ?? 0),
                BigInt(row.h4 ?? 0),
            ]),
        };
    }

    const [row] = dialect === 'postgres'
        ? await tx.$queryRaw<Md5XorLeavingAggregateRow[]>(sql.sql`
            SELECT
                COUNT(*) AS ${id('count')},
                MAX(cohort.${id('updatedAt')}) AS ${id('maxUpdatedAt')},
                MAX(cohort.${id('lastActiveAt')}) AS ${id('maxLastActiveAt')},
                BIT_XOR(
                    (get_byte(cohort.${id('digest')}, 0)::bigint << 48)
                    | (get_byte(cohort.${id('digest')}, 1)::bigint << 40)
                    | (get_byte(cohort.${id('digest')}, 2)::bigint << 32)
                    | (get_byte(cohort.${id('digest')}, 3)::bigint << 24)
                    | (get_byte(cohort.${id('digest')}, 4)::bigint << 16)
                    | (get_byte(cohort.${id('digest')}, 5)::bigint << 8)
                    | get_byte(cohort.${id('digest')}, 6)::bigint
                ) AS ${id('h1')},
                BIT_XOR(
                    (get_byte(cohort.${id('digest')}, 7)::bigint << 48)
                    | (get_byte(cohort.${id('digest')}, 8)::bigint << 40)
                    | (get_byte(cohort.${id('digest')}, 9)::bigint << 32)
                    | (get_byte(cohort.${id('digest')}, 10)::bigint << 24)
                    | (get_byte(cohort.${id('digest')}, 11)::bigint << 16)
                    | (get_byte(cohort.${id('digest')}, 12)::bigint << 8)
                    | get_byte(cohort.${id('digest')}, 13)::bigint
                ) AS ${id('h2')},
                BIT_XOR(
                    (get_byte(cohort.${id('digest')}, 14)::bigint << 8)
                    | get_byte(cohort.${id('digest')}, 15)::bigint
                ) AS ${id('h3')}
            FROM (
                SELECT
                    s.${id('updatedAt')} AS ${id('updatedAt')},
                    s.${id('lastActiveAt')} AS ${id('lastActiveAt')},
                    decode(
                        md5(
                            s.${id('id')}
                            || ':' || CAST(ROUND(EXTRACT(EPOCH FROM s.${id('updatedAt')}) * 1000) AS BIGINT)::text
                            || ':' || CAST(ROUND(EXTRACT(EPOCH FROM s.${id('lastActiveAt')}) * 1000) AS BIGINT)::text
                        ),
                        'hex'
                    ) AS ${id('digest')}
                FROM ${id('Session')} s
                WHERE ${whereClause}
            ) cohort
        `)
        : await tx.$queryRaw<Md5XorLeavingAggregateRow[]>(sql.sql`
            SELECT
                COUNT(*) AS ${id('count')},
                MAX(cohort.${id('updatedAt')}) AS ${id('maxUpdatedAt')},
                MAX(cohort.${id('lastActiveAt')}) AS ${id('maxLastActiveAt')},
                BIT_XOR(CAST(CONV(SUBSTR(cohort.${id('digest')}, 1, 14), 16, 10) AS UNSIGNED)) AS ${id('h1')},
                BIT_XOR(CAST(CONV(SUBSTR(cohort.${id('digest')}, 15, 14), 16, 10) AS UNSIGNED)) AS ${id('h2')},
                BIT_XOR(CAST(CONV(SUBSTR(cohort.${id('digest')}, 29, 4), 16, 10) AS UNSIGNED)) AS ${id('h3')}
            FROM (
                SELECT
                    s.${id('updatedAt')} AS ${id('updatedAt')},
                    s.${id('lastActiveAt')} AS ${id('lastActiveAt')},
                    MD5(
                        CONCAT(
                            s.${id('id')},
                            ':',
                            (TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', s.${id('updatedAt')}) DIV 1000),
                            ':',
                            (TIMESTAMPDIFF(MICROSECOND, '1970-01-01 00:00:00', s.${id('lastActiveAt')}) DIV 1000)
                        )
                    ) AS ${id('digest')}
                FROM ${id('Session')} s
                WHERE ${whereClause}
            ) cohort
        `);
    const count = row ? Number(row.count) : 0;
    if (count === 0 || !row || row.maxUpdatedAt === null || row.maxLastActiveAt === null) {
        return { count: 0, newestLeavesAt: null, batchId: null };
    }
    const latest = Math.max(
        storedDateTimestamp(row.maxUpdatedAt),
        storedDateTimestamp(row.maxLastActiveAt),
    );
    const newestLeavesAt = computeSessionLeavesAt(latest, admission.rule);
    return {
        count,
        newestLeavesAt,
        batchId: buildLeavingBatchId(admission.rule, count, newestLeavesAt, [
            BigInt(row.h1 ?? 0),
            BigInt(row.h2 ?? 0),
            BigInt(row.h3 ?? 0),
        ]),
    };
}

export function registerSessionLeavingRoutes(app: Fastify) {
    app.get('/v2/sessions/leaving', {
        preHandler: app.authenticate,
        config: { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'sessions.list') },
        schema: {
            querystring: PAGE_QUERY,
            response: {
                200: z.object({
                    rule: RULE_SCHEMA,
                    count: z.int(),
                    newestLeavesAt: z.nullable(z.int()),
                    batchId: z.nullable(z.string()),
                    sessions: z.union([
                        z.array(z.intersection(V2SessionRecordSchema, z.object({ leavesAt: z.int() }))),
                        z.array(SessionLeavingCompactRowV1Schema),
                    ]),
                    nextCursor: z.nullable(z.string()),
                }),
                400: ERROR_SCHEMA,
                404: ERROR_SCHEMA,
            },
        },
    }, async (request, reply) => {
        const now = new Date();
        const userId = request.userId;
        const env = await readRequestHomeEnv(request);
        const notice = await inReadSnapshot(tx => readAccountLeavingNoticeInTx(tx, userId, now, env));
        if (!notice) return reply.code(404).send({ error: 'Retention notice unavailable' });
        const { rule, notice: identity, recorded } = notice;
        // The first notice a person was shown for this policy starts the Account window; later pages reuse that receipt.
        // Without a due Session, only the announcement of a coming removal of cloud copies shows one.
        const recordDelivery = (count: number) => {
            const announced = identity.mode === 'remove_cloud_copy' && now.getTime() < identity.startsAt;
            if (recorded || (count === 0 && !announced)) return;
            reply.raw.once('finish', () => {
                if (reply.raw.statusCode !== 200) return;
                void recordDeliveredSessionRetentionNotice(identity, userId, now)
                    .catch(() => request.log.warn('Session retention notice delivery could not be recorded'));
            });
        };

        const { limit = 50, cursor, projection } = request.query ?? {};
        const afterId = cursor ? decodeV2SessionListCursorV1(cursor) : null;
        if (cursor && !afterId) return reply.code(400).send({ error: 'Invalid cursor format' });

        const where = accountLeavingSessionWhere(notice, userId, now);
        const pageWhere = { ...where, ...(afterId ? { id: { gt: afterId } } : {}) };
        if (projection === "ids") {
            const { summary, rows } = await inReadSnapshot(async (tx) => {
                const rows = await tx.session.findMany({
                    where: pageWhere,
                    select: { id: true, updatedAt: true, lastActiveAt: true, archivedAt: true },
                    orderBy: { id: 'asc' },
                    take: limit + 1,
                });
                const summary = !afterId && rows.length <= limit
                    ? summarizeLeavingCohortRows(rows, rule)
                    : await readLeavingBatchSummaryInTx(tx, where, notice, userId, now);
                return { summary, rows };
            });
            const page = rows.slice(0, limit);
            recordDelivery(summary.count);
            return reply.send({
                rule,
                ...summary,
                sessions: page.map(row => ({
                    id: row.id,
                    leavesAt: computeSessionLeavesAt(latestActivityMs(row.updatedAt, row.lastActiveAt), rule),
                    archivedAt: row.archivedAt?.getTime() ?? null,
                })),
                nextCursor: rows.length > limit ? encodeV2SessionListCursorV1(page[page.length - 1]!.id) : null,
            });
        }
        const { summary, rows, supporterEnabled, ownerAccountMode } = await inReadSnapshot(async (tx) => {
            const rows = await tx.session.findMany({
                where: pageWhere,
                select: withSessionContentSelect(createV2SessionOwnerRowSelect(userId)),
                orderBy: { id: 'asc' },
                take: limit + 1,
            }).then(decodeSessionStoredContent);
            const summary = !afterId && rows.length <= limit
                ? summarizeLeavingCohortRows(rows, rule)
                : await readLeavingBatchSummaryInTx(tx, where, notice, userId, now);
            const supporterEnabled = await readSessionResponsibilitySupporterDecision(rows, { tx });
            const ownerAccountMode = rows.some(row => row.metadataLayoutVersion === SESSION_METADATA_LAYOUT_VERSION_V1)
                ? await readSessionMetadataOwnerAccountMode(tx, userId) : undefined;
            return { summary, rows, supporterEnabled, ownerAccountMode };
        });
        const page = rows.slice(0, limit);
        recordDelivery(summary.count);
        return reply.send({
            rule,
            ...summary,
            sessions: page.map(row => ({
                ...mapV2SessionOwnerRow(row, { supporterEnabled, ownerAccountMode }),
                leavesAt: computeSessionLeavesAt(latestActivityMs(row.updatedAt, row.lastActiveAt), rule),
            })),
            nextCursor: rows.length > limit ? encodeV2SessionListCursorV1(page[page.length - 1]!.id) : null,
        });
    });

    app.post(SESSION_RETENTION_LEAVING_KEEP_PATH_V1, {
        preHandler: app.authenticate,
        config: {
            apiTokenSessionAction: SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1,
            allowAdmittedRemoteMcpAction: SESSION_RETENTION_LEAVING_KEEP_ACTION_ID_V1,
            restrictedCredentialBinding: { scope: 'session', session: 'params.sessionId' },
        },
        schema: {
            params: SessionLeavingKeepInputV1Schema,
            response: {
                200: SessionLeavingKeepResultV1Schema,
                403: z.union([AccountRouteAuthenticationForbiddenResponseSchema, ERROR_SCHEMA]),
                404: ERROR_SCHEMA,
                409: SessionLeavingKeepRefusalV1Schema,
                503: ERROR_SCHEMA,
            },
        },
    }, async (request, reply) => {
        const { sessionId } = request.params;
        const grant = request.apiTokenPrincipal?.grant;
        const targetMachineId = grant?.targets?.machines.length
            && !isApiTokenGrantTargetMemberV1(grant, { kind: 'session', sessionId })
            ? await app.resolveCurrentSessionMachine?.({ accountId: request.userId, sessionId })
            : undefined;
        const kept = await keepLeavingSession({
            accountId: request.userId, sessionId,
            authentication: readSessionAccessAuthenticationFromRequest(request),
            ...(targetMachineId !== undefined ? { targetMachineId } : {}),
        });
        if (kept.ok) {
            reply.send({ pin: kept.pin });
            await kept.publication;
            return reply;
        }
        if (kept.error === SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1) {
            return reply.code(409).send({ error: kept.error, details: { limit: kept.limit } });
        }
        if (kept.error === SESSION_MANAGED_TARGET_BUSY_CODE) return reply.code(409).send({ error: kept.error });
        if (kept.error === 'session-not-found') return reply.code(404).send({ error: kept.error });
        return reply.code(kept.error === 'team_authentication_unavailable' ? 503 : 403).send({ error: kept.error });
    });

    app.get(SESSION_RETENTION_SUMMARY_PATH_V1, {
        preHandler: app.authenticate,
        config: {
            rateLimit: resolveApiHotEndpointRateLimit(process.env, 'sessions.list'),
            allowAdmittedRemoteMcpAction: SESSION_RETENTION_SUMMARY_GET_ACTION_ID_V1,
        },
        schema: {
            response: {
                200: z.object({
                    rule: z.nullable(RULE_SCHEMA),
                    windowDays: z.literal(SUMMARY_WINDOW_DAYS),
                    sessions: z.int(),
                    ticks: z.array(z.object({
                        atMs: z.int(),
                        messages: z.int(),
                        pinned: z.boolean(),
                        leaving: z.boolean(),
                    })),
                    pinnedOlderThanCutoff: z.int(),
                }),
            },
        },
    }, async (request, reply) => {
        const now = new Date();
        const env = await readRequestHomeEnv(request);
        const windowStartMs = now.getTime() - SUMMARY_WINDOW_DAYS * RETENTION_DAY_MS;
        const windowStart = new Date(windowStartMs);
        const { rule, rows, pinnedOlderThanCutoff } = await inReadSnapshot(async tx => {
            const admission = await readAccountLeavingNoticeInTx(tx, request.userId, now, env);
            const rule = admission?.rule ?? null;
            const storageWhere = retentionSessionStorageWhere(admission?.notice.mode ?? 'remove_cloud_copy');
            const olderThan = rule ? new Date(now.getTime() - rule.retentionDays * RETENTION_DAY_MS) : null;
            const rows = await tx.session.findMany({
                where: {
                    accountId: request.userId,
                    ...storageWhere,
                    updatedAt: { gte: windowStart },
                },
                select: {
                    updatedAt: true,
                    lastActiveAt: true,
                    seq: true,
                    active: true,
                    sessionPins: { take: 1, select: { sessionId: true } },
                },
                orderBy: [{ updatedAt: 'asc' }, { id: 'asc' }],
            });
            const pinnedOlderThanCutoff = olderThan
                ? await tx.session.count({
                    where: {
                        accountId: request.userId,
                        ...storageWhere,
                        updatedAt: { lt: olderThan },
                        lastActiveAt: { lt: olderThan },
                        sessionPins: { some: {} },
                    },
                })
                : 0;
            return { rule, rows, pinnedOlderThanCutoff };
        });
        const ticks = rows.map(row => {
            const atMs = row.updatedAt.getTime();
            const activity = latestActivityMs(row.updatedAt, row.lastActiveAt);
            const pinned = row.sessionPins.length > 0;
            const leaving = Boolean(rule && !pinned && !row.active
                && computeSessionLeavesAt(activity, rule) <= now.getTime() + rule.noticeDays * RETENTION_DAY_MS);
            return { atMs, messages: row.seq, pinned, leaving };
        });
        return reply.send({ rule, windowDays: SUMMARY_WINDOW_DAYS, sessions: ticks.length, ticks, pinnedOlderThanCutoff });
    });
}
