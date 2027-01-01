import { documentPreviewsOfficeActions } from '@happier-dev/plugin-sdk/actions';

export const { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, actionIds: OFFICE_ACTION_IDS } = documentPreviewsOfficeActions;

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
