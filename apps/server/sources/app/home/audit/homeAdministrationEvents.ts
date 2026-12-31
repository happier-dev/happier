import { isServerFeatureEnabledForHome } from "@/app/features/catalog/serverFeatureGate";
import { decodeKeysetCursorV1, encodeKeysetCursorV1, readKeysetCursorIdV1, readKeysetCursorTimeV1 } from '@happier-dev/protocol/pagination/keysetCursorV1';
import { HOME_AUDIT_PAGE_LIMIT_DEFAULT_V1, HomeAdministrationTargetKindV1Schema, parseHomeAdministrationEventDetailV1, type HomeAdministrationActorKindV1, type HomeAdministrationEventDetailV1, type HomeAdministrationEventV1, type HomeAdministrationTargetKindV1, type HomeAuditListResultV1 } from '@happier-dev/protocol/home/governance';

import {
    ACCOUNT_DISPLAY_PROFILE_SELECT,
    projectAccountDisplayProfileV1,
} from "@/app/account/profile/accountDisplayProfile";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { storageSql } from "@/storage/storageSql";

/**
 * The Home administration audit trail (plan `2026-09-26-home-owner-console` §3.9).
 *
 * The writer runs inside the transaction of the mutation it records, so an event exists exactly
 * when its change committed. Callers pass the typed detail; its summary shape is the protocol's
 * strict per-action schema, which never carries a secret value.
 */
export type HomeAdministrationActor =
    | Readonly<{ kind: "account"; accountId: string }>
    | Readonly<{ kind: Exclude<HomeAdministrationActorKindV1, "account"> }>;

export type HomeAdministrationTarget = Readonly<{ kind: HomeAdministrationTargetKindV1; id: string }>;

export async function recordManagedInfrastructureActionInTx(tx: Tx, machineId: string,
    operation: 'create' | 'start' | 'stop' | 'suspend' | 'resume' | 'delete' | 'rebuild' | 'resize',
    actorAccountId?: string) {
    await recordHomeAdministrationEventInTx(tx, {
        actor: actorAccountId ? { kind: 'account', accountId: actorAccountId } : { kind: 'managed_controller' },
        target: { kind: 'machine', id: machineId },
        detail: { action: 'machine.infrastructure_action', summary: { operation } },
    });
}

export type HomeAdministrationEventRecordInput = Readonly<{
    actor: HomeAdministrationActor;
    target: HomeAdministrationTarget | null;
    detail: HomeAdministrationEventDetailV1;
}>;

export async function recordHomeAdministrationEventInTx(
    tx: Tx,
    input: HomeAdministrationEventRecordInput,
): Promise<void> {
    await tx.homeAdministrationEvent.create({
        data: {
            actorKind: input.actor.kind,
            actorAccountId: input.actor.kind === "account" ? input.actor.accountId : null,
            action: input.detail.action,
            targetKind: input.target?.kind ?? null,
            targetId: input.target?.id ?? null,
            summary: input.detail.summary as object,
        },
        select: { id: true },
    });
}

/** Return the newest retryable refund, using only the latest outcome for each Polar subscription. */
export async function readHomePolarRefundRetrySubscriptionIdInTx(tx: Tx, accountId: string): Promise<string | undefined> {
    const action = "billing.plan.cancel";
    const events = await tx.homeAdministrationEvent.findMany({
        where: { action, targetKind: "account", targetId: accountId },
        orderBy: [{ at: "desc" }, { id: "desc" }],
        select: { summary: true },
    });
    const seenSubscriptions = new Set<string>();
    for (const event of events) {
        const detail = parseHomeAdministrationEventDetailV1(action, event.summary);
        if (detail?.action !== action) return;
        const { subscriptionId, timing, refundStatus, refundReason } = detail.summary;
        if (subscriptionId === undefined || seenSubscriptions.has(subscriptionId)) continue;
        seenSubscriptions.add(subscriptionId);
        if (timing === "now" && refundStatus === "refused"
            && refundReason !== "no_verified_order" && refundReason !== "already_refunded") return subscriptionId;
    }
}

