import type { ArtifactActionInputV1, ArtifactActionResultV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { readArtifactExportContentV1 } from '@happier-dev/protocol/artifacts/artifactExportV1';

import { saveFileBytes } from '@/sync/runtime/files/saveFileBytes';
import { sanitizeFileUriSegment } from '@/sync/runtime/files/fileUriPath';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { LazyActionAccountContext } from './actionAccountContext';

/** Both the editor and automated callers export through the admitted Artifact Action. */
export async function exportArtifactToClient(
    account: LazyActionAccountContext,
    args: Extract<ArtifactActionInputV1<'artifact.export'>, { destination: 'client' }>,
    signal?: AbortSignal,
    openedArtifact?: DecryptedArtifact,
): Promise<ArtifactActionResultV1<'artifact.export'> | Readonly<{ ok: false; errorCode: string; error: string }>> {
    const artifact = openedArtifact ?? await account.readArtifact(args.artifactId, { signal, prepareRecipientKeys: false });
    account.assertCurrent();
    signal?.throwIfAborted();
    if (!artifact) return { ok: false, errorCode: 'not_found', error: 'not_found' };
    if (!artifact.isDecrypted) return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
    const content = await readArtifactExportContentV1({ id: artifact.id, header: artifact.rawHeader ?? null,
        body: args.reference ?? artifact.body ?? null,
        revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion! } }, signal);
    if (!content.ok) return content;
    let fileName = args.fileName ?? (artifact.title || args.artifactId);
    let bytes: Uint8Array;
    let mimeType: string;
    if ('bytes' in content) {
        fileName = sanitizeFileUriSegment(/\.md$/i.test(fileName) ? fileName : `${fileName}.md`, `${args.artifactId}.md`);
        bytes = content.bytes;
        mimeType = 'text/markdown;charset=utf-8';
    } else {
        bytes = await account.readArtifactBinary(args.artifactId, content.reference, signal, artifact);
        mimeType = content.reference.mime;
    }
    account.assertCurrent();
    signal?.throwIfAborted();
    const status = await saveFileBytes({ bytes, fileName, mimeType,
        isCurrent: () => !signal?.aborted && account.accountLifetime.isCurrent() });
    return { artifactId: args.artifactId, destination: 'client', status, fileName, sizeBytes: bytes.length };
}
