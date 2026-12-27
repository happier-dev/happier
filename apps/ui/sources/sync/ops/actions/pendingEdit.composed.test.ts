import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readApprovalExecutionFailure } from '@happier-dev/protocol/approvals/approvalExecutionFailure';
import { t } from '@/text';
import { createDeferred, createSessionFixture, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainSessionByIdResponseFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { SessionPendingMessageComposerAdmissionPrepareResponseV1Schema, type SessionPendingMessageComposerAdmissionPrepareResponseV1 } from '@happier-dev/protocol/sessions/userMessageRpc';
import { ActionsSettingsV1Schema, normalizeActionsSettingsV1, setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { describeApprovalActionFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { readActionApprovalReview } from '@/components/approvals/actionApprovalReview';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import {
    assertSessionInputAdmissionReceiptForRequest,
    buildProtectedSessionInputTextRecordV1,
    buildTrustedHostSessionInputAdmissionV1,
    readSessionInputRequest,
    requiresAuthenticatedMachineAdmissionForSessionInput,
} from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ confirmResult: true }).module);
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let prepareGate: ReturnType<typeof createDeferred<void>> | undefined;
let prepareStarted: ReturnType<typeof createDeferred<void>>;
let preparedLocalId: string;
let rejectPreparation = false;
let includeCleanup = false;
let failSettlement = false;
let preparedMedia: Pick<Extract<SessionPendingMessageComposerAdmissionPrepareResponseV1, { ok: true }>, 'stagedMediaHandles' | 'stagedMediaReleaseIntents' | 'sessionMediaMetadata' | 'sessionAttachmentMetadata'> | undefined;
const settlement: string[] = [];
const acceptedFacts: unknown[] = [];
const patchBodies: unknown[] = [];
const abandonments: string[] = [];
installDisconnectedServerSocketBoundary(socket => {
    configureConnectedServerSocketBoundary(socket);
    socket.timeout = vi.fn<typeof socket.timeout>(() => socket);
    // The daemon RPC is an external process boundary. Admission and Pending writing stay real.
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event, payload: unknown) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (!payload || typeof payload !== 'object') throw new Error('Missing RPC request');
        const method = Reflect.get(payload, 'method');
        const input = Reflect.get(payload, 'params');
        if (typeof method !== 'string' || !input || typeof input !== 'object') throw new Error('Invalid RPC request');
        if (method.endsWith(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_PREPARE_V1)) {
            preparedLocalId = String(Reflect.get(input, 'localId'));
            prepareStarted.resolve(undefined);
            await prepareGate?.promise;
            return { ok: true, result: SessionPendingMessageComposerAdmissionPrepareResponseV1Schema.parse(rejectPreparation
                ? { ok: false, errorCode: 'composer_attachment_unavailable', error: 'composer_attachment_unavailable' }
                : { ok: true, text: Reflect.get(input, 'text'), structuredInput: preparedMedia?.sessionAttachmentMetadata ? { v: 1 } : Reflect.get(input, 'structuredInput'),
                    stagedMediaHandles: [], ...preparedMedia, ...(includeCleanup ? { sessionMediaCleanup: {
                        workingDirectory: '/repo', createdWorkspaceRelativePaths: ['.happier/uploads/pending.png'],
                    } } : {}) }) };
        }
        if (method.endsWith(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ACCEPTED_V1)) {
            settlement.push(String(Reflect.get(input, 'localId')));
            acceptedFacts.push(input);
            return { ok: true, result: { ok: !failSettlement } };
        }
        if (method.endsWith(SESSION_RPC_METHODS.SESSION_PENDING_MESSAGE_COMPOSER_ADMISSION_ABANDONED_V1)) {
            abandonments.push(String(Reflect.get(input, 'localId')));
            return { ok: true, result: { ok: true } };
        }
        throw new Error(`Unexpected RPC method ${method}`);
    });
});
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { Modal } = await import('@/modal');
const { presentApprovalFailureOutcome } = await import('@/components/tools/shell/approvals/approvalFailureOutcome');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { executePendingMessageEditWithActionApproval } = await import('@/components/sessions/composer/pendingMessageEditAction');
const { createPendingMessageComposerDocumentOwner } = await import('@/components/sessions/composer/pendingMessageComposerDocumentOwner');
const { createUiClientActionReverseHandler } = await import('./clientActionReverseDispatch');
const { createClientActionReverseDispatcher } = await import('../../../../../cli/src/session/actions/clientActionReverseDispatch');
let serverId: string;
let serverIdentityId: string;
const path = '/v2/sessions/pending-edit-session/pending/queued-input';
const issuedAttachmentSelection = { v: 1 as const, sessionAttachments: [
    { v: 1 as const, sessionId: 'pending-edit-session', id: 'issued-file' },
] };

