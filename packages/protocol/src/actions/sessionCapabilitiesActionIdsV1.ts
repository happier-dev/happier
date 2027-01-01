export const SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1 = 'sessions.spawn.capabilities.preview';

export const SESSION_CAPABILITIES_SET_ACTION_ID_V1 = 'session.capabilities.set';

export const SESSION_CAPABILITIES_ACTION_IDS_V1 = [
  SPAWN_CAPABILITIES_PREVIEW_ACTION_ID_V1, 'session.capabilities.get', SESSION_CAPABILITIES_SET_ACTION_ID_V1,
] as const;

/** Each of these changes what a Session uses. A skill an Agent adds is also turned on in the Session that asked. */
const SESSION_CAPABILITY_WRITE_ACTION_IDS_V1: readonly string[] = [
  SESSION_CAPABILITIES_SET_ACTION_ID_V1, 'skills.create', 'skills.duplicate', 'skills.install', 'skills.found.adopt',
  'prompt_registry.install',
];
export const writesSessionCapabilitiesV1 = (actionId: string): boolean => SESSION_CAPABILITY_WRITE_ACTION_IDS_V1.includes(actionId);
