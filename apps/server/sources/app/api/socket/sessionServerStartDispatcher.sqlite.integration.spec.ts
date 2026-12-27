import { randomBytes, randomUUID } from "node:crypto";

import {
    admitAccountWritePolicy,
    AutomationRunCauseSchema,
    createAccountScopedCryptoMaterialSnapshotV1,
    deriveAutomationOccurrenceKeyV1,
    deriveSessionCreationTagV1,
    sealAccountScopedBlobCiphertext,
    serializeAutomationRunExecutionRecipeV1,
    type AutomationRunExecutionRecipeV1,
    type SessionServerStartDispatchRequestV1,
} from "@happier-dev/protocol";
import type { Server } from "socket.io";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { fetchAutomationAccountCurrentnessWitnessTx } from "@/app/automations/automationAccountCurrentness";
import { encodeAutomationRunCause } from "@/app/automations/automationRunCauseCodec";
import { cancelAutomationRun } from "@/app/automations/automationRunService";
import { admitManagedWakeOriginInTx, readHomeStartWakeTargetsInTx } from "@/app/machines/managed/managedWake";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

import {
    createSessionServerStartAutomationIngress,
    createSessionServerStartDaemonDispatcher,
} from "./sessionServerStartDispatcher";
import type { RpcAckResponseEmitter, RpcForwardTargetGuard } from "./rpc/_types";

function sessionStartRecipe(
    targetMachineId: string,
    template: AutomationRunExecutionRecipeV1["template"] = { t: "plain", v: { v: 1, prompt: "Start the Automation Session." } },
): string {
    const serialized = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template,
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server-1", machineId: targetMachineId },
                directory: { kind: "path", path: "/workspace" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
        assignmentMachineIds: [targetMachineId],
    });
    if (serialized.kind !== "available") {
        throw new Error("Expected strict Session-start recipe fixture");
    }
    return serialized.serialized;
}

function sessionStartSuccess(sessionId: string, targetMachineId: string) {
    return {
        type: "success" as const,
        disposition: "created" as const,
        sessionId,
        executionTarget: { serverId: "server-1", machineId: targetMachineId },
        organizationPlacement: { folderId: null, tagIds: [] },
        initialInput: { status: "notRequested" as const },
    };
}

