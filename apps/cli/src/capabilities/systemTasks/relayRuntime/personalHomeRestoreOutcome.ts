import type { SystemTaskJsonValue } from '@happier-dev/protocol';

export function getRestoreOutcomeFailure(operation: string, result: SystemTaskJsonValue) {
  if ((operation !== 'restore' && operation !== 'recover-restore')
    || !result || typeof result !== 'object' || Array.isArray(result)) return null;
  const { outcome } = result;
  if (outcome !== 'recovery_required' && (operation !== 'restore' || outcome !== 'rolled_back')) return null;
  return Object.assign(
    new Error(result.error === undefined
      ? `Personal Home restore did not complete (${outcome}).`
      : `Personal Home restore did not complete (${outcome}): ${String(result.error)}`),
    { code: 'personal_home_restore_incomplete', personalHomeTaskFailure: true, outcome },
  );
}
