import { randomBytes, randomUUID } from "node:crypto";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { admitAccountWritePolicy } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { deriveAccountContentRootV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { resolveExternalSessionsSourceKey, resolveExternalSessionsSourceKeysForPersistedTagLookup } from "@happier-dev/protocol";
import { SESSION_LAUNCH_HEADER_V1 } from "@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1";
import { sealSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { accessKeysRoutes } from "@/app/api/routes/accessKeys/accessKeysRoutes";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { kvRoutes } from "@/app/api/routes/kv/kvRoutes";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { sessionRoutes } from "@/app/api/routes/session/sessionRoutes";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createReadyMachineContentRootSlot, createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { ApiClient } from "../../../../../cli/src/api/api";
import { openSessionDataEncryptionKey } from "../../../../../cli/src/api/client/openSessionDataEncryptionKey";
import { runWithServerHttpBaseUrl } from "../../../../../cli/src/api/client/serverHttpBaseUrl";
import { encodeBase64, encrypt } from "../../../../../cli/src/api/encryption";
import { ensureExternalSessionLink } from "../../../../../cli/src/api/session/external/linking/ensureExternalSessionLink";
import { readOrCreateInstallationIdentity } from "../../../../../cli/src/daemon/identity/store";
import { updateMachineRegistration } from "../../../../../cli/src/daemon/machineIdentity/machineRegistrationStore";
import type { StoredCredentials } from "../../../../../cli/src/persistence";
import { createReplayForkSession } from "../../../../../cli/src/session/actions/lifecycle/fork/createReplayForkSession";
import { buildReplaySeededSpawnRecipe } from "../../../../../cli/src/session/replay/buildReplaySeededSpawnRecipe";
import { continueSessionWithReplay } from "../../../../../cli/src/session/replay/continueWithReplay";
import { createSpawnedSession } from "../../../../../cli/src/session/services/createSpawnedSession";
import { readSessionMetadataViews } from "../../../../../cli/src/session/transport/encryption/sessionEncryptionContext";
import { fetchSessionByIdCompat } from "../../../../../cli/src/session/transport/http/sessionsHttp";

const CODEX_TARGET = { kind: "backend", backendId: "codex", sourceKind: "built_in" } as const;
const CODEX_SOURCE = { kind: "codexHome", home: "user" } as const;

type TestApp = Parameters<Parameters<typeof withAuthenticatedTestApp>[1]>[0];

/** The app's layout-1 birth with a current-format Session key sealed to `contentRoot`; Home is the boundary. */
async function postCurrentFormatBirth(app: TestApp, input: Readonly<{
    accountId: string;
    contentRoot: Uint8Array;
    dataKey: Uint8Array;
    tag: string;
    launch?: Readonly<{ machineId: string; installationId: string }>;
}>) {
    const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: input.accountId } });
    const writePolicy = admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null });
    return await app.inject({ method: "POST", url: "/v1/sessions", headers: {
        "x-test-user-id": input.accountId,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        ...(input.launch ? { [SESSION_LAUNCH_HEADER_V1]: JSON.stringify(input.launch) } : {}),
    }, payload: {
        tag: input.tag, encryptionMode: "e2ee", metadataLayoutVersion: 1, sharedMetadata: { ciphertext: "opaque" },
        ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: { type: "contentRoot", contentRoot: input.contentRoot },
            ownerMetadata: { v: 1 }, randomBytes, writePolicy }),
        dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: "self", purpose: "session",
            dataKey: input.dataKey, contentRoot: input.contentRoot, randomBytes })),
    } });
}