async function seedCrossMachineRun() {
    const suffix = randomUUID();
    const sourceMachineId = `source-${suffix}`;
    const targetMachineId = `target-${suffix}`;
    const targetMachineInstallationId = `installation-${suffix}`;
    const account = await db.account.create({
        data: { encryptionMode: "plain" },
        select: { id: true },
    });
    await db.machine.create({
        data: { id: sourceMachineId, accountId: account.id, metadata: "{}" },
    });
    await db.machine.create({
        data: {
            id: targetMachineId,
            accountId: account.id,
            metadata: "{}",
            installationId: targetMachineInstallationId,
            operationProtocolCapabilities: { sessionSpawn: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        },
    });
    const recipe = sessionStartRecipe(targetMachineId);
    const automation = await db.automation.create({
        data: {
            accountId: account.id,
            name: `Session ingress retention ${suffix}`,
            enabled: true,
            targetType: "new_session",
            templateCiphertext: recipe,
            templateVersion: 1,
            triggers: {
                create: {
                    kind: "schedule",
                    scheduleKind: "interval",
                    everyMs: 120_000,
                },
            },
        },
        select: { id: true, triggers: { select: { id: true, revision: true } } },
    });
    const trigger = automation.triggers[0]!;
    const scheduledFor = new Date(Date.now() - 60_000);
    const cause = AutomationRunCauseSchema.parse({
        kind: "trigger",
        triggerId: trigger.id,
        triggerRevision: trigger.revision,
        triggerKind: "schedule",
        occurrenceKey: deriveAutomationOccurrenceKeyV1({
            triggerId: trigger.id,
            evidence: {
                v: 1,
                kind: "schedule",
                scheduledFor: scheduledFor.getTime(),
            },
        }),
        occurredAt: scheduledFor.getTime(),
        evidence: { scheduledFor: scheduledFor.getTime() },
    });
    const run = await db.automationRun.create({
        data: {
            automationId: automation.id,
            accountId: account.id, linkedAccountId: account.id,
            state: "running",
            ...encodeAutomationRunCause(cause),
            scheduledAt: scheduledFor,
            dueAt: new Date(Date.now() - 30_000),
            startedAt: new Date(Date.now() - 20_000),
            claimedByMachineId: sourceMachineId,
            leaseExpiresAt: new Date(Date.now() + 30_000),
            attempt: 1,
            executionInputEnvelope: recipe,
        },
        select: { id: true },
    });

    return {
        account,
        automation,
        cause,
        run,
        sourceMachineId,
        targetMachineId,
        targetMachineInstallationId,
    };
}

async function createCanonicalSession(params: Awaited<ReturnType<typeof seedCrossMachineRun>>) {
    return await db.session.create({
        data: {
            accountId: params.account.id,
            tag: deriveSessionCreationTagV1({
                callerCreationNamespace: `automation:${params.automation.id}`,
                creationKey: `automation-run:${params.run.id}`,
            }),
            metadata: "{}",
        },
        select: { id: true },
    });
}

function ingressRequest(runId: string) {
    return {
        v: 1 as const,
        kind: "session.serverStart.ingress" as const,
        runId,
        attempt: 1,
        requestEnvelope: { t: "plain" as const, v: { opaqueToServer: true } },
    };
}

async function dispatchRequestFor(
    seeded: Awaited<ReturnType<typeof seedCrossMachineRun>>,
): Promise<SessionServerStartDispatchRequestV1> {
    const accountCurrentness = await inTx(async (tx) =>
        await fetchAutomationAccountCurrentnessWitnessTx(tx, seeded.account.id),
    );
    if (accountCurrentness === null) {
        throw new Error("Expected plain Account currentness");
    }
    return {
        v: 1,
        kind: "session.serverStart.dispatch",
        target: {
            accountId: seeded.account.id,
            machineId: seeded.targetMachineId,
            machineInstallationId: seeded.targetMachineInstallationId,
        },
        start: {
            automationId: seeded.automation.id,
            runId: seeded.run.id,
            attempt: 1,
            claimedByMachineId: seeded.sourceMachineId,
            cause: seeded.cause,
            accountCurrentness,
            requestEnvelope: { t: "plain", v: { opaqueToServer: true } },
        },
    };
}

function exactTargetSocket(
    seeded: Awaited<ReturnType<typeof seedCrossMachineRun>>,
): RpcAckResponseEmitter {
    return {
        id: `socket-${seeded.targetMachineId}`,
        data: {
            clientType: "machine-scoped",
            machineId: seeded.targetMachineId,
            verifiedMachineInstallationId: seeded.targetMachineInstallationId,
        },
        timeout: () => ({ emitWithAck: async () => ({}) }),
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

describe("Session server-start Automation ingress on SQLite", () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${"e".repeat(32)}`;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-session-server-start-ingress-",
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.session.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it("retains a target-committed Session when cancellation beats the discarded outer ACK", async () => {
        const seeded = await seedCrossMachineRun();
        const committedSession = await createCanonicalSession(seeded);
        const forwardStarted = deferred<void>();
        const targetResult = deferred<ReturnType<typeof sessionStartSuccess>>();
        const ingress = createSessionServerStartAutomationIngress({
            forward: async () => {
                forwardStarted.resolve();
                return await targetResult.promise;
            },
        });
        const sourceAck = ingress({
            accountId: seeded.account.id,
            sourceMachineId: seeded.sourceMachineId,
            request: ingressRequest(seeded.run.id),
        });

        await forwardStarted.promise;
        // The seeded Run is running, so the refined canonical cancellation
        // settles it outcome-uncertain; the committed Session still retains
        // its exact canonical identity.
        await expect(cancelAutomationRun({
            accountId: seeded.account.id,
            runId: seeded.run.id,
        })).resolves.toEqual(expect.objectContaining({ state: "outcome_uncertain" }));
        targetResult.resolve(sessionStartSuccess(committedSession.id, seeded.targetMachineId));

        // The caller never observes this promise until after the durable
        // assertion below: it models the source Socket ACK being dropped.
        await vi.waitFor(async () => {
            await expect(db.automationRun.findUniqueOrThrow({
                where: { id: seeded.run.id },
                select: { state: true, producedSessionId: true },
            })).resolves.toEqual({ state: "outcome_uncertain", producedSessionId: committedSession.id });
        });
        await expect(sourceAck).resolves.toEqual(expect.objectContaining({
            v: 1,
            kind: "result",
            result: expect.objectContaining({ type: "success", sessionId: committedSession.id }),
        }));
    });

    it("retains a Session committed after cancellation before the outer ACK can be observed", async () => {
        const seeded = await seedCrossMachineRun();
        const forwardStarted = deferred<void>();
        const targetResult = deferred<ReturnType<typeof sessionStartSuccess>>();
        const ingress = createSessionServerStartAutomationIngress({
            forward: async () => {
                forwardStarted.resolve();
                return await targetResult.promise;
            },
        });
        const sourceAck = ingress({
            accountId: seeded.account.id,
            sourceMachineId: seeded.sourceMachineId,
            request: ingressRequest(seeded.run.id),
        });

        await forwardStarted.promise;
        await expect(cancelAutomationRun({
            accountId: seeded.account.id,
            runId: seeded.run.id,
        })).resolves.toEqual(expect.objectContaining({ state: "outcome_uncertain" }));
        const committedSession = await createCanonicalSession(seeded);
        targetResult.resolve(sessionStartSuccess(committedSession.id, seeded.targetMachineId));

        await vi.waitFor(async () => {
            await expect(db.automationRun.findUniqueOrThrow({
                where: { id: seeded.run.id },
                select: { state: true, producedSessionId: true },
            })).resolves.toEqual({ state: "outcome_uncertain", producedSessionId: committedSession.id });
        });
        await expect(sourceAck).resolves.toEqual(expect.objectContaining({
            v: 1,
            kind: "result",
            result: expect.objectContaining({ type: "success", sessionId: committedSession.id }),
        }));
    });

    it.each([true, false])("returns a retryable offline result without a stray wake hint (wake enabled: %s)", async (wakeOnAcceptedMessage) => {
        const seeded = await seedCrossMachineRun();
        const provider = { pluginId: "fixture.compute", localId: "vm" };
        const managed = await db.managedMachine.create({
            data: {
                homeId,
                custodianAccountId: seeded.account.id,
                enrolledMachineId: seeded.targetMachineId,
                presetId: randomUUID(),
                presetRevision: 1,
                admittedActionRequestId: randomUUID(),
                admittedInput: {},
                allocation: "bound",
                creationState: "active",
                desired: "stop",
                wakeOnAcceptedMessage,
                launch: {
                    contentEncryptionMode: "plain",
                    content: { t: "plain", v: { v: 1, name: "Sleeping computer", funding: { kind: "home", size: "small" } } },
                    recipients: [],
                },
                resource: { contributionRef: provider, schemaVersion: 1, value: {} },
                retention: { kind: "until-delete" },
                observation: { observedAt: 1, availability: "present", power: "stopped", storage: "retained" },
            },
        });
        const revision = 7;
        await db.automationRun.update({
            where: { id: seeded.run.id },
            data: { revision, assignments: { create: { machineId: seeded.targetMachineId } } },
        });
        let reachableSessionId: string | undefined;
        const forward = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: async () => reachableSessionId === undefined
                ? { ok: false, error: "RPC method not available" }
                : { ok: true, result: sessionStartSuccess(reachableSessionId, seeded.targetMachineId) },
        });
        const ingress = createSessionServerStartAutomationIngress({ forward });
        const submission = {
            accountId: seeded.account.id,
            sourceMachineId: seeded.sourceMachineId,
            request: ingressRequest(seeded.run.id),
        };
        await expect(ingress(submission)).resolves.toMatchObject({
            result: { type: "error", code: "target_unavailable", retryable: true },
        });

        await expect(inTx(tx => readHomeStartWakeTargetsInTx(tx, { homeId, machineIds: [seeded.targetMachineId] }))).resolves.toEqual([]);
        await expect(inTx(tx => admitManagedWakeOriginInTx(tx, {
            row: managed,
            target: {
                homeId, managedId: managed.id, enrolledMachineId: seeded.targetMachineId,
                expectedIntentRevision: managed.intentRevision, reason: "admitted-work",
                origin: { kind: "workflow-assignment", runId: seeded.run.id, revision, assignment: { machineId: seeded.targetMachineId } },
            },
        }))).rejects.toMatchObject({ code: "admission_unavailable" });
        await expect(db.accountChange.findFirst({ where: { accountId: seeded.account.id, entityId: managed.id } })).resolves.toBeNull();

        const session = await createCanonicalSession(seeded);
        reachableSessionId = session.id;
        await expect(ingress(submission)).resolves.toMatchObject({
            result: { type: "success", sessionId: session.id },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: seeded.run.id },
            select: { producedSessionId: true },
        })).resolves.toEqual({ producedSessionId: session.id });
    });

    it("stamps the admitted E2EE envelope and refuses plain or wrong-purpose input at ingress", async () => {
        const seeded = await seedCrossMachineRun();
        const binding = createSignedAccountContentBinding();
        const material = createAccountScopedCryptoMaterialSnapshotV1({
            accountEncryptionMode: "e2ee",
            material: { type: "legacy", secret: new Uint8Array(32).fill(31) },
        });
        const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null });
        await db.account.update({
            where: { id: seeded.account.id },
            data: { encryptionMode: "e2ee", ...binding },
        });
        await db.automationRun.update({
            where: { id: seeded.run.id },
            data: {
                executionInputEnvelope: sessionStartRecipe(seeded.targetMachineId, {
                    t: "encrypted",
                    c: sealAccountScopedBlobCiphertext({
                        writePolicy, kind: "automation_template_payload", material: material.material,
                        payload: { v: 1, prompt: "Start an encrypted Session." },
                        randomBytes,
                    }),
                }),
            },
        });
        const forward = vi.fn(async (_dispatch: unknown) => ({
            type: "error", code: "target_unavailable", retryable: true,
        } as const));
        const ingress = createSessionServerStartAutomationIngress({ forward });
        const submit = (requestEnvelope: SessionServerStartDispatchRequestV1["start"]["requestEnvelope"]) => ingress({
            accountId: seeded.account.id,
            sourceMachineId: seeded.sourceMachineId,
            request: { ...ingressRequest(seeded.run.id), requestEnvelope },
        });
        const encryptedEnvelope = (kind: "automation_session_start_request" | "automation_trigger_definition") => ({
            t: "encrypted" as const,
            c: sealAccountScopedBlobCiphertext({ writePolicy, kind, material: material.material, payload: { opaqueToServer: true }, randomBytes }),
        });
        const envelope = encryptedEnvelope("automation_session_start_request");
        await submit(envelope);
        expect(forward).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            target: {
                accountId: seeded.account.id,
                machineId: seeded.targetMachineId,
                machineInstallationId: seeded.targetMachineInstallationId,
            },
            start: expect.objectContaining({
                automationId: seeded.automation.id,
                runId: seeded.run.id,
                attempt: 1,
                claimedByMachineId: seeded.sourceMachineId,
                cause: seeded.cause,
                accountCurrentness: expect.objectContaining({ mode: "e2ee", contentKeyFingerprint: expect.any(String) }),
                requestEnvelope: envelope,
            }),
        }), undefined);

        forward.mockClear();
        for (const invalidEnvelope of [
            ingressRequest(seeded.run.id).requestEnvelope,
            encryptedEnvelope("automation_trigger_definition"),
        ]) {
            await expect(submit(invalidEnvelope)).resolves.toMatchObject({
                result: { type: "error", code: "target_unavailable", retryable: true },
            });
        }
        expect(forward).not.toHaveBeenCalled();
    });

    it.each([
        {
            name: "the user cancels the Run",
            moveRun: async (seeded: Awaited<ReturnType<typeof seedCrossMachineRun>>) => {
                // A running Run settles outcome-uncertain under canonical
                // cancellation; the pre-submit guard must still refuse it.
                await expect(cancelAutomationRun({
                    accountId: seeded.account.id,
                    runId: seeded.run.id,
                })).resolves.toEqual(expect.objectContaining({ state: "outcome_uncertain" }));
            },
        },
        {
            name: "the claim moves to another machine",
            moveRun: async (seeded: Awaited<ReturnType<typeof seedCrossMachineRun>>) => {
                await db.automationRun.update({
                    where: { id: seeded.run.id },
                    data: { claimedByMachineId: seeded.targetMachineId },
                });
            },
        },
        {
            name: "the Run advances to a later attempt",
            moveRun: async (seeded: Awaited<ReturnType<typeof seedCrossMachineRun>>) => {
                await db.automationRun.update({
                    where: { id: seeded.run.id },
                    data: { attempt: 2 },
                });
            },
        },
        {
            name: "the claim lease expires",
            moveRun: async (seeded: Awaited<ReturnType<typeof seedCrossMachineRun>>) => {
                await db.automationRun.update({
                    where: { id: seeded.run.id },
                    data: { leaseExpiresAt: new Date(Date.now() - 1_000) },
                });
            },
        },
    ])("never submits the Session start when $name after ingress derivation", async ({ moveRun }) => {
        const seeded = await seedCrossMachineRun();
        const request = await dispatchRequestFor(seeded);
        const target = exactTargetSocket(seeded);
        const operation = vi.fn(async () => ({ emitted: true }));
        const forwardRpc = vi.fn(async (params: Readonly<{
            targetGuard?: RpcForwardTargetGuard;
        }>) => {
            const targetGuard = params.targetGuard;
            if (!targetGuard) throw new Error("Expected the exact-machine target guard");
            // The dispatch is derived and the exact target is selected. The Run
            // stops being current here, before the target operation is submitted.
            await moveRun(seeded);
            // Discovery only selects the machine; the one currentness check comes right before submission.
            await expect(targetGuard.filterTargets([target])).resolves.toEqual([target]);
            await expect(targetGuard.runOperation({
                target,
                operation,
                readLatestTarget: async () => target,
            })).resolves.toEqual({ status: "unavailable" });
            return { ok: false as const, error: "target unavailable" };
        });
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
        });

        await expect(dispatcher(request)).resolves.toEqual({
            type: "error",
            code: "target_unavailable",
            retryable: true,
        });
        expect(operation).not.toHaveBeenCalled();
        const forward = vi.fn();
        const ingress = createSessionServerStartAutomationIngress({ forward });
        await expect(ingress({
            accountId: seeded.account.id,
            sourceMachineId: seeded.sourceMachineId,
            request: ingressRequest(seeded.run.id),
        })).resolves.toMatchObject({ result: { code: "target_unavailable" } });
        expect(forward).not.toHaveBeenCalled();
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: seeded.run.id },
            select: { producedSessionId: true },
        })).resolves.toEqual({ producedSessionId: null });
    });

    it("submits the Session start after an unrelated Account publication while the derived Run claim stays current", async () => {
        const seeded = await seedCrossMachineRun();
        const request = await dispatchRequestFor(seeded);
        await inTx(async tx => {
            await markAccountChanged(tx, { accountId: seeded.account.id, kind: "kv", entityId: "unrelated-start-write" });
        });
        const target = exactTargetSocket(seeded);
        const operation = vi.fn(async () => sessionStartSuccess("session-current", seeded.targetMachineId));
        const forwardRpc = vi.fn(async (params: Readonly<{
            targetGuard?: RpcForwardTargetGuard;
        }>) => {
            const targetGuard = params.targetGuard;
            if (!targetGuard) throw new Error("Expected the exact-machine target guard");
            await expect(targetGuard.filterTargets([target])).resolves.toEqual([target]);
            const guarded = await targetGuard.runOperation({
                target,
                operation,
                readLatestTarget: async () => target,
            });
            if (guarded.status !== "current") throw new Error("Expected a current guarded operation");
            return { ok: true as const, result: guarded.value };
        });
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
        });

        let accountReads = 0;
        const stopObserving = observeSqliteRequests({ before: query => {
            if (query.model === 'Account' && query.action === 'findUnique') accountReads += 1;
        } });
        try {
            await expect(dispatcher(request)).resolves.toEqual(
                sessionStartSuccess("session-current", seeded.targetMachineId),
            );
            expect(operation).toHaveBeenCalledTimes(1);
            expect(accountReads).toBe(0);
        } finally {
            stopObserving();
        }
    });

    it("does not submit when the exact target withdraws sessionSpawn after ingress derivation", async () => {
        const seeded = await seedCrossMachineRun();
        const request = await dispatchRequestFor(seeded);
        const target = exactTargetSocket(seeded);
        const operation = vi.fn(async () => sessionStartSuccess("must-not-submit", seeded.targetMachineId));
        const forwardRpc = vi.fn(async (params: Readonly<{ targetGuard?: RpcForwardTargetGuard }>) => {
            const targetGuard = params.targetGuard;
            if (!targetGuard) throw new Error("Expected the exact-machine target guard");
            await expect(targetGuard.runOperation({ target, operation, readLatestTarget: async () => target }))
                .resolves.toEqual({ status: "unavailable" });
            return { ok: false as const, error: "target unavailable" };
        });
        const dispatcher = createSessionServerStartDaemonDispatcher({
            io: {} as Server,
            forwardRpc: forwardRpc as never,
        });

        await db.machine.update({
            where: { id: seeded.targetMachineId },
            data: {
                operationProtocolCapabilities: {},
                operationProtocolCapabilitiesRevision: 2,
            },
        });

        await expect(dispatcher(request)).resolves.toEqual({
            type: "error",
            code: "target_unavailable",
            retryable: true,
        });
        expect(forwardRpc).toHaveBeenCalledTimes(1);
        expect(operation).not.toHaveBeenCalled();
    });
});
