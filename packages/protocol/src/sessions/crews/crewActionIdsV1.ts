export const CREW_LIST_ACTION_ID_V1 = 'crews.list';
export const CREW_GET_ACTION_ID_V1 = 'crews.get';
export const CREW_CREATE_ACTION_ID_V1 = 'crews.create';
export const CREW_UPDATE_ACTION_ID_V1 = 'crews.update';
export const CREW_DELETE_ACTION_ID_V1 = 'crews.delete';

export const CREW_ACTION_IDS_V1 = [
  CREW_LIST_ACTION_ID_V1, CREW_GET_ACTION_ID_V1, CREW_CREATE_ACTION_ID_V1, CREW_UPDATE_ACTION_ID_V1, CREW_DELETE_ACTION_ID_V1,
] as const;

export type CrewActionIdV1 = typeof CREW_ACTION_IDS_V1[number];

export function isCrewActionIdV1(actionId: string): actionId is CrewActionIdV1 {
  return (CREW_ACTION_IDS_V1 as readonly string[]).includes(actionId);
}
