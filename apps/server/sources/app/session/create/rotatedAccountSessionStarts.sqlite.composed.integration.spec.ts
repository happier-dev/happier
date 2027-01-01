import { deriveMachineInstallationMlDsa65PublicKey } from '@happier-dev/protocol/machines/identity/installationSignature';
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { signAccountContentKeyBindingV1 } from "@happier-dev/protocol/crypto/accountContentKeyBindingV1";
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from "@happier-dev/protocol/crypto/accountPqEnrollment";
import { signAccountMlDsa65 } from "@happier-dev/protocol/crypto/accountMlDsa65";
import { decodeBase64 } from "@happier-dev/protocol/crypto/base64";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { admitAccountWritePolicy } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Tag } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1";
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from "@happier-dev/protocol/crypto/keyDerivation";
import { sealTerminalProvisioningV3Response } from "@happier-dev/protocol/crypto/terminalProvisioningV2";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import { computeContentPublicKeyFingerprint } from "@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint";
import { resolveExternalSessionsSourceKey, resolveExternalSessionsSourceKeysForPersistedTagLookup } from "@happier-dev/protocol";
import { buildMachineContentRootUpgradePathV1, computeMachineContentRootRequestIdV1,
    createMachineContentRootDirectAcknowledgementInputV1, signMachineContentRootRequestV1 } from "@happier-dev/protocol/machines/identity/contentRootUpgradeV1";
