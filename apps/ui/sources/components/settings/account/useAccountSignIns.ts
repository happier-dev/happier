import React from 'react';
import {
    ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1,
    ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
    ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AccountSignInsListOutputSchema, type AccountSignIn, type LegacySignInsStatus } from '@happier-dev/protocol/auth/accountSignIns';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { Modal } from '@/modal';
import { accountSettingsScopeKeySuffix, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';

const EMPTY_SIGN_INS: readonly AccountSignIn[] = [];
const signInKey = (signIn: AccountSignIn) => signIn.id;
export type AccountSignInsLoadFailure = Readonly<{ cause: unknown }>;

/** Account devices load when a mounted consumer needs them, and share the same confirmed sign-out. */
export function useAccountSignIns(scope: AccountSettingsScope | null) {
    const { executeForPresentation, isCurrent, ready, getSignal } = useMountedActionExecution(scope);
    const scopeKey = scope ? accountSettingsScopeKeySuffix(scope) : null;
    const [snapshot, setSnapshot] = React.useState<Readonly<{ scopeKey: string | null; rows: readonly AccountSignIn[]; legacySignIns: LegacySignInsStatus }> | null>(null);
    const [loadFailure, setLoadFailure] = React.useState<(AccountSignInsLoadFailure & { scopeKey: string | null }) | null>(null);
    const refresh = React.useCallback(async () => {
        try {
            const result = await executeForPresentation(ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, {});
            if (!result) return;
            if (!result.ok) {
                setLoadFailure({ scopeKey, cause: result });
                return;
            }
            const parsed = AccountSignInsListOutputSchema.safeParse(result.result);
            if (!parsed.success) {
                setLoadFailure({ scopeKey, cause: { code: 'invalid_response' } });
                return;
            }
            const rows = parsed.data.signIns;
            setSnapshot(previous => ({ scopeKey, legacySignIns: parsed.data.legacySignIns, rows: retainKeyedRows(previous?.scopeKey === scopeKey
                ? previous.rows : EMPTY_SIGN_INS, rows, signInKey) }));
            setLoadFailure(null);
        } catch (cause) {
            if (isCurrent()) setLoadFailure({ scopeKey, cause });
        }
    }, [executeForPresentation, isCurrent, scopeKey]);

    React.useEffect(() => {
        if (ready) void refresh();
    }, [ready, refresh]);

    const signOut = React.useCallback(async (id: string | null, name: string) => {
        if (!isCurrent()) return;
        const confirmed = await Modal.confirm(
            id === null ? t('settingsAccount.deviceSignIns.legacyConfirmTitle')
                : t('settingsAccount.deviceSignIns.confirmTitle', { name }),
            t(id === null ? 'settingsAccount.deviceSignIns.legacyConsequence' : 'settingsAccount.deviceSignIns.consequence'),
            { confirmText: t('settingsAccount.deviceSignIns.signOut'), destructive: true, signal: getSignal() },
        );
        if (!confirmed || !isCurrent()) return;
        const result = id === null
            ? await executeForPresentation(ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1, {}, { confirmed: true })
            : await executeForPresentation(ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, { signInId: id }, { confirmed: true });
        if (!result) return;
        if (result.ok) {
            setSnapshot(previous => previous?.scopeKey === scopeKey
                ? id === null ? { ...previous, legacySignIns: 'none' }
                    : { ...previous, rows: previous.rows.filter(row => row.id !== id) }
                : previous);
        } else if (!isActionApprovalDeclinedErrorCode(result.errorCode)) {
            const gone = result.errorCode === 'sign_in_not_found';
            const signInRequired = result.errorCode === 'recorded_sign_in_required';
            await Modal.alertAsync(t('common.error'), t(gone ? 'settingsAccount.deviceSignIns.notFound'
                : signInRequired ? 'settingsAccount.deviceSignIns.legacySignInRequired'
                    : 'settingsAccount.deviceSignIns.signOutFailed'));
            if (gone || result.errorCode === 'outcome_unknown') await refresh();
        }
    }, [executeForPresentation, getSignal, isCurrent, refresh, scopeKey]);

    const activeSnapshot = scopeKey && snapshot?.scopeKey === scopeKey ? snapshot : null;
    return { signIns: activeSnapshot?.rows ?? null, legacySignIns: activeSnapshot?.legacySignIns ?? 'none' as const,
        loadFailure: scopeKey !== null && loadFailure?.scopeKey === scopeKey ? loadFailure : null, ready, refresh, signOut };
}
