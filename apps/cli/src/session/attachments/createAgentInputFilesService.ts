import type { AgentSessionInputFilesService, AgentSessionVerifiedImageInput } from '@happier-dev/plugin-sdk/agents/runtime';

import { SESSION_ATTACHMENT_UPLOAD_STRUCTURED_INPUT_PROVENANCE_KIND } from '@happier-dev/protocol/runtime/input/imageInputV1';

import { configuration } from '@/configuration';
import { isSessionMediaImageMimeType, sniffSessionMediaMimeType } from '@/session/media/mime';
import { verifySessionStructuredImageInput } from './resolveTrustedSessionAttachmentLocalImagePaths';

/** Project bytes already opened by the admitted resource owner into the Agent image service's format. */
export function projectVerifiedArtifactInputImage(bytes: Uint8Array, declaredMime: string): AgentSessionVerifiedImageInput | null {
    if (bytes.byteLength > configuration.filesUploadMaxFileBytes) return null;
    const mimeType = sniffSessionMediaMimeType(bytes);
    if (!mimeType || !isSessionMediaImageMimeType(mimeType) || mimeType !== declaredMime) return null;
    const base64 = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    return Object.freeze({ url: `data:${mimeType};base64,${base64}`, mimeType });
}

/** Host byte-verification service shared by Agent Sessions and detached Runs. */
export function createAgentInputFilesService(params: Readonly<{
    signal: AbortSignal;
    directory: string;
    sessionId?: string;
    acceptInlineVoiceImages?: true;
    assertAvailable?(): void;
    readVerifiedWorkflowImage?: (input: Parameters<AgentSessionInputFilesService['readVerifiedImage']>[0]) => AgentSessionVerifiedImageInput | null;
}>): AgentSessionInputFilesService {
    return Object.freeze({
        async readVerifiedImage(input, options) {
            params.assertAvailable?.();
            const signal = options?.signal ? AbortSignal.any([params.signal, options.signal]) : params.signal;
            signal.throwIfAborted();
            const workflowImage = input.kind === 'image' ? params.readVerifiedWorkflowImage?.(input) : null;
            if (workflowImage) return workflowImage;
            if (input.kind === 'image' && (params.acceptInlineVoiceImages
                || (typeof input.provenance === 'object' && input.provenance && 'kind' in input.provenance
                    && input.provenance.kind === SESSION_ATTACHMENT_UPLOAD_STRUCTURED_INPUT_PROVENANCE_KIND))
                && input.mimeType && input.url?.startsWith(`data:${input.mimeType};base64,`)) {
                const base64 = input.url.slice(input.url.indexOf(',') + 1);
                const byteCount = Buffer.byteLength(base64, 'base64');
                if (byteCount > configuration.filesUploadMaxFileBytes) return null;
                return projectVerifiedArtifactInputImage(Buffer.from(base64, 'base64'), input.mimeType);
            }
            const verification = await verifySessionStructuredImageInput({
                cwd: params.directory,
                ...(params.sessionId ? { sessionId: params.sessionId } : {}),
                image: input,
                maxBytes: configuration.filesUploadMaxFileBytes,
            });
            params.assertAvailable?.();
            signal.throwIfAborted();
            if (verification.status !== 'verified') return null;
            return Object.freeze({
                url: `data:${verification.mimeType};base64,${verification.bytes.toString('base64')}`,
                mimeType: verification.mimeType,
                filename: verification.filename,
            });
        },
    });
}
