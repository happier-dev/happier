import { z } from 'zod/mini';
import {
    computeSessionLeavesAt,
    decodeV2SessionListCursorV1,
    encodeV2SessionListCursorV1,
    V2SessionRecordSchema,
} from '@happier-dev/protocol';
import { SESSION_RETENTION_SUMMARY_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { SESSION_RETENTION_SUMMARY_PATH_V1 } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';

import { resolveLimitTable } from '@/app/plans/accountLimits';
import { readAccountPlanEntitlementInTx } from '@/app/plans/accountPlanEntitlement';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { inReadSnapshot } from '@/storage/inTx';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { retentionEligibleSessionWhere, retentionSessionStorageWhere } from '@/app/retention/retentionEligibleSessionWhere';
import { resolveRetentionNoticeRule, RETENTION_DAY_MS } from '@/app/retention/retentionNotice';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { db } from '@/storage/db';
import {
    readSessionRetentionNoticeDeadline,
    recordDeliveredSessionRetentionNotice,
} from '@/app/retention/sessionRetentionNoticeDelivery';

import type { Fastify } from '../../types';
import { createV2SessionOwnerRowSelect, mapV2SessionOwnerRow } from '@/app/session/listing/rows';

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
const LEAVING_ID_ROW_SCHEMA = z.strictObject({
    id: z.string(),
    leavesAt: z.int(),
});

async function readNoticeRule(accountId: string, now: Date, env: NodeJS.ProcessEnv) {
    const policy = readRetentionPolicyFromEnv(env);
    const { mode } = policy.domains.sessions;
    if (!policy.enabled || mode === 'keep_forever') return null;
    const table = resolveLimitTable(env);
    if (!table.ok) return null;
    const entitlement = await inReadSnapshot(tx => readAccountPlanEntitlementInTx(tx, accountId, table, now));
    if (!entitlement) return null;
    const { resolved } = entitlement;
    const graceEndsAt = resolved.graceEndsAt?.getTime() ?? null;
    const remainingGrace = graceEndsAt === null ? null : graceEndsAt - now.getTime();
    const noticeDays = policy.noticeDays!;
    const rule = resolveRetentionNoticeRule({
        policy,
        now,
        graceEndsAt: graceEndsAt ?? resolved.previousGraceEndsAt?.getTime(),
        retentionDays: remainingGrace !== null && remainingGrace <= noticeDays * RETENTION_DAY_MS
            ? table.base.sessionRetentionDays
            : resolved.limits.sessionRetentionDays,
    });
    if (!rule || policy.startsAt === undefined) return null;
    const notice = { mode, startsAt: policy.startsAt, noticeDays: rule.noticeDays, retentionDays: rule.retentionDays };
    const deadline = await readSessionRetentionNoticeDeadline(notice, accountId, now);
    return { rule: { ...rule, floorAt: Math.max(rule.floorAt, deadline) }, notice };
}

function latestActivityMs(updatedAt: Date, lastActiveAt: Date) {
    return Math.max(updatedAt.getTime(), lastActiveAt.getTime());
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
                    sessions: z.union([
                        z.array(z.intersection(V2SessionRecordSchema, z.object({ leavesAt: z.int() }))),
                        z.array(LEAVING_ID_ROW_SCHEMA),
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
        const notice = await readNoticeRule(request.userId, now, await readRequestHomeEnv(request));
        if (!notice) return reply.code(404).send({ error: 'Retention notice unavailable' });
        const { rule, notice: identity } = notice;

        const { limit = 50, cursor, projection } = request.query ?? {};
        const afterId = cursor ? decodeV2SessionListCursorV1(cursor) : null;
        if (cursor && !afterId) return reply.code(400).send({ error: 'Invalid cursor format' });

        const cutoff = new Date(now.getTime() + (rule.noticeDays - rule.retentionDays) * RETENTION_DAY_MS + 1);
        const where = { accountId: userId, ...retentionEligibleSessionWhere(cutoff, identity.mode) };
        const pageWhere = { ...where, ...(afterId ? { id: { gt: afterId } } : {}) };
        if (projection === "ids") {
            const [totals, rows] = await Promise.all([
                db.session.aggregate({ where, _count: true, _max: { updatedAt: true, lastActiveAt: true } }),
                db.session.findMany({
                    where: pageWhere,
                    select: { id: true, updatedAt: true, lastActiveAt: true },
                    orderBy: { id: 'asc' },
                    take: limit + 1,
                }),
            ]);
            const { updatedAt, lastActiveAt } = totals._max;
            const page = rows.slice(0, limit);
            reply.raw.once('finish', () => {
                void recordDeliveredSessionRetentionNotice(identity, userId, now)
                    .catch(() => request.log.warn('Session retention notice delivery could not be recorded'));
            });
            return reply.send({
                rule,
                count: totals._count,
                newestLeavesAt: updatedAt && lastActiveAt
                    ? computeSessionLeavesAt(latestActivityMs(updatedAt, lastActiveAt), rule)
                    : null,
                sessions: page.map(row => ({
                    id: row.id,
                    leavesAt: computeSessionLeavesAt(latestActivityMs(row.updatedAt, row.lastActiveAt), rule),
                })),
                nextCursor: rows.length > limit ? encodeV2SessionListCursorV1(page[page.length - 1]!.id) : null,
            });
        }
        const [totals, rows] = await Promise.all([
            db.session.aggregate({ where, _count: true, _max: { updatedAt: true, lastActiveAt: true } }),
            db.session.findMany({
                where: pageWhere,
                select: createV2SessionOwnerRowSelect(userId),
                orderBy: { id: 'asc' },
                take: limit + 1,
            }),
        ]);
        const { updatedAt, lastActiveAt } = totals._max;
        const page = rows.slice(0, limit);
        reply.raw.once('finish', () => {
            void recordDeliveredSessionRetentionNotice(identity, userId, now)
                .catch(() => request.log.warn('Session retention notice delivery could not be recorded'));
        });
        return reply.send({
            rule,
            count: totals._count,
            newestLeavesAt: updatedAt && lastActiveAt
                ? computeSessionLeavesAt(latestActivityMs(updatedAt, lastActiveAt), rule)
                : null,
            sessions: page.map(row => ({
                ...mapV2SessionOwnerRow(row),
                leavesAt: computeSessionLeavesAt(latestActivityMs(row.updatedAt, row.lastActiveAt), rule),
            })),
            nextCursor: rows.length > limit ? encodeV2SessionListCursorV1(page[page.length - 1]!.id) : null,
        });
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
        const admission = await readNoticeRule(request.userId, now, await readRequestHomeEnv(request));
        const rule = admission?.rule ?? null;
        const windowStartMs = now.getTime() - SUMMARY_WINDOW_DAYS * RETENTION_DAY_MS;
        const olderThan = rule ? new Date(now.getTime() - rule.retentionDays * RETENTION_DAY_MS) : null;
        const rows = await db.session.findMany({
            where: {
                accountId: request.userId,
                ...retentionSessionStorageWhere(admission?.notice.mode ?? 'remove_cloud_copy'),
                OR: [
                    { updatedAt: { gte: new Date(windowStartMs) } },
                    ...(olderThan ? [{
                        updatedAt: { lt: olderThan },
                        lastActiveAt: { lt: olderThan },
                        sessionPins: { some: {} },
                    }] : []),
                ],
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
        let pinnedOlderThanCutoff = 0;
        const ticks = rows.flatMap(row => {
            const atMs = row.updatedAt.getTime();
            const activity = latestActivityMs(row.updatedAt, row.lastActiveAt);
            const pinned = row.sessionPins.length > 0;
            if (pinned && olderThan !== null && activity < olderThan.getTime()) pinnedOlderThanCutoff++;
            if (atMs < windowStartMs) return [];
            const leaving = Boolean(rule && !pinned && !row.active
                && computeSessionLeavesAt(activity, rule) <= now.getTime() + rule.noticeDays * RETENTION_DAY_MS);
            return [{ atMs, messages: row.seq, pinned, leaving }];
        });
        return reply.send({ rule, windowDays: SUMMARY_WINDOW_DAYS, sessions: ticks.length, ticks, pinnedOlderThanCutoff });
    });
}
