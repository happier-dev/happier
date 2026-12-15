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
    SessionLeavingKeepPinRefusalV1Schema,
    SessionLeavingKeepResultV1Schema,
} from '@happier-dev/protocol/retention/sessionLeavingV1';
import { SESSION_PIN_LIMIT_EXCEEDED_ERROR_CODE_V1 } from '@happier-dev/protocol/sessions/organization/batch';

import { resolveLimitTable } from '@/app/plans/accountLimits';
import { readAccountPlanEntitlementInTx } from '@/app/plans/accountPlanEntitlement';
import { readRequestHomeEnv } from '@/app/home/settings/requestHomeEnv';
import { inReadSnapshot } from '@/storage/inTx';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { retentionEligibleSessionWhere, retentionSessionStorageWhere } from '@/app/retention/retentionEligibleSessionWhere';
import { resolveRetentionNoticeRule, RETENTION_DAY_MS } from '@/app/retention/retentionNotice';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { db } from '@/storage/db';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { keepLeavingSession } from '@/app/session/retention/keepLeavingSession';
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
    const { deadline, recorded } = await readSessionRetentionNoticeDeadline(notice, accountId, now);
    return { rule: { ...rule, floorAt: Math.max(rule.floorAt, deadline) }, notice, recorded };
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
        const notice = await readNoticeRule(request.userId, now, await readRequestHomeEnv(request));
        if (!notice) return reply.code(404).send({ error: 'Retention notice unavailable' });
        const { rule, notice: identity, recorded } = notice;
        // The first successful notice for this policy starts the Account window; later pages reuse that receipt.
        const recordDelivery = () => {
            if (recorded) return;
            reply.raw.once('finish', () => {
                void recordDeliveredSessionRetentionNotice(identity, userId, now)
                    .catch(() => request.log.warn('Session retention notice delivery could not be recorded'));
            });
        };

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
                    select: { id: true, updatedAt: true, lastActiveAt: true, archivedAt: true },
                    orderBy: { id: 'asc' },
                    take: limit + 1,
                }),
            ]);
            const { updatedAt, lastActiveAt } = totals._max;
            const page = rows.slice(0, limit);
            recordDelivery();
            return reply.send({
                rule,
                count: totals._count,
                newestLeavesAt: updatedAt && lastActiveAt
                    ? computeSessionLeavesAt(latestActivityMs(updatedAt, lastActiveAt), rule)
                    : null,
                sessions: page.map(row => ({
                    id: row.id,
                    leavesAt: computeSessionLeavesAt(latestActivityMs(row.updatedAt, row.lastActiveAt), rule),
                    archivedAt: row.archivedAt?.getTime() ?? null,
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
        recordDelivery();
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
                409: SessionLeavingKeepPinRefusalV1Schema,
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
