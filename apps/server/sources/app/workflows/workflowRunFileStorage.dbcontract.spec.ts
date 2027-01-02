import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sealWorkflowInvocationFilmStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import type { WorkflowInvocationFilmV1 } from "@happier-dev/protocol/workflows/workflowProgressV1";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearAutomationRunHistory } from "@/app/automations/automationCrudService";
import { deleteAccountForErasure } from "@/app/plugins/data/accountDataErase";
import { readPrivateFile, writePrivateFile } from "@/storage/blob/files";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { inTx } from "@/storage/inTx";
import { checkArtifactStorageBudgetInTx, readArtifactBytesByAccountInTx, readArtifactStorageUsageInTx } from "@/app/artifacts/artifactStorageService";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { deleteWorkflowRun } from "./workflowRunService";
import { writeWorkflowRunFilm } from "./workflowRunFileService";

describe("private Workflow Run file storage", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "workflow-run-file-deletion-", initAuth: true, initEncrypt: true, initFiles: true,
        });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    async function seedRun(withAutomation: boolean) {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        const automation = withAutomation ? await db.automation.create({
            data: { accountId, name: "Test Run history", templateCiphertext: "{}", targetType: null },
        }) : null;
        const now = new Date();
        const run = await db.automationRun.create({
            data: {
                accountId, linkedAccountId: accountId, automationId: automation?.id,
                originKind: withAutomation ? "automation" : "direct",
                causeKind: withAutomation ? "manual" : null, causeOccurredAt: withAutomation ? now : null,
                scheduledAt: now, dueAt: now, finishedAt: now,
                state: "failed", workflowCustodyState: "settled", workflowAcceptedSnapshotEnvelope: "unopened private content",
            },
        });
        const id = randomUUID();
        const storageKey = `private/workflow-runs/${run.id}/${id}`;
        const bytes = Uint8Array.of(7, 11, 13);
        await writePrivateFile(storageKey, bytes);
        await db.workflowRunFile.create({
            data: { id, runId: run.id, storageKey, encryptionMode: "plain", storedSizeBytes: BigInt(bytes.length) },
        });
        await expect(readPrivateFile(storageKey)).resolves.toEqual(bytes);
        return { accountId, run, storageKey, automationId: automation?.id };
    }

    it('charges retained private Run files to the Account storage budget', async () => {
        harness.resetEnv({ HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES: '10' });
        const [{ id: accountId }, { id: otherAccountId }] = await Promise.all([0, 1].map(() => db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        })));
        const now = new Date();
        await db.automationRun.create({ data: {
            accountId, linkedAccountId: accountId, originKind: 'direct', causeKind: null, scheduledAt: now, dueAt: now, finishedAt: now,
            state: 'failed', workflowCustodyState: 'settled', workflowAcceptedSnapshotEnvelope: 'unopened private content',
            privateFiles: { create: { id: randomUUID(), storageKey: randomUUID(), encryptionMode: 'plain', storedSizeBytes: 9n } },
        } });
        const usage = await inTx(tx => readArtifactStorageUsageInTx(tx, accountId));
        expect(usage).toMatchObject({ usedBytes: 9, limitBytes: 10 });
        expect(await inTx(tx => readArtifactBytesByAccountInTx(tx, [accountId, otherAccountId])))
            .toEqual(new Map([[accountId, 9]]));
        const append = (nextBodyBytes: number) => inTx(tx => checkArtifactStorageBudgetInTx(tx, {
            accountId, freshCreate: true, nextKind: null, nextHeaderBytes: 0, nextBodyBytes,
        }));
        expect(await append(1)).toBeNull();
        expect(await append(2)).toMatchObject({ error: 'quota_exceeded', budget: 'account', limitBytes: 10, usedBytes: 11 });
    });

    it("announces each saved recording of an ended Run, also while others are saved and the Account changes", async () => {
        harness.resetEnv();
        const { accountId, run } = await seedRun(false);
        const directory = await mkdtemp(join(tmpdir(), "workflow-run-film-"));
        try {
            const bytes = Uint8Array.of(2, 3, 5, 7);
            const sha256 = createHash("sha256").update(bytes).digest("hex");
            const films = await Promise.all([0, 1, 2].map(async index => {
                const invocationId = randomUUID();
                const seal = (film: WorkflowInvocationFilmV1) => serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({
                    mode: "plain", binding: { v: 1, purpose: "invocation_film", accountId, runId: run.id, recordId: invocationId }, film }));
                await db.workflowRunInvocation.create({ data: { id: invocationId, runId: run.id, sequence: BigInt(index), memberOrdinal: BigInt(index),
                    lifecycle: "failed", contentEnvelope: "unopened private content" } });
                const saving = seal({ status: "saving" });
                const target = { accountId, runId: run.id, invocationId };
                expect(await writeWorkflowRunFilm({ ...target, upload: { publisherMachineId: "machine-film", parentAttempt: run.attempt, filmEnvelope: saving } })).toBe("saved");
                const fileId = randomUUID();
                const tempPath = join(directory, fileId);
                await writeFile(tempPath, bytes);
                return () => writeWorkflowRunFilm({ ...target, upload: { publisherMachineId: "machine-film", parentAttempt: run.attempt, previousEnvelope: saving,
                    filmEnvelope: seal({ status: "kept", chapters: [], download: { blobId: fileId, mime: "video/mp4", sizeBytes: bytes.length, sha256 } }),
                    file: { id: fileId, t: "plain", storedSizeBytes: bytes.length } } }, { tempPath, sizeBytes: bytes.length, sha256 });
            }));
            const entityId = `workflow-run:${run.id}`;
            expect(await db.accountChange.count({ where: { accountId, entityId } })).toBe(0);
            const settled = await Promise.all([...films.map(save => save()),
                ...[0, 1, 2].map(() => inTx(tx => markAccountChanged(tx, { accountId, kind: "account", entityId: randomUUID() })))]);
            expect(settled.slice(0, films.length)).toEqual(["saved", "saved", "saved"]);
            expect(await db.accountChange.count({ where: { accountId, entityId } })).toBe(1);
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    it("deletes private bytes with a single Run", async () => {
        const { accountId, run, storageKey } = await seedRun(false);
        await expect(deleteWorkflowRun({ accountId, runId: run.id, expectedRevision: run.revision }))
            .resolves.toMatchObject({ deleted: true });
        await expect(readPrivateFile(storageKey)).rejects.toThrow();
    });

    it("deletes private bytes when Workflow history is cleared", async () => {
        const { accountId, automationId, storageKey } = await seedRun(true);
        await expect(clearAutomationRunHistory({ accountId, automationId: automationId! }))
            .resolves.toEqual({ status: "cleared", clearedRuns: 1 });
        await expect(readPrivateFile(storageKey)).rejects.toThrow();
    });

    it("deletes private bytes when the owning Account is erased", async () => {
        const { accountId, storageKey } = await seedRun(false);
        await expect(deleteAccountForErasure({ accountId })).resolves.toMatchObject({ status: "deleted" });
        await expect(readPrivateFile(storageKey)).rejects.toThrow();
    });
});
