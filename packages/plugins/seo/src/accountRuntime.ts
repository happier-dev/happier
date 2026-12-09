import { definePlugin } from '@happier-dev/plugin-sdk';
import { accountDefinition } from './accountActions.js';

export const { activateAccount } = definePlugin(accountDefinition);
