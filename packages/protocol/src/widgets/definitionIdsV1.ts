
/** Action identity leaf: schema modules and the registry share these constants. */
export const WIDGET_DEFINITION_SAVE_FROM_SESSION_ACTION_ID_V1 = 'widgets.definition.saveFromSession' as const;
export const WIDGET_DEFINITION_ACTION_IDS_V1 = [
    'widgets.definition.list', 'widgets.definition.get', 'widgets.definition.create',
    'widgets.definition.update', 'widgets.definition.duplicate', 'widgets.definition.delete',
    WIDGET_DEFINITION_SAVE_FROM_SESSION_ACTION_ID_V1,
] as const;
