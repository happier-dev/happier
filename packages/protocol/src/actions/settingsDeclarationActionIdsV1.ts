
/** Action identity leaf: schema modules and the registry share these constants. */
export const SETTINGS_LIST_ACTION_ID_V1 = 'settings.list';
export const SETTINGS_GET_ACTION_ID_V1 = 'settings.get';
export const SETTINGS_SET_ACTION_ID_V1 = 'settings.set' as const;
export const SETTINGS_INVOKE_ACTION_ID_V1 = 'settings.invoke';
export const SETTINGS_DECLARATION_ACTION_IDS_V1 = [SETTINGS_LIST_ACTION_ID_V1, SETTINGS_GET_ACTION_ID_V1, SETTINGS_SET_ACTION_ID_V1, 'settings.reset', SETTINGS_INVOKE_ACTION_ID_V1] as const;

export function isSettingsDeclarationWriteActionIdV1(actionId: string): actionId is 'settings.set' | 'settings.reset' {
  return actionId === 'settings.set' || actionId === 'settings.reset';
}
