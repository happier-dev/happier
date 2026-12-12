import { definePlugin } from '@happier-dev/plugin-sdk';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS } from './actionIds.js';
import { createViewAction } from './createViewAction.js';

export const { activateAccount } = definePlugin({
    id: ANALYTICS_VIEWS_PLUGIN_ID,
    version: '0.0.0',
    displayName: 'Analytics Views',
    actions: { [ANALYTICS_VIEW_ACTION_IDS.create]: createViewAction },
});
