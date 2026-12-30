import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    AccountEncryptionMigrateAutomationsInventoryResponseSchema,
    sealEncryptedDataKeyEnvelopeV1,
    SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1,
    type AccountEncryptionMigrateUnsignedRequest,
} from "@happier-dev/protocol";
import type { AutomationAccountCurrentnessWitnessV1, AvailableAutomationAccountEncryptionV1 } from "@happier-dev/protocol/automations/automationAccountCurrentnessV1";
import { createAccountScopedCryptoMaterialSnapshotV1 } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { decodeBase64, encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { sealSessionDataKeyBundleV0 } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol/machines/machineStoredContent";
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import {
    convertWorkflowRunAccountEncryptionV1,
    materializeWorkflowAcceptedSnapshotV1,
    openWorkflowAcceptedSnapshotStoredEnvelopeV1,
    openWorkflowFinalResultStoredEnvelopeV1,
    openWorkflowProgressSnapshotV1,
    parseWorkflowStoredContentEnvelopeV1,
    resolveWorkflowRunDataKeyV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowFinalResultStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
    type WorkflowInvocationLifecycleV1,
    type WorkflowInvocationPathV1,
    type WorkflowProgressEnvelopeV1,
} from "@happier-dev/protocol/workflows";

import { registerAccountEncryptionMigrateRoutes } from "@/app/api/routes/account/registerAccountEncryptionMigrateRoutes";
import { deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { serializeMachineKeyBasis } from "@/app/machines/machineSerialization";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import {
    admitWorkflowInvocations,
    admitWorkflowRun,
    commitWorkflowInvocationFact,
    getWorkflowRun,
    getWorkflowRunInvocation,
    initializeWorkflowRunExecution,
    transitionWorkflowRun,
} from "@/app/workflows/workflowRunService";
import { db } from "@/storage/db";
import { createAccountPqMigrationRecipient, signAccountPqModeConversion } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createTrustedMachineInstallation } from "@/testkit/pluginInstallationPublisherTestkit";
import { automationAccountCurrentnessSelect, deriveAutomationAccountCurrentnessWitness } from "./automationAccountCurrentness";
import { claimAutomationRun } from "./automationClaimService";

const inventoryUrl = "/v1/account/encryption/migrate/automations/inventory";

const cases = [
    { name: "skipped checker", state: "succeeded", skip: true },
    { name: "saved verdicts", state: "succeeded", large: true },
    { name: "failed", state: "failed" },
    { name: "cancelled", state: "cancelled" },
    { name: "interrupted", state: "interrupted" },
    { name: "waiting for an answer", state: "waiting_for_review" },
    { name: "fan-out", state: "succeeded", container: "parallel" },
    { name: "child Workflow", state: "succeeded", container: "workflow" },
] as const satisfies readonly {
    name: string;
    state: "succeeded" | "failed" | "cancelled" | "interrupted" | "waiting_for_review";
    skip?: true;
    large?: true;
    container?: "parallel" | "workflow";
}[];

type RunCase = (typeof cases)[number];
type Owner = Awaited<ReturnType<typeof createAccountPqMigrationRecipient>>;

async function startRun(owner: Owner, machineId: string, scenario: RunCase) {
    const accountId = owner.id;
    const runId = randomUUID();
    const rootId = randomUUID();
    const accountCurrentness = deriveAutomationAccountCurrentnessWitness(await db.account.findUniqueOrThrow({
        where: { id: accountId }, select: automationAccountCurrentnessSelect,
    }));
    if (!accountCurrentness) throw new Error("Missing Account currentness");
    const context = { accountId, runId, machineId, accountCurrentness };
    const binding = { v: 1 as const, accountId, runId };
    const runDataKey = tweetnacl.randomBytes(32);
    const crypto = { mode: "e2ee" as const, runDataKey, randomBytes: tweetnacl.randomBytes };
    const checkers = ["checker-a", "checker-b"].map(id => ({
        kind: "wait" as const, id, document: { text: "Checker result", references: [], attachments: [] },
    }));
    const container = "container" in scenario ? scenario.container : null;
    const blocks = container === "parallel" ? [{
        kind: container, id: "group", failurePolicy: "fail_stop",
        branches: checkers.map((block, ordinal) => ({ id: `branch-${ordinal}`, blocks: [block] })),
    }] : container === "workflow" ? [{ kind: container, id: "group", workflowRef: "builtin:child", input: {} }]
        : checkers;
    const materialized = await materializeWorkflowAcceptedSnapshotV1({
        definition: { version: 1, inputs: [], defaults: {}, blocks },
        context: {
            source: { kind: "inline" }, inputs: {}, machineId, executionTarget: { kind: "session" },
            workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
            origin: { kind: "direct" }, authorization: { principal: { kind: "host" } },
        },
        admission: { kind: "user" },
        effects: {
            resolveTargetAvailability: async () => true,
            readWorkflowDefinition: async () => ({
                sourceKey: "builtin:child",
                definition: { version: 1, inputs: [], defaults: {}, blocks: checkers },
            }),
        },
    });
    if (!materialized.ok) throw new Error(materialized.error.code);
    const acceptedSnapshot = materialized.snapshot;
    const recipient = projectVerifiedOtherResourceRecipientV1(owner.enrollment.binding);
    await admitWorkflowRun({
        ...context, origin: { kind: "direct" },
        acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            ...crypto, binding: { ...binding, purpose: "accepted_snapshot" }, acceptedSnapshot,
        })),
        recipientKeyEnvelopes: [{
            recipientAccountId: accountId,
            recipientContentPublicKeyFingerprint: recipient.bindingFingerprint,
            encryptedDataKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                suite: "self", purpose: "workflow-run", contentRoot: deriveAccountContentRootV2(owner.recoverySecret),
                dataKey: runDataKey, randomBytes: tweetnacl.randomBytes,
            })),
        }],
    });
    const claimed = await claimAutomationRun({ accountId, machineId, leaseDurationMs: 60_000, scope: "workflow" });
    if (claimed.run?.id !== runId) throw new Error("Workflow Run was not claimed");
    const publisher = { ...context, parentAttempt: claimed.run.attempt };

    const checkpoint = (nextSequence: number, done = false) => serializeWorkflowStoredContentEnvelopeV1(
        sealWorkflowCheckpointStoredEnvelopeV1({
            ...crypto, binding: { ...binding, purpose: "checkpoint" },
            checkpoint: { kind: "happier.workflow-checkpoint.v1", rootRecordId: rootId,
                nextSequence: String(nextSequence), frontier: { nextBlockOrdinal: done ? blocks.length : 0, paused: false } },
        }),
    );
    const progress = (recordId: string, parentRecordId: string | null, sequence: number, ordinal: number,
        invocationPath: WorkflowInvocationPathV1, blockKind: WorkflowProgressEnvelopeV1["blockKind"],
        result?: WorkflowProgressEnvelopeV1["result"],
        reading?: WorkflowProgressEnvelopeV1["reading"]) => serializeWorkflowStoredContentEnvelopeV1(
        sealWorkflowProgressStoredEnvelopeV1({
            ...crypto, binding: { ...binding, purpose: "invocation_progress", recordId, parentRecordId,
                sequence: String(sequence), memberOrdinal: String(ordinal), attempt: "0" },
            progress: { kind: "happier.workflow-progress.v1", invocationPath, blockKind,
                attempt: "0", logicalInvocationRecordId: recordId, ...(result === undefined ? {} : { result }),
                ...(reading === undefined ? {} : { reading }) },
        }),
    );
    const initialized = await initializeWorkflowRunExecution({
        ...publisher, expectedRevision: claimed.run.revision, checkpointEnvelope: checkpoint(1),
        rootInvocation: { id: rootId, contentEnvelope: progress(rootId, null, 0, 0, { blockId: "$root", scope: [] }, "root") }, rootLifecycle: "running",
    });
    return { acceptedSnapshot, binding, checkpoint, container, crypto, progress, publisher, rootId, revision: initialized.run.revision, runId };
}

