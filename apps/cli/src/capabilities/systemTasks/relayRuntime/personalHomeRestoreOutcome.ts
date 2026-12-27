import { isRecord } from '@happier-dev/protocol/common/records';

export function getRestoreOutcomeFailure(operation: string, result: unknown) {
  if ((operation !== 'restore' && operation !== 'recover-restore')
    || !isRecord(result)) return null;
  const { outcome } = result;
  if (outcome !== 'recovery_required' && (operation !== 'restore' || outcome !== 'rolled_back')) return null;
  return Object.assign(
    new Error(result.error === undefined
      ? `Personal Home restore did not complete (${outcome}).`
      : `Personal Home restore did not complete (${outcome}): ${String(result.error)}`),
    { code: 'personal_home_restore_incomplete', personalHomeTaskFailure: true, outcome },
  );
}