describe("Session starts after the Account's recovery key was rotated", () => {
    let harness: LightSqliteHarness;
    // A rotated Account can't be deleted between cases, so each case signs up its own.
    let accountSeed = 16;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-rotated-session-starts-", initAuth: true,
            initEncrypt: false, initFiles: false });
    }, 300_000);
    beforeEach(() => { harness.resetEnv(); });
    afterAll(async () => { await harness?.close(); });

    /** One rotated Account with this installation as its ready Machine, and a source Session the ordinary start created. */
    async function withRotatedHome(run: (home: Readonly<{
        credentials: Readonly<Record<"recoveryKey" | "pairedTerminal" | "rotatedContent", StoredCredentials>>;
        machineId: string;
        sourceSessionId: string;
        expectOpensOnSecondDevice: (sessionId: string) => Promise<void>;
    }>) => Promise<void>) {
        const seed = ++accountSeed;
        const account = await createRotatedE2eeAccount({ seed });
        const installation = await readOrCreateInstallationIdentity();
        const machineId = randomUUID();
        await db.machine.create({ data: { id: machineId, accountId: account.accountId, metadata: "{}",
            installationId: installation.installationId,
            installationPublicKey: Buffer.from(installation.publicKey, "base64url") } });
        await db.machine.update({ where: { id: machineId }, data: { contentRootUpgradeV1: await createReadyMachineContentRootSlot({
            accountId: account.accountId, machineId, installationId: installation.installationId,
            installation: { publicKey: Buffer.from(installation.publicKey, "base64url"),
                secretKey: Buffer.from(installation.privateKey, "base64url") },
            currentRecipient: account.currentRecipient,
        }) } });
        await updateMachineRegistration(current => ({ ...current, machineId, accountId: account.accountId }));
        const token = await createAccountTokenForTests(account.accountId, { kind: "account", authority: "present_user" });
        const recoveryLocator = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed)).publicKey;
        const rotatedSecret = new Uint8Array(32).fill(seed + 12);
        expect(Buffer.compare(deriveAccountContentRootV2(rotatedSecret), account.rotatedRoot)).toBe(0);
        const credentials = {
            recoveryKey: { token, encryption: { type: "legacy", secret: rotatedSecret, recoveryLocator } },
            pairedTerminal: { token, encryption: { type: "dataKey", publicKey: account.retiredContent.publicKey,
                machineKey: new Uint8Array(randomBytes(32)), contentRoot: account.rotatedRoot } },
            rotatedContent: { token, encryption: { type: "rotatedContent", contentRoot: account.rotatedRoot, recoveryLocator } },
        } satisfies Record<string, StoredCredentials>;

        await withAuthenticatedTestApp((app) => {
            featuresRoutes(app);
            registerAccountEncryptionRoutes(app);
            machinesRoutes(app);
            sessionRoutes(app);
            accessKeysRoutes(app);
            kvRoutes(app);
        }, async app => {
            const serverUrl = await app.listen({ host: "127.0.0.1", port: 0 });
            await runWithServerHttpBaseUrl(serverUrl, async () => {
                const api = await ApiClient.create(credentials.recoveryKey);
                api.setLocalMachineId(machineId);
                const source = await api.getOrCreateSession({ tag: randomUUID(), state: null,
                    metadata: { path: harness.baseDir, host: "source-host", machineId, flavor: "codex" } });
                if (!source || source.encryptionMode !== "e2ee") throw new Error("Expected an encrypted source Session");
                await db.sessionMessage.create({ data: { sessionId: source.id, seq: 1, content: { t: "encrypted",
                    c: encodeBase64(encrypt(source.encryptionKey, source.encryptionVariant,
                        { role: "user", content: { type: "text", text: "Carry this into the next Session" } })) } } });
                await db.session.update({ where: { id: source.id }, data: { seq: 1 } });
                await run({ credentials, machineId, sourceSessionId: source.id, async expectOpensOnSecondDevice(sessionId) {
                    const rawSession = await fetchSessionByIdCompat({ reason: "session-replay", token, sessionId });
                    if (!rawSession) throw new Error("Expected Home to serve the started Session");
                    // Booleans only: a failing matcher must never print key bytes.
                    expect(openSessionDataEncryptionKey({ credential: credentials.rotatedContent,
                        encryptedDataEncryptionKeyBase64: rawSession.dataEncryptionKey }) !== null).toBe(true);
                    const views = readSessionMetadataViews({ credentials: credentials.rotatedContent,
                        accountEncryptionMode: "e2ee", rawSession });
                    expect(views.presentation.content).toEqual({ mode: "e2ee", keyState: "opened" });
                    expect(views.ownerMetadata).not.toBeNull();
                } });
            });
        }, { authentication: "real" });
    }

    const launched = { spawn: async () => ({ type: "success", sessionId: "runner" } as const),
        resolveSpawnSessionByNonce: async () => ({ status: "unsupported" } as const) };

    it("forks a Session by replay that another device can open", async () => {
        await withRotatedHome(async home => {
            const result = await createReplayForkSession({
                credentials: home.credentials.recoveryKey, parentSessionId: home.sourceSessionId,
                parentMetadata: { machineId: home.machineId, path: harness.baseDir }, directory: harness.baseDir,
                effectiveCutoffSeqInclusive: 1, spawnNonce: randomUUID(), forkPointType: "latest",
                replaySummaryRunner: null, replayMaxSeedChars: undefined, maxTextChars: undefined,
                forkBackendResolution: { ok: true, catalogAgentId: "codex",
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                    agentHintAgentId: "codex", backendTargetV2: CODEX_TARGET, backendTarget: { kind: "builtInAgent", agentId: "codex" },
                    replayFlavor: "codex", metadataOverlay: {} },
                inheritedForkOverrides: { spawn: {}, metadata: {} }, forkSurface: null,
                spawnSession: launched.spawn,
            });
            if (!result.ok) throw new Error(result.errorMessage);
            await home.expectOpensOnSecondDevice(result.childSessionId);
        });
    });

    it("continues a Session with replay in one another device can open", async () => {
        await withRotatedHome(async home => {
            const spawnNonce = randomUUID();
            const result = await continueSessionWithReplay({ directory: harness.baseDir, backendTarget: CODEX_TARGET,
                approvalProfileId: null, spawnNonce, replay: { previousSessionId: home.sourceSessionId } },
                { credentials: home.credentials.rotatedContent, spawnSession: launched.spawn });
            if (result.type !== "success" || !result.sessionId) throw new Error(JSON.stringify(result));
            await home.expectOpensOnSecondDevice(result.sessionId);
        });
    });

    // The three shapes one person's computer can hold after the rotation.
    it.each(["recoveryKey", "pairedTerminal", "rotatedContent"] as const)(
        "starts a Session with another Session's context from the %s sign-in that another device can open", async (signIn) => {
            await withRotatedHome(async home => {
                const credentials = home.credentials[signIn];
                const recipe = await buildReplaySeededSpawnRecipe({ credentials, cwd: harness.baseDir, agentHintAgentId: "codex",
                    source: { sourceSessionId: home.sourceSessionId, forkPoint: { type: "latest" } } });
                if (!recipe.ok) throw new Error(recipe.errorMessage);
                const created = await createSpawnedSession({ credentials, directory: harness.baseDir, machineId: home.machineId,
                    backendTarget: CODEX_TARGET, approvalProfileId: null, spawnNonce: randomUUID(),
                    sourceContext: { v: 1, kind: "session_replay", sourceSessionId: home.sourceSessionId, forkPoint: { type: "latest" } },
                    replaySeededCreation: { tag: randomUUID(), flavor: "codex", metadata: recipe.recipe.metadata,
                        sourceRecipe: { sourceSessionId: home.sourceSessionId, cutoffSeqInclusive: recipe.recipe.cutoffSeqInclusive } },
                    directTransport: launched });
                expect(created.disposition).toBe("created");
                await home.expectOpensOnSecondDevice(created.sessionId);
            });
        });

    it("links an external Session that another device can open", async () => {
        await withRotatedHome(async home => {
            const link = () => ensureExternalSessionLink({ credentials: home.credentials.recoveryKey, machineId: home.machineId,
                agentId: "codex", remoteSessionId: "remote-after-rotation", source: CODEX_SOURCE, directoryHint: harness.baseDir }, {
                resolveExternalSessionProviderOps: async () => null,
                resolveCurrentAgent: async () => ({ identity: { pluginId: "happier.agent.codex", localId: "codex" }, sourceKinds: ["codexHome"] }),
                resolveSourceKeyOwner: async (_agentId, source) => ({ sourceKey: resolveExternalSessionsSourceKey(source),
                    resolveSourceKey: resolveExternalSessionsSourceKey,
                    resolvePersistedSourceKeys: resolveExternalSessionsSourceKeysForPersistedTagLookup }),
            });
            const linked = await link();
            expect(linked.created).toBe(true);
            await home.expectOpensOnSecondDevice(linked.sessionId);
            await expect(link()).resolves.toMatchObject({ sessionId: linked.sessionId, created: false });
        });
    });

    it("refuses a new Session in the retired format from any client and still rejoins one written before the rotation", async () => {
        const olderTag = "written-before-rotation";
        const account = await createRotatedE2eeAccount({ beforeRotation: async (accountId) => {
            await db.session.create({ data: { accountId, tag: olderTag, encryptionMode: "e2ee", metadata: "opaque" } });
        } });
        const dataKey = new Uint8Array(randomBytes(32));
        const retiredKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ suite: "legacy", purpose: "session", dataKey,
            recipientPublicKey: account.retiredContent.publicKey, randomBytes }));
        const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: account.accountId } });
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({ material: { type: "contentRoot", contentRoot: account.rotatedRoot },
            ownerMetadata: { v: 1 }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }) });
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const create = (payload: Record<string, unknown>, current: boolean) => app.inject({ method: "POST", url: "/v1/sessions",
                headers: { "x-test-user-id": account.accountId,
                    ...(current ? buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) : {}) },
                payload: { encryptionMode: "e2ee", ...payload } });
            for (const dataEncryptionKey of [retiredKey, null]) {
                const released = { metadata: "opaque", dataEncryptionKey };
                const layoutOne = { metadataLayoutVersion: 1, sharedMetadata: { ciphertext: "opaque" }, ownerMetadata, dataEncryptionKey };
                for (const refused of [await create({ tag: randomUUID(), ...released }, false), await create({ tag: randomUUID(), ...layoutOne }, true)]) {
                    expect(refused.statusCode).toBe(409);
                    expect(refused.json()).toMatchObject({ code: "metadata_privacy_upgrade_required" });
                }
            }
            const rejoined = await create({ tag: olderTag, metadata: "opaque", dataEncryptionKey: retiredKey }, false);
            expect(rejoined.statusCode).toBe(200);
            expect(await db.session.count({ where: { accountId: account.accountId } })).toBe(1);
        });
    });

    it("starts a Session that names no computer in the current format after the rotation, and not before it", async () => {
        const seed = ++accountSeed;
        const dataKey = new Uint8Array(randomBytes(32));
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const account = await createRotatedE2eeAccount({ seed, beforeRotation: async (accountId) => {
                // The same request while the older recovery key is current still needs a ready launch Machine.
                const refused = await postCurrentFormatBirth(app, { accountId, dataKey, tag: "before-rotation",
                    contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(seed)) });
                expect(refused.statusCode).toBe(400);
                expect(refused.json()).toEqual({ error: "invalid-params" });
                expect(await db.session.count({ where: { accountId } })).toBe(0);
            } });
            const created = await postCurrentFormatBirth(app, { accountId: account.accountId, dataKey, tag: "voice-history",
                contentRoot: account.rotatedRoot });
            expect(created.statusCode).toBe(200);
            expect(created.json()).toMatchObject({ created: true });
            const recoveryLocator = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed)).publicKey;
            const opened = openSessionDataEncryptionKey({
                credential: { token: "other-device", encryption: { type: "rotatedContent", contentRoot: account.rotatedRoot, recoveryLocator } },
                encryptedDataEncryptionKeyBase64: created.json().session.dataEncryptionKey,
            });
            // Booleans only: a failing matcher must never print key bytes.
            expect(opened !== null && Buffer.compare(opened, dataKey) === 0).toBe(true);
        });
    });

    it("starts and reopens a current-format Session on the owner's ready Cloud Machine, and not on a Restricted or deployment App one", async () => {
        const seed = ++accountSeed;
        const account = await createRotatedE2eeAccount({ seed });
        const homeId = await getOrCreateServerIdentityId();
        const cloudMachine = async (name: string, row: Readonly<{ accessClass?: "restricted"; deploymentAppDeploymentId?: string }> = {}) => {
            const installation = tweetnacl.sign.keyPair();
            const machineId = randomUUID();
            const installationId = `${name}-installation`;
            await db.machine.create({ data: { id: machineId, accountId: account.accountId, metadata: "{}", installationId,
                installationPublicKey: Buffer.from(installation.publicKey), ...row } });
            await db.managedMachine.create({ data: { homeId, custodianAccountId: account.accountId, enrolledMachineId: machineId,
                admittedActionRequestId: randomUUID(), admittedInput: {}, allocation: "bound", wakeOnAcceptedMessage: false,
                launch: { provider: { pluginId: "fixture.compute", localId: "compute" }, schemaVersion: 1, name, choices: {} },
                retention: { kind: "until-delete" } } });
            await db.machine.update({ where: { id: machineId }, data: { contentRootUpgradeV1: await createReadyMachineContentRootSlot({
                accountId: account.accountId, machineId, installationId, installation, currentRecipient: account.currentRecipient,
            }) } });
            return { machineId, installationId };
        };
        const recoveryLocator = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed)).publicKey;
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const dataKey = new Uint8Array(randomBytes(32));
            const birth = (launch: Readonly<{ machineId: string; installationId: string }>, tag = randomUUID()) => postCurrentFormatBirth(app, {
                accountId: account.accountId, contentRoot: account.rotatedRoot, dataKey, tag, launch });
            const cloud = await cloudMachine("cloud");
            const created = await birth(cloud, "cloud-session");
            expect(created.statusCode, created.body).toBe(200);
            expect(created.json()).toMatchObject({ created: true });
            const reopened = await birth(cloud, "cloud-session");
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(reopened.json()).toMatchObject({ created: false, session: { id: created.json().session.id } });
            const opened = openSessionDataEncryptionKey({
                credential: { token: "other-device", encryption: { type: "rotatedContent", contentRoot: account.rotatedRoot, recoveryLocator } },
                encryptedDataEncryptionKeyBase64: reopened.json().session.dataEncryptionKey,
            });
            // Booleans only: a failing matcher must never print key bytes.
            expect(opened !== null && Buffer.compare(opened, dataKey) === 0).toBe(true);

            const replacedInstallation = await birth({ machineId: cloud.machineId, installationId: "replaced-installation" });
            expect(replacedInstallation.statusCode).toBe(409);
            expect(replacedInstallation.json()).toEqual({ error: "session-content-root-upgrade-pending" });
            for (const excluded of [await cloudMachine("restricted", { accessClass: "restricted" }),
                await cloudMachine("deployment-app", { deploymentAppDeploymentId: `deployment-${account.accountId}` })]) {
                const refused = await birth(excluded);
                expect(refused.statusCode).toBe(400);
                expect(refused.json()).toEqual({ error: "invalid-params" });
            }
            expect(await db.session.count({ where: { accountId: account.accountId } })).toBe(1);
        });
    });

    it("still refuses a current-format Session key when the named computer is not admitted or not ready", async () => {
        const account = await createRotatedE2eeAccount({ seed: ++accountSeed });
        const installation = tweetnacl.sign.keyPair();
        const unreadyMachineId = randomUUID();
        await db.machine.create({ data: { id: unreadyMachineId, accountId: account.accountId, metadata: "{}",
            installationId: "unready-installation", installationPublicKey: Buffer.from(installation.publicKey) } });
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const birth = (launch: Readonly<{ machineId: string; installationId: string }>) => postCurrentFormatBirth(app, {
                accountId: account.accountId, contentRoot: account.rotatedRoot, dataKey: new Uint8Array(randomBytes(32)),
                tag: randomUUID(), launch });
            const notReady = await birth({ machineId: unreadyMachineId, installationId: "unready-installation" });
            expect(notReady.statusCode).toBe(409);
            expect(notReady.json()).toEqual({ error: "session-content-root-upgrade-pending" });
            const notAdmitted = await birth({ machineId: randomUUID(), installationId: "unknown-installation" });
            expect(notAdmitted.statusCode).toBe(400);
            expect(notAdmitted.json()).toEqual({ error: "invalid-params" });
            expect(await db.session.count({ where: { accountId: account.accountId } })).toBe(0);
        });
    });
});
