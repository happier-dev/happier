import { machineRegistrationKeys } from "../../testkit/machineRegistrationKeys.testkit";
import { signMachineInstallationProof } from "@happier-dev/protocol/machines/identity/installationProof";
import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from "node:crypto";
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { projectExternalActionMachineRuntimeDemandV1 } from "@happier-dev/protocol/actions/actionSpecs";
import { bindExternalActionExecutionAuthorizationHttpPathV1 } from "@happier-dev/protocol/actions/externalActionApi";
import { sealExternalActionRequestV2 } from "@happier-dev/protocol/actions/externalActionEncryption";
import { computeContentPublicKeyFingerprint, decodeBase64, encodeBase64, MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, sealSessionOwnerMetadataEnvelopeV1 } from "@happier-dev/protocol";
import { encodeBase64 as encodeProtocolBase64 } from "@happier-dev/protocol/crypto/base64";
import { MachineAccessRecipientCensusResponseV1Schema, MachineRecipientKeyEnvelopeCommitResponseV1Schema } from "@happier-dev/protocol/machines/machineAccessV1";
import { updateMachineOwnerShareStatementV1 } from "@happier-dev/protocol/machines/machineOwnerShareStatementV1";
import { prepareMachineDataKeyEnvelopesV1 } from "@happier-dev/protocol/machines/prepareMachineDataKeyEnvelopesV1";
import { admitAccountWritePolicy } from "@happier-dev/protocol/crypto/accountScopedCipher";
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from "@happier-dev/protocol/crypto/keyDerivation";
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from "@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1";
import { openSessionDataKeyBundle, sealSessionDataKeyBundleV0 } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import { ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_TOKEN_UTF8_BYTES } from "@happier-dev/protocol/auth/accountDirectory";
import { openHomeEnrollmentTokenOther } from "@happier-dev/protocol/crypto/homeEnrollmentTokenOther";
import {
    computeHomeQrBindingProofV2,
    deriveHomeQrRendezvousSecretV2,
    deriveHomeQrRendezvousVerifierV2,
    sealHomeQrProvisioningResponseV2,
} from "@happier-dev/protocol/crypto/qrProvisioningV2";
import { createXWingDraft11Recipient, loadXWingDraft11 } from "@happier-dev/protocol/crypto/xWingDraft11";
import { sealSessionDataKeyEnvelopeItemV1 } from "@happier-dev/protocol/sessions/encryption/prepareSessionDataKeyEnvelopeItemV1";
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from "@happier-dev/protocol/plans/happierCloudPlansCatalog";
import { readNextTeamSeatChargeV1, TeamSeatsV1Schema } from "@happier-dev/protocol/teams";
import { homeDomainActionTransportV1 } from "@happier-dev/protocol/actions/homeDomainActionFamily";
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from "@happier-dev/protocol/connect/legacyConnectedServiceCompatibility";
import { sealQualifiedConnectedAccountContentEnvelope } from "@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope";
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusResponseV1Schema } from "@happier-dev/protocol/crypto/privateLabelRecipientCensusV1";
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceEntitledPageV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from "@happier-dev/protocol/teams/credentials/resourceV1";
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1 } from "@happier-dev/protocol/sessions/messages/sessionInputAdmission";
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT } from "@happier-dev/protocol/sessions/runtime/activity/transport";
import { SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, SessionHumanPresenceSnapshotV1Schema, SessionHumanPresenceVisibleReplaceResultV1Schema } from "@happier-dev/protocol/sessions";
import { io as connect } from "socket.io-client";
import tweetnacl from "tweetnacl";
import { expect, it, onTestFinished, vi } from "vitest";

