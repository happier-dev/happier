import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { applySessionTurnMutation, applySessionTurnMutationInTx } from "./sessionWriteService";

describe("session turn mutations on SQLite", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-exact-turn-end-",
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
        });
    }, 120_000);

    beforeEach(() => harness.resetEnv());
    afterAll(async () => harness.close());

    it("reads only the target and latest turns when settling a historical turn", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `tag-${randomUUID()}`,
                metadata: "{}",
                latestTurnId: "latest",
                latestTurnStatus: "in_progress",
            },
        });
        await db.sessionTurn.createMany({
            data: [
                ...Array.from({ length: 64 }, (_, index) => ({
                    turnId: `history-${index}`, status: "completed", startedAt: 50n, updatedAt: 75n,
                })),
                { turnId: "target", status: "in_progress", startedAt: 100n, updatedAt: 100n },
                { turnId: "latest", status: "in_progress", startedAt: 200n, updatedAt: 200n },
            ].map(turn => ({ ...turn, sessionId: session.id })),
        });

        const rowsRead: string[] = [];
        const result = await inTx(async tx => {
            // Observe the actual rows returned by Prisma to the mutation owner.
            const measuredTx = new Proxy(tx, {
                get(target, property, receiver) {
                    if (property !== "sessionTurn") return Reflect.get(target, property, receiver);
                    return new Proxy(target.sessionTurn, {
                        get(delegate, operation, delegateReceiver) {
                            if (operation !== "findMany") return Reflect.get(delegate, operation, delegateReceiver);
                            return async (...args: Parameters<typeof delegate.findMany>) => {
                                const rows = await delegate.findMany(...args);
                                rowsRead.push(...rows.map(row => row.turnId));
                                return rows;
                            };
                        },
                    });
                },
            });
            return await applySessionTurnMutationInTx({
                tx: measuredTx,
                sessionId: session.id,
                session,
                markParticipants: false,
                mutation: {
                    v: 1,
                    sessionId: session.id,
                    mutationId: "delayed-complete",
                    turnId: "target",
                    action: "complete",
                    observedAt: 300,
                },
            });
        });

        expect(result).toMatchObject({
            didApply: false,
            reason: "stale-terminal",
            latestTurnId: "latest",
            latestTurnStatus: "in_progress",
            receipt: { turnId: "target", decision: "stale-terminal" },
        });
        expect(rowsRead).toHaveLength(2);
        expect(rowsRead).toEqual(expect.arrayContaining(["target", "latest"]));
    });

    it("re-evaluates the same exact end identity after its delayed begin commits", async () => {
        const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `tag-${randomUUID()}`,
                metadata: "{}",
            },
        });
        const turnId = `turn-${randomUUID()}`;
        const exactMutation = {
            v: 1,
            sessionId: session.id,
            mutationId: `exact-end-${randomUUID()}`,
            action: "end_session",
            turnId,
            observedAt: 200,
        } as const;

        await expect(applySessionTurnMutation({
            actorUserId: account.id,
            mutation: exactMutation,
        })).resolves.toMatchObject({
            ok: true,
            didApply: false,
            reason: "missing-turn",
            receipt: { decision: "missing-turn" },
        });
        await expect(db.sessionTurnMutationReceipt.findUnique({
            where: {
                sessionId_mutationId: {
                    sessionId: session.id,
                    mutationId: exactMutation.mutationId,
                },
            },
        })).resolves.toBeNull();

        await expect(applySessionTurnMutation({
            actorUserId: account.id,
            mutation: {
                v: 1,
                sessionId: session.id,
                mutationId: `begin-${randomUUID()}`,
                action: "begin",
                turnId,
                observedAt: 100,
            },
        })).resolves.toMatchObject({ ok: true, didApply: true });

        await expect(applySessionTurnMutation({
            actorUserId: account.id,
            mutation: exactMutation,
        })).resolves.toMatchObject({
            ok: true,
            didApply: true,
            receipt: {
                v: 1,
                sessionId: session.id,
                mutationId: exactMutation.mutationId,
                action: "end_session",
                turnId,
                observedAt: exactMutation.observedAt,
                decision: "applied",
            },
        });

        await expect(db.sessionTurn.findUniqueOrThrow({
            where: { sessionId_turnId: { sessionId: session.id, turnId } },
            select: { status: true },
        })).resolves.toEqual({ status: "cancelled" });
        await expect(db.sessionTurnMutationReceipt.findUniqueOrThrow({
            where: {
                sessionId_mutationId: {
                    sessionId: session.id,
                    mutationId: exactMutation.mutationId,
                },
            },
            select: {
                action: true,
                turnId: true,
                observedAt: true,
                decision: true,
            },
        })).resolves.toEqual({
            action: "end_session",
            turnId,
            observedAt: BigInt(exactMutation.observedAt),
            decision: "applied",
        });
    });
});
