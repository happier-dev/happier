import { definePlugin } from '@happier-dev/plugin-sdk';
import { DATABASE_ACCOUNT_DEFINITION } from './accountDefinition.js';

export const activate = definePlugin(DATABASE_ACCOUNT_DEFINITION).activateAccount;
