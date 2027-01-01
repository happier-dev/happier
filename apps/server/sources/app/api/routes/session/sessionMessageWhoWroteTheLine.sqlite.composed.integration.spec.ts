import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { classifyAccountActorLabelV1 } from "@happier-dev/protocol/account/accountDisplayProfileV1";
import { openSessionDataKeyBundle, sealSessionMessageDataKeyBundle } from "@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto";
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from "@happier-dev/protocol/auth/apiTokenGrant";
import { deriveRestrictedSessionContinuationLocalId } from "@happier-dev/protocol/sessions/pending/pendingLocalId";
import { applyTranscriptAccountActorMetadata, isHostWrittenInput, qualifyTranscriptAccountActor } from "@happier-dev/session-core/messages";
import { normalizeAdmittedRawMessage } from "@happier-dev/session-core/raw";
import { parseSessionMessagesPage } from "@happier-dev/sync-client";
import { createReducer, reducer } from "@happier-dev/session-core/reducer";

import { auth } from "@/app/auth/auth";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { prepareCurrentE2eeAccountApiTokenLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { readStoredSessionMessage } from "../../../../../../ui/sources/sync/runtime/readStoredSessionContent";
import { withAuthenticatedTestApp, type createAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { registerSessionMessageRoutes } from "./registerSessionMessageRoutes";

type App = ReturnType<typeof createAuthenticatedTestApp>;
type Mode = "plain" | "e2ee";
const modes = ["plain", "e2ee"] as const;

const bearer = (token: string) => ({
    authorization: `Bearer ${token}`,
    "x-happier-account-stored-content-protocol": "2",
});

async function sessionFixture(mode: Mode) {
    const owner = mode === "e2ee" ? await createEnrolledE2eeFixtureAccount()
        : await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: mode } });
    const signIn = (accountId: string) => auth.createToken(accountId, undefined, {
        kind: "account", authority: "present_user", signIn: { replaces: { tokenEpoch: 0 } },
    });
    const session = await db.session.create({ data: {
        accountId: owner.id, encryptionMode: mode, tag: randomUUID(), currentStorageState: "hosted",
        metadata: mode === "plain" ? JSON.stringify({ t: "plain", v: {} }) : "encrypted-metadata",
    } });
    const key = mode === "e2ee" ? randomBytes(32) : null;
    const ownerToken = await signIn(owner.id);
    const serverId = await getOrCreateServerIdentityId();
    const path = `/v1/sessions/${session.id}/messages`;

    return {
        sessionId: session.id,
        ownerId: owner.id,
        ownerToken,
        async collaborator() {
            const account = await db.account.create({ data: {
                ...(mode === "e2ee" ? createSignedAccountContentBinding() : { publicKey: randomUUID() }),
                encryptionMode: mode, name: "Riley",
            } });
            await db.sessionGrant.create({ data: {
                principalKind: "account", sessionId: session.id, createdByAccountId: owner.id,
                accountId: account.id, accessLevel: "edit",
            } });
            return { accountId: account.id, token: await signIn(account.id) };
        },
        async visitor() {
            const label = (id: string, value: string) => mode === "plain"
                ? preparePlainAccountApiTokenLabel(owner.id, value)
                : prepareCurrentE2eeAccountApiTokenLabel(owner.id, id, value);
            const parentId = randomUUID();
            const parent = await auth.createApiToken({
                accountId: owner.id, tokenId: parentId, label: await label(parentId, "Embed"),
                grant: ApiTokenGrantV1Schema.parse({
                    ...API_TOKEN_FULL_GRANT_V1,
                    actions: { families: [], ids: [SESSION_MESSAGE_SEND_ACTION_ID_V1, SESSION_TRANSCRIPT_GET_ACTION_ID_V1] },
                    targets: { sessions: [session.id], machines: [] },
                }),
                embedConfig: { v: 1, ui: { attachments: false }, newChat: null,
                    organization: { folderId: null, tagIds: [] }, style: null },
            });
            const childId = randomUUID();
            const child = await auth.createApiToken({
                accountId: owner.id, parentTokenId: parent.tokenId, tokenId: childId,
                label: await label(childId, "Visitor"), grant: parent.grant,
                expiresAt: new Date(Date.now() + 600_000),
            });
            return child.token;
        },
        async post(app: App, token: string, localId: string, messageRole: "user" | "event", text: string) {
            const record = { role: "user", content: { type: "text", text } } as const;
            const content = key ? { t: "encrypted", c: Buffer.from(await sealSessionMessageDataKeyBundle(record, key)).toString("base64") }
                : { t: "plain", v: record };
            const response = await app.inject({
                method: "POST", url: `/v2/sessions/${session.id}/messages`, headers: bearer(token),
                payload: { localId, messageRole, content },
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ didWrite: true });
        },
        async read(app: App) {
            const response = await app.inject({ method: "GET", url: path, headers: bearer(ownerToken) });
            expect(response.statusCode, response.body).toBe(200);
            const page = parseSessionMessagesPage(response.json());
            const normalizedMessages = [];
            for (const row of page.messages) {
                const opened = await readStoredSessionMessage({
                    message: row,
                    sessionEncryptionMode: mode,
                    decryptMessage: async (stored) => {
                        if (!key || stored.content.t !== "encrypted") return null;
                        const opened = await openSessionDataKeyBundle(Buffer.from(stored.content.c, "base64"), key);
                        if (opened.status !== "authenticated") return null;
                        return { ...stored, localId: stored.localId ?? null, content: opened.value };
                    },
                });
                if (!opened?.admittedRawRecord) throw new Error("The App could not read the line");
                const normalized = normalizeAdmittedRawMessage(
                    opened.id, opened.localId, opened.createdAt, opened.admittedRawRecord,
                    { messageRole: opened.messageRole ?? undefined, seq: opened.seq ?? undefined },
                );
                if (!normalized) throw new Error("The App could not normalize the line");
                applyTranscriptAccountActorMetadata(normalized, { accountActor: qualifyTranscriptAccountActor(row.accountActor, serverId) });
                normalizedMessages.push(normalized);
            }
            const { messages } = reducer(createReducer(), normalizedMessages);
            return {
                page,
                line: (localId: string) => {
                    const line = messages.find(message => "localId" in message && message.localId === localId);
                    if (line?.kind !== "user-text") throw new Error(`Missing App text line ${localId}`);
                    return line;
                },
            };
        },
    };
}

