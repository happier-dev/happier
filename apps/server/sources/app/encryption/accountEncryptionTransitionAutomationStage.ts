import { randomUUID } from "node:crypto";
import { AccountEncryptionMigrateAutomationInventoryItemSchema, AccountEncryptionMigrateAutomationStageItemSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { z } from "zod/mini";

import {
    inspectAutomationAccountEncryptionTransitionInTx,
    type AutomationAccountEncryptionTransitionInventoryItem,
    type AutomationAccountEncryptionTransitionSourceCursor,
    type AutomationAccountEncryptionTransitionStageItem,
} from "@/app/automations/automationCrudService";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { getActivePrismaRuntime, getDbProviderFromEnv } from "@/storage/prisma";

export type AccountEncryptionTransitionAutomationStageState = Readonly<{
    transitionId: string;
    sourceParticipantCount: number;
    sourceRunCount: number;
    sourceEncodedBytes: bigint;
    stagedParticipantCount: number;
    stagedRunCount: number;
    stagedSourceBytes: bigint;
    stagedTargetBytes: bigint;
}>;

export type AccountEncryptionTransitionAutomationStoredStage = Readonly<{
    id: string;
    transitionId: string;
    participantKind: "definition" | "run" | "workflow_invocation";
    participantId: string;
    automationId: string | null;
    sourceRevision: number | null;
    sourceContent: string;
    targetContent: string | null;
    sourceEncodedBytes: bigint;
    targetEncodedBytes: bigint | null;
}>;

export type AccountEncryptionTransitionAutomationStageCursor = Readonly<{
    participantKind: "definition" | "run" | "workflow_invocation";
    participantId: string;
}>;

export type AccountEncryptionTransitionAutomationStagePage = Readonly<{
    stages: readonly AccountEncryptionTransitionAutomationStoredStage[];
    nextCursor?: AccountEncryptionTransitionAutomationStageCursor;
}>;

type RawStageClient = Pick<Tx, "$queryRaw" | "$executeRaw">;


function transitionAutomationStageSql() {
    const prisma = getActivePrismaRuntime();
    const quote = getDbProviderFromEnv(process.env, "postgres") === "mysql"
        ? "`"
        : "\"";
    const identifier = (value: string) => prisma.raw(`${quote}${value}${quote}`);
    return {
        prisma,
        stateTable: identifier("AccountEncryptionTransitionAutomationStageState"),
        stageTable: identifier("AccountEncryptionTransitionAutomationStage"),
        id: identifier("id"),
        transitionId: identifier("transitionId"),
        sourceParticipantCount: identifier("sourceParticipantCount"),
        sourceRunCount: identifier("sourceRunCount"),
        sourceEncodedBytes: identifier("sourceEncodedBytes"),
        stagedParticipantCount: identifier("stagedParticipantCount"),
        stagedRunCount: identifier("stagedRunCount"),
        stagedSourceBytes: identifier("stagedSourceBytes"),
        stagedTargetBytes: identifier("stagedTargetBytes"),
        participantKind: identifier("participantKind"),
        participantId: identifier("participantId"),
        automationId: identifier("automationId"),
        sourceRevision: identifier("sourceRevision"),
        sourceContent: identifier("sourceContent"),
        targetContent: identifier("targetContent"),
        targetEncodedBytes: identifier("targetEncodedBytes"),
        createdAt: identifier("createdAt"),
        updatedAt: identifier("updatedAt"),
    };
}

function nonNegativeBigInt(value: unknown): bigint | null {
    if (typeof value === "bigint") return value >= 0n ? value : null;
    if (typeof value === "number") {
        return Number.isSafeInteger(value) && value >= 0
            ? BigInt(value)
            : null;
    }
    if (typeof value === "string" && /^(?:0|[1-9][0-9]*)$/u.test(value)) {
        return BigInt(value);
    }
    return null;
}

const RawStageStateSchema = z.strictObject({
    transitionId: z.string().check(z.uuid()),
    sourceParticipantCount: z.number().check(z.int(), z.nonnegative()),
    sourceRunCount: z.number().check(z.int(), z.nonnegative()),
    sourceEncodedBytes: z.union([z.bigint(), z.number(), z.string()]),
    stagedParticipantCount: z.number().check(z.int(), z.nonnegative()),
    stagedRunCount: z.number().check(z.int(), z.nonnegative()),
    stagedSourceBytes: z.union([z.bigint(), z.number(), z.string()]),
    stagedTargetBytes: z.union([z.bigint(), z.number(), z.string()]),
});

const RawStoredStageSchema = z.strictObject({
    id: z.string().check(z.uuid()),
    transitionId: z.string().check(z.uuid()),
    participantKind: z.enum(["definition", "run", "workflow_invocation"]),
    participantId: z.string().check(z.minLength(1), z.maxLength(256)),
    automationId: z.nullable(z.string().check(z.minLength(1), z.maxLength(256))),
    sourceRevision: z.nullable(z.number().check(z.int(), z.nonnegative())),
    sourceContent: z.string().check(z.minLength(1)),
    targetContent: z.nullable(z.string().check(z.minLength(1))),
    sourceEncodedBytes: z.union([z.bigint(), z.number(), z.string()]),
    targetEncodedBytes: z.nullable(z.union([z.bigint(), z.number(), z.string()])),
});

function parseStageState(value: unknown): AccountEncryptionTransitionAutomationStageState | null {
    const parsed = RawStageStateSchema.safeParse(value);
    if (!parsed.success) return null;
    const sourceEncodedBytes = nonNegativeBigInt(parsed.data.sourceEncodedBytes);
    const stagedSourceBytes = nonNegativeBigInt(parsed.data.stagedSourceBytes);
    const stagedTargetBytes = nonNegativeBigInt(parsed.data.stagedTargetBytes);
    if (
        sourceEncodedBytes === null
        || stagedSourceBytes === null
        || stagedTargetBytes === null
        || parsed.data.sourceRunCount > parsed.data.sourceParticipantCount
        || parsed.data.stagedRunCount > parsed.data.stagedParticipantCount
    ) {
        return null;
    }
    return {
        transitionId: parsed.data.transitionId,
        sourceParticipantCount: parsed.data.sourceParticipantCount,
        sourceRunCount: parsed.data.sourceRunCount,
        sourceEncodedBytes,
        stagedParticipantCount: parsed.data.stagedParticipantCount,
        stagedRunCount: parsed.data.stagedRunCount,
        stagedSourceBytes,
        stagedTargetBytes,
    };
}

function parseStoredStage(value: unknown): AccountEncryptionTransitionAutomationStoredStage | null {
    const parsed = RawStoredStageSchema.safeParse(value);
    if (!parsed.success) return null;
    const sourceEncodedBytes = nonNegativeBigInt(parsed.data.sourceEncodedBytes);
    const targetEncodedBytes = parsed.data.targetEncodedBytes === null
        ? null
        : nonNegativeBigInt(parsed.data.targetEncodedBytes);
    if (
        sourceEncodedBytes === null
        || (parsed.data.targetEncodedBytes !== null && targetEncodedBytes === null)
        || (parsed.data.targetContent === null) !== (targetEncodedBytes === null)
        || (parsed.data.participantKind === "definition"
            && (parsed.data.automationId === null || parsed.data.sourceRevision === null))
        || (parsed.data.participantKind === "run"
            && parsed.data.sourceRevision === null)
        || (parsed.data.participantKind === "workflow_invocation"
            && (parsed.data.automationId !== null || parsed.data.sourceRevision !== null))
    ) {
        return null;
    }
    return {
        id: parsed.data.id,
        transitionId: parsed.data.transitionId,
        participantKind: parsed.data.participantKind,
        participantId: parsed.data.participantId,
        automationId: parsed.data.automationId,
        sourceRevision: parsed.data.sourceRevision,
        sourceContent: parsed.data.sourceContent,
        targetContent: parsed.data.targetContent,
        sourceEncodedBytes,
        targetEncodedBytes,
    };
}

function sourceItemIdentity(
    item: AutomationAccountEncryptionTransitionInventoryItem,
): Readonly<{
    participantKind: "definition" | "run" | "workflow_invocation";
    participantId: string;
    automationId: string | null;
    sourceRevision: number | null;
}> {
    switch (item.kind) {
        case "definition": return {
            participantKind: "definition",
            participantId: item.automationId,
            automationId: item.automationId,
            sourceRevision: item.revision,
        };
        case "run": return {
            participantKind: "run",
            participantId: item.runId,
            automationId: item.origin.kind === "automation"
                ? item.origin.automationId
                : null,
            sourceRevision: item.revision,
        };
        case "workflow_invocation": return {
            participantKind: "workflow_invocation",
            participantId: item.invocationRecordId,
            automationId: null,
            sourceRevision: null,
        };
    }
}

function sourceItemContent(item: AutomationAccountEncryptionTransitionInventoryItem): string {
    return JSON.stringify(item);
}

/**
 * The staged source fact is the exact, protocol-shaped inventory item. This
 * is intentionally owned with the durable representation so Account-level
 * counters cannot grow a second JSON-size rule in a coordinator or route.
 */
export function measureAccountEncryptionTransitionAutomationSourceItemBytes(
    item: AutomationAccountEncryptionTransitionInventoryItem,
): bigint {
    return BigInt(new TextEncoder().encode(sourceItemContent(item)).byteLength);
}

function stageItemContent(item: AutomationAccountEncryptionTransitionStageItem): string {
    return JSON.stringify(item);
}

/** The durable target fact is the complete source-bound stage item. */
export function measureAccountEncryptionTransitionAutomationStageItemBytes(
    item: AutomationAccountEncryptionTransitionStageItem,
): bigint {
    return BigInt(new TextEncoder().encode(stageItemContent(item)).byteLength);
}

function parseJson(value: string): unknown | null {
    try {
        return JSON.parse(value) as unknown;
    } catch {
        return null;
    }
}

function storedStageMatchesSource(
    stage: AccountEncryptionTransitionAutomationStoredStage,
    item: AutomationAccountEncryptionTransitionInventoryItem,
): boolean {
    const identity = sourceItemIdentity(item);
    return stage.participantKind === identity.participantKind
        && stage.participantId === identity.participantId
        && stage.automationId === identity.automationId
        && stage.sourceRevision === identity.sourceRevision
        && stage.sourceEncodedBytes
            === measureAccountEncryptionTransitionAutomationSourceItemBytes(item);
}

/**
 * Parses an opaque durable source fact only after checking it still agrees
 * with the indexed identity/revision columns. Consumers must not trust one
 * representation without the other.
 */
export function sourceItemFromAccountEncryptionTransitionAutomationStage(
    stage: AccountEncryptionTransitionAutomationStoredStage,
): AutomationAccountEncryptionTransitionInventoryItem | null {
    const raw = parseJson(stage.sourceContent);
    const parsed = AccountEncryptionMigrateAutomationInventoryItemSchema.safeParse(raw);
    if (!parsed.success || !storedStageMatchesSource(stage, parsed.data)) return null;
    return parsed.data as AutomationAccountEncryptionTransitionInventoryItem;
}

/**
 * Parses a durable target only when it remains bound to the exact persisted
 * source fact. This prevents a target JSON row from becoming a second source
 * of identity or revision authority.
 */
export function targetItemFromAccountEncryptionTransitionAutomationStage(
    stage: AccountEncryptionTransitionAutomationStoredStage,
): AutomationAccountEncryptionTransitionStageItem | null {
    if (stage.targetContent === null || stage.targetEncodedBytes === null) return null;
    const raw = parseJson(stage.targetContent);
    const parsed = AccountEncryptionMigrateAutomationStageItemSchema.safeParse(raw);
    if (
        !parsed.success
        || stage.targetEncodedBytes
            !== measureAccountEncryptionTransitionAutomationStageItemBytes(parsed.data)
    ) {
        return null;
    }
    const source = sourceItemFromAccountEncryptionTransitionAutomationStage(stage);
    if (!source) return null;
    if (parsed.data.kind === "definition") {
        return source.kind === "definition"
            && parsed.data.automationId === source.automationId
            && parsed.data.expectedRevision === source.revision
            && pluginJsonValuesEqual(parsed.data.source, source.source)
            ? parsed.data as AutomationAccountEncryptionTransitionStageItem
            : null;
    }
    if (parsed.data.kind === "run") {
        return source.kind === "run"
            && parsed.data.runId === source.runId
            && pluginJsonValuesEqual(parsed.data.origin, source.origin)
            && parsed.data.expectedRevision === source.revision
            && (parsed.data.origin.kind === "direct"
                || (source.origin.kind === "automation"
                    && "cause" in parsed.data
                    && "cause" in source
                    && pluginJsonValuesEqual(parsed.data.cause, source.cause)))
            && pluginJsonValuesEqual(parsed.data.source, source.source)
            ? parsed.data as AutomationAccountEncryptionTransitionStageItem
            : null;
    }
    return source.kind === "workflow_invocation"
        && parsed.data.runId === source.runId
        && parsed.data.invocationRecordId === source.invocationRecordId
        && pluginJsonValuesEqual(parsed.data.source, source.source)
        ? parsed.data as AutomationAccountEncryptionTransitionStageItem
        : null;
}

export async function readAccountEncryptionTransitionAutomationStageStateInTx(
    tx: RawStageClient,
    transitionId: string,
): Promise<AccountEncryptionTransitionAutomationStageState | null> {
    const sql = transitionAutomationStageSql();
    const rows = await tx.$queryRaw<unknown[]>(sql.prisma.sql`
        SELECT
            ${sql.transitionId} AS ${sql.transitionId},
            ${sql.sourceParticipantCount} AS ${sql.sourceParticipantCount},
            ${sql.sourceRunCount} AS ${sql.sourceRunCount},
            ${sql.sourceEncodedBytes} AS ${sql.sourceEncodedBytes},
            ${sql.stagedParticipantCount} AS ${sql.stagedParticipantCount},
            ${sql.stagedRunCount} AS ${sql.stagedRunCount},
            ${sql.stagedSourceBytes} AS ${sql.stagedSourceBytes},
            ${sql.stagedTargetBytes} AS ${sql.stagedTargetBytes}
        FROM ${sql.stateTable}
        WHERE ${sql.transitionId} = ${transitionId}
    `);
    if (rows.length !== 1) return null;
    return parseStageState(rows[0]);
}

export type AccountEncryptionTransitionAutomationSourceStageResult =
    | Readonly<{
        status: "complete";
        state: AccountEncryptionTransitionAutomationStageState;
    }>
    | Readonly<{ status: "invalid_content" }>;

/**
 * The Account coordinator calls this only after complete source/capacity
 * admission. It writes every exact source fact in 500-item pages, then writes
 * the one state row last; a state row therefore proves even a zero census was
 * deliberately staged rather than silently omitted.
 */
export async function stageAccountEncryptionTransitionAutomationSourceCensusInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        transitionId: string;
        sourceMode: "plain" | "e2ee";
    }>,
): Promise<AccountEncryptionTransitionAutomationSourceStageResult> {
    const sql = transitionAutomationStageSql();
    let cursor: AutomationAccountEncryptionTransitionSourceCursor | undefined;
    let sourceParticipantCount = 0;
    let sourceRunCount = 0;
    let sourceEncodedBytes = 0n;
    for (;;) {
        const inspected = await inspectAutomationAccountEncryptionTransitionInTx({
            tx: params.tx,
            accountId: params.accountId,
            sourceMode: params.sourceMode,
            ...(cursor ? { cursor } : {}),
        });
        if (inspected.status !== "complete") return inspected;
        const { items } = inspected.page;
        if (!Number.isSafeInteger(sourceParticipantCount + items.length)) {
            return { status: "invalid_content" };
        }
        if (items.length > 0) {
            const now = new Date();
            for (const chunk of portableQueryChunks({ values: items, bindingsPerValue: 10, fixedBindings: 1 })) {
                const values = chunk.map((item) => {
                    const identity = sourceItemIdentity(item);
                    const sourceContent = sourceItemContent(item);
                    return sql.prisma.sql`(
                        ${randomUUID()},
                        ${params.transitionId},
                        ${identity.participantKind},
                        ${identity.participantId},
                        ${identity.automationId},
                        ${identity.sourceRevision},
                        ${sourceContent},
                        ${measureAccountEncryptionTransitionAutomationSourceItemBytes(item)},
                        ${now},
                        ${now}
                    )`;
                });
                await params.tx.$executeRaw(sql.prisma.sql`
                    INSERT INTO ${sql.stageTable} (
                        ${sql.id},
                        ${sql.transitionId},
                        ${sql.participantKind},
                        ${sql.participantId},
                        ${sql.automationId},
                        ${sql.sourceRevision},
                        ${sql.sourceContent},
                        ${sql.sourceEncodedBytes},
                        ${sql.createdAt},
                        ${sql.updatedAt}
                    ) VALUES ${sql.prisma.join(values)}
                `);
            }
        }
        sourceParticipantCount += items.length;
        sourceRunCount += inspected.page.runCount;
        sourceEncodedBytes += inspected.page.sourceEncodedBytes;
        if (!inspected.page.nextCursor) break;
        cursor = inspected.page.nextCursor;
    }
    const now = new Date();
    await params.tx.$executeRaw(sql.prisma.sql`
        INSERT INTO ${sql.stateTable} (
            ${sql.transitionId},
            ${sql.sourceParticipantCount},
            ${sql.sourceRunCount},
            ${sql.sourceEncodedBytes},
            ${sql.stagedParticipantCount},
            ${sql.stagedRunCount},
            ${sql.stagedSourceBytes},
            ${sql.stagedTargetBytes},
            ${sql.createdAt},
            ${sql.updatedAt}
        ) VALUES (
            ${params.transitionId},
            ${sourceParticipantCount},
            ${sourceRunCount},
            ${sourceEncodedBytes},
            ${0},
            ${0},
            ${0n},
            ${0n},
            ${now},
            ${now}
        )
    `);
    return {
        status: "complete",
        state: {
            transitionId: params.transitionId,
            sourceParticipantCount,
            sourceRunCount,
            sourceEncodedBytes,
            stagedParticipantCount: 0,
            stagedRunCount: 0,
            stagedSourceBytes: 0n,
            stagedTargetBytes: 0n,
        },
    };
}

