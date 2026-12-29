import type { ArtifactActionInputV1, ArtifactActionResultV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { readArtifactExportContentV1 } from '@happier-dev/protocol/artifacts/artifactExportV1';
import { ARTIFACT_HTML_BUNDLE_MIME_V1, artifactHtmlBundleFromBodyV1, isArtifactHtmlHeaderV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { getFileLanguageFromPath } from '@happier-dev/protocol/machines/fileLanguage';

import { decodeBase64 } from '@/encryption/base64';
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
    const revision = args.bodyVersion === undefined ? undefined : { bodyVersion: args.bodyVersion };
    const artifact = openedArtifact?.id === args.artifactId && (!revision || openedArtifact.bodyVersion === revision.bodyVersion)
        ? openedArtifact : await account.readArtifact(args.artifactId, { signal, prepareRecipientKeys: false, revision });
    account.assertCurrent();
    signal?.throwIfAborted();
    if (!artifact) return revision
        ? { ok: false, errorCode: 'artifact_revision_unavailable', error: 'The exact Artifact revision is unavailable.' }
        : { ok: false, errorCode: 'not_found', error: 'not_found' };
    if (!artifact.isDecrypted) return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
    if (revision && args.reference && !sameStrictJsonValue(args.reference, artifact.body)) {
        return { ok: false, errorCode: 'invalid_parameters', error: 'The file reference does not match the selected Artifact revision.' };
    }
    const header = artifact.rawHeader ?? null;
    const body = (revision ? artifact.body : args.reference ?? artifact.body) ?? null;
    const content = await readArtifactExportContentV1({ id: artifact.id, header, body,
        revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion! } }, signal);
    if (!content.ok) return content;
    let fileName = args.fileName ?? (artifact.title || args.artifactId);
    let bytes: Uint8Array;
    let mimeType: string;
    if ('bytes' in content) {
        bytes = content.bytes;
        if (isArtifactHtmlHeaderV1(header)) {
            fileName = sanitizeFileUriSegment(/\.html$/i.test(fileName) ? fileName : `${fileName}.html`, `${args.artifactId}.html`);
            mimeType = 'text/html';
            if (header?.mime === ARTIFACT_HTML_BUNDLE_MIME_V1) {
                const bundle = artifactHtmlBundleFromBodyV1(bytes, header.mime, 'stored');
                bytes = decodeBase64(bundle.files[bundle.entrypoint].contentBase64);
            }
        } else {
            const language = getFileLanguageFromPath(fileName);
            const codeFile = /[^./\\]\.[^./\\]+$/.test(fileName) && language && !['markdown', 'mdx', 'text'].includes(language);
            fileName = sanitizeFileUriSegment(codeFile || /\.md$/i.test(fileName) ? fileName : `${fileName}.md`, `${args.artifactId}.md`);
            mimeType = codeFile ? 'text/plain;charset=utf-8' : 'text/markdown;charset=utf-8';
        }
    } else {
        bytes = await account.readArtifactBinary(args.artifactId, content.reference, signal, artifact);
        mimeType = content.reference.mime;
    }
    account.assertCurrent();
    signal?.throwIfAborted();
    const status = await saveFileBytes({ bytes, fileName, mimeType,
        isCurrent: () => !signal?.aborted && account.accountLifetime.isCurrent() });
    return { artifactId: args.artifactId, destination: 'client', status, fileName, sizeBytes: bytes.length, ...revision };
}
