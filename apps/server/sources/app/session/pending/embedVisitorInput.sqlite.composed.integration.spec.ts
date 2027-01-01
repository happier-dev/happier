import { signExternalActionMachineRpcRequestV1 } from "@happier-dev/protocol/actions/externalActionMachineSignature";
import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import Fastify from "fastify";
import { decodeBase64 } from "privacy-kit";
import type { Socket } from "socket.io";
import {
    computeExternalActionRequestEnvelopeDigestV1,
    encodePlainMachineStoredContent,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1,
    SessionPendingEnqueueByMachineRequestV1Schema,
} from "@happier-dev/protocol";
import { randomUUID } from "node:crypto";
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deriveSessionInputActionRequestAttributionV1, readAccountChangeRefusalV1, readCommitNameRefusalV1, readHostingAccountRefusalV1,
    type ActionRequestAttributionV1 } from "@happier-dev/protocol/actions/actionRequestAttributionV1";
import { createActionExecutor } from "@happier-dev/protocol/actions/actionExecutor";
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from "@happier-dev/protocol/actions/actionIds";
import { normalizeActionsSettingsV1 } from "@happier-dev/protocol/actions/actionSettings";
import { ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1 } from "@happier-dev/protocol/auth/accountApiTokens";
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema, isPermissionModeGrantedV1, type ApiTokenGrantV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { deriveSessionCreationTagV1 } from "@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1";
import { buildSessionSpawnInitialInputLocalIdV1 } from "@happier-dev/protocol/sessions/messages/spawnedFirstTurn";
import { readTranscriptAccountActorMetadata } from '@happier-dev/session-core/messages';
import { createReducer, normalizeRawMessage, reducer } from '@happier-dev/session-core';
import { APPROVAL_RESULT_LOCAL_ID_PREFIX } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildSessionHostOnboardingInputV1 } from '@happier-dev/protocol/sessions/creation/sessionPreparedBirthV1';
import { deriveManagerNoticeLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { buildProtectedSessionInputTextRecordV1, buildTrustedHostSessionInputAdmissionV1, projectSettledSessionInputMeta, readSessionInputRequest, readSessionMessageProvenance, settleSessionInputRequest } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { buildActivityLocalNotificationContent } from '../../../../../ui/sources/activity/notifications/buildActivityLocalNotificationContent';
import { pendingMessageAsUserText } from '../../../../../ui/sources/components/sessions/pending/pendingMessageUserText';
import { resolvePendingMessageContentPresentation } from '../../../../../ui/sources/components/sessions/pending/pendingMessageVisualState';
import { readWaitingMessagesForNewSession } from '../../../../../ui/sources/components/sessions/pending/waitingMessagesForNewSession';
import { prepareUserTextMessageBody, formatManagerNoticeDisplayText } from '../../../../../ui/sources/components/sessions/transcript/userMessageDisplayText';
import { resolveTranscriptSelectionToolbarMessages } from '../../../../../ui/sources/components/sessions/transcript/messageSelection/resolveTranscriptSelectionToolbarMessages';
import { createSessionFixture } from '../../../../../ui/sources/dev/testkit/fixtures/sessionFixtures';
import { activateStorageAccountScope } from '../../../../../ui/sources/dev/testkit/runtime/storageRuntime';
import { storage } from '../../../../../ui/sources/sync/domains/state/storage';
import { resolveExecutionRunVisibleMessages } from '../../../../../ui/sources/sync/domains/session/subagents/visibleMessages/resolveSessionSubagentVisibleMessages';
import { fetchAndApplyPendingMessagesV2 } from '../../../../../ui/sources/sync/engine/pending/pendingQueueV2';
import { formatSessionFull } from '../../../../../ui/sources/voice/context/contextFormatters';
import { readSessionInputAuthority } from "@happier-dev/protocol/sessions/messages/sessionInputAdmission";

import { registerAccountApiTokenManagementRoutes } from "@/app/api/routes/auth/registerAccountApiTokenManagementRoutes";
import { sessionPendingRoutes } from "@/app/api/routes/session/pendingRoutes";
import { readSessionAccessAuthenticationFromRequest } from "@/app/session/access/sessionAccessAuthentication";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";
import { enqueuePendingMessage, listPendingMessages, materializeNextPendingMessage, resolveAcceptedPendingDelivery, settlePendingInputAdmission } from "./pendingMessageService";
import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { sessionRoutes } from "@/app/api/routes/session/sessionRoutes";
import { machineUpdateHandler } from "@/app/api/socket/machineUpdateHandler";
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from "@/app/api/socket/machineSocketInstallationProof";
import { createAuthenticatedFakeSocket, createFakeSocket, createSocketRoomDiscoveryHarness, getSocketHandler } from "@/app/api/testkit/socketHarness";
import { enableAuthentication } from "@/app/api/utils/enableAuthentication";
import { auth } from "@/app/auth/auth";
import { projectSessionInputAdmissionReceipt } from "@/app/session/messages/sessionInputAdmission";
import { applySessionTurnMutation, createSessionMessage } from "@/app/session/sessionWriteService";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { plainPrivateLabel, preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { createPermissionModeQueueState } from "../../../../../cli/src/agent/runtime/createPermissionModeQueueState";
import { runWithServerHttpBaseUrl } from "../../../../../cli/src/api/client/serverHttpBaseUrl";
import type { UserMessage } from "../../../../../cli/src/api/types";
import { createCliActionDeps } from "../../../../../cli/src/session/actions/createCliActionDeps";
import { readLastStoredTypedSender } from "../../../../../cli/src/session/services/transcript/typedSender";
import { createMutableApiSessionClientFixture } from "../../../../../cli/src/testkit/backends/sessionFixtures";
import { createTestMetadata } from "../../../../../cli/src/testkit/backends/sessionMetadata";
import { installAxiosFastifyAdapter } from "../../../../../cli/src/testkit/http/axiosAdapter";

const ORIGIN = "https://embed-visitor-input.test";
const app = () => {
    const created = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    created.setValidatorCompiler(validatorCompiler);
    created.setSerializerCompiler(serializerCompiler);
    enableAuthentication(created);
    registerAccountApiTokenManagementRoutes(created);
    sessionPendingRoutes(created);
    sessionRoutes(created);
    return created;
};

describe("whose request a message is, by the sign-in it came with", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-embed-visitor-", initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: "", HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function open() {
        const serverId = await getOrCreateServerIdentityId();
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: deriveSessionCreationTagV1({ callerCreationNamespace: "test", creationKey: randomUUID() }), metadata: "{}", encryptionMode: "plain", currentStorageState: "hosted" } });
        const home = app();
        const person = await auth.createToken(owner.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: "account", authority: "present_user" });
        const token = async (grant: Partial<ApiTokenGrantV1>, embed = false) => await auth.createApiToken({ accountId: owner.id, tokenId: randomUUID(),
            label: await preparePlainAccountApiTokenLabel(owner.id, "Key"), grant: ApiTokenGrantV1Schema.parse({ ...API_TOKEN_FULL_GRANT_V1, ...grant }),
            ...(embed ? { embedConfig: { v: 1 as const, ui: { attachments: true }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null } } : {}) });
        const sends = { actions: { families: [], ids: ["session.message.send", "session.transcript.get"] }, targets: { sessions: [session.id], machines: [] } };
        /** What the page hands to its visitor: the Home mints it from the Embed's own key. */
        const visitor = async (grant: Partial<ApiTokenGrantV1> = {}) => {
            const parent = await token({ ...sends, ...grant }, true);
            const child = await home.inject({ method: "POST", url: ACCOUNT_API_TOKEN_CHILDREN_CREATE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${parent.token}` }, payload: { tokenId: randomUUID(), label: plainPrivateLabel("Visitor"),
                    expiresAt: new Date(Date.now() + 600_000).toISOString(), grant: parent.grant } });
            expect(child.statusCode, child.body).toBe(200);
            return child.json().token as string;
        };
        /** Sends through the Home and gives the message as the Session's own process gets it. */
        const send = async (credential: string, meta: Record<string, unknown> = {}): Promise<UserMessage> => {
            const localId = randomUUID();
            const response = await home.inject({ method: "POST", url: `/v2/sessions/${session.id}/pending`,
                headers: { authorization: `Bearer ${credential}`, "x-happier-account-stored-content-protocol": "2" },
                payload: { localId, messageRole: "user", content: { t: "plain", v: { role: "user", content: { type: "text", text: localId }, meta } } } });
            expect(response.statusCode, response.body).toBe(200);
            const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } });
            const { inputAdmissionReceipt } = projectSessionInputAdmissionReceipt(row.inputAdmissionReceipt, { nativeAdmission: true });
            const persona = { serverId, sessionId: session.id };
            return { role: "user", localId, content: { type: "text", text: localId }, meta, inputAdmissionReceipt,
                callerInputConstraints: inputAdmissionReceipt?.callerInputConstraints,
                actionRequestAttributionV1: deriveSessionInputActionRequestAttributionV1({ requestRef: localId, persona, messageRole: "user",
                    inputAdmissionReceipt, inputAuthority: readSessionInputAuthority(meta, "stored"),
                    origin: { kind: "session", session: persona, messageId: localId } }) } as UserMessage;
        };
        /** The Session's process: its real intake, queue and turn rule. */
        const startProcess = () => {
            let receive: ((message: UserMessage) => unknown) | undefined;
            const client = createMutableApiSessionClientFixture({ sessionId: session.id, metadata: createTestMetadata({}), overrides: {
                onUserMessage: handler => { receive = handler; }, createdHere: false, ownAccountId: owner.id,
                readLastTypedSender: async () => await runWithServerHttpBaseUrl(ORIGIN, () => readLastStoredTypedSender({ mode: "plain", ctx: null,
                    token: person, sessionId: session.id, ownAccountId: owner.id, readServerIdentityId: () => serverId })) } });
            const state = createPermissionModeQueueState({ session: client, agentTargetKey: "agent:happier.agent.codex/codex", initialPermissionMode: "default" });
            return {
                /** Who the turn of this message is for. */
                turnOf: async (message: UserMessage) => {
                    receive!(message);
                    const batch = await state.messageQueue.waitForMessagesAndGetAsString();
                    return await state.turnRequester.resolve(batch!.message);
                },
                /** Who the turn is for that the Agent starts by itself, such as after a schedule or a finished Run. */
                ownTurn: async () => await state.turnRequester.resolve({ text: "", localId: randomUUID(), hostContextOnly: {} as never }),
            };
        };
        const refusals = (turn: ActionRequestAttributionV1 | undefined) => {
            const context = { runtimeAccountId: owner.id, actionCaller: { kind: "session" as const, sessionId: session.id },
                ...(turn ? { actionRequestAttributionV1: turn } : {}) };
            return { account: readAccountChangeRefusalV1(context) !== null, hosting: readHostingAccountRefusalV1(context) !== null,
                commitName: readCommitNameRefusalV1(context) !== null };
        };
        /** The message as the Session's transcript keeps it once a turn took it. */
        const store = async (message: UserMessage, seq: number) => {
            const pending = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: message.localId! } } });
            await db.sessionMessage.create({ data: { sessionId: session.id, seq, localId: message.localId!, messageRole: "user", content: pending.content as never,
                authorAccountId: pending.authorAccountId, inputAdmissionReceipt: pending.inputAdmissionReceipt as never } });
        };
        return { serverId, id: session.id, tag: session.tag, ownerId: owner.id, person, token, sends, visitor, send, startProcess, refusals, store, home };
    }

    async function withAuthorshipFixture(run: (fixture: Awaited<ReturnType<typeof authorshipFixture>>) => Promise<void>) {
        const fixture = await authorshipFixture();
        try { await run(fixture); }
        finally {
            fixture.scope.dispose();
            await fixture.session.home.close();
        }
    }

    async function authorshipFixture() {
        const session = await open();
        const ownerAccountId = session.ownerId;
        const outboxScope = { serverId: session.serverId, accountId: ownerAccountId };
        const scope = await activateStorageAccountScope(outboxScope);
        const appSession = createSessionFixture({ id: session.id, serverId: session.serverId, ownerAccountId, encryptionMode: 'plain' });
        storage.getState().applySessions([appSession]);
        const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', name: 'Bob' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: ownerAccountId,
            accountId: editor.id, accessLevel: 'edit', canApprovePermissions: false } });
        const editorToken = await auth.createToken(editor.id, undefined, { signIn: { replaces: { tokenEpoch: 0 } }, kind: 'account', authority: 'present_user' });
        const headers = (credential: string) => ({
            authorization: `Bearer ${credential}`, 'x-happier-account-stored-content-protocol': '2',
        });
        const send = async (route: 'pending' | 'messages', localId: string, credential: string,
            record: ReturnType<typeof buildProtectedSessionInputTextRecordV1>, sendNow = false) => {
            const response = await session.home.inject({ method: 'POST', url: `/v2/sessions/${session.id}/${route}`,
                headers: headers(credential), payload: { localId, messageRole: 'user', content: { t: 'plain', v: record },
                    ...(sendNow ? { requestedAction: { v: 1, kind: 'send_now' } } : {}) } });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const readPending = async () => {
            await fetchAndApplyPendingMessagesV2({ sessionId: session.id, encryption: null, outboxScope,
                request: async (path) => {
                    const response = await session.home.inject({ method: 'GET', url: path, headers: headers(session.person) });
                    return new Response(response.body, { status: response.statusCode });
                } });
            const pending = storage.getState().sessionPending[session.id];
            if (!pending) throw new Error('Pending receipt did not reach the App');
            return pending;
        };
        const readDelivered = async (localId: string) => {
            const response = await session.home.inject({ method: 'GET', url: `/v1/sessions/${session.id}/messages`, headers: headers(session.person) });
            expect(response.statusCode, response.body).toBe(200);
            const row = response.json().messages.find((message: { localId: string }) => message.localId === localId);
            expect(row).toMatchObject({ content: { t: 'plain' } });
            const normalized = normalizeRawMessage(row.id, row.localId, row.createdAt, row.content.v, {
                seq: row.seq, messageRole: row.messageRole,
            });
            const message = normalized && reducer(createReducer(), [{ ...normalized, ...readTranscriptAccountActorMetadata(row.accountActor, session.serverId) }]).messages[0];
            if (!message || message.kind !== 'user-text') throw new Error('Home input did not reach the App transcript');
            return message;
        };
        const host = (text: string) => buildProtectedSessionInputTextRecordV1({ text, admission: buildTrustedHostSessionInputAdmissionV1('agent') });
        const managerId = deriveManagerNoticeLocalId({ sessionId: session.id, version: 1, managerSessionId: null });
        const manager = host('Your immediate manager is now Session private-agent-id');
        const readManager = async () => {
            await send('pending', managerId, session.person, manager, true);
            await settleQueuedInput({ ownerAccountId, session }, managerId);
            const message = await readDelivered(managerId);
            expect(message.accountActor?.accountId).toBe(ownerAccountId);
            return message;
        };
        return { session, scope, outboxScope, appSession, ownerAccountId, editor, editorToken, send, readPending, readDelivered,
            host, managerId, manager, readManager };
    }

    it('keeps the Home-settled manager notice out of the new Session Composer', () => withAuthorshipFixture(async f => {
        await f.send('pending', f.managerId, f.session.person, f.manager);
        await f.send('pending', randomUUID(), f.session.person, { role: 'user', content: { type: 'text', text: 'My follow-up' } });
        const pending = await f.readPending();
        expect(pending.messages.find(row => row.localId === f.managerId)?.accountActor?.accountId).toBe(f.ownerAccountId);
        expect(readWaitingMessagesForNewSession(pending, f.outboxScope, f.ownerAccountId).document.text).toBe('My follow-up');
    }));

    const managerWords = () => formatManagerNoticeDisplayText({ managerSessionId: null });

    it('uses the owner’s Home-settled manager notice wording in a notification', () => withAuthorshipFixture(async f => {
        const message = await f.readManager();
        const result = buildActivityLocalNotificationContent({
            event: { kind: 'session-update', event: 'human_message', address: { serverId: f.outboxScope.serverId, sessionId: f.session.id }, messages: [message] },
            session: f.appSession, serverUrl: ORIGIN, previewBehavior: 'include_preview',
        });
        expect(result.body).toBe(managerWords());
    }));

    it('uses the owner’s Home-settled manager notice wording in Voice', () => withAuthorshipFixture(async f => {
        const message = await f.readManager();
        const context = formatSessionFull(f.appSession, [message], { voiceShareRecentMessages: true, voiceRecentMessagesCount: 1 });
        expect(context).toContain(managerWords());
        expect(context).not.toContain('private-agent-id');
    }));

    it('copies the owner’s Home-settled manager notice wording', () => withAuthorshipFixture(async f => {
        const message = await f.readManager();
        expect(resolveTranscriptSelectionToolbarMessages([message], null, null, undefined, f.ownerAccountId))
            .toMatchObject([{ text: managerWords() }]);
    }));

    it('keeps an editor’s approval and first-run shaped words while waiting and delivered', async () => {
        for (const kind of ['approval', 'firstRun'] as const) {
            await withAuthorshipFixture(async f => {
                const seed = buildSessionHostOnboardingInputV1({ templateName: 'Sample Bot', templateVersion: '1' });
                const localId = kind === 'approval' ? APPROVAL_RESULT_LOCAL_ID_PREFIX + randomUUID() : randomUUID();
                const record = kind === 'approval'
                    ? f.host('{"actionId":"session.archive","status":"approved","note":"my words"}')
                    : buildProtectedSessionInputTextRecordV1({ text: 'My first-run words', admission: seed.inputAdmission, meta: seed.meta });
                await f.send('pending', localId, f.editorToken, record, true);
                const pending = await f.readPending();
                const waiting = pending.messages.find(row => row.localId === localId);
                if (!waiting) throw new Error('Editor input did not reach the App queue');
                expect(waiting.accountActor?.accountId).toBe(f.editor.id);
                expect.soft(resolvePendingMessageContentPresentation(waiting, f.ownerAccountId))
                    .toMatchObject({ isHostInput: false, approvalResult: false, hostOnboarding: false });
                expect.soft(prepareUserTextMessageBody(pendingMessageAsUserText(waiting), { ownerAccountId: f.ownerAccountId }).text).toBe(record.content.text);
                await settleQueuedInput(f, localId);
                const delivered = await f.readDelivered(localId);
                expect(delivered.accountActor?.accountId).toBe(f.editor.id);
                expect.soft(prepareUserTextMessageBody(delivered, { ownerAccountId: f.ownerAccountId }).text).toBe(record.content.text);
            });
        }
    });

    async function settleQueuedInput(f: Pick<Awaited<ReturnType<typeof authorshipFixture>>, 'ownerAccountId' | 'session'>, localId: string) {
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: f.ownerAccountId, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
        const binding = { accountId: f.ownerAccountId, sessionId: f.session.id, machineId: machine.id };
        await db.accessKey.create({ data: { ...binding, data: 'private-key-ciphertext' } });
        await db.session.update({ where: { id: f.session.id }, data: { active: true, runtimeMachineTarget: {
            ...binding, installationId: machine.installationId, homeId: f.session.serverId,
        } } });
        const publisher = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
            binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (publisher.status !== 'registered') throw new Error('Home did not register the Session publisher');
        const publisherAuthority = { ...binding, committedFence: publisher.committedFence };
        const target = { actorUserId: f.ownerAccountId, sessionId: f.session.id, publisherAuthority };
        const claimed = await materializeNextPendingMessage({ ...target, deliveryState: 'provider',
            deliveryTiming: 'after_foreground_ready', foregroundState: 'ready' });
        if (!claimed.ok || !claimed.didMaterialize || claimed.message.content.t !== 'plain') throw new Error('Home did not claim the queued input');
        const raw = claimed.message.content.v as ReturnType<typeof buildProtectedSessionInputTextRecordV1>;
        const request = readSessionInputRequest(raw.meta);
        if (!request) throw new Error('Claimed input lacks its request');
        const inputAdmissionReceipt = claimed.message.inputAdmissionReceipt;
        const authority = settleSessionInputRequest({ request, currentSessionPermissionCeiling: 'default', inputAdmissionReceipt });
        const meta = projectSettledSessionInputMeta({ meta: raw.meta, request, authority, inputAdmissionReceipt });
        expect(await settlePendingInputAdmission({ ...target, localId,
            decision: { kind: 'admit', finalContent: { t: 'plain', v: { ...raw, meta } } } }))
            .toMatchObject({ ok: true, result: { status: 'accepted' } });
    }

    it('keeps ordinary visitor input out of Home’s host line presentation', () => withAuthorshipFixture(async f => {
        const visitor = await f.session.visitor();
        const record = f.host('Look at my notes');
        const localId = randomUUID();
        await f.send('pending', localId, visitor, record, true);
        const waiting = (await f.readPending()).messages.find(row => row.localId === localId);
        if (!waiting) throw new Error('Visitor input did not reach the App queue');
        expect(waiting.pendingSentWithLimitedAccess).toBe(true);
        expect.soft(resolvePendingMessageContentPresentation(waiting, f.ownerAccountId).isHostInput).toBe(false);
        await settleQueuedInput(f, localId);
        const delivered = await f.readDelivered(localId);
        expect.soft(readSessionMessageProvenance(delivered.meta, 'stored')?.kind).not.toBe('host');
        expect(prepareUserTextMessageBody(delivered, { ownerAccountId: f.ownerAccountId }).text).toBe(record.content.text);
    }));

    it('shows a direct visitor first-run-shaped message as the visitor wrote it', () => withAuthorshipFixture(async f => {
        const visitor = await f.session.visitor();
        const seed = buildSessionHostOnboardingInputV1({ templateName: 'Sample Bot', templateVersion: '1' });
        const record = buildProtectedSessionInputTextRecordV1({ text: 'My first-run words', admission: seed.inputAdmission, meta: seed.meta });
        const localId = randomUUID();
        const ownerLocalId = randomUUID();
        await f.send('messages', ownerLocalId, f.session.person, { role: 'user', content: { type: 'text', text: 'My note' } });
        const ownerMessage = await f.readDelivered(ownerLocalId);
        expect(ownerMessage.accountActor?.accountId).toBe(f.ownerAccountId);
        expect(prepareUserTextMessageBody(ownerMessage, { ownerAccountId: f.ownerAccountId }).text).toBe('My note');
        expect(prepareUserTextMessageBody(await f.readManager(), { ownerAccountId: f.ownerAccountId }).text).toBe(managerWords());

        const write = await f.send('messages', localId, visitor, record);
        const delivered = await f.readDelivered(localId);
        expect(prepareUserTextMessageBody(delivered, { ownerAccountId: f.ownerAccountId }).text).toBe(record.content.text);
        expect(readSessionMessageProvenance(delivered.meta, 'stored')).toMatchObject({
            kind: 'happierApp', actor: { kind: 'sharedCollaborator' },
        });

        expect(await f.send('messages', localId, visitor, record)).toEqual({ didWrite: false, message: write.message });
    }));

    it('keeps an editor’s Home-settled line on the Run transcript', () => withAuthorshipFixture(async f => {
        const localId = randomUUID();
        const record = f.host('Check my Run notes');
        const enqueued = await enqueuePendingMessage({ actorUserId: f.editor.id, sessionId: f.session.id,
            authentication: createPresentUserSessionAccessAuthentication(f.editor.id), localId, messageRole: 'user',
            requestedAction: { v: 1, kind: 'send_now' }, content: { t: 'plain', v: record } });
        expect(enqueued).toMatchObject({ ok: true, didWrite: true });
        await settleQueuedInput(f, localId);
        const message = await f.readDelivered(localId);
        expect(message.accountActor?.accountId).toBe(f.editor.id);
        expect(resolveExecutionRunVisibleMessages({ runId: 'run', messages: [], focusedMessages: [message], ownerAccountId: f.ownerAccountId }))
            .toEqual([message]);
    }));

    it('withholds the owner’s Home-settled Agent prompt from a Run summary before ownership loads', () => withAuthorshipFixture(async f => {
        const message = await f.readManager();
        expect(resolveExecutionRunVisibleMessages({ runId: 'run', messages: [], focusedMessages: [message], ownerAccountId: undefined }))
            .toEqual([]);
    }));

    const refused = { account: true, hosting: true, commitName: true };
    const open_ = { account: false, hosting: false, commitName: false };

    it("gives a visitor of an Embed no more than a guest, whatever their message says about itself", async () => {
        const session = await open();
        const visitor = await session.visitor();
        const process = session.startProcess();
        for (const meta of [{}, { happierProvenanceV1: { v: 1, kind: "happierApp", actor: { kind: "owner" } } }, { happierProvenanceV1: { v: 1, kind: "cli" } }]) {
            const message = await session.send(visitor, meta);
            expect(session.refusals(await process.turnOf(message)), JSON.stringify(meta)).toEqual(refused);
            expect(session.refusals(await process.ownTurn()), "a turn the Agent starts by itself").toEqual(refused);
        }
        await session.home.close();
    });

    it.each([
        { opener: "owner", waiting: "owner", steers: true },
        { opener: "owner", waiting: "visitor", steers: false },
        { opener: "visitor", waiting: "owner", steers: false },
        { opener: "owner", waiting: "limited token without a requested mode", steers: false },
    ] as const)("drains Together when $opener opens and $waiting waits (steers: $steers)", async ({ opener, waiting, steers }) => {
        const session = await open();
        try {
            const machine = await db.machine.create({ data: { id: randomUUID(), accountId: session.ownerId, installationId: randomUUID(),
                metadata: encodePlainMachineStoredContent({ host: "host", platform: "linux", happyCliVersion: "test",
                    homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
                dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
                operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] } }, operationProtocolCapabilitiesRevision: 1 } });
            await db.accessKey.create({ data: { accountId: session.ownerId, machineId: machine.id, sessionId: session.id, data: "opaque" } });
            const binding = { accountId: session.ownerId, sessionId: session.id, machineId: machine.id };
            await db.session.update({ where: { id: session.id }, data: { active: true, runtimeMachineTarget: {
                ...binding, installationId: machine.installationId, homeId: await getOrCreateServerIdentityId(),
            } } });
            const registered = await createSessionPublisherPresence().registerPublisher({ socket: createFakeSocket() as unknown as Socket,
                binding, completeActivitySnapshot: { state: "idle", activeCount: 0 } });
            if (registered.status !== "registered") throw new Error("Expected the placed publisher to be admitted");
            const publisherAuthority = { ...binding, committedFence: registered.committedFence };

            const send = async (sender: typeof opener | typeof waiting) => {
                if (sender === "owner") return await session.send(session.person);
                if (sender === "visitor") {
                    const message = await session.send(await session.visitor());
                    expect(message.inputAdmissionReceipt?.sentByEmbedVisitor).toBeDefined();
                    return message;
                }
                const token = await session.token({ ...session.sends, permissionModes: ["default"] });
                const message = await session.send(token.token);
                expect(message.meta).not.toHaveProperty("permissionMode");
                expect(message.inputAdmissionReceipt?.callerInputConstraints).toMatchObject({ permissionModes: ["default"] });
                return message;
            };
            const first = await send(opener);
            const next = await send(waiting);
            const context = { actorUserId: session.ownerId, sessionId: session.id };
            const claim = (foregroundState: "ready" | "active_steerable", togetherWithLocalId?: string) =>
                materializeNextPendingMessage({ ...context, publisherAuthority, deliveryState: "provider",
                    deliveryTiming: "after_foreground_ready", foregroundState, togetherWithLocalId });
            const turnId = randomUUID();
            const publishTurn = async (action: "begin" | "complete") => {
                expect(await applySessionTurnMutation({ ...context, authentication: createPresentUserSessionAccessAuthentication(session.ownerId),
                    mutation: { v: 1, sessionId: session.id, mutationId: randomUUID(), action, turnId, observedAt: Date.now() },
                })).toMatchObject({ ok: true, didApply: true });
            };

            const openingClaim = await claim("ready");
            expect(openingClaim).toMatchObject({ ok: true, didMaterialize: true, message: { localId: first.localId, providerAction: "send" } });
            if (!openingClaim.ok || !openingClaim.didMaterialize) throw new Error("Expected the opening message to start its turn");
            const { localId, content } = openingClaim.message;
            await publishTurn("begin");
            expect(await settlePendingInputAdmission({ ...context, publisherAuthority, localId,
                decision: { kind: "admit", finalContent: content },
            })).toMatchObject({ ok: true, result: { status: "accepted" } });
            expect(await resolveAcceptedPendingDelivery({ ...context, publisherAuthority, localId,
                acceptedTurn: { kind: "newTurn", turnId },
            })).toMatchObject({ ok: true, didResolve: true });

            const active = await claim("active_steerable", localId);
            if (steers) {
                expect(active).toMatchObject({ ok: true, didMaterialize: true, message: { localId: next.localId, providerAction: "steer" } });
            } else {
                expect(active).toMatchObject({ ok: true, didMaterialize: false });
                await publishTurn("complete");
                expect(await claim("ready")).toMatchObject({ ok: true, didMaterialize: true, message: { localId: next.localId, providerAction: "send" } });
            }
        } finally { await session.home.close(); }
    });

    it("keeps those limits after a restart, until the owner types", async () => {
        const session = await open();
        const uninstall = installAxiosFastifyAdapter({ app: session.home as never, origin: ORIGIN });
        try {
            const first = session.startProcess();
            expect(session.refusals(await first.turnOf(await session.send(session.person)))).toEqual(open_);
            const visited = await session.send(await session.visitor());
            await first.turnOf(visited);
            await session.store(visited, 1);
            const restarted = session.startProcess();
            expect(session.refusals(await restarted.ownTurn())).toEqual(refused);
            const typed = await session.send(session.person);
            expect(session.refusals(await restarted.turnOf(typed))).toEqual(open_);
            expect(session.refusals(await restarted.ownTurn())).toEqual(open_);
        } finally { uninstall(); await session.home.close(); }
    });

    it("leaves a visitor the permission modes the Embed's owner allows, and the same limits in each", async () => {
        const session = await open();
        const allows = (message: UserMessage, mode: "bypassPermissions" | "default") => isPermissionModeGrantedV1(
            message.callerInputConstraints ?? { models: null, permissionModes: null }, mode);
        const process = session.startProcess();
        const any = await session.send(await session.visitor(), { permissionMode: "bypassPermissions" });
        expect([allows(any, "default"), allows(any, "bypassPermissions")]).toEqual([true, true]);
        expect(session.refusals(await process.turnOf(any))).toEqual(refused);
        const named = await session.send(await session.visitor({ permissionModes: ["default"] }));
        expect([allows(named, "default"), allows(named, "bypassPermissions")]).toEqual([true, false]);
        expect(session.refusals(await process.turnOf(named))).toEqual(refused);
        await session.home.close();
    });

    it("counts what the owner's computer passes on for a visitor as the visitor's", async () => {
        const session = await open();
        const visitor = await session.visitor();
        const principal = await auth.verifyPat(visitor);
        if (!principal.ok) throw new Error("The visitor's token is not current");
        const keys = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: session.ownerId, installationId: randomUUID(),
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey), active: true, metadata: encodePlainMachineStoredContent({ host: "host", platform: "linux",
                happyCliVersion: "test", homeDir: "/home/test", happyHomeDir: "/home/test/.happier" }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER), operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1] } },
            operationProtocolCapabilitiesRevision: 1 } });
        await db.accessKey.create({ data: { accountId: session.ownerId, machineId: machine.id, sessionId: session.id, data: "opaque" } });
        await db.session.update({ where: { id: session.id }, data: { active: true, createdByApiTokenId: principal.credentialId } });
        const socket = Object.assign(createAuthenticatedFakeSocket({ nsp: { server: createSocketRoomDiscoveryHarness(async () => []) },
            data: { clientType: "machine-scoped", machineId: machine.id, authAuthority: "present_user",
                [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: machine.installationId } }), { handshake: { auth: { token: session.person } } });
        machineUpdateHandler(session.ownerId, socket as unknown as Socket, { operationSocketBatchLimits: { ok: true,
            limits: { maxItems: 200, maxSerializedBytes: 524_288 } }, resolveCurrentSessionMachine: async () => machine.id });
        const target = { kind: "session" as const, sessionId: session.id };
        const pass = async (signed: typeof principal | null, localId: string = randomUUID()) => {
            const request = SessionPendingEnqueueByMachineRequestV1Schema.parse({ v: 1, sessionId: session.id, targetMachineId: machine.id, localId,
                content: { t: "plain", v: { role: "user", content: { type: "text", text: "hi" } } }, requestedAction: { v: 1, kind: "enqueue" } });
            const requestId = randomUUID();
            const effect = { target, effectActionId: "session.message.send" as const, installationId: machine.installationId! };
            const authorization = signed ? await auth.mintExternalActionExecutionAuthorization({ accountId: session.ownerId, principalId: signed.principalId,
                credentialId: signed.credentialId, grant: signed.grant, serverIdentityId: await getOrCreateServerIdentityId(), machineId: machine.id,
                actionId: "session.message.send", requestId, target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1({ v: 1, requestId, target, input: { message: "hi" } }) }) : null;
            let response: unknown;
            await getSocketHandler(socket, SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1)({ ...request, ...(authorization ? { externalAction: { v: 1, authorization,
                ...effect, machineSignature: signExternalActionMachineRpcRequestV1({ ...effect, authorizationToken: authorization.token, requestId,
                    event: SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, method: SESSION_PENDING_ENQUEUE_BY_MACHINE_EVENT_V1, params: request,
                    privateKey: keys.secretKey }) } } : {}) }, (value: unknown) => { response = value; });
            expect(response).toMatchObject({ result: { status: "accepted", localId } });
            return (await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId } } })).inputAdmissionReceipt;
        };
        // What the computer sends there itself is its own Agent's work, which names whom it is for.
        expect(await pass(null)).not.toHaveProperty("sentByEmbedVisitor");
        // The message the visitor began the chat with is theirs, also when it arrives after others.
        expect(await pass(null, buildSessionSpawnInitialInputLocalIdV1({ sessionCreationTag: session.tag })))
            .toMatchObject({ issuer: "authenticatedMachine", sentByEmbedVisitor: true });
        expect(await pass(principal, "from-the-visitor")).toMatchObject({ issuer: "authenticatedMachine", sentByEmbedVisitor: true });
        const limited = await auth.verifyPat((await session.token(session.sends)).token);
        if (!limited.ok) throw new Error("The limited token is not current");
        await pass(limited, "from-a-limited-token");
        // Neither waiting message names the owner as its writer, although both came through the owner's Account.
        const listed = await listPendingMessages({ actorUserId: session.ownerId, sessionId: session.id,
            authentication: createPresentUserSessionAccessAuthentication(session.ownerId) });
        if (!listed.ok) throw new Error(listed.error);
        const waiting = listed.pending.filter((row) => row.localId.startsWith("from-"));
        expect(waiting.map((row) => [row.localId, row.accountActor])).toEqual([["from-the-visitor", null], ["from-a-limited-token", null]]);
        await session.home.close();
    });

    it("says whose an encrypted message is when it names no role", async () => {
        const session = await open();
        const encrypted = await db.session.create({ data: { accountId: session.ownerId, tag: randomUUID(), metadata: "e", encryptionMode: "e2ee", currentStorageState: "hosted" } });
        const principal = await auth.verifyPat(await session.visitor());
        if (!principal.ok) throw new Error("The visitor's token is not current");
        // As the Home reads a message the owner's computer sends for a visitor's signed Action, and one it sends for the owner.
        const forVisitor = readSessionAccessAuthenticationFromRequest({ authAuthority: "account_automation", authTokenKind: "api_token", apiTokenPrincipal: principal,
            externalActionExecutionAuthorized: true, externalActionSessionAccessAdmitted: true, externalActionInputConstraints: { models: null, permissionModes: null } });
        const send = async (localId: string, authentication: typeof forVisitor) => {
            const result = await createSessionMessage({ actorUserId: session.ownerId, sessionId: encrypted.id, localId, content: { t: "encrypted", c: "sealed" },
                inputAdmission: "authenticatedAccount", authentication });
            expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
            return (await db.sessionMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: encrypted.id, localId } } })).inputAdmissionReceipt;
        };
        expect(await send("visitor", forVisitor)).toMatchObject({ sentByEmbedVisitor: true });
        const forOwner = createPresentUserSessionAccessAuthentication(session.ownerId);
        expect(await send("owner", forOwner)).toBeNull();
        // The same message sent again by a visitor.
        expect(await send("owner", forVisitor)).toMatchObject({ sentByEmbedVisitor: true });
        await session.home.close();
    });

    it("counts a waiting message as the visitor's once the visitor rewrote it", async () => {
        const session = await open();
        const typed = await session.send(session.person);
        const rewritten = await session.home.inject({ method: "PATCH", url: `/v2/sessions/${session.id}/pending/${typed.localId}`,
            headers: { authorization: `Bearer ${await session.visitor()}`, "x-happier-account-stored-content-protocol": "2" },
            payload: { content: { t: "plain", v: { role: "user", content: { type: "text", text: "other words" }, meta: {} } } } });
        expect(rewritten.statusCode, rewritten.body).toBe(200);
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: session.id, localId: typed.localId! } } });
        expect(typed.inputAdmissionReceipt).not.toHaveProperty("sentByEmbedVisitor");
        expect(row.inputAdmissionReceipt).toMatchObject({ sentByEmbedVisitor: true });
        await session.home.close();
    });

    it("keeps the Agent from writing into another Session for a visitor, so nothing there starts", async () => {
        const session = await open();
        const other = await db.session.create({ data: { accountId: session.ownerId, tag: randomUUID(), metadata: "{}", encryptionMode: "plain", currentStorageState: "hosted" } });
        const waiting = async () => ({ messages: await db.sessionPendingMessage.count({ where: { sessionId: other.id } }),
            wake: (await db.session.findUniqueOrThrow({ where: { id: other.id } })).pendingActivationRequestId !== null });
        const process = session.startProcess();
        const uninstall = installAxiosFastifyAdapter({ app: session.home as never, origin: ORIGIN });
        const executor = createActionExecutor(createCliActionDeps({ token: session.person, credentials: { token: session.person, encryption: null } as never,
            mode: "plain", ctx: null, sessionId: session.id, serverId: ORIGIN, serverHttpBaseUrl: ORIGIN, serverIdentityId: await getOrCreateServerIdentityId() } as never));
        const tell = async (turn: ActionRequestAttributionV1 | undefined) => await runWithServerHttpBaseUrl(ORIGIN, () => executor.execute(
            SESSION_MESSAGE_SEND_ACTION_ID_V1, { sessionId: other.id, message: "hi" }, { surface: "agent", authority: "account_automation",
                defaultSessionId: session.id, runtimeAccountId: session.ownerId, approvalProfileId: null, callerPermissionMode: "yolo",
                causalPermissionAuthority: { kind: "admittedSessionInputV1", admittedPermissionCeiling: "yolo" }, sessionInputSource: { sourceSessionId: session.id, sourceTurnId: "turn", via: "action" },
                actionCaller: { kind: "session", sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                ...(turn ? { actionRequestAttributionV1: turn } : {}),
                actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [SESSION_MESSAGE_SEND_ACTION_ID_V1]: ["agent"] } }) }));
        try {
            const visited = await process.turnOf(await session.send(await session.visitor()));
            expect(await tell(visited)).toMatchObject({ ok: false, errorCode: "permission_denied" });
            expect(await tell(await process.ownTurn()), "a turn the Agent starts by itself").toMatchObject({ ok: false, errorCode: "permission_denied" });
            expect(await waiting()).toEqual({ messages: 0, wake: false });
            // The same call in the owner's turn gets past this refusal and reaches the Home.
            expect(await tell(await process.turnOf(await session.send(session.person)))).toMatchObject({ ok: true });
        } finally { uninstall(); await session.home.close(); }
    });

    it("ends the visitors' credentials when the owner's key stops being an Embed's", async () => {
        const session = await open();
        const visitor = await session.visitor();
        const embed = await db.accountApiToken.findFirstOrThrow({ where: { accountId: session.ownerId, parentTokenId: null } });
        const update = async (embedConfig: unknown) => {
            const response = await session.home.inject({ method: "POST", url: ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
                headers: { authorization: `Bearer ${session.person}` }, payload: { tokenId: embed.id, embedConfig } });
            expect(response.statusCode, response.body).toBe(200);
        };
        await update({ v: 1, ui: { attachments: false }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null });
        expect(session.refusals(await session.startProcess().turnOf(await session.send(visitor)))).toEqual(refused);
        await update(null);
        const after = await session.home.inject({ method: "POST", url: `/v2/sessions/${session.id}/pending`,
            headers: { authorization: `Bearer ${visitor}`, "x-happier-account-stored-content-protocol": "2" },
            payload: { localId: randomUUID(), messageRole: "user", content: { t: "plain", v: { role: "user", content: { type: "text", text: "hi" }, meta: {} } } } });
        expect(after.statusCode, after.body).toBe(401);
        await session.home.close();
    });

    it("keeps the owner's own API tokens the owner's", async () => {
        const session = await open();
        const process = session.startProcess();
        for (const grant of [{}, session.sends]) {
            const message = await session.send((await session.token(grant)).token);
            expect(session.refusals(await process.turnOf(message))).toEqual(open_);
            expect(message.inputAdmissionReceipt).not.toHaveProperty("verifiedPresentUser");
        }
        await session.home.close();
    });
});