import { registerPrivateLabelRecipientCensusRoute } from "@/app/api/routes/account/registerPrivateLabelRecipientCensusRoute";
import { sealE2eePrivateLabelForCensus } from "@/testkit/privateLabelFixture";
import { ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/refreshCredential";
import { authRoutes } from "@/app/api/routes/auth/authRoutes";
import { registerExternalActionRoutes } from "@/app/api/routes/actions/registerExternalActionRoutes";
import { connectRoutes } from "@/app/api/routes/connect/connectRoutes";
import { signExternalOAuthFinalize } from "@/app/api/routes/connect/testkit/externalOAuthFinalizeProof";
import { homeGovernanceRoutes } from "@/app/api/routes/home/homeGovernanceRoutes";
import { startOidcStubServer } from "@/app/api/testkit/oidcStub";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { machinesRoutes } from "@/app/api/routes/machines/machinesRoutes";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { createPolarSimulator, productId, signingKey } from "@/app/billing/teamPlanPolar.testkit";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { accessKeysRoutes } from "@/app/api/routes/accessKeys/accessKeysRoutes";
import { sessionPendingRoutes } from "@/app/api/routes/session/pendingRoutes";
import { sessionRoutes } from "@/app/api/routes/session/sessionRoutes";
import { startSocket } from "@/app/api/socket";
import { currentAccountStoredContentCompatibilityHeaders, currentAccountStoredContentCompatibilitySocketAuth } from "@/app/api/testkit/accountStoredContentCompatibility";
import { registerTeamMemberRoutes } from "@/app/teams/memberships/registerTeamMemberRoutes";
import { registerTeamRoutes } from "@/app/teams/registerTeamRoutes";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { decrypt, encrypt } from "../../../../cli/src/api/encryption";
import { db } from "@/storage/db";
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from "@/testkit/accountEncryption";
import { createAccountTokenForTests, createLightSqliteHarness } from "@/testkit/lightSqliteHarness";

vi.mock("@/app/net/outboundIdentityFetch", () => import("@/testkit/outboundFetchViaGlobalFetch"));

const homeOrigin = "https://home.example.test";
const companyOrigin = "https://company.example.test";

function companyPerson(name: string) {
    const recoverySecret = tweetnacl.randomBytes(32);
    const signingKeyPair = tweetnacl.sign.keyPair.fromSeed(recoverySecret);
    return {
        name, enabled: true, recoverySecret, signingKeyPair,
        binding: createSignedAccountContentBinding(tweetnacl.box.keyPair().publicKey, signingKeyPair),
    };
}

it.each(["free", "paid"] as const)("company sign-in through Team departure and return on a %s Home", async (plan) => {
    const polar = plan === "paid" ? createPolarSimulator() : null;
    const env = {
        HAPPIER_CANONICAL_SERVER_URL: homeOrigin,
        HAPPIER_PUBLIC_SERVER_URL: homeOrigin,
        HAPPIER_WEBAPP_URL: "https://app.example.test",
        HAPPIER_FEATURE_AUTH_PAIRING__DESKTOP_QR_MOBILE_SCAN_ENABLED: "1",
        HAPPIER_FEATURE_TEAMS__ENABLED: "1",
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: "1",
        HAPPIER_FEATURE_PROVIDERS__ENABLED: "1",
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
        HAPPIER_FEATURE_PLANS__ENABLED: "1",
        HAPPIER_PLANS__CONFIG: polar ? JSON.stringify({
            ...HAPPIER_CLOUD_PLANS_CONFIG_V1,
            teams: { ...HAPPIER_CLOUD_PLANS_CONFIG_V1.teams, polarProductId: productId },
        }) : "cloud",
        ...(polar ? {
            POLAR_ACCESS_TOKEN: "polar_oat_team_journey",
            POLAR_WEBHOOK_SECRET: `whsec_${signingKey.toString("base64")}`,
        } : {}),
    };
    const harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-company-journey-", initAuth: true, initEncrypt: true, initFiles: true, env,
    });
    let person = companyPerson("member");
    const issuer = await startOidcStubServer({
        publicOrigin: companyOrigin,
        authorizeClaims: () => person.enabled ? {
            sub: person.name, preferred_username: person.name, email: `${person.name}@company.example.test`, email_verified: true,
        } : null,
    });
    const app = createAuthenticatedTestApp({ authentication: "real" });
    let stopSocket: (() => Promise<void>) | undefined;
    const sockets: ReturnType<typeof connect>[] = [];
    async function openSocket(credential: object) {
        const socket = connect(origin, {
            path: "/v1/updates", transports: ["websocket"], autoConnect: false, reconnection: false,
            auth: { ...credential, ...currentAccountStoredContentCompatibilitySocketAuth },
        });
        sockets.push(socket);
        await new Promise<void>((resolve, reject) => {
            socket.once("connect", resolve);
            socket.once("connect_error", reject);
            socket.connect();
        });
        return socket;
    }
    onTestFinished(async () => {
        for (const socket of sockets) socket.disconnect();
        vi.unstubAllGlobals();
        try { await Promise.all([app.close(), stopSocket?.()]); }
        finally { try { await issuer.close(); } finally { await harness.close(); } }
    });
    const network = globalThis.fetch;
    const externalFetch: typeof fetch = async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === companyOrigin) return network(new URL(url.pathname + url.search, issuer.issuer), init);
        if (polar && url.hostname === "api.polar.sh") return polar.fetchImpl(input, init);
        throw new Error(`Unexpected outbound origin ${url.origin}`);
    };
    vi.stubGlobal("fetch", externalFetch);
    connectRoutes(app);
    registerExternalActionRoutes(app);
    registerPrivateLabelRecipientCensusRoute(app);
    homeGovernanceRoutes(app);
    authRoutes(app, { isEmailDeliveryReady: () => false });
    registerTeamRoutes(app);
    sessionRoutes(app);
    sessionPendingRoutes(app);
    accessKeysRoutes(app);
    machinesRoutes(app);
    registerTeamMemberRoutes(app);
    billingRoutes(app, { env, fetchImpl: externalFetch });
    registerAccountPlanRoute(app);
    stopSocket = startSocket(app);
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });

    const send = (method: "GET" | "POST" | "PATCH" | "PUT", url: string, token?: string, payload?: object) =>
        app.inject({ method, url, headers: token ? { authorization: `Bearer ${token}`, ...currentAccountStoredContentCompatibilityHeaders } : {}, payload });
    type Reply = Awaited<ReturnType<typeof send>>;
    const ok = (response: Reply, step: string) => {
        expect(response.statusCode, `${step}: HTTP ${response.statusCode >= 400 ? [response.json().error, response.json().reason, response.json().code].filter(Boolean).join(" / ") : ""}`).toBe(200);
        return response.json();
    };
    const ownerIdentity = companyPerson("owner");
    const { id: ownerId } = await db.account.create({
        data: { ...ownerIdentity.binding, homeRole: "owner", encryptionMode: "e2ee" },
        select: { id: true },
    });
    async function pairComputer(accountId: string, identity: ReturnType<typeof companyPerson>) {
        const machineToken = await createAccountTokenForTests(accountId, { kind: "account", authority: "present_user", signIn: "new" });
        const machineId = randomUUID();
        const installationId = randomUUID();
        const installation = installationKeyPairFixture();
        const machineKey = tweetnacl.randomBytes(32);
        const installationXWing = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
        const installationXWingPublicKey = encodeProtocolBase64(installationXWing.publicKey, "base64url");
        const contentPublicKeyFingerprint = computeContentPublicKeyFingerprint(identity.binding.contentPublicKey);
        const registeredMachine = ok(await send("POST", "/v1/machines", machineToken, {
            id: machineId, installationId, contentPublicKeyFingerprint,
            contentPublicKey: encodeBase64(identity.binding.contentPublicKey),
            contentPublicKeySig: encodeBase64(identity.binding.contentPublicKeySig),
            ...machineRegistrationKeys(installation),
            installationXWingPublicKey,
            installationProof: signMachineInstallationProof({
                payload: { version: 1, ...machineRegistrationKeys(installation), accountId, machineId, installationId, contentPublicKeyFingerprint, installationXWingPublicKey },
                privateKey: installation.secretKey,
            }),
            metadata: encodeBase64(new Uint8Array(encrypt(machineKey, "dataKey", {
                host: "company-computer", platform: "linux", happyCliVersion: "0.3.0", homeDir: "/home/test", happyHomeDir: "/home/test/.happier",
            }))),
            daemonState: encodeBase64(new Uint8Array(encrypt(machineKey, "dataKey", { status: "running", pid: 1000, httpPort: 4000 }))),
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                suite: "legacy", purpose: "machine", dataKey: machineKey,
                recipientPublicKey: identity.binding.contentPublicKey, randomBytes: tweetnacl.randomBytes,
            })),
        }), "pair computer").machine as { id: string };
        const daemonSocket = await openSocket({
            token: machineToken, clientType: "machine-scoped", machineId: registeredMachine.id, installationId,
            installationProof: signMachineInstallationProof({
                payload: { version: 1, accountId, machineId: registeredMachine.id, installationId },
                privateKey: installation.secretKey,
            }),
            runtimeId: "company-computer", startupSource: "manual", serviceManaged: false,
        });
        return { machineToken, registeredMachine, daemonSocket, machineKey, installationId };
    }
    const { registeredMachine, daemonSocket, machineKey, installationId } = await pairComputer(ownerId, ownerIdentity);
    expect(await daemonSocket.timeout(10_000).emitWithAck(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, {
        machineId: registeredMachine.id,
        capabilities: {
            providerBrokerIngress: { protocolVersions: [1, 2, 3, 4] },
            requesterExecutionIsolation: { protocolVersions: [1] },
            externalActionExecutionAuthorization: { protocolVersions: [1] },
        },
    }), "computer publishes its credential broker capability").toMatchObject({ result: "success" });
    await enrollE2eeFixtureAccount(ownerId, ownerIdentity.recoverySecret);
    const ownerToken = await auth.createToken(ownerId, undefined, {
        kind: "account", authority: "present_user", signIn: "new",
        authenticationEvidence: [{ kind: "home_method", methodId: "key_challenge" }],
    });
    const owner = {
        id: ownerId, homeId: await getOrCreateServerIdentityId(),
        contentRoot: deriveAccountContentRootV2(ownerIdentity.recoverySecret),
    };
    await db.homeGovernancePolicy.create({ data: { id: "home", teamProviderPolicy: {
        v: 1, allowedTeamProviderKinds: ["oidc"], teamJitAllowed: true, approvedGitHubEnterpriseOrigins: [],
    } } });
    const team = ok(await send("POST", "/v1/teams/create", ownerToken, {
        v: 1, initialOwnerAccountId: owner.id, name: "Company journey", requestKey: randomUUID(),
    }), "create Team");
    expect(team.viewerRole).toBe("owner");
    const teamId = team.id;
    const teamPost = async (path: string, payload: object = {}) =>
        ok(await send("POST", path, ownerToken, { v: 1, teamId, ...payload }), path);
    const members = async () => (await teamPost("/v1/teams/members/list", { filter: "all" })).items as
        { id: string; accountId: string; role: string; status: string; historyAccess: string }[];
    const entry = async (token?: string) =>
        ok(await send("POST", "/v1/auth/entry", token, { v: 1, scope: { kind: "team", teamId } }), "Team sign-in screen");

    const provider = ok(await send("POST", "/v1/identity/providers/create", ownerToken, {
        owner: { kind: "team", teamId }, displayName: "Company sign-in", clientSecret: "company-fixture",
        config: {
            v: 1, kind: "oidc", issuer: companyOrigin, clientId: "oidc_client", clientAuthenticationMethod: "client_secret_post",
            scopes: "openid email profile", httpTimeoutSeconds: 30,
            claims: { login: "preferred_username", email: "email", groups: "groups" },
            allow: { usersAllowlist: [], emailDomains: [], groupsAny: [], groupsAll: [] },
            fetchUserInfo: false, storeRefreshToken: false, ui: { buttonColor: null, iconHint: null },
        },
    }), "create managed OIDC provider");
    const { connection } = await teamPost("/v1/teams/identity/connections/create", {
        providerInstanceId: provider.id, externalReference: { v: 1, kind: "oidc" },
        settings: { v: 1, kind: "oidc", allowedUsers: [], allowedEmailDomains: [], groupsAny: [], groupsAll: [] },
    });
    const enabled = await teamPost("/v1/teams/identity/connections/enable", { connectionId: connection.id, expectedRevision: connection.revision });
    expect(enabled.connection).toMatchObject({ enabled: true, state: "connected" });
    await teamPost("/v1/teams/policy/set", {
        admissionMode: "jit", defaultSessionHistoryAccess: "from_membership",
        previousAuthenticationPolicy: null,
        authenticationPolicy: {
            v: 1, mode: "restricted", accepted: [
                { kind: "home_method", methodId: "key_challenge" },
                { kind: "team_connection", connectionId: enabled.connection.id },
            ],
        },
    });

    async function companyOAuthReturn(path: string, query: URLSearchParams, token?: string) {
        const start = ok(await send("GET", `${path}/params?${query}`, token), "start Team OAuth");
        const redirect = await externalFetch(start.url, { redirect: "manual" });
        expect(redirect.status, "issuer redirects to Home").toBe(302);
        const callback = new URL(redirect.headers.get("location")!);
        const home = await send("GET", callback.pathname + callback.search);
        expect(home.statusCode, "Home redirects to App").toBe(302);
        return new URL(String(home.headers.location)).searchParams;
    }

    async function signIn(subject: ReturnType<typeof companyPerson>) {
        person = subject;
        const page = await entry();
        const action = page.actions?.find((candidate: { origin?: string }) => candidate.origin === "team");
        expect(action?.methodId, "Team page offers the connected issuer").toBe(provider.id);
        const query = new URLSearchParams({
            purpose: "team_admission", origin: action.origin, teamId, connectionId: enabled.connection.id,
            publicKey: encodeBase64(subject.signingKeyPair.publicKey),
        });
        const path = `/v1/auth/external/${action.methodId}`;
        const result = await companyOAuthReturn(path, query);
        const pending = result.get("pending");
        if (!pending) return { error: result.get("error"), response: null };
        const proof = await signExternalOAuthFinalize({ providerId: action.methodId, pending, signingKeyPair: subject.signingKeyPair, username: subject.name });
        const response = await send("POST", `${path}/finalize`, undefined, {
            pending, ...proof, username: subject.name, contentPublicKey: encodeBase64(subject.binding.contentPublicKey),
            contentPublicKeySig: encodeBase64(subject.binding.contentPublicKeySig),
        });
        return { error: response.statusCode >= 400 ? response.json().error : null, response };
    }
    async function signInAccount(subject: ReturnType<typeof companyPerson>) {
        const attempt = await signIn(subject);
        if (!attempt.response) throw new Error(`Sign-in ended at callback: ${attempt.error}`);
        const { token } = ok(attempt.response, "finalize company sign-in");
        const identity = await auth.verifyToken(token);
        if (!identity) throw new Error("Finalize did not issue a Home token");
        return { token: token as string, accountId: identity.userId };
    }

    const readSeats = async () => TeamSeatsV1Schema.parse(await teamPost("/v1/teams/billing/seats"));
    if (polar) {
        const checkout = ok(await send("POST", `/v1/teams/${teamId}/billing/checkout`, ownerToken, {
            receiptEmail: "owner@company.example.test",
        }), "start Owner checkout");
        polar.pay(checkout.checkoutId);
        const receipt = ok(await send("POST", "/v1/billing/refresh", ownerToken, { teamId, checkoutId: checkout.checkoutId }), "settle Owner checkout");
        expect(receipt.checkoutReceipt.status).toBe("settled");
        expect(await readSeats()).toMatchObject({ activeMemberCount: 1, paidSeats: 1, autoApproveSeats: false });
    }
    const subject = companyPerson("employee");
    const employee = await signInAccount(subject);
    async function approveSeat(applicant: Awaited<ReturnType<typeof signInAccount>>) {
        expect(await entry(applicant.token)).toMatchObject({ state: "unavailable", reason: "seat_pending" });
        expect((await members()).find(row => row.accountId === applicant.accountId)?.role).not.toBe("member");
        const seats = await readSeats();
        const request = seats.pendingRequests.find(row => row.accountId === applicant.accountId);
        if (!request) throw new Error("Owner cannot see the sign-in's seat request");
        const { renewsPlan, purchaseShown } = readNextTeamSeatChargeV1(seats);
        let awaitingProvider = false;
        if (purchaseShown && polar) polar.interleaveNextUnitChange(async () => {
            awaitingProvider = (await entry(applicant.token)).reason === "seat_pending";
            expect((await members()).find(row => row.accountId === applicant.accountId)?.status).not.toBe("active");
        });
        const approved = await teamPost("/v1/teams/seats/requests/decide", {
            requestId: request.id, decision: "approve", renewalShown: renewsPlan, purchaseShown,
        });
        expect(approved.status).toBe("confirmed");
        if (purchaseShown) expect(awaitingProvider, "Member waits until Polar confirms the paid increase").toBe(true);
    }
    if (polar) {
        await approveSeat(employee);
        expect(await readSeats()).toMatchObject({ activeMemberCount: 2, paidSeats: 2 });
    }
    expect(await entry(employee.token)).toMatchObject({ actions: [{ kind: "continue" }] });
    const member = (await members()).find(row => row.accountId === employee.accountId);
    expect(member).toMatchObject({ role: "member", status: "active", historyAccess: "from_membership" });
    if (!member) throw new Error("Missing employee membership");

    const ownComputer = await pairComputer(employee.accountId, subject);
    // The member's sign-in key is enrolled by the same proof owner as app enrollment.
    await enrollE2eeFixtureAccount(employee.accountId, subject.recoverySecret);
    async function createSession(accountId: string, token: string, recoverySecret: Uint8Array, dataKey: Uint8Array,
        credential?: { id: string; revision: number },
    ) {
        const contentRoot = deriveAccountContentRootV2(recoverySecret);
        const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: accountId } });
        const created = ok(await send("POST", "/v1/sessions", token, {
            tag: randomUUID(), encryptionMode: "e2ee", metadataLayoutVersion: 1,
            ...(credential ? { teamCredentialBindings: [{
                v: 1, slot: { kind: "provider_model" }, teamId, resourceId: credential.id,
                expectedResourceRevision: credential.revision, deliveryMode: "brokered",
            }] } : {}),
            sharedMetadata: { ciphertext: encodeBase64(await sealSessionDataKeyBundleV0({
                v: 1, summary: { text: "Company notes", updatedAt: 0 },
            }, dataKey)) },
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
                material: { type: "legacy", secret: recoverySecret, contentRoot },
                ownerMetadata: { v: 1 }, randomBytes: tweetnacl.randomBytes,
            }),
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                suite: "self", purpose: "session", dataKey, contentRoot, randomBytes: tweetnacl.randomBytes,
            })),
        }), "create encrypted Session");
        return created.session.id as string;
    }
    const machineAccessPath = `/v1/machines/${registeredMachine.id}/access`;
    const machinePrincipal = { kind: "team", teamId } as const;
    const machineGrant = ok(await send("PUT", machineAccessPath, ownerToken, {
        principal: machinePrincipal, level: "view", accessClass: "restricted",
    }), "share computer with Everyone in the Team");
    expect(machineGrant.kind, "Team computer grant").toBe("saved");
    const readMachine = async (token: string) => ok(await send("GET", machineAccessPath + "?includeAccessClass=1", token), "read computer access");
    const machinePath = `/v1/machines/${registeredMachine.id}`;
    const machineEnvelopePath = machinePath + "/data-key-envelopes";
    const readMachineCensus = async (cursor: string | null = null) => MachineAccessRecipientCensusResponseV1Schema.parse(
        ok(await send("GET", cursor ? machineEnvelopePath + "?" + new URLSearchParams({ cursor }) : machineEnvelopePath, ownerToken), "read the current computer census"),
    );
    const decodeMachine = (key: Uint8Array, content: string): unknown => decrypt(key, "dataKey", decodeBase64(content));
    expect(await updateMachineOwnerShareStatementV1({
        identity: { homeId: owner.homeId, accountId: owner.id, machineId: registeredMachine.id, installationId },
        contentRoot: owner.contentRoot, change: { principal: machinePrincipal, role: "use" }, randomBytes: tweetnacl.randomBytes,
        port: {
            read: async () => {
                const { content } = await readMachineCensus();
                const metadata = decodeMachine(machineKey, content.metadata);
                if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return { status: "locked" };
                return { status: "ready", metadata: { ...metadata }, metadataVersion: content.metadataVersion };
            },
            compareAndSwap: async ({ metadata, expectedMetadataVersion }) => {
                const basis = await readMachineCensus();
                const updated = await daemonSocket.timeout(10_000).emitWithAck("machine-update-metadata", {
                    machineId: registeredMachine.id, expectedVersion: expectedMetadataVersion,
                    expectedDataEncryptionKey: basis.callerDataEncryptionKey,
                    metadata: encodeBase64(new Uint8Array(encrypt(machineKey, "dataKey", metadata))),
                });
                expect(updated, "owner publishes the Team share statement").toMatchObject({ result: "success" });
                return { status: "applied", metadata, metadataVersion: updated.version };
            },
        },
    })).toBe("applied");
    expect(await prepareMachineDataKeyEnvelopesV1({
        machineId: registeredMachine.id, homeId: owner.homeId,
        shareOwner: { accountId: owner.id, contentRoot: owner.contentRoot },
        isScopeCurrent: () => true, randomBytes: tweetnacl.randomBytes,
        resolveTransferableDataKey: async () => machineKey,
        decodeStoredContent: async (key, content) => decodeMachine(key, content),
        transport: {
            fetchPage: readMachineCensus,
            patchPage: async ({ machineId: _machineId, ...body }) => MachineRecipientKeyEnvelopeCommitResponseV1Schema.parse(
                ok(await send("PATCH", machineEnvelopePath, ownerToken, body), "publish fresh computer envelopes"),
            ),
        },
    }), "keys are published from the owner's computer census").toMatchObject({ kind: "prepared" });
    expect(await readMachine(employee.token), "company Member has ready Restricted computer access").toMatchObject({
        access: { role: "use", accessState: "ready", effectiveAccessClass: "restricted", sessionStart: "scoped" },
    });
    const sharedMachine = ok(await send("GET", machinePath, employee.token), "company Member reads the computer").machine;
    const openedMachineKey = openEncryptedDataKeyEnvelopeV1({
        purpose: "machine", envelope: decodeBase64(sharedMachine.dataEncryptionKey),
        recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(subject.recoverySecret))),
        kem: await loadXWingDraft11(),
    });
    if (!openedMachineKey) throw new Error("Member could not open the computer key");
    expect(decodeMachine(openedMachineKey, sharedMachine.metadata)).toMatchObject({ host: "company-computer" });

    const credentialId = randomUUID();
    const ref = { service: { pluginId: "happier.agent.muse", localId: "muse-account" }, accountId: randomUUID() };
    const metadata = { displayName: "Synthetic company credential", providerIdentity: { accountId: ref.accountId } };
    const { accountScopedWriteV2At } = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
    ok(await send("POST", "/v4/connect/qualified/credential", ownerToken, {
        ref, authenticationModeId: "api-key", metadata, expectedCredentialRevision: null,
        content: sealQualifiedConnectedAccountContentEnvelope({
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: accountScopedWriteV2At?.getTime() ?? null }),
            kind: "credential", accountMode: "e2ee", material: { type: "legacy", secret: ownerIdentity.recoverySecret, contentRoot: owner.contentRoot },
            payload: projectQualifiedConnectedAccountCredentialPlaintextV1({
                ref, authenticationModeId: "api-key", metadata, now: Date.now(),
                payload: { v: 1, values: { credentialMode: "manual", inferenceKey: "synthetic-company-credential" } },
            }), randomBytes: tweetnacl.randomBytes,
        }),
    }), "import disposable credential");
    const credentialSources = ok(await send("POST", homeDomainActionTransportV1("teams.credentials.sources.list").path, ownerToken, {
        teamId,
    }), "list the owner's credential sources");
    const candidate = credentialSources.candidates.find((row: { source: { kind: string; target?: { account: { accountId: string } } } }) =>
        row.source.kind === "connected_account" && row.source.target?.account.accountId === ref.accountId);
    if (!candidate) throw new Error("Missing imported custodian credential source");
    const census = PrivateLabelRecipientCensusResponseV1Schema.parse(ok(await send("POST", PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, ownerToken, {
        owner: { kind: "team", teamId },
    }), "read Team label recipients"));
    const displayName = await sealE2eePrivateLabelForCensus(census.recipients, teamCredentialDisplayNamePrivateLabelBindingV1(credentialId), "Company credential");
    const sharedCredential = ok(await send("POST", homeDomainActionTransportV1("teams.credentials.create").path, ownerToken, {
        teamId, resourceId: credentialId, displayName, source: candidate.source,
        deliveryPolicy: { preferredAllowedModes: ["brokered"] }, sessionUsePolicy: "personal_allowed",
        brokerPlacement: { kind: "machine", machineId: registeredMachine.id }, requestPolicy: null,
        allMembersAllowedRoutes: ["brokered"], groupGrants: [], memberGrants: [], usageLimits: [],
    }), "share credential with Everyone in the Team");
    const readCredential = (token: string) => send("POST", homeDomainActionTransportV1("teams.credentials.entitled.list").path, token, {
        teamId, resourceId: sharedCredential.id, executionMachineId: registeredMachine.id,
    });
    const readEntitledCredential = async (token: string) =>
        TeamCredentialResourceEntitledPageV1Schema.parse(ok(await readCredential(token), "read the shared Team credential")).resources;
    const [entitlement] = await readEntitledCredential(employee.token);
    expect(entitlement, "company Member is entitled to use the shared credential").toMatchObject({
        id: sharedCredential.id, mayBroker: true,
    });
    if (!entitlement) throw new Error("Missing member credential entitlement");

    async function authorizeMemberStart(token: string) {
        const { tokenEpoch } = await db.account.findUniqueOrThrow({ where: { id: employee.accountId } });
        const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
        const envelope = sealExternalActionRequestV2({
            writePolicy: "invocation",
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
            material: { type: "dataKey", machineKey: tweetnacl.randomBytes(32) },
            randomBytes: tweetnacl.randomBytes,
            binding: {
                serverIdentityId: owner.homeId, accountId: employee.accountId, authentication: { kind: "account", tokenEpoch },
                actionId, requestId: randomUUID(), target: { kind: "machine", machineId: registeredMachine.id },
            },
            input: {
                directory: { kind: "path", path: "/workspace" },
                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
            },
        });
        return send("POST", bindExternalActionExecutionAuthorizationHttpPathV1(actionId), token, {
            v: 1, machineId: registeredMachine.id, envelope, restrictedSpawnBeforeActionSelection: [],
        });
    }
    expect(ok(await authorizeMemberStart(employee.token), "Home admits a Restricted start on the shared computer").binding)
        .toMatchObject({ accountId: employee.accountId, custodianAccountId: owner.id, restrictedSessionSpawnCodec: true });

    const sessionDataKey = tweetnacl.randomBytes(32);
    async function shareOwnerSession(sessionDataKey: Uint8Array) {
        const sessionId = await createSession(owner.id, ownerToken, ownerIdentity.recoverySecret, sessionDataKey);
        const grants = ok(await send("POST", "/v2/sessions/access-grants/set", ownerToken, {
            sessionId, subject: { kind: "team", teamId }, accessLevel: "edit", canApprovePermissions: false,
        }), "share encrypted Session with Team");
        expect(grants.changed).toBe(true);
        const envelopePath = `/v2/sessions/${sessionId}/data-key/envelopes`;
        const recipient = (await send("GET", envelopePath, ownerToken)).json().items?.find(
            (row: { recipientAccountId: string }) => row.recipientAccountId === employee.accountId,
        );
        const sealed = await sealSessionDataKeyEnvelopeItemV1({
            item: recipient, actor: null, homeId: owner.homeId, sessionDataKey, randomBytes: tweetnacl.randomBytes,
        });
        if (sealed.kind !== "prepared") throw new Error(`Session recipient preparation: ${sealed.kind}`);
        expect(ok(await send("PATCH", envelopePath, ownerToken, { entries: [sealed.entry] }), "publish Session envelope").appliedCount).toBe(1);
        return { sessionId, envelopePath };
    }
    const { sessionId, envelopePath } = await shareOwnerSession(sessionDataKey);
    const detailPath = `/v2/sessions/${sessionId}?accessProjectionVersion=1`;
    const readSharedSession = (token: string) => send("GET", detailPath, token);
    const shared = ok(await readSharedSession(employee.token), "company member reads encrypted Session").session;
    const openedKey = openEncryptedDataKeyEnvelopeV1({
        purpose: "session", envelope: decodeBase64(shared.dataEncryptionKey),
        recipient: await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(subject.recoverySecret))),
        kem: await loadXWingDraft11(),
    });
    if (!openedKey) throw new Error("Member could not open their Session key");
    const opened = await openSessionDataKeyBundle(decodeBase64(shared.metadata), openedKey);
    expect(opened.status === "authenticated" && (opened.value as { summary?: { text?: string } }).summary?.text).toBe("Company notes");

    const memberSocket = await openSocket({ token: employee.token });
    const ownerSocket = await openSocket({ token: ownerToken });
    let viewerAccountIds: string[] = [];
    ownerSocket.on(SESSION_HUMAN_PRESENCE_SNAPSHOT_EVENT, payload => {
        const snapshot = SessionHumanPresenceSnapshotV1Schema.parse(payload);
        if (snapshot.sessionId === sessionId) viewerAccountIds = snapshot.viewers.map(viewer => viewer.account.accountId);
    });
    const observeSharedSession = async (socket = memberSocket) => SessionHumanPresenceVisibleReplaceResultV1Schema.parse(
        await socket.timeout(10_000).emitWithAck(SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT, { v: 1, sessionIds: [sessionId] }),
    );
    expect(await observeSharedSession(ownerSocket)).toMatchObject({ ok: true, admittedSessionIds: [sessionId] });
    expect(await observeSharedSession(), "member can observe the shared Session on the live Home").toMatchObject({
        ok: true, admittedSessionIds: [sessionId],
    });

    await vi.waitFor(() => expect(viewerAccountIds, "owner sees the member on the live Session").toContain(employee.accountId));
    const memberSessionKey = tweetnacl.randomBytes(32);
    const memberSessionId = await createSession(employee.accountId, employee.token, subject.recoverySecret, memberSessionKey, {
        id: entitlement.id, revision: entitlement.resourceRevision,
    });
    const accessKey = (key: Uint8Array) =>
        encodeBase64(new Uint8Array(encrypt(key, "dataKey", { dataKey: encodeBase64(memberSessionKey) })));
    expect(ok(await send("POST", `/v1/access-keys/${memberSessionId}/${ownComputer.registeredMachine.id}`, employee.token, {
        data: accessKey(ownComputer.machineKey),
    }), "bind the independent publisher of the member's Session").success).toBe(true);
    expect(await ownComputer.daemonSocket.timeout(10_000).emitWithAck(MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1, {
        machineId: ownComputer.registeredMachine.id,
        capabilities: { sessionInputAdmission: { protocolVersions: [1, 2, 3] }, sessionMessageReply: { protocolVersions: [1] } },
    }), "member's computer publishes its pending input capability").toMatchObject({ result: "success" });
    const publisher = await openSocket({
        token: ownComputer.machineToken, clientType: "session-scoped", sessionId: memberSessionId, machineId: ownComputer.registeredMachine.id,
    });
    expect(await publisher.timeout(10_000).emitWithAck(SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, {
        sessionId: memberSessionId, mutationId: randomUUID(), snapshot: { state: "idle", activeCount: 0 },
    }), "member's Session publisher takes current authority").toMatchObject({ status: "applied" });
    const waitingId = randomUUID();
    const pendingPath = `/v2/sessions/${memberSessionId}/pending`;
    const waitingInput = buildProtectedSessionInputTextRecordV1({
        text: "Queued company input", admission: buildTrustedHostSessionInputAdmissionV1("ui"),
    });
    expect(ok(await send("POST", pendingPath, employee.token, {
        localId: waitingId, messageRole: "user", requestedAction: { v: 1, kind: "send_now" }, reply: { mode: "wait" },
        targetMachineId: ownComputer.registeredMachine.id,
        ciphertext: encodeBase64(new Uint8Array(encrypt(memberSessionKey, "dataKey", waitingInput))),
    }), "queue the member's message while the Team grant is active")).toMatchObject({ didWrite: true, pending: { localId: waitingId } });

    if (!polar) {
        const third = await signInAccount(companyPerson("third"));
        expect(await entry(third.token)).toMatchObject({ actions: [{ kind: "continue" }] });
        expect((await members()).filter(row => row.status === "active")).toHaveLength(3);
        const fourth = await signIn(companyPerson("fourth"));
        expect.soft({
            status: fourth.response?.statusCode, error: fourth.error, details: fourth.response?.json().details,
        }, "Free fourth applicant receives the Team capacity refusal").toEqual({
            status: 409, error: "team_seats_required", details: { current: 3, free: 3 },
        });
        expect((await members()).filter(row => row.status === "active")).toHaveLength(3);
    }

    subject.enabled = false;
    expect((await signIn(subject)).error, "issuer refuses a fresh attempt").toBe("access_denied");
    expect(await entry(employee.token)).toMatchObject({ actions: [{ kind: "continue" }] });
    expect.soft((await readMachine(employee.token)).kind, "issuer denial keeps existing computer access").not.toBe("refused");
    expect((await readSharedSession(employee.token)).statusCode, "issuer denial keeps existing Session access").toBe(200);
    expect.soft(await readEntitledCredential(employee.token), "issuer denial keeps the existing credential entitlement").toHaveLength(1);
    expect(await observeSharedSession(), "issuer denial keeps live Session access").toMatchObject({ ok: true, admittedSessionIds: [sessionId] });
    await teamPost("/v1/teams/members/remove", { membershipId: member.id });
    await vi.waitFor(() => expect(viewerAccountIds, "Home withdraws the existing live Session observer")
        .toEqual([ownerId]));
    expect(await observeSharedSession(), "existing App socket no longer sees the shared Session").toMatchObject({ ok: true, admittedSessionIds: [] });
    expect((await readSharedSession(employee.token)).statusCode, "Team removal ends Session access").toBe(404);
    expect.soft((await readMachine(employee.token)).kind, "Team removal ends computer access").toBe("refused");
    expect.soft((await send("GET", machinePath, employee.token)).statusCode, "Team removal ends the recipient's encrypted computer read").toBe(404);
    expect.soft((await readMachine(ownerToken)).kind, "the owner keeps the computer").not.toBe("refused");
    expect.soft(daemonSocket.connected, "Team removal preserves the owner's daemon").toBe(true);
    const refusedStart = await authorizeMemberStart(employee.token);
    expect(refusedStart.statusCode, "Home refuses fresh use of the shared computer").toBe(409);
    expect(refusedStart.json()).toMatchObject({ code: "target_unavailable" });
    const removedCredential = await readCredential(employee.token);
    if (removedCredential.statusCode === 200) {
        expect.soft(removedCredential.json().resources, "Team removal ends credential access").toEqual([]);
    } else {
        expect.soft(removedCredential.statusCode, "Team removal ends credential access").toBe(404);
    }
    expect(await publisher.timeout(10_000).emitWithAck("pending-materialize-next", {
        sid: memberSessionId, deliveryState: "provider", deliveryTiming: "after_foreground_ready", foregroundState: "ready",
    }), "publisher receives no input after Team withdrawal").toMatchObject({ ok: true, didMaterialize: false });
    expect(ok(await send("GET", pendingPath, employee.token), "read the waiting message after withdrawal").pending)
        .toEqual(expect.arrayContaining([expect.objectContaining({
            localId: waitingId, deliveryStatus: expect.objectContaining({ status: "blocked", reason: "team_access_removed" }),
        })]));
    const envelopes = ok(await send("GET", envelopePath + "?state=all", ownerToken), "refresh Session recipient envelopes");
    expect(envelopes.items.some((row: { recipientAccountId: string }) => row.recipientAccountId === employee.accountId)).toBe(false);
    expect((await members()).filter(row => row.status === "active")).toHaveLength(polar ? 1 : 2);
    expect((await signIn(subject)).error, "issuer still refuses after Team removal").toBe("access_denied");

    if (polar) {
        expect(await readSeats()).toMatchObject({ activeMemberCount: 1, paidSeats: 2, nextBillSeatCount: 1 });
        const replacement = await signInAccount(companyPerson("replacement"));
        await approveSeat(replacement);
        expect(await readSeats()).toMatchObject({ activeMemberCount: 2, paidSeats: 2 });
    }
    subject.enabled = true;
    const qrRecipient = await createXWingDraft11Recipient(tweetnacl.randomBytes(32));
    const qrSecret = tweetnacl.randomBytes(32);
    const qr = {
        direction: "requester_displays" as const,
        pairId: Buffer.from(tweetnacl.randomBytes(32)).toString("base64url"),
        homeServerIdentityId: owner.homeId,
        requesterPublicKey: qrRecipient.publicKey,
        qrSecret,
        issuedAtMs: Date.now(),
        expiresAtMs: Date.now() + 60_000,
    };
    const publicKey = encodeBase64(qrRecipient.publicKey);
    const pairing = { pairId: qr.pairId, homeServerIdentityId: owner.homeId, publicKey };
    expect(ok(await send("POST", "/v2/auth/account/request", undefined, { publicKey }), "request device approval"))
        .toMatchObject({ state: "requested" });
    ok(await send("POST", "/v1/auth/pairing/start", employee.token, {
        direction: qr.direction, pairId: qr.pairId, expiresAtMs: qr.expiresAtMs,
        secretHash: Buffer.from(deriveHomeQrRendezvousVerifierV2(qrSecret)).toString("base64url"),
    }), "start device approval from original browser");
    ok(await send("POST", "/v1/auth/pairing/request", undefined, {
        ...pairing, expiresAtMs: qr.expiresAtMs,
        secret: Buffer.from(deriveHomeQrRendezvousSecretV2(qrSecret)).toString("base64url"),
        bindingProof: computeHomeQrBindingProofV2(qr),
    }), "bind device approval to the new browser");
    const provisioning = sealHomeQrProvisioningResponseV2(qr, {
        type: "dataKey", key: tweetnacl.randomBytes(32), contentRoot: deriveAccountContentRootV2(subject.recoverySecret),
    }, tweetnacl.randomBytes);
    ok(await send("POST", "/v1/auth/account/response", employee.token, {
        ...pairing, responseKind: "dataKey", response: encodeBase64(provisioning),
    }), "approve new browser from original browser");
    const approved = ok(await send("POST", "/v2/auth/account/request", undefined, pairing), "retrieve approved device credential");
    expect(approved).toMatchObject({ state: "authorized", homeAccountId: employee.accountId });
    const pairedTokenBytes = await openHomeEnrollmentTokenOther({
        purpose: "qr-token", recipient: qrRecipient, envelope: decodeBase64(approved.tokenEncrypted),
        admission: { homeId: owner.homeId, accountId: approved.homeAccountId, admissionId: qr.pairId },
        maxPlaintextBytes: ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_TOKEN_UTF8_BYTES,
    });
    if (!pairedTokenBytes) throw new Error("Missing token for the approved browser");
    const pairedToken = new TextDecoder().decode(pairedTokenBytes);
    expect((await auth.verifyToken(pairedToken))?.authenticationEvidence).toBeUndefined();
    const renewable = ok(await send("POST", ACCOUNT_REFRESH_BOOTSTRAP_HTTP_PATH_V1, pairedToken, {}), "make the approved browser renewable");

    person = subject;
    const connectPath = `/v1/connect/external/${provider.id}`;
    const callback = await companyOAuthReturn(connectPath, new URLSearchParams({
        purpose: "team_admission", origin: "team", teamId, connectionId: enabled.connection.id,
    }), pairedToken);
    expect(callback.get("error")).toBeNull();
    expect(callback.get("status")).toBe("connected");
    const companySignIn = ok(await send("POST", `${connectPath}/finalize`, pairedToken, {
        pending: callback.get("pending"), username: callback.get("username"),
    }), "finish company sign-in on the approved browser");
    expect(typeof companySignIn.token, "company sign-in rotates the approved browser credential").toBe("string");
    const renewed = ok(await send("POST", ACCOUNT_REFRESH_CREDENTIAL_HTTP_PATH_V1, undefined, {
        refreshCredential: renewable.refreshCredential,
    }), "renew the approved browser after company sign-in");
    const returned = { token: renewed.token as string, accountId: (await auth.verifyToken(renewed.token))?.userId ?? "" };
    expect(returned.accountId).toBe(employee.accountId);
    if (polar) {
        await approveSeat(returned);
        expect(await readSeats()).toMatchObject({ activeMemberCount: 3, paidSeats: 3 });
    }
    expect(await entry(returned.token)).toMatchObject({ actions: [{ kind: "continue" }] });
    const newMembership = (await members()).find(row => row.accountId === returned.accountId && row.status === "active");
    expect(newMembership).toMatchObject({ role: "member", status: "active", historyAccess: "from_membership" });
    expect(newMembership?.id).not.toBe(member.id);
    expect((await readSharedSession(returned.token)).statusCode, "new lifetime cannot reopen old Session history").toBe(404);
    expect(ok(await send("GET", envelopePath, ownerToken), "recheck old Session recipients after return").items)
        .not.toEqual(expect.arrayContaining([expect.objectContaining({ recipientAccountId: returned.accountId })]));
    expect(await readMachine(returned.token), "new Member receives the current Everyone computer grant")
        .toMatchObject({ access: { role: "use", effectiveAccessClass: "restricted" } });
    const newSession = await shareOwnerSession(tweetnacl.randomBytes(32));
    const discoverCredential = (token: string) => send("POST", TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1, token, {
        teamIds: [teamId], executionMachineId: registeredMachine.id,
    });
    const readNewSession = (token: string) =>
        send("GET", `/v2/sessions/${newSession.sessionId}?accessProjectionVersion=1`, token);
    for (const [device, token] of [["new browser", returned.token], ["original browser", employee.token]]) {
        const discovery = await discoverCredential(token);
        const catalog = discovery.statusCode === 200 ? TeamCredentialResourceDiscoveryPageV1Schema.parse(discovery.json()) : null;
        expect.soft({
            status: discovery.statusCode,
            failures: catalog?.failures ?? discovery.json().error,
            resourceIds: catalog?.resources.map(resource => resource.id),
        }, `${device} discovers the Everyone credential on the shared computer`).toEqual({
            status: 200, failures: [], resourceIds: [sharedCredential.id],
        });
        const detail = await readNewSession(token);
        expect.soft({
            status: detail.statusCode,
            ...(detail.statusCode === 200
                ? { hasRecipientEnvelope: typeof detail.json().session?.dataEncryptionKey === "string" }
                : { error: detail.json().error }),
        }, `${device} opens a Session shared after return`).toEqual({ status: 200, hasRecipientEnvelope: true });
    }

    expect(await readMachine(pairedToken), "the pre-OAuth credential still sees the Account's computer grant")
        .toMatchObject({ access: { role: "use", effectiveAccessClass: "restricted" } });
    const pairedCatalog = ok(await discoverCredential(pairedToken), "discover with the approved device credential before OAuth");
    expect(TeamCredentialResourceDiscoveryPageV1Schema.parse(pairedCatalog)).toMatchObject({
        resources: [], failures: [{ teamId, error: "team_authentication_required" }],
    });
    const pairedSession = await readNewSession(pairedToken);
    expect(pairedSession.statusCode).toBe(403);
    expect(pairedSession.json()).toMatchObject({ error: "team_authentication_required", signInTeamId: teamId });
}, 180_000);
