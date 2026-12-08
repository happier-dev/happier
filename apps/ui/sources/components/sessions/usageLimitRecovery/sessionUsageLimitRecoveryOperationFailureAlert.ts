import type { ConnectedServiceUxDiagnosticV1 } from '@happier-dev/protocol/connect/connectedServiceUxDiagnostics';
import type { SessionUsageLimitRecoveryOperationResultErrorStatusV1 } from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';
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
}>;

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
