import { signRunnerClaimV1 } from "@happier-dev/protocol/ephemeralRunner/runnerStatements";
import { runnerActivationKeyFixture } from "../../../../../../../packages/protocol/src/ephemeralRunner/runnerActivationKey.testkit";
import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { auth } from "@/app/auth/auth";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import tweetnacl from "tweetnacl";
import {
    ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
    sealEncryptedDataKeyEnvelopeV1,
} from "@happier-dev/protocol";
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { encodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";

import { machinesRoutes } from "./machinesRoutes";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { encryptWithDataKey } from "../../../../../../cli/src/api/encryption";

const runnerXWingPublicKey = encodeBase64(new Uint8Array(1216).fill(69), "base64url");

function createTestApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    enableAuthentication(typed);
    machinesRoutes(typed);
    return typed;
}

describe("machinesRoutes API-token admission (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-machine-pat-discovery-",
            initAuth: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: "",
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: "0",
            },
        });
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        // An activation references both the Account and its Runner Machine, so
        // it retires before either of them.
        await db.ephemeralRunnerActivation.deleteMany();
        await db.machine.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        await harness.close();
    });

    it("omits temporary computers from ordinary discovery but retains exact Account detail", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "e2ee" },
        });
        await db.machine.createMany({ data: [
            { id: "persistent", accountId: account.id, metadata: "encrypted" },
            { id: "temporary", accountId: account.id, metadata: "encrypted", kind: "ephemeral_session_runner" },
        ] });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const app = createTestApp();
        await app.ready();
        try {
            const headers = { authorization: `Bearer ${token}` };
            const list = await app.inject({ method: "GET", url: "/v1/machines", headers });
            expect(list.statusCode).toBe(200);
            expect(list.json()).toEqual([expect.objectContaining({ id: "persistent", kind: "persistent" })]);
            const exact = await app.inject({ method: "GET", url: "/v1/machines/temporary", headers });
            expect(exact.statusCode).toBe(200);
            expect(exact.json()).toMatchObject({ machine: { id: "temporary", kind: "ephemeral_session_runner" } });
        } finally {
            await app.close();
        }
    });

    it("batches selected exact Machine reads without widening admission or omitting temporary targets", async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "e2ee" } });
        const other = await db.account.create({ data: { publicKey: null, encryptionMode: "e2ee" } });
        await db.machine.createMany({ data: [
            { id: "batch-persistent", accountId: account.id, metadata: "encrypted" },
            { id: "batch-temporary", accountId: account.id, metadata: "encrypted", kind: "ephemeral_session_runner" },
            { id: "batch-revoked", accountId: account.id, metadata: "encrypted", revokedAt: new Date(1234) },
            { id: "batch-foreign", accountId: other.id, metadata: "private" },
        ] });
        const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const app = createTestApp();
        await app.ready();
        try {
            const headers = { authorization: `Bearer ${token}` };
            const ids = ["batch-persistent", "batch-temporary", "batch-revoked", "batch-foreign", "batch-missing"];
            const exact = await Promise.all(ids.map(id => app.inject({ method: "GET", url: `/v1/machines/${id}`, headers })));
            const batch = await app.inject({ method: "POST", url: "/v1/machines/read-batch", headers, payload: { machineIds: ids } });
            expect(batch.statusCode).toBe(200);
            expect(batch.json()).toEqual({ results: ids.map((machineId, index) => exact[index]!.statusCode === 200
                ? { machineId, status: "found", machine: exact[index]!.json().machine }
                : { machineId, status: "not_found" }) });
            expect(exact[1]!.statusCode).toBe(200);
            expect(exact[3]!.statusCode).toBe(404);
            expect((await app.inject({ method: "POST", url: "/v1/machines/read-batch", headers,
                payload: { machineIds: ids, actorAccountId: other.id } })).statusCode).toBe(400);
        } finally { await app.close(); }
    });

    it("returns scoped PAT callers only the strict machine-selection bootstrap projection", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        await db.machine.create({
            data: {
                id: "machine-1",
                accountId: account.id,
                metadata: encodePlainMachineStoredContent({ host: 'workstation', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
                daemonState: encodePlainMachineStoredContent({ status: 'running' }),
                dataEncryptionKey: new Uint8Array(
                    Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64"),
                ),
                installationId: "installation-1",
                installationMlDsa65PublicKey: new Uint8Array([1, 2, 3]),
                contentPublicKeyFingerprint: "sensitive-fingerprint",
                replacedByMachineId: "machine-2",
                active: false,
                revokedAt: new Date(1234),
            },
        });
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId: crypto.randomUUID(),
            label: await preparePlainAccountApiTokenLabel(account.id, "Machine discovery"),
            grant: {
                v: 1,
                actions: { families: [], ids: ["session.spawn_new"] },
                targets: { sessions: [], machines: ["machine-1"] },
                approve: false,
                origins: [],
                models: null,
                permissionModes: null,
                create: null,
            },
        });
        const app = createTestApp();
        await app.ready();

        try {
            const ordinary = await app.inject({
                method: "GET",
                url: "/v1/machines",
                headers: { authorization: `Bearer ${pat.token}` },
            });
            expect(ordinary.statusCode).toBe(200);
            expect(ordinary.json()).toEqual([]);
            const response = await app.inject({
                method: "GET",
                url: "/v1/machines?includeRevoked=true",
                headers: { authorization: `Bearer ${pat.token}` },
            });

            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual([{
                id: "machine-1",
                managedMachineRef: null,
                active: false,
                revokedAt: 1234,
                replacedByMachineId: "machine-2",
                kind: "persistent",
                access: { custodian: { accountId: account.id, displayName: '' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
                // Only the canonical key marker accompanies routing facts;
                // Machine metadata, state and installation public key stay private.
                runnerClaim: null,
                installationId: "installation-1",
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                runnerContentKeyBinding: null,
            }]);
            const detail = await app.inject({
                method: "GET",
                url: "/v1/machines/machine-1",
                headers: { authorization: `Bearer ${pat.token}` },
            });
            expect(detail.statusCode).toBe(403);
            expect(detail.json()).toEqual({ error: "present_user_required" });
            const batch = await app.inject({ method: "POST", url: "/v1/machines/read-batch",
                headers: { authorization: `Bearer ${pat.token}` }, payload: { machineIds: ["machine-1"] } });
            expect(batch.statusCode).toBe(403);
            expect(batch.json()).toEqual({ error: "present_user_required" });
        } finally {
            await app.close();
        }
    });

    it.each(["plain", "e2ee"] as const)("lists a limited token's own computers only (%s)", async (mode) => {
        const secret = tweetnacl.randomBytes(32);
        const account = await db.account.create({ data: mode === "plain" ? { publicKey: null, encryptionMode: "plain" }
            : { ...createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey, tweetnacl.sign.keyPair.fromSeed(secret)), encryptionMode: "e2ee" },
            select: { id: true } });
        if (mode === "e2ee") await enrollE2eeFixtureAccount(account.id, secret);
        for (const id of ["given", "other"]) await db.machine.create({ data: { id: `${id}-${mode}`, accountId: account.id,
            installationId: `installation-${id}-${mode}`, metadata: mode === "plain" ? encodePlainMachineStoredContent({ host: id, platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }) : "opaque",
            ...(mode === "plain" ? { dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, "base64")) } : {}) } });
        const app = createTestApp();
        await app.ready();
        try {
            const list = async (targets: ApiTokenGrantV1["targets"]) => {
                const tokenId = crypto.randomUUID();
                const pat = await auth.createApiToken({ accountId: account.id, tokenId, grant: { ...API_TOKEN_FULL_GRANT_V1, targets },
                    label: mode === "plain" ? await preparePlainAccountApiTokenLabel(account.id, "Own computers")
                        : await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, "Own computers") });
                const response = await app.inject({ method: "GET", url: "/v1/machines", headers: { authorization: `Bearer ${pat.token}` } });
                expect(response.statusCode, response.body).toBe(200);
                return response.json().map((row: { id: string }) => row.id).sort();
            };
            expect(await list(null)).toEqual([`given-${mode}`, `other-${mode}`]);
            expect.soft(await list({ sessions: [], machines: [`given-${mode}`] })).toEqual([`given-${mode}`]);
            // The SDK reads this list before it sends to a Session, so the answer is empty rather than a refusal.
            expect.soft(await list({ sessions: ["any"], machines: [] })).toEqual([]);
        } finally { await app.close(); }
    });

    it("carries the Runner content-key facts a protected SDK request seals against", async () => {
        const recoverySecret = tweetnacl.randomBytes(32);
        const recipientPublicKey = tweetnacl.box.keyPair().publicKey;
        const identity = createSignedAccountContentBinding(recipientPublicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret));
        const account = await db.account.create({
            data: { ...identity, encryptionMode: "e2ee" },
            select: { id: true },
        });
        await enrollE2eeFixtureAccount(account.id, recoverySecret);
        const runnerKey = tweetnacl.randomBytes(32);
        const persistentKey = tweetnacl.randomBytes(32);
        const sealMetadata = (host: string, key: Uint8Array) =>
            Buffer.from(encryptWithDataKey({ host }, key)).toString("base64");
        const sealedEnvelope = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'machine',
            suite: 'legacy',
            dataKey: runnerKey, recipientPublicKey, randomBytes: tweetnacl.randomBytes,
        }));
        const persistentEnvelope = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'machine',
            suite: 'legacy',
            dataKey: persistentKey, recipientPublicKey, randomBytes: tweetnacl.randomBytes,
        }));
        const binding = {
            v: 1,
            purpose: "happier.ephemeral-runner.machine-content-key",
            homeServerIdentityId: "home-1",
            activationId: "00000000-0000-4000-8000-000000000001",
            creatorAccountId: account.id,
            machineId: "runner-1",
            installationId: "installation-1",
            machineContentKeyFingerprint:
                `runner-machine-content-key-sha256:${"a".repeat(64)}`,
            accountSignatureBase64Url: "A".repeat(4_412),
        };
        await db.machine.createMany({ data: [
            {
                id: "persistent-1",
                accountId: account.id,
                metadata: sealMetadata("persistent-host", persistentKey),
                dataEncryptionKey: persistentEnvelope,
                installationId: "installation-persistent",
            },
            {
                id: "runner-1",
                accountId: account.id,
                metadata: sealMetadata("runner-host", runnerKey),
                kind: "ephemeral_session_runner",
                dataEncryptionKey: sealedEnvelope,
                installationId: "installation-1",
                runnerContentKeyBinding: binding,
            },
        ] });
        // The Runner was activated for exactly one Session, and a
        // Session-targeted protected request must select the same content key
        // a Machine-targeted one does. The correspondence crosses this seam as
        // the activation's persisted, activation-signed claim, never as a bare
        // Session id the Home could author.
        const activationSigning = runnerActivationKeyFixture(new Uint8Array(32).fill(1));
        const installationSigning = installationKeyPairFixture(new Uint8Array(32).fill(2));
        const activationSigningPublicKey = encodeBase64(activationSigning.publicKey, "base64url");
        const artifact = { product: "happier-runner", version: "0.3.0", target: "linux-x64", sha256: "c".repeat(64) } as const;
        const claim = signRunnerClaimV1({
            activationSecretKey: activationSigning.secretKey,
            payload: {
                v: 1,
                purpose: "happier.ephemeral-session-runner.claim",
                binding: {
                    activationId: "00000000-0000-4000-8000-000000000001",
                    homeServerIdentityId: "srv_home_1",
                    creatorAccountId: account.id,
                    creatorTokenEpoch: 0,
                    activationExpiresAt: null,
                    workspace: { kind: "choose_on_endpoint" },
                    sessionId: "session-runner-1",
                    machineId: "runner-1",
                    activationSigningPublicKey,
                    authoringCommitment: encodeBase64(new Uint8Array(32).fill(4), "base64url"),
                    artifact,
                    endpointFactsRecipient: { mode: "plain", creatorAccountId: account.id },
                },
                installation: {
                    installationId: "installation-1",
                    publicKey: encodeBase64(installationSigning.ed25519PublicKey, "base64url"), mlDsa65PublicKey: encodeBase64(installationSigning.publicKey, "base64url"),
                    installationXWingPublicKey: runnerXWingPublicKey,
                    proof: signMachineInstallationProof({
                        payload: { version: 1, installationXWingPublicKey: runnerXWingPublicKey, installationId: "installation-1", machineId: "runner-1", accountId: account.id },
                        privateKey: installationSigning.secretKey,
                    }),
                },
                protocolEpoch: 1,
            },
        });
        await db.ephemeralRunnerActivation.create({
            data: {
                id: "00000000-0000-4000-8000-000000000001",
                creatorAccountId: account.id,
                creatorTokenEpoch: 0,
                draftId: "runner-draft-1",
                sessionId: "session-runner-1",
                machineId: "runner-1",
                state: "materialized",
                workspacePolicy: "choose_on_endpoint",
                activationExpiresAt: null,
                homeServerIdentityId: "srv_home_1",
                activationSigningPublicKey,
                authoringCommitment: encodeBase64(new Uint8Array(32).fill(4), "base64url"),
                artifact,
                endpointFactsRecipient: { mode: "plain", creatorAccountId: account.id },
                claim,
            },
        });
        const tokenId = crypto.randomUUID();
        const pat = await auth.createApiToken({
            accountId: account.id,
            tokenId,
            label: await prepareCurrentE2eeAccountApiTokenLabel(account.id, tokenId, "Runner discovery"),
        });
        const app = createTestApp();
        await app.ready();

        try {
            const response = await app.inject({
                method: "GET",
                url: "/v1/machines",
                headers: { authorization: `Bearer ${pat.token}` },
            });

            expect(response.statusCode).toBe(200);
            const rows = response.json() as ReadonlyArray<Record<string, unknown>>;
            expect(rows.map((row) => row.id).sort()).toEqual(["persistent-1", "runner-1"]);
            expect(rows.find((row) => row.id === "runner-1")).toEqual({
                id: "runner-1",
                managedMachineRef: null,
                active: true,
                revokedAt: null,
                replacedByMachineId: null,
                kind: "ephemeral_session_runner",
                access: { custodian: { accountId: account.id, displayName: '' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
                runnerClaim: claim,
                installationId: "installation-1",
                dataEncryptionKey: Buffer.from(sealedEnvelope).toString("base64"),
                runnerContentKeyBinding: binding,
            });
            expect(rows.find((row) => row.id === "persistent-1")).toEqual({
                id: "persistent-1",
                managedMachineRef: null,
                active: true,
                revokedAt: null,
                replacedByMachineId: null,
                kind: "persistent",
                runnerClaim: null,
                installationId: "installation-persistent",
                access: { custodian: { accountId: account.id, displayName: '' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
                dataEncryptionKey: Buffer.from(persistentEnvelope).toString("base64"),
                runnerContentKeyBinding: null,
            });
        } finally {
            await app.close();
        }
    });

    it("projects the placement-origin capability from the Machine list only to V4 readers", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "e2ee" },
            select: { id: true },
        });
        await db.machine.create({
            data: {
                id: "machine-1",
                accountId: account.id,
                metadata: "encrypted-metadata",
                dataEncryptionKey: new Uint8Array(32).fill(1),
                operationProtocolCapabilities: {
                    sessionSpawn: { protocolVersions: [1] },
                    sessionSpawnPlacementOrigin: { protocolVersions: [1] },
                },
                operationProtocolCapabilitiesRevision: 1,
            },
        });
        const token = await auth.createToken(
            account.id,
            undefined,
            { signIn: { none: "readiness" }, kind: "account", authority: "present_user" },
        );
        const app = createTestApp();
        await app.ready();

        try {
            const readMachines = async (protocolVersion: 3 | 4) => app.inject({
                method: "GET",
                url: "/v1/machines",
                headers: {
                    authorization: `Bearer ${token}`,
                    [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: String(protocolVersion),
                },
            });
            const preV4 = await readMachines(3);
            const v4 = await readMachines(4);

            expect(preV4.statusCode).toBe(200);
            expect(preV4.json()[0].operationProtocolCapabilities).toEqual({
                sessionSpawn: { protocolVersions: [1] },
            });
            expect(v4.statusCode).toBe(200);
            expect(v4.json()[0].operationProtocolCapabilities).toEqual({
                sessionSpawn: { protocolVersions: [1] },
                sessionSpawnPlacementOrigin: { protocolVersions: [1] },
            });
        } finally {
            await app.close();
        }
    });
});