export async function hasHomePolarSubscriptionEndEventInTx(tx: Tx, accountId: string, subscriptionId: string): Promise<boolean> {
    const action = "billing.plan.cancel";
    const events = await tx.homeAdministrationEvent.findMany({
        where: { action, targetKind: "account", targetId: accountId }, select: { summary: true },
    });
    return events.some(({ summary }) => {
        const detail = parseHomeAdministrationEventDetailV1(action, summary);
        return detail?.action === action && detail.summary.timing !== "period_end" && detail.summary.subscriptionId === subscriptionId;
    });
}

/** Batches multiple Home administration audit rows within one transaction via chunked createMany. */
export async function recordHomeAdministrationEventsBatchInTx(
    tx: Tx,
    inputs: readonly HomeAdministrationEventRecordInput[],
): Promise<void> {
    if (inputs.length === 0) return;
    if (inputs.length === 1) {
        await recordHomeAdministrationEventInTx(tx, inputs[0]!);
        return;
    }
    const data = inputs.map((input) => ({
        actorKind: input.actor.kind,
        actorAccountId: input.actor.kind === "account" && "accountId" in input.actor ? input.actor.accountId : null,
        action: input.detail.action,
        targetKind: input.target?.kind ?? null,
        targetId: input.target?.id ?? null,
        summary: input.detail.summary as object,
    }));
    for (const chunk of portableQueryChunks({ values: data, bindingsPerValue: 6 })) {
        await tx.homeAdministrationEvent.createMany({ data: [...chunk] });
    }
}

const HOME_AUDIT_CURSOR_QUERY_V1 = "home-audit:v1";
type HomeAuditCursor = Readonly<{ at: number; id: string }>;

function encodeHomeAuditCursor(cursor: HomeAuditCursor): string {
    return encodeKeysetCursorV1({ queryKey: HOME_AUDIT_CURSOR_QUERY_V1, parts: [cursor.at, cursor.id] });
}

function decodeHomeAuditCursor(cursor: string): HomeAuditCursor | null {
    const decoded = decodeKeysetCursorV1(cursor, HOME_AUDIT_CURSOR_QUERY_V1);
    if (decoded.status !== "ok") return null;
    const at = readKeysetCursorTimeV1(decoded.parts[0]);
    const id = readKeysetCursorIdV1(decoded.parts[1]);
    return at === null || id === null ? null : { at, id };
}

function isActorKind(value: string): value is HomeAdministrationActorKindV1 {
    return value === "account" || value === "deployment_command" || value === "personal_home_bootstrap" || value === "managed_controller";
}

function isTargetKind(value: string): value is HomeAdministrationTargetKindV1 {
    return HomeAdministrationTargetKindV1Schema.safeParse(value).success;
}

export type HomeAuditListResult =
    | Readonly<{ status: "ok"; result: HomeAuditListResultV1 }>
    | Readonly<{ status: "invalid_cursor" }>;

export type HomeAuditReadScope =
    | Readonly<{ kind: "all"; targetId?: string }>
    | Readonly<{ kind: "personal"; accountId: string; targetId?: string }>;

async function listPersonalAuditPageIdsInTx(
    tx: Tx,
    scope: Extract<HomeAuditReadScope, { kind: "personal" }>,
    before: HomeAuditCursor | null,
    limit: number,
): Promise<string[]> {
    const { sql, identifier } = storageSql();
    const id = identifier("id");
    const at = identifier("at");
    const targetId = identifier("targetId");
    const targetKind = identifier("targetKind");
    const action = identifier("action");
    const boundary = before
        ? sql.sql`AND (${at} < ${new Date(before.at)} OR (${at} = ${new Date(before.at)} AND ${id} < ${before.id}))`
        : sql.empty;
    const secretUse = sql.sql`(${targetKind} = 'account' AND ${action} = 'hosted_worker.secret_used' AND ${targetId} = ${scope.accountId})`;
    const infrastructure = sql.sql`(${targetKind} = 'machine' AND ${action} = 'machine.infrastructure_action'
        AND ${targetId} IN (
            SELECT ${id} FROM ${identifier("ManagedMachine")} WHERE ${identifier("custodianAccountId")} = ${scope.accountId}
        ))`;
    const visibility = scope.targetId === undefined
        ? sql.sql`(${secretUse} OR ${infrastructure})`
        : scope.targetId === scope.accountId
            ? secretUse
            : sql.sql`${infrastructure} AND ${targetId} = ${scope.targetId}`;
    // Filter ownership before pagination without binding one parameter per managed machine.
    const rows = await tx.$queryRaw<{ id: string }[]>(sql.sql`
        SELECT ${id} FROM ${identifier("HomeAdministrationEvent")}
        WHERE ${visibility} ${boundary}
        ORDER BY ${at} DESC, ${id} DESC
        LIMIT ${limit}
    `);
    return rows.map((row) => row.id);
}

