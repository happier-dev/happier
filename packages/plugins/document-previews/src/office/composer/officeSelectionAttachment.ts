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

import { OfficeAddressSchema, type OfficeAddress } from '../address.js';
import { OfficeCellExcerptSchema } from '../contracts.js';
import { OFFICE_ACTION_IDS } from '../officeActionIds.js';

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
    return { label: address.label };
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
                        `${ref}${name ? ` ${name}` : ''}: ${text ?? value ?? ''}`.replace(/[\r\n]+/g, ' ')),
                    ...(omittedCellCount === undefined ? [] : [`There are ${omittedCellCount} more cells in this selection.`]),
                    `Use office.inspect (${OFFICE_ACTION_IDS.inspect}) or office.edit (${OFFICE_ACTION_IDS.edit}) with this address.`,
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
