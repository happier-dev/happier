import { getGeneratedSessionEventNoticePrefix } from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { buildSessionStopTranscriptEventV1, readSessionStopTranscriptRecordV1 } from '@happier-dev/protocol/machines/guard/sessionGuardStateV1';
import { buildMessageUpdatedUpdate, buildNewMessageUpdate } from '@/app/events/eventRouter';
import { SESSION_FOLLOW_WAKE_EVENT_MESSAGE } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import Fastify from "fastify";
import { randomUUID } from "node:crypto";
import { Server } from "socket.io";
import { io as ioClient } from "socket.io-client";
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { buildEmbedParentGrantV1, EmbedConfigV1Schema } from "@happier-dev/protocol/embed";
import { SESSION_OWNER_DISPLAY_PURPOSE_V1, SESSION_SHARED_DISPLAY_PURPOSE_V1 } from "@happier-dev/protocol/sessions/metadata/sessionDisplaySchemasV1";
import type { SessionRuntimeIssueV1 } from "@happier-dev/protocol/sessions/control/runtimeIssueV1";
import { encodeSessionTeamCredentialSlotKeyV1 } from "@happier-dev/protocol/teams/credentials/sessionBindingIntentV1";
import { SessionInputAuthorityV1Schema, SessionInputAdmissionReceiptV1Schema } from "@happier-dev/protocol/sessions/messages/sessionInputAdmission";
import { readSharedMetadataActionConfirmationState } from "@happier-dev/session-core/pending";

import { auth } from "@/app/auth/auth";
import { eventRouter } from "@/app/events/eventRouter";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { applySessionTurnMutation } from "@/app/session/sessionWriteService";
import { publishSessionCurrentViewUpdates } from "@/app/session/metadata/publishSessionCurrentViewUpdates";
import { publishSessionTurnMutationUpdate } from "@/app/session/turns/publishSessionTurnMutationUpdate";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { registerAccountApiTokenManagementRoutes } from "./routes/auth/registerAccountApiTokenManagementRoutes";
import { changesRoutes } from "./routes/changes/changesRoutes";
import { sessionPendingRoutes } from "./routes/session/pendingRoutes";
import { sessionRoutes } from "./routes/session/sessionRoutes";
import { startSocket } from "./socket";
import type { Fastify as AppFastify } from "./types";
import { enableAuthentication } from "./utils/enableAuthentication";
import { enableSchemaValidation } from "./utils/enableSchemaValidation";
import { projectRuntimeIssueForServer } from "../../../../cli/src/api/session/client/transport/mutations/projectRuntimeIssueForServer";

/** Every fact of the owner in the failure below, each with its own marker. */
const issue = projectRuntimeIssueForServer({
    v: 1, scope: "primary_session", status: "failed", code: "usage_limit", source: "usage_limit", occurredAt: 1_000, agentId: "claude",
    agentTurnId: "native-turn-1", sanitizedPreview: "MARK-PREVIEW on MARK-MACHINE in /MARK-PATH",
    usageLimit: { v: 1, resetAtMs: 9_000, retryAfterMs: null, quotaScope: "account", recoverability: "switch_account",
        providerLimitId: "MARK-LIMIT", planType: "MARK-PLAN", utilization: 97,
        connectedService: { serviceId: "openai-codex", profileId: "MARK-PROFILE", groupId: "MARK-GROUP" } },
    failureCause: { phase: "turn", failureReason: "usage_limit", providerErrorCode: "MARK-PROVIDERCODE", providerErrorMessage: "MARK-PROVIDERTEXT",
        requestId: "MARK-REQUEST" },
} satisfies SessionRuntimeIssueV1);
const text = "Codex turn failed: MARK-TEXT";

