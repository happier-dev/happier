import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/discussions/actions';
import { expect } from 'vitest';
import { computeSha256HexDigest, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { DiscussionCreateResultV1Schema, DiscussionPostResultV1Schema, DiscussionReplyInputV1Schema, type ActionExecutionOptions, type ActionsService } from '@happier-dev/plugin-sdk/actions';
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
import { runSessionInputHandoffV1, SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { ComposerAttachmentResolveResultV1Schema } from '../../../../apps/cli/src/plugins/testkit/pluginHostContracts.testkit.js';
import { activate, activateAccount, manifest } from '../src/manifest.js';
import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../src/artifacts/designPackageV1.js';
import { DesignWorkV1Schema } from '../src/artifacts/designWorkV1.js';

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

export async function createDesignMixFixture({ team = false, firstVariant = pinned('first') }: {
    team?: boolean;
    firstVariant?: ReturnType<typeof pinned>;
} = {}) {
    const accountScope = { serverId, accountId: 'requester' };
    const rows = new Map([
        ['destination', work('Existing design')],
        [firstVariant.ref.artifactId, work('First selected section', firstVariant)],
        ['second', work('Second selected text')],
    ]);
    const revisions = new Map([...rows.keys()].map(id => [id, revision]));
    revisions.set(firstVariant.ref.artifactId, firstVariant.revision);
    type RetainedBody = { body: ArtifactBodyV1; bytes?: Uint8Array };
    const retained = new Map<string, Map<number, RetainedBody>>();
    function advance(artifactId: string, next: ReturnType<typeof work>, { packagePrevious = false } = {}) {
        const previous = revisions.get(artifactId)!;
        const history = retained.get(artifactId) ?? new Map<number, RetainedBody>();
        const snapshot = JSON.stringify(rows.get(artifactId));
        const bytes = packagePrevious ? encodeDesignPackageV1({ snapshot, assets: [] }) : undefined;
        const body = bytes ? { blobId: '813ab162-01b7-4ab1-af93-3d873b2a1b29', mime: DESIGN_PACKAGE_MIME_V1,
            sizeBytes: bytes.byteLength, sha256: computeSha256HexDigest(bytes) } : snapshot;
        history.set(previous.bodyVersion, { body, bytes });
        retained.set(artifactId, history);
        rows.set(artifactId, next);
        revisions.set(artifactId, { headerVersion: previous.headerVersion + 1, bodyVersion: previous.bodyVersion + 1 });
    }
    const currentSelection = { ...selection, variants: [
        { ...selection.variants[0]!, ...firstVariant }, ...selection.variants.slice(1),
    ] };
    const inaccessible = new Set<string>();
    const proposals: unknown[] = [];
    const sends: unknown[] = [];
    // The test host's native transport boundary stands in for Home and the Session sender.
    const actions = {
        async execute(id: string, value: unknown, options?: ActionExecutionOptions) {
            switch (id) {
                case 'artifact.get': {
                    const { artifactId, revision: selected } = ArtifactActionInputSchemasV1[id].parse(value);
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
                    if (previous?.bytes) options?.artifactBinaryTransfer?.opened?.(artifactId, previous.bytes);
                    return ArtifactActionOutputSchemasV1[id].parse({ artifact: {
                        artifactId, ownerAccountId: team && artifactId === 'destination' ? 'installed-owner' : accountScope.accountId,
                        access: team && artifactId === 'destination' ? 'edit' : 'owner', publicAudience: 'none',
                        header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 }, revision: { headerVersion: current.headerVersion, bodyVersion },
                        body: previous?.body ?? JSON.stringify(rows.get(artifactId)),
                        seq: 1, createdAt: 1, updatedAt: 1, storedSizeBytes: 1,
                    } });
                }
                case 'artifact.access.grants.list':
                    return ArtifactAccessActionOutputSchemasV1[id].parse({
                        artifactId: 'destination', ownerAccountId: team ? 'installed-owner' : accountScope.accountId,
                        access: team ? 'edit' : 'owner', grants: team ? [{ principal: { kind: 'team', teamId: 'team' },
                            accessLevel: 'edit', createdByAccountId: 'installed-owner', createdAt: 1, display: { name: 'Design Team' } }] : [],
                    });
                case 'artifact.update': {
                    const edit = ArtifactActionInputSchemasV1[id].parse(value);
                    const expected = edit.expectedRevision;
                    const current = revisions.get(edit.artifactId);
                    if (expected.headerVersion !== current?.headerVersion || expected.bodyVersion !== current.bodyVersion) {
                        throw new PluginError({ code: 'version_mismatch', message: 'Artifact changed' });
                    }
                    if (!('body' in edit)) throw new Error('Expected the inline Design write');
                    advance(edit.artifactId, DesignWorkV1Schema.parse(JSON.parse(edit.body)));
                    return ArtifactActionOutputSchemasV1[id].parse({ artifactId: edit.artifactId, revision: revisions.get(edit.artifactId) });
                }
                case 'discussion.create': {
                    const input = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.create'].parse(value);
                    const producerV1 = null;
                    proposals.push(input);
                    const messageRef = { kind: 'discussion', discussion: { serverId, discussionId: 'new-design-discussion' }, messageId: 'root-proposal' };
                    return DiscussionCreateResultV1Schema.parse({
                        v: 1, serverId, discussion: {
                            id: 'new-design-discussion', encryptionMode: 'plain', title: input.title, anchor: input.anchor,
                            ownerAccountId: accountScope.accountId, access: 'owner', keyReadiness: true, dataEncryptionKey: null,
                            creationLocalId: input.creationLocalId, messageSeq: 1, archivedAt: null, lastReadSeq: null,
                            unreadCount: 0, unreadMentionCount: 0, recentAuthorAccountIds: [],
                            capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true,
                                sendToSession: true, manageAccess: true, leave: false },
                            latestMessage: { id: 'root-proposal', seq: 1, createdAt: 1, localId: input.firstMessage.localId,
                                authorAccountId: accountScope.accountId, accountActor: null, producerV1 },
                        },
                        firstMessage: { id: 'root-proposal', seq: 1, discussionId: 'new-design-discussion', createdAt: 1,
                            localId: input.firstMessage.localId, authorAccountId: accountScope.accountId, accountActor: null,
                            producerV1, mentionedAccountIds: [], messageRef, content: input.firstMessage.content,
                            docEditProposalDispositionV1: { state: 'open' } },
                    });
                }
                case 'discussion.reply': {
                    const reply = DiscussionReplyInputV1Schema.parse(value);
                    proposals.push(reply);
                    return DiscussionPostResultV1Schema.parse({
                        v: 1, serverId, messageSeq: 2,
                        message: { id: 'proposal-message', seq: 2, discussionId: reply.discussionId, createdAt: 2,
                            localId: reply.localId, authorAccountId: accountScope.accountId, accountActor: null,
                            producerV1: null, mentionedAccountIds: [], content: reply.content,
                            messageRef: { kind: 'discussion', discussion: { serverId, discussionId: reply.discussionId }, messageId: 'proposal-message' },
                            docEditProposalDispositionV1: { state: 'open' } },
                    });
                }
                case 'session.input.handoff': {
                    expect(options?.sessionAddress).toEqual(session);
                    const request = SessionInputHandoffInputV1Schema.parse(value);
                    return runSessionInputHandoffV1(request, { async send(input) {
                        sends.push(input);
                        return { ok: true, result: { status: 'accepted', localId: 'pending' } };
                    } }, { resolvedSession: session });
                }
                default: throw new Error(`Unexpected native action: ${id}`);
            }
        },
    } as ActionsService;
    const storage = { account: { kv: { async get() { return null; } } } } as StorageService;
    const kit = await createPluginTestkit({ manifest, module: { activate, activateAccount }, services: { actions, storage } });
    const sessionTargetsV1 = { actionId: 'action.invoke', field: 'sessionId', targets: [session], selector: false };
    return {
        invoke: (action: string, input: Parameters<typeof kit.invokeAction>[1]) => kit.invokeAction(action, input, { accountScope, sessionTargetsV1 }),
        selection: currentSelection, rows, revisions, advance, inaccessible, proposals, sends, dispose: () => kit.dispose(),
        async resolveAttachment(attachment: NonNullable<ReturnType<typeof SessionInputHandoffInputV1Schema.parse>['input']['attachments']>[number]) {
            const runtime = kit.registration('composerAttachments', attachment.attachmentLocalId);
            if (!runtime?.resolveForDispatch) throw new Error('The selected references do not reach agent dispatch');
            const request = { sessionId: session.sessionId, localId: 'pending', attachments: [
                { instanceId: 'selection', key: attachment.value.key, value: attachment.value.value },
            ] };
            const context = { signal: new AbortController().signal } as PluginInvocationContext;
            return ComposerAttachmentResolveResultV1Schema.parse(await runtime.resolveForDispatch(request, context));
        },
    };
}
