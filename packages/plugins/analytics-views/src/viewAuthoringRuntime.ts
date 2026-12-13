import { definePlugin } from '@happier-dev/plugin-sdk';
import { SAVED_DATABASE_QUERY_READ_ACTION_V1 } from '@happier-dev/database-protocol/v1';
import { ANALYTICS_VIEWS_PLUGIN_ID } from './actionIds.js';
import { createAnalyticsViewAccountActions } from './viewAccountActions.js';

export const { activateAccount } = definePlugin({
    id: ANALYTICS_VIEWS_PLUGIN_ID,
    version: '0.0.0',
    displayName: 'Analytics Views',
    actions: createAnalyticsViewAccountActions(SAVED_DATABASE_QUERY_READ_ACTION_V1),
});
