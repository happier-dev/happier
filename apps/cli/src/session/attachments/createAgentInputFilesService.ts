import type { AgentSessionInputFilesService } from '@happier-dev/plugin-sdk/agents/runtime';

import { configuration } from '@/configuration';
import { verifySessionStructuredImageInput } from './resolveTrustedSessionAttachmentLocalImagePaths';

/** Host byte-verification service shared by Agent Sessions and detached Runs. */
export function createAgentInputFilesService(params: Readonly<{
    signal: AbortSignal;
    directory: string;
    sessionId?: string;
    assertAvailable?(): void;
}>): AgentSessionInputFilesService {
    return Object.freeze({
        async readVerifiedImage(input, options) {
            params.assertAvailable?.();
            const signal = options?.signal ? AbortSignal.any([params.signal, options.signal]) : params.signal;
            signal.throwIfAborted();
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
