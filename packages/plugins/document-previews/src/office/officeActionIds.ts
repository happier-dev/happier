export const DOCUMENT_PREVIEWS_PLUGIN_ID = 'happier.document-previews';
export const OFFICE_ACTION_IDS = { inspect: 'office/inspect', edit: 'office/edit', settle: 'office/settle' } as const;

export const OFFICE_ACTION_REFS = {
    inspect: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.inspect },
    edit: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.edit },
    settle: { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, localId: OFFICE_ACTION_IDS.settle },
} as const;

/** The full id an Agent runs an Action by. Text written for an Agent names Actions this way. */
export function officeActionName(action: keyof typeof OFFICE_ACTION_REFS) {
    const { pluginId, localId } = OFFICE_ACTION_REFS[action];
    return `${pluginId}/actions/${localId}`;
}