describe("what an Embed's visitor reads about a failed answer", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-embed-failure-", initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: "", HAPPIER_SOCKET_ADAPTER: "memory", HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it("tells the visitor nothing of the owner, and the owner everything", async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain", username: "mark-username" } });
        const signed = await auth.createToken(owner.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
        const headers = (token: string) => ({ authorization: `Bearer ${token}`, ...(token === signed ? {} : { origin: "https://embed.test" }),
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) });
        const app = Fastify({ logger: false }) as AppFastify;
        enableSchemaValidation(app as never);
        enableAuthentication(app);
        registerAccountApiTokenManagementRoutes(app);
        sessionRoutes(app);
        sessionPendingRoutes(app);
        changesRoutes(app);
        startSocket(app);
        const io = app.machineDaemonPresence;
        if (!(io instanceof Server)) throw new Error("Missing socket test server");
        const endpoint = await app.listen({ port: 0, host: "127.0.0.1" });
        const sockets: ReturnType<typeof ioClient>[] = [];
        try {
            // The page builds its model and permission controls from the runtime part; the rest is the owner's.
            const runtime = { permissionMode: "default", permissionModeUpdatedAt: 5, sessionModelsV1: {
                v: 1, agentId: "codex", updatedAt: 1, currentModelId: "example-model",
                availableModels: [{ id: "example-model", name: "Example model" }],
            } };
            const initialSharedMetadata = JSON.stringify({ v: 1, summary: { text: "Embed chat", updatedAt: 1 } });
            const ownerMetadata = { t: "plain" as const, v: { v: 1 as const, workspace: { path: "/MARK-OWNERPATH", host: "MARK-OWNERHOST" }, runtime } };
            const agentState = JSON.stringify({ note: "MARK-OWNERSTATE" });
            const sharedDisplay = { t: "plain", v: { v: 1, audience: "shared", purpose: SESSION_SHARED_DISPLAY_PURPOSE_V1,
                display: { v: 1, summaryText: "Embed chat" } } };
            const displayProjectionV1 = { v: 1, sourceMetadataVersion: 0, metadataLayoutVersion: 1, shared: sharedDisplay,
                owner: { t: "plain", v: { v: 1, audience: "owner", purpose: SESSION_OWNER_DISPLAY_PURPOSE_V1,
                    display: { v: 1, path: "/MARK-DISPLAYPATH", host: "MARK-DISPLAYHOST" } } } };
            const written = await app.inject({ method: "POST", url: "/v1/sessions", headers: headers(signed),
                payload: { tag: randomUUID(), encryptionMode: "plain", metadataLayoutVersion: 1, sharedMetadata: { ciphertext: initialSharedMetadata },
                    ownerMetadata, displayProjectionV1, agentState, dataEncryptionKey: null } });
            expect(written.statusCode, written.body).toBe(200);
            const sessionId = written.json().session.id as string;
            for (const id of ["MARK-TEAMFIRST", "MARK-TEAMSECOND"]) {
                await db.team.create({ data: { id, name: id, memberships: { create: { accountId: owner.id, role: "member" } } } });
                await db.sessionGrant.create({ data: { principalKind: "team", sessionId, teamId: id, accessLevel: "view", effectiveAt: new Date() } });
            }
            await db.team.create({ data: { id: "MARK-TEAMPRIMARY", name: "Primary", memberships: { create: { accountId: owner.id, role: "member" } } } });
            await db.session.update({ where: { id: sessionId }, data: { primaryTeamId: "MARK-TEAMPRIMARY" } });

            const embedConfig = EmbedConfigV1Schema.parse({ v: 1, ui: { attachments: false }, newChat: null,
                organization: { folderId: null, tagIds: [] }, style: null });
            const { connect } = await import("../../../../../packages/sdk/src/connect");
            const createVisitor = async (send: boolean, approve: boolean, targetSessionId = sessionId, changeModel = false) => {
                const parent = await auth.createApiToken({ accountId: owner.id, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(owner.id, "Embed"),
                    embedConfig, grant: buildEmbedParentGrantV1({ send, approve, changeModel, models: null,
                        permissionModes: null, sites: ["https://embed.test"], create: null }, embedConfig) });
                const sdk = connect({ endpoint, token: parent.token });
                return sdk.embed.createCredential({ sessionId: targetSessionId, expiresInSeconds: 600,
                    embedPublicKey: Buffer.alloc(XWING_DRAFT11_PUBLIC_KEY_BYTES).toString("base64url") }).finally(() => sdk.close());
            };
            const visitor = await createVisitor(true, false);
            const approver = await createVisitor(false, true);
            const chooser = await createVisitor(true, false, sessionId, true);

            const listen = async (auth_: Record<string, unknown>, targetSessionId = sessionId) => {
                const socket = ioClient(endpoint, { path: "/v1/updates", transports: ["websocket"], reconnection: false, autoConnect: false,
                    ...(auth_.token === signed ? {} : { extraHeaders: { origin: "https://embed.test" } }), auth: auth_ });
                sockets.push(socket);
                const updates: unknown[] = [];
                socket.on("update", update => updates.push(update));
                socket.on("ephemeral", update => updates.push(update));
                await new Promise<void>((resolve, reject) => { socket.once("connect", resolve); socket.once("connect_error", reject); socket.connect(); });
                await vi.waitFor(() => expect(io.sockets.sockets.get(socket.id!)?.rooms.has(`session:${targetSessionId}:${owner.id}`)).toBe(true));
                return updates;
            };
            const visitorUpdates = await listen({ token: visitor.token, clientType: "session-scoped", sessionId, clientPurpose: "sync" });
            const approverUpdates = await listen({ token: approver.token, clientType: "session-scoped", sessionId, clientPurpose: "sync" });
            const chooserUpdates = await listen({ token: chooser.token, clientType: "session-scoped", sessionId, clientPurpose: "sync" });
            const ownerUpdates = await listen({ token: signed, clientType: "session-scoped", sessionId, clientPurpose: "sync" });

            const content = <T>(value: T) => ({ t: "plain" as const, v: value });
            const asOwner = headers(signed);
            const row = await app.inject({ method: "POST", url: `/v2/sessions/${sessionId}/messages`, headers: asOwner, payload: {
                localId: "failure-row", messageRole: "agent", content: content({ role: "agent",
                    content: { type: "acp", provider: "codex", data: { type: "message", message: text } },
                    meta: { source: "runtime", runtimeIssueCode: issue.code, runtimeIssueSource: issue.source, runtimeIssueV1: issue, runtimeIssueProvider: "codex", runtimeIssueProviderTurnId: "MARK-TURN" } }) } });
            expect(row.statusCode, row.body).toBe(200);
            const hidden = { type: "message", message: "sample-workstation" };
            const wait = { type: "agent-quota-wait", serviceId: "happier.agent.codex/openai-codex",
                profileId: "sample-profile", resetAtMs: 1_800_000_000_000, reason: "usage_limit" };
            const wake = { type: "message", message: SESSION_FOLLOW_WAKE_EVENT_MESSAGE };
            const unfamiliarPayload = { role: "agent", content: { type: "sample-notice", detail: "sample-unfamiliar" } };
            const insertNotice = async (localId: string, value: object) => {
                const result = await app.inject({ method: "POST", url: `/v2/sessions/${sessionId}/messages`, headers: asOwner,
                    payload: { localId, messageRole: "event", content: content(value) } });
                expect(result.statusCode, result.body).toBe(200);
                return db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId, localId } } });
            };
            const createEvent = (suffix: string, data: Readonly<{ type: string }>) => {
                const localId = getGeneratedSessionEventNoticePrefix(data) + suffix;
                return insertNotice(localId, { role: "agent", content: { type: "event", id: localId, data } });
            };
            const hiddenRow = await createEvent("sample-event", hidden);
            const unfamiliarRow = await insertNotice(getGeneratedSessionEventNoticePrefix(hidden) + "next-event", unfamiliarPayload);
            await createEvent("wait-event", wait);
            const wakeRow = await createEvent("wake-event", wake);
            const stop = await createEvent("sample-stop", buildSessionStopTranscriptEventV1({
                v: 1, rule: "idle_sessions", status: "requested", at: 123, idleMs: 456,
            }));
            const page = async (query: string, token = visitor.token) => {
                const result = await app.inject({ method: "GET", url: `/v1/sessions/${sessionId}/messages?${query}`, headers: headers(token) });
                expect(result.statusCode, result.body).toBe(200);
                return result.json();
            };
            const first = await page(`afterSeq=${hiddenRow.seq - 1}&limit=2`);
            expect(first).toMatchObject({ hasMore: true, nextAfterSeq: hiddenRow.seq + 1 });
            const next = await page(`afterSeq=${first.nextAfterSeq}&limit=2`);
            expect(next.messages.map((entry: { seq: number }) => entry.seq)).toEqual([wakeRow.seq - 1, wakeRow.seq]);
            expect(next.messages[1].content.v.content.data).toEqual(wake);
            const before = await page(`beforeSeq=${wakeRow.seq - 1}&limit=2`);
            expect(before.messages.map((entry: { seq: number }) => entry.seq).sort()).toEqual([hiddenRow.seq, hiddenRow.seq + 1]);
            expect.soft(JSON.stringify(before)).not.toContain(hidden.message);
            const stopPage = await page(`messageSeq=${stop.seq}`);
            expect(readSessionStopTranscriptRecordV1(stopPage.messages[0].content.v.content.data))
                .toEqual({ v: 1, rule: "idle_sessions", status: "requested", at: 123 });
            const ownerPage = await page(`afterSeq=${hiddenRow.seq - 1}`, signed);
            expect(ownerPage.messages[0].content.v.content.data).toEqual(hidden);

            const liveMessage = (updates: unknown[], id: string, type = "new-message") => updates.map(update =>
                (update as { body?: { t?: string; message?: { id: string } } }).body)
                .find(body => body?.t === type && body.message?.id === id)?.message;
            await vi.waitFor(() => {
                expect(liveMessage(visitorUpdates, wakeRow.id)).toMatchObject({ seq: wakeRow.seq });
                expect(liveMessage(ownerUpdates, hiddenRow.id)).toMatchObject({ content: { v: { content: { data: hidden } } } });
            });
            expect.soft(JSON.stringify(first)).not.toContain(hidden.message);
            expect.soft(JSON.stringify(first)).not.toContain(unfamiliarPayload.content.detail);
            expect.soft(liveMessage(visitorUpdates, unfamiliarRow.id)).toMatchObject({
                seq: unfamiliarRow.seq, content: { t: "plain", v: { content: { data: { type: "message", message: "" } } } },
            });
            expect.soft(JSON.stringify(next.messages[0])).not.toContain(wait.profileId);
            expect.soft(JSON.stringify(liveMessage(visitorUpdates, hiddenRow.id))).not.toContain(hidden.message);
            expect.soft(JSON.stringify(await page(`messageSeq=${hiddenRow.seq}`))).not.toContain(hidden.message);
            const byLocal = await app.inject({ method: "GET", url: `/v2/sessions/${sessionId}/messages/by-local-id/${encodeURIComponent(hiddenRow.localId!)}`, headers: headers(visitor.token) });
            expect(byLocal.statusCode, byLocal.body).toBe(200);
            expect.soft(byLocal.body).not.toContain(hidden.message);

            const machine = await db.machine.create({ data: {
                id: randomUUID(), accountId: owner.id, installationId: randomUUID(), active: true,
                metadata: encodePlainMachineStoredContent({ host: "fixture", platform: "linux", happyCliVersion: "test",
                    homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
                dataEncryptionKey: Buffer.from(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
            } });
            await db.accessKey.create({ data: { accountId: owner.id, machineId: machine.id, sessionId, data: "fixture-access" } });
            await listen({ token: signed, clientType: "session-scoped", sessionId, machineId: machine.id });
            const publisher = sockets.at(-1)!;
            const method = `${sessionId}:${RPC_METHODS.TRANSCRIPT_READ_AFTER}`;
            const pageFromComputer = { projection: "openedMessagesV1" as const, items: ownerPage.messages, nextCursor: String(hiddenRow.seq), truncated: false };
            publisher.on(SOCKET_RPC_EVENTS.REQUEST, (_request, respond) => respond(pageFromComputer));
            await new Promise<void>(resolve => {
                publisher.once(SOCKET_RPC_EVENTS.REGISTERED, () => resolve());
                publisher.emit(SOCKET_RPC_EVENTS.REGISTER, { method });
            });
            const rpcPage = await sockets[0]!.emitWithAck(SOCKET_RPC_EVENTS.CALL, { method, params: { maxItems: 2, projection: "openedMessagesV1" } });
            expect(rpcPage).toMatchObject({ ok: true, result: { nextCursor: pageFromComputer.nextCursor } });
            expect.soft(JSON.stringify(rpcPage)).not.toContain(hidden.message);
            expect.soft(JSON.stringify(rpcPage)).not.toContain(unfamiliarPayload.content.detail);

            const revisedContent = content(unfamiliarPayload);
            await eventRouter.emitUpdate({ userId: owner.id,
                payload: buildMessageUpdatedUpdate({ ...wakeRow, content: revisedContent }, sessionId, 20, randomUUID(), {
                    append: { content: revisedContent, base: { updatedAt: wakeRow.updatedAt.getTime(), length: 0 } },
                }),
                recipientFilter: { type: "all-interested-in-session", sessionId },
            });
            await vi.waitFor(() => expect(liveMessage(visitorUpdates, wakeRow.id, "message-updated")).toMatchObject({
                seq: wakeRow.seq, content: { t: "plain", v: { content: { data: { type: "message", message: "" } } } },
            }));
            const pending = await app.inject({ method: "POST", url: `/v2/sessions/${sessionId}/pending`, headers: headers(visitor.token), payload: {
                localId: "visitor-input", messageRole: "user", content: content({ role: "user", content: { type: "text", text: "hello" } }) } });
            expect(pending.statusCode, pending.body).toBe(200);
            expect(pending.json().pending).toMatchObject({
                localId: "visitor-input", sentWithLimitedAccess: true, deliveryStatus: { status: "queued" },
            });
            expect.soft(pending.json().pending.authorAccountId).toBeNull();
            const blocked = await app.inject({ method: "POST", url: `/v2/sessions/${sessionId}/pending/visitor-input/delivery/block`, headers: asOwner,
                payload: { reason: "provider_rejected_before_acceptance", runtimeIssueV1: issue } });
            expect(blocked.statusCode, blocked.body).toBe(200);

            // Retained plaintext admissions may carry both the original actor and a different Action requester.
            const originAccountId = "sample-origin-account";
            const authority = SessionInputAuthorityV1Schema.parse({
                v: 1, producer: "sessionAction", caller: { kind: "host" },
                permission: { admittedPermissionCeiling: "default" },
                actionRequestAttributionV1: {
                    requestRef: "sample-action", requester: { serverId: "sample-home", accountId: originAccountId },
                    persona: { serverId: "sample-home", sessionId }, origin: null,
                },
            });
            const provenance = { v: 1, kind: "happierApp", actor: { kind: "person", accountId: originAccountId } };
            const inputReceipt = SessionInputAdmissionReceiptV1Schema.parse({
                v: 1, issuer: "authenticatedAccount", actorAccountId: owner.id, sessionRelationship: "owner",
                admittedTarget: { homeId: "sample-home", accountId: owner.id, sessionId, machineId: machine.id, installationId: machine.installationId },
            });
            const body = content({ role: "user", content: { type: "text", text: "A sent message" },
                meta: { sentFrom: "web", happierInputAuthorityV1: authority, happierProvenanceV1: provenance } });
            const { seq } = await db.session.update({ where: { id: sessionId }, data: { seq: { increment: 1 } }, select: { seq: true } });
            const sent = await db.sessionMessage.create({ data: {
                sessionId, seq, localId: "sample-sent", messageRole: "user", authorAccountId: owner.id,
                inputAdmissionReceipt: inputReceipt, content: body,
            } });
            const ownedSent = (await page(`messageSeq=${sent.seq}`, signed)).messages[0];
            const ownerFacts = { accountActor: { accountId: owner.id }, inputAdmissionReceipt: inputReceipt, content: body };
            expect(ownedSent).toMatchObject(ownerFacts);
            await eventRouter.emitUpdate({ userId: owner.id, recipientFilter: { type: "all-interested-in-session", sessionId },
                payload: buildNewMessageUpdate({ ...sent, messageRole: "user", accountActor: ownedSent.accountActor }, sessionId, 21, randomUUID()) });
            const visitorSent = (await page(`messageSeq=${sent.seq}`)).messages[0];
            const sentByLocal = await app.inject({ method: "GET", url: `/v2/sessions/${sessionId}/messages/by-local-id/sample-sent`,
                headers: headers(visitor.token) });
            expect(sentByLocal.statusCode).toBe(200);
            await vi.waitFor(() => {
                expect(liveMessage(visitorUpdates, sent.id)).toBeDefined();
                expect(liveMessage(ownerUpdates, sent.id)).toMatchObject(ownerFacts);
            });
            for (const shown of [visitorSent, sentByLocal.json().message, liveMessage(visitorUpdates, sent.id)]) {
                expect(shown).toMatchObject({ localId: "sample-sent", content: { v: { content: { type: "text", text: "A sent message" } } } });
                expect.soft(shown).toHaveProperty("accountActor", ownedSent.accountActor);
                expect.soft(shown).not.toHaveProperty("inputAdmissionReceipt");
                expect.soft(shown).not.toHaveProperty("content.v.meta.happierProvenanceV1");
                expect.soft(shown).not.toHaveProperty("content.v.meta.happierInputAuthorityV1.actionRequestAttributionV1");
            }
            const authentication = createPresentUserSessionAccessAuthentication();
            const turnId = randomUUID();
            const requestId = "action:embed-approval";
            const actionId = "session.activity.get";
            const approval = { tool: "Happier Action confirmation", kind: "user_action", createdAt: 1_000,
                source: "happier_action", turnId, arguments: { actionId, sessionId, turnId, preview: {} },
                responseTarget: { kind: "happier_action_confirmation_v1", requestId, actionId,
                    inputDigestV1: `sha256:${"0".repeat(64)}`, runtimeAccountId: owner.id, sessionId, turnId } };
            const sharedMetadata = JSON.stringify({ v: 1, summary: { text: "Embed chat", updatedAt: 1 },
                actionConfirmationsV1: { v: 1, requests: { [requestId]: approval }, completedRequests: {} } });
            const publication = await publishSessionCurrentViewUpdates({ sessionId, recipientCursors: [{ accountId: owner.id, cursor: 1 }], source: {
                kind: "envelope_tuple_v1", sessionOwnerId: owner.id, ownerAccountMode: "plain",
                sessionPlacement: { encryptionMode: "plain", runtimeMachineTarget: null },
                sharedMetadata: { version: 1, value: sharedMetadata },
                ownerMetadata: { value: JSON.stringify(ownerMetadata) }, agentState: { version: 1, value: agentState } } });
            expect(publication).toEqual({ ok: true });
            for (const mutation of [{ action: "begin" as const }, { action: "fail" as const, issue }]) {
                const result = await applySessionTurnMutation({ actorUserId: owner.id, authentication,
                    mutation: { v: 1, sessionId, turnId, mutationId: randomUUID(), observedAt: Date.now(), ...mutation } });
                if (!result.ok) throw new Error(JSON.stringify(result));
                await publishSessionTurnMutationUpdate({ sessionId, actorUserId: owner.id, result });
            }
            eventRouter.emitEphemeral({ userId: owner.id, recipientFilter: { type: "all-interested-in-session", sessionId }, payload: {
                type: "execution-run-updated", sessionId, run: { runId: "run-1", status: "failed", profileId: "MARK-RUNPROFILE",
                    resolvedSelection: { source: "explicit", modelId: "MARK-RUNMODEL" },
                    requestedConfiguration: { modelId: "MARK-RUNMODEL" }, requestedSpeed: "MARK-RUNMODEL", sideQuestionEffectiveModelId: "MARK-RUNMODEL", usageLimitRecovery: { planType: "pro" }, error: { code: issue.code, runtimeIssueV1: issue } } as never } });
            await vi.waitFor(() => { for (const seen of [ownerUpdates, visitorUpdates]) expect(JSON.stringify(seen)).toContain('"run-1"'); });
            await vi.waitFor(() => { for (const seen of [ownerUpdates, visitorUpdates]) expect(JSON.stringify(seen)).toContain('"latestTurnStatus":"failed"'); });
            const shared = await db.teamCredentialResource.create({ data: { id: "MARK-SHAREDMODEL", teamId: "MARK-TEAMPRIMARY", custodianAccountId: owner.id,
                displayName: "Shared model", disclosureCeiling: "brokered_only", sessionUsePolicy: "personal_allowed", sourceBindingJson: "{}" } });
            await db.sessionTeamCredentialBinding.create({ data: { sessionId, slotKind: "provider_model:brokered",
                slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: "provider_model" })), resourceId: shared.id, resourceRevision: shared.revision } });
            const read = async (url: string, token = visitor.token, known?: string) => {
                const response = await app.inject({ method: "GET", url, headers: { ...headers(token), ...(known ? { "if-none-match": known } : {}) } });
                return { status: response.statusCode, body: response.body, tag: response.headers.etag as string | undefined };
            };
            const urls = {
                session: `/v2/sessions/${sessionId}?accessProjectionVersion=1`, turns: `/v1/sessions/${sessionId}/turns`,
                messages: `/v1/sessions/${sessionId}/messages`, messageByLocalId: `/v2/sessions/${sessionId}/messages/by-local-id/failure-row`,
                pending: `/v2/sessions/${sessionId}/pending?includeDiscarded=true`,
            };
            const facts = (body: string) => [...new Set(body.match(/MARK-[A-Z]+|"agentId":"claude"|"planType"|"quotaScope"/g) ?? [])].sort();
            const factsOf = async (token: string, updates: unknown[]) => {
                const found: Record<string, string[]> = { live: facts(JSON.stringify(updates)) };
                for (const [name, url] of Object.entries(urls)) {
                    const { status, body } = await read(url, token);
                    expect(status, `${name} ${body}`).toBe(200);
                    found[name] = facts(body);
                }
                return found;
            };
            const none = { live: [], session: [], turns: [], messages: [], messageByLocalId: [], pending: [] };
            const owned = await factsOf(signed, ownerUpdates);
            for (const found of Object.values(owned)) expect(found).toContain("MARK-PROVIDERCODE");
            expect(owned.live).toEqual(expect.arrayContaining(["MARK-OWNERHOST", "MARK-OWNERPATH", "MARK-OWNERSTATE", "MARK-RUNMODEL", "MARK-RUNPROFILE"]));
            expect(owned.session).toEqual(expect.arrayContaining(["MARK-OWNERHOST", "MARK-OWNERPATH", "MARK-OWNERSTATE",
                "MARK-DISPLAYHOST", "MARK-DISPLAYPATH", "MARK-TEAMFIRST", "MARK-TEAMSECOND", "MARK-TEAMPRIMARY", "MARK-SHAREDMODEL"]));
            const list = await read("/v2/sessions", signed);
            expect(list.status).toBe(200);
            expect(facts(list.body)).toEqual(expect.arrayContaining(["MARK-DISPLAYHOST", "MARK-DISPLAYPATH"]));
            const visitorList = await read("/v2/sessions");
            expect(visitorList.status).toBe(403);
            expect(facts(visitorList.body)).toEqual([]);
            await vi.waitFor(() => {
                const approvalUpdate = approverUpdates.map(update => (update as { body?: { t?: string; metadata?: { value: string } } }).body)
                    .find(body => body?.t === "update-session" && body.metadata?.value.includes(requestId));
                expect(approvalUpdate?.metadata).toBeDefined();
                const state = readSharedMetadataActionConfirmationState(JSON.parse(approvalUpdate!.metadata!.value), 1);
                expect(state?.requests[requestId]).toEqual(approval);
            });
            const visitorFacts = await factsOf(visitor.token, visitorUpdates);

            expect.soft(visitorFacts).toEqual(none);

            // The visitor still learns that the answer failed, and that writing again doesn't help now.
            const reduced = { v: 1, scope: "primary_session", status: "failed", source: "unknown", occurredAt: 1_000,
                code: "answer_failed_for_now", agentTurnId: "native-turn-1" };
            const asVisitor = async (url: string) => JSON.parse((await read(url)).body);
            expect((await asVisitor(urls.session)).session.lastRuntimeIssue).toEqual(reduced);
            expect((await asVisitor(urls.turns)).turns[0].lastRuntimeIssue).toEqual(reduced);
            const { agentTurnId: _notStoredWithPending, ...reducedPending } = reduced;
            const refused = (await asVisitor(urls.pending)).pending.find((row: { localId: string }) => row.localId === "visitor-input");
            expect(refused).toMatchObject({ sentWithLimitedAccess: true, content: content({ role: "user", content: { type: "text", text: "hello" } }),
                deliveryStatus: { status: "blocked", reason: "provider_rejected_before_acceptance", runtimeIssueV1: reducedPending } });
            expect.soft(refused.authorAccountId).toBeNull();
            for (const message of [(await asVisitor(urls.messages)).messages.find((entry: { localId: string }) => entry.localId === "failure-row"),
                (await asVisitor(urls.messageByLocalId)).message]) {
                expect(message.content.v.content.data.message).toBe("The answer failed.");
                expect(message.content.v.meta).toEqual({ source: "runtime", runtimeIssueCode: "answer_failed_for_now", runtimeIssueV1: reduced });
            }
            const visitorSession = (await asVisitor(urls.session)).session;
            expect(visitorSession.metadata).toBe(initialSharedMetadata);
            // Only a visitor who may change the model learns which ones the owner has, in the answer and live.
            expect.soft(visitorSession.ownerMetadata).toEqual({ t: "plain", v: { v: 1, runtime: {} } });
            const chooserSession = JSON.parse((await read(urls.session, chooser.token)).body).session;
            expect.soft(chooserSession.ownerMetadata.v.runtime.sessionModelsV1).toEqual(runtime.sessionModelsV1);
            expect.soft(JSON.stringify(chooserUpdates)).toContain("example-model");
            expect.soft(JSON.stringify(visitorUpdates)).not.toContain("example-model");
            expect.soft(facts(JSON.stringify(chooserUpdates))).toEqual([]);
            expect.soft(visitorSession.agentState).toBeNull();
            expect.soft(visitorSession.displayProjectionV1).toEqual({ v: 1, sourceMetadataVersion: 0, metadataLayoutVersion: 1, shared: sharedDisplay });
            const live = (type: string) => visitorUpdates.map(update => (update as { body?: Record<string, any> }).body).filter(body => body?.t === type);
            expect(live("update-session").map(body => body?.lastRuntimeIssue).filter(Boolean)).toEqual([reduced]);
            expect.soft(live("update-session").map(body => body?.ownerMetadata).filter(Boolean)).toEqual([{ value: { t: "plain", v: { v: 1, runtime: {} } } }]);
            expect(live("new-message").find(body => body?.message.localId === "failure-row")?.message.content.v.meta.runtimeIssueV1).toEqual(reduced);

            // A kept answer never crosses between the two, while each finds their own again.
            for (const url of [urls.session, urls.turns, urls.messages, urls.pending]) {
                const [ownerTag, visitorTag] = [(await read(url, signed)).tag, (await read(url)).tag];
                expect(ownerTag, url).toBeTruthy();
                expect(visitorTag, url).not.toBe(ownerTag);
                expect((await read(url, visitor.token, ownerTag)).status, url).toBe(200);
                expect((await read(url, signed, visitorTag)).status, url).toBe(200);
                expect((await read(url, visitor.token, visitorTag)).status, url).toBe(304);
                expect((await read(url, signed, ownerTag)).status, url).toBe(304);
            }

            // A page that was away connects again, reads what changed and then the rows it missed.
            const visitorAgain = await listen({ token: visitor.token, clientType: "session-scoped", sessionId, clientPurpose: "sync" });
            const changes = await read(`/v2/changes?after=0&limit=200&sessionId=${sessionId}`);
            expect(changes.status, changes.body).toBe(200);
            const missed = await read(`/v1/sessions/${sessionId}/messages?afterSeq=0`);
            expect(missed.status, missed.body).toBe(200);
            expect(missed.body).toContain("answer_failed_for_now");
            expect(facts(JSON.stringify(visitorAgain) + changes.body + missed.body)).toEqual([]);

            // Retained plain Sessions still have their original approval ledger.
            const legacyMetadata = JSON.stringify({ name: "Retained chat", flavor: "codex", path: "/MARK-LEGACYPATH", host: "MARK-LEGACYHOST",
                ...runtime, sessionModelsV1: { ...runtime.sessionModelsV1, provider: "codex" } });
            const legacyState = JSON.stringify({ note: "MARK-LEGACYSTATE",
                requests: { request: { kind: "permission", tool: "Bash", arguments: { command: "pwd" } } } });
            const retained = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: "plain",
                currentStorageState: "hosted", metadataLayoutVersion: 0, metadata: legacyMetadata, agentState: legacyState } });
            const retainedApprover = await createVisitor(false, true, retained.id, true);
            const retainedUrl = `/v2/sessions/${retained.id}?accessProjectionVersion=1`;
            const retainedOwnerRead = await read(retainedUrl, signed);
            expect(retainedOwnerRead.status).toBe(200);
            expect(facts(retainedOwnerRead.body)).toEqual(["MARK-LEGACYHOST", "MARK-LEGACYPATH", "MARK-LEGACYSTATE"]);
            const retainedUpdates = await listen({ token: retainedApprover.token, clientType: "session-scoped", sessionId: retained.id, clientPurpose: "sync" }, retained.id);
            expect(await publishSessionCurrentViewUpdates({ sessionId: retained.id, recipientCursors: [{ accountId: owner.id, cursor: 1 }],
                source: { kind: "legacy_v0", sessionOwnerId: owner.id,
                    metadata: { version: 1, value: legacyMetadata }, agentState: { version: 1, value: legacyState } } })).toEqual({ ok: true });
            const retainedRead = await read(retainedUrl, retainedApprover.token);
            expect(retainedRead.status).toBe(200);
            expect(facts(retainedRead.body)).toEqual([]);
            const retainedSession = JSON.parse(retainedRead.body).session;
            expect(JSON.parse(retainedSession.metadata)).toMatchObject({ summary: { text: "Retained chat" }, sessionModelsV1: runtime.sessionModelsV1 });
            expect(JSON.parse(retainedSession.agentState).requests.request).toMatchObject({ kind: "permission", tool: "Bash" });
            await vi.waitFor(() => {
                const update = JSON.stringify(retainedUpdates);
                expect(update).toContain("Retained chat");
                expect(update).toContain("Example model");
                expect(update).toContain("permission");
                expect(facts(update)).toEqual([]);
            });
            await db.session.update({ where: { id: sessionId }, data: { active: true, lastActiveAt: new Date() } });
            const visitorWakeRead = await read(`${urls.session}&peerWake=1`);
            expect(visitorWakeRead.status, visitorWakeRead.body).toBe(200);
            expect(JSON.parse(visitorWakeRead.body).session).not.toHaveProperty('peerWake');
        } finally {
            for (const socket of sockets) socket.close();
            await io.close();
            await app.close();
        }
    }, 120_000);
});
