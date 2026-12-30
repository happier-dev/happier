import * as React from 'react';
import type { LinkedIdentityManagementReasonV1, LinkedIdentityManagementV1 } from '@happier-dev/protocol/account/profile';
import { ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1, ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { readHomeCertificateRecoveryGateway } from '@/auth/flows/authenticationFailure';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { sync } from '@/sync/sync';

export type AccountCertificateIdentityOperation = 'connect' | 'replace' | 'disconnect';

export type AccountCertificateIdentityInput = Readonly<{
    scope: ServerAccountScope | null;
    linked: boolean;
    connectAvailable: boolean;
    management: LinkedIdentityManagementV1 | null;
}>;

export type AccountCertificateIdentityState = Readonly<{
    status: 'linked' | 'unlinked';
    ready: boolean;
    canConnect: boolean;
    canReplace: boolean;
    canDisconnect: boolean;
    disconnectReason: LinkedIdentityManagementReasonV1 | null;
    pending: AccountCertificateIdentityOperation | null;
    failure: Readonly<{ operation: AccountCertificateIdentityOperation; code: string; gatewayUrl?: string }> | null;
    clearFailure: () => void;
    connect: () => void;
    replace: () => void;
    disconnect: () => void;
}>;

/** The profile owns the committed link. Only the current gesture lives in this hook. */
export function useAccountCertificateIdentity(input: AccountCertificateIdentityInput): AccountCertificateIdentityState {
    const { executeForPresentation, isCurrent, ready } = useMountedActionExecution(input.scope);
    const [pending, setPending] = React.useState<AccountCertificateIdentityOperation | null>(null);
    const [failure, setFailure] = React.useState<AccountCertificateIdentityState['failure']>(null);
    const clearFailure = React.useCallback(() => setFailure(null), []);
    const canConnect = !input.linked && input.connectAvailable;
    const canReplace = input.linked && input.connectAvailable;
    const canDisconnect = input.linked && input.management?.canDisconnect === true;
    const disconnectReason = input.linked && !canDisconnect
        ? input.management?.disconnectReason ?? 'management_unavailable'
        : null;

    const executeOperation = React.useCallback(async (operation: AccountCertificateIdentityOperation) => {
        if (!isCurrent() || !(operation === 'disconnect' ? canDisconnect : operation === 'replace' ? canReplace : canConnect)) return;
        setPending(operation);
        clearFailure();
        try {
            const result = operation === 'disconnect'
                ? await executeForPresentation(ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1, { provider: 'mtls' })
                : await executeForPresentation(ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1, { provider: 'mtls', intent: operation });
            // Null when this screen no longer shows the Account. A renewed sign-in on the way still gets its answer.
            if (!result) return;
            if (result.ok) {
                await sync.refreshProfile();
                return;
            }
            if (!isActionApprovalDeclinedErrorCode(result.errorCode)) {
                const gatewayUrl = result.errorCode === 'destination_unavailable'
                    ? readHomeCertificateRecoveryGateway(result.details) : undefined;
                setFailure({ operation, code: result.errorCode, ...(gatewayUrl ? { gatewayUrl } : {}) });
            }
        } finally {
            setPending(null);
        }
    }, [canConnect, canDisconnect, canReplace, clearFailure, executeForPresentation, isCurrent]);
    const [, run] = useHappyAction(executeOperation);
    const connect = React.useCallback(() => run('connect'), [run]);
    const replace = React.useCallback(() => run('replace'), [run]);
    const disconnect = React.useCallback(() => run('disconnect'), [run]);

    return React.useMemo<AccountCertificateIdentityState>(() => ({
        status: input.linked ? 'linked' : 'unlinked',
        ready,
        canConnect,
        canReplace,
        canDisconnect,
        disconnectReason,
        pending,
        failure,
        clearFailure,
        connect,
        replace,
        disconnect,
    }), [input.linked, ready, canConnect, canReplace, canDisconnect, disconnectReason, pending, failure,
        clearFailure, connect, replace, disconnect]);
}
