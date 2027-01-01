import {
    DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
    PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1,
} from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { markAccountsChanged } from '@/app/changes/markAccountChanged';
import type { Tx } from '@/storage/inTx';

type ArtifactHead = Readonly<{ headerVersion: number; bodyVersion: number }>;

/** Account mode conversion preserves content, so references to the displaced head follow it. */
export async function moveDeploymentContentHeadInTx(tx: Tx, artifact: Readonly<{ id: string; kind: string | null }>,
    previous: ArtifactHead, next: ArtifactHead): Promise<boolean> {
    const where = { contentArtifactId: artifact.id, contentHeaderVersion: previous.headerVersion, contentBodyVersion: previous.bodyVersion };
    const data = { contentHeaderVersion: next.headerVersion, contentBodyVersion: next.bodyVersion };
    switch (artifact.kind) {
        case PROJECT_DEPLOYMENT_DEFAULTS_ARTIFACT_STORED_KIND_V1:
            return (await tx.projectDeploymentDefaults.updateMany({ where, data })).count > 0;
        case DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1:
            // The caller's Environment revision is the write basis for sealed Hosted Events content.
            return (await tx.deploymentEnvironment.updateMany({ where, data: { ...data, revision: { increment: 1 } } })).count > 0;
        case DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1:
            return (await tx.deploymentTargetLink.updateMany({ where, data })).count > 0;
        case DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1:
            return (await tx.deploymentDomain.updateMany({ where, data })).count > 0;
        case DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1:
            return (await tx.deploymentVersion.updateMany({ where, data })).count > 0;
        case DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1:
            return (await tx.deployment.updateMany({ where, data })).count > 0;
        default:
            return false;
    }
}

/** Project and deployment readers already refresh their retained content on this Source wake. */
export async function publishDeploymentContentHeadChangesInTx(tx: Tx, accountIds: ReadonlySet<string>): Promise<void> {
    if (accountIds.size > 0) await markAccountsChanged(tx, {
        accountIds: [...accountIds], entityId: PROJECT_SOURCES_ACCOUNT_CHANGE_ENTITY_ID_V1,
    });
}
