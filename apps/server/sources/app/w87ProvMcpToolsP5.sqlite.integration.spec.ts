import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parsePrivateLabelStoredV1 } from "@happier-dev/protocol/crypto/privateLabelV1";
import { db } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { storedPlainPrivateLabel } from "@/testkit/privateLabelFixture";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import * as presenceModule from "@/app/machines/machineDaemonPresence";
import * as poolModule from "@/app/machines/pools/machinePoolService";
import type { Fastify } from "@/app/api/types";

const sealState = vi.hoisted(() => ({ inFlight: 0, maxInFlight: 0, delayMs: 0 }));

vi.mock("@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1")>();
    return {
        ...actual,
        sealAccountRecipientDataKey: async (...args: Parameters<typeof actual.sealAccountRecipientDataKey>) => {
            if (sealState.delayMs > 0) {
                sealState.inFlight += 1;
                sealState.maxInFlight = Math.max(sealState.maxInFlight, sealState.inFlight);
                await new Promise((resolve) => setTimeout(resolve, sealState.delayMs));
                try {
                    return await actual.sealAccountRecipientDataKey(...args);
                } finally {
                    sealState.inFlight -= 1;
                }
            }
            return await actual.sealAccountRecipientDataKey(...args);
        },
    };
});

import { readTeamCredentialBrokerReadiness } from "@/app/teams/credentials/brokerReadiness";
import { updateTeamCredentialResourceInTx } from "@/app/teams/credentials/resourceUpdate";
import { prepareTeamGroupNameForDirectoryInitialWriteInTx } from "@/app/teams/groups/privateLabels";

const TEST_AUTHENTICATION = { authenticationAuthority: "present_user", authenticationEvidence: [] } as const;

function delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("W87 Server Providers/Share/Approvals P5 cost contracts", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w87-p5-srv-",
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_SERVER_IDENTITY_ID: "srv_w87_p5_test" },
        });
    }, 180_000);
    afterAll(async () => {
        await harness?.close();
    });

    it("W9a: readTeamCredentialBrokerReadiness overlaps machine presence and non-whole-account pool snapshot discovery", async () => {
        let inFlight = 0;
        let maxInFlight = 0;

        const presenceSpy = vi.spyOn(presenceModule, "getMachineDaemonPresenceInventory").mockImplementation(async () => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await delay(35);
            inFlight -= 1;
            return { state: "known" as const, onlineMachineIds: new Set(["m-1"]) } as unknown as Awaited<ReturnType<typeof presenceModule.getMachineDaemonPresenceInventory>>;
        });
        const poolSpy = vi.spyOn(poolModule, "getMachinePoolCandidateSnapshots").mockImplementation(async ({ poolIds }) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await delay(35);
            inFlight -= 1;
            return new Map(poolIds.map((poolId) => [poolId, {
                poolId,
                revision: 1,
                presenceState: "known" as const,
                members: [],
                availableMachineIds: new Set<string>(),
                machineEndpointIds: new Map<string, string | null>(),
            }])) as unknown as Awaited<ReturnType<typeof poolModule.getMachinePoolCandidateSnapshots>>;
        });

        try {
            const app = { machineDaemonPresence: {} } as unknown as Fastify;
            await readTeamCredentialBrokerReadiness(app, [
                {
                    id: "res-machine",
                    custodianAccountId: "acct-machine",
                    brokerMachineId: "m-1",
                    brokerPoolId: null,
                },
                {
                    id: "res-pool",
                    custodianAccountId: "acct-pool",
                    brokerMachineId: null,
                    brokerPoolId: "pool-1",
                },
            ]);
            expect(maxInFlight).toBeGreaterThanOrEqual(2);
        } finally {
            presenceSpy.mockRestore();
            poolSpy.mockRestore();
        }
    });

    it("W9b: updateTeamCredentialResourceInTx batches N existing usage-limit updates into <= 1 SQL update", async () => {
        const custodian = await db.account.create({ data: { encryptionMode: "plain" } });
        const manager = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Batch usage limits" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: custodian.id, role: "member" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: manager.id, role: "admin" } });
        const groups = await Promise.all(
            Array.from({ length: 12 }, (_, idx) =>
                db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel(`Group ${idx}`) } }),
            ),
        );
        const brokerMachine = await db.machine.create({
            data: { id: "m-broker-w9b", accountId: custodian.id, metadata: "{}", active: true, operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } }, operationProtocolCapabilitiesRevision: 1 },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                teamId: team.id,
                custodianAccountId: custodian.id,
                brokerMachineId: brokerMachine.id,
                displayName: storedPlainPrivateLabel("Batched resource"),
                disclosureCeiling: "brokered_only",
                sessionUsePolicy: "personal_allowed",
                allMembersDeliveryMode: JSON.stringify(["brokered"]),
                sourceBindingJson: JSON.stringify({
                    v: 1,
                    kind: "provider_connection",
                    connectionId: "pc_batch",
                    connectionSecurityFingerprint: "connection-security:v1:batch",
                    credentialSlotId: "apiKey",
                }),
            },
        });
        await db.teamCredentialUsageLimit.createMany({
            data: groups.map((group, idx) => ({
                resourceId: resource.id,
                subjectKind: "team_group",
                subjectId: group.id,
                period: "day",
                metric: "inference_requests",
                maximum: String(100 + idx),
                enabled: true,
            })),
        });

        let limitUpdateStatements = 0;
        const result = await inTx(async (tx) => {
            const origUpdate = tx.teamCredentialUsageLimit.update.bind(tx.teamCredentialUsageLimit);
            const origExecuteRaw = tx.$executeRaw.bind(tx);
            const wrappedTx = new Proxy(tx, {
                get(target, prop, receiver) {
                    if (prop === "teamCredentialUsageLimit") {
                        return new Proxy(target.teamCredentialUsageLimit, {
                            get(subTarget, subProp, subReceiver) {
                                if (subProp === "update") {
                                    return (...args: Parameters<typeof origUpdate>) => {
                                        limitUpdateStatements += 1;
                                        return origUpdate(...args);
                                    };
                                }
                                return Reflect.get(subTarget, subProp, subReceiver);
                            },
                        });
                    }
                    if (prop === "$executeRaw") {
                        return (...args: Parameters<typeof origExecuteRaw>) => {
                            const query = args[0] as { strings?: readonly string[] } | string;
                            const sqlText = typeof query === "string"
                                ? query
                                : Array.isArray(query?.strings) ? query.strings.join("?") : "";
                            if (sqlText.includes("TeamCredentialUsageLimit")) {
                                limitUpdateStatements += 1;
                            }
                            return origExecuteRaw(...args);
                        };
                    }
                    return Reflect.get(target, prop, receiver);
                },
            }) as Tx;

            return await updateTeamCredentialResourceInTx(wrappedTx, {
                actorAccountId: manager.id,
                patch: {
                    resourceId: resource.id,
                    expectedRevision: resource.revision,
                    replacement: {
                        enabled: true,
                        sessionUsePolicy: "personal_allowed",
                        requestPolicy: null,
                        allMembersAllowedRoutes: ["brokered"],
                        groupGrants: [],
                        memberGrants: [],
                        usageLimitDelta: {
                            upserts: groups.map((group, idx) => ({
                                subjectKind: "team_group" as const,
                                subjectId: group.id,
                                period: "day" as const,
                                metric: "inference_requests" as const,
                                maximum: String(500 + idx),
                                enabled: idx % 2 === 0,
                            })),
                            deleteIds: [],
                        },
                    },
                },
                authentication: TEST_AUTHENTICATION,
            });
        });

        expect(result).toEqual({ ok: true, resourceId: resource.id, revision: 0 });
        expect(limitUpdateStatements).toBeLessThanOrEqual(1);

        const stored = await db.teamCredentialUsageLimit.findMany({
            where: { resourceId: resource.id },
            orderBy: { subjectId: "asc" },
        });
        expect(stored).toHaveLength(12);
        const byGroup = new Map(stored.map((row) => [row.subjectId, row]));
        for (let idx = 0; idx < groups.length; idx += 1) {
            const row = byGroup.get(groups[idx]!.id);
            expect(row?.maximum).toBe(String(500 + idx));
            expect(row?.enabled).toBe(idx % 2 === 0);
        }
    });

    it("W9c: sealTeamGroupPrivateLabelInTx seals recipient envelopes concurrently", async () => {
        const accounts: Awaited<ReturnType<typeof createRotatedE2eeAccount>>[] = [];
        for (let idx = 0; idx < 6; idx += 1) {
            accounts.push(await createRotatedE2eeAccount({ seed: 70 + idx }));
        }
        const team = await db.team.create({ data: { name: "Parallel seal team" } });
        await db.teamMembership.createMany({
            data: accounts.map((acct, idx) => ({
                teamId: team.id,
                accountId: acct.accountId,
                role: idx === 0 ? "owner" : "member",
            })),
        });

        sealState.inFlight = 0;
        sealState.maxInFlight = 0;
        sealState.delayMs = 20;
        try {
            const outcome = await inTx((tx) =>
                prepareTeamGroupNameForDirectoryInitialWriteInTx({
                    tx,
                    authorAccountId: accounts[0]!.accountId,
                    teamId: team.id,
                    groupId: "group-seal-par",
                    value: "Engineering",
                }),
            );
            expect(outcome.kind).toBe("ready");
            expect(sealState.maxInFlight).toBeGreaterThanOrEqual(6);
            if (outcome.kind === "ready") {
                const parsed = parsePrivateLabelStoredV1(outcome.serialized);
                expect(parsed.kind).toBe("current");
                if (parsed.kind === "current") {
                    expect(parsed.stored.recipients).toHaveLength(6);
                }
            }
        } finally {
            sealState.delayMs = 0;
        }
    });
});
