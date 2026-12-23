import * as React from 'react';
import type { DeploymentEnvironmentReadDetailV1 } from '@happier-dev/deployments';
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isDeploymentBrokerGrantResourceIdV1, type DeploymentBrokerGrantCloseV1 } from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';

import { presentActionFailureOutcome } from '@/components/tools/shell/approvals/approvalFailureOutcome';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import { t } from '@/text';

import type { DeploymentActions } from './deploymentActions';

type CloseBrokerGrants = DeploymentActions['closeBrokerGrants'];
type WithdrawBrokerGrant = DeploymentActions['withdrawBrokerGrant'];
type TargetLinkRow = DeploymentEnvironmentReadDetailV1['targetLinks'][number];

/**
 * The Broker grant close for a hosted grant Link the viewer's own Account holds, from the Link content's grant
 * reference. Null for any other credential: only the grant's Account may withdraw it.
 */
export function readDeploymentBrokerGrantClose(environment: DeploymentEnvironmentReadDetailV1['environment'],
    row: TargetLinkRow | undefined, viewerAccountId: string | null): DeploymentBrokerGrantCloseV1 | null {
    const principal = row?.content?.credentialPrincipal;
    if (!row || principal?.kind !== 'account' || principal.accountId !== viewerAccountId
        || principal.target.kind !== 'hosted' || !isDeploymentBrokerGrantResourceIdV1(principal.target.hostedCredential.resourceId)) return null;
    return { operation: 'grant.close', homeId: environment.serverId, accountId: principal.accountId,
        resourceId: principal.target.hostedCredential.resourceId, projectSourceId: environment.projectSourceId,
        environmentId: environment.id, targetLinkId: row.targetLink.id };
}

type WithdrawState = Readonly<{ kind: 'idle' | 'running' | 'withdrawn' }> | Readonly<{ kind: 'failed'; failure: ActionExecuteFailure }>;

/**
 * Withdraw this Environment's platform access from any signed-in device, such as after losing one. The
 * credential-withdrawal Action closes the grant by its reference and owns the person's approval, so no local
 * enrollment key is needed. A failure keeps the row pressable as its Retry; a canceled approval changes nothing.
 */
export function DeploymentBrokerGrantWithdrawRow(props: Readonly<{
    close: DeploymentBrokerGrantCloseV1;
    withdrawBrokerGrant: WithdrawBrokerGrant;
    platform: string;
    testID: string;
}>) {
    const [state, setState] = React.useState<WithdrawState>({ kind: 'idle' });
    const { withdrawBrokerGrant, close } = props;
    const withdraw = async () => {
        setState({ kind: 'running' });
        try {
            await withdrawBrokerGrant(close);
            setState({ kind: 'withdrawn' });
        } catch (error) {
            const errorCode = readErrorCode(error);
            setState(errorCode === 'approval_canceled' ? { kind: 'idle' } : { kind: 'failed', failure: { ok: false, errorCode, error: errorCode } });
        }
    };
    if (state.kind === 'withdrawn') {
        return <Item testID={`${props.testID}.done`} mode="info" title={t('projects.deployments.platformLink.grantWithdrawn')}
            subtitle={t('projects.deployments.platformLink.grantWithdrawnBody', { platform: props.platform })} />;
    }
    const failed = state.kind === 'failed';
    return <Item testID={props.testID} destructive showChevron={false}
        title={failed ? t('projects.deployments.platformLink.grantWithdrawFailed') : t('projects.deployments.platformLink.grantWithdraw')}
        subtitle={failed ? presentWithdrawFailure(state.failure)
            : t('projects.deployments.platformLink.grantWithdrawBody', { platform: props.platform })}
        {...(failed ? { detail: t('common.retry') } : {})}
        loading={state.kind === 'running'} disabled={state.kind === 'running'}
        onPress={() => { void withdraw(); }} />;
}

/**
 * A removal finished but the Broker did not acknowledge some grant closes: say so in the requester's result and
 * offer Retry, which submits exactly those closes again until none remain or the person closes it.
 */
export async function offerPendingBrokerGrantCloses(closeBrokerGrants: CloseBrokerGrants | null,
    closes: readonly DeploymentBrokerGrantCloseV1[] | undefined): Promise<void> {
    let pending = closes ?? [];
    while (closeBrokerGrants && pending.length > 0) {
        const retry = await Modal.confirm(t('projects.deployments.platformLink.grantClosePendingTitle'),
            t('projects.deployments.platformLink.grantClosePendingBody'),
            { confirmText: t('common.retry'), cancelText: t('common.close') });
        if (!retry) return;
        try { pending = (await closeBrokerGrants(pending)).pending; }
        catch { /* Nothing was acknowledged: the same closes stay pending for the next Retry. */ }
    }
}

/**
 * An unacknowledged close says what is true of the grant and that Retry is safe; the deployment recovery copy for the same
 * code speaks of provider changes and deployment history, which a grant close has neither of.
 */
function presentWithdrawFailure(failure: ActionExecuteFailure): string {
    if (failure.errorCode === 'broker_operation_outcome_uncertain') return t('projects.deployments.platformLink.grantWithdrawUnconfirmed');
    return presentActionFailureOutcome(failure, 'deployment', t('common.requestFailed')).reason ?? t('common.requestFailed');
}

function readErrorCode(error: unknown): string {
    const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code: unknown }).code : undefined;
    return typeof code === 'string' && code ? code : 'request_failed';
}
