import { PLUGIN } from './manifest.js';
export { PLUGIN, MACHINE_PROVISIONER, PLUGIN_MANIFEST, PLUGIN_MANIFEST as manifest, ROLE_SCHEMAS, prepareStoredSchemas } from './manifest.js';
export const activate = PLUGIN.activate;
export { createE2bNativeClient } from './machine/nativeClient.js';
export { readE2bTemplateSize } from './machine/preparation.js';

export { ACCOUNT_ID, connectedAccountRuntime } from './account.js';
