import React from 'react';
import {
    ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1,
    ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
    ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { AccountSignInsListOutputAnswerSchema, OTHER_COMPUTER_SIGN_IN_METHOD_V1 } from '@happier-dev/protocol/auth/accountSignIns';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { Modal } from '@/modal';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    accountSecurityProjectionScopeKey,
    applyAccountSignInRevocation,
    getAccountSignInsProjection,
    observeAccountSignIns,
    readAccountSignInsProjection,
    refreshAccountSignInsForNotices,
} from './accountSecurityProjectionStore';
import { isScopedAccountEncryptionUpgraded, useAccountEncryptionMode } from './useAccountEncryptionMode';
import { t } from '@/text';

const EMPTY_IDS: readonly string[] = [];
export type AccountSignInsLoadFailure = Readonly<{ cause: unknown }>;

/** Account devices load when a mounted consumer needs them, and share the same confirmed sign-out. */
export function useAccountSignIns(scope: AccountSettingsScope | null, noticedSignInIds = EMPTY_IDS, includeUpgradeBlockers = true,
    refreshOnOpen = includeUpgradeBlockers) {
    const { executeForPresentation, isCurrent, ready, getSignal, binding } = useMountedActionExecution(scope);
    const scopeKey = scope ? accountSecurityProjectionScopeKey(scope.serverId, scope.accountId) : null;
    const credentialKey = binding?.credentialKey;
    const [loadFailure, setLoadFailure] = React.useState<(AccountSignInsLoadFailure & { scopeKey: string }) | null>(null);
    const latestRead = React.useRef(0);
    const openedScopeKey = React.useRef<string | null>(null);

    const load = React.useCallback(async (fresh: boolean, noticeIds = EMPTY_IDS) => {
        if (!scopeKey) return;
        const readId = ++latestRead.current;
        try {
            await readAccountSignInsProjection(scopeKey, credentialKey, async (withUpgradeBlockers) => {
                const result = await executeForPresentation(ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1,
                    withUpgradeBlockers ? { includeUpgradeBlockers: true } : {});
                if (!result) return null;
                if (!result.ok) throw result;
                const parsed = AccountSignInsListOutputAnswerSchema.safeParse(result.result);
                if (!parsed.success) throw { code: 'invalid_response' };
                return {
                    rows: parsed.data.signIns,
                    legacySignIns: parsed.data.legacySignIns,
                    upgradeBlockingMachineIds: withUpgradeBlockers ? parsed.data.upgradeBlockingMachineIds ?? EMPTY_IDS : undefined,
                };
            }, { fresh, includeUpgradeBlockers, noticeIds });
            if (isCurrent() && readId === latestRead.current) setLoadFailure(null);
        } catch (cause) {
            if (isCurrent() && readId === latestRead.current) setLoadFailure({ scopeKey, cause });
        }
    }, [credentialKey, executeForPresentation, includeUpgradeBlockers, isCurrent, scopeKey]);

    const refresh = React.useCallback(() => load(true), [load]);
    const subscribe = React.useCallback((changed: () => void) => {
        if (!ready || !scopeKey) return () => {};
        return observeAccountSignIns(scopeKey, credentialKey, { changed, refresh, includeUpgradeBlockers });
    }, [credentialKey, includeUpgradeBlockers, ready, refresh, scopeKey]);
    const getSnapshot = React.useCallback(() => ready && scopeKey
        ? getAccountSignInsProjection(scopeKey, credentialKey) : null, [credentialKey, ready, scopeKey]);
    const activeSnapshot = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
    const getNoticeIds = useEventCallback(() => noticedSignInIds);
    React.useEffect(() => {
        if (!ready) return;
        // Devices shows when each was last seen, which no change announces: it reads once when opened, over the kept rows.
        const opening = refreshOnOpen && openedScopeKey.current !== scopeKey;
        openedScopeKey.current = scopeKey;
        void load(opening, getNoticeIds());
    }, [getNoticeIds, refreshOnOpen, load, ready, scopeKey]);
    React.useEffect(() => {
        if (ready && scopeKey && activeSnapshot && noticedSignInIds.length > 0) {
            refreshAccountSignInsForNotices(scopeKey, credentialKey, noticedSignInIds, refresh);
        }
    }, [activeSnapshot, credentialKey, noticedSignInIds, ready, refresh, scopeKey]);

    const signOut = React.useCallback(async (id: string | null, name: string) => {
        if (!isCurrent()) return;
        const confirmed = await Modal.confirm(
            id === null ? t('settingsAccount.deviceSignIns.legacyConfirmTitle')
                : t('settingsAccount.deviceSignIns.confirmTitle', { name }),
            t(id === null ? 'settingsAccount.deviceSignIns.legacyConsequence'
                : activeSnapshot?.rows.some(row => row.id === id && row.method === OTHER_COMPUTER_SIGN_IN_METHOD_V1)
                    ? 'settingsAccount.deviceSignIns.otherComputerConsequence' : 'settingsAccount.deviceSignIns.consequence'),
            { confirmText: t('settingsAccount.deviceSignIns.signOut'), destructive: true, signal: getSignal() },
        );
        if (!confirmed || !isCurrent()) return;
        const result = id === null
            ? await executeForPresentation(ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1, {}, { confirmed: true })
            : await executeForPresentation(ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, { signInId: id }, { confirmed: true });
        if (!result) return;
        if (result.ok) {
            if (scopeKey) applyAccountSignInRevocation(scopeKey, credentialKey, id);
        } else if (!isActionApprovalDeclinedErrorCode(result.errorCode)) {
            const gone = result.errorCode === 'sign_in_not_found';
            const signInRequired = result.errorCode === 'recorded_sign_in_required';
            await Modal.alertAsync(t('common.error'), t(gone ? 'settingsAccount.deviceSignIns.notFound'
                : signInRequired ? 'settingsAccount.deviceSignIns.legacySignInRequired'
                    : 'settingsAccount.deviceSignIns.signOutFailed'));
            if (gone || result.errorCode === 'outcome_unknown') await refresh();
        }
    }, [activeSnapshot, credentialKey, executeForPresentation, getSignal, isCurrent, refresh, scopeKey]);

    return { signIns: activeSnapshot?.rows ?? null, legacySignIns: activeSnapshot?.legacySignIns ?? 'none' as const,
        upgradeBlockingMachineIds: activeSnapshot?.upgradeBlockingMachineIds ?? EMPTY_IDS,
        loadFailure: scopeKey !== null && loadFailure?.scopeKey === scopeKey ? loadFailure : null, ready, refresh, signOut };
}

/**
 * The Machines the encryption upgrade of the focused Home's Account waits for, live with that Home's changes. Only an
 * encrypted Account that has not finished the upgrade asks for them.
 */
export function useAccountUpgradeBlockingMachineIds(binding: ServerAccountScopeLifetime | null): readonly string[] {
    const mode = useAccountEncryptionMode({ binding });
    const scope = binding && mode === 'e2ee' && !isScopedAccountEncryptionUpgraded(binding.scope) ? binding.scope : null;
    return useAccountSignIns(scope, EMPTY_IDS, true, false).upgradeBlockingMachineIds;
}