async function writeRun(owner: Owner, machineId: string, scenario: RunCase) {
    const run = await startRun(owner, machineId, scenario);
    const groupId = run.container === null ? null : randomUUID();
    let revision = run.revision;
    if (groupId !== null && run.container !== null) {
        const admittedGroup = await admitWorkflowInvocations({
            ...run.publisher, expectedRevision: revision, checkpointEnvelope: run.checkpoint(2),
            invocations: [{
                id: groupId, parentRecordId: run.rootId, sequence: 1n, memberOrdinal: 0n, lifecycle: "running",
                contentEnvelope: run.progress(groupId, run.rootId, 1, 0, { blockId: "group", scope: [] }, run.container),
            }],
        });
        revision = admittedGroup.parentRevision;
    }
    const nextSequence = groupId ? 4 : 3;
    const stepParentId = groupId ?? run.rootId;
    const verdict = "large" in scenario ? "accepted ".repeat(60_000) : "accepted";
    const steps = ["checker-a", "checker-b"].map((blockId, ordinal) => {
        const id = randomUUID();
        const invocationPath: WorkflowInvocationPathV1 = { blockId, scope: run.container === "parallel"
            ? [{ kind: "branch", blockId: "group", branchId: `branch-${ordinal}` }]
            : run.container === "workflow" ? [{ kind: "workflow", blockId: "group" }] : [] };
        const skipped = "skip" in scenario && ordinal === 1;
        const lifecycle: WorkflowInvocationLifecycleV1 = skipped ? "skipped" : ordinal === 0 ? "completed" : scenario.state === "failed" ? "failed"
            : scenario.state === "cancelled" ? "cancelled" : scenario.state === "waiting_for_review" ? "waiting_for_review"
            : scenario.state === "interrupted" ? "running" : "completed";
        const result: WorkflowProgressEnvelopeV1["result"] = skipped ? undefined : lifecycle === "waiting_for_review" ? { question: "Approve this verdict?" } : { verdict };
        const reading = scenario.name === "saved verdicts" && ordinal === 0 ? {
            reading: { kind: "value", measure: "duration", value: 3.4, unit: "seconds", subject: "worker checkout",
                period: { from: 100, to: 200 }, coverage: "partial", workload: "checkout", harness: "bench",
                samples: { observed: 3, expected: 4 } },
            source: { invocation: { runId: run.runId, invocationRecordId: id, invocationAttempt: "0" },
                revision: "worker-revision", environment: "linux", runner: machineId },
        } as const satisfies WorkflowProgressEnvelopeV1["reading"] : undefined;
        return { id, invocationPath, ordinal, sequence: ordinal + (groupId ? 2 : 1), result, reading, lifecycle };
    });
    const admitted = await admitWorkflowInvocations({
        ...run.publisher, expectedRevision: revision, checkpointEnvelope: run.checkpoint(nextSequence),
        invocations: steps.map(step => ({
            id: step.id, parentRecordId: stepParentId, sequence: BigInt(step.sequence),
            memberOrdinal: BigInt(step.ordinal), lifecycle: step.lifecycle === "skipped" ? "skipped" : "admitting",
            contentEnvelope: run.progress(step.id, stepParentId, step.sequence, step.ordinal, step.invocationPath, "wait"),
        })),
    });
    revision = admitted.parentRevision;
    for (const step of steps) {
        if (step.lifecycle === "skipped") continue;
        const committed = await commitWorkflowInvocationFact({
            ...run.publisher, invocationId: step.id, invocationAttempt: 0n, expectedContentRevision: 0n,
            expectedLifecycle: "admitting", lifecycle: step.lifecycle,
            contentEnvelope: run.progress(step.id, stepParentId, step.sequence, step.ordinal, step.invocationPath, "wait", step.result, step.reading),
        });
        revision = committed.parentRevision;
    }
    const terminalLifecycle = scenario.state === "succeeded" ? "completed"
        : scenario.state === "failed" || scenario.state === "cancelled" ? scenario.state : null;
    const finalResult = scenario.state === "succeeded" ? {
        kind: "happier.workflow-final-result.v1" as const,
        result: { kind: "text" as const, value: verdict }, producerInvocation: { recordId: steps[0]!.id },
    } : null;
    await transitionWorkflowRun({
        ...run.publisher, expectedRevision: revision, state: scenario.state, checkpointEnvelope: run.checkpoint(nextSequence, terminalLifecycle !== null),
        ...(finalResult ? { resultEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            ...run.crypto, binding: { ...run.binding, purpose: "final_result" }, finalResult,
        })) } : {}),
        ...(terminalLifecycle ? {
            settleCustodyWhenClear: true,
            invocationTransitions: [...(groupId === null ? [] : [groupId]), run.rootId].map(id => ({
                id, expectedContentRevision: 0n, expectedLifecycle: "running" as const,
                lifecycle: terminalLifecycle,
            })),
        } : {}),
    });
    return { ...run, scenario, finalResult, steps };
}

