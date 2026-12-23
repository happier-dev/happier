import { randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import tweetnacl from "tweetnacl";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { decodeBase64, encodeBase64, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from "@happier-dev/protocol";
import type { MachineSessionSecretGrantV1 } from "@happier-dev/protocol/deployments/machineSecretGrantV1";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { SavedSecretResourceStoredContentV1Schema } from "@happier-dev/protocol/account/settings/savedSecretResourceContentV1";
import { deriveAccountMlDsa65PublicKey } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { signMachineInstallationBindingV1 } from "@happier-dev/protocol/machines/identity/machineInstallationBindingV1";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import {
    replaceManagedMachinePresetLaunchNameV1,
    sealManagedMachinePresetContentV1,
} from "@happier-dev/protocol/machines/managed/managedMachinePresetContentV1";
import { createSavedSecretResourceInTx } from "@/app/account/savedSecrets/savedSecretResourceService";
import { machineSecretGrantStorageKey } from "@/app/deployments/environmentSecretGrantRepository";
import { encodeSensitiveContentForAtRestStorage } from "@/app/encryption/sensitiveContentAtRestStorage";
import {
    sealHostedTeardownCopyDataKey,
} from "@/app/machines/managed/hostedMachineCleanup";
import { storeOpaquePresetLaunch } from "@/app/machines/managed/managedRows";
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { accessSessionSecretGrantsInTx } from "@/app/session/secretGrants/sessionSecretGrants";
import { writeHistoricalSessionMessageBatchInTx } from "@/app/session/sessionTranscriptWrite";
import { deriveSessionSystemRecordAddressKeys } from "@/app/session/systemRecords/sessionSystemRecordAddressKeys";
import { encodeSessionSystemRecordRevision } from "@/app/session/systemRecords/sessionSystemRecordRevision";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";

function delay(ms: number) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function median(values: number[]) {
    const s = [...values].sort((a, b) => a - b);
    return Number(s[Math.floor(s.length / 2)]!.toFixed(3));
}

describe("W87 Server Session Create, Sandbox & Approvals P5 cost contracts", () => {
    const homeId = "srv_w87_p5_test_home_001";
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "w87-sess-sbox-p5-",
            initAuth: true,
            initEncrypt: true,
            env: {
                HAPPIER_SERVER_IDENTITY_ID: homeId,
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
    }, 180_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness.resetDbTables([
            () => db.machineSecretGrant.deleteMany(),
            () => db.sessionMessage.deleteMany(),
            () => db.sessionSystemRecord.deleteMany(),
            () => db.hostedSandboxLease.deleteMany(),
            () => db.managedMachine.deleteMany(),
            () => db.savedSecretResource.deleteMany(),
            () => db.accessKey.deleteMany(),
            () => db.session.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("W4: batches N=12 MachineSecretGrant updates in accessSessionSecretGrantsInTx into 1 SQL UPDATE while preserving untouched sessions and single-row parity", async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" }, select: { id: true } });
        const keys = tweetnacl.sign.keyPair();
        const installationXWingSeed = randomBytes(32);
        const installationXWingPublicKey = (await createXWingDraft11Recipient(installationXWingSeed)).publicKey;
        const recoverySecret = randomBytes(32);
        const accountMlDsa65Pk = Buffer.from(await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret))).toString("base64url");
        const installationBinding = await signMachineInstallationBindingV1({
            payload: {
                v: 1, homeId: await getOrCreateServerIdentityId(), accountId: account.id,
                machineId: "machine-w87-w4", installationId: "installation-w87-w4",
                installationEd25519Pk: Buffer.from(keys.publicKey).toString("base64url"),
                installationXWingPk: Buffer.from(installationXWingPublicKey).toString("base64url"),
            },
            recoverySecret, accountMlDsa65Pk, randomBytes,
        });
        const machine = await db.machine.create({
            data: {
                id: "machine-w87-w4",
                accountId: account.id,
                accessClass: "restricted",
                metadata: encodePlainMachineStoredContent({
                    host: "machine-w87-w4", platform: "linux", happyCliVersion: "test",
                    homeDir: "/home/test", happyHomeDir: "/home/test/.happier",
                }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
                installationId: "installation-w87-w4",
                installationPublicKey: Buffer.from(keys.publicKey),
                installationBinding,
                installationXWingPublicKey: Buffer.from(installationXWingPublicKey),
            },
        });
        const session = await db.session.create({
            data: { accountId: account.id, tag: "session-w87-w4", encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        const untouchedSession = await db.session.create({
            data: { accountId: account.id, tag: "session-w87-w4-other", encryptionMode: "plain", metadata: "{}" },
            select: { id: true },
        });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: session.id, data: "binding" } });
        await db.accessKey.create({ data: { accountId: account.id, machineId: machine.id, sessionId: untouchedSession.id, data: "binding" } });

        const N = 12;
        const initialGrants: MachineSessionSecretGrantV1[] = [];
        const updatedGrants: MachineSessionSecretGrantV1[] = [];
        for (let i = 0; i < N; i++) {
            const resId = `res-w87-${i}`;
            await inTx(tx => createSavedSecretResourceInTx(tx, {
                accountId: account.id, resourceId: resId, displayName: `Token ${i}`, kind: "token",
                encryptionMode: "plain",
                storedContent: { t: "plain", v: { v: 1, name: `Token ${i}`, kind: "token", value: `val-${i}` } },
            }));
            initialGrants.push({
                v: 1, kind: "session", sessionId: session.id, machineId: machine.id, installationId: "installation-w87-w4",
                credential: { kind: "savedSecret", resourceId: resId, resourceRevision: 1 },
                sealedContent: `old-sealed-${i}`,
            });
            updatedGrants.push({
                v: 1, kind: "session", sessionId: session.id, machineId: machine.id, installationId: "installation-w87-w4",
                credential: { kind: "savedSecret", resourceId: resId, resourceRevision: 1 },
                sealedContent: `new-sealed-${i}`,
            });
        }
        // Seed initial rows + a refresh envelope that MUST be cleared to null, plus an untouched row on another session.
        for (const grant of initialGrants) {
            const c = grant.credential;
            await db.machineSecretGrant.create({
                data: {
                    subjectKey: machineSecretGrantStorageKey(grant),
                    kind: "session", sessionId: grant.sessionId, machineId: grant.machineId, installationId: grant.installationId,
                    resourceId: c.kind === "savedSecret" ? c.resourceId : undefined,
                    resourceRevision: c.kind === "savedSecret" ? c.resourceRevision : undefined,
                    contentEnvelope: grant.sealedContent,
                    accountRefreshEnvelope: "stale-refresh-envelope",
                },
            });
        }
        const untouchedGrant: MachineSessionSecretGrantV1 = {
            v: 1, kind: "session", sessionId: untouchedSession.id, machineId: machine.id, installationId: "installation-w87-w4",
            credential: { kind: "savedSecret", resourceId: "res-w87-0", resourceRevision: 1 },
            sealedContent: "untouched-sealed",
        };
        await db.machineSecretGrant.create({
            data: {
                subjectKey: machineSecretGrantStorageKey(untouchedGrant),
                kind: "session", sessionId: untouchedGrant.sessionId, machineId: untouchedGrant.machineId, installationId: untouchedGrant.installationId,
                resourceId: "res-w87-0", resourceRevision: 1,
                contentEnvelope: "untouched-sealed", accountRefreshEnvelope: "keep-untouched-refresh",
            },
        });

        const publishOnce = async (suffix: string) => {
            const batch = updatedGrants.map((g, i) => ({ ...g, sealedContent: `new-sealed-${suffix}-${i}` }));
            let updateSqlCount = 0;
            const stop = observeSqliteRequests({
                before: (req) => {
                    if (req.model === "MachineSecretGrant" && (req.action === "updateOne" || req.action === "updateMany")) {
                        updateSqlCount += 1;
                    } else if (req.action === "executeRaw" && JSON.stringify(req.args).includes("MachineSecretGrant")) {
                        updateSqlCount += 1;
                    }
                },
            });
            const t0 = performance.now();
            const res = await inTx(tx => accessSessionSecretGrantsInTx(tx, { accountId: account.id, presentUserIssuer: true }, {
                operation: "set", sessionId: session.id, machineId: machine.id, installationId: "installation-w87-w4",
                grants: batch,
            })).finally(stop);
            return { res, updateSqlCount, elapsed: performance.now() - t0 };
        };

        await publishOnce("warmup");
        const times: number[] = [];
        let lastUpdateCount = 0;
        for (let i = 0; i < 5; i++) {
            const out = await publishOnce(`r${i}`);
            expect(out.res.ok).toBe(true);
            times.push(out.elapsed);
            lastUpdateCount = out.updateSqlCount;
        }
        console.log("W87_BENCH_W4=" + JSON.stringify({ medianMs: median(times), updateSqlCount: lastUpdateCount, n: N, samples: times.map(t => Number(t.toFixed(2))) }));

        // Behavioral parity: all 12 rows updated with exact contentEnvelope & accountRefreshEnvelope === null
        const rows = await db.machineSecretGrant.findMany({ where: { sessionId: session.id } });
        expect(rows).toHaveLength(N);
        for (let i = 0; i < N; i++) {
            const key = machineSecretGrantStorageKey(updatedGrants[i]!);
            const row = rows.find(r => r.subjectKey === key);
            expect(row?.contentEnvelope).toBe(`new-sealed-r4-${i}`);
            expect(row?.accountRefreshEnvelope).toBeNull();
        }
        // Untouched session row remains completely unchanged
        const untouchedRow = await db.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey(untouchedGrant) } });
        expect(untouchedRow?.contentEnvelope).toBe("untouched-sealed");
        expect(untouchedRow?.accountRefreshEnvelope).toBe("keep-untouched-refresh");

        // Negative/single-row parity: single-row update works identically
        const singleRes = await inTx(tx => accessSessionSecretGrantsInTx(tx, { accountId: account.id, presentUserIssuer: true }, {
            operation: "set", sessionId: session.id, machineId: machine.id, installationId: "installation-w87-w4",
            grants: [{ ...updatedGrants[0]!, sealedContent: "single-only-update" }],
        }));
        expect(singleRes.ok).toBe(true);
        const singleRow = await db.machineSecretGrant.findUnique({ where: { subjectKey: machineSecretGrantStorageKey(updatedGrants[0]!) } });
        expect(singleRow?.contentEnvelope).toBe("single-only-update");

        // Cost contract: N=12 updates collapse to 1 batched SQL UPDATE (was 12)
        expect(lastUpdateCount).toBe(1);
    });

    it("W5: batches N=12 surfaceItemReference lookups in writeSessionTranscriptBatchInTx into 1 SessionSystemRecord SELECT while filtering unacknowledged revisions", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" },
        });
        const N = 12;
        const revisions: Array<{ itemId: string; revision: string }> = [];
        for (let i = 0; i < N; i++) {
            const itemId = `surface-item-${i}`;
            const item = {
                v: 1, destination: "transcript", title: `Card ${i}`, frame: "frameless",
                height: { mode: "auto", fallback: "regular" },
                source: { kind: "declarative", document: { version: 1, root: { kind: "markdown", text: `Body ${i}` } } },
            };
            const record = await db.sessionSystemRecord.create({
                data: {
                    accountId: owner.id, sessionId: session.id, ownerKind: "host", pluginId: null,
                    namespace: "surface", kind: "item.v1", localId: itemId, version: 1,
                    ...deriveSessionSystemRecordAddressKeys({ ownerKind: "host", pluginId: null, namespace: "surface", localId: itemId }),
                    content: { t: "plain", v: item },
                },
            });
            revisions.push({ itemId, revision: encodeSessionSystemRecordRevision(record) });
        }

        const runBatch = async (prefix: string) => {
            const items = revisions.map(({ itemId, revision }, idx) => ({
                localId: `${prefix}-msg-${idx}`,
                sidechainId: null,
                messageRole: "agent" as const,
                content: { t: "plain" as const, v: { role: "agent", content: { type: "text", text: `msg-${idx}` } } },
                surfaceItemReference: {
                    v: 1 as const,
                    references: [{
                        v: 1 as const,
                        itemId,
                        // Last item uses an unacknowledged future revision to prove fail-closed filtering!
                        itemRevision: idx === N - 1 ? `${revision.split(":")[0]}:99` : revision,
                        sourceAddress: { serverId: "home", sessionId: session.id },
                        sourceItemId: itemId,
                        sourceItemRevision: idx === N - 1 ? `${revision.split(":")[0]}:99` : revision,
                    }],
                },
            }));
            let sysRecSelects = 0;
            const stop = observeSqliteRequests({
                before: (req) => {
                    if (req.model === "SessionSystemRecord" && (req.action === "findFirst" || req.action === "findMany" || req.action === "findUnique")) {
                        sysRecSelects += 1;
                    }
                },
            });
            const t0 = performance.now();
            const res = await inTx(tx => writeHistoricalSessionMessageBatchInTx(tx, {
                sessionId: session.id,
                storagePolicy: "optional",
                writeAuthority: "hosted",
                items,
            })).finally(stop);
            return { res, sysRecSelects, elapsed: performance.now() - t0 };
        };

        await runBatch("warmup");
        const times: number[] = [];
        let lastSelectCount = 0;
        let lastRes: Awaited<ReturnType<typeof runBatch>>["res"] | undefined;
        for (let i = 0; i < 5; i++) {
            const out = await runBatch(`r${i}`);
            expect(out.res.ok).toBe(true);
            times.push(out.elapsed);
            lastSelectCount = out.sysRecSelects;
            lastRes = out.res;
        }
        console.log("W87_BENCH_W5=" + JSON.stringify({ medianMs: median(times), sysRecSelects: lastSelectCount, n: N, samples: times.map(t => Number(t.toFixed(2))) }));

        // Behavioral parity: first N-1 items kept their admitted surfaceItemReference; last item (unacknowledged revision 99) was filtered out!
        if (!lastRes || !lastRes.ok) throw new Error("expected ok");
        const insertedIds = lastRes.insertedMessages.map(m => m.id);
        const persisted = await db.sessionMessage.findMany({
            where: { id: { in: insertedIds } },
            orderBy: { seq: "asc" },
            select: { localId: true, surfaceItemReference: true },
        });
        expect(persisted).toHaveLength(N);
        for (let i = 0; i < N - 1; i++) {
            expect(persisted[i]?.surfaceItemReference).toMatchObject({ v: 1, references: [{ itemId: `surface-item-${i}` }] });
        }
        expect(persisted[N - 1]?.surfaceItemReference).toBeNull();

        // Cost contract: N=12 surface item references resolved in 1 batched SessionSystemRecord SELECT (was 12)
        expect(lastSelectCount).toBe(1);
    });

    it("W8: fans out Account erasure teardown across N=5 hosted sandboxes concurrently while preserving partial-failure pending semantics", async () => {
        const seedAccountWithSandboxes = async (count: number) => {
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const secretResourceId = randomUUID();
            await db.savedSecretResource.create({
                data: {
                    id: secretResourceId, ownerAccountId: account.id, displayName: "E2B Key",
                    kind: "token", encryptionMode: "plain", revision: 1,
                    storedContent: encodeSensitiveContentForAtRestStorage({
                        contentMode: "plain",
                        keyPath: ["storage", "saved_secret_resource", secretResourceId, "v1"],
                        contentSchema: SavedSecretResourceStoredContentV1Schema,
                        content: {
                            t: "plain",
                            v: {
                                v: 1, name: "E2B Key", kind: "token", value: "e2b-secret-w87",
                                hostedWorkerConsents: [{ service: "always_on", purpose: "cloud_machine_wake" }],
                            },
                        },
                    }),
                },
            });
            const managedIdBySandboxId = new Map<string, string>();
            for (let i = 0; i < count; i++) {
                const presetId = randomUUID();
                const managedId = randomUUID();
                const sandboxId = `sbx-w87-${randomUUID().slice(0, 8)}`;
                managedIdBySandboxId.set(sandboxId, managedId);
                const launch = {
                    provider: { pluginId: "happier.machine.e2b", localId: "sandbox" },
                    schemaVersion: 1 as const,
                    name: `Sandbox ${i}`,
                    choices: { templateId: "base", timeoutSeconds: 300 },
                };
                const authored = sealManagedMachinePresetContentV1({
                    presetId, mode: "plain",
                    content: { v: 1, name: `Sandbox ${i}`, launch },
                });
                const boundContent = replaceManagedMachinePresetLaunchNameV1({
                    presetId, mode: "plain", content: authored.content, launchName: launch.name,
                    nativeResult: {
                        kind: "bound",
                        resource: {
                            origin: "created",
                            contributionRef: { pluginId: "happier.machine.e2b", localId: "sandbox" },
                            schemaVersion: 1,
                            value: { sandboxId, managedId, timeoutSeconds: 300 },
                        },
                    },
                })!;
                const admittedActionRequestId = randomUUID();
                await db.managedMachine.create({
                    data: {
                        id: managedId, homeId, custodianAccountId: account.id,
                        controllerMachineId: null, controllerInstallationId: null,
                        admittedActionRequestId,
                        admittedInput: {},
                        launch: storeOpaquePresetLaunch({ contentEncryptionMode: "plain", content: boundContent, recipients: [...authored.recipients] }),
                        retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false,
                        presetId, presetRevision: 1, presetConfigurationRevision: 1, presetSetupRevision: 1,
                        allocation: "bound",
                        bootstrapCredentialRef: { kind: "shared_resource", resourceId: secretResourceId, resourceRevision: 1 },
                    },
                });
            }
            return { account, managedIdBySandboxId };
        };

        const runErase = async (latencyMs: number, failSandboxIndex?: number) => {
            const { account, managedIdBySandboxId } = await seedAccountWithSandboxes(5);
            const sandboxIds = [...managedIdBySandboxId.keys()];
            const failId = failSandboxIndex !== undefined ? sandboxIds[failSandboxIndex] : undefined;
            const deleted = new Set<string>();
            let inFlight = 0;
            let maxInFlight = 0;
            const originalFetch = globalThis.fetch;
            globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
                const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
                const method = (init?.method ?? "GET").toUpperCase();
                if (url.origin !== "https://api.e2b.app") return originalFetch(input, init);
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                try {
                    if (latencyMs > 0) await delay(latencyMs);
                    const match = /^\/(?:v2\/)?sandboxes\/([^/]+)$/.exec(url.pathname);
                    if (match) {
                        const sbxId = match[1]!;
                        if (sbxId === failId) return new Response(JSON.stringify({ message: "provider busy" }), { status: 503 });
                        if (method === "DELETE") { deleted.add(sbxId); return new Response(null, { status: 204 }); }
                        if (method === "GET") {
                            if (deleted.has(sbxId)) return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
                            return Response.json({ sandboxID: sbxId, state: "running", endAt: new Date(Date.now() + 300_000).toISOString(), envdAccessToken: "guest-token", metadata: { "happier-managed-id": managedIdBySandboxId.get(sbxId) ?? "" } });
                        }
                    }
                    if (url.pathname === "/v2/sandboxes" && method === "GET") {
                        return Response.json([...managedIdBySandboxId.entries()]
                            .filter(([id]) => !deleted.has(id))
                            .map(([sandboxID, managedId]) => ({ sandboxID, metadata: { "happier-managed-id": managedId } })));
                    }
                    return new Response(null, { status: 404 });
                } finally {
                    inFlight -= 1;
                }
            }) as typeof fetch;
            try {
                const t0 = performance.now();
                const settled = (await deleteAccountForErasure({ accountId: account.id })).status === "deleted";
                return { settled, elapsed: performance.now() - t0, maxInFlight, deletedCount: deleted.size };
            } finally {
                globalThis.fetch = originalFetch;
            }
        };

        await runErase(5);
        const times: number[] = [];
        let observedMaxInFlight = 0;
        for (let i = 0; i < 5; i++) {
            const out = await runErase(25);
            expect(out.settled).toBe(true);
            expect(out.deletedCount).toBe(5);
            times.push(out.elapsed);
            observedMaxInFlight = Math.max(observedMaxInFlight, out.maxInFlight);
        }
        console.log("W87_BENCH_W8=" + JSON.stringify({ medianMs: median(times), maxInFlight: observedMaxInFlight, samples: times.map(t => Number(t.toFixed(2))) }));

        // Negative parity: 1 failing sandbox returns false (pending) while still destroying the other 4
        const partial = await runErase(0, 2);
        expect(partial.settled).toBe(false);
        expect(partial.deletedCount).toBe(4);

        // Cost contract: 5 hosted sandboxes torn down concurrently (maxInFlight >= 5, was 1)
        expect(observedMaxInFlight).toBeGreaterThanOrEqual(5);
    });
});
