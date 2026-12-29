import { definePlugin } from '@happier-dev/plugin-sdk';
import { SOCIAL_PLUGIN_ID } from './actionIds.js';
import { socialAccountActions } from './socialAccountActions.js';

export const { activateAccount } = definePlugin({
    id: SOCIAL_PLUGIN_ID,
    version: '0.0.0',
    displayName: 'Social',
    actions: socialAccountActions,
});
