import { posix } from 'node:path';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolObject, encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { findUnboundMedia } from './postDraft.js';
import { hashBytes } from './postHash.js';
import { artifactRevision, closed, mimeType, scheduledProject, sha256, text, timestamp, type StoredAttachment, type StoredPart } from './postRecords.js';
import { refusal, type Media } from './providers/contract.js';

const mediaTypes = new Map<string, Media['type']>([
    ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.mp4', 'video/mp4'],
]);

async function readArtifact(attachment: { artifactId?: string; artifactRevision?: StoredAttachment['artifactRevision']; path?: string }, context: PluginInvocationContext) {
    const { artifactId, artifactRevision, path } = attachment;
    if (!artifactId) throw refusal('media_file_missing');
    let bytes: Uint8Array | undefined;
    const result = await context.services.actions.execute('artifact.get', { artifactId, revision: artifactRevision }, {
        signal: context.signal,
        artifactBinaryTransfer: { opened: (id, data) => { if (id === artifactId) bytes = data; } },
    });
    if (isPluginActionApprovalRequestCreated(result)) throw refusal('approval_required');
    if (!result.artifact || !bytes) throw refusal('media_file_missing', path ? { path } : undefined);
    return { bytes, revision: result.artifact.revision };
}

async function artifactBytes(attachment: Parameters<typeof readArtifact>[0], context: PluginInvocationContext) {
    return (await readArtifact(attachment, context)).bytes;
}

export function detectSocialMediaType(data: Uint8Array): Media['type'] | undefined {
    if (data.length >= 8 && data[0] === 137 && data[1] === 80 && data[2] === 78 && data[3] === 71 &&
        data[4] === 13 && data[5] === 10 && data[6] === 26 && data[7] === 10) return 'image/png';
    if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
    if (data.length >= 12 && Buffer.from(data.subarray(4, 8)).toString('ascii') === 'ftyp') return 'video/mp4';
}

const mediaSuffix = { 'image/png': 'png', 'image/jpeg': 'jpg', 'video/mp4': 'mp4' } as const;

export const prepareMediaInput = defineProtocolObject({
    path: text.optional(), altText: text.optional(), artifactId: text.optional(), artifactRevision: artifactRevision.optional(),
    /** Where `path` lives when the caller has no workspace (an app page): the file is captured as an Artifact from there. */
    project: scheduledProject.optional(),
    /**
     * The digest, MIME type and size the capture that wrote this exact Artifact revision reported (Design's `screenshot`).
     * Attaching compares them with that revision's own recorded body, without reading the bytes; every publish and
     * schedule reads the bytes. Either refuses `media_changed` when they differ.
     */
    sha256: sha256.optional(), mimeType: mimeType.optional(), size: timestamp.optional(),
}, closed);

