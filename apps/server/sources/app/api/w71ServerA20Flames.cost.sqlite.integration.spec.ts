import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Socket } from "socket.io";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { decodeBase64 } from "privacy-kit";
import {
    AccountProfileResponseSchema,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
} from "@happier-dev/protocol";
import { AccountSelfProfileV1Schema } from "@happier-dev/protocol/account/profile";
import { ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1 } from "@happier-dev/protocol/machines/machineAccessV1";
import {
    ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
    CALLER_MACHINE_DRIVE_REACH_PATH_V1,
    MACHINE_DRIVE_REACH_GET_ACTION_ID_V1,
} from "@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1";
import {
    evaluateAccountStoredContentSocketCompatibility,
    writeAccountStoredContentCompatibilityForSocket,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import { eventRouter, type ClientConnection } from "@/app/events/eventRouter";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import {
    createAccountTokenForTests,
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { withAuthenticatedTestApp } from "./testkit/sqliteFastify";
import { createFakeSocket, getSocketHandler } from "./testkit/socketHarness";
import { homeDomainActionPathForMethod } from "./routes/actions/homeDomainActionRoute";
import { registerAccountProfileRoute } from "./routes/account/registerAccountProfileRoute";
import { registerCloudMachineDefaultAccessRoutes } from "./routes/machines/registerCloudMachineDefaultAccessRoutes";
import { registerMachineDriveReachRoutes } from "./routes/machines/registerMachineDriveReachRoutes";
import { registerMachineDaemonStateHandler } from "./socket/machineDaemonStateHandler";
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from "./socket/machineSocketInstallationProof";

function countFingerprint(
    fingerprints: ReadonlyArray<{ verb: string; table: string | null; count: number }> | undefined,
    verb: string,
    table: string,
): number {
    return (fingerprints ?? [])
        .filter(fp => fp.verb === verb && fp.table === table)
        .reduce((sum, fp) => sum + fp.count, 0);
}

describe("W71 clean server A20 SQL & TX cost contracts (SQLite WAL integration)", () => {
    let harness: LightSqliteHarness;
    const activeConnections: Array<{ userId: string; connection: ClientConnection }> = [];

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w71-a20-flames-",
            initAuth: true,
            initEncrypt: true,
            initFiles: false,
        });
    }, 180_000);

    afterEach(async () => {
        eventRouter.clearIo();
        for (const entry of activeConnections.splice(0)) {
            eventRouter.removeConnection(entry.userId, entry.connection);
        }
        vi.restoreAllMocks();
        harness.resetEnv({
            HAPPIER_SQL_TELEMETRY: "1",
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
        });
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.accountSignIn.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it("GET /v1/account/profile?projection=self runs zero interactive transactions and preserves exact contract", async () => {
        const account = await db.account.create({
            data: {
                publicKey: randomUUID(),
                encryptionMode: "plain",
                name: "Grace Hopper",
                username: "grace",
                avatar: {
                    width: 256,
                    height: 256,
                    thumbhash: "1QcSHQRnh493V4dIh4eXh1h4kJUI",
                    path: "avatars/grace.webp",
                } as any,
            },
            select: { id: true },
        });
        const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${token}` };

        await withAuthenticatedTestApp(registerAccountProfileRoute, async (app) => {
            // Warm up auth and statement caches.
            expect((await app.inject({ method: "GET", url: "/v1/account/profile?projection=self", headers })).statusCode).toBe(200);

            const fullRes = await app.inject({ method: "GET", url: "/v1/account/profile", headers });
            expect(fullRes.statusCode).toBe(200);
            const fullBody = AccountProfileResponseSchema.parse(fullRes.json());

            const { result: selfRes, summary } = await captureSqlTelemetry(() =>
                app.inject({ method: "GET", url: "/v1/account/profile?projection=self", headers }),
            );
            expect(selfRes.statusCode).toBe(200);
            const selfBody = AccountSelfProfileV1Schema.parse(selfRes.json());

            expect(selfBody.id).toBe(account.id);
            expect(selfBody.name).toBe(fullBody.name);
            expect(selfBody.firstName).toBe(fullBody.firstName);
            expect(selfBody.lastName).toBe(fullBody.lastName);
            expect(selfBody.username).toBe(fullBody.username);
            expect(selfBody.avatar).toEqual(fullBody.avatar);

            // Unauthenticated & invalid projection contracts remain intact.
            expect((await app.inject({ method: "GET", url: "/v1/account/profile?projection=self" })).statusCode).toBe(401);
            expect((await app.inject({ method: "GET", url: "/v1/account/profile?projection=invalid", headers })).statusCode).toBe(400);

            const diag = `sql=${summary!.sqlCount} orm=${summary!.ormCount} tx=${summary!.txCount} fp=${JSON.stringify(summary!.sqlFingerprints)}`;
            expect(summary!.txCount, diag).toBe(0);
            expect(summary!.sqlCount, diag).toBeLessThanOrEqual(2);
            expect(countFingerprint(summary!.sqlFingerprints, "SELECT", "Account"), diag).toBeLessThanOrEqual(2);
        }, { authentication: "real" });
    });

    it("single-query cloud-machine-default-access and machine-drive-reach GET routes run zero interactive transactions", async () => {
        const account = await db.account.create({
            data: {
                publicKey: randomUUID(),
                encryptionMode: "plain",
                cloudMachineDefaultAccess: "restricted",
                machineDriveReach: { kind: "own_machine" },
            },
            select: { id: true },
        });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                installationId: "inst-drive-reach",
                active: true,
                lastActiveAt: new Date(),
                metadata: encodePlainMachineStoredContent({
                    host: "box",
                    platform: "linux",
                    happyCliVersion: "0.3.0",
                    homeDir: "/home/u",
                    happyHomeDir: "/home/u/.happier",
                }),
                daemonState: encodePlainMachineStoredContent({ status: "running" }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                driveReach: { kind: "any" },
            },
            select: { id: true },
        });
        const token = await auth.createToken(account.id, undefined, { kind: "account", authority: "present_user", signIn: "new" });
        const headers = { authorization: `Bearer ${token}` };

        await withAuthenticatedTestApp((app) => {
            registerCloudMachineDefaultAccessRoutes(app);
            registerMachineDriveReachRoutes(app);
        }, async (app) => {
            const cloudUrl = ACCOUNT_CLOUD_MACHINE_DEFAULT_ACCESS_PATH_V1;
            const callerUrl = CALLER_MACHINE_DRIVE_REACH_PATH_V1;
            const machineUrl = homeDomainActionPathForMethod(MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, "GET")
                .replace(":machineId", machine.id);
            const accountUrl = homeDomainActionPathForMethod(ACCOUNT_MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, "GET");

            // Warmup
            expect((await app.inject({ method: "GET", url: cloudUrl, headers })).statusCode).toBe(200);

            const cloud = await captureSqlTelemetry(() => app.inject({ method: "GET", url: cloudUrl, headers }));
            expect(cloud.result.statusCode).toBe(200);
            expect(cloud.result.json()).toEqual({ cloudMachineDefaultAccess: "restricted" });
            expect(cloud.summary!.txCount, `cloud tx=${cloud.summary!.txCount} sql=${cloud.summary!.sqlCount}`).toBe(0);

            const caller = await captureSqlTelemetry(() => app.inject({ method: "GET", url: callerUrl, headers }));
            expect(caller.result.statusCode).toBe(200);
            expect(caller.result.json()).toEqual({ rule: { kind: "machines", machineIds: [] } });
            expect(caller.summary!.txCount, `caller tx=${caller.summary!.txCount} sql=${caller.summary!.sqlCount}`).toBe(0);

            const machineReach = await captureSqlTelemetry(() => app.inject({ method: "GET", url: machineUrl, headers }));
            expect(machineReach.result.statusCode).toBe(200);
            expect(machineReach.result.json()).toEqual({
                rule: { kind: "any" },
                accountDefault: { kind: "own_machine" },
                override: { kind: "any" },
            });
            expect(machineReach.summary!.txCount, `machine tx=${machineReach.summary!.txCount} sql=${machineReach.summary!.sqlCount}`).toBe(0);

            const accountReach = await captureSqlTelemetry(() => app.inject({ method: "GET", url: accountUrl, headers }));
            expect(accountReach.result.statusCode).toBe(200);
            expect(accountReach.result.json()).toEqual({
                rule: { kind: "own_machine" },
                override: { kind: "own_machine" },
            });
            expect(accountReach.summary!.txCount, `account tx=${accountReach.summary!.txCount} sql=${accountReach.summary!.sqlCount}`).toBe(0);

            // 404 on unknown machine preserved.
            const missingUrl = homeDomainActionPathForMethod(MACHINE_DRIVE_REACH_GET_ACTION_ID_V1, "GET")
                .replace(":machineId", randomUUID());
            expect((await app.inject({ method: "GET", url: missingUrl, headers })).statusCode).toBe(404);
        }, { authentication: "real" });
    });

    it("machine-update-state coalesces daemonState and presence into a single UPDATE Machine without regressing offline recovery or monotonicity", async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: "plain" },
            select: { id: true },
        });
        const initialLastActiveAt = new Date(Date.now() - 120_000);
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                installationId: "inst-daemon-state",
                active: false,
                lastActiveAt: initialLastActiveAt,
                metadata: encodePlainMachineStoredContent({
                    host: "daemon-box",
                    platform: "linux",
                    happyCliVersion: "0.3.0",
                    homeDir: "/home/u",
                    happyHomeDir: "/home/u/.happier",
                }),
                daemonState: encodePlainMachineStoredContent({ status: "starting", pid: 100 }),
                daemonStateVersion: 1,
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            },
            select: { id: true },
        });

        const emitted: Array<{ event: string; payload: unknown }> = [];
        const machineSocket = createFakeSocket({
            id: "machine-sock-1",
            data: {
                userId: account.id,
                clientType: "machine-scoped",
                machineId: machine.id,
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: "inst-daemon-state",
            },
        });
        const userSocket = createFakeSocket({
            id: "user-sock-1",
            data: {
                userId: account.id,
                clientType: "user-scoped",
            },
        });
        userSocket.emit = vi.fn((event: string, payload: unknown) => {
            emitted.push({ event, payload });
            return true;
        }) as unknown as typeof userSocket.emit;
        writeAccountStoredContentCompatibilityForSocket(
            machineSocket as unknown as Socket,
            evaluateAccountStoredContentSocketCompatibility({
                accountStoredContentCompatibility: { v: 1, protocolVersion: 4 },
            }),
        );
        const machineConn: ClientConnection = {
            connectionType: "machine-scoped",
            socket: machineSocket as unknown as Socket,
            userId: account.id,
            machineId: machine.id,
        };
        const userConn: ClientConnection = {
            connectionType: "user-scoped",
            socket: userSocket as unknown as Socket,
            userId: account.id,
        };
        eventRouter.addConnection(account.id, machineConn);
        eventRouter.addConnection(account.id, userConn);
        activeConnections.push({ userId: account.id, connection: machineConn }, { userId: account.id, connection: userConn });

        registerMachineDaemonStateHandler(account.id, machineSocket as unknown as Socket);
        const handler = getSocketHandler(machineSocket, "machine-update-state");

        // 1) Offline -> online transition: must emit machine-activity recovery AND execute only 1 UPDATE Machine.
        const stateV2 = encodePlainMachineStoredContent({ status: "running", pid: 200 });
        const offlineUpdate = await captureSqlTelemetry(async () => {
            let ack: unknown;
            await handler({
                machineId: machine.id,
                daemonState: stateV2,
                expectedVersion: 1,
                expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            }, (res: unknown) => { ack = res; });
            return ack;
        });
        expect(offlineUpdate.result).toEqual({ result: "success", version: 2 });
        const afterOffline = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
        expect(afterOffline.daemonStateVersion).toBe(2);
        expect(afterOffline.active).toBe(true);
        expect(afterOffline.lastActiveAt.getTime()).toBeGreaterThan(initialLastActiveAt.getTime());
        expect(emitted.some(e => e.event === "ephemeral")).toBe(true);
        const offlineMachineUpdates = countFingerprint(offlineUpdate.summary!.sqlFingerprints, "UPDATE", "Machine");
        expect(offlineMachineUpdates, `offline fp=${JSON.stringify(offlineUpdate.summary!.sqlFingerprints)}`).toBe(1);

        // 2) Steady-state online update: must execute only 1 UPDATE Machine!
        const stateV3 = encodePlainMachineStoredContent({ status: "running", pid: 201 });
        const onlineUpdate = await captureSqlTelemetry(async () => {
            let ack: unknown;
            await handler({
                machineId: machine.id,
                daemonState: stateV3,
                expectedVersion: 2,
                expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
            }, (res: unknown) => { ack = res; });
            return ack;
        });
        expect(onlineUpdate.result).toEqual({ result: "success", version: 3 });
        const onlineMachineUpdates = countFingerprint(onlineUpdate.summary!.sqlFingerprints, "UPDATE", "Machine");
        expect(onlineMachineUpdates, `online fp=${JSON.stringify(onlineUpdate.summary!.sqlFingerprints)}`).toBe(1);

        // 3) Future stored lastActiveAt monotonicity: daemonState advances, lastActiveAt must NOT regress!
        const futureLastActiveAt = new Date(Date.now() + 600_000);
        await db.machine.update({ where: { id: machine.id }, data: { lastActiveAt: futureLastActiveAt } });
        const stateV4 = encodePlainMachineStoredContent({ status: "running", pid: 202 });
        let futureAck: unknown;
        await handler({
            machineId: machine.id,
            daemonState: stateV4,
            expectedVersion: 3,
            expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        }, (res: unknown) => { futureAck = res; });
        expect(futureAck).toEqual({ result: "success", version: 4 });
        const afterFuture = await db.machine.findUniqueOrThrow({ where: { id: machine.id } });
        expect(afterFuture.daemonStateVersion).toBe(4);
        expect(afterFuture.lastActiveAt.getTime()).toBe(futureLastActiveAt.getTime());
    });
});
