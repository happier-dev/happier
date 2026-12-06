import { randomUUID } from "node:crypto";
import { createPersistentTokenGenerator } from "privacy-kit";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationIdentity";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import {
    readCurrentMachinePredecessorInstallationInTx,
    readMachinePredecessorInstallationsInTx,
} from "@/app/machines/machinePredecessorInstallations";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { machinesRoutes } from "./machinesRoutes";

describe("Machine installation registration at the 0.3 cutover", () => {
    let harness: LightSqliteHarness;
    let app: ReturnType<typeof createAuthenticatedTestApp>;
    const seed = "machine-cutover-sqlite-only";

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-machine-cutover-",
            initAuth: true,
            env: { HANDY_MASTER_SECRET: seed, AUTH_REQUIRED_LOGIN_PROVIDERS: "" },
        });
        app = createAuthenticatedTestApp({ authentication: "real" });
        machinesRoutes(app);
        await app.ready();
    }, 120_000);
    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    async function fixture() {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" },
        });
        // The 0.2 Terminal issuer passes only { user, extras: { session } } to privacy-kit.
        const issuer = await createPersistentTokenGenerator({ service: "handy", seed });
        const session = randomUUID();
        const legacyBearer = await issuer.new({ user: account.id, extras: { session } });
        const register = (token: string, payload: Record<string, unknown>) => app.inject({
            method: "POST",
            url: "/v1/machines",
            headers: { authorization: `Bearer ${token}` },
            payload,
        });
        const id = randomUUID();
        const installationId = randomUUID();
        const installation = tweetnacl.sign.keyPair();
        const proposal = (key = installation, machineId = id, newInstallationId = installationId, replacesMachineId?: string) => {
            const replacement = replacesMachineId ? { replacesMachineId, replacementReason: "reauth" as const } : {};
            return {
                id: machineId,
                metadata: "opaque-predecessor-metadata",
                installationId: newInstallationId,
                installationPublicKey: Buffer.from(key.publicKey).toString("base64url"),
                ...replacement,
                installationProof: signMachineInstallationProof({
                    payload: { version: 1, accountId: account.id, machineId, installationId: newInstallationId, ...replacement },
                    privateKey: key.secretKey,
                }),
            };
        };
        const storePredecessor = (key?: Uint8Array) => db.machine.create({
            data: {
                id, accountId: account.id, metadata: proposal().metadata, active: false,
                installationKeyIsPredecessor: true,
                ...(key ? { installationId, installationPublicKey: new Uint8Array(key) } : {}),
            },
        });
        return { account, legacyBearer, register, id, installation, proposal, storePredecessor };
    }

    it("refuses legacy creation and first installation binding", async () => {
        const f = await fixture();
        const create = await f.register(f.legacyBearer, f.proposal());
        expect(create.statusCode, create.body).toBe(403);
        expect(await db.machine.findUnique({ where: { id: f.id } })).toBeNull();

        await f.storePredecessor();
        const bind = await f.register(f.legacyBearer, f.proposal());
        expect(bind.statusCode, bind.body).toBe(403);
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
            installationId: null, installationPublicKey: null, signInId: null,
        });
    });

    it("accepts a legacy incumbent's exact reconnect and refuses a different signing key", async () => {
        const f = await fixture();
        await f.storePredecessor(f.installation.publicKey);
        const reconnect = await f.register(f.legacyBearer, f.proposal());
        expect(reconnect.statusCode, reconnect.body).toBe(200);
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
            signInId: null, installationKeyIsPredecessor: true,
        });

        const replace = await f.register(f.legacyBearer, f.proposal(tweetnacl.sign.keyPair()));
        expect(replace.statusCode, replace.body).toBe(403);
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
            installationPublicKey: f.installation.publicKey, signInId: null,
        });
    });

    it("classifies only a live same-Account legacy credential and the offline incumbent key", async () => {
        const f = await fixture();
        const machine = await f.storePredecessor(f.installation.publicKey);
        const verified = await auth.verifyTokenForRoute(f.legacyBearer);
        expect(verified?.legacySignIn).toBe(true);
        const installation = {
            installationId: machine.installationId!,
            installationPublicKey: f.installation.publicKey,
        };
        const read = (credential = verified!, key = installation.installationPublicKey) => inTx(tx =>
            readCurrentMachinePredecessorInstallationInTx(tx, {
                machineId: machine.id, credential, installation: {
                    ...installation, installationPublicKey: new Uint8Array(key),
                },
            }));
        const member = { machineId: machine.id, ...installation };
        expect(await inTx(tx => readMachinePredecessorInstallationsInTx(tx, f.account.id))).toEqual([member]);
        expect(await read()).toEqual(member);
        const foreign = await auth.verifyTokenForRoute((await fixture()).legacyBearer);
        expect(await read(foreign!)).toBeNull();
        expect(await read(verified!, tweetnacl.sign.keyPair().publicKey)).toBeNull();

        await db.account.update({ where: { id: f.account.id }, data: { legacySignInsRevoked: true } });
        expect(await read()).toBeNull();
        expect(await inTx(tx => readMachinePredecessorInstallationsInTx(tx, f.account.id))).toEqual([]);
    });

    it("keeps a 0.3 installation out of the predecessor cohort after automatic replacement and undo", async () => {
        const f = await fixture();
        const terminal = await auth.createToken(f.account.id, undefined, {
            signIn: "new", kind: "terminal", authority: "account_automation",
        });
        const owner = await auth.createToken(f.account.id, undefined, {
            signIn: "new", kind: "account", authority: "present_user",
        });
        const predecessorCandidate = await f.register(terminal, f.proposal());
        expect(predecessorCandidate.statusCode, predecessorCandidate.body).toBe(200);
        const replacement = await f.register(terminal, f.proposal(tweetnacl.sign.keyPair(), randomUUID(), randomUUID(), f.id));
        expect(replacement.statusCode, replacement.body).toBe(200);
        expect(replacement.json()).toMatchObject({ machineReplacement: { status: "applied" } });
        const undo = await app.inject({
            method: "DELETE", url: `/v1/machines/${f.id}/replacement`,
            headers: { authorization: `Bearer ${owner}` },
        });
        expect(undo.statusCode, undo.body).toBe(200);
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
            signInId: null, replacedByMachineId: null,
        });
        expect(await inTx(tx => readMachinePredecessorInstallationsInTx(tx, f.account.id))).toEqual([]);
    });

    it("binds the actual current sign-in as it installs the first key", async () => {
        const f = await fixture();
        await f.storePredecessor();
        const token = await auth.createToken(f.account.id, { session: randomUUID() }, {
            signIn: "new", kind: "terminal", authority: "account_automation",
        });
        const verified = await auth.verifyToken(token);
        expect(verified?.signIn?.id).toBeDefined();
        const bind = await f.register(token, f.proposal());
        expect(bind.statusCode, bind.body).toBe(200);
        expect(await db.machine.findUniqueOrThrow({ where: { id: f.id } })).toMatchObject({
            installationPublicKey: f.installation.publicKey, signInId: verified?.signIn?.id, installationKeyIsPredecessor: false,
        });
    });
});
