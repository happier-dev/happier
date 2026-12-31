import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

import type { AttachmentsUploadFileSource } from '@/sync/domains/attachments/attachmentsUploadFileSource';
import { prepareAttachmentPayloads, type PreparedAttachmentPayloads } from '@/sync/domains/attachments/prepareAttachmentPayloads';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { artifactContentUnavailable, captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

export type DiscussionGuestPassOnPicture = Readonly<{
    source: Extract<AttachmentsUploadFileSource, { kind: 'memory' }>;
    name: string;
    sizeBytes: number;
    mediaType: string;
    prepared: PreparedAttachmentPayloads;
}>;

export type DiscussionGuestPassOnPictures =
    | Readonly<{ kind: 'ready'; pictures: readonly DiscussionGuestPassOnPicture[] }>
    | Readonly<{ kind: 'unavailable'; errorCode: string }>;

/** A photo the guest marked, with the id its copy keeps through every retry. */
export type DiscussionGuestPassOnMark = Readonly<{ frameId: string; nodeId: string; draftId: string }>;

/** Prepare the marked review images, in the guest's order, for the local card, using only the signed-in Home's Artifact read. */
export async function loadDiscussionGuestPassOnPictures(input: Readonly<{
    scope: ServerAccountScope;
    artifactId: string;
    marks: readonly DiscussionGuestPassOnMark[];
    maxFileBytes: number;
    signal?: AbortSignal;
}>): Promise<DiscussionGuestPassOnPictures> {
    const { scope, artifactId, marks, signal } = input;
    if (marks.length === 0) return { kind: 'ready', pictures: [] };
    try {
        const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
        try {
            const artifact = await account.readArtifact(artifactId, { fresh: true, signal });
            // A deleted Design takes its photos along; the guest's words can still go on.
            if (!artifact) return { kind: 'ready', pictures: [] };
            if (!artifact.isDecrypted) throw artifactContentUnavailable(artifact);
            const header = artifact.rawHeader ?? artifact.header;
            const body = artifact.body;
            if (!header) throw artifactContentUnavailable(artifact);
            const { kind } = header;
            if (kind !== DESIGN_PREVIEW_ARTIFACT_KIND_V1 && kind !== DESIGN_WORK_ARTIFACT_KIND_V1) {
                return { kind: 'ready', pictures: [] };
            }
            if (body == null) throw artifactContentUnavailable(artifact);

            const { openPublishedDesignContentV1, decodeDesignWorkContent } = await import('@happier-dev/plugins-design/published-content');
            const content = typeof body === 'string' ? body : await account.readArtifactBinary(artifactId, body, signal, artifact);
            const design = kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1
                ? openPublishedDesignContentV1('designTemplate', typeof content === 'string' ? new TextEncoder().encode(content) : content, true)
                : decodeDesignWorkContent({ header, body }, typeof content === 'string' ? undefined : content, { includeAssets: true });
            const scene = 'content' in design ? design.content : design.work;
            const pictures: DiscussionGuestPassOnPicture[] = [];
            for (const { frameId, nodeId, draftId } of marks) {
                const frame = 'frames' in scene ? scene.frames[frameId] : undefined;
                const node = frame?.layerTree?.nodes[nodeId];
                const asset = node?.kind === 'element' && node.assetId ? design.media?.assets.get(node.assetId) : undefined;
                if (!asset?.mime.startsWith('image/')) continue;
                // A Design keeps no file name, and people read this one in lists and downloads.
                const extension = asset.mime.slice('image/'.length).split('+', 1)[0];
                const name = `photo-${pictures.length + 1}.${extension}`;
                const source = { kind: 'memory', bytes: asset.bytes, name, mimeType: asset.mime } as const;
                const prepared = await prepareAttachmentPayloads({ drafts: [{ id: draftId, source }], maxFileBytes: input.maxFileBytes, signal });
                pictures.push({ source, name, sizeBytes: asset.bytes.byteLength, mediaType: asset.mime, prepared });
            }
            account.assertCurrent();
            return { kind: 'ready', pictures };
        } finally {
            account.dispose();
        }
    } catch (error) {
        return { kind: 'unavailable', errorCode: readActionErrorCodeV1(error) ?? (signal?.aborted ? 'canceled' : 'design_content_unavailable') };
    }
}