describe("Account encryption migration of owner-written Workflow Runs (SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-workflow-inventory-", initEncrypt: true,
            env: {
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1",
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            },
        });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it("lists and preserves owner-written Runs through both Account mode changes", async () => {
        const owner = await createAccountPqMigrationRecipient("e2ee", 54);
        const accountId = owner.id;
        const machineId = randomUUID();
        const recipient = projectVerifiedOtherResourceRecipientV1(owner.enrollment.binding);
        const contentRoot = deriveAccountContentRootV2(owner.recoverySecret);
        const machineDataKey = tweetnacl.randomBytes(32);
        const machineKey = await sealAccountRecipientDataKey({
            purpose: "machine", recipient: { kind: "other", recipient }, dataKey: machineDataKey, randomBytes: tweetnacl.randomBytes,
        });
        const machineMetadata = { host: "workflow-test", platform: "linux", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" };
        const encryptedMetadata = encodeBase64(await sealSessionDataKeyBundleV0(machineMetadata, machineDataKey));
        await createTrustedMachineInstallation({
            accountId, machineId, installationId: randomUUID(), keyPair: tweetnacl.sign.keyPair(),
        });
        await db.machine.update({ where: { id: machineId }, data: {
            metadata: encryptedMetadata, dataEncryptionKey: decodeBase64(machineKey.encryptedDataKey),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipient.publicKey),
        } });
        const other = await createAccountPqMigrationRecipient("e2ee", 55);
        const runs: Awaited<ReturnType<typeof writeRun>>[] = [];
        for (const scenario of cases) runs.push(await writeRun(owner, machineId, scenario));

        const material = createAccountScopedCryptoMaterialSnapshotV1({
            accountEncryptionMode: "e2ee", material: { type: "legacy", secret: owner.recoverySecret, contentRoot },
        });
        const encryptionFor = (witness: AutomationAccountCurrentnessWitnessV1): AvailableAutomationAccountEncryptionV1 => {
            if (witness.mode === "plain" && witness.contentKeyFingerprint === null) {
                return { kind: "available", witness: { ...witness, mode: "plain", contentKeyFingerprint: null } };
            }
            if (witness.mode === "e2ee" && witness.contentKeyFingerprint !== null) {
                return { kind: "available", witness: { ...witness, mode: "e2ee", contentKeyFingerprint: witness.contentKeyFingerprint }, material };
            }
            throw new Error("Missing Account encryption material");
        };

        const expectReadableRuns = async (mode: "e2ee" | "plain") => {
            for (const expected of runs) {
                const { runId, binding, scenario } = expected;
                const visible = await getWorkflowRun({ accountId, runId });
                expect(visible.run.state, scenario.name).toBe(scenario.state);
                const resolved = await resolveWorkflowRunDataKeyV1({
                    encryption: encryptionFor(visible.keyCensus.ownerAccountCurrentness), census: visible.keyCensus,
                });
                if (resolved.kind !== "available") throw new Error(`${scenario.name}: ${resolved.reason}`);
                const crypto = resolved.encryption.runCrypto;
                expect(crypto.mode, scenario.name).toBe(mode);
                expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    ...crypto, binding: { ...binding, purpose: "accepted_snapshot" },
                    envelope: parseWorkflowStoredContentEnvelopeV1(visible.acceptedEnvelope),
                }), scenario.name).toEqual({ kind: "available", content: expected.acceptedSnapshot });
                if (expected.finalResult !== null) {
                    const result = openWorkflowFinalResultStoredEnvelopeV1({
                        ...crypto, binding: { ...binding, purpose: "final_result" },
                        envelope: parseWorkflowStoredContentEnvelopeV1(visible.resultEnvelope),
                    });
                    expect(result.kind, scenario.name).toBe("available");
                    if (result.kind === "available") expect(result.content, scenario.name).toEqual(expected.finalResult);
                } else {
                    expect(visible.resultEnvelope, scenario.name).toBeNull();
                }
                for (const step of expected.steps) {
                    if (step.reading) {
                        await expect(getWorkflowRunInvocation({ accountId: other.id, runId, invocationId: step.id }))
                            .rejects.toMatchObject({ code: "run_not_found" });
                    }
                    const { invocation } = await getWorkflowRunInvocation({ accountId, runId, invocationId: step.id });
                    const { id, parentRecordId, sequence, memberOrdinal, attempt, lifecycle } = invocation.index;
                    expect(lifecycle, scenario.name).toBe(step.lifecycle);
                    const progress = openWorkflowProgressSnapshotV1({
                        ...crypto, binding: { ...binding, purpose: "invocation_progress", recordId: id,
                            parentRecordId, sequence, memberOrdinal, attempt },
                        envelope: parseWorkflowStoredContentEnvelopeV1(invocation.contentEnvelope),
                    });
                    expect(progress.kind, scenario.name).toBe("available");
                    if (progress.kind === "available") {
                        expect(progress.content.invocationPath, scenario.name).toEqual(step.invocationPath);
                        expect(progress.content.result, scenario.name).toEqual(step.result);
                        expect(progress.content.reading, scenario.name).toEqual(step.reading);
                    }
                }
            }
        };

        await withAuthenticatedTestApp(registerAccountEncryptionMigrateRoutes, async app => {
            const headers = { "x-test-user-id": accountId, ...buildAccountStoredContentCompatibilityHttpHeadersV1({ v: 1, protocolVersion: 4 }) };
            for (const toMode of ["plain", "e2ee"] as const) {
                const response = await app.inject({ method: "GET", url: `${inventoryUrl}?toMode=${toMode}`, headers });
                expect(response.statusCode, response.body).toBe(200);
                const inventory = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(response.json());
                const finishedRuns = inventory.finishedRuns!.items;
                const inventoryRuns = [...inventory.runs, ...finishedRuns];
                expect(inventoryRuns.map(run => run.runId).sort()).toEqual(runs.map(run => run.runId).sort());
                const targets = await Promise.all(inventoryRuns.map(async run => {
                    const witness = run.workflow!.keyCensus.ownerAccountCurrentness;
                    const converted = await convertWorkflowRunAccountEncryptionV1({
                        accountId, homeId: owner.enrollment.binding.homeId, run, sourceEncryption: encryptionFor(witness),
                        ...(toMode === "e2ee" ? { targetAccountRecipient: recipient, targetContentRoot: contentRoot }
                            : { targetEncryption: { kind: "available" as const,
                                witness: { mode: "plain" as const, version: witness.version + 1, contentKeyFingerprint: null } } }),
                        randomBytes: tweetnacl.randomBytes,
                    });
                    return {
                        runId: run.runId, expectedRunRevision: run.expectedRunRevision, resultEnvelope: converted.resultEnvelope,
                        triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null, executionInputEnvelope: null,
                        replyContextEnvelope: null, failureDetailEnvelope: null, workflow: converted.workflow,
                    };
                }));
                const source = await db.account.findUniqueOrThrow({ where: { id: accountId } });
                const basis = serializeMachineKeyBasis(await db.machine.findUniqueOrThrow({ where: { id: machineId } }));
                const { signingKeyFingerprint, contentKeyFingerprint } = deriveAccountEncryptionMigrationKeyFingerprints(source);
                const empty = { action: "assert_empty" } as const;
                const unsigned = {
                    toMode, expectedAccountVersion: source.seq, expectedSettingsVersion: source.settingsVersion,
                    expectedSigningKeyFingerprint: signingKeyFingerprint, expectedContentKeyFingerprint: contentKeyFingerprint,
                    settingsContent: null, artifacts: empty, sessions: empty, connectedServices: empty, todos: empty,
                    reviewComments: empty, sessionOrganization: empty, pets: empty,
                    automations: { action: "migrate", templates: inventory.templates, runs: targets,
                        retainedFinishedRuns: { afterRunId: finishedRuns.at(-1)!.runId, count: 0 } },
                    machines: { action: "migrate", items: [{
                        machineId, expectedDataEncryptionKey: basis.dataEncryptionKey, expectedMetadataVersion: basis.metadataVersion,
                        expectedDaemonStateVersion: basis.daemonStateVersion, daemonState: null,
                        metadata: toMode === "plain" ? encodePlainMachineStoredContent(machineMetadata) : encryptedMetadata,
                        dataEncryptionKey: toMode === "plain" ? MACHINE_PLAIN_DATA_KEY_MARKER : machineKey.encryptedDataKey,
                        contentPublicKeyFingerprint: toMode === "plain" ? null : computeContentPublicKeyFingerprint(recipient.publicKey),
                    }] },
                } satisfies AccountEncryptionMigrateUnsignedRequest;
                const payload = toMode === "e2ee" ? await signAccountPqModeConversion(unsigned, owner) : unsigned;
                const migrated = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate", headers, payload });
                expect(migrated.statusCode, migrated.body).toBe(200);
                await expectReadableRuns(toMode);
            }
        }, { bodyLimit: SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 });
    }, 60_000);
});
