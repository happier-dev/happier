import { MACHINE_OWNER_SHARE_REQUIRED, MACHINE_OWNER_SHARE_WRITE_INCOMPLETE, type MachineAccessLevelV1 } from '@happier-dev/protocol/machines/machineAccessV1';

import { t } from '@/text';
import type { ShareUiError } from '../shareSheetTypes';

export function isMachineShareAuthorityLoss(code: string): boolean {
    return ['access_denied', 'account_scope_mismatch', 'action_account_scope_changed', 'not_authenticated', 'machine_access_stale_scope'].includes(code);
}

/** A role change that did not save: what was asked for, and the access that still holds. */
type UnsavedRoleChange = Readonly<{ draft: MachineAccessLevelV1; current: MachineAccessLevelV1 }>;
export const machineShareLevelLabel = (level: MachineAccessLevelV1) => t(level === 'admin' ? 'machines.sharing.manage' : 'machines.sharing.use');

export function presentMachineShareFailure(code: string, machine: string, person = t('shareSheet.person'), change?: UnsavedRoleChange,
    actionId?: string, reason = code): ShareUiError {
    // Each cause names who can fix it; none clears by retrying until that person acts.
    if (code === 'content_unpublished') return { code, message: t('machines.sharing.unpublished', { machine }), retryable: false };
    if (code === 'custodian_only') return { code, message: t('machines.sharing.custodianOnly', { machine }), retryable: false };
    if (code === 'daemon_upgrade_required') return { code, message: t('machines.sharing.upgradeRequired', { machine }), retryable: false };
    if (code === 'principal_not_found') return { code, message: t('session.access.subjectNotFound'), retryable: false };
    if (code === 'principal_ineligible') return { code, message: t('session.access.subjectIneligible'), retryable: false };
    if (code === 'unsupported_operation') return { code, message: t('machines.sharing.unsupportedOperation'), retryable: false };
    if (code === MACHINE_OWNER_SHARE_WRITE_INCOMPLETE) return { code, message: t('errors.machineOwnerShareWriteIncomplete'), retryable: true };
    if (code === MACHINE_OWNER_SHARE_REQUIRED) return { code, message: t('machines.sharing.shareAgainNeeded', { machine }), retryable: false };
    if (code === 'outcome_unknown') return { code, message: t('machines.sharing.outcomeUnknown'), retryable: false };
    if (code === 'recipient_encryption_incompatible') return { code,
        // Every surface says what to do about it too, before and after the request.
        message: `${t('machines.sharing.incompatible', { machine, person })} ${t('machines.sharing.incompatibleHelp', { person })}`, retryable: false };
    // Key preparation skipped an encrypted Account whose original key can't receive it; that Account's own upgrade clears it.
    if (code === 'recipient_incompatible') return { code, message: t('machines.sharing.keyUpgradePending', { machine, person }), retryable: false };
    if (isMachineShareAuthorityLoss(code) || code === 'custodian_protected') return { code,
        message: code === 'custodian_protected' ? t('machines.sharing.custodianProtected') : t('machines.sharing.denied', { machine }), retryable: false };
    // An issued mutation without acknowledgement cannot safely be replayed by a row Retry, and a
    // phone build without its required native crypto worker cannot open the key until it is updated.
    const retryable = !['outcome_unknown', 'machine_access_stale_scope', 'unsupported_action', 'native_crypto_worker_unavailable'].includes(code);
    // A failed change says the earlier access still holds and keeps its code for support; only a read "could not be checked".
    const message = change && retryable
        ? t('machines.sharing.saveFailed', { person, draft: machineShareLevelLabel(change.draft), current: machineShareLevelLabel(change.current) })
        : actionId === 'machines.access.grant.remove' ? t('machines.sharing.removeFailed', { person, machine })
            : actionId === 'machines.access.grant.set' || actionId === 'machines.access.leave' ? t('machines.sharing.changeFailed')
                : t('machines.sharing.unavailable', { machine });
    return { code, retryable, message: actionId ? t('errors.errorWithCode', { message, code: reason }) : message };
}
