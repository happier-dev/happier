import { DATABASE_PLUGIN_ID_V1 } from '../actionIdsDatabaseV1.js';

export const SAVED_DATABASE_QUERY_COLLECTION_ID_V1 = 'saved-database-queries';
export const DATABASE_CONNECTION_COLLECTION_ID_V1 = 'database-connections';

export const SAVED_DATABASE_QUERY_READ_ADMISSION_ACTION_V1 = {
    pluginId: DATABASE_PLUGIN_ID_V1,
    localId: 'queries/read-admission',
} as const;

export const SAVED_DATABASE_QUERY_READ_ACTION_V1 = {
    pluginId: DATABASE_PLUGIN_ID_V1,
    localId: 'queries/read',
} as const;

export const SAVED_DATABASE_QUERY_CONNECTION_PLACEMENT_ACTION_V1 = {
    pluginId: DATABASE_PLUGIN_ID_V1,
    localId: 'queries/connection-placement',
} as const;
