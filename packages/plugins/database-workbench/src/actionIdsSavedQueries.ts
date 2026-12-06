import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/database-protocol';

export const SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1 = 'queries/read';
export const SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1 = 'queries/save';
export const SAVED_DATABASE_QUERY_VERIFY_ACTION_LOCAL_ID_V1 = 'queries/verify';
export const SAVED_DATABASE_QUERY_DEPRECATE_ACTION_LOCAL_ID_V1 = 'queries/deprecate';
export const SAVED_DATABASE_QUERY_LIST_ACTION_LOCAL_ID_V1 = 'queries/list';
export const SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1 = 'queries/share';
export const SAVED_DATABASE_QUERY_READ_ACTION_V1 = {
    pluginId: DATABASE_PLUGIN_ID_V1,
    localId: SAVED_DATABASE_QUERY_READ_ACTION_LOCAL_ID_V1,
} as const;