/**
 * Newest first over `(at, id)`. The route passes the authorized scope; internal callers can
 * read by target. A stored row whose summary no longer parses is skipped because the strict
 * summary is the disclosure contract.
 */
export async function listHomeAdministrationEventsInTx(
    tx: Tx,
    input: Readonly<{ cursor?: string | null; limit?: number; targetId?: string; scope?: HomeAuditReadScope }>,
): Promise<HomeAuditListResult> {
    const limit = input.limit ?? HOME_AUDIT_PAGE_LIMIT_DEFAULT_V1;
    const before = input.cursor ? decodeHomeAuditCursor(input.cursor) : null;
    if (input.cursor && !before) return { status: "invalid_cursor" };

    const scope: HomeAuditReadScope = input.scope ?? { kind: "all", targetId: input.targetId };
    const where = scope.kind === "personal"
        ? { id: { in: await listPersonalAuditPageIdsInTx(tx, scope, before, limit + 1) } }
        : {
            ...(scope.targetId !== undefined ? { targetId: scope.targetId } : {}),
            ...(before
                ? {
                    OR: [
                        { at: { lt: new Date(before.at) } },
                        { at: new Date(before.at), id: { lt: before.id } },
                    ],
                }
                : {}),
        };
    const rows = await tx.homeAdministrationEvent.findMany({
        where,
        orderBy: [{ at: "desc" }, { id: "desc" }],
        take: limit + 1,
    });
    const page = rows.slice(0, limit);

    const items = await projectHomeAdministrationEventsInTx(tx, page);
    const last = page.length === limit ? page[page.length - 1] : undefined;
    return {
        status: "ok",
        result: {
            items,
            nextCursor: rows.length > limit && last ? encodeHomeAuditCursor({ at: last.at.getTime(), id: last.id }) : null,
        },
    };
}

export async function projectHomeAdministrationEventsInTx(
    tx: Tx,
    page: Awaited<ReturnType<Tx["homeAdministrationEvent"]["findMany"]>>,
): Promise<HomeAdministrationEventV1[]> {
    if (page.length === 0) return [];
    const accountIds = new Set<string>();
    for (const row of page) {
        if (row.actorAccountId) accountIds.add(row.actorAccountId);
        if (row.targetKind === "account" && row.targetId) accountIds.add(row.targetId);
    }
    const accounts: Array<Awaited<ReturnType<typeof tx.account.findMany<{ select: typeof ACCOUNT_DISPLAY_PROFILE_SELECT }>>>[number]> = [];
    for (const ids of portableQueryChunks({ values: [...accountIds], bindingsPerValue: 1, fixedBindings: 1 })) {
        accounts.push(...await tx.account.findMany({
            where: { id: { in: [...ids] } },
            select: ACCOUNT_DISPLAY_PROFILE_SELECT,
        }));
    }
    const supporterEnabled = accounts.some((account) => account.supporterRing === true)
        && await isServerFeatureEnabledForHome("supporter", { tx });
    const profiles = new Map(accounts.map((account) => [account.id, projectAccountDisplayProfileV1(account, supporterEnabled)]));

    const items: HomeAdministrationEventV1[] = [];
    for (const row of page) {
        const detail = parseHomeAdministrationEventDetailV1(row.action, row.summary);
        if (!detail || !isActorKind(row.actorKind)) continue;
        const targetKind = row.targetKind !== null && isTargetKind(row.targetKind) ? row.targetKind : null;
        items.push({
            id: row.id,
            at: row.at.getTime(),
            actor: {
                kind: row.actorKind,
                accountId: row.actorAccountId,
                profile: row.actorAccountId ? profiles.get(row.actorAccountId) ?? null : null,
            },
            target: targetKind && row.targetId
                ? {
                    kind: targetKind,
                    id: row.targetId,
                    profile: targetKind === "account" ? profiles.get(row.targetId) ?? null : null,
                }
                : null,
            ...detail,
        } as HomeAdministrationEventV1);
    }
    return items;
}