export async function readAccountEncryptionTransitionAutomationStagePageInTx(
    params: Readonly<{
        tx: RawStageClient;
        transitionId: string;
        cursor?: AccountEncryptionTransitionAutomationStageCursor;
    }>,
): Promise<AccountEncryptionTransitionAutomationStagePage | null> {
    const sql = transitionAutomationStageSql();
    const limit = 500;
    const rows = params.cursor
        ? await params.tx.$queryRaw<unknown[]>(sql.prisma.sql`
            SELECT
                ${sql.id} AS ${sql.id},
                ${sql.transitionId} AS ${sql.transitionId},
                ${sql.participantKind} AS ${sql.participantKind},
                ${sql.participantId} AS ${sql.participantId},
                ${sql.automationId} AS ${sql.automationId},
                ${sql.sourceRevision} AS ${sql.sourceRevision},
                ${sql.sourceContent} AS ${sql.sourceContent},
                ${sql.targetContent} AS ${sql.targetContent},
                ${sql.sourceEncodedBytes} AS ${sql.sourceEncodedBytes},
                ${sql.targetEncodedBytes} AS ${sql.targetEncodedBytes}
            FROM ${sql.stageTable}
            WHERE ${sql.transitionId} = ${params.transitionId}
                AND (
                    ${sql.participantKind} > ${params.cursor.participantKind}
                    OR (
                        ${sql.participantKind} = ${params.cursor.participantKind}
                        AND ${sql.participantId} > ${params.cursor.participantId}
                    )
                )
            ORDER BY ${sql.participantKind} ASC, ${sql.participantId} ASC
            LIMIT ${limit + 1}
        `)
        : await params.tx.$queryRaw<unknown[]>(sql.prisma.sql`
            SELECT
                ${sql.id} AS ${sql.id},
                ${sql.transitionId} AS ${sql.transitionId},
                ${sql.participantKind} AS ${sql.participantKind},
                ${sql.participantId} AS ${sql.participantId},
                ${sql.automationId} AS ${sql.automationId},
                ${sql.sourceRevision} AS ${sql.sourceRevision},
                ${sql.sourceContent} AS ${sql.sourceContent},
                ${sql.targetContent} AS ${sql.targetContent},
                ${sql.sourceEncodedBytes} AS ${sql.sourceEncodedBytes},
                ${sql.targetEncodedBytes} AS ${sql.targetEncodedBytes}
            FROM ${sql.stageTable}
            WHERE ${sql.transitionId} = ${params.transitionId}
            ORDER BY ${sql.participantKind} ASC, ${sql.participantId} ASC
            LIMIT ${limit + 1}
        `);
    const stages: AccountEncryptionTransitionAutomationStoredStage[] = [];
    for (const row of rows.slice(0, limit)) {
        const stage = parseStoredStage(row);
        if (!stage || stage.transitionId !== params.transitionId) return null;
        stages.push(stage);
    }
    const last = stages.at(-1);
    return {
        stages,
        ...(rows.length > stages.length && last
            ? {
                nextCursor: {
                    participantKind: last.participantKind,
                    participantId: last.participantId,
                },
            }
            : {}),
    };
}

