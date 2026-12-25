import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import {
    admitTeamCredentialBrokerPoolForBrokeredUseInTx,
    readTeamCredentialBrokerPresenceDemand,
    resolveTeamCredentialBrokerPlacementInTx,
    resolveTeamCredentialBrokerPoolForSaveInTx,
} from "./brokerPlacementResolver";

describe("Team credential broker Pool placement save", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-broker-pool-", initAuth: false });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture(options?: Readonly<{ withEligibleMember?: boolean }>) {
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const machine = await db.machine.create({ data: {
            id: `pool-broker-${custodian.id}`,
            accountId: custodian.id,
            metadata: "{}",
            kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        const pool = await db.machinePool.create({ data: {
            id: crypto.randomUUID(),
            accountId: custodian.id,
            name: "Broker pool",
            ...(options?.withEligibleMember === false
                ? {}
                : { members: { create: { machineId: machine.id, priorityTier: 0, enabled: true } } }),
        } });
        return {
            pool,
            machine,
            save: () => inTx(tx => resolveTeamCredentialBrokerPoolForSaveInTx(tx, {
                custodianAccountId: custodian.id,
                poolId: pool.id,
            })),
            admit: () => inTx(tx => admitTeamCredentialBrokerPoolForBrokeredUseInTx(tx, {
                custodianAccountId: custodian.id,
                poolId: pool.id,
            })),
        };
    }

    it("reads enabled Pool member IDs for presence without hydrating Machine rows", async () => {
        const { pool, machine } = await fixture();
        const disabled = await db.machine.create({ data: {
            id: `disabled-${machine.id}`, accountId: pool.accountId, metadata: "{}", kind: "persistent",
        } });
        await db.machinePoolMember.create({ data: {
            poolId: pool.id, machineId: disabled.id, priorityTier: 0, enabled: false,
        } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const read = (custodianAccountId: string) => readTeamCredentialBrokerPresenceDemand({
            resource: { custodianAccountId, brokerMachineId: null, brokerPoolId: pool.id },
        });
        let poolReads = 0;
        let hydratedMachines = 0;
        const stop = observeSqliteRequests({ after: ({ model }, result) => {
            if (model !== "MachinePool" && model !== "MachinePoolMember") return;
            poolReads++;
            const members = result && typeof result === "object" && "members" in result ? result.members : result;
            if (Array.isArray(members)) {
                hydratedMachines += members.filter(member => member && typeof member === "object" && "machine" in member).length;
            }
        } });
        try {
            await expect(read(pool.accountId)).resolves.toEqual([machine.id]);
            await expect(read(other.id)).resolves.toEqual([]);
            expect({ poolReads, hydratedMachines }).toEqual({ poolReads: 2, hydratedMachines: 0 });
        } finally { stop(); }
    });

    it("saves a Pool that carries one eligible persistent broker member", async () => {
        const f = await fixture();
        await expect(f.save()).resolves.toEqual({ ok: true, poolId: f.pool.id });
        await expect(f.admit()).resolves.toEqual({ ok: true, poolId: f.pool.id });
    });

    // A restricted Machine's sign-in is refused at the Home routes a broker asks for every request.
    it("passes over a restricted computer of a Pool, and refuses a Pool that has no other", async () => {
        const f = await fixture();
        await db.machine.update({ where: { id: f.machine.id }, data: { accessClass: "restricted" } });
        const resolve = (machineIds: readonly string[]) => inTx(tx => resolveTeamCredentialBrokerPlacementInTx(tx, {
            resource: { id: "credential", custodianAccountId: f.pool.accountId, brokerMachineId: null, brokerPoolId: f.pool.id },
            presence: { state: "known", machineIds: new Set(machineIds) }, requestKey: "open", requiredProtocolVersion: 1,
        }));
        await expect(resolve([f.machine.id])).resolves.toMatchObject({ ok: false, error: "broker_unavailable" });
        await expect(f.admit()).resolves.toEqual({ ok: false, error: "broker_unavailable" });

        const full = await db.machine.create({ data: {
            id: `full-${f.machine.id}`, accountId: f.pool.accountId, metadata: "{}", kind: "persistent",
            operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1,
        } });
        await db.machinePoolMember.create({ data: { poolId: f.pool.id, machineId: full.id, priorityTier: 1, enabled: true } });
        await expect(resolve([f.machine.id, full.id])).resolves.toMatchObject({ ok: true, broker: { machineId: full.id } });
        await expect(f.admit()).resolves.toEqual({ ok: true, poolId: f.pool.id });
    });

    // Saving a placement validates ownership, not that some member can run the
    // source today. An empty or offline Pool stays a repairable placement the
    // custodian can fix; brokered use is what must then find a ready member.
    it("saves an owned Pool with no enabled members and refuses it only at brokered admission", async () => {
        const f = await fixture({ withEligibleMember: false });
        await expect(f.save()).resolves.toEqual({ ok: true, poolId: f.pool.id });
        await expect(f.admit()).resolves.toEqual({ ok: false, error: "broker_unavailable" });
    });

    // A Home whose operator opted out of Machine Pools offers no Pool broker
    // location at all, so the credential placement write path must refuse one
    // exactly as the Pool routes do — otherwise an opted-out Home keeps
    // accepting and resolving Pool placements it does not serve.
    it("refuses a Pool placement when the operator opted this Home out of Machine Pools", async () => {
        const f = await fixture();
        const previous = process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED;
        process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = "false";
        try {
            await expect(f.save()).resolves.toEqual({ ok: false, error: "broker_unavailable" });
        } finally {
            if (previous === undefined) delete process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED;
            else process.env.HAPPIER_FEATURE_MACHINES_POOLS__ENABLED = previous;
        }
    });
});
