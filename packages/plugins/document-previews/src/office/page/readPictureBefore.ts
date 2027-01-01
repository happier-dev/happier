import { decodeBase64, computeSha256HexDigest } from '@happier-dev/plugin-sdk/protocol';
import type { OpenableContentRef, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import type { OfficePlace, OfficeSource } from '../address.js';
import { OFFICE_ACTION_REFS } from '../officeActionIds.js';
import { exactPptxShape, inspectPptxPicture } from '../pptxPicture.js';

export type PictureDelta = Readonly<{ place: OfficePlace; part?: 'picture' | 'pictureDescription' | undefined }>;

type BeforeChange = Readonly<{
    changeId: string;
    source: OfficeSource;
    before: { sha256: string };
}>;

export type ArtifactPictureBefore = Readonly<{
    ref: Extract<OpenableContentRef, { kind: 'artifact' }>;
    revision: string;
}>;

type ReadPictureHost = Pick<PluginUiHostApi, 'executeAction' | 'readOpenableContent'> & {
    before?: ArtifactPictureBefore;
};

export async function readPictureBefore({ host, change, delta, signal }: {
    host: ReadPictureHost; change: BeforeChange; delta: PictureDelta; signal?: AbortSignal;
}): Promise<Blob | null> {
    const place = delta.part === 'picture' && exactPptxShape(delta.place);
    if (!place || signal?.aborted) return null;
    try {
        if (change.source.kind === 'workspaceFile' || !host.before) {
            const result = await host.executeAction(OFFICE_ACTION_REFS.inspect, {
                changeId: change.changeId, pictureBefore: place,
                ...(change.source.kind === 'workspaceFile' ? { source: change.source } : {}),
            }, { signal });
            if (!result || typeof result !== 'object' || !('kind' in result) || result.kind !== 'picture_before'
                || !('base64' in result) || typeof result.base64 !== 'string'
                || !('contentType' in result) || typeof result.contentType !== 'string' || signal?.aborted) return null;
            return new Blob([Uint8Array.from(decodeBase64(result.base64, 'base64'))], { type: result.contentType });
        }
        const before = host.before;
        if (!before) return null;
        const result = await host.readOpenableContent({ ref: before.ref, expectedRevision: before.revision }, { signal });
        if (result.status !== 'ready' || result.content.kind !== 'base64') return null;
        const bytes = decodeBase64(result.content.base64, 'base64');
        if (computeSha256HexDigest(bytes) !== change.before.sha256) return null;
        const picture = await inspectPptxPicture({ bytes, place });
        if (!picture.image || signal?.aborted) return null;
        return new Blob([Uint8Array.from(picture.image.bytes)], { type: picture.image.contentType });
    } catch {
        return null;
    }
}
