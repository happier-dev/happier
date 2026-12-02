import { expect } from 'vitest';
import { computeSha256HexDigest, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { ActionExecutionOptions, ActionsService } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { ArtifactBodyV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactAccessActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { DiscussionReplyInputV1Schema } from '@happier-dev/protocol/discussions/actions';
import { SessionInputHandoffInputV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputHandoffV1';
import { runSessionInputHandoffV1 } from '@happier-dev/protocol/sessions/messages/runSessionInputHandoffV1';
import { ComposerAttachmentResolveResultV1Schema } from '@happier-dev/protocol/plugins/contributions/composerAttachmentRuntimeV1';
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
                    const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
                    if (inaccessible.has(artifactId)) throw new PluginError({ code: 'artifact_not_found', message: 'Artifact unavailable' });
                    return ArtifactActionOutputSchemasV1[id].parse({ artifact: rows.has(artifactId) ? {
                        artifactId, ownerAccountId: team && artifactId === 'destination' ? 'installed-owner' : accountScope.accountId,
                        access: team && artifactId === 'destination' ? 'edit' : 'owner', publicAudience: 'none',
                        header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 }, revision: revisions.get(artifactId),
                        body: JSON.stringify(rows.get(artifactId)), seq: 1, createdAt: 1, updatedAt: 1, storedSizeBytes: 1,
                    } : null });
                }
                case 'artifact.revisions.list': {
                    const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
                    if (inaccessible.has(artifactId)) throw new PluginError({ code: 'artifact_not_found', message: 'Artifact unavailable' });
                    const history = retained.get(artifactId);
                    const transfer = options?.artifactBinaryTransfer?.retained;
                    const bytes = transfer ? history?.get(transfer.bodyVersion)?.bytes : undefined;
                    if (bytes) transfer?.opened(artifactId, bytes);
                    return ArtifactActionOutputSchemasV1[id].parse({ artifactId, retentionCount: 10,
                        revisions: [...(history ?? [])].map(([bodyVersion, { body }]) => ({
                            bodyVersion, body, createdAt: 1, sizeBytes: 1,
                        })),
                    });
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
                case 'discussion.reply': {
                    const reply = DiscussionReplyInputV1Schema.parse(value);
                    proposals.push(reply);
                    return { message: { id: 'proposal-message' } };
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
