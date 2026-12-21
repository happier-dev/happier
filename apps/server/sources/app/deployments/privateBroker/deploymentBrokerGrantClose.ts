import { DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, DeploymentBrokerCredentialResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, DeploymentBrokerAccountCloseResultV1Schema,
    isDeploymentBrokerGrantResourceIdV1, type DeploymentBrokerGrantCloseV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { readPlainDeploymentTargetLinkContentInTx, type DeploymentContentReference } from '@/app/deployments/deploymentStoredContent';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Tx } from '@/storage/inTx';

import { submitPrivateBrokerRequest } from './submitPrivateBrokerOperation';

/**
 * The Broker grant close a Link's disposition owes. Home holds only the grant reference in the
 * hosted Link content, so it reads it before tombstoning; E2EE content leaves the close to the client.
 */
export async function readDeploymentBrokerGrantCloseInTx(tx: Tx, actorAccountId: string, input: Readonly<{
    homeId: string; owner: ProjectSourceOwnerV1; projectSourceId: string; environmentId: string;
}>, link: DeploymentContentReference & Readonly<{ id: string; sourceKind: string }>): Promise<DeploymentBrokerGrantCloseV1 | null> {
    if (link.sourceKind !== 'plugin') return null;
    const content = await readPlainDeploymentTargetLinkContentInTx(tx, actorAccountId, input.owner, link);
    const principal = content.ok ? content.content?.credentialPrincipal : undefined;
    if (principal?.kind !== 'account' || principal.target.kind !== 'hosted'
        || !isDeploymentBrokerGrantResourceIdV1(principal.target.hostedCredential.resourceId)) return null;
    return { operation: 'grant.close', homeId: input.homeId, accountId: principal.accountId,
        resourceId: principal.target.hostedCredential.resourceId, projectSourceId: input.projectSourceId,
        environmentId: input.environmentId, targetLinkId: link.id };
}

/** Sent after the disposition commits. Unacknowledged closes return to the requester, who retries them. */
export async function settleDeploymentBrokerGrantCloses<T extends Readonly<{ ok: true }>>(result: T,
    closes: readonly DeploymentBrokerGrantCloseV1[], signal: AbortSignal = new AbortController().signal,
): Promise<T & { pendingBrokerGrantCloses?: DeploymentBrokerGrantCloseV1[] }> {
    const pending: DeploymentBrokerGrantCloseV1[] = [];
    for (const close of closes) {
        const closed = await submitPrivateBrokerRequest(DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, close,
            DeploymentBrokerCredentialResultV1Schema, signal);
        if (!closed.ok) pending.push(close);
    }
    return pending.length ? { ...result, pendingBrokerGrantCloses: pending } : result;
}

/**
 * Account erasure participant: the Broker withdraws every grant, credential and Data View arm for this Home and Account.
 * The erasure registry decides when no Broker is configured; once invoked, only the Broker's acknowledgement settles the step.
 */
export async function closeDeploymentBrokerAccount(accountId: string, env: NodeJS.ProcessEnv): Promise<boolean> {
    const homeId = await readCurrentServerIdentityId(env);
    if (!homeId) return false;
    const result = await submitPrivateBrokerRequest(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
        { operation: 'account.close', homeId, accountId }, DeploymentBrokerAccountCloseResultV1Schema, new AbortController().signal, env);
    return result.ok;
}
