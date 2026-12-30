import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { requireAccountStorage, type AccountKvService, type PluginAccountStorageScope } from '@happier-dev/plugin-sdk/storage';
import type { createCaptureBackgroundOwner } from './background.js';

export const CAPTURE_LAUNCH_ENVIRONMENT_ID = 'capture-launch';
export type CaptureProjectScope = Readonly<{ serverId: string; machineId: string; projectId: string }>;
export function capturePreferenceKey(scope: CaptureProjectScope): string { return `capture:${JSON.stringify([scope.serverId, scope.machineId, scope.projectId])}`; }
export function capturePreferenceChangeKey(scope: CaptureProjectScope, accountId: string): string {
 return JSON.stringify([accountId, capturePreferenceKey(scope)]);
}
/** Account-mode and Account admission remain at the SDK storage owner. */
export async function readCapturePreference(readAccountKv: AccountKvService['get'], scope: CaptureProjectScope): Promise<boolean> {
 const entry = await readAccountKv(capturePreferenceKey(scope));
 return entry !== null && !('deleted' in entry) && entry.value === true;
}
/** Their encryption key isn't on this computer, and this request didn't bring the choice: whether it is on can't be known here. */
export function capturePreferenceUnknown(error: unknown): undefined {
 if (isPluginError(error) && error.code === 'requester_account_material_unavailable') return undefined;
 throw error;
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

export async function configureCapturePreference(storage: PluginAccountStorageScope | undefined, scope: CaptureProjectScope, enabled: boolean): Promise<boolean> {
 const account = requireAccountStorage({ services: { storage: { account: storage } } }, { code: 'plugin_service_unavailable', message: 'Capture preferences require Account storage' });
 return await account.kv.transaction(async tx => {
  const entry = await tx.get(capturePreferenceKey(scope));
  const current = entry !== null && !('deleted' in entry) && entry.value === true;
  if (current === enabled) return false;
  await tx.set(capturePreferenceKey(scope), enabled, { expectedVersion: entry?.version ?? 'absent' });
  return true;
 });
}
