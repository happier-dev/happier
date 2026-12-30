import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { Server } from "socket.io";
import { io as ioClient } from "socket.io-client";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, buildApprovalProfileArtifactHeaderV1, type ApprovalProfileArtifactV1 } from "@happier-dev/protocol/actions/approvalProfileArtifactV1";
import { materializeApiTokenApprovalProfileGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from "@happier-dev/protocol/storage/artifactStoredContent";

import { createArtifact, updateArtifact } from "@/app/artifacts/artifactWriteService";
import { auth } from "@/app/auth/auth";
import { eventRouter, type UpdatePayload } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { startSocket } from "./socket";
import type { Fastify as AppFastify } from "./types";
import { enableAuthentication } from './utils/enableAuthentication';
import { artifactsRoutes } from './routes/artifacts/artifactsRoutes';
import { registerAccountApiTokenManagementRoutes } from './routes/auth/registerAccountApiTokenManagementRoutes';
import { registerSessionListingRoutes } from './routes/session/registerSessionListingRoutes';
import { EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import { plainPrivateLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

describe("API-token Session viewer", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-api-token-viewer-", initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: "", HAPPIER_SOCKET_ADAPTER: "memory", HAPPIER_FEATURE_TEAMS__ENABLED: "1" },
        });
    }, 120_000);
    afterAll(async () => harness.close());

    it.each(["revoke", "narrow", "profile change", "Team Edit share"] as const)("isolates Session delivery and evicts the credential on %s (B4)", async mutation => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const teammate = mutation === "Team Edit share"
            ? await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } })
            : null;
        if (teammate) {
            await db.team.create({ data: { name: "Viewer Team", memberships: { create: [
                { accountId: account.id, role: "owner" },
                { accountId: teammate.id, role: "member" },
            ] } } });
        }
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain",
        } });
        const otherSession = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain",
        } });
        const plain = (value: unknown) => Buffer.from(encodePlainArtifactStoredContent(value), "base64");
        const readsTranscripts = { kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: "Viewer", unlistedDefault: "off",
            actions: { [SESSION_TRANSCRIPT_GET_ACTION_ID_V1]: { enabled: true } } } } satisfies ApprovalProfileArtifactV1;
        const profile = await createArtifact({ actorUserId: account.id, artifactId: randomUUID(), header: plain(buildApprovalProfileArtifactHeaderV1(readsTranscripts)),
            body: plain({ body: JSON.stringify(readsTranscripts) }), dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64") });
        if (!profile.ok) throw new Error(`Could not create the profile: ${profile.error}`);
        const access = { v: 1 as const, actions: { families: ["session_transcripts" as const], ids: [] },
            targets: { sessions: [session.id, otherSession.id], machines: [] }, approve: false,
            origins: [], models: null, permissionModes: null, create: null };
        const parentToken = await auth.createApiToken({ accountId: account.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(account.id, "viewer"),
            expiresAt: new Date(Date.now() + 60_000), embedConfig: {
                v: 1, ui: { attachments: true }, newChat: null,
                organization: { folderId: null, tagIds: [] }, style: null,
            }, grant: mutation !== "profile change" && mutation !== "Team Edit share" ? access
                : materializeApiTokenApprovalProfileGrantV1(access, { id: profile.artifact.id, profile: { ...readsTranscripts.profile, id: profile.artifact.id },
                    revision: { headerVersion: profile.artifact.headerVersion, bodyVersion: profile.artifact.bodyVersion } }) });
        const app = Fastify({ logger: false }) as AppFastify;
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        registerAccountApiTokenManagementRoutes(app);
        registerSessionListingRoutes(app);
        artifactsRoutes(app);
        startSocket(app);
        const io = app.machineDaemonPresence;
        if (!(io instanceof Server)) throw new Error("Missing socket test server");
        await app.listen({ port: 0, host: "127.0.0.1" });
        const address = app.server.address();
        if (!address || typeof address === "string") throw new Error("Missing socket test address");
        // Consume the same parent-side mint as an Embed application. The Home
        // computes the admitted child from the SDK request and its parent row.
        const { connect } = await import('../../../../../packages/sdk/src/connect');
        const endpoint = `http://127.0.0.1:${address.port}`;
        const parent = connect({ endpoint, token: parentToken.token });
        let token: Awaited<ReturnType<typeof parent.embed.createCredential>>;
        try {
            token = await parent.embed.createCredential({ sessionId: session.id,
                embedPublicKey: Buffer.alloc(XWING_DRAFT11_PUBLIC_KEY_BYTES).toString('base64url'), expiresInSeconds: 30 });
            const child = connect({ endpoint, token: token.token });
            try {
                const self = await child.apiTokens.self();
                expect(self.accountId).toBe(account.id);
                expect(self.grant.targets).toEqual({ sessions: [session.id], machines: [] });
            } finally { await child.close(); }
        } catch (error) {
            await io.close(); await app.close();
            throw error;
        } finally { await parent.close(); }
        const verifications = vi.spyOn(auth, "verifyTokenForRoute");
        const client = ioClient(endpoint, {
            path: "/v1/updates", transports: ["websocket"], reconnection: false, autoConnect: false,
            auth: { token: token.token, clientType: "session-scoped", sessionId: session.id },
        });
        try {
            await new Promise<void>((resolve, reject) => {
                client.once("connect", resolve); client.once("connect_error", reject); client.connect();
            });
            await vi.waitFor(() => expect(io.sockets.sockets.get(client.id!)?.rooms.has(`session:${session.id}:${account.id}`)).toBe(true));
            const admitted = io.sockets.sockets.get(client.id!)!;
            // B4: connect authenticates once; packets consume the admitted identity.
            expect(verifications.mock.calls.length).toBe(1);
            expect(admitted.rooms.has(`user:${account.id}`)).toBe(false);
            expect(admitted.rooms.has(`api-token-revocation:${token.tokenId}`)).toBe(true);
            const updates: unknown[] = [];
            client.on("update", update => updates.push(update));
            const sessionAccess = { v: 1 as const, level: "owner" as const, sources: [{ kind: "owner" as const }], capabilities: {}, audienceContext: null };
            const payload = { id: "viewer-update", seq: 1, createdAt: Date.now(), body: { t: "update-session" as const, id: session.id, access: sessionAccess } } satisfies UpdatePayload;
            await eventRouter.emitUpdate({ userId: account.id, payload,
                recipientFilter: { type: "all-interested-in-session", sessionId: session.id } });
            await vi.waitFor(() => expect(updates).toHaveLength(1));
            expect(updates[0]).toEqual({ ...payload, body: { t: "update-session", id: session.id } });
            expect(payload.body.access).toBe(sessionAccess);
            await eventRouter.emitUpdate({ userId: account.id, payload: { ...payload, id: "other-update", body: { ...payload.body, id: otherSession.id } },
                recipientFilter: { type: "all-interested-in-session", sessionId: otherSession.id } });
            const ping = await client.timeout(5_000).emitWithAck("ping");
            expect(ping).toBeDefined();
            expect(verifications.mock.calls.length).toBe(1);
            expect(updates).toHaveLength(1);
            const signed = await auth.createToken(account.id, undefined, { signIn: 'new', kind: 'account', authority: 'present_user' });
            const presentationChanges: unknown[] = [];
            client.on('ephemeral', payload => {
                if (payload.type === 'api-token-embed-config-changed') presentationChanges.push(EphemeralUpdateSchema.parse(payload));
            });
            const embedConfig = { v: 1, ui: { attachments: false }, newChat: null,
                organization: { folderId: null, tagIds: [] }, style: { v: 1, mode: 'dark' } };
            const edit = (payload: unknown) => app.inject({ method: 'POST', url: '/v1/auth/api-tokens/update',
                headers: { authorization: `Bearer ${signed}`, 'content-type': 'application/json' }, payload: JSON.stringify(payload),
                // The body is serialized explicitly to keep this helper's input untrusted.
            });
            const changed = await edit({ tokenId: parentToken.tokenId, embedConfig });
            expect(changed.statusCode, changed.body).toBe(200);
            await vi.waitFor(() => expect(presentationChanges).toEqual([{ type: 'api-token-embed-config-changed' }]));
            expect(client.connected).toBe(true);
            expect((await edit({ tokenId: parentToken.tokenId, embedConfig })).statusCode).toBe(200);
            expect((await edit({ tokenId: parentToken.tokenId, label: plainPrivateLabel('Renamed') })).statusCode).toBe(200);
            await client.timeout(5_000).emitWithAck('ping');
            expect(presentationChanges).toHaveLength(1);
            const disconnected = new Promise<void>(resolve => client.once("disconnect", () => resolve()));
            if (mutation === 'narrow') {
                const narrowed = await edit({ tokenId: parentToken.tokenId,
                    grant: { ...parentToken.grant, targets: { sessions: [otherSession.id], machines: [] } } });
                expect(narrowed.statusCode, narrowed.body).toBe(200);
            } else if (mutation === 'profile change') {
                // The rules save alone closes the embed's socket. Nobody has touched the key yet.
                const changedRules = { ...readsTranscripts, profile: { ...readsTranscripts.profile, actions: {} } };
                expect(await updateArtifact({ actorUserId: account.id, artifactId: profile.artifact.id, body: {
                    expectedVersion: profile.artifact.bodyVersion, bytes: plain({ body: JSON.stringify(changedRules) }) } })).toMatchObject({ ok: true });
            } else if (mutation === "Team Edit share") {
                if (!teammate) throw new Error("Missing Team member");
                const headers = { authorization: `Bearer ${signed}`,
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
                const share = async (accessLevel: "view" | "edit") => app.inject({ method: "PUT",
                    url: `/v1/artifacts/${profile.artifact.id}/access/grants`, headers,
                    payload: { artifactId: profile.artifact.id, principal: { kind: "account", accountId: teammate.id }, accessLevel } });
                const viewed = await share("view");
                expect(viewed.statusCode, viewed.body).toBe(200);
                await client.timeout(5_000).emitWithAck("ping");
                expect(client.connected).toBe(true);
                const edited = await share("edit");
                expect(edited.statusCode, edited.body).toBe(200);
            } else {
                const revoked = await auth.revokeApiToken({ accountId: account.id, tokenId: parentToken.tokenId });
                expect(revoked.revoked).toBe(true);
                if (!app.disconnectApiTokenSockets) throw new Error("Missing token socket revocation callback");
                app.disconnectApiTokenSockets(revoked.revokedTokenIds);
            }
            await disconnected;
            expect(client.connected).toBe(false);
            const refused = new Promise<Error>(resolve => client.once('connect_error', resolve));
            client.connect();
            expect(await refused).toBeInstanceOf(Error);
            expect(client.connected).toBe(false);
        } finally {
            verifications.mockRestore();
            client.disconnect(); await io.close(); await app.close();
            // The harness owns disposal of the isolated database, including audit rows.
        }
    });
});
