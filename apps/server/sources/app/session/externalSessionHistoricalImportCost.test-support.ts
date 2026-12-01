import { randomUUID } from "node:crypto";
import {
    EXTERNAL_SESSION_OPERATION_SOCKET_MAX_BATCH_ITEMS_V1,
    makeExternalSessionHistoricalImportBatchIdV1,
} from "@happier-dev/protocol/sessions/external/operationActionsV1";
import { createSessionToolOutputBindingV1 } from "@happier-dev/protocol/sessions/messages/sessionToolOutputBindingV1";
import { expect } from "vitest";

import { executeExternalSessionHistoricalImportCommand } from "@/app/session/externalSessionHistoricalImportCommand";
import { HISTORICAL_IMPORT_TRANSCRIPT_OBSERVATION_PROVENANCE, writeHistoricalSessionMessageBatch } from "@/app/session/sessionTranscriptWrite";
import { db } from "@/storage/db";
import { createDbMaintenanceClient, onDbClientQuery } from "@/storage/prisma";

function countBatchStatements(statements: readonly string[]) {
    const queries = statements.map(query => query.replace(/["`]/g, ""));
    const reads = queries.filter(query => /^SELECT\b.*\bFROM\s+(?:\w+\.)?SessionMessage\b/is.test(query)).length;
    const inserts = queries.filter(query => /^INSERT INTO (?:\w+\.)?SessionMessage\b/i.test(query)).length;
    const allocations = queries.filter(query => /^UPDATE (?:\w+\.)?Session SET .*\bseq\s*=/is.test(query)).length;
    const dml = queries.filter(query => /^(?:SELECT|INSERT|UPDATE|DELETE|WITH)\b/i.test(query));
    const shapes = dml.map(query => {
        const [, verb, table] = /^(SELECT).*?\bFROM\s+(?:\w+\.)?(\w+)/is.exec(query)
            ?? /^(INSERT INTO|UPDATE|DELETE FROM)\s+(?:\w+\.)?(\w+)/i.exec(query) ?? [];
        if (verb === "SELECT" && table === "Session") {
            if (/FOR NO KEY UPDATE/i.test(query)) return "SELECT Session fence";
            if (/\bencryptionMode\b/i.test(query)) return "SELECT Session transcript admission";
        }
        if (verb === "SELECT" && table === "SessionMessage") {
            return /\bWHERE\b[\s\S]*\blocalId\b/i.test(query)
                ? "SELECT SessionMessage deduplication"
                : "SELECT SessionMessage readback";
        }
        if (verb === "UPDATE" && table === "Session" && /\bseq\s*=/i.test(query)) return "UPDATE Session sequence";
        return verb ? `${verb} ${table}` : query.split(/\s/, 1)[0];
    });
    const transitionIndex = shapes.lastIndexOf("UPDATE Session");
    const ownerReads = shapes.slice(transitionIndex + 1).filter(shape => shape === "SELECT Session").length;
    const admissions = shapes.filter(shape => shape === "SELECT Session transcript admission").length;
    const dedupeReads = shapes.filter(shape => shape === "SELECT SessionMessage deduplication").length;
    const jobReads = shapes.filter(shape => shape === "SELECT SessionSystemRecord").length;
    return { total: dml.length, admissions, reads, dedupeReads, allocations, inserts, ownerReads, jobReads, shapes };
}

export async function assertExternalSessionHistoricalImportBatchCost(provider: "sqlite" | "postgres"): Promise<void> {
    const measured = await createDbMaintenanceClient(provider, undefined, { log: [{ emit: "event", level: "query" }] });
    const originalTransaction = db.$transaction;
    const statements: string[] = [];
    onDbClientQuery(measured, ({ query }) => statements.push(query));
    // Observe real SQL on the disposable database through the same provider client.
    db.$transaction = new Proxy(originalTransaction, { apply(_target, _receiver, args) {
        return Reflect.apply(measured.$transaction, measured, args);
    } });
    try {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const nonInsertStatementCounts: number[] = [];
        for (const size of [1, EXTERNAL_SESSION_OPERATION_SOCKET_MAX_BATCH_ITEMS_V1]) {
            const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: "{}",
                encryptionMode: "plain", currentStorageState: "machine_only" } });
            const existing = { localId: "history:existing", sidechainId: null, messageRole: "user" as const,
                content: { t: "plain" as const, v: { text: "existing" } } };
            const seeded = await writeHistoricalSessionMessageBatch({ sessionId: session.id, storagePolicy: "optional",
                items: [{ ...existing, transcriptObservationProvenance: HISTORICAL_IMPORT_TRANSCRIPT_OBSERVATION_PROVENANCE }] });
            expect(seeded).toMatchObject({ ok: true, firstSeq: 1 });
            const claim = { sessionId: session.id, operationId: randomUUID(), operationClaimId: randomUUID() };
            const execute = async (command: unknown) => await executeExternalSessionHistoricalImportCommand({
                actorUserId: account.id, transportMachineId: "machine-import-cost", command,
                limits: { maxItems: EXTERNAL_SESSION_OPERATION_SOCKET_MAX_BATCH_ITEMS_V1, maxSerializedBytes: 512 * 1024 },
            });
            const base = { v: 1, claim, expectedRevision: 0 } as const;
            expect(await execute({ ...base, kind: "begin", expectedPriorStableStorage: { state: "machine_only" } }))
                .toMatchObject({ kind: "ready" });
            const toolOutputPart = { t: "plain", v: { v: 1, fields: { stdout: "part" }, textBlocks: [] } } as const;
            const fresh = Array.from({ length: size }, (_, index) => {
                const localId = `history:${size - index}`;
                const stored = { localId, sidechainId: index % 2 === 0 ? "child" : null, messageRole: "agent" as const,
                    content: { t: "plain" as const, v: { text: `row ${index}` } },
                    ...(index % 2 === 0 ? { sourceCreatedAtMs: 1_000 + index } : {}),
                };
                if (size === 1 || index !== 0) return stored;
                return {
                    ...stored, toolOutputPart, usageTimingV1: { v: 1, minMs: 1_000, maxMs: 1_000 },
                    content: { t: "plain" as const, v: {
                        role: "agent", content: { type: "acp", data: { type: "tool-result", callId: "tool", output: {} } },
                        meta: { happierToolOutputV1: createSessionToolOutputBindingV1(session.id, localId, toolOutputPart) },
                    } },
                };
            });
            // One existing row arrives first in the large request. Its sequence and ownership must survive replay and discard.
            const items = size === 1 ? fresh : [existing, ...fresh.slice(0, -1)];
            const batch = { ...base, kind: "batch", batchId: makeExternalSessionHistoricalImportBatchIdV1(items.map(item => item.localId)), items };
            const expected = size === 1 ? fresh : fresh.slice(0, -1);
            statements.length = 0;
            const accepted = await execute(batch);
            const cost = countBatchStatements(statements);
            console.info("Historical import SQL", JSON.stringify({ provider, newRows: expected.length, ...cost }));
            nonInsertStatementCounts.push(cost.total - cost.inserts);
            expect(accepted).toMatchObject({ kind: "batch_accepted", acceptedThroughServerSeq: 1 + expected.length });
            expect.soft(cost).toMatchObject({ admissions: 1, reads: 2, dedupeReads: 1, allocations: 1, ownerReads: 0, jobReads: 1 });
            // Prisma splits the maximum-size batch to stay under SQLite's bind limit.
            expect.soft(cost.inserts).toBeGreaterThan(0);
            expect.soft(cost.inserts).toBeLessThanOrEqual(provider === "sqlite" ? 4 : 1);
            statements.length = 0;
            expect(await execute(batch)).toEqual(accepted);
            const replayCost = countBatchStatements(statements);
            console.info("Historical import replay SQL", JSON.stringify({ provider, items: items.length, ...replayCost }));
            expect.soft(replayCost).toMatchObject({ admissions: 1, reads: 1, dedupeReads: 1, allocations: 0, inserts: 0, jobReads: 1 });
            expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { seq: true } }))
                .toEqual({ seq: 1 + expected.length });
            const rows = await db.sessionMessage.findMany({ where: { sessionId: session.id }, orderBy: { seq: "asc" },
                select: { localId: true, seq: true, sidechainId: true, sourceCreatedAt: true } });
            expect(rows).toEqual([
                { localId: existing.localId, seq: 1, sidechainId: null, sourceCreatedAt: null },
                ...expected.map((item, index) => ({ localId: item.localId, seq: 2 + index, sidechainId: item.sidechainId,
                    sourceCreatedAt: item.sourceCreatedAtMs === undefined ? null : new Date(item.sourceCreatedAtMs) })),
            ]);
            if (size > 1) {
                expect(await db.sessionMessage.findUniqueOrThrow({
                    where: { sessionId_localId: { sessionId: session.id, localId: fresh[0].localId } },
                    select: { usageTimingV1: true, toolOutputBytes: true },
                })).toMatchObject({ usageTimingV1: { v: 1, minMs: 1_000, maxMs: 1_000 }, toolOutputBytes: expect.any(Uint8Array) });
            }
            expect(await execute({ ...base, kind: "discard" })).toMatchObject({ kind: "discarded" });
            expect(await db.sessionMessage.findMany({ where: { sessionId: session.id }, select: { localId: true, seq: true } }))
                .toEqual([{ localId: existing.localId, seq: 1 }]);
        }
        expect(nonInsertStatementCounts[1]).toBe(nonInsertStatementCounts[0]);
    } finally {
        db.$transaction = originalTransaction;
        await measured.$disconnect();
    }
}
