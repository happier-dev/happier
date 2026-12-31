
/** Action identity leaf: schema modules and the registry share these constants. */
export const MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1 = 'identity.providers.create';
export const MANAGED_IDENTITY_PROVIDER_UPDATE_ACTION_ID_V1 = 'identity.providers.update';
export const MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1 = 'identity.providers.secret.replace';
export const MANAGED_IDENTITY_PROVIDER_REMOVE_ACTION_ID_V1 = 'identity.providers.remove';
export const MANAGED_IDENTITY_PROVIDER_ACTION_IDS_V1 = [
  'identity.providers.list',
  MANAGED_IDENTITY_PROVIDER_CREATE_ACTION_ID_V1,
  MANAGED_IDENTITY_PROVIDER_UPDATE_ACTION_ID_V1,
  MANAGED_IDENTITY_PROVIDER_REPLACE_SECRET_ACTION_ID_V1,
  'identity.providers.validate',
  'identity.providers.test.start',
  'identity.providers.test.consume',
  'identity.providers.enable',
  'identity.providers.disable',
  'identity.providers.remove.preview',
  MANAGED_IDENTITY_PROVIDER_REMOVE_ACTION_ID_V1,
] as const;
