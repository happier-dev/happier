import { machineRegistrationKeys } from "../../../../testkit/machineRegistrationKeys.testkit";
import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { inTx } from "@/storage/inTx";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import tweetnacl from "tweetnacl";
import { io as ioClient } from "socket.io-client";
import { startSocket } from "@/app/api/socket";
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
    computeContentPublicKeyFingerprint,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from "@happier-dev/protocol";
import { db } from "@/storage/db";
import { auth } from "@/app/auth/auth";
import { revokeAccountSignInInTx } from "@/app/auth/accountSignIns";
import { createAccountSignInInTx } from "@/app/auth/accountSignIns";
import { randomBytes, randomUUID } from "node:crypto";
import { eventRouter } from "@/app/events/eventRouter";
import { applyVerifiedMachineRegistrationReplacement } from "@/app/machines/applyVerifiedMachineRegistrationReplacement";
import { hasCurrentSessionScopedMachineAccessInTx } from "@/app/api/socket/sessionScopedBinding";
import { createSessionMachineAccessKeyInTx } from "@/app/accessKeys/sessionMachineAccessKeyMutations";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { withAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { createSocketRoomDiscoveryHarness } from '../../testkit/socketHarness';
import { getMachineSocketRoom, getSignInRevocationSocketRoom } from '@/app/api/socketRooms';
import { deriveAccountEncryptionMigrationKeyFingerprints } from "@/app/encryption/accountEncryptionTransition";
import { registerAccountEncryptionMigrateRoutes } from "../account/registerAccountEncryptionMigrateRoutes";
import { machinesRoutes } from "./machinesRoutes";
import { seedBundledManagedAvailability } from '@/app/machines/managed/managedProjectionVolume.composed.testkit';
import { admitManagedControl } from '@/app/machines/managed/managedMutations';
import { MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';

describe("machinesRoutes machine replacement", () => {
    let harness: LightSqliteHarness;
    let accountId: string;
    let installation: ReturnType<typeof tweetnacl.sign.keyPair>;
    let fingerprint: string;
    let recoverySecret: Uint8Array;
    const connectedMachines = new Set<string>();
    const homeId = `srv_${'a'.repeat(32)}`;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: "happier-machine-route-replacement-", initAuth: true,
        initEncrypt: true, env: { HAPPIER_SERVER_IDENTITY_ID: homeId } }); }, 120_000);
    beforeEach(async () => {
        connectedMachines.clear();
        harness.resetEnv();
        recoverySecret = randomBytes(32);
        const binding = createSignedAccountContentBinding(undefined, tweetnacl.sign.keyPair.fromSeed(recoverySecret));
        accountId = (await db.account.create({ data: { ...binding, encryptionMode: "e2ee" } })).id;
        installation = installationKeyPairFixture();
        fingerprint = computeContentPublicKeyFingerprint(binding.contentPublicKey);
        await db.machine.create({ data: { id: "m1", accountId, metadata: "old-meta", installationId: "install-1",
            installationMlDsa65PublicKey: new Uint8Array(installation.publicKey), contentPublicKeyFingerprint: fingerprint } });
    });
    afterEach(async () => {
        eventRouter.clearIo();
        await db.managedMachine.deleteMany(); await db.accessKey.deleteMany(); await db.automationAssignment.deleteMany(); await db.automation.deleteMany();
        await db.session.deleteMany(); await db.machine.deleteMany(); await db.accountChange.deleteMany(); await db.account.deleteMany();
    });
    afterAll(async () => { if (harness) await harness.close(); });

    function proposal(replacesMachineId?: string, key = installation, installationId = "install-1", dataEncryptionKey: string | null = null, machineId = "m2") {
        const payload = { version: 1 as const, ...machineRegistrationKeys(key), installationId, machineId, accountId,
            contentPublicKeyFingerprint: fingerprint, ...(replacesMachineId ? { replacesMachineId, replacementReason: "reauth" as const } : {}) };
        return { id: machineId, metadata: "new-meta", dataEncryptionKey, installationId: payload.installationId,
            ...machineRegistrationKeys(key), contentPublicKeyFingerprint: fingerprint,
            installationProof: signMachineInstallationProof({ payload, privateKey: key.secretKey }),
            ...(replacesMachineId ? { replacesMachineId, replacementReason: "reauth" } : {}) };
    }
    async function invoke(payload: unknown, options: { method?: "POST" | "DELETE"; path?: string; legacy?: boolean; token?: string } = {}) {
        let result!: { statusCode: number; body: string; json: () => unknown };
        await withAuthenticatedTestApp(app => {
            app.decorate('machineDaemonPresence', createSocketRoomDiscoveryHarness(async room => [...connectedMachines]
                .filter(machineId => room === getMachineSocketRoom(accountId, machineId))
                .map(machineId => ({ data: { userId: accountId, clientType: 'machine-scoped', machineId } }))));
            machinesRoutes(app);
        }, async app => {
            const response = await app.inject({ method: options.method ?? "POST", url: options.path ?? "/v1/machines", headers: {
                ...(options.token ? { authorization: `Bearer ${options.token}` } : { "x-test-user-id": accountId }),
                ...(options.legacy ? {} : buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)),
            }, ...(payload === undefined ? {} : { payload }) });
            result = { statusCode: response.statusCode, body: response.body, json: () => response.json() };
        }, { authentication: options.token ? "real" : undefined });
        return result;
    }
    async function readyReplacement(plain = false, connected = true) {
        if (plain) {
            await db.account.update({ where: { id: accountId }, data: { encryptionMode: "plain" } });
            await db.machine.update({ where: { id: "m1" }, data: { metadata: encodePlainMachineStoredContent({ host: "old" }),
                dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"), contentPublicKeyFingerprint: null } });
        }
        await db.machine.create({ data: { id: "m2", accountId, metadata: plain ? encodePlainMachineStoredContent({ host: "new" }) : "new-meta",
            dataEncryptionKey: plain ? Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64") : null,
            contentPublicKeyFingerprint: plain ? null : fingerprint, active: true, lastActiveAt: new Date() } });
        if (connected) connectedMachines.add('m2');
    }

    async function signedCredential(kind: "account" | "terminal", extras?: Record<string, unknown>) {
        const signInId = await inTx(tx => createAccountSignInInTx(tx, { accountId, kind }));
        return auth.createToken(accountId, extras, {
            signIn: { existing: signInId }, kind, authority: kind === "terminal" ? "account_automation" : "present_user",
        });
    }

    it.each(["POST", "DELETE"] as const)("requires a non-Machine present user for %s replacement", async method => {
        const token = await signedCredential("account");
        const sid = (await auth.verifyToken(token))?.signIn?.id;
        if (!sid) throw new Error("Missing recorded sign-in");
        await db.machine.update({ where: { id: "m1" }, data: { signInId: sid } });
        const before = await db.machine.findUniqueOrThrow({ where: { id: "m1" } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const response = await app.inject({ method, url: "/v1/machines/m1/replacement",
                headers: { authorization: `Bearer ${token}` },
                ...(method === "POST" ? { payload: { replacementMachineId: "m2" } } : {}),
            });
            expect(response.statusCode, response.body).toBe(403);
            expect(response.json()).toEqual({ error: "present_user_required" });
            expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" } })).toEqual(before);
        }, { authentication: "real" });
    });

    it("carries the registering terminal credential across automatic replacement and signs it out on removal", async () => {
        const terminal = await signedCredential("terminal", { session: randomUUID() });
        const signInId = (await auth.verifyToken(terminal))?.signIn?.id;
        expect(signInId).toBeDefined();
        const person = await signedCredential("account");
        const disconnected: string[] = [];
        eventRouter.setIo({ to: rooms => ({
            emit: () => undefined,
            disconnectSockets: () => disconnected.push(...(Array.isArray(rooms) ? rooms : [rooms])),
        }) });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const request = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => app.inject({
                method, url, headers: { authorization: `Bearer ${token}` }, payload,
            });
            const rejoin = await request("POST", "/v1/machines", terminal, { id: "m1", metadata: "opaque" });
            expect(rejoin.statusCode).toBe(200);
            expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" }, select: { signInId: true } }))
                .toEqual({ signInId });
            const sibling = await request("POST", "/v1/machines", terminal, proposal());
            expect(sibling.statusCode).toBe(409);
            expect(await db.machine.findUnique({ where: { id: "m2" } })).toBeNull();
            const replacement = await request("POST", "/v1/machines", terminal, proposal("m1"));
            expect(replacement.statusCode).toBe(200);
            expect(replacement.json()).toMatchObject({ machine: { id: "m2" }, machineReplacement: { status: "applied" } });
            expect(await db.machine.findUniqueOrThrow({ where: { id: "m2" }, select: { signInId: true } }))
                .toEqual({ signInId });
            expect(disconnected).toEqual([getMachineSocketRoom(accountId, "m1")]);
            expect((await request("GET", "/v1/machines", terminal)).statusCode).toBe(200);
            expect((await request("POST", "/v1/machines/m2/revoke", person)).statusCode).toBe(200);
            expect(disconnected).toContain(getSignInRevocationSocketRoom(accountId, signInId!));
            expect((await request("GET", "/v1/machines", terminal)).statusCode).toBe(401);
            const refused = await request("POST", "/v1/machines", person, proposal());
            expect(refused.statusCode).toBe(410);
            expect(refused.json()).toEqual({ error: "machine_revoked" });
        }, { authentication: "real" });
    });

    it.each([{ custody: 'classical', enroll: false }, { custody: 'initially enrolled', enroll: true }])("retires the predecessor sign-in when a fresh sign-in replaces the same installation ($custody)", async ({ enroll }) => {
        const predecessor = await signedCredential("terminal", { session: randomUUID() });
        const replacement = await signedCredential("terminal", { session: randomUUID() });
        const sibling = await signedCredential("terminal", { session: randomUUID() });
        const disconnected: string[] = [];
        eventRouter.setIo({ to: rooms => ({
            emit: () => undefined,
            disconnectSockets: () => disconnected.push(...(Array.isArray(rooms) ? rooms : [rooms])),
        }) });

        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const request = (method: "GET" | "POST", token: string, payload?: unknown) => app.inject({
                method, url: "/v1/machines", headers: { authorization: `Bearer ${token}` }, payload,
            });
            expect((await request("POST", predecessor, sameMachineProposal())).statusCode).toBe(200);
            expect((await request("GET", predecessor)).statusCode).toBe(200);
            let payload = proposal("m1");
            if (enroll) {
                const enrollment = await enrollE2eeFixtureAccount(accountId, recoverySecret);
                fingerprint = computeContentPublicKeyFingerprint(decodeBase64(enrollment.binding.xWingDraft11Pk, 'base64url'));
                const key = createMachineDataEncryptionKeyV1({ contentRoot: deriveAccountContentRootV2(recoverySecret), randomBytes });
                payload = proposal("m1", installation, "install-1", encodeBase64(key.dataEncryptionKey));
            }
            const registered = await request("POST", replacement, payload);
            expect(registered.statusCode, registered.body).toBe(200);
            expect(registered.json()).toMatchObject({ machine: { id: "m2" }, machineReplacement: { status: "applied" } });

            expect.soft((await request("GET", predecessor)).statusCode).toBe(401);
            expect((await request("GET", replacement)).statusCode).toBe(200);
            expect((await request("GET", sibling)).statusCode).toBe(200);

            const publication = { accountId, kind: 'machine', entityId: 'm1' } as const;
            const beforeReplay = await db.accountChange.findMany({ where: publication });
            expect(beforeReplay).toHaveLength(1);
            expect(disconnected).toContain(getMachineSocketRoom(accountId, 'm1'));
            disconnected.length = 0;
            const replay = await request("POST", replacement, payload);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toMatchObject({ machine: { id: "m2" }, machineReplacement: { status: "alreadyApplied", replacesMachineId: "m1" } });
            expect(await db.accountChange.findMany({ where: publication })).toEqual(beforeReplay);
            expect(disconnected).toEqual([]);
        }, { authentication: "real" });
    });

    it("keeps the predecessor sign-in when another key claims its installation names", async () => {
        const incumbent = await signedCredential("terminal", { session: randomUUID() });
        const other = await signedCredential("terminal", { session: randomUUID() });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const request = (method: "GET" | "POST", token: string, payload?: unknown) => app.inject({
                method, url: "/v1/machines", headers: { authorization: `Bearer ${token}` }, payload,
            });
            expect((await request("POST", incumbent, sameMachineProposal())).statusCode).toBe(200);
            const otherKey = { ...installationKeyPairFixture(), ed25519PublicKey: installation.ed25519PublicKey };
            const registered = await request("POST", other, proposal("m1", otherKey));
            expect(registered.statusCode, registered.body).toBe(200);
            expect((await request("GET", incumbent)).statusCode).toBe(200);
        }, { authentication: "real" });
    });

    it("refuses ordinary registration from another sign-in with the re-pair cause and keeps the incumbent bound", async () => {
        const incumbent = await signedCredential("terminal", { session: randomUUID() });
        const other = await signedCredential("terminal", { session: randomUUID() });
        // Remove needs a present-user sign-in (`requireNonMachinePresentUserSignIn`).
        const person = await signedCredential("account");
        const incumbentSignInId = (await auth.verifyToken(incumbent))?.signIn?.id;

        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const request = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => app.inject({
                method, url, headers: { authorization: `Bearer ${token}` }, payload,
            });
            expect((await request("POST", "/v1/machines", incumbent, proposal())).statusCode).toBe(200);
            // Socket admission accepts only the bound sign-in, so a success here would start a daemon that can never connect.
            for (const payload of [{ id: "m2", metadata: "opaque" }, proposal()]) {
                const refused = await request("POST", "/v1/machines", other, payload);
                expect(refused.statusCode, refused.body).toBe(403);
                expect(refused.json()).toEqual({ error: "invalid-params", reason: "machine_registration_sign_in_required" });
            }
            expect(await db.machine.findUniqueOrThrow({ where: { id: "m2" }, select: { signInId: true } }))
                .toEqual({ signInId: incumbentSignInId });
            expect((await request("POST", "/v1/machines", incumbent, proposal())).statusCode).toBe(200);
            expect((await request("POST", "/v1/machines/m2/revoke", person)).statusCode).toBe(200);
            expect.soft((await request("GET", "/v1/machines", incumbent)).statusCode).toBe(401);
            expect((await request("GET", "/v1/machines", other)).statusCode).toBe(200);
        }, { authentication: "real" });
    });

    function sameMachineProposal(rePairSignInId?: string, key = installation) {
        const payload = {
            version: 1 as const, ...machineRegistrationKeys(key), machineId: "m1", installationId: "install-1", accountId,
            contentPublicKeyFingerprint: fingerprint, ...(rePairSignInId ? { rePairSignInId } : {}),
        };
        return { id: "m1", metadata: "opaque", installationId: payload.installationId,
            ...machineRegistrationKeys(key), contentPublicKeyFingerprint: fingerprint,
            installationProof: signMachineInstallationProof({ payload, privateKey: key.secretKey }),
            ...(rePairSignInId ? { rePairSignIn: true } : {}),
        };
    }

    const createPairedCredential = (signIn: "new" | { none: "readiness" }) =>
        signIn === "new"
            ? signedCredential("terminal", { session: randomUUID() })
            : auth.createToken(accountId, { session: randomUUID() }, { signIn, kind: "terminal", authority: "account_automation" });

    it("retires the incumbent credential and socket on explicit same-Machine re-pair, then Remove retires the new credential", async () => {
        const incumbent = await createPairedCredential("new");
        const fresh = await createPairedCredential("new");
        const third = await signedCredential("account");
        const freshSignInId = (await auth.verifyToken(fresh))?.signIn?.id;
        if (!freshSignInId) throw new Error("Fresh terminal credential has no sign-in row");

        await withAuthenticatedTestApp(app => { startSocket(app); machinesRoutes(app); }, async app => {
            const request = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => app.inject({
                method, url, headers: { authorization: `Bearer ${token}` }, payload,
            });
            expect((await request("POST", "/v1/machines", incumbent, sameMachineProposal())).statusCode).toBe(200);
            const origin = await app.listen({ host: "127.0.0.1", port: 0 });
            const socket = ioClient(origin, { path: "/v1/updates", transports: ["websocket"], reconnection: false,
                autoConnect: false, auth: { token: incumbent, clientType: "user-scoped" } });
            try {
                await new Promise<void>((resolve, reject) => {
                    socket.once("connect", resolve);
                    socket.once("connect_error", reject);
                    socket.connect();
                });
                await socket.timeout(5000).emitWithAck("ping");
                const incumbentSignInId = (await auth.verifyToken(incumbent))?.signIn?.id;
                expect(incumbentSignInId).toBeTruthy();
                const ordinary = await request("POST", "/v1/machines", fresh, sameMachineProposal());
                expect(ordinary.statusCode).toBe(403);
                expect(await db.machine.findUnique({ where: { id: "m1" }, select: { signInId: true } }))
                    .toEqual({ signInId: incumbentSignInId });

                const unsignedIntent = await request("POST", "/v1/machines", fresh, { ...sameMachineProposal(), rePairSignIn: true });
                const wrongCredential = await request("POST", "/v1/machines", third, sameMachineProposal(freshSignInId));
                const wrongInstallation = await request("POST", "/v1/machines", fresh, sameMachineProposal(freshSignInId, installationKeyPairFixture()));
                expect.soft(unsignedIntent.statusCode).toBe(400);
                expect.soft(wrongCredential.statusCode).toBe(400);
                expect.soft(wrongInstallation.statusCode).toBe(409);
                expect.soft(socket.connected).toBe(true);

                const disconnected = new Promise<void>(resolve => { socket.once("disconnect", () => resolve()); });
                const repaired = await request("POST", "/v1/machines", fresh, sameMachineProposal(freshSignInId));
                expect(repaired.statusCode, repaired.body).toBe(200);
                expect(repaired.json()).toMatchObject({ machine: { id: "m1" }, machineSignInRePair: true });
                await disconnected;
                const reconnectRefused = new Promise<void>((resolve, reject) => {
                    socket.once("connect_error", () => resolve());
                    socket.once("connect", () => reject(new Error("Retired credential reconnected")));
                });
                socket.connect();
                await reconnectRefused;
                expect((await request("GET", "/v1/machines", incumbent)).statusCode).toBe(401);
                expect((await request("GET", "/v1/machines", fresh)).statusCode).toBe(200);
                expect((await request("POST", "/v1/machines/m1/revoke", third)).statusCode).toBe(200);
                expect((await request("GET", "/v1/machines", fresh)).statusCode).toBe(401);
                expect((await request("GET", "/v1/machines", third)).statusCode).toBe(200);
            } finally {
                socket.disconnect();
            }
        }, { authentication: "real" });
    });

    it("allows explicit same-Machine re-pair after Devices Sign out revokes the bound sign-in", async () => {
        const original = await createPairedCredential("new");
        const fresh = await createPairedCredential("new");
        const originalSignInId = (await auth.verifyToken(original))?.signIn?.id;
        const freshSignInId = (await auth.verifyToken(fresh))?.signIn?.id;
        if (!originalSignInId || !freshSignInId) throw new Error("Expected terminal sign-in rows");

        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const request = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => app.inject({
                method, url, headers: { authorization: `Bearer ${token}` }, payload,
            });
            expect((await request("POST", "/v1/machines", original, sameMachineProposal(originalSignInId))).statusCode).toBe(200);
            expect(await inTx(tx => revokeAccountSignInInTx(tx, accountId, originalSignInId))).toBe(true);
            expect((await request("GET", "/v1/machines", original)).statusCode).toBe(401);
            const rePaired = await request("POST", "/v1/machines", fresh, sameMachineProposal(freshSignInId));
            expect(rePaired.statusCode, rePaired.body).toBe(200);
            expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" }, select: { signInId: true } }))
                .toEqual({ signInId: freshSignInId });
        }, { authentication: "real" });
    });

    // A 0.2 Machine row never recorded the sign-in that registered it; a 0.3 row names it.
    it.each([["a 0.3 Machine", true], ["a Machine from 0.2", false]] as const)(
        "lets the same installation continue its Sessions as %s after Sign out everywhere", async (_name, recordsSignIn) => {
        const original = await createPairedCredential("new");
        const session = await db.session.create({ data: { accountId, tag: "before-sign-out", metadata: "encrypted-session", encryptionMode: "e2ee" } });
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const request = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => app.inject({
                method, url, headers: { authorization: `Bearer ${token}` }, payload,
            });
            if (recordsSignIn) expect((await request("POST", "/v1/machines", original, sameMachineProposal())).statusCode).toBe(200);
            expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId, machineId: "m1", sessionId: session.id, data: "sealed-access-key" })))
                .toMatchObject({ ok: true });

            await auth.signOutEverywhere(accountId);
            expect((await request("GET", "/v1/machines", original)).statusCode).toBe(401);
            const before = await db.machine.findUniqueOrThrow({ where: { id: "m1" } });

            const fresh = await createPairedCredential("new");
            const freshSignInId = (await auth.verifyToken(fresh))?.signIn?.id;
            if (!freshSignInId) throw new Error("Fresh terminal credential has no sign-in row");
            const stranger = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
            const strangerSignInId = await inTx(tx => createAccountSignInInTx(tx, { accountId: stranger.id, kind: "terminal" }));
            const strangerToken = await auth.createToken(stranger.id, { session: randomUUID() },
                { signIn: { existing: strangerSignInId }, kind: "terminal", authority: "account_automation" });
            for (const [token, payload] of [
                [fresh, sameMachineProposal(freshSignInId, installationKeyPairFixture())],
                [strangerToken, sameMachineProposal(strangerSignInId)],
                [original, sameMachineProposal(freshSignInId)],
            ] as const) {
                const refused = await request("POST", "/v1/machines", token, payload);
                expect(refused.statusCode, refused.body).toBeGreaterThanOrEqual(400);
            }
            expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" } })).toEqual(before);

            // What sign-in on the computer sends: ordinary registration, then the re-pair only if the Home asks for it.
            const ordinary = await request("POST", "/v1/machines", fresh, sameMachineProposal());
            expect(ordinary.statusCode, ordinary.body).toBe(recordsSignIn ? 403 : 200);
            if (recordsSignIn) {
                const rePaired = await request("POST", "/v1/machines", fresh, sameMachineProposal(freshSignInId));
                expect(rePaired.statusCode, rePaired.body).toBe(200);
                expect(rePaired.json()).toMatchObject({ machine: { id: "m1" }, machineSignInRePair: true });
            }
            expect(await db.machine.findMany({ where: { accountId }, select: { id: true, signInId: true, replacedByMachineId: true } }))
                .toEqual([{ id: "m1", signInId: freshSignInId, replacedByMachineId: null }]);
            expect(await inTx(tx => hasCurrentSessionScopedMachineAccessInTx({ tx, accountId, machineId: "m1", sessionId: session.id }))).toBe(true);
        }, { authentication: "real" });
    });

    it("leaves a legacy incumbent bound when it has no sign-in row to retire", async () => {
        const legacy = await createPairedCredential({ none: "readiness" });
        const fresh = await createPairedCredential("new");
        const third = await signedCredential("account");
        const freshSignInId = (await auth.verifyToken(fresh))?.signIn?.id;
        if (!freshSignInId) throw new Error("Fresh terminal credential has no sign-in row");

        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const request = (method: "GET" | "POST", url: string, token: string, payload?: unknown) => app.inject({
                method, url, headers: { authorization: `Bearer ${token}` }, payload,
            });
            expect((await request("POST", "/v1/machines", legacy, sameMachineProposal())).statusCode).toBe(200);
            const before = await db.machine.findUniqueOrThrow({ where: { id: "m1" }, select: { signInId: true } });
            expect(before.signInId).toBeTruthy();
            const refused = await request("POST", "/v1/machines", fresh, sameMachineProposal(freshSignInId));
            expect(refused.statusCode, refused.body).toBe(409);
            expect(refused.json()).toEqual({ error: "invalid-params", reason: "machine_sign_in_re_pair_unavailable" });
            expect(await db.machine.findUnique({ where: { id: "m1" }, select: { signInId: true } })).toEqual(before);
            expect((await request("GET", "/v1/machines", legacy)).statusCode).toBe(200);
            expect((await request("POST", "/v1/machines/m1/revoke", third)).statusCode).toBe(200);
            expect((await request("GET", "/v1/machines", legacy)).statusCode).toBe(401);
            expect((await request("GET", "/v1/machines", fresh)).statusCode).toBe(200);
        }, { authentication: "real" });
    });

    it("preserves sign-out when an admitted registration replaces a Machine already removed", async () => {
        const session = randomUUID();
        await readyReplacement(false, false);
        await db.machine.update({ where: { id: "m1" }, data: { revokedAt: new Date(), signInId: session } });

        const replaced = await inTx(tx => applyVerifiedMachineRegistrationReplacement({
            tx, accountId, replacesMachineId: "m1", replacementMachineId: "m2",
            signInId: session, reason: "credentials_moved",
        }));
        expect(replaced?.result).toMatchObject({ status: "applied" });
        expect(await db.machine.findUniqueOrThrow({ where: { signInId: session }, select: { id: true } }))
            .toEqual({ id: "m1" });
    });

    it("creates machines with installation identity and replacement fields serialized", async () => {
        const response = await invoke(proposal());
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ machine: { id: "m2", installationId: "install-1",
            installationMlDsa65PublicKey: Buffer.from(installation.publicKey).toString("base64url"), contentPublicKeyFingerprint: fingerprint, replacedByMachineId: null } });
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m2" } })).toMatchObject({ installationId: "install-1",
            installationMlDsa65PublicKey: installation.publicKey, contentPublicKeyFingerprint: fingerprint });
    });

    it("rejects malformed content public key fingerprints before machine writes", async () => {
        const response = await invoke({ id: "m2", metadata: "meta", dataEncryptionKey: null,
            contentPublicKeyFingerprint: "content-public-key-sha256:not-valid" });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: "invalid-params", reason: "content_public_key_fingerprint_invalid" });
        expect(await db.machine.count({ where: { id: "m2" } })).toBe(0);
        expect(await db.accountChange.count({ where: { accountId } })).toBe(0);
    });

    it("applies explicit automatic replacement when creating a new machine", async () => {
        const session = await db.session.create({ data: { accountId, tag: "retained-session", metadata: "encrypted-session", encryptionMode: "e2ee" } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId, machineId: "m1", sessionId: session.id, data: "sealed-access-key" }))).toMatchObject({ ok: true });
        const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({ v: 2, templateVersion: 1, triggerEvidence: null,
            workflow: { t: "encrypted", c: "encrypted-workflow" } });
        if (recipe.kind !== "available") throw new Error("Canonical encrypted Automation fixture was rejected");
        const automation = await db.automation.create({ data: { accountId, name: "Retained workflow", enabled: true,
            templateCiphertext: recipe.serialized, templateVersion: 1 } });
        const assignment = await db.automationAssignment.create({ data: { automationId: automation.id, machineId: "m1", enabled: true } });
        const disconnected: string[] = [];
        // Socket.IO is the external transport boundary; actual replacement, cache and Automation owners run.
        eventRouter.setIo({ to: rooms => ({ emit: () => undefined,
            disconnectSockets: () => disconnected.push(...(Array.isArray(rooms) ? rooms : [rooms])) }) });
        const response = await invoke(proposal("m1"));
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ machineReplacement: { status: "applied", replacesMachineId: "m1" } });
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" } })).toMatchObject({ active: false, replacedByMachineId: "m2",
            replacementReason: "reauth", replacementSource: "automatic", replacementActorUserId: null });
        expect(disconnected).toEqual(expect.arrayContaining([`machine:m1:${accountId}`, `session:${session.id}:machine:m1:${accountId}`]));
        expect(await db.automation.findUniqueOrThrow({ where: { id: automation.id } })).toEqual(automation);
        expect(await db.automationAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).toEqual(assignment);
        expect(await db.accessKey.count({ where: { accountId, machineId: "m1", sessionId: session.id } })).toBe(1);
    });

    it("reports the skipped automatic replacement reason while preserving successful registration", async () => {
        const response = await invoke(proposal("missing-old"));
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ machine: { id: "m2" }, machineReplacement: {
            status: "skipped", replacesMachineId: "missing-old", reason: "old_machine_not_found",
        } });
        expect(await db.machine.findUnique({ where: { id: "m2" } })).not.toBeNull();
    });

    function enforceMachineCap(limit: number) {
        process.env.HAPPIER_MACHINES__REGISTERED_PERSISTENT_MAX = String(limit);
        process.env.HAPPIER_PLANS__MACHINES_ROLLOUT_MODE = "enforce";
    }

    it("charges a slot when signed registration skips the predecessor", async () => {
        enforceMachineCap(1);
        const predecessorPin = computeContentPublicKeyFingerprint(tweetnacl.box.keyPair().publicKey);
        await db.machine.update({ where: { id: "m1" }, data: { contentPublicKeyFingerprint: predecessorPin } });
        const refused = await invoke(proposal("m1"), { token: await signedCredential("terminal") });
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toEqual({ error: "registered_persistent_machines_limit", limit: 1, current: 1 });
        expect(await db.machine.count({ where: { id: "m2" } })).toBe(0);
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" }, select: { replacedByMachineId: true } }))
            .toEqual({ replacedByMachineId: null });
    });

    it("allows a signed replacement at the cap and a skipped replacement below it", async () => {
        enforceMachineCap(1);
        const replaced = await invoke(proposal("m1"), { token: await signedCredential("terminal") });
        expect(replaced.statusCode, replaced.body).toBe(200);
        expect(replaced.json()).toMatchObject({ machineReplacement: { status: "applied", replacesMachineId: "m1" } });
        const live = () => db.machine.findMany({ where: { accountId, kind: "persistent", revokedAt: null, replacedByMachineId: null },
            select: { id: true }, orderBy: { id: "asc" } });
        expect(await live()).toEqual([{ id: "m2" }]);

        enforceMachineCap(2);
        const predecessorPin = computeContentPublicKeyFingerprint(tweetnacl.box.keyPair().publicKey);
        await db.machine.update({ where: { id: "m2" }, data: { contentPublicKeyFingerprint: predecessorPin } });
        const skipped = await invoke(proposal("m2", installation, "install-1", null, "m3"), { token: await signedCredential("terminal") });
        expect(skipped.statusCode, skipped.body).toBe(200);
        expect(skipped.json()).toMatchObject({ machineReplacement: {
            status: "skipped", replacesMachineId: "m2", reason: "content_public_key_fingerprint_mismatch",
        } });
        expect(await live()).toEqual([{ id: "m2" }, { id: "m3" }]);
    });

    it("allows a signed replacement with a limit of zero and still refuses another Machine", async () => {
        enforceMachineCap(0);
        const replaced = await invoke(proposal("m1"), { token: await signedCredential("terminal") });
        expect.soft(replaced.statusCode, replaced.body).toBe(200);
        expect.soft(await db.machine.findUniqueOrThrow({ where: { id: "m1" }, select: { replacedByMachineId: true } }))
            .toEqual({ replacedByMachineId: "m2" });

        const incumbent = replaced.statusCode === 200 ? "m2" : "m1";
        const predecessorPin = computeContentPublicKeyFingerprint(tweetnacl.box.keyPair().publicKey);
        await db.machine.update({ where: { id: incumbent }, data: { contentPublicKeyFingerprint: predecessorPin } });
        const refused = await invoke(proposal(incumbent, installation, "install-1", null, "m3"), { token: await signedCredential("terminal") });
        expect(refused.statusCode).toBe(403);
        expect(refused.json()).toMatchObject({ error: "registered_persistent_machines_limit", limit: 0 });
        expect(await db.machine.count({ where: { id: "m3" } })).toBe(0);
    });

    it("admits only one of two simultaneous registrations for the last slot", async () => {
        enforceMachineCap(2);
        const first = await signedCredential("terminal");
        const second = await signedCredential("terminal");
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const register = (id: string, token: string) => app.inject({
                method: "POST", url: "/v1/machines", headers: { authorization: `Bearer ${token}` },
                payload: proposal(undefined, installation, "install-1", null, id),
            });
            const responses = await Promise.all([register("m2", first), register("m3", second)]);
            expect(responses.map(response => response.statusCode).sort()).toEqual([200, 403]);
            const accepted = responses.find(response => response.statusCode === 200)!.json().machine.id;
            expect(await db.machine.findMany({ where: { accountId }, select: { id: true }, orderBy: { id: "asc" } }))
                .toEqual([{ id: "m1" }, { id: accepted }]);
        }, { authentication: "real" });
    });

    it.each([
        { installationId: "install-1", changeKey: true },
        { installationId: "fresh-installation", changeKey: true },
        { installationId: "fresh-installation", changeKey: false },
    ])("rebinds a same-Account machine: $installationId, changeKey=$changeKey", async ({ installationId, changeKey }) => {
        const machine = await db.machine.create({ data: { id: "m2", accountId, metadata: "incumbent", installationId: "install-1",
            installationMlDsa65PublicKey: new Uint8Array(installation.publicKey), contentPublicKeyFingerprint: fingerprint } });
        const disconnected: string[] = [];
        // Socket.IO is the transport boundary; registration and after-commit effects remain real.
        eventRouter.setIo({ to: rooms => ({ emit: () => undefined,
            disconnectSockets: () => disconnected.push(...(Array.isArray(rooms) ? rooms : [rooms])) }) });
        const key = changeKey ? installationKeyPairFixture() : installation;
        const response = await invoke(proposal(undefined, key, installationId));
        expect(response.statusCode, response.body).toBe(200);
        const rebound = await db.machine.findUniqueOrThrow({ where: { id: "m2" } });
        expect(rebound).toMatchObject({ installationId, installationMlDsa65PublicKey: key.publicKey });
        expect(rebound.metadata).toBe(machine.metadata);
        expect(rebound.dataEncryptionKey).toEqual(machine.dataEncryptionKey);
        expect(disconnected).toEqual([getMachineSocketRoom(accountId, "m2")]);
        expect(response.json()).toMatchObject({ machine: { id: "m2", installationId } });
        disconnected.length = 0;
        expect((await invoke(proposal(undefined, key, installationId))).statusCode).toBe(200);
        expect(disconnected).toEqual([]);
    });

    it("keeps a stale encrypted content fingerprint refusal typed without rebinding", async () => {
        const staleFingerprint = computeContentPublicKeyFingerprint(tweetnacl.box.keyPair().publicKey);
        await db.machine.create({ data: { id: "m2", accountId, metadata: "incumbent", installationId: "install-1",
            installationMlDsa65PublicKey: new Uint8Array(installation.publicKey), contentPublicKeyFingerprint: staleFingerprint } });
        const response = await invoke(proposal(undefined, installationKeyPairFixture(), "fresh-installation"));
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: "invalid-params", reason: "content_public_key_fingerprint_mismatch" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m2" } })).toMatchObject({
            installationId: "install-1", contentPublicKeyFingerprint: staleFingerprint,
        });
    });

    it("rejects an invalid rebind proof without changing the incumbent", async () => {
        const incumbent = await db.machine.create({ data: { id: "m2", accountId, metadata: "incumbent",
            installationId: "install-1", installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
            contentPublicKeyFingerprint: fingerprint } });
        const response = await invoke({ ...proposal(undefined, installationKeyPairFixture()), installationId: "unsigned-installation" });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: "invalid-params", reason: "installation_proof_invalid" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m2" } })).toEqual(incumbent);
    });

    it("preserves the different-Account refusal for a valid signed registration", async () => {
        const other = await db.account.create({ data: { encryptionMode: "e2ee" } });
        const incumbent = await db.machine.create({ data: { id: "m2", accountId: other.id, metadata: "other-account" } });
        const response = await invoke(proposal(undefined, installationKeyPairFixture(), "fresh-installation"));
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toMatchObject({ error: "machine_id_conflict" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m2" } })).toEqual(incumbent);
    });

    it.each(["e2ee", "plain"] as const)("keeps managed Stop and Delete controllable after %s controller rebind", async mode => {
        const controller = { machineId: "m2", installationId: "install-1" };
        await db.machine.create({ data: { id: controller.machineId, accountId, metadata: "incumbent", active: true,
            installationId: controller.installationId, installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
            contentPublicKeyFingerprint: fingerprint, pluginMaterializationRevision: 1n } });
        if (mode === "plain") {
            await db.account.update({ where: { id: accountId }, data: { encryptionMode: "plain" } });
            await db.machine.updateMany({ where: { accountId }, data: { metadata: encodePlainMachineStoredContent({ host: "controller" }),
                dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"), contentPublicKeyFingerprint: null } });
        }
        const manifest = await seedBundledManagedAvailability(accountId, homeId, controller, ["machine-lima.json"]);
        const choices = { store: "/tmp/rebind", image: "fixture:ubuntu", arch: "x86_64" as const,
            vmType: "qemu" as const, cpus: 2, memoryGiB: 4, diskGiB: 16, mounts: [] };
        const launch = { name: "Retained VM", provider: { pluginId: manifest.id, localId: "lima" }, schemaVersion: 1, choices };
        const row = await db.managedMachine.create({ data: { homeId, custodianAccountId: accountId,
            controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
            admittedActionRequestId: "create", admittedInput: {}, launch, allocation: "bound", creationState: "active",
            resource: { contributionRef: launch.provider, schemaVersion: 1, value: { ...choices, instance: "happier-rebind", memoryBytes: choices.memoryGiB * 2 ** 30, diskBytes: choices.diskGiB * 2 ** 30 } },
            retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false } });
        const key = installationKeyPairFixture();
        const input = proposal(undefined, key, "fresh-installation");
        const response = await invoke(mode === "plain" ? { ...input,
            metadata: encodePlainMachineStoredContent({ host: "replacement" }), dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER } : input);
        expect(response.statusCode, response.body).toBe(200);
        for (const [index, intent] of ["stop", "delete"].entries()) {
            const result = await admitManagedControl({ actorAccountId: accountId, custodianAccountId: accountId,
                input: intent === "stop" ? { action: "machines.managed.power.set", requestId: "stop", input: {
                    homeId, managedId: row.id, when: "now", intent: "stop", expectedRevision: index } }
                    : { action: "machines.managed.delete", requestId: "delete", input: {
                        homeId, managedId: row.id, when: "now", intent: "delete", expectedRevision: index, reviewedDependencies: true } } });
            expect(result.machine.controller).toEqual({ machineId: "m2", installationId: "fresh-installation" });
            expect(result.machine.desired).toBe(intent);
        }
    });

    it("moves this Account's preset controller pins with a rebound controller", async () => {
        await db.machine.create({ data: { id: "m2", accountId, metadata: "incumbent", active: true,
            installationId: "install-1", installationMlDsa65PublicKey: new Uint8Array(installation.publicKey),
            contentPublicKeyFingerprint: fingerprint } });
        const preset = (name: string, controllerMachineId: string) => db.managedMachinePreset.create({ data: {
            homeId: "home", custodianAccountId: accountId, name, controllerMachineId, controllerInstallationId: "install-1" } });
        const [pinned, elsewhere] = [await preset("pinned", "m2"), await preset("elsewhere", "m1")];
        const input = proposal(undefined, installationKeyPairFixture(), "fresh-installation");
        const collectionChange = () => db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId, kind: 'account', entityId: MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1,
        } } });
        expect(await collectionChange()).toBeNull();
        const response = await invoke(input);
        expect(response.statusCode, response.body).toBe(200);
        expect((await db.managedMachinePreset.findUniqueOrThrow({ where: { id: pinned.id } })).controllerInstallationId).toBe("fresh-installation");
        expect((await db.managedMachinePreset.findUniqueOrThrow({ where: { id: elsewhere.id } })).controllerInstallationId).toBe("install-1");
        const published = await collectionChange();
        expect(published).toMatchObject({ kind: 'account', entityId: MACHINE_PRESETS_ACCOUNT_CHANGE_ENTITY_ID_V1,
            cursor: expect.any(Number) });
        const repeated = await invoke(input);
        expect(repeated.statusCode, repeated.body).toBe(200);
        expect(await collectionChange()).toEqual(published);
    });

    it.each([true, false])("applies and undoes connected replacement despite durable active=%s", async active => {
        await readyReplacement();
        await db.machine.update({ where: { id: "m2" }, data: { active } });
        const response = await invoke({ replacementMachineId: "m2", confirmActiveOldMachine: true }, { path: "/v1/machines/m1/replacement" });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ machine: { active: false, replacedByMachineId: "m2", replacementSource: "manual", replacementActorUserId: accountId } });
        const undo = await invoke(undefined, { method: "DELETE", path: "/v1/machines/m1/replacement" });
        expect(undo.statusCode, undo.body).toBe(200);
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" } })).toMatchObject({ replacedByMachineId: null,
            replacedAt: null, replacementReason: null, replacementSource: null, replacementActorUserId: null });
    });

    it("keeps the predecessor replaced after Account encryption conversion and allows a fresh connection", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        await readyReplacement();
        const path = "/v1/machines/m1/replacement";
        const replace = await invoke({ replacementMachineId: "m2", confirmActiveOldMachine: true }, { path });
        expect(replace.statusCode, replace.body).toBe(200);

        const predecessor = await db.machine.findUniqueOrThrow({ where: { id: "m1" } });
        const successor = await db.machine.findUniqueOrThrow({ where: { id: "m2" } });
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
        const { signingKeyFingerprint, contentKeyFingerprint } = deriveAccountEncryptionMigrationKeyFingerprints(account);
        await withAuthenticatedTestApp(registerAccountEncryptionMigrateRoutes, async app => {
            const conversion = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: { "x-test-user-id": accountId },
                payload: {
                    toMode: "plain",
                    expectedAccountVersion: account.seq,
                    expectedSigningKeyFingerprint: signingKeyFingerprint,
                    expectedContentKeyFingerprint: contentKeyFingerprint,
                    expectedSettingsVersion: account.settingsVersion,
                    settingsContent: null,
                    connectedServices: { action: "assert_empty" },
                    automations: { action: "assert_empty" },
                    machines: { action: "migrate", items: [{
                        machineId: successor.id,
                        expectedMetadataVersion: successor.metadataVersion,
                        expectedDaemonStateVersion: successor.daemonStateVersion,
                        expectedDataEncryptionKey: null,
                        metadata: encodePlainMachineStoredContent({ host: "new" }),
                        daemonState: null,
                        dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                        contentPublicKeyFingerprint: null,
                    }] },
                    todos: { action: "assert_empty" },
                    artifacts: { action: "assert_empty" },
                    sessions: { action: "assert_empty" },
                    reviewComments: { action: "assert_empty" },
                    sessionOrganization: { action: "assert_empty" },
                    pets: { action: "assert_empty" },
                },
            });
            expect(conversion.statusCode, conversion.body).toBe(200);
        });
        expect((await db.account.findUniqueOrThrow({ where: { id: accountId } })).encryptionMode).toBe("plain");

        const undo = await invoke(undefined, { method: "DELETE", path });
        expect(undo.statusCode, undo.body).toBe(409);
        expect(undo.json()).toEqual({ error: "machine_storage_mode_mismatch" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: predecessor.id } })).toEqual(predecessor);

        const terminal = await signedCredential("terminal");
        const freshKey = installationKeyPairFixture();
        const freshInstallation = { version: 1 as const, ...machineRegistrationKeys(freshKey), machineId: "m3", accountId,
            installationId: "fresh-installation", contentPublicKeyFingerprint: fingerprint };
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const registration = await app.inject({
                method: "POST",
                url: "/v1/machines",
                headers: { authorization: `Bearer ${terminal}`,
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
                payload: {
                    id: freshInstallation.machineId,
                    metadata: encodePlainMachineStoredContent({ host: "old" }),
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                    installationId: freshInstallation.installationId,
                    ...machineRegistrationKeys(freshKey),
                    contentPublicKeyFingerprint: freshInstallation.contentPublicKeyFingerprint,
                    installationProof: signMachineInstallationProof({ payload: freshInstallation, privateKey: freshKey.secretKey }),
                },
            });
            expect(registration.statusCode, registration.body).toBe(200);
            expect(registration.json()).toMatchObject({ machine: { id: "m3", replacedByMachineId: null } });
        }, { authentication: "real" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: predecessor.id } })).toEqual(predecessor);
    });

    it("refuses manual replacement when recent durable activity has no connected daemon", async () => {
        await readyReplacement(false, false);
        const response = await invoke({ replacementMachineId: "m2", confirmActiveOldMachine: true }, { path: "/v1/machines/m1/replacement" });
        expect(response.statusCode, response.body).toBe(409);
        expect(response.json()).toEqual({ error: "machine_not_ready", reason: "replacement_machine_not_connected" });
        expect((await db.machine.findUniqueOrThrow({ where: { id: "m1" } })).replacedByMachineId).toBeNull();
    });

    it("keeps unrelated content keys ineligible for connected manual replacement", async () => {
        await readyReplacement();
        const unrelatedPin = computeContentPublicKeyFingerprint(tweetnacl.box.keyPair().publicKey);
        await db.machine.update({ where: { id: "m2" }, data: { contentPublicKeyFingerprint: unrelatedPin } });
        const before = await db.machine.findUniqueOrThrow({ where: { id: "m1" } });

        const response = await invoke({ replacementMachineId: "m2", confirmActiveOldMachine: true }, { path: "/v1/machines/m1/replacement" });

        expect(response.statusCode, response.body).toBe(400);
        expect(response.json()).toEqual({ error: "invalid-params", reason: "content_public_key_fingerprint_mismatch" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" } })).toEqual(before);
    });

    it("records the operator action when asking manually for an existing automatic replacement", async () => {
        await readyReplacement();
        await db.machine.update({ where: { id: "m1" }, data: { replacedByMachineId: "m2", replacedAt: new Date(1),
            replacementSource: "automatic", replacementReason: "reauth", replacementActorUserId: null } });

        const response = await invoke({ replacementMachineId: "m2", confirmActiveOldMachine: true }, { path: "/v1/machines/m1/replacement" });

        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ machine: { replacedByMachineId: "m2", replacementSource: "manual",
            replacementReason: "manual_repair", replacementActorUserId: accountId } });
    });

    it("does not apply manual replacement for a marked Machine when the caller is legacy", async () => {
        await readyReplacement(true);
        const before = await db.machine.findUniqueOrThrow({ where: { id: "m1" } });
        const response = await invoke({ replacementMachineId: "m2", confirmActiveOldMachine: true }, { path: "/v1/machines/m1/replacement", legacy: true });
        expect(response.statusCode, response.body).toBe(426);
        expect(response.json()).toMatchObject({ error: "client-upgrade-required" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" } })).toEqual(before);
        expect(await db.accountChange.count({ where: { accountId } })).toBe(0);
    });

    it("does not undo replacement for a marked Machine when the caller is legacy", async () => {
        await readyReplacement(true);
        const before = await db.machine.update({ where: { id: "m1" }, data: { replacedByMachineId: "m2", replacementSource: "manual" } });
        const response = await invoke(undefined, { method: "DELETE", path: "/v1/machines/m1/replacement", legacy: true });
        expect(response.statusCode, response.body).toBe(426);
        expect(response.json()).toMatchObject({ error: "client-upgrade-required" });
        expect(await db.machine.findUniqueOrThrow({ where: { id: "m1" } })).toEqual(before);
        expect(await db.accountChange.count({ where: { accountId } })).toBe(0);
    });
});
