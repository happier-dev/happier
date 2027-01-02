import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import * as privacyKit from "privacy-kit";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import {
    sealWorkflowRunAcceptedEnvelopesV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows";

import { migrateAutomationAccountEncryptionInTx } from "@/app/automations/automationCrudService";
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from "@/app/automations/automationAccountCurrentness";
import { observeLazyPrismaQuery } from "@/app/changes/accountPublicationContention.testkit";
import { db, getDbProviderFromEnv, initDbMysql, initDbPostgres } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { createConversionRecipientFixture, createSignedAccountContentBinding, storeAccountPqEnrollmentFixture } from "@/testkit/accountEncryption";
import { databaseLatch } from "@/testkit/postgresAccountCursorContention";
import { materializeWorkflowAcceptedSnapshotFixture } from "@/testkit/workflowAcceptedSnapshot";

import { completeWorkflowInvocationReview, expireWorkflowInvocationWait, pauseWorkflowRun } from "./workflowRunService";

describe("dated Workflow wait publication across real database transactions", () => {
    const provider = getDbProviderFromEnv(process.env, "postgres");
    const accountIds: string[] = [];
    let connected = false;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing disposable DATABASE_URL");
        if (provider === "mysql") await initDbMysql();
        else initDbPostgres();
        await db.$connect();
        connected = true;
    });

    afterEach(async () => {
        if (accountIds.length === 0) return;
        await db.automationRun.deleteMany({ where: { accountId: { in: accountIds } } });
        await db.machine.deleteMany({ where: { accountId: { in: accountIds } } });
        await db.account.deleteMany({ where: { id: { in: accountIds } } });
        accountIds.length = 0;
    });

    afterAll(async () => { if (connected) await db.$disconnect(); });

    async function fixture() {
        const recoverySecret = tweetnacl.randomBytes(32);
        const accountBinding = createSignedAccountContentBinding(undefined, tweetnacl.sign.keyPair.fromSeed(recoverySecret));
        const account = await db.account.create({ data: { encryptionMode: "plain", ...accountBinding } });
        const accountId = account.id;
        accountIds.push(accountId);
        const { enrollment, recipient } = await createConversionRecipientFixture(accountId, recoverySecret);
        await storeAccountPqEnrollmentFixture(accountId, enrollment);
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: "{}" } });
        const runId = randomUUID();
        const rootId = randomUUID();
        const invocationId = randomUUID();
        const waitEndsAt = new Date(Date.now() + 120_000);
        const document = { text: "Decide before the date", references: [], attachments: [] };
        const wait = { waitEndsAt: waitEndsAt.toISOString() };
        const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, blocks: [{ kind: "wait", id: "wait", document, ...wait }] },
            context: { source: { kind: "inline" }, inputs: {}, machineId: machine.id,
                executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId: machine.id, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct" }, authorization: { principal: { kind: "host" } } },
        });
        const plain = { mode: "plain" as const };
        const runDataKey = tweetnacl.randomBytes(32);
        const encrypted = { mode: "e2ee" as const, runDataKey, randomBytes: tweetnacl.randomBytes };
        const accepted = (mode: typeof plain | typeof encrypted) =>
            sealWorkflowRunAcceptedEnvelopesV1({ ...mode, accountId, runId, acceptedSnapshot: snapshot });
        const progress = (mode: typeof plain | typeof encrypted, id: string, result?: string) => {
            const isRoot = id === rootId;
            return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                ...mode, binding: { v: 1, purpose: "invocation_progress", accountId, runId, recordId: id,
                    sequence: isRoot ? "0" : "1", parentRecordId: isRoot ? null : rootId,
                    memberOrdinal: "0", attempt: "0" },
                progress: { kind: "happier.workflow-progress.v1", attempt: "0", logicalInvocationRecordId: id,
                    invocationPath: { blockId: isRoot ? "$root" : "wait", scope: [] }, blockKind: isRoot ? "root" : "wait",
                    ...(isRoot ? {} : { input: { document, input: [] }, wait }),
                    ...(result === undefined ? {} : { result }) },
            }));
        };
        const { acceptedEnvelope: sourceAccepted, displayEnvelope: sourceDisplay } = accepted(plain);
        const { acceptedEnvelope: targetAccepted, displayEnvelope: targetDisplay } = accepted(encrypted);
        const plainRoot = progress(plain, rootId);
        const plainWait = progress(plain, invocationId);
        const sealedWait = progress(encrypted, invocationId);
        await db.automationRun.create({ data: { id: runId, accountId, linkedAccountId: accountId, originKind: "direct", causeKind: null,
            state: "waiting_for_review", scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending",
            workflowAcceptedSnapshotEnvelope: sourceAccepted, workflowDisplaySummaryEnvelope: sourceDisplay, executionInputEnvelope: sourceAccepted } });
        await db.workflowRunInvocation.create({ data: { id: rootId, runId, sequence: 0n, memberOrdinal: 0n,
            attempt: 0n, lifecycle: "running", contentEnvelope: plainRoot } });
        await db.workflowRunInvocation.create({ data: { id: invocationId, runId, sequence: 1n, memberOrdinal: 0n,
            attempt: 0n, parentRecordId: rootId, lifecycle: "waiting_for_review", waitEndsAt, contentEnvelope: plainWait } });
        const accountCurrentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({
            where: { id: accountId }, select: automationAccountCurrentnessSelect,
        }));
        if (!accountCurrentness) throw new Error("Missing Account witness");
        const candidate = { id: invocationId, runId, accountId, attempt: 0n, contentRevision: 0n, waitEndsAt };
        const conversion = { action: "migrate" as const, templates: [], runs: [{
            runId, expectedRunRevision: 0, triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null,
            executionInputEnvelope: targetAccepted, resultEnvelope: null, replyContextEnvelope: null, failureDetailEnvelope: null,
            workflow: { sourceAcceptedSnapshotEnvelope: sourceAccepted, acceptedSnapshotEnvelope: targetAccepted, displaySummaryEnvelope: targetDisplay,
                sourceCheckpointEnvelope: null, checkpointEnvelope: null, expectedDataEncryptionKey: null,
                recipientKeyEnvelopes: [{ recipientAccountId: accountId,
                    recipientContentPublicKeyFingerprint: recipient.bindingFingerprint,
                    encryptedDataKey: privacyKit.encodeBase64(new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
                        purpose: "workflow-run", suite: "self", dataKey: runDataKey,
                        contentRoot: deriveAccountContentRootV2(recoverySecret), randomBytes: tweetnacl.randomBytes,
                    }))),
                }],
                invocations: [
                    { id: rootId, expectedContentRevision: "0", sourceContentEnvelope: plainRoot, contentEnvelope: progress(encrypted, rootId) },
                    { id: invocationId, expectedContentRevision: "0", sourceContentEnvelope: plainWait, contentEnvelope: sealedWait },
                ] },
        }] };
        const answer = progress(plain, invocationId, "admitted before the date");
        return { accountId, runId, invocationId, accountCurrentness, candidate, conversion, recipient, answer, plainWait, sealedWait };
    }

    it.each(["answer", "pause", "conversion"] as const)("serializes expiry with %s on the publication locks", async operation => {
        const f = await fixture();
        const winnerWritten = databaseLatch();
        const expiryAtAccountLock = databaseLatch();
        const releaseWinner = databaseLatch();
        const scope = new AsyncLocalStorage<"winner" | "expiry">();
        const original = db.$transaction;
        const expiryLocks: string[] = [];
        // Hold the real winner's database transaction open before COMMIT, then
        // start expiry and record its actual ordered lock queries.
        db.$transaction = new Proxy(original, { apply(target, receiver, args: unknown[]) {
            const callback = args[0];
            const lane = scope.getStore();
            if (typeof callback !== "function" || lane === undefined) return Reflect.apply(target, receiver, args);
            return Reflect.apply(target, receiver, [async (tx: Tx) => {
                if (lane === "winner") {
                    const result: unknown = await callback(tx);
                    winnerWritten.release();
                    await releaseWinner.promise;
                    return result;
                }
                return callback(new Proxy(tx, { get(owner, property) {
                    if (property !== "$queryRawUnsafe") return Reflect.get(owner, property, owner);
                    return (query: string, ...values: unknown[]) => observeLazyPrismaQuery(owner.$queryRawUnsafe(query, ...values), () => ({
                        started() {
                            if (!query.includes("FOR ")) return;
                            if (/FROM ["`]Account["`]/.test(query)) {
                                expiryLocks.push("account");
                                expiryAtAccountLock.release();
                            }
                            if (/FROM ["`]AutomationRun["`]/.test(query)) expiryLocks.push("run");
                        },
                        settled() {},
                    }));
                } }));
            }, ...args.slice(1)]);
        } });
        const winner = scope.run("winner", async () => {
            if (operation === "answer") return completeWorkflowInvocationReview({
                ...f, invocationAttempt: 0n, expectedContentRevision: 0n, mode: "use_result", contentEnvelope: f.answer,
            });
            if (operation === "pause") return pauseWorkflowRun({ ...f, expectedRevision: 0 });
            return inTx(async tx => {
                const converted = await migrateAutomationAccountEncryptionInTx({ tx, accountId: f.accountId, toMode: "e2ee",
                    directive: f.conversion, targetAccountRecipient: f.recipient });
                expect(converted).toEqual({ status: "applied" });
                await tx.account.update({ where: { id: f.accountId }, data: { encryptionMode: "e2ee" } });
            });
        });
        void winner.catch(() => {});
        let expiry: Promise<boolean> | undefined;
        try {
            await Promise.race([winnerWritten.promise, winner]);
            expiry = scope.run("expiry", () => expireWorkflowInvocationWait(f.candidate, f.candidate.waitEndsAt));
            await Promise.race([expiryAtAccountLock.promise, expiry]);
            expect(expiryLocks).toEqual(["account"]);
        } finally {
            releaseWinner.release();
            await Promise.allSettled([winner, expiry]);
            db.$transaction = original;
        }
        await winner;
        expect(expiryLocks.slice(0, 2)).toEqual(["account", "run"]);
        expect(await expiry).toBe(operation === "pause");
        if (operation === "conversion") {
            const converted = await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: f.invocationId } });
            expect(converted).toMatchObject({ lifecycle: "waiting_for_review", contentEnvelope: f.sealedWait });
            await expect(expireWorkflowInvocationWait({
                ...f.candidate, contentRevision: converted.contentRevision,
            }, f.candidate.waitEndsAt)).resolves.toBe(true);
        }
        expect(await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: f.invocationId } })).toMatchObject({
            lifecycle: operation === "answer" ? "completed" : "skipped",
            contentEnvelope: operation === "answer" ? f.answer : operation === "conversion" ? f.sealedWait : f.plainWait,
            waitEndsAt: f.candidate.waitEndsAt,
        });
        expect(await db.automationRun.findUniqueOrThrow({ where: { id: f.runId } }))
            .toMatchObject({ state: operation === "pause" ? "paused" : "queued" });
    }, 60_000);
});
