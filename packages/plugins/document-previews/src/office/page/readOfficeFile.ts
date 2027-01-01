import { OpenableContentRefV1Schema, type RenderContext } from '@happier-dev/plugin-sdk/ui';

import { watchWorkspaceDocument } from '../../watchWorkspaceDocument.js';
import { OfficeSourceSchema } from '../address.js';
import { OfficeChangeSchema } from '../contracts.js';
import type { OfficeDocumentOptions } from './useOfficeDocument.js';

export const officeFileExtensions = {
    xlsx: ['.xlsx', '.xlsm'],
    docx: ['.docx'],
    pptx: ['.pptx'],
} as const;

export type HostedOfficeFormat = keyof typeof officeFileExtensions;

export function isHostedOfficeFormat(format: string): format is HostedOfficeFormat {
    return Object.hasOwn(officeFileExtensions, format);
}

/** Reads the opaque ref and exact checkout operand from the mounted Files launch. */
export function readOfficeFile({ launchInput }: Pick<RenderContext, 'launchInput'>, pageFormat?: HostedOfficeFormat): OfficeDocumentOptions['file'] | null {
    if (!launchInput || typeof launchInput !== 'object' || !('ref' in launchInput)) return null;
    const ref = OpenableContentRefV1Schema.safeParse(launchInput.ref);
    if (!ref.success) return null;
    if (ref.data.kind === 'artifact' && 'source' in launchInput && 'format' in launchInput
        && (launchInput.format === 'pptx' || launchInput.format === 'xlsx')) {
        const source = OfficeSourceSchema.safeParse(launchInput.source);
        if (!source.success || source.data.kind !== 'artifact') return null;
        return {
            ref: ref.data, source: source.data, format: launchInput.format,
            ...('writable' in launchInput && launchInput.writable === true ? { inspectArtifactReview: true as const } : {}),
            ...('previousPictureMayRemain' in launchInput && launchInput.previousPictureMayRemain === true
                ? { previousPictureMayRemain: true as const } : {}),
        };
    }
    const authorName = 'authorName' in launchInput && typeof launchInput.authorName === 'string'
        ? launchInput.authorName.trim() : '';
    const author = authorName ? { authorName } : {};
    if (ref.data.kind === 'artifact' && 'source' in launchInput) {
        const source = OfficeSourceSchema.safeParse(launchInput.source);
        if (!source.success || source.data.kind !== 'artifact') return null;
        const file = { ref: ref.data, source: source.data, format: 'docx' as const, ...author };
        const change = OfficeChangeSchema.safeParse('change' in launchInput ? launchInput.change : undefined);
        if (!change.success || change.data.source.kind !== 'artifact' || change.data.source.artifactId !== source.data.artifactId
            || change.data.before.revision === source.data.revision) return file;
        const before = OpenableContentRefV1Schema.safeParse('beforeRef' in launchInput ? launchInput.beforeRef : undefined);
        const beforeRef = before.success && before.data.kind === 'artifact' && before.data.handle !== ref.data.handle ? before.data : undefined;
        const beforeFailure = 'beforeFailure' in launchInput && typeof launchInput.beforeFailure === 'string' ? launchInput.beforeFailure : undefined;
        return { ...file, ...(beforeRef ? { beforeRef } : {}),
            change: { ...change.data, source: source.data, after: { ...change.data.after, revision: source.data.revision } },
            ...('writable' in launchInput && launchInput.writable === true ? { inspectArtifactReview: true as const } : {}),
            ...(beforeFailure ? { beforeFailure } : {}),
        };
    }
    const readOnly = 'readOnlySnapshot' in launchInput && launchInput.readOnlySnapshot === true ? { readOnlySnapshot: true as const } : {};
    const workspace = 'workspaceFile' in launchInput ? launchInput.workspaceFile : undefined;
    // A file without a Project address is there to read. Files opened this page for its kind of file.
    if (ref.data.kind === 'workspaceFile' && !workspace && pageFormat && readOnly.readOnlySnapshot) {
        return { ref: ref.data, format: pageFormat, ...author, ...readOnly };
    }
    if (ref.data.kind !== 'workspaceFile' || !workspace || typeof workspace !== 'object' || Array.isArray(workspace)) return null;
    const source = OfficeSourceSchema.safeParse({ ...workspace, kind: 'workspaceFile' });
    if (!source.success || source.data.kind !== 'workspaceFile') return null;
    const path = source.data.path.toLowerCase();
    const format = Object.keys(officeFileExtensions).filter(isHostedOfficeFormat)
        .find(kind => officeFileExtensions[kind].some(extension => path.endsWith(extension)));
    if (!format) return null;
    return { ref: ref.data, source: source.data, format, ...author,
        ...readOnly };
}

export function watchOfficeFile(context: RenderContext, file: OfficeDocumentOptions['file']): OfficeDocumentOptions['watchFile'] {
    if (file.source?.kind !== 'workspaceFile' || file.readOnlySnapshot) return undefined;
    return listener => watchWorkspaceDocument(context, file.ref, listener);
}