import { SESSION_LAUNCH_HEADER_V1, SessionCreationCorrespondenceV1Schema } from "@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1";
import { deriveSessionCreationTagV1 } from "@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1";
import { sealSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { accessKeysRoutes } from "@/app/api/routes/accessKeys/accessKeysRoutes";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { registerTerminalAuthRequestRoutes } from "@/app/api/routes/auth/registerTerminalAuthRequestRoutes";
import { resolveTerminalAuthRequestPolicyFromEnv } from "@/app/api/routes/auth/terminalAuthRequestPolicy";
import { featuresRoutes } from "@/app/api/routes/features/featuresRoutes";
import { kvRoutes } from "@/app/api/routes/kv/kvRoutes";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { sessionRoutes } from "@/app/api/routes/session/sessionRoutes";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { enrollE2eeFixtureAccount, registerLegacyFullMachine } from "@/testkit/accountEncryption";
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createReadyMachineContentRootSlot, createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { ApiClient } from "../../../../../cli/src/api/api";
import { openSessionDataEncryptionKey } from "../../../../../cli/src/api/client/openSessionDataEncryptionKey";
import { runWithServerHttpBaseUrl } from "../../../../../cli/src/api/client/serverHttpBaseUrl";
import { encodeBase64, encrypt } from "../../../../../cli/src/api/encryption";
import { ensureExternalSessionLink } from "../../../../../cli/src/api/session/external/linking/ensureExternalSessionLink";
import { recordInstalledMachineKey } from "../../../../../cli/src/api/machine/installedMachineKey";
import { prepareTerminalEnrollmentCredential } from "../../../../../cli/src/auth/persistTerminalEnrollmentCredential";
import { configuration, reloadConfiguration } from "../../../../../cli/src/configuration";
import { readOrCreateInstallationIdentity } from "../../../../../cli/src/daemon/identity/store";
import { initialMachineMetadata } from "../../../../../cli/src/daemon/machine/metadata";
import { withConfiguredDaemonTestHome } from "../../../../../cli/src/daemon/testkit/fakeDaemonLifecycle.testkit";
import { updateMachineRegistration } from "../../../../../cli/src/daemon/machineIdentity/machineRegistrationStore";
import { readStoredCredentialsForServerId, type StoredCredentials } from "../../../../../cli/src/persistence";
import { addServerProfile } from "../../../../../cli/src/server/serverProfiles";
import { createReplayForkSession } from "../../../../../cli/src/session/actions/lifecycle/fork/createReplayForkSession";
import { buildReplaySeededSpawnRecipe } from "../../../../../cli/src/session/replay/buildReplaySeededSpawnRecipe";
import { continueSessionWithReplay } from "../../../../../cli/src/session/replay/continueWithReplay";
import { createSpawnedSession } from "../../../../../cli/src/session/services/createSpawnedSession";
import { readSessionMetadataViews } from "../../../../../cli/src/session/transport/encryption/sessionEncryptionContext";
import { fetchSessionByIdCompat, getOrCreateSessionByTag } from "../../../../../cli/src/session/transport/http/sessionsHttp";
import { registerMachineWithAuthenticatedHomeRuntime } from "../../../../../cli/src/ui/auth";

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
            initEncrypt: false, initFiles: false });    }, 300_000);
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
            installationPublicKey: Buffer.from(installation.publicKey, "base64url"),
            installationMlDsa65PublicKey: Buffer.from(deriveMachineInstallationMlDsa65PublicKey(Buffer.from(installation.privateKey, "base64url"))) } });
        await db.machine.update({ where: { id: machineId }, data: { contentRootUpgradeV1: await createReadyMachineContentRootSlot({
            accountId: account.accountId, machineId, installationId: installation.installationId,
            installation: { ed25519PublicKey: Buffer.from(installation.publicKey, "base64url"),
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

    it.each([
        ["beside managed files", "files"],
        ["beside managed files that are enrolled as a computer", "enrolled files"],
        ["for a sandbox it acquired itself", "sandbox"],
    ] as const)("starts a Session %s under a key only the Account can make", async (_kind, target) => {
        await withRotatedHome(async home => {
            const { accountId, installationId } = await db.machine.findUniqueOrThrow({ where: { id: home.machineId } });
            if (!installationId) throw new Error("Expected the controller's installation");
            const homeId = await getOrCreateServerIdentityId();
            const controller = { machineId: home.machineId, installationId };
            const guest = target === "enrolled files" ? await db.machine.create({ data: { id: randomUUID(), accountId,
                installationId: randomUUID(), metadata: "{}" } }) : null;
            const managed = await db.managedMachine.create({ data: { homeId, custodianAccountId: accountId,
                controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
                admittedActionRequestId: randomUUID(), enrolledMachineId: guest?.id,
                admittedInput: { enrollmentAccountId: accountId, ...(guest ? {} : { acquisitionMode: "resource-bound" }) },
                launch: { provider: { pluginId: "acme.compute", localId: "vm" }, schemaVersion: 1, name: "Files", choices: {} },
                resource: { contributionRef: { pluginId: "acme.compute", localId: "vm" }, schemaVersion: 1, value: {} },
                allocation: "bound", retention: { kind: "until-delete" }, wakeOnAcceptedMessage: false } });
            const tag = deriveSessionCreationTagV1({ callerCreationNamespace: "user", creationKey: randomUUID() });
            const api = await ApiClient.create(home.credentials.recoveryKey);
            api.setLocalMachineId(home.machineId);
            const started = await api.getOrCreateSession({ tag, state: null, metadata: { path: "/files", host: "controller",
                machineId: home.machineId, flavor: "codex",
                sessionCreationCorrespondenceV1: SessionCreationCorrespondenceV1Schema.parse({ v: 1, sessionCreationTag: tag, recipe: {
                    execution: { machineId: home.machineId, directory: { kind: "path", path: "/files" } },
                    ...(target === "sandbox" ? { managedCreation: { homeId, managedId: managed.id, controller } }
                        : { inPlaceWorkspace: { v: 2, kind: "managed", serverId: homeId, workspaceId: randomUUID(), managedId: managed.id,
                            controller, rootPath: "/files", agent: "controller" } }),
                    organization: { folderId: null, tagIds: [] },
                    agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
                    modelSelection: null, profileId: null, requestedPermissionMode: null, agentModeId: null, configuration: null,
                    connectedServices: null, capabilitySelection: null, transcriptStorage: null, terminal: null,
                    agentSessionStartupInstructionsMarkerV1: null, checkout: null,
                } }) } });
            if (!started) throw new Error("Expected the Session beside the managed files");
            const row = await db.session.findUniqueOrThrow({ where: { id: started.id } });
            expect(row.managedCreationId).toBe(managed.id);
            const served = await fetchSessionByIdCompat({ reason: "session-replay", token: home.credentials.recoveryKey.token, sessionId: started.id });
            if (!served?.dataEncryptionKey) throw new Error("Expected Home to serve the Session's key");
            expect(readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(served.dataEncryptionKey))).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
            await home.expectOpensOnSecondDevice(started.id);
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

    it("uses the current birth envelope after enrollment while the Account blob stamp is still unset", async () => {
        const recoverySecret = new Uint8Array(randomBytes(32));
        const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
        const predecessor = tweetnacl.box.keyPair();
        const account = await db.account.create({ data: {
            encryptionMode: "e2ee", publicKey: Buffer.from(signing.publicKey).toString("hex"),
            contentPublicKey: Buffer.from(predecessor.publicKey),
            contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey, contentPublicKey: predecessor.publicKey,
            })),
        } });
        const homeId = await getOrCreateServerIdentityId();
        const { binding, incumbentSignature, possessionSignature } = await createFirstAccountPqEnrollmentFromRecoverySecretV1({
            homeId, accountId: account.id, recoverySecret, randomBytes,
        });
        const root = deriveAccountContentRootV2(recoverySecret);
        const dataKey = new Uint8Array(randomBytes(32));
        const olderEnvelope = (key: Uint8Array) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: "legacy", purpose: "session", dataKey: key, recipientPublicKey: predecessor.publicKey, randomBytes,
        }));
        const predecessorEnvelope = olderEnvelope(dataKey);
        const candidateEnvelope = olderEnvelope(new Uint8Array(randomBytes(32)));
        const currentEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
            suite: "self", purpose: "session", dataKey, contentRoot: root, randomBytes,
        }));
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
            material: { type: "dataKey", machineKey: predecessor.secretKey }, ownerMetadata: { v: 1 }, randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
        });
        const layoutOne = { metadataLayoutVersion: 1, sharedMetadata: { ciphertext: "opaque" }, ownerMetadata };
        const released = { metadata: "opaque" };
        const token = await createAccountTokenForTests(account.id, { kind: "account", authority: "present_user" });
        const credentials = { token, encryption: { type: "dataKey", publicKey: predecessor.publicKey,
            machineKey: predecessor.secretKey } } as const;
        await withAuthenticatedTestApp(app => {
            featuresRoutes(app);
            registerAccountEncryptionRoutes(app);
            machinesRoutes(app);
            sessionRoutes(app);
            accessKeysRoutes(app);
            kvRoutes(app);
        }, async app => {
            const predecessorMachine = await registerLegacyFullMachine(app, {
                accountId: account.id, legacySecret: predecessor.secretKey,
            });
            const link = () => ensureExternalSessionLink({ credentials, machineId: predecessorMachine.payload.id,
                agentId: "codex", remoteSessionId: "remote-before-enrollment", source: CODEX_SOURCE, directoryHint: harness.baseDir }, {
                resolveExternalSessionProviderOps: async () => null,
                resolveCurrentAgent: async () => ({ identity: { pluginId: "happier.agent.codex", localId: "codex" }, sourceKinds: ["codexHome"] }),
                resolveSourceKeyOwner: async (_agentId, source) => ({ sourceKey: resolveExternalSessionsSourceKey(source),
                    resolveSourceKey: resolveExternalSessionsSourceKey,
                    resolvePersistedSourceKeys: resolveExternalSessionsSourceKeysForPersistedTagLookup }),
            });
            const serverUrl = await app.listen({ host: "127.0.0.1", port: 0 });
            const create = (tag: string, layout: typeof released | typeof layoutOne, dataEncryptionKey: string | null) =>
                app.inject({ method: "POST", url: "/v1/sessions",
                    headers: { authorization: `Bearer ${token}`,
                        ...("ownerMetadata" in layout ? buildAccountStoredContentCompatibilityHttpHeadersV1(
                            CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) : {}) },
                    payload: { encryptionMode: "e2ee", tag, ...layout, dataEncryptionKey },
                });
            const retained = [];
            for (const [tag, layout] of [["retained-layout-0", released], ["retained-layout-1", layoutOne]] as const) {
                const response = await create(tag, layout, predecessorEnvelope);
                expect(response.statusCode).toBe(200);
                retained.push({ tag, layout, id: response.json().session.id });
            }

            const unenrolledSelf = await create("owner-devices-only", layoutOne, currentEnvelope);
            expect(unenrolledSelf.statusCode).toBe(400);

            const cli = await ApiClient.create(credentials);
            const cliArgs = { tag: "retained-cli-before-enrollment", state: null,
                metadata: { path: harness.baseDir, host: "owner-terminal", flavor: "codex" as const } };
            const retainedCli = await runWithServerHttpBaseUrl(serverUrl, () => cli.getOrCreateSession(cliArgs));
            if (!retainedCli || retainedCli.encryptionMode !== "e2ee") throw new Error("Expected the predecessor CLI Session");
            expect(retainedCli.sessionCreationOutcome?.disposition).toBe("created");

            const linked = await runWithServerHttpBaseUrl(serverUrl, link);
            expect(linked.created).toBe(true);
            await db.session.update({ where: { id: linked.sessionId }, data: { active: false, archivedAt: new Date() } });

            const enrolled = await app.inject({ method: "PATCH", url: "/v1/account/encryption",
                headers: { authorization: `Bearer ${token}` },
                payload: { operation: "enroll_pq", mlDsa65Pk: binding.mlDsa65Pk, xWingDraft11Pk: binding.xWingDraft11Pk,
                    incumbentSignature, possessionSignature },
            });
            expect(enrolled.statusCode).toBe(200);
            expect(enrolled.json().status).toBe("enrolled");
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id },
                select: { accountScopedWriteV2At: true } })).toEqual({ accountScopedWriteV2At: null });
            await expect(runWithServerHttpBaseUrl(serverUrl, link)).resolves.toMatchObject({
                sessionId: linked.sessionId, created: false,
            });
            expect(await db.session.findUniqueOrThrow({ where: { id: linked.sessionId },
                select: { archivedAt: true } })).toEqual({ archivedAt: null });
            const reopenedCli = await runWithServerHttpBaseUrl(serverUrl, () => cli.getOrCreateSession({
                ...cliArgs, metadata: { ...cliArgs.metadata, path: "/different-candidate-path" },
            }));
            expect(reopenedCli).toMatchObject({ id: retainedCli.id, metadata: { path: harness.baseDir },
                sessionCreationOutcome: { disposition: "rejoined" } });
            expect(reopenedCli !== null && reopenedCli.encryptionMode === "e2ee"
                && Buffer.compare(retainedCli.encryptionKey, reopenedCli.encryptionKey) === 0).toBe(true);

            for (const prior of retained) {
                const rejoined = await create(prior.tag, prior.layout, candidateEnvelope);
                expect(rejoined.statusCode).toBe(200);
                expect(rejoined.json()).toMatchObject({ created: false, session: { id: prior.id } });
                expect(rejoined.json().session.dataEncryptionKey === predecessorEnvelope).toBe(true);
                for (const encoding of [null, candidateEnvelope]) {
                    const refused = await create(randomUUID(), prior.layout, encoding);
                    expect.soft(refused.statusCode).toBe(409);
                    expect.soft(refused.json().code).toBe("metadata_privacy_upgrade_required");
                }
            }

            const born = await create("owner-devices-only", layoutOne, currentEnvelope);
            expect(born.statusCode).toBe(200);
            expect(born.json()).toMatchObject({ created: true });
            const rejoined = await create("owner-devices-only", layoutOne, candidateEnvelope);
            expect(rejoined.statusCode).toBe(200);
            expect(rejoined.json()).toMatchObject({ created: false, session: { id: born.json().session.id } });
            const opened = openEncryptedDataKeyEnvelopeV1({
                envelope: decodeBase64(rejoined.json().session.dataEncryptionKey, "base64"),
                contentRoot: root, purpose: "session",
            });
            expect(opened !== null && Buffer.compare(opened, dataKey) === 0).toBe(true);
            expect(await db.session.count({ where: { accountId: account.id } })).toBe(5);
        }, { authentication: "real" });
    });

    it("opens a CLI tag birth on the enrolled Account's registered Machine before the blob stamp", async () => {
        const recoverySecret = new Uint8Array(randomBytes(32));
        const root = deriveAccountContentRootV2(recoverySecret);
        const signing = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
        const predecessor = tweetnacl.box.keyPair();
        const { id: accountId } = await db.account.create({ data: {
            encryptionMode: "e2ee", publicKey: Buffer.from(signing.publicKey).toString("hex"),
            contentPublicKey: Buffer.from(predecessor.publicKey),
            contentPublicKeySig: Buffer.from(signAccountContentKeyBindingV1({
                accountSigningSecretKey: signing.secretKey, contentPublicKey: predecessor.publicKey,
            })),
        } });
        let beforeNextCreate: (() => Promise<unknown>) | undefined;
        await withAuthenticatedTestApp(app => {
            app.addHook("preHandler", async request => {
                if (request.method !== "POST" || request.url !== "/v1/sessions") return;
                const change = beforeNextCreate;
                beforeNextCreate = undefined;
                await change?.();
            });
            featuresRoutes(app);
            registerAccountEncryptionRoutes(app);
            machinesRoutes(app);
            sessionRoutes(app);
        }, async app => {
            const installation = await readOrCreateInstallationIdentity();
            const secretKey = decodeBase64(installation.privateKey, "base64url");
            const keys = { ed25519PublicKey: decodeBase64(installation.publicKey, "base64url"), publicKey: deriveMachineInstallationMlDsa65PublicKey(secretKey), secretKey };
            const machine = await registerLegacyFullMachine(app, {
                accountId, legacySecret: predecessor.secretKey, installation: { id: installation.installationId, keys },
            });
            await registerLegacyFullMachine(app, { accountId, legacySecret: predecessor.secretKey });
            const machineId = machine.payload.id;
            const enrollment = await enrollE2eeFixtureAccount(accountId, recoverySecret);
            await updateMachineRegistration(current => ({ ...current, machineId, accountId }));
            const token = await createAccountTokenForTests(accountId, { kind: "account", authority: "present_user" });
            const credentials = { token, encryption: { type: "dataKey", contentRoot: root,
                publicKey: predecessor.publicKey, machineKey: predecessor.secretKey } } as const;
            if (!machine.signInId) throw new Error("Expected the sign-in produced by registration");
            const installationRecipient = await createXWingDraft11Recipient(randomBytes(32));
            const request = { v: 1 as const, homeId: enrollment.binding.homeId, accountId, machineId, signInId: machine.signInId,
                installationId: installation.installationId, installationEd25519Pk: installation.publicKey,
                xwingPk: encodeBase64(installationRecipient.publicKey, "base64url") };
            const ack = { v: 1 as const, requestId: computeMachineContentRootRequestIdV1(request),
                source: "local-recovery" as const, accountXWingPk: enrollment.binding.xWingDraft11Pk };
            const ackInput = createMachineContentRootDirectAcknowledgementInputV1(ack);
            const acknowledged = await app.inject({
                method: "POST", url: buildMachineContentRootUpgradePathV1(machineId), headers: machine.headers,
                payload: { op: "acknowledge", request: { op: "request", request,
                    installationSignature: signMachineContentRootRequestV1(request, keys.secretKey) },
                    ack, installationSignature: encodeBase64(tweetnacl.sign.detached(ackInput, keys.secretKey), "base64url"),
                    accountSignature: encodeBase64(await signAccountMlDsa65(ackInput, deriveAccountSigningSeedV2(recoverySecret), randomBytes), "base64url"),
                },
            });
            expect(acknowledged.statusCode).toBe(200);
            expect(acknowledged.json()).toEqual({ phase: "ready" });
            expect(await db.account.findUniqueOrThrow({ where: { id: accountId },
                select: { accountScopedWriteV2At: true } })).toEqual({ accountScopedWriteV2At: null });

            const serverUrl = await app.listen({ host: "127.0.0.1", port: 0 });
            await runWithServerHttpBaseUrl(serverUrl, async () => {
                const args = { credentials, launchMachineId: machineId, tag: randomUUID(), agentState: null,
                    metadata: { path: harness.baseDir, host: "own-machine", machineId, flavor: "codex" } };
                const born = await getOrCreateSessionByTag(args);
                expect(born.created).toBe(true);
                const returned = await getOrCreateSessionByTag(args);
                expect(returned).toMatchObject({ created: false, session: { id: born.session.id } });
                expect(returned.session.dataEncryptionKey === born.session.dataEncryptionKey).toBe(true);

                const secondToken = await createAccountTokenForTests(accountId, { kind: "account", authority: "present_user" });
                const fromSecondClient = await fetchSessionByIdCompat({ reason: "session-replay", token: secondToken, sessionId: born.session.id });
                const envelope = fromSecondClient?.dataEncryptionKey;
                expect(typeof envelope === "string" && openEncryptedDataKeyEnvelopeV1({
                    envelope: decodeBase64(envelope, "base64"), contentRoot: root, purpose: "session",
                }) !== null).toBe(true);
                expect(await db.session.count({ where: { accountId } })).toBe(1);

                // The Account's own content moves to the current format after this start read the Account.
                beforeNextCreate = () => db.account.update({ where: { id: accountId }, data: { accountScopedWriteV2At: new Date() } });
                const next = await getOrCreateSessionByTag({ ...args, tag: randomUUID() });
                expect(next.created).toBe(true);
                expect(await db.session.count({ where: { accountId } })).toBe(2);
            });
        }, { authentication: "real" });
    });

    it.each([
        ["the recovery key was replaced", "the computer's own older key"],
        // Turning encryption on: the person's App made the key, so this computer replaces it with one of its own.
        ["encryption was turned on", "a key this computer didn't make"],
    ] as const)("opens its Machine again after %s and the computer paired again (%s)", async (_change, rowKey) => {
        const requests: string[] = [];
        await withAuthenticatedTestApp(app => {
            app.addHook("onRequest", async request => { requests.push(`${request.method} ${request.url}`); });
            featuresRoutes(app);
            registerAccountEncryptionRoutes(app);
            machinesRoutes(app);
            registerTerminalAuthRequestRoutes(app, { terminalAuthPolicy: resolveTerminalAuthRequestPolicyFromEnv(process.env),
                isTerminalAuthExpired: () => false });
        }, async app => {
            const serverUrl = await app.listen({ host: "127.0.0.1", port: 0 });
            await withConfiguredDaemonTestHome({ prefix: "happier-paired-again-" }, async () => {
                await addServerProfile({ name: "paired again", serverUrl, webappUrl: serverUrl, use: true });
                reloadConfiguration();
                const seed = ++accountSeed;
                const homeId = await getOrCreateServerIdentityId();
                const recoveryLocator = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed)).publicKey;
                const installation = await readOrCreateInstallationIdentity();
                const machineId = randomUUID();
                // The key this computer made for its Machine before the recovery key was replaced.
                const machineKey = new Uint8Array(randomBytes(32));
                const { accountId, rotatedRoot } = await createRotatedE2eeAccount({ seed, beforeRotation: async (ownerId, _retained, predecessorRecipient) => {
                    await db.machine.create({ data: { id: machineId, accountId: ownerId, installationId: installation.installationId,
                        installationPublicKey: Buffer.from(installation.publicKey, "base64url"),
                        installationMlDsa65PublicKey: Buffer.from(deriveMachineInstallationMlDsa65PublicKey(Buffer.from(installation.privateKey, "base64url"))),
                        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(predecessorRecipient.publicKey),
                        metadata: encodeBase64(encrypt(machineKey, "dataKey", initialMachineMetadata)),
                        dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({ suite: "self", purpose: "machine", dataKey: machineKey,
                            contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(seed)), randomBytes })) } });
                } });
                await updateMachineRegistration(current => ({ ...current, machineId, accountId }));
                if (rowKey === "the computer's own older key") {
                    await recordInstalledMachineKey({ activeServerDir: configuration.activeServerDir, accountId, machineId, key: machineKey });
                } else {
                    await db.machine.update({ where: { id: machineId }, data: { dataEncryptionKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                        suite: "self", purpose: "machine", dataKey: machineKey, contentRoot: rotatedRoot, randomBytes })) } });
                }

                // A device holding the current recovery key approves this computer again.
                const approverToken = await createAccountTokenForTests(accountId, { kind: "account", authority: "present_user", signIn: "new" });
                const post = async (url: string, payload: object, token?: string) => {
                    const response = await app.inject({ method: "POST", url, payload, ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}) });
                    expect(response.statusCode, response.body).toBe(200);
                    return response;
                };
                const terminal = tweetnacl.box.keyPair();
                const publicKey = encodeBase64(terminal.publicKey);
                const claim = randomBytes(32);
                await post("/v1/auth/request", { publicKey, supportsV2: true, claimSecretHash: createHash("sha256").update(claim).digest("base64url") });
                await post("/v1/auth/response", { publicKey, responseKind: "rotatedContent", response: encodeBase64(sealTerminalProvisioningV3Response({
                    terminalEphemeralPublicKey: terminal.publicKey, pairingSecret: new Uint8Array(randomBytes(32)), createdAtMs: 1, expiresAtMs: 100, randomBytes,
                }, { type: "rotatedContent", contentRoot: rotatedRoot, recoveryLocator })) }, approverToken);
                const { token } = (await post("/v1/auth/request/claim", { publicKey, claimSecret: claim.toString("base64url") })).json<{ token: string }>();
                const paired = await prepareTerminalEnrollmentCredential({ token, runtimeOrigin: serverUrl, httpHomeIdentityId: homeId,
                    opened: { type: "rotatedContent", authenticated: true, contentRoot: rotatedRoot, recoveryLocator } });
                expect(await registerMachineWithAuthenticatedHomeRuntime({ credentials: await paired.persist(), runtimeOrigin: serverUrl, approvedPairing: true }))
                    .toEqual({ machineId });

                /** One daemon start, then its own read of the Machine, which every publication and answer needs. */
                const startDaemonAndReadMachine = async () => {
                    const credentials = await readStoredCredentialsForServerId(configuration.activeServerId);
                    if (!credentials) throw new Error("Expected the saved sign-in");
                    const api = await ApiClient.create(credentials);
                    requests.length = 0;
                    const machine = await api.getOrCreateMachine({ machineId, metadata: initialMachineMetadata, publishInstallationKeySelfBinding: true });
                    const keyRequests = requests.filter(request => /content-(key|root)|recovery\/history/.test(request)).length;
                    const client = await api.machineSyncClient(machine, undefined, { resolveCurrentServerIdentityId: () => homeId });
                    try {
                        await client.confirmOwnContentRoot();
                        const row = await api.getMachine(machineId).catch((error: Error) => error);
                        if (row instanceof Error || !row) return { host: row?.message, keyRequests };
                        return { host: row.metadata?.host, keyRequests,
                            replacedKey: row.encryptionMode !== "plain" && !Buffer.from(row.encryptionKey).equals(Buffer.from(machineKey)) };
                    } finally {
                        await client.shutdown();
                    }
                };
                // The first start opens it, without a restart; a later start has nothing to move and asks for nothing more.
                // Remote calls need a key this computer made for the current Account key.
                const opened = { host: initialMachineMetadata.host, replacedKey: true };
                expect.soft(await startDaemonAndReadMachine()).toMatchObject(opened);
                expect.soft(await startDaemonAndReadMachine()).toEqual({ ...opened, keyRequests: 0 });
            });
        }, { authentication: "real" });
    });

    it("starts a Session that names no computer in the current format after recovery rotation", async () => {
        const seed = ++accountSeed;
        const dataKey = new Uint8Array(randomBytes(32));
        await withAuthenticatedTestApp(sessionRoutes, async app => {
            const account = await createRotatedE2eeAccount({ seed });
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
            const installation = installationKeyPairFixture();
            const machineId = randomUUID();
            const installationId = `${name}-installation`;
            await db.machine.create({ data: { id: machineId, accountId: account.accountId, metadata: "{}", installationId,
                installationPublicKey: Buffer.from(installation.ed25519PublicKey), installationMlDsa65PublicKey: Buffer.from(installation.publicKey), ...row } });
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
        const installation = installationKeyPairFixture();
        const unreadyMachineId = randomUUID();
        await db.machine.create({ data: { id: unreadyMachineId, accountId: account.accountId, metadata: "{}",
            installationId: "unready-installation", installationPublicKey: Buffer.from(installation.ed25519PublicKey), installationMlDsa65PublicKey: Buffer.from(installation.publicKey) } });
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