describe("who wrote a line", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-who-wrote-a-line-", initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: "", HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" },
        });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it.each(modes)("names who wrote a line posted as an event in a %s Session", async mode => {
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const session = await sessionFixture(mode);
            const collaborator = await session.collaborator();
            const ownerEventId = deriveRestrictedSessionContinuationLocalId(session.sessionId, "input", "turn");
            await session.post(app, session.ownerToken, ownerEventId, "event", "The Session carried on.");
            await session.post(app, session.ownerToken, "owner-message", "user", "I am here.");
            const sharedEventId = deriveRestrictedSessionContinuationLocalId(session.sessionId, "shared-input", "turn");
            await session.post(app, collaborator.token, sharedEventId, "event", "I saw it too.");
            const transcript = await session.read(app);
            expect(transcript.page.messages.find(row => row.localId === sharedEventId)?.messageRole).toBe("event");
            const ownerEvent = transcript.line(ownerEventId);
            expect(isHostWrittenInput(ownerEvent, undefined, session.ownerId)).toBe(true);
            expect(ownerEvent.accountActor).toBeFalsy();
            const ownMessage = transcript.line("owner-message");
            expect(isHostWrittenInput(ownMessage, undefined, session.ownerId)).toBe(false);
            expect(ownMessage.accountActor?.accountId).toBe(session.ownerId);
            const sharedEvent = transcript.line(sharedEventId);
            expect.soft(isHostWrittenInput(sharedEvent, undefined, session.ownerId)).toBe(false);
            expect(sharedEvent.accountActor?.accountId).toBe(collaborator.accountId);
            expect(classifyAccountActorLabelV1(sharedEvent.accountActor!, false)).toMatchObject({ kind: "profile", label: "Riley" });
        }, { authentication: "real" });
    });

    it.each(modes)("keeps the limited-access marker on a delivered line in a %s Session", async mode => {
        await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
            const session = await sessionFixture(mode);
            const visitor = await session.visitor();
            const visitorId = "visitor-message";
            await session.post(app, visitor, visitorId, "user", "I am visiting.");
            await session.post(app, session.ownerToken, "owner-message", "user", "Welcome.");
            const transcript = await session.read(app);
            expect(transcript.line("owner-message").accountActor).toMatchObject({ accountId: session.ownerId });
            expect(transcript.line("owner-message").accountActor).not.toHaveProperty("sentWithLimitedAccess");
            expect(transcript.page.messages.find(row => row.localId === visitorId)?.inputAdmissionReceipt)
                .toMatchObject({ sentByEmbedVisitor: true });
            const visitorLine = transcript.line(visitorId);
            expect(visitorLine.accountActor).toMatchObject({
                accountId: session.ownerId, sentWithLimitedAccess: true,
            });
        }, { authentication: "real" });
    });
});
