import {
    BROKER_RENTAL_CLOSE_PREVIEW_PATH_V1, BrokerRentalClosePreviewResponseV1Schema, type BrokerRentalClosePreviewV1,
} from '@happier-dev/protocol/broker/brokerRentalCloseV1';
import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { z } from 'zod/mini';

import { DEPLOYMENT_BROKER_PRIVATE_CREDENTIAL_HTTP_PATH_V1, DeploymentBrokerCredentialResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { RetainedDeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import {
    DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1, DeploymentBrokerAccountCloseResultV1Schema,
    isDeploymentBrokerGrantResourceIdV1, type DeploymentBrokerGrantCloseV1,
} from '@happier-dev/protocol/deployments/deploymentBrokerGrantV1';
import type { ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { plainDeploymentTargetLinkReadInput, readPlainDeploymentContentsInTx } from '@/app/deployments/deploymentStoredContent';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Tx } from '@/storage/inTx';

import { readPrivateDeploymentBrokerOrigin, submitPrivateBrokerRequest } from './submitPrivateBrokerOperation';

/**
 * The Broker grant closes these Links' dispositions owe, in Link order. Home reads the grant
 * reference before tombstoning; E2EE content leaves the close to the client.
 */
export async function readDeploymentBrokerGrantClosesInTx(tx: Tx, actorAccountId: string, input: Readonly<{
    homeId: string; owner: ProjectSourceOwnerV1; projectSourceId: string; environmentId: string;
}>, links: readonly (RetainedDeploymentArtifactContentReferenceV1 & Readonly<{ id: string; sourceKind: string }>)[]): Promise<DeploymentBrokerGrantCloseV1[]> {
    const pluginLinks = links.filter(link => link.sourceKind === 'plugin');
    const contents = await readPlainDeploymentContentsInTx(tx, actorAccountId,
        pluginLinks.map(link => plainDeploymentTargetLinkReadInput(input.owner, link)));
    const closes: DeploymentBrokerGrantCloseV1[] = [];
    for (const [index, content] of contents.entries()) {
        const principal = content.ok ? content.content?.credentialPrincipal : undefined;
        if (principal?.kind !== 'account' || principal.target.kind !== 'hosted'
            || !isDeploymentBrokerGrantResourceIdV1(principal.target.hostedCredential.resourceId)) continue;
        closes.push({ operation: 'grant.close', homeId: input.homeId, accountId: principal.accountId,
            resourceId: principal.target.hostedCredential.resourceId, projectSourceId: input.projectSourceId,
            environmentId: input.environmentId, targetLinkId: pluginLinks[index]!.id });
    }
    return closes;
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

export async function readBrokerRentalClosePreview(accountId: string, env: NodeJS.ProcessEnv,
    signal: AbortSignal): Promise<BrokerRentalClosePreviewV1 | null> {
    if (!readPrivateDeploymentBrokerOrigin(env)) return null;
    const homeId = await readCurrentServerIdentityId(env);
    if (!homeId) return { kind: 'unavailable', errorCode: 'broker_operation_unavailable' };
    const result = await submitPrivateBrokerRequest(BROKER_RENTAL_CLOSE_PREVIEW_PATH_V1, { homeId, accountId },
        BrokerRentalClosePreviewResponseV1Schema, signal, env);
    return result.ok ? result.rentalClose : { kind: 'unavailable', errorCode: result.errorCode };
}

/**
 * Account erasure participant: the Broker withdraws every grant, credential and Data View arm for this Home and Account.
 * The erasure registry decides when no Broker is configured; once invoked, only the Broker's acknowledgement settles the step.
 */
export async function closeDeploymentBrokerAccount(accountId: string, env: NodeJS.ProcessEnv, rentalPress?: BrokerJobV1): Promise<boolean> {
    const homeId = await readCurrentServerIdentityId(env);
    if (!homeId) return false;
    const result = await submitPrivateBrokerRequest(DEPLOYMENT_BROKER_PRIVATE_ACCOUNT_CLOSE_HTTP_PATH_V1,
        { operation: 'account.close', homeId, accountId, ...(rentalPress ? { rentalPress } : {}) },
        z.object({ ...DeploymentBrokerAccountCloseResultV1Schema.shape, rentalCleanupPending: z.optional(z.literal(true)) }),
        new AbortController().signal, env);
    return result.ok && !result.rentalCleanupPending;
}
