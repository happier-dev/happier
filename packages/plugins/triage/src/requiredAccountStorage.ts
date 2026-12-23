import {
  requireAccountStorage,
  type PluginAccountStorageConsumerContext,
  type PluginAccountStorageScope,
} from '@happier-dev/plugin-sdk/storage';

export const TRIAGE_ACCOUNT_STORAGE_UNAVAILABLE_CODE = 'triage_account_storage_unavailable';

/**
 * Triage declares Account storage as required. The host normally refuses an invocation
 * before it reaches this plugin when that capability is unavailable; this
 * explicit guard keeps a malformed direct invocation typed and fail-closed.
 *
 * The check itself belongs to the SDK owner (`requireAccountStorage`), which is
 * where the three identical copies of it were consolidated. Only this plugin's
 * error identity is local, because that is the only part that was ever
 * different — and callers assert on it.
 */
export function requireTriageAccountStorage(
  context: PluginAccountStorageConsumerContext,
): PluginAccountStorageScope {
  return requireAccountStorage(context, {
    code: TRIAGE_ACCOUNT_STORAGE_UNAVAILABLE_CODE,
    message: 'Triage requires admitted Account storage.',
  });
}