export async function readAccountEncryptionTransitionAutomationStagesByIdentityInTx(
    params: Readonly<{
        tx: RawStageClient;
        transitionId: string;
        identities: readonly AccountEncryptionTransitionAutomationStageCursor[];
    }>,
): Promise<readonly AccountEncryptionTransitionAutomationStoredStage[] | null> {
    if (params.identities.length === 0) return [];
    const unique = new Set(
        params.identities.map((identity) => (
            `${identity.participantKind}\u0000${identity.participantId}`
        )),
    );
    if (unique.size !== params.identities.length) return null;
    const sql = transitionAutomationStageSql();
    const idsByKind = new Map<AccountEncryptionTransitionAutomationStageCursor["participantKind"], string[]>();
    for (const identity of params.identities) {
        const list = idsByKind.get(identity.participantKind);
        if (list) list.push(identity.participantId);
        else idsByKind.set(identity.participantKind, [identity.participantId]);
    }
    const stages: AccountEncryptionTransitionAutomationStoredStage[] = [];
    for (const [participantKind, participantIds] of idsByKind) {
        for (const chunk of portableQueryChunks({ values: participantIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            const rows = await params.tx.$queryRaw<unknown[]>(sql.prisma.sql`
                SELECT
                    ${sql.id} AS ${sql.id},
                    ${sql.transitionId} AS ${sql.transitionId},
                    ${sql.participantKind} AS ${sql.participantKind},
                    ${sql.participantId} AS ${sql.participantId},
                    ${sql.automationId} AS ${sql.automationId},
                    ${sql.sourceRevision} AS ${sql.sourceRevision},
                    ${sql.sourceContent} AS ${sql.sourceContent},
                    ${sql.targetContent} AS ${sql.targetContent},
                    ${sql.sourceEncodedBytes} AS ${sql.sourceEncodedBytes},
                    ${sql.targetEncodedBytes} AS ${sql.targetEncodedBytes}
                FROM ${sql.stageTable}
                WHERE ${sql.transitionId} = ${params.transitionId}
                    AND ${sql.participantKind} = ${participantKind}
                    AND ${sql.participantId} IN (${sql.prisma.join([...chunk])})
            `);
            for (const row of rows) {
                const stage = parseStoredStage(row);
                if (!stage || stage.transitionId !== params.transitionId) return null;
                stages.push(stage);
            }
        }
    }
    return stages;
}

export type AccountEncryptionTransitionAutomationStageTargetWriteResult =
    | Readonly<{
        status: "staged";
        state: AccountEncryptionTransitionAutomationStageState;
    }>
    | Readonly<{ status: "migration_incomplete" | "stage_conflict" }>;

/**
 * Writes a previously validated bounded target batch. Each target is CASed
 * from null so a retry can only replay the same source-bound bytes; the state
 * counter advances for newly written rows only.
 */
export async function writeAccountEncryptionTransitionAutomationStageTargetsInTx(
    params: Readonly<{
        tx: RawStageClient;
        transitionId: string;
        items: readonly Readonly<{
            stage: AccountEncryptionTransitionAutomationStoredStage;
            item: AutomationAccountEncryptionTransitionStageItem;
        }>[];
    }>,
): Promise<AccountEncryptionTransitionAutomationStageTargetWriteResult> {
    const state = await readAccountEncryptionTransitionAutomationStageStateInTx(
        params.tx,
        params.transitionId,
    );
    if (!state) return { status: "migration_incomplete" };
    const sql = transitionAutomationStageSql();
    const pending: Array<Readonly<{
        candidate: (typeof params.items)[number];
        targetContent: string;
        targetEncodedBytes: bigint;
    }>> = [];
    let addedParticipantCount = 0;
    let addedRunCount = 0;
    let addedSourceBytes = 0n;
    let addedTargetBytes = 0n;
    for (const candidate of params.items) {
        if (
            candidate.stage.transitionId !== params.transitionId
            || sourceItemFromAccountEncryptionTransitionAutomationStage(candidate.stage)
                === null
        ) {
            return { status: "migration_incomplete" };
        }
        const targetContent = stageItemContent(candidate.item);
        const targetEncodedBytes =
            measureAccountEncryptionTransitionAutomationStageItemBytes(candidate.item);
        const existing = targetItemFromAccountEncryptionTransitionAutomationStage(
            candidate.stage,
        );
        if (existing) {
            if (!pluginJsonValuesEqual(existing, candidate.item)) return { status: "stage_conflict" };
            continue;
        }
        if (
            candidate.stage.targetContent !== null
            || candidate.stage.targetEncodedBytes !== null
        ) {
            return { status: "migration_incomplete" };
        }
        pending.push({ candidate, targetContent, targetEncodedBytes });
        addedParticipantCount += 1;
        if (candidate.stage.participantKind === "run") addedRunCount += 1;
        addedSourceBytes += candidate.stage.sourceEncodedBytes;
        addedTargetBytes += targetEncodedBytes;
    }
    const nextParticipantCount = state.stagedParticipantCount + addedParticipantCount;
    const nextRunCount = state.stagedRunCount + addedRunCount;
    const nextSourceBytes = state.stagedSourceBytes + addedSourceBytes;
    const nextTargetBytes = state.stagedTargetBytes + addedTargetBytes;
    if (
        !Number.isSafeInteger(nextParticipantCount)
        || !Number.isSafeInteger(nextRunCount)
        || nextParticipantCount > state.sourceParticipantCount
        || nextRunCount > state.sourceRunCount
        || nextSourceBytes > state.sourceEncodedBytes
    ) {
        return { status: "migration_incomplete" };
    }
    // Complete every non-mutating check before the first stage write. A CAS
    // miss after this point means the Account-owned transaction fence was
    // bypassed, so throw and let the enclosing transaction roll all earlier
    // target writes back rather than retaining a partial batch.
    if (pending.length > 0) {
        const seenPendingIds = new Set<string>();
        for (const pendingTarget of pending) {
            if (seenPendingIds.has(pendingTarget.candidate.stage.id)) {
                return { status: "migration_incomplete" };
            }
            seenPendingIds.add(pendingTarget.candidate.stage.id);
        }
        const now = new Date();
        for (const chunk of portableQueryChunks({ values: pending, bindingsPerValue: 5, fixedBindings: 3 })) {
            const contentCases = chunk.map((pendingTarget) =>
                sql.prisma.sql`WHEN ${pendingTarget.candidate.stage.id} THEN ${pendingTarget.targetContent}`,
            );
            const bytesCases = chunk.map((pendingTarget) =>
                sql.prisma.sql`WHEN ${pendingTarget.candidate.stage.id} THEN ${pendingTarget.targetEncodedBytes}`,
            );
            const ids = chunk.map((pendingTarget) => pendingTarget.candidate.stage.id);
            const updated = await params.tx.$executeRaw(sql.prisma.sql`
                UPDATE ${sql.stageTable}
                SET
                    ${sql.targetContent} = CASE ${sql.id} ${sql.prisma.join(contentCases, " ")} END,
                    ${sql.targetEncodedBytes} = CASE ${sql.id} ${sql.prisma.join(bytesCases, " ")} END,
                    ${sql.updatedAt} = ${now}
                WHERE ${sql.id} IN (${sql.prisma.join(ids)})
                    AND ${sql.transitionId} = ${params.transitionId}
                    AND ${sql.targetContent} IS NULL
            `);
            if (updated !== chunk.length) {
                throw new Error("Automation transition stage changed after target validation");
            }
        }
    }
    if (addedParticipantCount > 0) {
        const updated = await params.tx.$executeRaw(sql.prisma.sql`
            UPDATE ${sql.stateTable}
            SET
                ${sql.stagedParticipantCount} = ${nextParticipantCount},
                ${sql.stagedRunCount} = ${nextRunCount},
                ${sql.stagedSourceBytes} = ${nextSourceBytes},
                ${sql.stagedTargetBytes} = ${nextTargetBytes},
                ${sql.updatedAt} = ${new Date()}
            WHERE ${sql.transitionId} = ${params.transitionId}
        `);
        if (updated !== 1) {
            throw new Error("Automation transition stage state changed after target validation");
        }
    }
    return {
        status: "staged",
        state: {
            ...state,
            stagedParticipantCount: nextParticipantCount,
            stagedRunCount: nextRunCount,
            stagedSourceBytes: nextSourceBytes,
            stagedTargetBytes: nextTargetBytes,
        },
    };
}

export async function listAccountEncryptionTransitionAutomationStageIdsForCleanupInTx(
    tx: RawStageClient,
    transitionId: string,
    take: number,
): Promise<readonly string[]> {
    const sql = transitionAutomationStageSql();
    const rows = await tx.$queryRaw<unknown[]>(sql.prisma.sql`
        SELECT ${sql.id} AS ${sql.id}
        FROM ${sql.stageTable}
        WHERE ${sql.transitionId} = ${transitionId}
        ORDER BY ${sql.participantKind} ASC, ${sql.participantId} ASC
        LIMIT ${take}
    `);
    const parsed = z.array(z.strictObject({ id: z.string().check(z.uuid()) })).safeParse(rows);
    return parsed.success ? parsed.data.map((row) => row.id) : [];
}

export async function deleteAccountEncryptionTransitionAutomationStagesByIdsInTx(
    tx: RawStageClient,
    ids: readonly string[],
): Promise<number> {
    if (ids.length === 0) return 0;
    const sql = transitionAutomationStageSql();
    let deleted = 0;
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
        deleted += await tx.$executeRaw(sql.prisma.sql`
            DELETE FROM ${sql.stageTable}
            WHERE ${sql.id} IN (${sql.prisma.join([...chunk])})
        `);
    }
    return deleted;
}

export async function deleteAccountEncryptionTransitionAutomationStagesInTx(
    tx: RawStageClient,
    transitionId: string,
): Promise<number> {
    const sql = transitionAutomationStageSql();
    return await tx.$executeRaw(sql.prisma.sql`
        DELETE FROM ${sql.stageTable}
        WHERE ${sql.transitionId} = ${transitionId}
    `);
}

export async function deleteAccountEncryptionTransitionAutomationStageStateInTx(
    tx: RawStageClient,
    transitionId: string,
): Promise<number> {
    const sql = transitionAutomationStageSql();
    return await tx.$executeRaw(sql.prisma.sql`
        DELETE FROM ${sql.stateTable}
        WHERE ${sql.transitionId} = ${transitionId}
    `);
}

export async function readAccountEncryptionTransitionAutomationStagesInTx(
    tx: RawStageClient,
    transitionId: string,
): Promise<readonly AccountEncryptionTransitionAutomationStoredStage[] | null> {
    const sql = transitionAutomationStageSql();
    const rows = await tx.$queryRaw<unknown[]>(sql.prisma.sql`
        SELECT
            ${sql.id} AS ${sql.id},
            ${sql.transitionId} AS ${sql.transitionId},
            ${sql.participantKind} AS ${sql.participantKind},
            ${sql.participantId} AS ${sql.participantId},
            ${sql.automationId} AS ${sql.automationId},
            ${sql.sourceRevision} AS ${sql.sourceRevision},
            ${sql.sourceContent} AS ${sql.sourceContent},
            ${sql.targetContent} AS ${sql.targetContent},
            ${sql.sourceEncodedBytes} AS ${sql.sourceEncodedBytes},
            ${sql.targetEncodedBytes} AS ${sql.targetEncodedBytes}
        FROM ${sql.stageTable}
        WHERE ${sql.transitionId} = ${transitionId}
        ORDER BY ${sql.participantKind} ASC, ${sql.participantId} ASC
    `);
    const parsed: AccountEncryptionTransitionAutomationStoredStage[] = [];
    for (const row of rows) {
        const stage = parseStoredStage(row);
        if (!stage) return null;
        parsed.push(stage);
    }
    return parsed;
}
