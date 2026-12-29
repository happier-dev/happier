/** @moduleRealm daemon */
export { createBoatNativeClient } from './machine/nativeClient.js';
export type { BoatAcquireResult, BoatNativeClientOptions, BoatOptions, BoatSize } from './machine/nativeClient.js';
export { BoatAcquireOperationV1Schema, BoatDeleteOperationV1Schema, BoatLaunchV1Schema, BoatNativeOperationV1Schema, BoatResourceV1Schema } from './machine/schemas.js';
export type { BoatAcquireOperationV1, BoatDeleteOperationV1, BoatLaunchV1, BoatNativeOperationV1, BoatResourceV1 } from './machine/schemas.js';
export { ACCOUNT_ID, connectedAccountRuntime } from './account.js';
export { MACHINE_PROVISIONER, PLUGIN, PLUGIN_MANIFEST, PLUGIN_MANIFEST as manifest, ROLE_SCHEMAS, prepareStoredSchemas, openHostedComputeInventory } from './manifest.js';
import { PLUGIN } from './manifest.js';
export const activate = PLUGIN.activate;
