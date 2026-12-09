import { DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1, SAVED_DATABASE_QUERY_READ_ACTION_V1 } from '@happier-dev/database-protocol/v1';
import { defineAnalyticsViewsPlugin } from './defineAnalyticsViewsPlugin.js';

export const plugin = defineAnalyticsViewsPlugin(SAVED_DATABASE_QUERY_READ_ACTION_V1, DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1);
export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
