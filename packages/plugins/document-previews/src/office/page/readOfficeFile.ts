import { OpenableContentRefV1Schema, type RenderContext } from '@happier-dev/plugin-sdk/ui';

import { OfficeSourceSchema } from '../address.js';
import type { OfficeDocumentOptions } from './useOfficeDocument.js';

export const officeFileExtensions = {
    xlsx: ['.xlsx', '.xlsm'],
    docx: ['.docx'],
} as const;

export type HostedOfficeFormat = keyof typeof officeFileExtensions;

/** Reads the opaque ref and exact checkout operand from the mounted Files launch. */
export function readOfficeFile({ launchInput }: Pick<RenderContext, 'launchInput'>): OfficeDocumentOptions['file'] | null {
    if (!launchInput || typeof launchInput !== 'object' || !('ref' in launchInput)) return null;
    const ref = OpenableContentRefV1Schema.safeParse(launchInput.ref);
    if (!ref.success) return null;
    const workspace = 'workspaceFile' in launchInput ? launchInput.workspaceFile : undefined;
    if (ref.data.kind !== 'workspaceFile' || !workspace || typeof workspace !== 'object' || Array.isArray(workspace)) return null;
    const source = OfficeSourceSchema.safeParse({ ...workspace, kind: 'workspaceFile' });
    if (!source.success || source.data.kind !== 'workspaceFile') return null;
    const path = source.data.path.toLowerCase();
    const format = (Object.keys(officeFileExtensions) as HostedOfficeFormat[])
        .find(candidate => officeFileExtensions[candidate].some(extension => path.endsWith(extension)));
    if (!format) return null;
    return { ref: ref.data, source: source.data, format };
}

export function watchOfficeFile(context: RenderContext, file: OfficeDocumentOptions['file']): OfficeDocumentOptions['watchFile'] {
    return listener => {
        const controller = new AbortController();
        let release: (() => void) | undefined;
        const stop = () => {
            context.signal.removeEventListener('abort', stop);
            controller.abort();
            const dispose = release;
            release = undefined;
            dispose?.();
        };
        if (context.signal.aborted) return stop;
        context.signal.addEventListener('abort', stop, { once: true });
        void context.hostApi.watchOpenableContent(file.ref, () => {
            if (!controller.signal.aborted) listener();
        }, { signal: controller.signal }).then(subscription => {
            if (controller.signal.aborted) void subscription.dispose();
            else release = () => { void subscription.dispose(); };
        }, stop);
        return stop;
    };
}
