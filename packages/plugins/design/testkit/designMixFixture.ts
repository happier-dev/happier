import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1, DiscussionGetInputV1Schema, DiscussionReadInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { expect } from 'vitest';
import { computeSha256HexDigest, type JsonValue, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { DocEditDecisionResultV1Schema, DiscussionCreateResultV1Schema, DiscussionListResultV1Schema, DiscussionPostResultV1Schema, DiscussionReadResultV1Schema, DiscussionReplyInputV1Schema, SESSION_INPUT_HANDOFF_ACTION_ID_V1, type ActionExecutionOptions, type ActionsService, type CanvasEditDecisionInputV1Schema, type PluginAccountActionContext, type PluginActionInputById, type PrepareCanvasEditCandidateV1 } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import {
    ArtifactAccessActionOutputSchemasV1,
    ArtifactActionInputSchemasV1,
    ArtifactActionOutputSchemasV1,
    DESIGN_WORK_ARTIFACT_KIND_V1,
    type ArtifactBodyV1,
} from '@happier-dev/plugin-sdk/resources';
import { createHostReviewedChildPortV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions';
import type { ActionSessionAddressV1, SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { ACTION_INVOKE_ACTION_ID_V1, ComposerAttachmentResolveResultV1Schema, createActionExecutor, executeCanvasEditDecisionV1, type ActionExecutorDeps } from '../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { createPluginInvocationActionsService } from '../../../../apps/cli/src/plugins/runtime/invocation/services/actions.js';
import { createPluginActionCallerMaterializationFixture } from '../../../../apps/cli/src/plugins/runtime/invocation/services/actionCaller.testkit.js';
import { createUnavailableActionTransportDeps } from '../../../../apps/cli/src/testkit/actionTransportDeps.js';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '../../../protocol/src/approvals/approvalRequestV1.js';
import { buildActionExecuteResultFromRecordedApprovalExecution } from '../../../protocol/src/actions/executor/approvalResults.js';
import { normalizeActionsSettingsV1 } from '../../../protocol/src/actions/actionSettings.js';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '../../../protocol/src/actions/actionIds.js';
import { activate, activateAccount, manifest } from '../src/manifest.js';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../src/actions/designActionIds.js';
import { decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1, type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from '../src/artifacts/designPackageV1.js';
import { DesignWorkV1Schema } from '../src/artifacts/designWorkV1.js';

type CanvasEditDecisionInputV1 = ReturnType<typeof CanvasEditDecisionInputV1Schema.parse>;

const serverId = 'home';
export const session = { serverId, sessionId: 'target-session' };
export const frameId = 'frame';
export const revision = { headerVersion: 1, bodyVersion: 1 };
export const pinned = (artifactId: string) => ({ ref: { serverId, artifactId }, revision, frameId, frameRevision: 1 });
export const selection = {
    destination: pinned('destination'),
    variants: [
        { ...pinned('first'), instruction: 'Keep its typography', selections: [
            { nodeId: 'card', target: { kind: 'insert', parentId: 'card', index: 0 } },
        ] },
        { ...pinned('second'), selections: [
            { nodeId: 'copy', target: { kind: 'replace', nodeId: 'copy' } },
        ] },
    ],
    instruction: 'Use the destination palette',
};
export const parentMessageRef = { kind: 'discussion' as const, discussion: { serverId, discussionId: 'design-discussion' }, messageId: 'comment' };

export function work(text: string, address = pinned('fixture')) {
    const { frameId, frameRevision } = address;
    return DesignWorkV1Schema.parse({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: [frameId], nodes: { [frameId]: { kind: 'frame', title: 'Main', children: [] } },
        frames: { [frameId]: { frameId, frameRevision, styles: {}, stylesheet: '',
            layerTree: { roots: ['card'], nodes: {
                card: { kind: 'element', namespace: 'html', tag: 'section', children: ['copy'], attributes: {}, styles: { 'font-size': '20px' } },
                copy: { kind: 'text', text },
            } },
        } }, viewports: [], themeModes: [], assets: [],
    });
}

export async function createDesignMixFixture({ team = false, teamAccess = 'edit', firstVariant = pinned('first'), targetSession = session, otherSession, proposalSessionId, pictures = [], fontFaces = [], beforeAction, sessionSendRefusal, sessionSendReceipt, proposalRootSource, proposalReplySource, designBuilds, reviewedHandoffInput, requireHandoffApproval = false, mayDecide, afterCanvasAccepted }: {
    team?: boolean;
    mayDecide?: () => boolean;
    afterCanvasAccepted?: () => Promise<void>;
    teamAccess?: 'comment' | 'edit';
    designBuilds?: PluginAccountActionContext['services']['designBuilds'];
    targetSession?: ActionSessionAddressV1;
    otherSession?: ActionSessionAddressV1;
    proposalSessionId?: string;
    /** Pictures a Work can use. A Work that lists one is stored as a Design package. */
    pictures?: readonly DesignPackageAssetV1[];
    fontFaces?: readonly DesignPackageFontFaceV1[];
    beforeAction?: (id: string) => Promise<void> | void;
    reviewedHandoffInput?: JsonValue;
    requireHandoffApproval?: boolean | 'child';
    sessionSendRefusal?: () => ActionExecuteFailure | undefined;
    sessionSendReceipt?: Awaited<ReturnType<NonNullable<ActionExecutorDeps['sessionSendMessage']>>>
        | ((write: Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0]) => Awaited<ReturnType<NonNullable<ActionExecutorDeps['sessionSendMessage']>>>);
    proposalRootSource?: () => { sourceSessionId: string; sourceInputId: string } | undefined;
    proposalReplySource?: (localId: string | null | undefined) => { sourceSessionId: string; sourceInputId: string };
    firstVariant?: ReturnType<typeof pinned>;
} = {}) {
    const accountScope = { serverId, accountId: 'requester' };
    const rows = new Map([
        ['destination', work('Existing design')],
        [firstVariant.ref.artifactId, work('First selected section', firstVariant)],
        ['second', work('Second selected text')],
    ]);
    const titles = new Map<string, string>();
    const revisions = new Map([...rows.keys()].map(id => [id, revision]));
    revisions.set(firstVariant.ref.artifactId, firstVariant.revision);
    type RetainedBody = { body: ArtifactBodyV1; bytes?: Uint8Array };
    const retained = new Map<string, Map<number, RetainedBody>>();
    const received = new WeakMap<ReturnType<typeof work>, Uint8Array>();
    function storedBody(row: ReturnType<typeof work>, packaged = false): RetainedBody {
        const snapshot = JSON.stringify(row);
        const assets = pictures.filter(picture => row.assets.includes(picture.assetId));
        if (!packaged && !assets.length && !received.has(row)) return { body: snapshot };
        const bytes = received.get(row) ?? encodeDesignPackageV1({ snapshot, assets,
            fontFaces: fontFaces.filter(face => assets.some(asset => asset.assetId === face.assetId)),
        });
        return { bytes, body: { blobId: '813ab162-01b7-4ab1-af93-3d873b2a1b29', mime: DESIGN_PACKAGE_MIME_V1,
            sizeBytes: bytes.byteLength, sha256: computeSha256HexDigest(bytes) } };
    }
    function storedBodyAt(artifactId: string, { bodyVersion }: typeof revision): RetainedBody {
        return revisions.get(artifactId)!.bodyVersion === bodyVersion ? storedBody(rows.get(artifactId)!)
            : retained.get(artifactId)!.get(bodyVersion)!;
    }
    function advance(artifactId: string, next: ReturnType<typeof work>, { packagePrevious = false } = {}) {
        const previous = revisions.get(artifactId)!;
        const history = retained.get(artifactId) ?? new Map<number, RetainedBody>();
        history.set(previous.bodyVersion, storedBody(rows.get(artifactId)!, packagePrevious));
        retained.set(artifactId, history);
        rows.set(artifactId, next);
        revisions.set(artifactId, { headerVersion: previous.headerVersion + 1, bodyVersion: previous.bodyVersion + 1 });
    }
    const nextAt = () => 1 + [...threads.values()].reduce((count, { messages }) => count + messages.length, 0);
    const disposition = (content: object | null) => content && 'kind' in content && content.kind === 'canvas_edit_proposal'
        ? { docEditProposalDispositionV1: { state: 'open' } } : {};
    /** The Home's own decision: both versions have to be the current ones before the edit is saved. */
    function decideProposal(input: CanvasEditDecisionInputV1, surface: 'ui' | 'cli' = 'ui', signal?: AbortSignal) {
        return kit.invokeAction(DESIGN_ACTION_IDS.proposalsDecide, input, { accountScope, surface, signal,
            services: { decideCanvasEditProposal: (decision, prepare) => decideCanvasEditProposal(decision, prepare, surface, signal) } });
    }
    function decideCanvasEditProposal(decision: CanvasEditDecisionInputV1, prepare: PrepareCanvasEditCandidateV1,
        surface: 'ui' | 'cli', signal?: AbortSignal) {
        const settle = (proposalRef: CanvasEditDecisionInputV1['proposalRef'], outcome: object) => {
            const docEditProposalDispositionV1 = { ...outcome, decidedBy: { accountId: accountScope.accountId, atMs: 42 } };
            const messages = threads.get(proposalRef.discussion.discussionId)!.messages;
            const index = messages.findIndex(message => message.id === proposalRef.messageId);
            messages[index] = { ...messages[index]!, docEditProposalDispositionV1 } as ThreadMessage;
            return DocEditDecisionResultV1Schema.parse({ proposalRef, docEditProposalDispositionV1 });
        };
        return executeCanvasEditDecisionV1(decision, { serverId, serverIdentityId: serverId, surface, signal, authority: 'present_user' }, {
            readDiscussion: async ({ actionId, input: read }) => nativeActions.execute(actionId, read),
            async accept({ proposalRef, expectedRevision }, proposal, source) {
                if (!proposal) {
                    const message = threads.get(proposalRef.discussion.discussionId)!.messages.find(row => row.id === proposalRef.messageId)!;
                    return { proposalRef, docEditProposalDispositionV1: message.docEditProposalDispositionV1 };
                }
                const { artifactId } = proposal.target.ref;
                if (mayDecide?.() === false) return { ok: false, errorCode: 'artifact_access_denied', error: 'artifact_access_denied' };
                const current = revisions.get(artifactId)!;
                if (current.headerVersion !== expectedRevision.headerVersion || current.bodyVersion !== expectedRevision.bodyVersion) {
                    return { ok: false, errorCode: 'version_mismatch', error: 'version_mismatch' };
                }
                const { body, bytes } = storedBody(rows.get(artifactId)!);
                const candidate = prepare(proposal, { header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 }, body, revision: current }, bytes, source);
                advance(artifactId, DesignWorkV1Schema.parse(JSON.parse(typeof candidate === 'string'
                    ? candidate : decodeDesignPackageV1(candidate.bytes).snapshot)));
                const receipt = settle(proposalRef, { state: 'accepted', acceptedRevision: revisions.get(artifactId)! });
                await afterCanvasAccepted?.();
                return receipt;
            },
            decline: async ({ proposalRef }) => settle(proposalRef, { state: 'declined' }),
        });
    }
    const currentSelection = { ...selection, variants: [
        { ...selection.variants[0]!, ...firstVariant }, ...selection.variants.slice(1),
    ] };
    const inaccessible = new Set<string>();
    const proposals: unknown[] = [];
    type Thread = ReturnType<typeof DiscussionCreateResultV1Schema.parse>['discussion'];
    type ThreadMessage = ReturnType<typeof DiscussionPostResultV1Schema.parse>['message'];
    const threads = new Map<string, { discussion: Thread; messages: ThreadMessage[] }>();
    const artifactReads: string[] = [];
    const messageWrites: Parameters<NonNullable<ActionExecutorDeps['sessionSendMessage']>>[0][] = [];
    const sessionTargetsV1 = { actionId: ACTION_INVOKE_ACTION_ID_V1, field: 'sessionId', targets: [targetSession, ...(otherSession ? [otherSession] : [])], selector: false };
    const signal = new AbortController().signal;
    const approvalContext = { serverId, serverIdentityId: serverId, expectedAccountId: accountScope.accountId, runtimeAccountId: accountScope.accountId,
        sessionTargetsV1, defaultSessionId: 'ambient-session', surface: 'ui', authority: 'account_automation' } as const;
    const { resolveCurrentPluginMaterializationRef } = createPluginActionCallerMaterializationFixture(DESIGN_PLUGIN_ID);
    const handoffApprovals = new Map<string, ApprovalRequest>();
    let handoffApprovalId = '';
    const executor = createActionExecutor({
        ...createUnavailableActionTransportDeps(),
        readActionsSettings: () => normalizeActionsSettingsV1({ v: 1,
            actions: requireHandoffApproval === 'child' ? { [SESSION_MESSAGE_SEND_ACTION_ID_V1]: { approvalRequiredSurfaces: ['plugin'] } }
                : requireHandoffApproval ? { [SESSION_INPUT_HANDOFF_ACTION_ID_V1]: { approvalRequiredSurfaces: ['plugin'] } } : {},
            approvalWaivedSurfaces: reviewedHandoffInput ? {} : {
                ...(requireHandoffApproval === true ? {} : { [SESSION_INPUT_HANDOFF_ACTION_ID_V1]: ['plugin'] }),
                ...(requireHandoffApproval === 'child' ? {} : { [SESSION_MESSAGE_SEND_ACTION_ID_V1]: ['plugin'] }),
            },
        }),
        approvalsCreate: async ({ request }) => {
            handoffApprovalId = `design-handoff-approval-${handoffApprovals.size + 1}`;
            handoffApprovals.set(handoffApprovalId, ApprovalRequestV2Schema.parse(request));
            return { artifactId: handoffApprovalId };
        },
        approvalsGet: async ({ artifactId }) => handoffApprovals.get(artifactId) ?? null,
        approvalsUpdate: async ({ artifactId, request }) => {
            handoffApprovals.set(artifactId, ApprovalRequestV2Schema.parse(request));
            return { ok: true };
        },
        isApprovalExecutionOriginCurrent: async () => true,
        async resolveSessionReference({ context, sessionId }) {
            const address = [targetSession, otherSession].find(candidate => candidate?.sessionId === sessionId);
            if (!address || context.serverId !== address.serverId || (context.runtimeAccountId ?? context.expectedAccountId) !== accountScope.accountId) {
                return { kind: 'none' };
            }
            return { kind: 'unique', address };
        },
        async sessionSendMessage(write) {
            const refusal = sessionSendRefusal?.();
            if (refusal) return refusal;
            messageWrites.push(write);
            if (typeof sessionSendReceipt === 'function') return sessionSendReceipt(write);
            return sessionSendReceipt ?? { status: 'accepted', localId: 'pending' };
        },
    });
    const handoffActions = createPluginInvocationActionsService({
        seed: {
            plugin: { id: DESIGN_PLUGIN_ID, version: manifest.version },
            contribution: { id: DESIGN_ACTION_IDS.mixHandoff, qualifiedId: `${DESIGN_PLUGIN_ID}/actions/${DESIGN_ACTION_IDS.mixHandoff}` },
            surface: 'ui', occurrenceId: 'design-mix', sourceCustody: { kind: 'development', registeredRootId: 'design-fixture' },
            resolveCurrentPluginMaterializationRef, signal, isOccurrenceCurrent: () => true,
            approvalContext,
            ...(reviewedHandoffInput ? { currentIntentParent: createHostReviewedChildPortV1({
                actionId: ACTION_INVOKE_ACTION_ID_V1,
                input: { action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.mixHandoff }, input: reviewedHandoffInput },
                context: approvalContext, reviewAdmitted: true, personDecision: true,
            }).parent } : {}),
        },
        actionExecutor: executor,
        invokeContributedAction: async () => { throw new Error('Unexpected contributed dispatch'); },
    });
    // Work data lives at the Home transport boundary. Handoff goes through the production host.
    const nativeActions = {
        async execute(id: string, value: unknown, options?: ActionExecutionOptions) {
            if (beforeAction) await beforeAction(id);
            switch (id) {
                case 'artifact.create': {
                    const input = ArtifactActionInputSchemasV1[id].parse(value);
                    if (!('body' in input) || typeof input.body !== 'string') throw new Error('Expected the generated inline Design Work');
                    const artifactId = 'drawn-panel-variant';
                    rows.set(artifactId, DesignWorkV1Schema.parse(JSON.parse(input.body)));
                    if (typeof input.header.title === 'string') titles.set(artifactId, input.header.title);
                    revisions.set(artifactId, { headerVersion: 1, bodyVersion: 3 });
                    return ArtifactActionOutputSchemasV1[id].parse({ artifactId, revision: revisions.get(artifactId) });
                }
                case 'artifact.get': {
                    const { artifactId, revision: selected } = ArtifactActionInputSchemasV1[id].parse(value);
                    artifactReads.push(artifactId);
                    if (inaccessible.has(artifactId)) throw new PluginError({ code: 'artifact_not_found', message: 'Artifact unavailable' });
                    const current = revisions.get(artifactId);
                    if (!current) return ArtifactActionOutputSchemasV1[id].parse({ artifact: null });
                    if (selected?.headerVersion !== undefined && selected.headerVersion > current.headerVersion) {
                        throw new PluginError({ code: 'artifact_revision_unavailable', message: 'Header revision unavailable' });
                    }
                    const bodyVersion = selected?.bodyVersion ?? current.bodyVersion;
                    const previous = retained.get(artifactId)?.get(bodyVersion);
                    if (bodyVersion !== current.bodyVersion && !previous) {
                        return ArtifactActionOutputSchemasV1[id].parse({ artifact: null });
                    }
                    const stored = previous ?? storedBody(rows.get(artifactId)!);
                    if (stored.bytes) options?.artifactBinaryTransfer?.opened?.(artifactId, stored.bytes);
                    return ArtifactActionOutputSchemasV1[id].parse({ artifact: {
                        artifactId, ownerAccountId: team && artifactId === 'destination' ? 'installed-owner' : accountScope.accountId,
                        access: team && artifactId === 'destination' ? teamAccess : 'owner', publicAudience: 'none',
                        header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, ...(titles.has(artifactId) ? { title: titles.get(artifactId) } : {}) },
                        revision: { headerVersion: current.headerVersion, bodyVersion },
                        body: stored.body,
                        seq: 1, createdAt: 1, updatedAt: 1, storedSizeBytes: 1,
                    } });
                }
                case 'artifact.access.grants.list':
                    return ArtifactAccessActionOutputSchemasV1[id].parse({
                        artifactId: 'destination', ownerAccountId: team ? 'installed-owner' : accountScope.accountId,
                        access: team ? teamAccess : 'owner', grants: team ? [{ principal: { kind: 'team', teamId: 'team' },
                            accessLevel: teamAccess, createdByAccountId: 'installed-owner', createdAt: 1, display: { name: 'Design Team' } }] : [],
                    });
                case 'artifact.update': {
                    const edit = ArtifactActionInputSchemasV1[id].parse(value);
                    const expected = edit.expectedRevision;
                    const current = revisions.get(edit.artifactId);
                    if (expected.headerVersion !== current?.headerVersion || expected.bodyVersion !== current.bodyVersion) {
                        throw new PluginError({ code: 'version_mismatch', message: 'Artifact changed' });
                    }
                    const uploaded = 'uploadHandle' in edit ? options?.artifactBinaryTransfer?.consume?.(edit) : undefined;
                    if (!uploaded && !('body' in edit)) throw new Error('Expected the Design write');
                    const next = DesignWorkV1Schema.parse(JSON.parse(uploaded
                        ? decodeDesignPackageV1(uploaded.bytes).snapshot : (edit as { body: string }).body));
                    if (uploaded) received.set(next, uploaded.bytes);
                    advance(edit.artifactId, next);
                    return ArtifactActionOutputSchemasV1[id].parse({ artifactId: edit.artifactId, revision: revisions.get(edit.artifactId) });
                }
                case 'discussion.create': {
                    const input = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.create'].parse(value);
                    const source = proposalRootSource?.();
                    const producerV1 = proposalSessionId && 'docEditProposalDispositionV1' in disposition(input.firstMessage.content)
                        ? { v: 1, kind: 'agent', sessionId: source?.sourceSessionId ?? proposalSessionId,
                            ...(source ? { sourceSession: { ...source, sourceTurnId: 'turn-root', via: 'action' } } : {}) } : null;
                    proposals.push(input);
                    const suffix = threads.size ? `-${threads.size + 1}` : '';
                    const discussionId = `new-design-discussion${suffix}`;
                    const messageId = `root-proposal${suffix}`;
                    const messageRef = { kind: 'discussion', discussion: { serverId, discussionId }, messageId };
                    const createdAt = nextAt();
                    const created = DiscussionCreateResultV1Schema.parse({
                        v: 1, serverId, discussion: {
                            id: discussionId, encryptionMode: 'plain', title: input.title, anchor: input.anchor,
                            ownerAccountId: accountScope.accountId, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                            creationLocalId: input.creationLocalId, messageSeq: 1, archivedAt: null, lastReadSeq: null,
                            unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [],
                            capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true,
                                sendToSession: true, manageAccess: true, leave: false },
                            latestMessage: { id: messageId, seq: 1, createdAt, localId: input.firstMessage.localId,
                                authorAccountId: accountScope.accountId, accountActor: null, producerV1 },
                        },
                        firstMessage: { id: messageId, seq: 1, discussionId, createdAt,
                            localId: input.firstMessage.localId, authorAccountId: accountScope.accountId, accountActor: null,
                            producerV1, mentionedAccountIds: [], messageRef, content: input.firstMessage.content,
                            ...disposition(input.firstMessage.content) },
                    });
                    threads.set(discussionId, { discussion: created.discussion, messages: [created.firstMessage] });
                    return created;
                }
                case 'discussion.reply': {
                    const reply = DiscussionReplyInputV1Schema.parse(value);
                    proposals.push(reply);
                    const thread = threads.get(reply.discussionId);
                    const seq = (thread?.messages.length ?? 1) + 1;
                    const messageId = seq === 2 ? 'proposal-message' : `proposal-message-${seq}`;
                    const source = proposalReplySource?.(reply.localId);
                    const producerV1 = proposalSessionId && 'docEditProposalDispositionV1' in disposition(reply.content)
                        ? { v: 1, kind: 'agent', sessionId: source?.sourceSessionId ?? proposalSessionId,
                            ...(source ? { sourceSession: { ...source, sourceTurnId: `turn-${seq}`, via: 'action' } } : {}) } : null;
                    const posted = DiscussionPostResultV1Schema.parse({
                        v: 1, serverId, messageSeq: seq,
                        message: { id: messageId, seq, discussionId: reply.discussionId, createdAt: thread ? nextAt() : 2,
                            localId: reply.localId, authorAccountId: accountScope.accountId, accountActor: null,
                            producerV1, mentionedAccountIds: [], content: reply.content, replyTarget: reply.replyTarget,
                            messageRef: { kind: 'discussion', discussion: { serverId, discussionId: reply.discussionId }, messageId },
                            ...disposition(reply.content) },
                    });
                    thread?.messages.push(posted.message);
                    return posted;
                }
                case 'discussion.list': {
                    const { state = 'active' } = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.list'].parse(value);
                    return DiscussionListResultV1Schema.parse({ v: 1, serverId, nextCursor: null, incomplete: false,
                        discussions: state === 'archived' ? [] : [...threads.values()].map(({ discussion, messages }) => {
                            const { id, seq, createdAt, localId, authorAccountId, accountActor, producerV1 } = messages.at(-1)!;
                            return { ...discussion, messageSeq: seq, firstMessage: messages[0],
                                newestOpenCanvasProposal: messages.slice().reverse().find(message => message.docEditProposalDispositionV1?.state === 'open') ?? null,
                                latestMessage: { id, seq, createdAt, localId, authorAccountId, accountActor, producerV1 } };
                        }) });
                }
                case 'discussion.get': {
                    const { discussionId } = DiscussionGetInputV1Schema.parse(value);
                    const { discussion, messages } = threads.get(discussionId)!;
                    return { v: 1, serverId, discussion: { ...discussion, messageSeq: messages.length } };
                }
                case 'discussion.read': {
                    const read = DiscussionReadInputV1Schema.parse(value);
                    const { messages } = threads.get(read.discussionId)!;
                    const { messageId, afterSeq = 0, throughSeq = messages.length } = read;
                    return DiscussionReadResultV1Schema.parse({ v: 1, serverId, discussionId: read.discussionId,
                        messages: messages.filter(({ id, seq }) => messageId === undefined ? seq > afterSeq && seq <= throughSeq : id === messageId),
                        hasMoreOlder: false, messageSeq: messages.length, incomplete: false });
                }
                case SESSION_INPUT_HANDOFF_ACTION_ID_V1: {
                    const input = value as PluginActionInputById[typeof SESSION_INPUT_HANDOFF_ACTION_ID_V1];
                    return handoffActions.execute(id, input, options);
                }
                default: throw new Error(`Unexpected native action: ${id}`);
            }
        },
    };
    const actions = nativeActions as ActionsService;
    const storage = { account: { kv: { async get() { return null; } } } } as unknown as StorageService;
    const kit = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services: { actions, storage, ...(designBuilds ? { designBuilds } : {}) } });
    return {
        invoke: (action: string, input: Parameters<typeof kit.invokeAction>[1],
            caller?: Pick<NonNullable<Parameters<typeof kit.invokeAction>[2]>, 'surface' | 'sessionId'>) =>
            kit.invokeAction(action, input, { accountScope, sessionTargetsV1, ...caller }),
        executeNative: actions.execute, selection: currentSelection, rows, titles, revisions, advance, storedBodyAt, decideProposal, inaccessible, proposals, messageWrites, artifactReads, dispose: () => kit.dispose(),
        decideHandoff: (decision: 'approve' | 'reject', artifactId = handoffApprovalId) => executor.execute('approval.request.decide', {
            artifactId, decision,
        }, { ...approvalContext, serverIdentityId: serverId, authority: 'present_user' }),
        readHandoffApproval: (artifactId: string) => {
            const handoffApproval = handoffApprovals.get(artifactId);
            const settled = handoffApproval?.status === 'executed' || handoffApproval?.status === 'rejected';
            const result = handoffApproval?.status === 'rejected'
                ? { ok: false, errorCode: 'approval_rejected', error: 'approval_rejected' }
                : handoffApproval && buildActionExecuteResultFromRecordedApprovalExecution(handoffApproval);
            return { settled, result };
        },
        get sends() {
            return messageWrites.map(write => ({
                session: { serverId: write.serverId, sessionId: write.sessionId },
                idempotencyKey: write.idempotencyKey,
                input: { text: write.message, attachments: write.attachments },
            }));
        },
        async resolveAttachment(
            attachment: NonNullable<ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input']['attachments']>[number],
            requesterAccountSignInUnavailable?: true,
        ) {
            const runtime = kit.registration('composerAttachments', attachment.attachmentLocalId);
            if (!runtime?.resolveForDispatch) throw new Error('The selected references do not reach agent dispatch');
            const request = { sessionId: targetSession.sessionId, localId: 'pending', attachments: [
                { instanceId: 'selection', key: attachment.value.key, value: attachment.value.value as JsonValue },
            ] };
            const context = { signal: new AbortController().signal, requesterAccountSignInUnavailable } as PluginInvocationContext;
            return ComposerAttachmentResolveResultV1Schema.parse(await runtime.resolveForDispatch(request, context));
        },
    };
}
