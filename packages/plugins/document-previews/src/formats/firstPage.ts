import type { ArtifactHtmlBundleV1 } from '@happier-dev/plugin-sdk/ui';

import { previewDocumentBytes } from '../preview.js';
import { previewOffice } from './office.js';

export type OfficeFirstPageFormat = Parameters<typeof previewOffice>[0];

/** The first page for a small picture of an office file, a sheet in the file's own look; null when there is none to show. */
export async function readOfficeFirstPage(bytes: Uint8Array, format: OfficeFirstPageFormat, signal?: AbortSignal): Promise<ArtifactHtmlBundleV1 | null> {
    const preview = await previewDocumentBytes(bytes, (archive, reading) => previewOffice(format, archive, reading, true), signal);
    const [first] = preview.parts;
    const page = first && await preview.select(first.id, signal);
    return page?.kind === 'document' ? page.bundle : null;
}
