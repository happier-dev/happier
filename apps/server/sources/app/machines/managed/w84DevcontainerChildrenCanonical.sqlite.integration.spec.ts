import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeBase64 } from "@happier-dev/protocol/crypto/base64";
import {
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
} from "@happier-dev/protocol/machines/machineStoredContent";

import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests } from "@/testkit/observeSqliteRequests";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { eventRouter } from "@/app/events/eventRouter";
import {
    invalidateManagedMachinesInTx,
    readMachineDevcontainerChildInTx,
    readMachineDevcontainerChildrenInTx,
    type StoredManagedMachine,
} from "./managedRows";

describe("W84 L13 — Single canonical devcontainer-child owner parity (SQLite)", () => {
    let harness: LightSqliteHarness;
    const homeId = `srv_${"d".repeat(32)}`;
    const foreignHomeId = `srv_${"f".repeat(32)}`;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w84-devcontainer-canonical-",
            initAuth: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
        });
    }, 120_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    beforeEach(async () => {
        await db.managedMachine.deleteMany();
        await db.machine.deleteMany();
        await db.accountChange.deleteMany();
    });

    function makeDevcontainerResource(containerId: string) {
        return {
            contributionRef: { pluginId: "happier.machine.devcontainer", localId: "devcontainer" },
            schemaVersion: 1,
            value: { containerId },
            devcontainerObservation: {
                nativeResourceId: containerId,
                user: "vscode",
                workspaceFolder: `/workspaces/${containerId}`,
                storage: { kind: "child", childPath: `/workspaces/${containerId}` },
            },
        };
    }

    async function createMachineRow(params: Readonly<{
        accountId: string;
        prefix: string;
        revokedAt?: Date | null;
        replacedByMachineId?: string | null;
    }>) {
        return db.machine.create({
            data: {
                id: `${params.prefix}-${randomUUID()}`,
                accountId: params.accountId,
                installationId: `inst-${params.prefix}-${randomUUID()}`,
                active: true,
                revokedAt: params.revokedAt ?? null,
                replacedByMachineId: params.replacedByMachineId ?? null,
                metadata: encodePlainMachineStoredContent({ host: params.prefix, platform: "linux" }),
                dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")),
            },
        });
    }

    it("readMachineDevcontainerChildrenInTx reuses preloaded rows with exact Map parity across all enrollment states and zero ManagedMachine SELECTs", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const otherAccount = await db.account.create({ data: { encryptionMode: "plain" } });
        const controller = await createMachineRow({ accountId: account.id, prefix: "ctrl" });
        const replacement = await createMachineRow({ accountId: account.id, prefix: "repl" });

        const activeDcGuest = await createMachineRow({ accountId: account.id, prefix: "dc-active" });
        const revokedDcGuest = await createMachineRow({ accountId: account.id, prefix: "dc-revoked", revokedAt: new Date() });
        const replacedDcGuest = await createMachineRow({
            accountId: account.id,
            prefix: "dc-replaced",
            replacedByMachineId: replacement.id,
        });
        const wrongHomeDcGuest = await createMachineRow({ accountId: account.id, prefix: "dc-wrong-home" });
        const wrongAccountDcGuest = await createMachineRow({ accountId: account.id, prefix: "dc-wrong-acct" });
        const activeHostedGuest = await createMachineRow({ accountId: account.id, prefix: "hosted-active" });
        const revokedHostedGuest = await createMachineRow({
            accountId: account.id,
            prefix: "hosted-revoked",
            revokedAt: new Date(),
        });

        const baseManaged = (overrides: Record<string, unknown>) => ({
            id: `mm-${randomUUID()}`,
            homeId,
            custodianAccountId: account.id,
            controllerMachineId: controller.id,
            controllerInstallationId: controller.installationId,
            admittedActionRequestId: `req-${randomUUID()}`,
            admittedInput: { enrollmentAccountId: account.id },
            launch: {},
            retention: { kind: "until-delete" },
            wakeOnAcceptedMessage: true,
            allocation: "bound",
            creationState: "active",
            resource: makeDevcontainerResource("dc-default") as any,
            ...overrides,
        });

        const rows: StoredManagedMachine[] = [];
        rows.push(await db.managedMachine.create({
            data: baseManaged({ enrolledMachineId: activeDcGuest.id, resource: makeDevcontainerResource("dc-active") }),
        }));
        rows.push(await db.managedMachine.create({
            data: baseManaged({ enrolledMachineId: revokedDcGuest.id, resource: makeDevcontainerResource("dc-revoked") }),
        }));
        rows.push(await db.managedMachine.create({
            data: baseManaged({ enrolledMachineId: replacedDcGuest.id, resource: makeDevcontainerResource("dc-replaced") }),
        }));
        rows.push(await db.managedMachine.create({
            data: baseManaged({
                homeId: foreignHomeId,
                enrolledMachineId: wrongHomeDcGuest.id,
                resource: makeDevcontainerResource("dc-wrong-home"),
            }),
        }));
        rows.push(await db.managedMachine.create({
            data: baseManaged({
                admittedInput: { enrollmentAccountId: otherAccount.id },
                enrolledMachineId: wrongAccountDcGuest.id,
                resource: makeDevcontainerResource("dc-wrong-acct"),
            }),
        }));
        rows.push(await db.managedMachine.create({
            data: baseManaged({
                controllerMachineId: null,
                controllerInstallationId: null,
                enrolledMachineId: activeHostedGuest.id,
                resource: {},
            }),
        }));
        rows.push(await db.managedMachine.create({
            data: baseManaged({
                controllerMachineId: null,
                controllerInstallationId: null,
                enrolledMachineId: revokedHostedGuest.id,
                resource: {},
            }),
        }));

        const allEnrolledIds = [
            activeDcGuest.id,
            revokedDcGuest.id,
            replacedDcGuest.id,
            wrongHomeDcGuest.id,
            wrongAccountDcGuest.id,
            activeHostedGuest.id,
            revokedHostedGuest.id,
        ];
        const allIds = [...allEnrolledIds, "absent-machine-id"];
        const preloaded = new Map<string, StoredManagedMachine>(
            rows.map((row) => [row.enrolledMachineId!, row]),
        );

        const canonicalAll = await inTx((tx) => readMachineDevcontainerChildrenInTx(tx, allIds));
        expect(canonicalAll.get(activeDcGuest.id)).toMatchObject({
            relation: { managedMachineKind: "devcontainer", parentMachineId: controller.id },
            observation: { nativeResourceId: "dc-active" },
        });
        expect(canonicalAll.has(activeHostedGuest.id)).toBe(true);
        expect(canonicalAll.get(activeHostedGuest.id)).toBeNull();
        // Revoked, replaced, wrong-home, wrong-account, revoked-hosted, and absent must all be omitted (not null).
        for (const nonCurrentId of [
            revokedDcGuest.id,
            replacedDcGuest.id,
            wrongHomeDcGuest.id,
            wrongAccountDcGuest.id,
            revokedHostedGuest.id,
            "absent-machine-id",
        ]) {
            expect(canonicalAll.has(nonCurrentId)).toBe(false);
        }

        // Preloaded call on all enrolled IDs must issue ZERO ManagedMachine SELECTs and match canonical Map entry-for-entry.
        const canonicalEnrolled = await inTx((tx) => readMachineDevcontainerChildrenInTx(tx, allEnrolledIds));
        const managedFinds: string[] = [];
        const stop = observeSqliteRequests({
            before: (req) => {
                if (req.model === "ManagedMachine" && req.action.startsWith("find")) {
                    managedFinds.push(req.action);
                }
            },
        });
        let preloadedResult: ReadonlyMap<string, unknown>;
        try {
            preloadedResult = await inTx((tx) =>
                (readMachineDevcontainerChildrenInTx as (
                    tx: Parameters<typeof readMachineDevcontainerChildrenInTx>[0],
                    ids: readonly string[],
                    preloadedByEnrolledMachineId?: ReadonlyMap<string, StoredManagedMachine>,
                ) => ReturnType<typeof readMachineDevcontainerChildrenInTx>)(tx, allEnrolledIds, preloaded),
            );
        } finally {
            stop();
        }
        expect(managedFinds).toHaveLength(0);
        expect([...preloadedResult.entries()].sort(([a], [b]) => a.localeCompare(b))).toEqual(
            [...canonicalEnrolled.entries()].sort(([a], [b]) => a.localeCompare(b)),
        );

        // Partial preload (half preloaded, half fetched from DB + absent ID) must also match canonicalAll entry-for-entry.
        const partialPreloaded = new Map<string, StoredManagedMachine>([
            [activeDcGuest.id, preloaded.get(activeDcGuest.id)!],
            [revokedDcGuest.id, preloaded.get(revokedDcGuest.id)!],
            [activeHostedGuest.id, preloaded.get(activeHostedGuest.id)!],
        ]);
        const partialResult = await inTx((tx) =>
            (readMachineDevcontainerChildrenInTx as (
                tx: Parameters<typeof readMachineDevcontainerChildrenInTx>[0],
                ids: readonly string[],
                preloadedByEnrolledMachineId?: ReadonlyMap<string, StoredManagedMachine>,
            ) => ReturnType<typeof readMachineDevcontainerChildrenInTx>)(tx, allIds, partialPreloaded),
        );
        expect([...partialResult.entries()].sort(([a], [b]) => a.localeCompare(b))).toEqual(
            [...canonicalAll.entries()].sort(([a], [b]) => a.localeCompare(b)),
        );
    });

    it("invalidateManagedMachinesInTx emits devcontainerChild matching canonical readMachineDevcontainerChildInTx across transitions and re-enrollment", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const controller = await createMachineRow({ accountId: account.id, prefix: "ctrl-inv" });
        const oldGuest = await createMachineRow({ accountId: account.id, prefix: "guest-old" });
        const newGuest = await createMachineRow({ accountId: account.id, prefix: "guest-new" });

        const created = await db.managedMachine.create({
            data: {
                id: `mm-inv-${randomUUID()}`,
                homeId,
                custodianAccountId: account.id,
                controllerMachineId: controller.id,
                controllerInstallationId: controller.installationId,
                admittedActionRequestId: `req-inv-${randomUUID()}`,
                admittedInput: { enrollmentAccountId: account.id },
                launch: {},
                retention: { kind: "until-delete" },
                wakeOnAcceptedMessage: true,
                allocation: "bound",
                creationState: "active",
                resource: makeDevcontainerResource("dc-inv") as any,
                enrolledMachineId: oldGuest.id,
            },
        });

        const emitted: Array<{ machineId: string; devcontainerChild: unknown }> = [];
        const emitSpy = vi.spyOn(eventRouter, "emitUpdate").mockImplementation((event: any) => {
            if (event?.payload?.body?.t === "update-machine") {
                emitted.push({
                    machineId: event.payload.body.machineId,
                    devcontainerChild: event.payload.body.devcontainerChild,
                });
            }
        });
        try {
            // Re-enroll oldGuest -> newGuest: oldGuest is NOT in freshByEnrolledMachineId (fallback lookup),
            // newGuest IS in freshByEnrolledMachineId (preloaded).
            await inTx(async (tx) => {
                await tx.managedMachine.update({
                    where: { id: created.id },
                    data: { enrolledMachineId: newGuest.id },
                });
                await invalidateManagedMachinesInTx(tx, [created]);
            });
            const [expectedOld, expectedNew] = await inTx(async (tx) => [
                await readMachineDevcontainerChildInTx(tx, oldGuest.id),
                await readMachineDevcontainerChildInTx(tx, newGuest.id),
            ]);
            expect(expectedOld).toBeNull();
            expect(expectedNew).toMatchObject({
                relation: { managedMachineId: created.id, parentMachineId: controller.id },
            });
            expect(emitted.find((e) => e.machineId === oldGuest.id)?.devcontainerChild).toEqual(expectedOld);
            expect(emitted.find((e) => e.machineId === newGuest.id)?.devcontainerChild).toEqual(expectedNew);
        } finally {
            emitSpy.mockRestore();
        }
    });
});
