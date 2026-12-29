import { DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1 } from '@happier-dev/database-protocol';

export const DATABASE_CHECKOUT_SAVED_TARGETS_ACTION_LOCAL_ID_V1 = 'targets/list-saved-checkout';
export const DATABASE_ENGINE_CAPABILITIES_ACTION_LOCAL_ID_V1 = 'targets/engine-capabilities';
export const DATABASE_CONNECTION_SAVE_FOR_TEAM_ACTION_LOCAL_ID_V1 = 'connections/save-for-team';
export const DATABASE_CONNECTION_SHARE_READ_ONLY_ACTION_LOCAL_ID_V1 = 'connections/share-read-only';
export const DATABASE_CONNECTION_UNSHARE_ACTION_LOCAL_ID_V1 = 'connections/unshare';
export const DATABASE_CONNECTION_PERSONAL_SECRET_ACTION_LOCAL_ID_V1 = DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1.localId;
export const DATABASE_CONNECTION_SHARED_SECRET_ID = 'database-connection';
export const DATABASE_CONNECTION_SHARED_SECRET_PURPOSE = 'database-connection-for-team';
