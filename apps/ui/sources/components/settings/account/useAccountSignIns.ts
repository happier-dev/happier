import React from 'react';
import {
    ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1,
    ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
    ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1,
    isAccountCurrentnessEntityIdV1,
    TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1,
} from '@happier-dev/protocol/changes';
import { AccountSignInsListOutputSchema, type AccountSignIn, type LegacySignInsStatus } from '@happier-dev/protocol/auth/accountSignIns';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { Modal } from '@/modal';
import { accountSettingsScopeKeySuffix, type AccountSettingsScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import { t } from '@/text';

const EMPTY_SIGN_INS: readonly AccountSignIn[] = [];
const EMPTY_IDS: readonly string[] = [];
const signInKey = (signIn: AccountSignIn) => signIn.id;
export type AccountSignInsLoadFailure = Readonly<{ cause: unknown }>;

/** Account devices load when a mounted consumer needs them, and share the same confirmed sign-out. */
export function useAccountSignIns(scope: AccountSettingsScope | null, noticedSignInIds = EMPTY_IDS, includeUpgradeBlockers = false) {
    const { executeForPresentation, isCurrent, ready, getSignal } = useMountedActionExecution(scope);
    const scopeKey = scope ? accountSettingsScopeKeySuffix(scope) : null;
    const [snapshot, setSnapshot] = React.useState<Readonly<{ scopeKey: string | null; rows: readonly AccountSignIn[]; legacySignIns: LegacySignInsStatus; upgradeBlockingMachineIds: readonly string[] }> | null>(null);
    const [loadFailure, setLoadFailure] = React.useState<(AccountSignInsLoadFailure & { scopeKey: string | null }) | null>(null);
    const activeSnapshot = scopeKey && snapshot?.scopeKey === scopeKey ? snapshot : null;
    const signIns = activeSnapshot?.rows ?? null;
    const latestRead = React.useRef(0);
    const refresh = React.useCallback(async () => {
        const readId = ++latestRead.current;
        try {
            const result = await executeForPresentation(ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1,
                includeUpgradeBlockers ? { includeUpgradeBlockers: true } : {});
            if (!result || readId !== latestRead.current) return;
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
            setSnapshot(previous => ({
                scopeKey,
                legacySignIns: parsed.data.legacySignIns,
                upgradeBlockingMachineIds: retainKeyedRows(previous?.scopeKey === scopeKey
                    ? previous.upgradeBlockingMachineIds : EMPTY_IDS, parsed.data.upgradeBlockingMachineIds ?? EMPTY_IDS, id => id),
                rows: retainKeyedRows(previous?.scopeKey === scopeKey ? previous.rows : EMPTY_SIGN_INS, rows, signInKey),
            }));
            setLoadFailure(null);
        } catch (cause) {
            if (isCurrent() && readId === latestRead.current) setLoadFailure({ scopeKey, cause });
        }
    }, [executeForPresentation, includeUpgradeBlockers, isCurrent, scopeKey]);

    const serverId = scope?.serverId;
    React.useEffect(() => {
        if (!includeUpgradeBlockers || !ready || !serverId) return;
        return subscribeHomeAccountChange(event => {
            if (!areServerProfileIdentifiersEquivalent(event.serverId, serverId)) return;
            const affectsAccount = event.changeKinds?.includes('account') === true
                && (event.entityIds === undefined || event.entityIds.some(id =>
                    isAccountCurrentnessEntityIdV1(id)
                    || id === HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1
                    || id === TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1));
            if (!event.changeKinds || event.changeKinds.includes('machine') || affectsAccount) void refresh();
        }, { serverIds: [serverId] });
    }, [includeUpgradeBlockers, ready, refresh, serverId]);

    const initialRead = React.useRef<typeof refresh | null>(null);
    const [handledNoticeIds] = React.useState(() => ({ current: new Map<string, Set<string>>() }));
    const [automaticReadPending, setAutomaticReadPending] = React.useState(false);
    React.useEffect(() => {
        if (!ready || scopeKey === null) {
            initialRead.current = null;
            return;
        }
        if (automaticReadPending) return;

        const needsInitialRead = initialRead.current !== refresh;
        if (!needsInitialRead && signIns === null) return;
        const handled = handledNoticeIds.current.get(scopeKey) ?? new Set<string>();
        const unseen = noticedSignInIds.filter(id => !handled.has(id));
        if (unseen.length > 0) {
            // A present entry is already handled. An absent entry gets one read even if it stays absent.
            for (const id of unseen) handled.add(id);
            handledNoticeIds.current.set(scopeKey, handled);
        }

        if (!needsInitialRead) {
            if (unseen.length === 0) return;
            const listedIds = new Set(signIns?.map(signInKey));
            if (unseen.every(id => listedIds.has(id))) return;
        }

        // A notice arriving during a list read is checked against that read's result.
        initialRead.current = refresh;
        setAutomaticReadPending(true);
        void refresh().finally(() => setAutomaticReadPending(false));
    }, [automaticReadPending, noticedSignInIds, ready, refresh, scopeKey, signIns]);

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

    return { signIns, legacySignIns: activeSnapshot?.legacySignIns ?? 'none' as const,
        upgradeBlockingMachineIds: activeSnapshot?.upgradeBlockingMachineIds ?? EMPTY_IDS,
        loadFailure: scopeKey !== null && loadFailure?.scopeKey === scopeKey ? loadFailure : null, ready, refresh, signOut };
}
