import * as React from 'react';

import {
    type SessionOrganizationOrderItemAddress,
} from '@/sync/domains/session/organization/viewState';
import {
    writeSessionOrganizationGroupOrder,
    writeSessionOrganizationWorkspaceOrder,
    type SessionOrganizationMutationScope,
} from '@/sync/ops/sessionOrganization';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import { shouldRetryError } from '@/sync/runtime/connectivity/transientConnectivityErrors';

async function runSessionOrganizationWriteForHome(serverId: string, write: () => Promise<void>): Promise<void> {
    try {
        await write();
    } catch (error) {
        const message = error instanceof HappyError ? error.message : t('errors.unknownError');
        const canTryAgain = shouldRetryError(error);
        throw new HappyError(
            `${t('teams.homeLabel')} ${serverId}: ${message}${canTryAgain ? ` ${t('common.retry')}` : ''}`,
            canTryAgain,
            { code: error instanceof HappyError ? error.code : 'session_organization_write_failed' },
        );
    }
}

/** The merged list projection feeds the canonical Home-local organization writers. */
export function useSessionListOrganizationWriters(input: Readonly<{
    orderItemAddressByItemKey: Readonly<Record<string, SessionOrganizationOrderItemAddress>>;
}>) {
    const setSessionListGroupOrderV1 = React.useCallback((
        next: Record<string, readonly string[] | undefined>,
        scope: SessionOrganizationMutationScope,
    ): Promise<void> => runSessionOrganizationWriteForHome(scope.serverId, () => writeSessionOrganizationGroupOrder({
        scope,
        next,
        orderItemAddressByItemKey: input.orderItemAddressByItemKey,
    })), [input.orderItemAddressByItemKey]);
    const setSessionWorkspaceOrderV1 = React.useCallback((
        next: Record<string, readonly string[] | undefined>,
        scope: SessionOrganizationMutationScope,
    ): Promise<void> => runSessionOrganizationWriteForHome(scope.serverId, () => writeSessionOrganizationWorkspaceOrder({ scope, next })), []);
    return { setSessionListGroupOrderV1, setSessionWorkspaceOrderV1 };
}
