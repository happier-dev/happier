import { MACHINE_PRESENCE_EVENTS_PROJECTION_V1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import tweetnacl from 'tweetnacl';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { MachinePublishedRowWireV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1, MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/storage/db";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { eventRouter } from "@/app/events/eventRouter";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { machinesRoutes } from "./machinesRoutes";

describe("machinesRoutes (AccountChange integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: "happier-machine-route-changes-", initAuth: false }); }, 120_000);
    afterEach(async () => { vi.restoreAllMocks(); await db.machine.deleteMany(); await db.accountChange.deleteMany(); await db.account.deleteMany(); });
    afterAll(async () => { if (harness) await harness.close(); });

    it("conditionally reads durable census content across a heartbeat", async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const headers = { "x-test-user-id": account.id, accept: MACHINE_PRESENCE_EVENTS_PROJECTION_V1 };
            const url = "/v1/machines";
            const created = await app.inject({ method: "POST", url, headers,
                payload: { id: "m1", metadata: "before", daemonState: "state", dataEncryptionKey: null } });
            expect(created.statusCode).toBe(200);

            const full = await app.inject({ method: "GET", url, headers });
            expect(full.statusCode).toBe(200);
            expect(full.json()).toMatchObject([{ id: "m1", metadata: "before" }]);
            expect(full.headers.etag).toEqual(expect.any(String));
            const conditional = () => app.inject({ method: "GET", url,
                headers: { ...headers, "if-none-match": full.headers.etag! } });
            const unchanged = await conditional();
            expect(unchanged.statusCode).toBe(304);
            expect(unchanged.body).toBe("");

            const machine = await db.machine.findUniqueOrThrow({ where: { id: "m1" } });
            await db.machine.update({ where: { id: "m1" }, data: {
                lastActiveAt: new Date(machine.lastActiveAt.getTime() + 60_000), updatedAt: machine.updatedAt,
            } });
            expect((await conditional()).statusCode).toBe(304);
            const legacy = await app.inject({ method: "GET", url, headers });
            expect(legacy.statusCode).toBe(200);
            expect(legacy.json()).toMatchObject([{ id: "m1", activeAt: machine.lastActiveAt.getTime() + 60_000 }]);

            // Persist identical versions and timestamps. The existing validator
            // still changes when either serialized body changes.
            await db.machine.update({ where: { id: "m1" }, data: { daemonState: "other-state", updatedAt: machine.updatedAt } });
            const daemonChanged = await conditional();
            expect(daemonChanged.statusCode).toBe(200);
            expect(daemonChanged.headers.etag).not.toBe(full.headers.etag);
            await db.machine.update({ where: { id: "m1" }, data: { daemonState: "state", metadata: "after", updatedAt: machine.updatedAt } });
            const changed = await conditional();
            expect(changed.statusCode).toBe(200);
            expect(changed.headers.etag).not.toBe(full.headers.etag);
            expect(changed.json()).toMatchObject([{ id: "m1", metadata: "after" }]);
        });
    });

    it("delivers compact revoked census rows while exact reads and incumbent clients retain full rows", async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const dataEncryptionKey = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
            recipientPublicKey: account.contentPublicKey!, randomBytes: tweetnacl.randomBytes });
        const presenceTransitions = { v: 1, revision: 2, online: { revision: 1, occurredAt: 100 }, offline: { revision: 2, occurredAt: 200 } };
        const content = {
            accountId: account.id,
            metadata: Buffer.alloc(864, 1).toString("base64"),
            daemonState: Buffer.alloc(1836, 2).toString("base64"),
            dataEncryptionKey,
            presenceTransitions: JSON.stringify(presenceTransitions),
        };
        await db.machine.createMany({ data: [
            { ...content, id: "current", active: true },
            ...Array.from({ length: 508 }, (_, index) => ({ ...content, id: `current-${index}`, active: true })),
            ...Array.from({ length: 159 }, (_, index) => ({ ...content, id: index === 0 ? "retired" : `retired-${index}`,
                seq: 5, revokedAt: new Date(200), replacedByMachineId: "current", replacedAt: new Date(200) })),
        ] });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const headers = { "x-test-user-id": account.id, accept: MACHINE_PRESENCE_EVENTS_PROJECTION_V1 };
            const url = "/v1/machines?includeRevoked=true";
            const incumbent = await app.inject({ method: "GET", url, headers });
            expect(incumbent.statusCode, incumbent.body).toBe(200);
            const full = (incumbent.json() as unknown[]).map(row => MachinePublishedRowWireV1Schema.parse(row));
            const retired = full.find(row => row.id === "retired")!;
            expect(retired).toMatchObject({ metadata: content.metadata, daemonState: content.daemonState,
                dataEncryptionKey: expect.any(String), presenceTransitions });
            const exact = await app.inject({ method: "POST", url: "/v1/machines/read-batch?revokedProjection=compact",
                headers, payload: { machineIds: ["retired"] } });
            expect(exact.statusCode, exact.body).toBe(200);
            expect(MachineReadBatchResponseV1Schema.parse(exact.json()).results).toEqual([
                { machineId: "retired", status: "found", machine: retired },
            ]);

            const compactUrl = url + "&revokedProjection=compact";
            const compact = await app.inject({ method: "GET", url: compactUrl, headers });
            expect(compact.statusCode, compact.body).toBe(200);
            const expected = full.map(row => {
                if (row.revokedAt == null) return row;
                const { metadata, daemonState, dataEncryptionKey, keyBasis, ...facts } = row;
                return facts;
            });
            const bytes = { incumbent: Buffer.byteLength(incumbent.body), compact: Buffer.byteLength(compact.body) };
            console.info("Machine census JSON bytes", bytes);
            expect(bytes.compact).toBe(Buffer.byteLength(JSON.stringify(expected)));
            expect(compact.json()).toEqual(expected);

            const hostFactsHeaders = { ...headers, accept: "application/json;happier-machine-projection=host-facts" };
            const hostFacts = await app.inject({ method: "GET", url, headers: hostFactsHeaders });
            const optedHostFacts = await app.inject({ method: "GET", url: compactUrl, headers: hostFactsHeaders });
            expect(optedHostFacts.statusCode).toBe(200);
            expect(optedHostFacts.json()).toEqual(hostFacts.json());
            expect(optedHostFacts.json()).toContainEqual(expect.objectContaining({
                id: "retired", revokedAt: 200, replacedByMachineId: "current",
            }));

            expect(compact.headers.etag).not.toBe(incumbent.headers.etag);
            expect((await app.inject({ method: "GET", url: compactUrl,
                headers: { ...headers, "if-none-match": compact.headers.etag! } })).statusCode).toBe(304);
        });
    });

    it.each(["plain", "e2ee"] as const)("omits display and daemon bodies from exact %s Machine bootstrap reads", async encryptionMode => {
        const owner = await db.account.create({ data: { encryptionMode,
            ...(encryptionMode === "e2ee" ? createSignedAccountContentBinding() : {}) } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const installationPublicKey = Uint8Array.from(tweetnacl.sign.keyPair().publicKey);
        const { publicKey: installationXWingPublicKey } = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
        const installationXWingKeySignature = Uint8Array.from(tweetnacl.randomBytes(64));
        const selfBinding = encryptionMode === "e2ee" ? sealMachineInstallationKeySelfBindingV1({
            target: { homeId: "home", accountId: owner.id, machineId: "exact", installationId: "current", installationPublicKey },
            contentRoot: tweetnacl.randomBytes(32), randomBytes: tweetnacl.randomBytes,
        }) : undefined;
        const dataEncryptionKey = encryptionMode === "plain" ? Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")
            : sealEncryptedDataKeyEnvelopeV1({ purpose: "machine", suite: "legacy", dataKey: tweetnacl.randomBytes(32),
                recipientPublicKey: owner.contentPublicKey!, randomBytes: tweetnacl.randomBytes });
        const metadata = encryptionMode === "plain"
            ? encodePlainMachineStoredContent({ host: "workstation", platform: "linux", happyCliVersion: "0.3.0",
                homeDir: "/home/alice", happyHomeDir: "/home/alice/.happier", displayName: "x".repeat(1024) })
            : Buffer.alloc(1024, 1).toString("base64");
        const daemonState = encryptionMode === "plain" ? encodePlainMachineStoredContent({ status: "running" })
            : Buffer.alloc(4096, 1).toString("base64");
        // The daemon's signed registration supplies these stored installation facts in the live flow.
        const machine = await db.machine.create({ data: { id: "exact", installationId: "current", installationPublicKey,
            installationXWingPublicKey: Uint8Array.from(installationXWingPublicKey), installationXWingKeySignature,
            ...(selfBinding ? { installationKeySelfBindingV1: Buffer.from(selfBinding, "base64") } : {}),
            accountId: owner.id, active: true, metadata, daemonState, dataEncryptionKey } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const read = (userId: string, withClass: boolean, compact: boolean) => app.inject({
                method: "GET", url: `/v1/machines/${machine.id}`,
                headers: { "x-test-user-id": userId, "x-happier-account-stored-content-protocol": "4",
                    ...(withClass ? { [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: "1" } : {}),
                    ...(compact ? { accept: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 } : {}) },
            });
            expect((await read(other.id, true, true)).statusCode).toBe(404);
            for (const withClass of [false, true]) {
                const full = await read(owner.id, withClass, false);
                const compact = await read(owner.id, withClass, true);
                expect(full.statusCode).toBe(200);
                expect(compact.statusCode).toBe(200);
                const row = MachinePublishedRowWireV1Schema.parse(full.json().machine);
                expect(row.installationKeySelfBindingV1).toBe(selfBinding);
                expect(row).toMatchObject({ metadata: machine.metadata, daemonState: machine.daemonState,
                    installationId: machine.installationId, installationPublicKey: Buffer.from(installationPublicKey).toString("base64"),
                    installationXWingPublicKey: Buffer.from(installationXWingPublicKey).toString("base64url"),
                    dataEncryptionKey: Buffer.from(dataEncryptionKey).toString("base64"), access: { accessState: "ready" } });
                console.info("Exact Machine bootstrap bytes", { encryptionMode, withClass,
                    full: full.rawPayload.byteLength, compact: compact.rawPayload.byteLength });
                expect(MachinePublishedRowWireV1Schema.parse(compact.json().machine)).toEqual({ ...row, metadata: null, daemonState: null });
                expect(compact.rawPayload.byteLength).toBeLessThan(full.rawPayload.byteLength);
            }
            const readBatch = (userId: string) => app.inject({ method: "POST", url: "/v1/machines/read-batch",
                headers: { "x-test-user-id": userId, "x-happier-account-stored-content-protocol": "4",
                    accept: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 }, payload: { machineIds: [machine.id] } });
            const batch = await readBatch(owner.id);
            expect(batch.statusCode).toBe(200);
            const [selected] = MachineReadBatchResponseV1Schema.parse(batch.json()).results;
            expect(selected).toMatchObject({ status: "found", machine: {
                metadata: null, daemonState: null,
                installationXWingPublicKey: Buffer.from(installationXWingPublicKey).toString("base64url"),
            } });
            expect(selected?.status === "found" && selected.machine.installationKeySelfBindingV1).toBe(selfBinding);

            const census = await app.inject({ method: "GET", url: "/v1/machines",
                headers: { "x-test-user-id": owner.id, "x-happier-account-stored-content-protocol": "4" } });
            expect(census.statusCode).toBe(200);
            expect(census.json()[0]).toMatchObject({ id: machine.id });
            expect(census.json()[0]).not.toHaveProperty("installationXWingPublicKey");
            expect(census.json()[0]).not.toHaveProperty("installationKeySelfBindingV1");

            await db.machineGrant.create({ data: { principalKind: "account", machineId: machine.id,
                accountId: other.id, accessLevel: "view", createdByAccountId: owner.id } });
            const shared = await readBatch(other.id);
            expect(shared.statusCode).toBe(200);
            const [sharedRow] = MachineReadBatchResponseV1Schema.parse(shared.json()).results;
            expect(sharedRow).toMatchObject({ machineId: machine.id, status: "found" });
            if (encryptionMode === "plain") {
                expect(sharedRow).toMatchObject({ machine: { access: { accessState: "ready" } } });
            }
            expect(sharedRow).not.toHaveProperty("machine.installationXWingPublicKey");
            expect(sharedRow).not.toHaveProperty("machine.installationKeySelfBindingV1");

            // Someone let in reads the one computer they send work to with the key that work is sealed to.
            for (const compact of [false, true]) {
                const exact = (await read(other.id, false, compact)).json().machine;
                expect(exact.installationXWingPublicKey).toBe(encryptionMode === "plain"
                    ? Buffer.from(installationXWingPublicKey).toString("base64url") : undefined);
                expect(exact.installationXWingKeySignature).toBe(encryptionMode === "plain"
                    ? Buffer.from(installationXWingKeySignature).toString("base64url") : undefined);
                expect(exact).not.toHaveProperty("installationKeySelfBindingV1");
            }
        });
    });

    it("delivers Action admission without Machine display or daemon bodies", async () => {
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const outsider = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const content = {
            metadata: Buffer.alloc(1024, 1).toString("base64"),
            daemonState: Buffer.alloc(8192, 2).toString("base64"),
        };
        await db.machine.createMany({ data: [
            { ...content, id: "action-active", accountId: owner.id, active: true, installationId: "action-installation" },
            { ...content, id: "action-outside", accountId: outsider.id },
        ] });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const read = (accept: string) => app.inject({ method: "POST", url: "/v1/machines/read-batch",
                headers: { "x-test-user-id": owner.id, accept },
                payload: { machineIds: ["action-active", "action-outside", "action-absent"] } });
            const full = await read(MACHINE_PRESENCE_EVENTS_PROJECTION_V1);
            const action = await read("application/json;happier-machine-projection=action-bootstrap");
            expect(full.statusCode).toBe(200);
            expect(action.statusCode).toBe(200);
            const [fullRow, ...hidden] = MachineReadBatchResponseV1Schema.parse(full.json()).results;
            expect(fullRow).toMatchObject({ status: "found", machine: { ...content, installationId: "action-installation" } });
            expect(hidden).toEqual([
                { machineId: "action-outside", status: "not_found" },
                { machineId: "action-absent", status: "not_found" },
            ]);
            console.info("Machine Action admission fixture bytes", {
                full: Buffer.byteLength(full.body), actionBootstrap: Buffer.byteLength(action.body),
            });
            expect(MachineReadBatchResponseV1Schema.parse(action.json()).results).toEqual([
                { machineId: "action-active", status: "found", machine: expect.objectContaining({
                    id: "action-active", installationId: "action-installation", active: true,
                    access: expect.objectContaining({ accessState: "ready" }), metadata: null, daemonState: null,
                }) },
                ...hidden,
            ]);
            expect(Buffer.byteLength(action.body)).toBeLessThan(Buffer.byteLength(full.body) - 10_000);
        });
    });

    it("compacts offline state on the opted-in roster without changing exact reads or incumbent clients", async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const key = tweetnacl.randomBytes(tweetnacl.secretbox.keyLength);
        const dataEncryptionKey = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key,
            recipientPublicKey: account.contentPublicKey!, randomBytes: tweetnacl.randomBytes });
        const activeAt = new Date("2026-12-01T10:00:00Z");
        const seal = (bytes: number) => {
            const nonce = tweetnacl.randomBytes(tweetnacl.secretbox.nonceLength);
            return Buffer.concat([nonce, tweetnacl.secretbox(new Uint8Array(bytes - nonce.length - tweetnacl.secretbox.overheadLength), nonce, key)])
                .toString("base64");
        };
        const content = { accountId: account.id, metadata: seal(828), dataEncryptionKey,
            lastActiveAt: activeAt, daemonStateVersion: 7 };
        await db.machine.createMany({ data: [
            ...Array.from({ length: 18 }, (_, i) => ({ ...content, id: `online-${i}`, active: true,
                daemonState: seal(7185) })),
            ...Array.from({ length: 497 }, (_, i) => ({ ...content, id: `offline-${i}`, active: false,
                daemonState: seal(2442) })),
        ] });

        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const headers = { "x-test-user-id": account.id, accept: MACHINE_PRESENCE_EVENTS_PROJECTION_V1 };
            const url = "/v1/machines?includeRevoked=true&revokedProjection=compact";
            const compactUrl = `${url}&daemonStateScope=active`;
            const full = await app.inject({ method: "GET", url, headers });
            const compact = await app.inject({ method: "GET", url: compactUrl, headers });
            expect(full.statusCode).toBe(200);
            expect(compact.statusCode).toBe(200);
            const fullRows = (full.json() as unknown[]).map(row => MachinePublishedRowWireV1Schema.parse(row));
            expect(fullRows).toHaveLength(515);
            const stateBytes = fullRows.reduce((bytes, row) => bytes + Buffer.byteLength(row.daemonState ?? ""), 0);
            const saved = Buffer.byteLength(full.body) - Buffer.byteLength(compact.body);
            expect(saved).toBeGreaterThan(1_600_000);
            expect(saved / stateBytes).toBeCloseTo(0.90, 2);
            console.info("Offline daemon state fixture bytes", {
                full: Buffer.byteLength(full.body), compact: Buffer.byteLength(compact.body), stateBytes, saved,
            });
            expect(compact.json()).toEqual(fullRows.map(row => row.active ? row : { ...row, daemonState: null }));
            const offline = fullRows.find(row => row.id === "offline-0")!;
            expect(offline).toMatchObject({ active: false, activeAt: activeAt.getTime(), daemonStateVersion: 7,
                daemonState: expect.any(String), metadata: content.metadata });

            const conditional = (path: string, etag: string) => app.inject({ method: "GET", url: path,
                headers: { ...headers, "if-none-match": etag } });
            expect(compact.headers.etag).toEqual(expect.any(String));
            expect((await conditional(compactUrl, compact.headers.etag!)).statusCode).toBe(304);
            expect((await conditional(url, compact.headers.etag!)).statusCode).toBe(200);
            expect((await conditional(compactUrl, full.headers.etag!)).statusCode).toBe(200);

            const exact = await app.inject({ method: "GET", url: "/v1/machines/offline-0?daemonStateScope=active", headers });
            expect(exact.statusCode).toBe(200);
            expect(exact.json()).toEqual({ machine: offline });
            const batch = await app.inject({ method: "POST", url: "/v1/machines/read-batch?daemonStateScope=active", headers,
                payload: { machineIds: ["offline-0"] } });
            expect(batch.statusCode).toBe(200);
            expect(MachineReadBatchResponseV1Schema.parse(batch.json()).results).toEqual([
                { machineId: "offline-0", status: "found", machine: offline },
            ]);

            await db.machine.update({ where: { id: "offline-0" }, data: { active: true } });
            const reconnected = await conditional(compactUrl, compact.headers.etag!);
            expect(reconnected.statusCode).toBe(200);
            expect(reconnected.json()).toContainEqual(expect.objectContaining({ id: offline.id, active: true,
                daemonState: offline.daemonState, daemonStateVersion: offline.daemonStateVersion }));
        });
    });

    it("marks machine create once and emits new-machine + update-machine using the same cursor", async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        // Observe transport publication without replacing cursor allocation or event builders.
        const emitted = vi.spyOn(eventRouter, "emitUpdate");
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method: "POST", url: "/v1/machines", headers: { "x-test-user-id": account.id },
                payload: { id: "m1", metadata: "meta", daemonState: "state", dataEncryptionKey: null } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().machine).toMatchObject({ id: "m1", metadata: "meta", metadataVersion: 1, daemonState: "state", daemonStateVersion: 1 });
        });
        const changes = await db.accountChange.findMany({ where: { accountId: account.id, kind: "machine", entityId: "m1" } });
        expect(changes).toHaveLength(1);
        const updates = emitted.mock.calls.map(([event]) => event.payload).filter(payload => payload.body.t === "new-machine" || payload.body.t === "update-machine");
        expect(updates.map(update => update.body.t)).toEqual(["new-machine", "update-machine"]);
        expect(updates.map(update => update.seq)).toEqual([changes[0].cursor, changes[0].cursor]);
        expect(new Set(updates.map(update => update.id)).size).toBe(2);
    });

    it("derives X-Happier-Machine-Access-Class from the opening role graph without an extra Machine/Grant query wave", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const foreignOwner = await db.account.create({ data: { encryptionMode: "plain" } });
        const dataEncryptionKey = Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64");
        const metadata = encodePlainMachineStoredContent({ value: "meta" });
        await db.machine.createMany({ data: [
            { id: "owned-m1", accountId: owner.id, active: true, metadata, dataEncryptionKey },
            { id: "shared-m2", accountId: foreignOwner.id, active: true, metadata, dataEncryptionKey },
        ] });
        await db.machineGrant.create({ data: {
            machineId: "shared-m2",
            principalKind: "account",
            accountId: owner.id,
            accessLevel: "view",
            accessClass: "restricted",
            createdByAccountId: foreignOwner.id,
        } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const baseHeaders = { "x-test-user-id": owner.id, "x-happier-account-stored-content-protocol": "4" };
            const classHeaders = { ...baseHeaders, [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: "1" };
            const measure = async (url: string, headers: Record<string, string>) => {
                let queryCount = 0;
                const stop = observePrismaRequests(db, { before: ({ model, action }) => {
                    if (action === "findMany" && (model === "Machine" || model === "MachineGrant")) queryCount += 1;
                } });
                try {
                    const result = await app.inject({ method: "GET", url, headers });
                    return { result, queryCount };
                } finally {
                    stop();
                }
            };

            const baselineList = await measure("/v1/machines", baseHeaders);
            const withClassList = await measure("/v1/machines", classHeaders);
            expect(baselineList.result.statusCode).toBe(200);
            expect(withClassList.result.statusCode).toBe(200);
            const rows = withClassList.result.json() as Array<{ id: string; accessClass?: string }>;
            expect(rows.find(row => row.id === "owned-m1")?.accessClass).toBe("full");
            expect(rows.find(row => row.id === "shared-m2")?.accessClass).toBe("restricted");
            expect(withClassList.queryCount).toBe(baselineList.queryCount);

            const baselineExact = await measure("/v1/machines/shared-m2", baseHeaders);
            const withClassExact = await measure("/v1/machines/shared-m2", classHeaders);
            expect(baselineExact.result.statusCode).toBe(200);
            expect(withClassExact.result.statusCode).toBe(200);
            expect(withClassExact.result.json().machine.accessClass).toBe("restricted");
            expect(withClassExact.queryCount).toBe(baselineExact.queryCount);
        });
    });
});
