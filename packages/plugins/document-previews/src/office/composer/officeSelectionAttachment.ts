import type {
    ComposerAttachmentResolveRequestV1,
    ComposerAttachmentResolveResultV1,
    PluginComposerAttachmentDefinition,
} from '@happier-dev/plugin-sdk';
import {
    defineProtocolArray as array,
    defineProtocolNumber as number,
    defineProtocolObject as object,
    defineProtocolString as string,
} from '@happier-dev/plugin-sdk/protocol';
import type { ComposerAttachmentAuthorPresentationV1 } from '@happier-dev/plugin-sdk/ui';

import { OfficeAddressSchema, type OfficeAddress } from '../address.js';
import { OfficeCellExcerptSchema } from '../contracts.js';
import { DOCUMENT_PREVIEWS_PLUGIN_ID, officeActionName } from '../officeActionIds.js';

export const OFFICE_SELECTION_ATTACHMENT_LOCAL_ID = 'office-selection';
export const OFFICE_SELECTION_RENDERER_ID = 'office-selection-cutout';

export const OfficeSelectionAttachmentValueSchema = object({
    address: OfficeAddressSchema,
    cells: array(OfficeCellExcerptSchema),
    outline: array(string()),
    omittedCellCount: number({ integer: true, minimum: 1 }).optional(),
}, { policy: 'closed' });

export type OfficeSelectionAttachmentValue = ReturnType<typeof OfficeSelectionAttachmentValueSchema.parse>;

export function describeOfficeSelection(address: OfficeAddress) {
    const { source, place } = address;
    if (source.kind !== 'workspaceFile') return { label: address.label };
    const position: Record<string, string | number> = place.format === 'docx'
        ? { format: place.format, paragraph: place.paragraph, text: '' }
        : place.format === 'pptx'
            ? { format: place.format, slide: place.slide, ...(place.shapeId === undefined ? {} : { shapeId: place.shapeId }) }
            : { format: place.format, sheet: place.sheet, range: place.range };
    return {
        label: address.label,
        openFile: { kind: 'workspace_file' as const, workspaceId: source.workspaceId, machineId: source.machineId,
            path: source.path, filePosition: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, position } },
    } satisfies ComposerAttachmentAuthorPresentationV1;
}

async function resolveOfficeSelections(
    { attachments }: Pick<ComposerAttachmentResolveRequestV1, 'attachments'>,
): Promise<ComposerAttachmentResolveResultV1> {
    return {
        attachments: attachments.map(({ instanceId, value: input }) => {
            const parsed = OfficeSelectionAttachmentValueSchema.safeParse(input);
            if (!parsed.success) return { instanceId, status: 'invalid', retryable: false };
            const { address, outline, cells, omittedCellCount } = parsed.data;
            return {
                instanceId,
                status: 'ready',
                context: [
                    address.label,
                    `Office address: ${JSON.stringify(address)}`,
                    ...(outline.length ? [`Document outline: ${outline.join(', ')}`] : []),
                    ...cells.map(({ ref, value, text, name }) =>
                        `${ref}${name ? ` ${name}` : ''}: ${text ?? value ?? ''}${text !== undefined && value !== null && (text !== String(value) || typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) ? ` (stored value ${JSON.stringify(value)})` : ''}`.replace(/[\r\n]+/g, ' ')),
                    ...(omittedCellCount === undefined ? [] : [`There are ${omittedCellCount} more cells in this selection.`]),
                    ...(address.place.format === 'xlsx' ? [`To change this place in the file, run the Action ${officeActionName('edit')} with this address. Give what each cell holds now as "was", so the person sees old and new: its stored value (quoted means text), or "=" and its formula when Inspect shows one.`]
                        : [`To change this place in the file, first run the Action ${officeActionName('inspect')} with this address, then ${officeActionName('edit')} with the same address and the answer's "operationPlace", unchanged, as the operation's place.`]),
                    `To read more of the file, run the Action ${officeActionName('inspect')}. Leave sha256 out of the address to read the place as it is now, for example after a change was refused or undone. Look up an Action's input before the first call.`,
                ].join('\n'),
                data: { address, outline: [...outline], cells: [...cells],
                    ...(omittedCellCount === undefined ? {} : { omittedCellCount }) },
            };
        }),
    };
}

export const officeSelectionAttachment: PluginComposerAttachmentDefinition = {
    title: { key: 'office.selection', fallback: 'Office selection' },
    icon: 'file',
    cardinality: 'many',
    value: OfficeSelectionAttachmentValueSchema,
    display: { kind: 'surface', sizing: 'content', renderer: OFFICE_SELECTION_RENDERER_ID },
    runtime: {
        resolveForDispatch: resolveOfficeSelections,
        resolveForDispatchV2: resolveOfficeSelections,
    },
};
