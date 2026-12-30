import type { PluginClientApi, PluginDragSourceRuntime } from '@happier-dev/plugin-sdk';
import { defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

import { describeOfficeSelection, OfficeSelectionAttachmentValueSchema } from './officeSelectionAttachment.js';

export const OFFICE_SELECTION_DRAG_SOURCE_ID = 'office-selection-source';
export const OfficeSelectionDragReferenceSchema = defineProtocolObject({
    key: defineProtocolString(),
    value: OfficeSelectionAttachmentValueSchema,
}, { policy: 'closed' });

const officeSelectionDragSource: PluginDragSourceRuntime = {
    describe(reference) {
        const parsed = OfficeSelectionDragReferenceSchema.safeParse(reference);
        return parsed.success ? { title: parsed.data.value.address.label } : null;
    },
    toComposerAttachment(reference) {
        const parsed = OfficeSelectionDragReferenceSchema.safeParse(reference);
        if (!parsed.success) return null;
        const { key, value } = parsed.data;
        return { key, value: { ...value, outline: [...value.outline], cells: [...value.cells] },
            presentation: describeOfficeSelection(value.address) };
    },
};

export function activate(api: PluginClientApi): void {
    api.dragSources.register(OFFICE_SELECTION_DRAG_SOURCE_ID, officeSelectionDragSource);
}
