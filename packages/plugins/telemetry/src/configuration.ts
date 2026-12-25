import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { requireAccountStorage, type AccountKvService, type PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import type { createCaptureBackgroundOwner } from './background.js';

export const CAPTURE_LAUNCH_ENVIRONMENT_ID = 'capture-launch';
export type CaptureProjectScope = Readonly<{ serverId: string; machineId: string; projectId: string }>;
export function capturePreferenceKey(scope: CaptureProjectScope): string { return `capture:${JSON.stringify([scope.serverId, scope.machineId, scope.projectId])}`; }
/** Account-mode and Account admission remain at the SDK storage owner. */
export async function readCapturePreference(readAccountKv: AccountKvService['get'], scope: CaptureProjectScope): Promise<boolean> {
 const entry = await readAccountKv(capturePreferenceKey(scope)).catch(error => {
  // Their encryption key isn't on this computer, and only a computer holding it can save the choice: nothing is recorded.
  if (isPluginError(error) && error.code === 'requester_account_material_unavailable') return null;
  throw error;
 });
 return entry !== null && !('deleted' in entry) && entry.value === true;
}
export async function readWorktreeCaptureSetup(
 storage: PluginAccountStorageScope | undefined,
 project: CaptureProjectScope,
 partition: string,
 readLaunchStatus: ReturnType<typeof createCaptureBackgroundOwner>['readWorktreeLaunchStatus'],
) {
 const enabled = storage ? await readCapturePreference(storage.kv.get, project) : undefined;
 return { ...(enabled === undefined ? {} : { enabled }), ...readLaunchStatus(partition) };
}

export async function configureCapturePreference(storage: PluginAccountStorageScope | undefined, scope: CaptureProjectScope, enabled: boolean): Promise<void> {
 const account = requireAccountStorage({ services: { storage: { account: storage } } }, { code: 'plugin_service_unavailable', message: 'Capture preferences require Account storage' });
 await account.kv.transaction(async tx => {
  const entry = await tx.get(capturePreferenceKey(scope));
  const current = entry !== null && !('deleted' in entry) && entry.value === true;
  if (current === enabled) return;
  await tx.set(capturePreferenceKey(scope), enabled, { expectedVersion: entry?.version ?? 'absent' });
 });
}