beforeEach(async () => {
    await homes.reset();
    await loadSyncSingletonForTests();
    // Session and Account state is keyed by the saved Home profile. Protocol identity
    // is always read through its canonical resolver, even when this adopted fixture's
    // profile id currently equals its portable identity.
    serverId = resolveServerProfileScopeIdForIdentifier(await homes.addHome({ name: 'Pending Home', serverUrl: 'https://pending-edit.test',
        serverIdentityId: 'srv_pending_edit', accountId: 'pending-owner' }));
    serverIdentityId = resolvePortableServerIdentityForRoutingId(serverId) ?? (() => { throw new Error('Expected portable Pending Home identity'); })();
    expect(serverIdentityId).toBe('srv_pending_edit');
    const scope = { serverId, accountId: 'pending-owner' };
    storage.getState().activateProfileScope(scope);
    await storage.getState().activateSettingsScope(scope);
    storage.getState().activateSessionLocalStateScope(scope);
    vi.mocked(Modal.confirm).mockReset().mockResolvedValue(true);
    prepareGate = undefined;
    prepareStarted = createDeferred<void>();
    preparedLocalId = '';
    rejectPreparation = false;
    includeCleanup = false;
    failSettlement = false;
    preparedMedia = undefined;
    settlement.length = 0;
    acceptedFacts.length = 0;
    patchBodies.length = 0;
    abandonments.length = 0;
    const session = createSessionFixture({ id: 'pending-edit-session', serverId, encryptionMode: 'plain',
        metadata: { path: '/repo', host: 'machine', machineId: 'pending-machine', flavor: 'claude' } });
    storage.setState({ sessions: { [session.id]: session } });
    homes.answer(serverId, `GET /v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
    storage.getState().upsertPendingMessage(session.id, { id: 'queued-input', localId: 'queued-input', text: 'Before',
        source: 'server_pending', deliveryStatus: 'accepted', pendingOutboxScope: scope,
        createdAt: 1, updatedAt: 1, rawRecord: { role: 'user', content: { type: 'text', text: 'Before' }, meta: {} } });
    homes.answer(serverId, `PATCH ${path}`, { select: input => {
        patchBodies.push(input);
        return { body: { ok: true, localId: input && typeof input === 'object'
            ? Reflect.get(input, 'replacementLocalId') ?? 'queued-input' : 'queued-input' } };
    } });
});
afterEach(async () => { prepareGate?.resolve(undefined); await standardCleanup(); await homes.reset(); });

describe('Pending content edit Action composition', () => {
    it('reauthors a same-account UI Action Pending edit without retaining its machine-only action cause', async () => {
        const actionCause = materializeActionRequestAttributionV1({
            requestRef: 'queued-input',
            requester: { serverId: serverIdentityId, accountId: 'pending-owner' },
            persona: { serverId: serverIdentityId, sessionId: 'pending-edit-session' },
            origin: null,
        });
        const originalAdmission = buildTrustedHostSessionInputAdmissionV1('ui', actionCause);
        const originalRequest = {
            ...originalAdmission.request,
            permission: { requestedPermissionCeiling: 'safe-yolo' as const },
            replyIntent: { mode: 'wait' as const },
        };
        expect(requiresAuthenticatedMachineAdmissionForSessionInput(originalRequest)).toBe(true);
        storage.getState().upsertPendingMessage('pending-edit-session', {
            id: 'queued-input', localId: 'queued-input', text: 'Before', source: 'server_pending', deliveryStatus: 'accepted',
            pendingOutboxScope: { serverId, accountId: 'pending-owner' }, createdAt: 1, updatedAt: 1,
            rawRecord: buildProtectedSessionInputTextRecordV1({
                text: 'Before',
                admission: { ...originalAdmission, request: originalRequest },
                meta: { finding: { id: 'finding-1' } },
            }),
        });

        const result = await createDefaultActionExecutor().execute(ActionIdSchema.parse('session.pending.edit'), {
            sessionId: 'pending-edit-session', localId: 'queued-input', text: 'Edited Finding brief', structuredInput: { v: 1 },
        }, { surface: 'ui', authority: 'present_user', serverId });

        expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(patchBodies).toHaveLength(1);
        const patch = patchBodies[0];
        if (!patch || typeof patch !== 'object') throw new Error('Expected Pending PATCH body');
        const content = Reflect.get(patch, 'content');
        if (!content || typeof content !== 'object' || Reflect.get(content, 't') !== 'plain') throw new Error('Expected plain Pending content');
        const record = Reflect.get(content, 'v');
        if (!record || typeof record !== 'object') throw new Error('Expected Pending raw record');
        const request = readSessionInputRequest(Reflect.get(record, 'meta'));
        expect(request).toMatchObject({
            v: 1,
            producer: 'happierApp',
            caller: { kind: 'host' },
            permission: { requestedPermissionCeiling: 'safe-yolo' },
            replyIntent: { mode: 'wait' },
        });
        expect(request?.actionRequestAttributionV1).toBeUndefined();
        expect(request).not.toBeNull();
        expect(requiresAuthenticatedMachineAdmissionForSessionInput(request!)).toBe(false);
        expect(() => assertSessionInputAdmissionReceiptForRequest({
            request: request!,
            inputAdmissionReceipt: {
                v: 1,
                issuer: 'authenticatedAccount',
                actorAccountId: 'pending-owner',
                sessionRelationship: 'owner',
                verifiedPresentUser: true,
            },
        })).not.toThrow();
    });

    it.each([
        {
            name: 'a foreign Action requester',
            requester: { serverId: () => serverIdentityId, accountId: 'other-account' },
        },
        {
            name: 'a cross-Home Action requester',
            requester: { serverId: () => 'other-home', accountId: 'pending-owner' },
        },
        {
            name: 'a different Session persona',
            requester: { serverId: () => serverIdentityId, accountId: 'pending-owner' },
            persona: { serverId: () => serverIdentityId, sessionId: 'other-session' },
        },
        {
            name: 'an independent machine-only source context',
            requester: { serverId: () => serverIdentityId, accountId: 'pending-owner' },
            sourceSession: { sourceSessionId: 'source-session', sourceTurnId: 'source-turn', via: 'action' as const },
        },
    ])('refuses to rewrite Pending input with $name', async ({ requester, persona, sourceSession }) => {
        const actionCause = materializeActionRequestAttributionV1({
            requestRef: 'queued-input',
            requester: { serverId: requester.serverId(), accountId: requester.accountId },
            persona: persona
                ? { serverId: persona.serverId(), sessionId: persona.sessionId }
                : { serverId: serverIdentityId, sessionId: 'pending-edit-session' },
            origin: null,
        });
        const originalAdmission = buildTrustedHostSessionInputAdmissionV1('ui', actionCause);
        const originalRequest = sourceSession
            ? {
                ...originalAdmission.request,
                // Source correlations belong only to the machine-admitted
                // Session producer; a happierApp request with this field is
                // intentionally rejected by the Protocol schema.
                producer: 'sessionAction' as const,
                sourceSession,
            }
            : originalAdmission.request;
        expect(requiresAuthenticatedMachineAdmissionForSessionInput(originalRequest)).toBe(true);
        const rawRecord = buildProtectedSessionInputTextRecordV1({
            text: 'Before',
            admission: { ...originalAdmission, request: originalRequest },
        });
        expect(readSessionInputRequest(rawRecord.meta)).not.toBeNull();
        storage.getState().upsertPendingMessage('pending-edit-session', {
            id: 'queued-input', localId: 'queued-input', text: 'Before', source: 'server_pending', deliveryStatus: 'accepted',
            pendingOutboxScope: { serverId, accountId: 'pending-owner' }, createdAt: 1, updatedAt: 1,
            rawRecord,
        });

        const result = await createDefaultActionExecutor().execute(ActionIdSchema.parse('session.pending.edit'), {
            sessionId: 'pending-edit-session', localId: 'queued-input', text: 'Edited source-shaped input', structuredInput: { v: 1 },
        }, { surface: 'ui', authority: 'present_user', serverId });

        expect(result).toMatchObject({ ok: false, errorCode: 'session_input_untrusted_assertion' });
        expect(patchBodies).toEqual([]);
        expect(storage.getState().sessionPending['pending-edit-session']?.messages).toMatchObject([
            { localId: 'queued-input', text: 'Before' },
        ]);
    });

    it.each([false, true])('keeps the target-issued upload descriptor in the edited Pending content (retained=%s)', async retained => {
        const envelope = { kind: 'attachments.v1' as const, payload: { attachments: [{
            id: 'tray-file', name: 'notes.txt', path: '.happier/uploads/messages/input/issued-notes.txt',
            sizeBytes: 42, sha256: 'a'.repeat(64),
            attachmentHandle: { v: 1 as const, sessionId: 'pending-edit-session', id: 'issued-file' },
        }] } };
        preparedMedia = { stagedMediaHandles: [], sessionAttachmentMetadata: { key: 'happier', envelope } };
        const sibling = { kind: 'context.v1', payload: { source: 'preserved' } };
        if (retained) storage.getState().upsertPendingMessage('pending-edit-session', {
            id: 'queued-input', localId: 'queued-input', text: 'Before', source: 'server_pending', deliveryStatus: 'accepted',
            pendingOutboxScope: { serverId, accountId: 'pending-owner' }, createdAt: 1, updatedAt: 1,
            rawRecord: { role: 'user', content: { type: 'text', text: 'Before' }, meta: {
                happier: sibling, happierAttachments: { ...envelope, payload: { attachments: [{
                    ...envelope.payload.attachments[0], path: '.happier/uploads/messages/input/previous-notes.txt',
                }] } },
            } },
        });
        const result = await createDefaultActionExecutor().execute(ActionIdSchema.parse('session.pending.edit'), {
            sessionId: 'pending-edit-session', localId: 'queued-input', text: '[notes](happier-ref:attachment:tray-file)', structuredInput: issuedAttachmentSelection,
        }, { surface: 'ui', authority: 'present_user', serverId });
        expect(result).toMatchObject({ ok: true, result: { status: 'accepted' } });
        expect(patchBodies).toMatchObject([{ content: { t: 'plain', v: { meta: retained
            ? { happier: sibling, happierAttachments: envelope } : { happier: envelope } } } }]);
        if (retained) expect(preparedLocalId).toBe('queued-input');
        else expect(preparedLocalId).not.toBe('queued-input');
        expect(settlement).toEqual([preparedLocalId]);
    });

    it.each([
        { retired: false, confirmed: true },
        { retired: true, confirmed: true },
        { retired: false, confirmed: false },
    ])('retains the original editor across in-place Ask confirmation (retired=$retired, confirmed=$confirmed)', async ({ retired, confirmed }) => {
        await homes.setActionPolicy(serverId, 'session.pending.edit', 'ui', 'ask');
        const entered = createDeferred<void>();
        const answer = createDeferred<boolean>();
        vi.mocked(Modal.confirm).mockImplementationOnce(() => { entered.resolve(); return answer.promise; });
        const cancellation = new AbortController();
        let editorCurrent = true;
        const pending = executePendingMessageEditWithActionApproval({
            input: { sessionId: 'pending-edit-session', localId: 'queued-input', text: 'Approved content', structuredInput: { v: 1 } },
            context: { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: 'pending-owner' },
            scope: { serverId, accountId: 'pending-owner' }, isCurrent: () => editorCurrent,
            registerApproval: () => { throw new Error('Own UI Ask unexpectedly created an approval Artifact'); }, signal: cancellation.signal,
        });
        try {
            const observed = await Promise.race([entered.promise.then(() => 'waiting'), pending.then(() => 'returned')]);
            expect(observed).toBe('waiting');
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
            expect(homes.requestsFor(path)).toEqual([]);
            expect(preparedLocalId).toBe('');
            expect(storage.getState().sessionPending['pending-edit-session']?.messages[0]?.text).toBe('Before');
            if (retired) editorCurrent = false;
            answer.resolve(confirmed);
            const accepted = confirmed && !retired;
            expect(await pending).toMatchObject({ status: accepted ? 'accepted' : 'rejected' });
            expect(homes.requestsFor(path)).toHaveLength(accepted ? 1 : 0);
            expect(storage.getState().sessionPending['pending-edit-session']?.messages[0]?.text).toBe(accepted ? 'Approved content' : 'Before');
            expect(homes.artifacts(serverId).list()).toHaveLength(0);
        } finally { answer.resolve(false); cancellation.abort(); await pending; }
    });
    it.each(['ui', 'mcp'] as const)('edits through %s admission, the existing Pending writer, and post-accept settlement', async surface => {
        const actionId = ActionIdSchema.parse('session.pending.edit');
        const attachment = { v: 1 as const, instanceId: 'image-42', attachment: { pluginId: 'acme.media', localId: 'image' },
            key: '42', value: { prepared: true }, presentation: { label: 'Image', typeLabel: 'Image' } };
        const handle = { v: 1 as const, id: 'stage-42', executionTarget: { serverId, machineId: 'pending-machine' },
            owner: attachment.attachment, mediaKind: 'image' as const, mimeType: 'image/png', name: 'image.png', sizeBytes: 42, sha256: 'a'.repeat(64) };
        preparedMedia = {
            stagedMediaHandles: [handle],
            stagedMediaReleaseIntents: [{ handle, executionTarget: handle.executionTarget, owner: handle.owner,
                claimant: { composer: { kind: 'pendingMessage', sessionId: 'pending-edit-session', localId: 'queued-input' },
                    attachmentInstanceId: attachment.instanceId } }],
            sessionMediaMetadata: { key: 'happier', envelope: { kind: 'session_media.v1', payload: { media: [{
                id: 'media-42', role: 'input', category: 'attachment', mediaKind: 'image', mimeType: 'image/png',
                name: 'image.png', path: '.happier/uploads/image.png', sizeBytes: 42, sha256: 'a'.repeat(64), origin: { source: 'user-upload' },
            }] } } },
        };
        const input = { sessionId: 'pending-edit-session', localId: 'queued-input', text: 'After',
            structuredInput: { v: 1 as const, mentions: [], composerAttachments: [attachment] }, replacementLocalId: 'replacement-input' };
        const receive = createUiClientActionReverseHandler({ serverId, accountId: 'pending-owner', isCurrent: () => true });
        const reverse = createClientActionReverseDispatcher(() => ({ hasConnectedClientRpcHandler: () => true,
            callConnectedClientRpc: async (_method, payload, options) => {
                options.onIssued();
                return { ok: true, result: await receive(JSON.parse(JSON.stringify(payload)),
                    { signal: options.signal ?? new AbortController().signal }) };
            } }));
        const context = { surface, authority: surface === 'ui' ? 'present_user' : 'account_automation', serverId,
            expectedAccountId: 'pending-owner', defaultSessionId: input.sessionId } as const;
        const result = surface === 'ui' ? { ok: true as const, result: await executePendingMessageEditWithActionApproval({
            input, context, scope: { serverId, accountId: 'pending-owner' }, isCurrent: () => true,
            registerApproval: () => { throw new Error('Direct editing unexpectedly requested approval'); }, signal: new AbortController().signal,
        }) } : await createActionExecutor({ clientActionExecute: reverse,
            // The person allowed this for MCP; the default asks first.
            readActionsSettings: () => setActionApprovalOverride({ settings: ActionsSettingsV1Schema.parse({ v: 1 }),
                actionId, surface, approvalRequired: false }) }).execute(actionId, input, context);
        if (!result.ok) throw new Error(result.errorCode);
        expect(result).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'replacement-input',
            structuredInput: { v: 1, composerAttachments: [attachment] }, settlement: 'complete' } });
        expect(preparedLocalId).toBe('replacement-input');
        expect(settlement).toEqual(['replacement-input']);
        expect(acceptedFacts).toEqual([expect.objectContaining({ localId: 'replacement-input',
            stagedMediaHandles: preparedMedia.stagedMediaHandles, stagedMediaReleaseIntents: preparedMedia.stagedMediaReleaseIntents,
            sessionMediaMetadata: preparedMedia.sessionMediaMetadata,
        })]);
        const writes = homes.requestsFor(path);
        expect(writes).toHaveLength(1);
        expect(resolveServerProfileScopeIdForIdentifier(writes[0]!.serverId)).toBe(serverId);
        expect(patchBodies[0]).toMatchObject({ content: { t: 'plain', v: {
            role: 'user', content: { type: 'text', text: 'After' },
            meta: { happierStructuredInputV1: { v: 1, composerAttachments: [attachment] },
                happier: preparedMedia.sessionMediaMetadata?.envelope },
        } }, replacementLocalId: 'replacement-input' });
        expect(storage.getState().sessionPending[input.sessionId]?.messages).toMatchObject([
            { localId: 'replacement-input', text: 'After' },
        ]);
    });

    it.each(['default', 'allowed'] as const)('asks the person before an Agent rewrites their queued message, unless they allowed it (%s)', async policy => {
        const actionId = ActionIdSchema.parse('session.pending.edit');
        const caller = createSessionFixture({ id: 'agent-caller', serverId, encryptionMode: 'plain' });
        homes.answer(serverId, `GET /v2/sessions/${caller.id}`, { body: createPlainSessionByIdResponseFixture(caller) });
        if (policy === 'allowed') await homes.setActionPolicy(serverId, actionId, 'agent', 'allowed');
        // Indentation and the last line are part of what the person approves.
        const text = `    Indented first line.\n${'Words the person did not write. '.repeat(200)}\n    END  `;
        const agent = new AbortController();
        let outcome: unknown;
        const pending = createDefaultActionExecutor().execute(actionId, {
            sessionId: 'pending-edit-session', localId: 'queued-input', text, structuredInput: { v: 1 },
        }, { surface: 'agent', authority: 'account_automation', serverId, defaultSessionId: caller.id,
            actionRequestId: 'agent-rewrites-queued-message', signal: agent.signal,
            actionCaller: { kind: 'session', sessionId: caller.id, starterDepth: 0, turnDepth: 0 },
        }).then(result => { outcome = result; });
        try {
            await waitForHomeGovernance(() => expect(homes.artifacts(serverId).list().length > 0 || outcome !== undefined).toBe(true));
            const queued = () => storage.getState().sessionPending['pending-edit-session']?.messages[0]?.text;
            if (policy === 'allowed') {
                expect(outcome).toMatchObject({ ok: true, result: { status: 'accepted' } });
                expect(queued()).toBe(text);
                expect(homes.artifacts(serverId).list()).toEqual([]);
                return;
            }
            expect(queued(), JSON.stringify(outcome)).toBe('Before');
            expect(homes.requestsFor(path)).toEqual([]);
            const [row] = homes.artifacts(serverId).list();
            expect(row, JSON.stringify(outcome)).toBeDefined();
            // The person decides on the whole replacement, not a shortened one.
            const request = ApprovalRequestV2Schema.parse(JSON.parse(homes.artifacts(serverId).readPlainBody(row!.id)!));
            expect(request).toMatchObject({ status: 'open', actionId, requestedSurface: 'agent', actionArgs: { localId: 'queued-input', text } });
            // A compact row shows no replacement text, so it never approves one: the person decides on the full review,
            // which reads the whole replacement, last line included.
            const review = readActionApprovalReview(request);
            expect(review.admission).toMatchObject({ status: 'available' });
            expect(review.simple).toBe(false);
            expect(describeApprovalActionFields({ actionId, actionArgs: request.actionArgs }).rows)
                .toContainEqual(expect.objectContaining({ path: 'text', value: text }));
        } finally { agent.abort(); await pending; }
    });

    describe('with the edit Action set to Allowed for agents', () => {
        const actionId = ActionIdSchema.parse('session.pending.edit');
        const sessionId = 'pending-edit-session', answerId = 'approval-result:artifact-1', answer = '{"decision":"approve"}';
        const refused = { ok: false, errorCode: 'permission_denied', error: expect.stringContaining("can't be changed") };
        let delivered: number, askedOnMachine: number;
        beforeEach(async () => {
            delivered = 0;
            askedOnMachine = 0;
            await homes.setActionPolicy(serverId, 'session.pending.edit', 'agent', 'allowed');
            expect(storage.getState().settings.actionsSettingsV1.approvalWaivedSurfaces?.[actionId]).toEqual(['agent']);
            storage.getState().upsertPendingMessage(sessionId, { id: answerId, localId: answerId, text: answer,
                source: 'server_pending', deliveryStatus: 'accepted', pendingOutboxScope: { serverId, accountId: 'pending-owner' },
                createdAt: 2, updatedAt: 2, rawRecord: { role: 'user', content: { type: 'text', text: answer }, meta: {} } });
            homes.answer(serverId, `PATCH /v2/sessions/${sessionId}/pending/${encodeURIComponent(answerId)}`, { select: input => {
                patchBodies.push(input);
                return { body: { ok: true, localId: answerId } };
            } });
        });
        /** An agent's call: its Machine admits it under the saved choice, then hands it to this app. */
        const editAsAgent = async (input: Readonly<{ localId: string; replacementLocalId?: string }>) => {
            const receive = createUiClientActionReverseHandler({ serverId, accountId: 'pending-owner', isCurrent: () => true });
            const machine = createActionExecutor({
                readActionsSettings: () => storage.getState().settings.actionsSettingsV1,
                approvalsCreate: async ({ request }) => { askedOnMachine += 1; return { artifactId: 'unexpected', request }; },
                clientActionExecute: createClientActionReverseDispatcher(() => ({ hasConnectedClientRpcHandler: () => true,
                    callConnectedClientRpc: async (_method, payload, options) => {
                        delivered += 1;
                        options.onIssued();
                        return { ok: true, result: await receive(JSON.parse(JSON.stringify(payload)),
                            { signal: options.signal ?? new AbortController().signal }) };
                    } })),
            });
            return await machine.execute(actionId, { sessionId, text: 'After', structuredInput: { v: 1 }, ...input },
                { surface: 'agent', authority: 'account_automation', serverId, runtimeAccountId: 'pending-owner',
                    expectedAccountId: 'pending-owner', defaultSessionId: 'agent-session',
                    actionCaller: { kind: 'session', sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } });
        };
        const waiting = () => Object.fromEntries((storage.getState().sessionPending[sessionId]?.messages ?? [])
            .map(message => [message.localId, message.text]));
        const expectNobodyAsked = () => {
            expect({ askedOnMachine, askedInApp: homes.artifacts(serverId).list().length }).toEqual({ askedOnMachine: 0, askedInApp: 0 });
            expect(Modal.confirm).not.toHaveBeenCalled();
        };

        it('keeps a waiting approval answer as it was given', async () => {
            const result = await editAsAgent({ localId: answerId });
            expect({ result, waiting: waiting(), writes: patchBodies, prepared: preparedLocalId, delivered })
                .toMatchObject({ result: refused, waiting: { 'queued-input': 'Before', [answerId]: answer }, writes: [], prepared: '', delivered: 1 });
            expectNobodyAsked();
        });

        it('gives no other waiting message the key of an approval answer', async () => {
            const result = await editAsAgent({ localId: 'queued-input', replacementLocalId: 'approval-result:artifact-2' });
            expect({ result, waiting: waiting(), writes: patchBodies, prepared: preparedLocalId, delivered })
                .toMatchObject({ result: refused, waiting: { 'queued-input': 'Before', [answerId]: answer }, writes: [], prepared: '', delivered: 1 });
            expectNobodyAsked();
        });

        it('still edits an ordinary waiting message under an ordinary replacement key', async () => {
            expect(await editAsAgent({ localId: 'queued-input', replacementLocalId: 'replacement-input' }))
                .toMatchObject({ ok: true, result: { status: 'accepted', localId: 'replacement-input' } });
            expect(waiting()).toEqual({ 'replacement-input': 'After', [answerId]: answer });
            expect(patchBodies).toMatchObject([{ replacementLocalId: 'replacement-input' }]);
            expectNobodyAsked();
        });
    });

    it('edits an exact loaded second-Home Pending row without borrowing the focused Account', async () => {
        const targetServerId = await homes.addHome({ name: 'Other Pending Home', serverUrl: 'https://other-pending.test',
            accountId: 'other-pending-owner', active: false });
        const scope = { serverId: targetServerId, accountId: 'other-pending-owner' };
        const session = createSessionFixture({ id: 'pending-edit-session', serverId: targetServerId, encryptionMode: 'plain',
            metadata: { path: '/repo', host: 'other-machine', machineId: 'pending-machine', flavor: 'claude' } });
        storage.setState({ sessions: { [session.id]: session } });
        storage.getState().upsertPendingMessage(session.id, { id: 'queued-input', localId: 'queued-input', text: 'Other original',
            source: 'server_pending', deliveryStatus: 'accepted', pendingOutboxScope: scope, createdAt: 1, updatedAt: 1,
            rawRecord: { role: 'user', content: { type: 'text', text: 'Other original' }, meta: {} } });
        homes.answer(targetServerId, `GET /v2/sessions/${session.id}`, { body: createPlainSessionByIdResponseFixture(session) });
        homes.answer(targetServerId, `PATCH ${path}`, { body: { ok: true, localId: 'queued-input' } });
        expect(storage.getState().profileScope).toEqual({ serverId, accountId: 'pending-owner' });
        const result = await createDefaultActionExecutor().execute(ActionIdSchema.parse('session.pending.edit'), {
            sessionId: session.id, localId: 'queued-input', text: 'Other edited', structuredInput: { v: 1 },
        }, { surface: 'ui', authority: 'present_user', serverId: targetServerId, expectedAccountId: scope.accountId });
        expect(result.ok, result.ok ? '' : result.errorCode).toBe(true);
        expect(result).toMatchObject({ ok: true, result: { status: 'accepted', localId: 'queued-input' } });
        expect(homes.requestsFor(path)).toMatchObject([{ serverId: targetServerId }]);
        expect(settlement).toEqual([]);
    });

    it('shows a permission refusal when an approved queued edit belongs to a view-only guest', async () => {
        const actionId = ActionIdSchema.parse('session.pending.edit');
        const caller = createSessionFixture({ id: 'guest-agent-caller', serverId, encryptionMode: 'plain' });
        homes.answer(serverId, `GET /v2/sessions/${caller.id}`, { body: createPlainSessionByIdResponseFixture(caller) });
        const app = createDefaultActionExecutor();
        const agent = new AbortController();
        let outcome: unknown;
        const pending = app.execute(actionId, {
            sessionId: 'pending-edit-session', localId: 'queued-input', text: 'Approved content', structuredInput: { v: 1 },
        }, { surface: 'agent', authority: 'account_automation', serverId, defaultSessionId: caller.id,
            actionRequestId: 'guest-agent-rewrites-queued-message', signal: agent.signal,
            actionCaller: { kind: 'session', sessionId: caller.id, starterDepth: 0, turnDepth: 0 },
        }).then(result => { outcome = result; });
        try {
            await waitForHomeGovernance(() => expect(homes.artifacts(serverId).list().length > 0 || outcome !== undefined).toBe(true));
            const [row] = homes.artifacts(serverId).list();
            expect(row, JSON.stringify(outcome)).toBeDefined();
            const stored = () => ApprovalRequestV2Schema.parse(JSON.parse(homes.artifacts(serverId).readPlainBody(row!.id)!));
            expect(stored()).toMatchObject({ status: 'open', actionId });
            homes.answer(serverId, `PATCH ${path}`, { status: 403, body: { error: 'forbidden' } });
            const decision = await app.execute('approval.request.decide', { artifactId: row!.id, decision: 'approve' }, {
                surface: 'ui', authority: 'present_user', serverId,
            });
            const failed = stored();
            expect(failed, JSON.stringify(decision)).toMatchObject({ status: 'failed', execution: {
                ok: false, errorCode: 'forbidden',
            } });
            expect(homes.requestsFor(path)).toHaveLength(1);
            expect(storage.getState().sessionPending['pending-edit-session']?.messages[0]?.text).toBe('Before');
            expect(presentApprovalFailureOutcome(failed, readApprovalExecutionFailure(failed)!)).toMatchObject({
                reason: t('errors.permissionDenied'), code: 'forbidden',
            });
        } finally { agent.abort(); await pending; }
    });

    it('retains the original queued input when the daemon refuses structured-input admission', async () => {
        rejectPreparation = true;
        const result = await createDefaultActionExecutor().execute(ActionIdSchema.parse('session.pending.edit'), {
            sessionId: 'pending-edit-session', localId: 'queued-input', text: 'After', structuredInput: issuedAttachmentSelection,
        }, { surface: 'ui', authority: 'present_user', serverId });
        expect(result).toMatchObject({ ok: false, errorCode: 'composer_attachment_unavailable' });
        expect(homes.requestsFor(path)).toEqual([]);
        expect(storage.getState().sessionPending['pending-edit-session']?.messages[0]?.text).toBe('Before');
    });

    it('keeps a durable PATCH accepted when post-accept custody notification fails', async () => {
        failSettlement = true;
        const result = await createDefaultActionExecutor().execute(ActionIdSchema.parse('session.pending.edit'), {
            sessionId: 'pending-edit-session', localId: 'queued-input', text: 'After', structuredInput: issuedAttachmentSelection,
        }, { surface: 'ui', authority: 'present_user', serverId });
        expect(result).toMatchObject({ ok: true, result: { status: 'accepted', localId: preparedLocalId, settlement: 'failed' } });
        expect(homes.requestsFor(path)).toHaveLength(1);
        expect(storage.getState().sessionPending['pending-edit-session']?.messages[0]?.text).toBe('After');
    });

    it('uses one successor for daemon preparation and the durable edit with a newly selected attachment', async () => {
        await homes.setActionPolicy(serverId, 'session.pending.edit', 'ui', 'ask');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        const result = await createDefaultActionExecutor().execute(ActionIdSchema.parse('session.pending.edit'), {
            sessionId: 'pending-edit-session', localId: 'queued-input', text: 'After', structuredInput: issuedAttachmentSelection,
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId });
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(result).toMatchObject({ ok: true, result: { status: 'accepted', localId: preparedLocalId } });
        expect(preparedLocalId).not.toBe('queued-input');
        expect(patchBodies).toMatchObject([{ replacementLocalId: preparedLocalId }]);
    });

    it('abandons prepared media when a mounted edit changes during daemon preparation', async () => {
        prepareGate = createDeferred<void>();
        includeCleanup = true;
        const ref = { kind: 'pendingMessage', sessionId: 'pending-edit-session', localId: 'queued-input' } as const;
        const owner = createPendingMessageComposerDocumentOwner({ ref, initialDocument: {
            text: 'After', structuredInputMentions: [], composerAttachments: [],
        }, isCurrent: () => true });
        try {
            const revision = owner.read().revision;
            const action = executePendingMessageEditWithActionApproval({
                input: { sessionId: ref.sessionId, localId: ref.localId, text: 'After', structuredInput: issuedAttachmentSelection },
                context: { surface: 'ui', authority: 'present_user', serverId }, scope: { serverId, accountId: 'pending-owner' },
                isCurrent: () => owner.read().revision === revision, registerApproval: () => { throw new Error('Unexpected approval'); },
                signal: new AbortController().signal,
            });
            await prepareStarted.promise;
            owner.apply(revision, { text: 'Newer draft', references: [], attachments: [] });
            prepareGate.resolve(undefined);
            expect(await action).toMatchObject({ status: 'rejected' });
            expect(homes.requestsFor(path)).toEqual([]);
            expect(abandonments).toEqual(['queued-input']);
        } finally { prepareGate.resolve(undefined); }
    });

    it('retires an abandoned UI edit even if another editor occupies the same pending identity', async () => {
        prepareGate = createDeferred<void>();
        includeCleanup = true;
        let originalEditorCurrent = true;
        const action = executePendingMessageEditWithActionApproval({
            input: { sessionId: 'pending-edit-session', localId: 'queued-input', text: 'Abandoned content', structuredInput: issuedAttachmentSelection },
            context: { surface: 'ui', authority: 'present_user', serverId }, scope: { serverId, accountId: 'pending-owner' },
            isCurrent: () => originalEditorCurrent, registerApproval: () => { throw new Error('Unexpected approval'); },
            signal: new AbortController().signal,
        });
        await prepareStarted.promise;
        originalEditorCurrent = false;
        prepareGate.resolve(undefined);
        expect(await action).toMatchObject({ status: 'rejected' });
        expect(homes.requestsFor(path)).toEqual([]);
        expect(abandonments).toEqual(['queued-input']);
    });

    it.each(['off', 'ask'] as const)('obeys %s at real Action admission before preparing or patching content', async policy => {
        const actionId = ActionIdSchema.parse('session.pending.edit');
        const actionsSettingsV1 = normalizeActionsSettingsV1({ v: 1, actions: {
            [actionId]: policy === 'off' ? { enabled: false } : { approvalRequiredSurfaces: ['ui'] },
        } });
        // The mounted Account reads its live settings owner, while background callers read HTTP.
        storage.setState({ settings: { ...storage.getState().settings, actionsSettingsV1 } });
        homes.answer(serverId, '/v2/account/settings', { body: AccountSettingsV2GetResponseSchema.parse({
            content: { t: 'plain', v: { actionsSettingsV1 } }, version: 1,
        }) });
        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        const result = await createDefaultActionExecutor().execute(actionId, {
            sessionId: 'pending-edit-session', localId: 'queued-input', text: 'After', structuredInput: { v: 1 },
        }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId });
        expect(result).toMatchObject({ ok: false, errorCode: policy === 'off' ? 'action_disabled' : 'approval_canceled' });
        expect(Modal.confirm).toHaveBeenCalledTimes(policy === 'ask' ? 1 : 0);
        expect(homes.artifacts(serverId).list()).toHaveLength(0);
        expect(preparedLocalId).toBe('');
        expect(homes.requestsFor(path)).toEqual([]);
    });
});
