export const DOCUMENT_PREVIEWS_PLUGIN_ID = 'happier.document-previews';
export const OFFICE_ACTION_IDS = { inspect: 'office/inspect', edit: 'office/edit' } as const;

export const OFFICE_ACTION_REFS = {
    inspect: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.inspect },
    edit: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.edit },
} as const;
