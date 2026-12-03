import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import * as logModule from "@/utils/logging/log";

import {
    createConnectionWorker,
    createRuntimeControllerWorker,
    executeHostedWorkerJobWithSecret,
    isPurposeAllowedForWorkerClass,
} from "./hostedWorkerExecution";

function encodePlainV1(resourceId: string, name: string, value: string, allowHostedWorkerUse = true): string {
    return encodeSensitiveContentForAtRestStorage({
        contentMode: "plain",
        keyPath: ["storage", "saved_secret_resource", resourceId, "v1"],
        content: {
            t: "plain",
            v: {
                v: 1,
                name,
                kind: "token",
                value,
                allowHostedWorkerUse,
            },
        },
        contentSchema: SavedSecretResourceStoredContentV1Schema,
    });
}

describe("hostedWorkerExecution (narrow-privilege worker classes)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-hosted-worker-exec-",
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it("enforces strict least-privilege separation between runtime_controller and connection_worker", () => {
        expect(isPurposeAllowedForWorkerClass("runtime_controller", "cloud_machine_wake")).toBe(true);
        expect(isPurposeAllowedForWorkerClass("runtime_controller", "hosted_home_provision")).toBe(true);
        expect(isPurposeAllowedForWorkerClass("runtime_controller", "webhook_ingress")).toBe(false);
        expect(isPurposeAllowedForWorkerClass("runtime_controller", "channel_status_notice")).toBe(false);
        expect(isPurposeAllowedForWorkerClass("runtime_controller", "voice_provider")).toBe(false);

        expect(isPurposeAllowedForWorkerClass("connection_worker", "webhook_ingress")).toBe(true);
        expect(isPurposeAllowedForWorkerClass("connection_worker", "channel_status_notice")).toBe(true);
        expect(isPurposeAllowedForWorkerClass("connection_worker", "cloud_machine_wake")).toBe(false);
        expect(isPurposeAllowedForWorkerClass("connection_worker", "hosted_home_provision")).toBe(false);
        expect(isPurposeAllowedForWorkerClass("connection_worker", "api_deploy")).toBe(false);
        expect(isPurposeAllowedForWorkerClass("connection_worker", "voice_provider")).toBe(false);
    });

    it("isolates secret access by worker class, propagates Lane 4 typed refusals, and never leaks plaintext into audit logs", async () => {
        const owner = await db.account.create({
            data: { publicKey: `pk-owner-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        const outsider = await db.account.create({
            data: { publicKey: `pk-outsider-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });

        const cloudCredId = `sec-cloud-${randomUUID().slice(0, 8)}`;
        const telegramCredId = `sec-tg-${randomUUID().slice(0, 8)}`;
        const noOptInId = `sec-noopt-${randomUUID().slice(0, 8)}`;

        await db.savedSecretResource.createMany({
            data: [
                {
                    id: cloudCredId,
                    ownerAccountId: owner.id,
                    displayName: "Hetzner Cloud Token",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV1(cloudCredId, "Hetzner Cloud Token", "hetzner-master-secret-999", true),
                },
                {
                    id: telegramCredId,
                    ownerAccountId: owner.id,
                    displayName: "Telegram Bot Token",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV1(telegramCredId, "Telegram Bot Token", "123456:telegram-secret-abc", true),
                },
                {
                    id: noOptInId,
                    ownerAccountId: owner.id,
                    displayName: "Local Only Token",
                    kind: "token",
                    encryptionMode: "plain",
                    revision: 1,
                    storedContent: encodePlainV1(noOptInId, "Local Only Token", "never-hosted-secret", false),
                },
            ],
        });

        const logSpy = vi.spyOn(logModule, "log");
        const runtimeWorker = createRuntimeControllerWorker();
        const connectionWorker = createConnectionWorker();

        // 1. Runtime controller CAN execute with cloud_machine_wake secret.
        const wakeResult = await runtimeWorker.runWithSecret({
            service: "always_on",
            purpose: "cloud_machine_wake",
            jobId: "job-wake-1",
            idempotencyKey: "wake:run-1",
            requesterAccountId: owner.id,
            resourceId: cloudCredId,
            expectedRevision: 1,
            bindingId: "bind-cloud-1",
            authorizedBinding: { bindingId: "bind-cloud-1", resourceId: cloudCredId, resourceRevision: 1 },
            run: async ({ secret }) => ({ wokeWithLength: secret.secretValue.length }),
        });
        expect(wakeResult).toEqual({ ok: true, value: { wokeWithLength: "hetzner-master-secret-999".length } });

        // 2. Connection worker CAN execute with webhook_ingress secret.
        const tgResult = await connectionWorker.runWithSecret({
            service: "always_on",
            purpose: "webhook_ingress",
            jobId: "job-tg-1",
            idempotencyKey: "tg:update:42",
            requesterAccountId: owner.id,
            resourceId: telegramCredId,
            expectedRevision: 1,
            bindingId: "bind-tg-1",
            authorizedBinding: { bindingId: "bind-tg-1", resourceId: telegramCredId, resourceRevision: 1 },
            run: async ({ secret }) => ({ matched: secret.secretValue === "123456:telegram-secret-abc" }),
        });
        expect(tgResult).toEqual({ ok: true, value: { matched: true } });

        // 3. Cross-class privilege escalation is blocked fail-closed BEFORE secret read.
        const handlerSpy = vi.fn();
        const crossClassRuntime = await executeHostedWorkerJobWithSecret({
            workerClass: "runtime_controller",
            service: "always_on",
            purpose: "webhook_ingress",
            jobId: "job-bad-1",
            idempotencyKey: "bad:1",
            requesterAccountId: owner.id,
            resourceId: telegramCredId,
            expectedRevision: 1,
            bindingId: "bind-tg-1",
            authorizedBinding: { bindingId: "bind-tg-1", resourceId: telegramCredId, resourceRevision: 1 },
            run: handlerSpy,
        });
        expect(crossClassRuntime).toEqual({ ok: false, error: "worker_class_purpose_forbidden" });

        const crossClassConnection = await executeHostedWorkerJobWithSecret({
            workerClass: "connection_worker",
            service: "always_on",
            purpose: "cloud_machine_wake",
            jobId: "job-bad-2",
            idempotencyKey: "bad:2",
            requesterAccountId: owner.id,
            resourceId: cloudCredId,
            expectedRevision: 1,
            bindingId: "bind-cloud-1",
            authorizedBinding: { bindingId: "bind-cloud-1", resourceId: cloudCredId, resourceRevision: 1 },
            run: handlerSpy,
        });
        expect(crossClassConnection).toEqual({ ok: false, error: "worker_class_purpose_forbidden" });
        expect(handlerSpy).not.toHaveBeenCalled();

        // 4. Lane 4 typed refusals pass through unchanged (outsider + non-opted-in secret).
        const outsiderRes = await connectionWorker.runWithSecret({
            service: "always_on",
            purpose: "channel_status_notice",
            jobId: "job-outsider-1",
            idempotencyKey: "out:1",
            requesterAccountId: outsider.id,
            resourceId: telegramCredId,
            expectedRevision: 1,
            bindingId: "bind-tg-1",
            authorizedBinding: { bindingId: "bind-tg-1", resourceId: telegramCredId, resourceRevision: 1 },
            run: handlerSpy,
        });
        expect(outsiderRes).toEqual({ ok: false, error: "resource_not_found" });

        const noOptInRes = await connectionWorker.runWithSecret({
            service: "always_on",
            purpose: "channel_status_notice",
            jobId: "job-noopt-1",
            idempotencyKey: "noopt:1",
            requesterAccountId: owner.id,
            resourceId: noOptInId,
            expectedRevision: 1,
            bindingId: "bind-noopt-1",
            authorizedBinding: { bindingId: "bind-noopt-1", resourceId: noOptInId, resourceRevision: 1 },
            run: handlerSpy,
        });
        expect(noOptInRes).toEqual({ ok: false, error: "hosted_worker_use_not_allowed" });
        expect(handlerSpy).not.toHaveBeenCalled();

        // 5. Plaintext secrets never appear anywhere in audit log emissions.
        const serializedLogs = JSON.stringify(logSpy.mock.calls);
        expect(serializedLogs).not.toContain("hetzner-master-secret-999");
        expect(serializedLogs).not.toContain("123456:telegram-secret-abc");
        expect(serializedLogs).not.toContain("never-hosted-secret");
        expect(serializedLogs).toContain("hosted-worker-execution");
        logSpy.mockRestore();
    });
});
