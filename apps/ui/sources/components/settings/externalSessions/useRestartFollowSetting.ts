import * as React from 'react';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { useSettingActionWriter } from '@/components/settings/catalog/useSettingActionWriter';
import { presentActionTurnedOffNoticeIfOff } from '@/sync/ops/actions/actionTurnedOffNotice';
import { requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { EXTERNAL_SESSIONS_SETTINGS } from './externalSessionsSettings';

/** Both painted controls submit the same admitted, field-scoped Settings intent. */
export function useRestartFollowSetting(confirmedEnabled: boolean) {
    const write = useSettingActionWriter();
    const lifetime = useActiveServerAccountScopeLifetime();
    const active = React.useRef<{ lifetime: ActiveServerAccountScopeLifetime | null; desired: boolean; completion: Promise<void> } | null>(null);
    const [desired, setDesired] = React.useState<{ lifetime: ActiveServerAccountScopeLifetime | null; enabled: boolean } | null>(null);
    const setEnabled = React.useCallback((enabled: boolean) => {
        setDesired({ lifetime, enabled });
        if (active.current?.lifetime === lifetime) {
            active.current.desired = enabled;
            return active.current.completion;
        }
        const mutation = { lifetime, desired: enabled, completion: Promise.resolve() };
        active.current = mutation;
        mutation.completion = (async () => {
            let failureMessage: string | null = null;
            try {
                let attempted = enabled;
                for (;;) {
                    const result = await write(EXTERNAL_SESSIONS_SETTINGS.settings.keepFollowingAfterRestart, attempted);
                    if (!write.isCurrent(EXTERNAL_SESSIONS_SETTINGS.settings.keepFollowingAfterRestart)) return;
                    if (!result.ok && (isActionApprovalDeclinedErrorCode(result.errorCode)
                        || presentActionTurnedOffNoticeIfOff(result, 'settings.set'))) return;
                    requireActionSuccess(result);
                    if (mutation.desired === attempted) return;
                    attempted = mutation.desired;
                }
            } catch (error) {
                if (write.isCurrent(EXTERNAL_SESSIONS_SETTINGS.settings.keepFollowingAfterRestart)) {
                    failureMessage = resolveActionExecutionErrorMessage(error, t('externalSessions.settingsRestoreUpdateFailed'), { closedCodesOnly: true });
                }
            } finally {
                if (active.current === mutation) {
                    active.current = null;
                    setDesired(null);
                }
            }
            // The switch already shows the saved value when the alert says the change failed.
            if (failureMessage) await Modal.alertAsync(t('common.error'), failureMessage);
        })();
        return mutation.completion;
    }, [lifetime, write]);
    return { enabled: desired?.lifetime === lifetime ? desired.enabled : confirmedEnabled, setEnabled };
}
