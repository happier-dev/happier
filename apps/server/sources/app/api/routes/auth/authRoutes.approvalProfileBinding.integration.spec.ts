import { randomBytes, randomUUID } from "node:crypto";
import Fastify, { type InjectOptions } from "fastify";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { listActionSpecMcpToolBindings } from "@happier-dev/protocol/actions/actionSpecs";
import {
    APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1, executeApprovalProfileArtifactChangeV1,
    type ApprovalProfileArtifactStoreV1, type ApprovalProfileContentV1,
} from "@happier-dev/protocol/actions/approvalProfileArtifactV1";
import type { ReadableApprovalProfileV1 } from "@happier-dev/protocol/actions/approvalProfiles";
import { deriveArtifactStoredKindV1, encodeArtifactKindV1 } from "@happier-dev/protocol/artifacts/artifactKindV1";
import {
    ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
    AccountApiTokensCreateActionOutputV1Schema, AccountApiTokensListActionOutputV1Schema,
} from "@happier-dev/protocol/auth/accountApiTokens";
import { API_TOKEN_ENVIRONMENT_ACTION_IDS_V1, API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, materializeApiTokenApprovalProfileGrantV1, prepareApiTokenApprovalProfileUpdateV1, type ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { ACCOUNT_API_TOKENS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from "@happier-dev/protocol/changes";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { sealSessionDataKeyBundleV0 } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import { MCP_PROTOCOL_VERSION_2026_07_28 } from "@happier-dev/protocol/mcp/protocol2026V1";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";
import { sealAccountRecipientDataKey } from "@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1";
import { USAGE_PRICE_ACTION_IDS } from "@happier-dev/protocol/usage/usageActionIdsV1";

import type { Fastify as AppFastify } from "@/app/api/types";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { createArtifact } from "@/app/artifacts/artifactWriteService";
import { auth } from "@/app/auth/auth";
import { readCurrentAccountResourceRecipientsInTx } from "@/app/encryption/accountContentKeyAdmission";
import { eventRouter } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { inReadSnapshot } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";

import { registerAccountUsageRoutes } from "../account/registerAccountUsageRoutes";
import { registerExternalActionRoutes } from "../actions/registerExternalActionRoutes";
import { artifactsRoutes } from "../artifacts/artifactsRoutes";
import { registerRemoteMcpRoutes } from "../mcp/registerRemoteMcpRoutes";
import { remoteMcpTestRequest } from "../mcp/remoteMcpTestWire";
import { registerAccountApiTokenManagementRoutes } from "./registerAccountApiTokenManagementRoutes";

const HOME_URL = "https://home.happier.example";
const ACTION = USAGE_PRICE_ACTION_IDS.get;
const TOOL = [...listActionSpecMcpToolBindings()].find(([, id]) => id === ACTION)?.[0];
const profileKind = encodeArtifactKindV1({ kind: "other", kindHint: APPROVAL_PROFILE_ARTIFACT_KIND_V1 });
const allowing: ApprovalProfileContentV1 = { name: "Assistant", unlistedDefault: "off", actions: { [ACTION]: { enabled: true } } };
const refusing: ApprovalProfileContentV1 = { name: "Assistant", unlistedDefault: "off", actions: {} };

type Person = Readonly<{ id: string; headers: Record<string, string> }>;
type Revision = ReadableApprovalProfileV1["revision"];

function createApp() {
    const app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as unknown as AppFastify;
    enableAuthentication(typed);
    registerAccountApiTokenManagementRoutes(typed);
    registerAccountUsageRoutes(typed);
    registerExternalActionRoutes(typed);
    artifactsRoutes(typed);
    registerRemoteMcpRoutes(typed, { oauth: { resolvePublicBaseUrl: () => HOME_URL } });
    return typed;
}

/** Plain Artifact transport. The profile owner above it decides content, revision and what a save changed. */
function createPlainProfileStore(app: AppFastify, person: Person,
    onSave?: (response: unknown) => void, sealed = false): ApprovalProfileArtifactStoreV1 {
    // On an encrypted Account the Home stores the rules and can't read them.
    const seal = (body: string) => sealed ? Buffer.from(body).toString("base64") : body;
    const open = (body: string) => sealed ? Buffer.from(body, "base64").toString() : body;
    const request = (method: NonNullable<InjectOptions["method"]>, url: string, payload?: object) =>
        app.inject({ method, url, headers: person.headers, ...(payload ? { payload } : {}) });
    return {
        async read(id) {
            const response = await request("GET", `/v1/artifacts/${id}`);
            if (response.statusCode !== 200) return null;
            const row = response.json();
            const body = decodePlainArtifactStoredContent(row.body) as { body: string };
            return { artifactId: id, header: decodePlainArtifactStoredContent(row.header) as Record<string, unknown>, body: open(body.body),
                access: row.access, revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
        },
        async create({ header, body }) {
            const id = randomUUID();
            const response = await request("POST", "/v1/artifacts", { id, kind: profileKind, header: encodePlainArtifactStoredContent(header),
                body: encodePlainArtifactStoredContent({ body: seal(body) }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER });
            expect(response.statusCode, response.body).toBe(200);
            const row = response.json();
            return { artifactId: id, revision: { headerVersion: row.headerVersion, bodyVersion: row.bodyVersion } };
        },
        async update({ artifactId, expectedRevision, header, body, approvalProfileRulesChange }) {
            const response = await request("POST", `/v1/artifacts/${artifactId}${approvalProfileRulesChange ? `?approvalProfileRulesChange=${approvalProfileRulesChange}` : ""}`, {
                kind: profileKind, header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body: seal(body) }),
                expectedHeaderVersion: expectedRevision.headerVersion, expectedBodyVersion: expectedRevision.bodyVersion });
            const result = response.json();
            onSave?.(result);
            return result.success
                ? { ok: true, revision: { headerVersion: result.headerVersion, bodyVersion: result.bodyVersion } }
                : { ok: false, errorCode: result.error === "version-mismatch" ? "version_mismatch" : "failed", error: response.body };
        },
        async delete(id, { expectedRevision }) {
            const response = await request("DELETE", `/v1/artifacts/${id}/revision/${expectedRevision.headerVersion}/${expectedRevision.bodyVersion}`);
            return response.statusCode === 200 ? { ok: true } : { ok: false, errorCode: "failed", error: response.body };
        },
    };
}

describe("API keys bound to a saved approval profile", () => {
    let harness: LightSqliteHarness;
    let app: AppFastify;
    let observeStatement: ((sql: string) => void) | undefined;
    const isRootGrantUpdate = (sql: string) =>
        /^UPDATE\s+(?:"[^"]+"\.)?"AccountApiToken"\s+SET\b/iu.test(sql.trimStart().replaceAll('`', '"'));

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-profile-binding-", onSqliteStatementAttempt: sql => observeStatement?.(sql), initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: "", HAPPIER_FEATURE_TEAMS__ENABLED: "1" } });
        app = createApp();
    }, 120_000);
    afterEach(() => { vi.restoreAllMocks(); });
    afterAll(async () => {
        await app?.close();
        await harness?.close();
    });

    const signIn = async (id: string): Promise<Person> => {
        const token = await auth.createToken(id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        return { id, headers: { authorization: `Bearer ${token}`,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) } };
    };
    const createPerson = async () => signIn((await db.account.create({ data: { encryptionMode: "plain" } })).id);
    const createTeam = async (owner: Person, ...members: readonly Person[]) => {
        const team = await db.team.create({ data: { name: "Team" } });
        await db.teamMembership.createMany({ data: [owner, ...members].map(person => ({ accountId: person.id, teamId: team.id,
            role: person === owner ? "owner" as const : "member" as const })) });
        return team;
    };
    const save = async (person: Person, profile: ApprovalProfileContentV1, previous?: ReadableApprovalProfileV1,
        onSave?: (response: unknown) => void, sealed = false) => {
        const result = await executeApprovalProfileArtifactChangeV1(createPlainProfileStore(app, person, onSave, sealed), previous
            ? { kind: "update", id: previous.id, expectedRevision: previous.revision, profile } : { kind: "create", profile });
        if (!result.ok || !result.profile) throw new Error(`Profile save failed: ${JSON.stringify(result)}`);
        return result.profile;
    };
    const createKey = async (person: Person, grant: ApiTokenGrantV1) => {
        const tokenId = randomUUID();
        const response = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers: person.headers,
            payload: { tokenId, label: await preparePlainAccountApiTokenLabel(person.id, "Assistant"), grant } });
        expect(response.statusCode, response.body).toBe(200);
        return AccountApiTokensCreateActionOutputV1Schema.parse(response.json());
    };
    /** Connect's issuance owner: the same call the OAuth exchange makes for an approved choice. */
    const createConnection = async (person: Person, grant: ApiTokenGrantV1) => auth.createApiToken({ accountId: person.id, tokenId: randomUUID(),
        label: await preparePlainAccountApiTokenLabel(person.id, "Assistant"),
        grant: { ...grant, oauth: { resource: `${HOME_URL}/mcp`, scope: "mcp:tools" } } });
    const createEmbed = async (person: Person, root: Readonly<{ tokenId: string; grant: ApiTokenGrantV1 }>) => auth.createApiToken({
        accountId: person.id, tokenId: randomUUID(), parentTokenId: root.tokenId, grant: root.grant,
        label: await preparePlainAccountApiTokenLabel(person.id, "Embed"), expiresAt: new Date(Date.now() + 60_000) });
    /** One assistant call: `ok`, the typed tool error, or the HTTP refusal of a credential that no longer works. */
    const call = async (bearer: string): Promise<string> => {
        const response = await app.inject(remoteMcpTestRequest({ method: "POST", url: "/mcp",
            headers: { authorization: `Bearer ${bearer}`, "mcp-protocol-version": MCP_PROTOCOL_VERSION_2026_07_28 },
            payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: TOOL, arguments: {} } } }));
        if (response.statusCode !== 200) return `http_${response.statusCode}`;
        expect(response.headers["www-authenticate"]).toBeUndefined();
        const result = response.json().result;
        const body = JSON.parse(result.content[0].text);
        return result.isError ? body.errorCode : "ok";
    };
    const readGrant = async (person: Person, tokenId: string) => {
        const response = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, headers: person.headers, payload: { tokenId } });
        return AccountApiTokensListActionOutputV1Schema.parse(response.json()).tokens[0]!.grant;
    };
    const updateGrant = async (person: Person, tokenId: string, grant: ApiTokenGrantV1) => {
        const response = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, headers: person.headers, payload: { tokenId, grant } });
        return response.statusCode === 200 ? "ok" : `${response.statusCode}:${response.json().error}`;
    };
    const apply = async (person: Person, tokenId: string, profile: ReadableApprovalProfileV1) =>
        updateGrant(person, tokenId, materializeApiTokenApprovalProfileGrantV1(await readGrant(person, tokenId), profile));
    const put = async (person: Person, url: string, payload: object) => {
        const response = await app.inject({ method: "PUT", url, headers: person.headers, payload });
        expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
    };
    const share = (person: Person, artifactId: string, accessLevel: "view" | "edit", other: Person) =>
        put(person, `/v1/artifacts/${artifactId}/access/grants`, { artifactId, principal: { kind: "account", accountId: other.id }, accessLevel });
    const createFolder = async (person: Person, name: string) => {
        const response = await app.inject({ method: "POST", url: "/v1/artifact-folders", headers: person.headers, payload: { name } });
        expect(response.statusCode, response.body).toBe(200);
        return response.json<{ id: string }>().id;
    };

    it("stops a bound key before a share for editing succeeds, and another person's edit never reaches it", async () => {
        const [owner, other] = [await createPerson(), await createPerson()];
        await createTeam(owner, other);
        const profile = await save(owner, refusing);
        const connection = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
        const embed = await createEmbed(owner, connection);
        const unrelated = await createConnection(owner, { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [ACTION] } });
        expect(await call(connection.token)).toBe("credential_scope_denied");

        await share(owner, profile.id, "view", other);
        expect(await call(connection.token)).toBe("credential_scope_denied");
        expect(await call(embed.token)).toBe("credential_scope_denied");

        const disconnected = vi.spyOn(eventRouter, "disconnectApiTokenSockets");
        await share(owner, profile.id, "edit", other);
        expect(disconnected).toHaveBeenCalledWith([connection.tokenId]);
        expect(await call(connection.token)).toBe("credential_grant_unavailable");
        expect(await call(embed.token)).toBe("http_401");
        expect(await call(unrelated.token)).toBe("ok");
        expect(await readGrant(owner, connection.tokenId)).toMatchObject({ approvalProfileUnavailable: "shared" });

        // The other person widens the rules. The key must neither gain them nor go back to waiting for an update.
        const widened = await save(other, allowing, { ...profile, access: "edit" });
        expect(await call(connection.token)).toBe("credential_grant_unavailable");
        expect(await apply(owner, connection.tokenId, widened)).toBe("403:approval_profile_not_owner_exclusive");
        expect(await call(connection.token)).toBe("credential_grant_unavailable");

        const own = await save(owner, { ...allowing, name: "Own copy" });
        expect(await apply(owner, connection.tokenId, own)).toBe("ok");
        expect(await call(connection.token)).toBe("ok");
    });

    it("lets the person apply the same profile again once nobody else can edit it", async () => {
        const [owner, other] = [await createPerson(), await createPerson()];
        await createTeam(owner, other);
        const profile = await save(owner, allowing);
        const connection = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
        await share(owner, profile.id, "edit", other);
        const removed = await app.inject({ method: "DELETE", url: `/v1/artifacts/${profile.id}/access/grants`, headers: owner.headers,
            payload: { artifactId: profile.id, principal: { kind: "account", accountId: other.id } } });
        expect(removed.statusCode, removed.body).toBe(200);
        expect(await call(connection.token)).toBe("credential_grant_unavailable");
        expect(await apply(owner, connection.tokenId, profile)).toBe("ok");
        expect(await call(connection.token)).toBe("ok");
    });

    it.each(["grant on the folder", "placement in the folder", "move of the folder"] as const)(
        "stops a bound key when a folder opens its profile to a Team, whoever its members are: %s", async route => {
            const owner = await createPerson();
            const other = await createPerson();
            const team = await createTeam(owner);
            const profile = await save(owner, allowing);
            const connection = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
            const [inner, outer] = [await createFolder(owner, "Inner"), await createFolder(owner, "Outer")];
            const grant = { principal: { kind: "team", teamId: team.id }, accessLevel: "edit" };
            if (route !== "placement in the folder") await put(owner, `/v1/artifacts/${profile.id}/folder`, { folderId: inner });
            expect(await call(connection.token)).toBe("ok");

            if (route === "grant on the folder") await put(owner, `/v1/artifact-folders/${inner}/access/grants`, grant);
            else {
                await put(owner, `/v1/artifact-folders/${outer}/access/grants`, grant);
                expect(await call(connection.token)).toBe("ok");
                await put(owner, route === "move of the folder" ? `/v1/artifact-folders/${inner}/parent` : `/v1/artifacts/${profile.id}/folder`,
                    route === "move of the folder" ? { parentId: outer } : { folderId: outer });
            }
            expect(await call(connection.token)).toBe("credential_grant_unavailable");
            // Joining the Team writes no Artifact, so the profile must already be unusable before anyone does.
            expect(await apply(owner, connection.tokenId, profile)).toBe("403:approval_profile_not_owner_exclusive");
            await db.teamMembership.create({ data: { accountId: other.id, teamId: team.id, role: "member" } });
            expect(await call(connection.token)).toBe("credential_grant_unavailable");
        });

    it.each(["deleted", "relabelled"] as const)("stops a bound key when its profile is %s, until another profile is chosen", async change => {
        const owner = await createPerson();
        const profile = await save(owner, allowing);
        const connection = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
        expect(await call(connection.token)).toBe("ok");
        if (change === "deleted") {
            const result = await executeApprovalProfileArtifactChangeV1(createPlainProfileStore(app, owner),
                { kind: "delete", id: profile.id, expectedRevision: profile.revision });
            expect(result).toMatchObject({ ok: true });
        } else {
            // The Home reads a plain Artifact's kind from its header, so only a header write relabels one.
            const relabelled = await app.inject({ method: "POST", url: `/v1/artifacts/${profile.id}`, headers: owner.headers,
                payload: { header: encodePlainArtifactStoredContent({ kind: "markdown", title: "Assistant" }), expectedHeaderVersion: profile.revision.headerVersion } });
            expect(relabelled.json()).toMatchObject({ success: true });
        }
        expect(await call(connection.token)).toBe("credential_grant_unavailable");
        expect(await readGrant(owner, connection.tokenId)).toMatchObject({ approvalProfileUnavailable: "deleted" });
        expect(await apply(owner, connection.tokenId, profile)).toBe("403:approval_profile_unavailable");

        const { approvalProfileUnavailable: _unavailable, actionPolicy: _rows, ...grant } = await readGrant(owner, connection.tokenId);
        expect(await updateGrant(owner, connection.tokenId, { ...grant, actions: null, approvalProfile: { profileId: "builtin:read_only" } })).toBe("ok");
        expect(await call(connection.token)).toBe("ok");
        expect((await readGrant(owner, connection.tokenId)).oauth).toEqual(connection.grant.oauth);
    });

    it.each(["shared", "deleted", "relabelled"] as const)("stops a key on an encrypted Account when its opaque profile is %s", async change => {
        const { accountId } = await createRotatedE2eeAccount();
        const [owner, other] = [await signIn(accountId), await createPerson()];
        await createTeam(owner, other);
        const id = randomUUID();
        const dataKey = randomBytes(32);
        const recipient = (await inReadSnapshot(tx => readCurrentAccountResourceRecipientsInTx(tx, [accountId]))).get(accountId)?.recipient;
        if (!recipient) throw new Error("Expected the current Account Artifact recipient");
        const envelope = await sealAccountRecipientDataKey({ recipient: { kind: "other", recipient }, purpose: "artifact", dataKey, randomBytes });
        const content = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: allowing } as const;
        const created = await createArtifact({ actorUserId: accountId, artifactId: id, kind: profileKind,
            header: Buffer.from(await sealSessionDataKeyBundleV0(buildApprovalProfileArtifactHeaderV1(content), dataKey)),
            body: Buffer.from(await sealSessionDataKeyBundleV0({ body: JSON.stringify(content) }, dataKey)),
            dataEncryptionKey: Buffer.from(envelope.encryptedDataKey, "base64"),
            expectedOwnerContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint });
        if (!created.ok) throw new Error(`Could not create the encrypted profile: ${created.error}`);
        const revision = { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion };
        const tokenId = randomUUID();
        const connection = await auth.createApiToken({ accountId, tokenId, label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, "Assistant"),
            grant: { ...materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, { id, revision, profile: { ...allowing, id } }),
                oauth: { resource: `${HOME_URL}/mcp`, scope: "mcp:tools" } } });
        expect(await call(connection.token)).toBe("ok");

        if (change === "shared") await share(owner, id, "edit", other);
        else if (change === "relabelled") {
            // The Home can't read this header, so the client's kind hint is what relabels it.
            const relabelled = await app.inject({ method: "POST", url: "/v1/artifacts/query-hints/batch", headers: owner.headers,
                payload: { items: [{ artifactId: id, kind: deriveArtifactStoredKindV1({ kind: "markdown" }), expectedHeaderVersion: revision.headerVersion }] } });
            expect(relabelled.json()).toEqual({ items: [{ artifactId: id, success: true }] });
        } else {
            const deleted = await app.inject({ method: "DELETE", url: `/v1/artifacts/${id}/revision/${revision.headerVersion}/${revision.bodyVersion}`, headers: owner.headers });
            expect(deleted.statusCode, deleted.body).toBe(200);
        }
        expect(await call(connection.token)).toBe("credential_grant_unavailable");
        expect(await readGrant(owner, tokenId)).toMatchObject({ approvalProfileUnavailable: change === "shared" ? "shared" : "deleted" });
    });

    it("keeps every bound key on its old rules until the changed ones reach it, one key at a time", async () => {
        const owner = await createPerson();
        const opened = await save(owner, refusing);
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened);
        const first = await createConnection(owner, bound);
        const second = await createConnection(owner, bound);
        const widened = await save(owner, allowing, opened);
        expect([await call(first.token), await call(second.token)]).toEqual(["credential_grant_updating", "credential_grant_updating"]);

        expect(await apply(owner, first.tokenId, opened)).toBe("403:approval_profile_changed");
        expect(await apply(owner, first.tokenId, widened)).toBe("ok");
        expect([await call(first.token), await call(second.token)]).toEqual(["ok", "credential_grant_updating"]);

        // Editing other access on the key left behind neither fails nor gives it the new rules.
        const limited = { ...await readGrant(owner, second.tokenId), targets: { sessions: [], machines: ["machine-1"] } };
        expect(await updateGrant(owner, second.tokenId, limited)).toBe("ok");
        expect(await readGrant(owner, second.tokenId)).toMatchObject({ approvalProfileUpdating: true });
        expect((await readGrant(owner, second.tokenId)).targets).toEqual(limited.targets);

        const narrowed = await save(owner, refusing, widened);
        // What the person took away is off with the save, before any app brings the new rules.
        expect(await call(first.token)).toBe("credential_grant_updating");
        expect(await apply(owner, first.tokenId, narrowed)).toBe("ok");
        expect(await call(first.token)).toBe("credential_scope_denied");
    });

    it("takes away only what a save removed, also from a key that already waits", async () => {
        const owner = await createPerson();
        const both = { ...allowing, actions: { ...allowing.actions, "session.list": { enabled: true } } };
        const opened = await save(owner, both);
        const connection = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened));
        const swapped = await save(owner, { ...allowing, actions: { ...allowing.actions, "projects.list": { enabled: true } } }, opened);
        expect(await call(connection.token)).toBe("ok");
        expect(await readGrant(owner, connection.tokenId)).toMatchObject({ actions: { ids: [ACTION] }, approvalProfileUpdating: true });

        await save(owner, { ...allowing, actions: { "projects.list": { enabled: true } } }, swapped);
        expect(await call(connection.token)).toBe("credential_grant_updating");
    });

    it("stops a key when the Home can't read what a save removed, and lets it work on when nothing was", async () => {
        const owner = await createPerson();
        const opened = await save(owner, allowing, undefined, undefined, true);
        const connection = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened));
        const widened = await save(owner, { ...allowing, actions: { ...allowing.actions, "session.list": { enabled: true } } }, opened, undefined, true);
        expect(await call(connection.token)).toBe("ok");
        const narrowed = await save(owner, allowing, widened, undefined, true);
        expect(await call(connection.token)).toBe("credential_grant_updating");
        expect(await apply(owner, connection.tokenId, narrowed)).toBe("ok");
        expect(await call(connection.token)).toBe("ok");
    });

    it("answers the PAT Action route while its saved profile's changed rules are on the way", async () => {
        const owner = await createPerson();
        const opened = await save(owner, allowing);
        const key = await createKey(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened));
        const execute = () => app.inject({ method: "POST", url: `/v1/actions/${ACTION}`,
            headers: { authorization: `Bearer ${key.token}` }, payload: { v: 1, requestId: randomUUID(), input: {} } });
        expect((await execute()).json()).toMatchObject({ execution: { ok: true } });

        const revised = await save(owner, { ...allowing, unlistedDefault: "inherit" }, opened);
        expect((await execute()).json()).toMatchObject({ execution: { ok: true } });
        expect(await apply(owner, key.apiToken.tokenId, revised)).toBe("ok");
        expect((await execute()).json()).toMatchObject({ execution: { ok: true } });
    });

    it("marks two distinct root grants as waiting in one rules-save UPDATE", async () => {
        const owner = await createPerson();
        const opened = await save(owner, refusing);
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened);
        const first = await createConnection(owner, { ...bound, approve: false });
        const second = await createConnection(owner, { ...bound, approve: true });
        let rootUpdates = 0;
        observeStatement = sql => {
            if (isRootGrantUpdate(sql)) rootUpdates++;
        };
        let firstAcknowledgement: unknown;
        try {
            await save(owner, allowing, opened, response => { firstAcknowledgement = response; });
        } finally {
            observeStatement = undefined;
        }
        console.log("[profile rules] statements marking two root keys", rootUpdates);
        expect(rootUpdates, "statements marking two root keys in the rules write").toBe(1);
        expect(firstAcknowledgement).toMatchObject({ success: true, approvalProfileConnectionsNeedUpdate: true });
        expect(await readGrant(owner, first.tokenId)).toMatchObject({ approve: false, approvalProfileUpdating: true });
        expect(await readGrant(owner, second.tokenId)).toMatchObject({ approve: true, approvalProfileUpdating: true });
    });

    it("gives every key waiting after a save the saved rules in one write, or none when the profile moved on", async () => {
        const owner = await createPerson();
        const listing = { "session.list": { enabled: true } };
        const opened = await save(owner, { ...refusing, actions: listing });
        const bound = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened);
        const keys = [];
        // More keys than a person may create or edit in a minute.
        for (let index = 0; index < 12; index++) keys.push(await createConnection(owner, { ...bound, approve: index === 0 }));
        const other = await save(owner, refusing);
        const elsewhere = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, other));
        await save(owner, allowing, other);
        const reapply = async (person: Person, profile: ReadableApprovalProfileV1) => {
            const prepared = prepareApiTokenApprovalProfileUpdateV1("retry", profile.id, profile);
            if (!prepared.ok) throw new Error(prepared.errorCode);
            const response = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1,
                headers: person.headers, payload: { profileUpdate: prepared.update } });
            return [response.statusCode, response.json()];
        };

        const widened = await save(owner, { ...allowing, actions: { ...allowing.actions, ...listing } }, opened);
        expect(await reapply(owner, opened)).toEqual([403, { error: "approval_profile_changed" }]);
        expect(await reapply(await createPerson(), widened)).toEqual([403, { error: "approval_profile_unavailable" }]);
        // A key can't bring itself or its siblings back.
        expect(await reapply({ ...owner, headers: { authorization: `Bearer ${keys[0]!.token}` } }, widened))
            .toEqual([403, { error: "present_user_required" }]);
        expect(await call(keys[0]!.token)).toBe("credential_scope_denied");
        // A key still on its old rules can hand out an embed. The new rules end that embed.
        const between = await createEmbed(owner, { ...keys[1]!, grant: await readGrant(owner, keys[1]!.tokenId) });

        let rootUpdates = 0;
        observeStatement = sql => { if (isRootGrantUpdate(sql)) rootUpdates++; };
        try {
            expect(await reapply(owner, widened)).toEqual([200, { updatedCount: 12 }]);
        } finally {
            observeStatement = undefined;
        }
        expect(rootUpdates).toBe(1);
        for (const key of keys) expect(await call(key.token)).toBe("ok");
        expect(await call(between.token)).toBe("http_401");
        expect(await readGrant(owner, keys[0]!.tokenId)).toMatchObject({ approve: true, oauth: { scope: "mcp:tools" },
            approvalProfile: { profileId: opened.id, profileRevision: widened.revision } });
        expect(await readGrant(owner, keys[1]!.tokenId)).toMatchObject({ approve: false });
        expect(await readGrant(owner, elsewhere.tokenId)).toMatchObject({ approvalProfileUpdating: true });
        expect(await reapply(owner, widened)).toEqual([200, { updatedCount: 0 }]);
    });

    it("keeps Automatic deploys while a changed profile still names the deploy, and ends them when it no longer does", async () => {
        const owner = await createPerson();
        const actions = Object.fromEntries(API_TOKEN_ENVIRONMENT_ACTION_IDS_V1.map(id => [id, { enabled: true }]));
        const opened = await save(owner, { ...refusing, actions });
        const other = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened));
        const deployment = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened));
        const { oauth: _oauth, ...bound } = await readGrant(owner, deployment.tokenId);
        const automatic = ApiTokenGrantV1Schema.parse({ ...bound, approve: false, create: null, deployApproval: "automatic",
            targets: { sessions: [], machines: [], environments: ["staging"] } });
        await db.accountApiToken.update({ where: { id: deployment.tokenId }, data: { accessGrant: automatic } });

        const widened = await save(owner, { ...refusing, actions: { ...actions, [ACTION]: { enabled: true } } }, opened);
        const prepared = prepareApiTokenApprovalProfileUpdateV1("retry", widened.id, widened);
        if (!prepared.ok) throw new Error(prepared.errorCode);
        const response = await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1,
            headers: owner.headers, payload: { profileUpdate: prepared.update } });

        expect([response.statusCode, response.json()]).toEqual([200, { updatedCount: 2 }]);
        expect(await call(other.token)).toBe("ok");
        const updated = await readGrant(owner, deployment.tokenId);
        expect(updated.targets).toEqual(automatic.targets);
        expect(updated).toMatchObject({ deployApproval: "automatic" });
        expect(updated).not.toHaveProperty("approvalProfileUpdating");

        const narrowed = await save(owner, { ...refusing, actions: { [ACTION]: { enabled: true } } }, widened);
        const next = prepareApiTokenApprovalProfileUpdateV1("retry", narrowed.id, narrowed);
        if (!next.ok) throw new Error(next.errorCode);
        expect((await app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_REAPPLY_PROFILE_HTTP_PATH_V1,
            headers: owner.headers, payload: { profileUpdate: next.update } })).json()).toEqual({ updatedCount: 2 });
        expect(await readGrant(owner, deployment.tokenId)).not.toHaveProperty("deployApproval");
    });

    it("tells the person's other devices whenever a key in their list is added, changed, stopped or revoked", async () => {
        const owner = await createPerson();
        const change = () => db.accountChange.findUnique({ where: { accountId_kind_entityId: {
            accountId: owner.id, kind: "account", entityId: ACCOUNT_API_TOKENS_ACCOUNT_CHANGE_ENTITY_ID_V1 } }, select: { cursor: true } });
        const marks = async (perform: () => Promise<unknown>) => {
            const before = (await change())?.cursor ?? 0;
            await perform();
            return ((await change())?.cursor ?? 0) > before;
        };
        const opened = await save(owner, refusing);
        let key!: Awaited<ReturnType<typeof createConnection>>;
        expect(await marks(async () => { key = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened)); })).toBe(true);
        let widened!: ReadableApprovalProfileV1;
        expect(await marks(async () => { widened = await save(owner, allowing, opened); })).toBe(true);
        expect(await marks(async () => { expect(await apply(owner, key.tokenId, widened)).toBe("ok"); })).toBe(true);
        const updated = { ...key, grant: await readGrant(owner, key.tokenId) };
        expect(await marks(() => createEmbed(owner, updated))).toBe(false);
        expect(await marks(() => call(key.token))).toBe(false);
        expect(await marks(() => auth.revokeApiToken({ accountId: owner.id, tokenId: key.tokenId }))).toBe(true);
        expect(await marks(() => auth.revokeAllApiTokens(owner.id))).toBe(false);
    });

    it("reports a key that already waits when a second rules save updates no root rows", async () => {
        const owner = await createPerson();
        const opened = await save(owner, refusing);
        await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, opened));
        const firstSave = await save(owner, allowing, opened);
        let rootUpdates = 0;
        observeStatement = sql => {
            if (isRootGrantUpdate(sql)) rootUpdates++;
        };
        try {
            await save(owner, refusing, firstSave, response => {
                expect(response).toMatchObject({ success: true, approvalProfileConnectionsNeedUpdate: true });
            });
        } finally {
            observeStatement = undefined;
        }
        expect(rootUpdates).toBe(0);
    });

    it("reports an accepted rules save with no bound keys in the real Artifact response", async () => {
        const owner = await createPerson();
        const opened = await save(owner, refusing);
        await save(owner, allowing, opened, response => {
            expect(response).toMatchObject({ success: true, approvalProfileConnectionsNeedUpdate: false });
        });
    });

    it("keeps a key working through a rename and still lets the person edit its other access", async () => {
        const owner = await createPerson();
        const profile = await save(owner, allowing);
        const connection = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
        const embed = await createEmbed(owner, connection);
        const renamed: Revision = (await save(owner, { ...allowing, name: "Renamed" }, profile)).revision;
        expect(renamed).not.toEqual(profile.revision);
        expect([await call(connection.token), await call(embed.token)]).toEqual(["ok", "ok"]);

        const grant = await readGrant(owner, connection.tokenId);
        expect(await updateGrant(owner, connection.tokenId, { ...grant, approve: true })).toBe("ok");
        expect(await call(connection.token)).toBe("ok");
        // The kept binding covers the rules the key already applied, never different ones.
        expect(await updateGrant(owner, connection.tokenId, { ...grant, actions: null })).toBe("403:approval_profile_changed");
    });

    it("refuses a new key for a profile others can edit and for a grant that claims a Home state", async () => {
        const [owner, other] = [await createPerson(), await createPerson()];
        await createTeam(owner, other);
        const profile = await save(owner, allowing);
        const grant = materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile);
        const create = async (candidate: object) => app.inject({ method: "POST", url: ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, headers: owner.headers,
            payload: { tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(owner.id, "Key"), grant: candidate } });
        expect((await createKey(owner, grant)).apiToken.grant).toEqual(grant);
        expect((await create({ ...grant, approvalProfileUnavailable: "deleted" })).statusCode).toBe(400);
        await share(owner, profile.id, "edit", other);
        const refused = await create(grant);
        expect([refused.statusCode, refused.json()]).toEqual([403, { error: "approval_profile_not_owner_exclusive" }]);
    });

    it("batches bound API token withdrawal into one SELECT, UPDATE, and DELETE when a shared folder opens multiple profiles", async () => {
        const owner = await createPerson();
        const team = await createTeam(owner);
        const folder = await createFolder(owner, "Team profiles");
        const profiles = await Promise.all(
            Array.from({ length: 4 }, (_, index) => save(owner, { ...allowing, name: `Profile ${index + 1}` })),
        );
        const connections = [];
        const embeds = [];
        for (const profile of profiles) {
            await put(owner, `/v1/artifacts/${profile.id}/folder`, { folderId: folder });
            const connection = await createConnection(owner, materializeApiTokenApprovalProfileGrantV1(API_TOKEN_FULL_GRANT_V1, profile));
            connections.push(connection);
            embeds.push(await createEmbed(owner, connection));
        }
        const unrelated = await createConnection(owner, { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [ACTION] } });
        const disconnected = vi.spyOn(eventRouter, "disconnectApiTokenSockets");

        const normalizeSql = (sql: string) => sql.trimStart().replaceAll("`", '"');
        let tokenSelects = 0;
        let tokenUpdates = 0;
        let tokenDeletes = 0;
        observeStatement = sql => {
            const normalized = normalizeSql(sql);
            if (/^SELECT\b[\s\S]*?\bFROM\s+(?:"[^"]+"\.)?"AccountApiToken"(?=\s|$|;)/iu.test(normalized)) tokenSelects++;
            else if (isRootGrantUpdate(sql)) tokenUpdates++;
            else if (/^DELETE\s+FROM\s+(?:"[^"]+"\.)?"AccountApiToken"(?=\s|$|;)/iu.test(normalized)) tokenDeletes++;
        };
        try {
            await put(owner, `/v1/artifact-folders/${folder}/access/grants`, {
                principal: { kind: "team", teamId: team.id }, accessLevel: "edit",
            });
        } finally {
            observeStatement = undefined;
        }
        expect(tokenSelects, "AccountApiToken SELECTs for 4 shared profiles").toBe(1);
        expect(tokenUpdates, "AccountApiToken UPDATEs for 4 shared profiles").toBe(1);
        expect(tokenDeletes, "AccountApiToken DELETEs for 4 shared profiles").toBe(1);
        expect(disconnected).toHaveBeenCalledTimes(1);
        expect(new Set(disconnected.mock.calls[0]?.[0])).toEqual(new Set(connections.map(connection => connection.tokenId)));
        for (const connection of connections) {
            expect(await call(connection.token)).toBe("credential_grant_unavailable");
            expect(await readGrant(owner, connection.tokenId)).toMatchObject({ approvalProfileUnavailable: "shared" });
        }
        for (const embed of embeds) expect(await call(embed.token)).toBe("http_401");
        expect(await call(unrelated.token)).toBe("ok");

        // Also batch the zero-bound-keys check into one SELECT instead of N per-profile SELECTs.
        const emptyFolder = await createFolder(owner, "Unbound profiles");
        for (let index = 0; index < 4; index++) {
            const profile = await save(owner, { ...allowing, name: `Unbound ${index + 1}` });
            await put(owner, `/v1/artifacts/${profile.id}/folder`, { folderId: emptyFolder });
        }
        tokenSelects = 0;
        tokenUpdates = 0;
        tokenDeletes = 0;
        observeStatement = sql => {
            const normalized = normalizeSql(sql);
            if (/^SELECT\b[\s\S]*?\bFROM\s+(?:"[^"]+"\.)?"AccountApiToken"(?=\s|$|;)/iu.test(normalized)) tokenSelects++;
            else if (isRootGrantUpdate(sql)) tokenUpdates++;
            else if (/^DELETE\s+FROM\s+(?:"[^"]+"\.)?"AccountApiToken"(?=\s|$|;)/iu.test(normalized)) tokenDeletes++;
        };
        try {
            await put(owner, `/v1/artifact-folders/${emptyFolder}/access/grants`, {
                principal: { kind: "team", teamId: team.id }, accessLevel: "edit",
            });
        } finally {
            observeStatement = undefined;
        }
        expect(tokenSelects, "AccountApiToken SELECTs for 4 unbound shared profiles").toBe(1);
        expect(tokenUpdates).toBe(0);
        expect(tokenDeletes).toBe(0);
    });
});
