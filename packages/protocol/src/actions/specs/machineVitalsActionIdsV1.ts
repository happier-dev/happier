
/** Action identity leaf: schema modules and the registry share these constants. */
export const MACHINE_VITALS_GET_ACTION_ID_V1 = 'machines.vitals.get';
export const MACHINE_VITALS_HISTORY_GET_ACTION_ID_V1 = 'machines.vitals.history.get';
export const MACHINE_VITALS_SUMMARIES_LIST_ACTION_ID_V1 = 'machines.vitals.summaries.list';
export const MACHINE_VITALS_ACTION_IDS = [
  MACHINE_VITALS_GET_ACTION_ID_V1, MACHINE_VITALS_HISTORY_GET_ACTION_ID_V1, MACHINE_VITALS_SUMMARIES_LIST_ACTION_ID_V1,
] as const;