export async function prepareMedia(input: ReturnType<typeof prepareMediaInput.parse>, context: PluginInvocationContext) {
    const { path, artifactId, altText, project } = input;
    if ((!path && !artifactId) || (input.artifactRevision && !artifactId)) throw refusal('invalid_input');
    if (input.sha256 || input.mimeType || input.size !== undefined) {
        const { artifactRevision: revision, sha256: digest, mimeType: type, size } = input;
        if (!artifactId || !revision || !digest || !type || path !== undefined || project) throw refusal('invalid_input');
        const name = 'attachment.' + mediaSuffix[type];
        const opened = await context.services.actions.execute('artifact.get', { artifactId, revision }, { signal: context.signal });
        if (isPluginActionApprovalRequestCreated(opened)) throw refusal('approval_required');
        if (!opened.artifact) throw refusal('media_file_missing', { path: name });
        const { body } = opened.artifact;
        if (!body || typeof body !== 'object' || body.sha256 !== digest || body.mime !== type ||
            (size !== undefined && body.sizeBytes !== size)) throw refusal('media_changed', { path: name });
        return {
            path: name, ...(altText === undefined ? {} : { altText }),
            artifactId, artifactRevision: revision, sha256: digest, mimeType: type, ...(size === undefined ? {} : { size }),
        };
    }
    const normalizedPath = path?.replaceAll('\\', '/');
    const projectType = normalizedPath && mediaTypes.get(posix.extname(normalizedPath).toLowerCase());
    const captured = !artifactId && normalizedPath && project && projectType
        ? await publishArtifact(normalizedPath, projectType, project, context) : undefined;
    if (isPluginActionApprovalRequestCreated(captured)) throw refusal('approval_required');
    const artifact = captured ? await readArtifact({ artifactId: captured.artifactId, artifactRevision: captured.revision }, context)
        : artifactId ? await readArtifact(input, context) : undefined;
    const source = artifact ? undefined : await localMedia({ path: path! }, context, false, project);
    const bytes = artifact?.bytes ?? await source!.read(0, source!.size);
    const mimeType = detectSocialMediaType(bytes);
    if (!mimeType) throw refusal('media_invalid');
    if (artifact && !artifact.revision) throw refusal('media_file_missing');
    return {
        path: path ?? ('attachment.' + mediaSuffix[mimeType]),
        ...(altText === undefined ? {} : { altText }),
        ...(artifact ? { artifactId: captured?.artifactId ?? artifactId!, artifactRevision: artifact.revision } : {}),
        // A file read through its project's Artifact stays pinned to it, so the page can publish it without a workspace.
        ...source?.snapshot,
        sha256: hashBytes(bytes), size: bytes.byteLength, mimeType,
    };
}

export const previewImageInput = defineProtocolObject({ artifactId: text, revision: artifactRevision }, closed);

export async function previewImage(input: ReturnType<typeof previewImageInput.parse>, context: PluginInvocationContext) {
    const bytes = await artifactBytes({ artifactId: input.artifactId, artifactRevision: input.revision }, context);
    const type = detectSocialMediaType(bytes);
    if (type !== 'image/png' && type !== 'image/jpeg') throw refusal('media_invalid');
    return { uri: `data:${type};base64,${encodeBase64(bytes)}` };
}

type MediaProject = { machineId: string; directory: string };

async function publishArtifact(path: string, type: Media['type'], project: MediaProject, context: PluginInvocationContext,
    expectedSha256?: string) {
    const source = {
        path: path.replaceAll('\\', '/'), mime: type,
        workspace: { machineId: project.machineId, rootPath: project.directory },
        ...(expectedSha256 === undefined ? {} : { expectedSha256 }),
    };
    try {
        return await context.services.actions.execute('artifact.publish_from_file', source, { signal: context.signal });
    } catch (error) {
        if (isPluginError(error) && error.code === 'artifact_source_digest_mismatch') throw refusal('media_changed', { path });
        throw error;
    }
}

async function localMedia(attachment: StoredAttachment, context: PluginInvocationContext, scheduled = false, project?: MediaProject) {
    const { fs } = context.services;
    const { signal } = context;
    const { path, sha256: expectedHash } = attachment;
    const relativePath = path.replaceAll('\\', '/');
    const type = attachment.mimeType ?? mediaTypes.get(posix.extname(relativePath).toLowerCase());
    const file = { root: 'workspace' as const, relativePath };
    const missing = () => refusal(scheduled ? 'media_file_missing' : 'media_invalid', { path });
    let snapshot: Pick<StoredAttachment, 'artifactId' | 'artifactRevision'> | undefined;
    const fallback = async (error: unknown) => {
        if (isPluginError(error) && (error.code === 'plugin_fs_not_found' || error.code === 'plugin_fs_root_unavailable')) {
            if (attachment.artifactId) return artifactBytes(attachment, context);
            // App Pages can publish a file through the saved Automation's admitted workspace.
            if (project && type && error.code === 'plugin_fs_root_unavailable') {
                const saved = await publishArtifact(path, type, project, context, expectedHash);
                if (isPluginActionApprovalRequestCreated(saved)) throw refusal('approval_required');
                snapshot = { artifactId: saved.artifactId, artifactRevision: saved.revision };
                return artifactBytes({ ...attachment, ...snapshot }, context);
            }
            throw missing();
        }
        throw error;
    };
    const stat = attachment.artifactId && attachment.artifactRevision
        ? await artifactBytes(attachment, context)
        : await fs.stat(file, { signal }).catch(fallback);
    if (!(stat instanceof Uint8Array) && stat.kind !== 'file') throw missing();
    const size = stat instanceof Uint8Array ? stat.byteLength : stat.size;
    if (attachment.size !== undefined && attachment.size !== size) throw refusal('media_changed', { path });
    let bytes = stat instanceof Uint8Array ? Promise.resolve(stat) : undefined;
    return {
        name: posix.basename(relativePath), type, size, altText: attachment.altText, snapshot,
        deliveryUrl: attachment.mediaDeliveryUrl,
        ...(attachment.artifactId && attachment.artifactRevision ? { artifact: {
            artifactId: attachment.artifactId, revision: attachment.artifactRevision,
        } } : {}),
        async read(start: number, end: number) {
            bytes ??= fs.readFile(file, { signal, maxBytes: size }).catch(error => {
                if (expectedHash && isPluginError(error) && error.code === 'plugin_fs_too_large') throw refusal('media_changed', { path });
                return fallback(error);
            });
            const data = await bytes;
            if (data.byteLength !== size || (attachment.mimeType && detectSocialMediaType(data) !== attachment.mimeType)) {
                throw expectedHash ? refusal('media_changed', { path }) : missing();
            }
            return data.subarray(start, end);
        },
    };
}

