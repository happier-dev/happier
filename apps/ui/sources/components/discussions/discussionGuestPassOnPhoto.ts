import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, readDesignPreviewFrozenV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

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
    /** `question`: what the link's own copy asked, when the guest's words answer it. */
    | Readonly<{ kind: 'ready'; pictures: readonly DiscussionGuestPassOnPicture[]; question?: string }>
    | Readonly<{ kind: 'unavailable'; errorCode: string }>;

/** A photo the guest marked, with the id its copy keeps through every retry. */
export type DiscussionGuestPassOnMark = Readonly<{ frameId: string; nodeId: string; draftId: string }>;

/** The question a link's copy asks. A copy frozen after the words may ask another one than the guest read. */
function readAskedByLink(header: Readonly<Record<string, unknown>>, writtenAt: number | undefined): Readonly<{ question?: string }> {
    const frozen = readDesignPreviewFrozenV1(header);
    const { reviewQuestion } = header;
    return frozen && writtenAt !== undefined && frozen.at <= writtenAt && typeof reviewQuestion === 'string' && reviewQuestion.trim()
        ? { question: reviewQuestion } : {};
}

/**
 * Prepare what the guest answered for the local card: the link's question and the marked images, in the guest's order,
 * using only the signed-in Home's Artifact read.
 */
export async function loadDiscussionGuestPassOnPictures(input: Readonly<{
    scope: ServerAccountScope;
    artifactId: string;
    marks: readonly DiscussionGuestPassOnMark[];
    askedByLinkAt?: number;
    maxFileBytes: number;
    signal?: AbortSignal;
}>): Promise<DiscussionGuestPassOnPictures> {
    const { scope, artifactId, marks, signal } = input;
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
            const asked = readAskedByLink(header, input.askedByLinkAt);
            if (marks.length === 0) return { kind: 'ready', pictures: [], ...asked };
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
            return { kind: 'ready', pictures, ...asked };
        } finally {
            account.dispose();
        }
    } catch (error) {
        return { kind: 'unavailable', errorCode: readActionErrorCodeV1(error) ?? (signal?.aborted ? 'canceled' : 'design_content_unavailable') };
    }
}
