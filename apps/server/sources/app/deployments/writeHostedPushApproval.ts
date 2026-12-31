import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ArtifactBodyEnvelopeV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { deriveArtifactKindV1, encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentHostedDeployIntentInputV1Schema } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import type { BrokerHostedPushApprovalV1 } from '@happier-dev/protocol/plugins/webhooks/privateWebhookBrokerV1';

import { resolveArtifactPublicationAdmissionIntent } from '@/app/artifacts/artifactAccessService';
import { sealHomeAccountArtifact } from '@/app/artifacts/sealHomeAccountArtifact';
import { readEnabledAutomationTriggerRefsInTx } from '@/app/automations/automationRunAdmissionService';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { inTx } from '@/storage/inTx';

export async function writeHostedPushApproval(push: BrokerHostedPushApprovalV1, homeId: string, now: number): Promise<boolean> {
    return await inTx(async tx => {
        const { accountId, operationId, trigger, branch, commitSha } = push;
        await acquireAccountChangePublicationLocksInTx(tx, [accountId], {
            includeSingleAccount: true,
            intent: await resolveArtifactPublicationAdmissionIntent(tx),
        });
        if (!(await readEnabledAutomationTriggerRefsInTx(tx, [{ accountId, ...trigger }])).size) return true;
        const recipient = await readAccountSealRecipientInTx(tx, accountId);
        if (recipient.kind === 'unavailable') return false;
        const actionId = DEPLOYMENT_DEPLOY_ACTION_ID_V1;
        const actionArgs = DeploymentHostedDeployIntentInputV1Schema.parse({
            serverId: homeId, environmentId: push.environmentId, targetLinkId: push.targetLinkId,
            hostedCredential: push.credential, branch, commitSha,
            pushApproval: { trigger, repositoryId: push.repositoryId, targetArtifactId: push.targetArtifactId,
                credentialDigest: push.credentialDigest },
        });
        const request = ApprovalRequestV2Schema.parse({
            v: 2, status: 'open', deciderRequirement: 'person', createdAtMs: now, updatedAtMs: now,
            createdBy: { surface: 'system' }, actionId, actionArgs, summary: `${branch} · ${commitSha}`,
            environmentApprovalScope: { kind: 'environment', environmentId: push.environmentId },
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'ui', caller: { kind: 'host' },
                actionId, requestId: operationId, accountId, serverId: homeId, serverIdentityId: homeId },
        });
        const header = buildApprovalRequestArtifactHeaderV1(request);
        const kind = deriveArtifactKindV1(header);
        const written = await sealHomeAccountArtifact(tx, {
            accountId, artifactId: operationId, kind: encodeArtifactKindV1(kind), recipient, header,
            body: ArtifactBodyEnvelopeV1Schema.parse({ body: JSON.stringify(request) }),
        });
        return written.ok && written.artifact.kindHint === kind.kindHint;
    }, { transactionClass: 'artifact-create' });
}
