import { MACHINE_PRESENCE_EVENTS_PROJECTION_V1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import tweetnacl from 'tweetnacl';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol';
import { MachinePublishedRowWireV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/storage/db";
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
        const dataEncryptionKey = sealEncryptedDataKeyEnvelopeV1({ dataKey: tweetnacl.randomBytes(32),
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
});