export async function localParts(drafts: readonly StoredPart[], context: PluginInvocationContext, scheduled = false, project?: MediaProject) {
    return Promise.all(drafts.map(async part => ({
        text: part.text, article: part.article,
        media: await Promise.all((part.media ?? []).map(async attachment => {
            const media = await localMedia(attachment, context, scheduled, project);
            if (!media.type) throw refusal('media_invalid');
            return { ...media, type: media.type };
        })),
    })));
}

export async function hashParts(drafts: readonly StoredPart[], prepared: readonly MediaPart[]) {
    return Promise.all(drafts.map(async ({ media: attachments, ...part }, index) => ({
        ...part,
        ...(attachments ? { media: await Promise.all(attachments.map(async (attachment, mediaIndex) => {
            const media = prepared[index]!.media![mediaIndex]!;
            const sha256 = media.admittedSha256 ?? hashBytes(await media.read(0, media.size));
            if (attachment.sha256 && attachment.sha256 !== sha256) throw refusal('media_changed', { path: attachment.path });
            return { ...attachment, sha256 };
        })) } : {}),
    })));
}

type MediaPart = { media?: readonly Media[] };

export function requireMediaDigest(drafts: readonly StoredPart[], contentHash?: string) {
    if (contentHash !== undefined) return;
    const unbound = findUnboundMedia(drafts);
    if (unbound) throw refusal('media_digest_required', { path: unbound.path });
}

function artifactUnavailable(error: unknown) {
    return isPluginError(error) && (error.code === 'action_unavailable' || error.code === 'plugin_action_unavailable' ||
        error.code === 'unsupported_action' || error.code === 'artifact_source_unavailable');
}

export async function snapshotParts(
    draft: Awaited<ReturnType<typeof hashParts>>, prepared: Awaited<ReturnType<typeof localParts>>,
    project: MediaProject | undefined, context: PluginInvocationContext,
) {
    return Promise.all(draft.map(async (part, index) => ({
        ...part,
        ...(part.media ? { media: await Promise.all(part.media.map(async (attachment, mediaIndex) => {
            const { path } = attachment;
            const media = prepared[index]!.media[mediaIndex]!;
            if (media.snapshot) return { ...attachment, ...media.snapshot };
            if (attachment.artifactId) return attachment;
            if (!project) throw refusal('artifact_source_unavailable');
            try {
                const saved = await publishArtifact(path, media.type, project, context, attachment.sha256);
                if (isPluginActionApprovalRequestCreated(saved)) return attachment;
                return { ...attachment, artifactId: saved.artifactId, artifactRevision: saved.revision };
            } catch (error) {
                if (artifactUnavailable(error)) return attachment;
                throw error;
            }
        })) } : {}),
    })));
}
