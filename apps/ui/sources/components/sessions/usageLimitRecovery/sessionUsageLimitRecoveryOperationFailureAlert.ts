import type { ConnectedServiceUxDiagnosticV1 } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import {
    normalizeSessionUsageLimitRecoveryOperationResultV1,
    type SessionUsageLimitRecoveryOperationResultErrorStatusV1,
} from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';
import type { MultiProviderPoolRecoveryV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';

import {
    resolveConnectedServiceUxDiagnosticPresentation,
} from '@/components/sessions/connectedServices/diagnostics/connectedServiceUxDiagnostics';
import {
    buildConnectedServiceUxDiagnosticAlertButtons,
    type ConnectedServiceUxDiagnosticAlertActionHandlers,
} from '@/components/sessions/connectedServices/diagnostics/connectedServiceUxDiagnosticAlertActions';
import type { AlertButton } from '@/modal';
import type { TranslationKey } from '@/text';
import { presentMultiProviderPoolRecovery } from './sessionUsageLimitRecoveryPresentation';

export type SessionUsageLimitRecoveryOperationFailureResult = Readonly<{
    ok: false;
    status?: SessionUsageLimitRecoveryOperationResultErrorStatusV1;
    error?: string;
    errorCode?: string;
    uxDiagnostic?: ConnectedServiceUxDiagnosticV1;
    multiProviderPoolRecoveryV1?: MultiProviderPoolRecoveryV1;
    /** The operation settled, then recording, scheduling or continuing its recovery failed. */
    recoveryLifecycle?: true;
    /** The settled reset spent nothing, so its follow-up failure must not say one was applied. */
    resetCreditNotUsed?: true;
}>;

/** True only when the provider's own settled answer says this request spent no reset credit. */
export function isResetCreditNotUsed(result: unknown): boolean {
    const settled = normalizeSessionUsageLimitRecoveryOperationResultV1(result);
    return settled.ok && settled.diagnostics?.diagnosticCode === 'codex_reset_credit_not_used';
}

/** A settled reset keeps its own result; a failed follow-up step is reported beside it, never instead of it. */
export function readSessionUsageLimitRecoveryLifecycleFailure(result: Readonly<{
    ok: boolean;
    diagnostics?: Readonly<Record<string, unknown>>;
}>): SessionUsageLimitRecoveryOperationFailureResult | null {
    const errorCode = result.ok ? result.diagnostics?.recoveryLifecycleErrorCode : undefined;
    return typeof errorCode === 'string' && errorCode.length > 0
        ? { ok: false, errorCode, recoveryLifecycle: true, ...(isResetCreditNotUsed(result) ? { resetCreditNotUsed: true } : {}) }
        : null;
}

export type SessionUsageLimitRecoveryOperationFailureAlert = Readonly<{
    title: string;
    body: string;
    buttons?: AlertButton[];
}>;

export type SessionUsageLimitRecoveryOperationFailureAlertActions = ConnectedServiceUxDiagnosticAlertActionHandlers;

type Translate = (key: TranslationKey, params?: Readonly<Record<string, unknown>>) => string;

export function buildSessionUsageLimitRecoveryOperationFailureAlert(params: Readonly<{
    result: SessionUsageLimitRecoveryOperationFailureResult;
    fallbackMessage: string;
    translate: Translate;
    actions: SessionUsageLimitRecoveryOperationFailureAlertActions;
    onManagePool?(poolId: string): void;
}>): SessionUsageLimitRecoveryOperationFailureAlert {
    const pool = presentMultiProviderPoolRecovery(params.result.multiProviderPoolRecoveryV1, params.result.errorCode, Date.now());
    if (pool) return {
        title: params.translate(pool.titleKey), body: pool.body,
        buttons: params.onManagePool ? [
            { text: params.translate('multiProviderPools.manage'), onPress: () => params.onManagePool?.(pool.poolId) },
            { text: params.translate('common.cancel'), style: 'cancel' },
        ] : undefined,
    };
    const presentation = resolveConnectedServiceUxDiagnosticPresentation(params.result.uxDiagnostic);
    if (!presentation) {
        return {
            title: params.translate('common.error'),
            body: params.fallbackMessage,
            buttons: undefined,
        };
    }

    return {
        title: params.translate(presentation.titleKey),
        body: params.translate(presentation.bodyKey),
        buttons: buildConnectedServiceUxDiagnosticAlertButtons({
            actions: presentation.actions,
            handlers: params.actions,
            translate: params.translate,
        }),
    };
}
