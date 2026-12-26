export const ROLE_CREATE_ACTION_ID_V1 = 'roles.create';
export const SESSION_ROLE_SET_ACTION_ID_V1 = 'session.role.set';

export const ROLE_ACTION_IDS_V1 = [
  SESSION_ROLE_SET_ACTION_ID_V1,
  'session.roles.override.set', 'session.roles.override.clear',
  'session.roles.add', 'session.roles.remove',
  'session.notes.set', 'session.roles.apply_to_reports',
  'roles.list', 'roles.get', ROLE_CREATE_ACTION_ID_V1, 'roles.update', 'roles.delete',
  'roles.override.set', 'roles.override.reset',
] as const;

export type RoleActionIdV1 = typeof ROLE_ACTION_IDS_V1[number];

export function isRoleActionIdV1(value: string): value is RoleActionIdV1 {
  return (ROLE_ACTION_IDS_V1 as readonly string[]).includes(value);
}

export function isSessionCrewRowActionIdV1(value: string): value is 'session.roles.add' | 'session.roles.remove' {
  return value === 'session.roles.add' || value === 'session.roles.remove';
}
