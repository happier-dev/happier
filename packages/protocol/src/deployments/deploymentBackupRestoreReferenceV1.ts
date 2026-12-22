import { StrictJsonValueSchema } from '../json/strictJsonValue.js';
import { z } from '../zodRuntimePolicy.js';
import { DeploymentIdentifierV1Schema as id } from './deploymentIdentifiersV1.js';

/** The addressed backup capture is shared by prepared restore and preview copy. */
export const DeploymentBackupRestoreTargetReferenceV1Schema = z.strictObject({
  environmentId: id, targetLinkId: id, deploymentId: z.optional(id),
});

/** Source handles cross the public boundary; native paths stay in finite-transfer custody. */
export const DeploymentBackupRestoreRepositorySourceV1Schema = z.strictObject({
  kind: z.literal('repository'), snapshotId: id, backupOperationId: z.optional(id),
  origin: z.optional(z.strictObject({ environmentId: id, targetLinkId: id })),
  /** A copy's admitted `deployments.backups.run` result, carried by the Run that produced it (another Machine ran
   * the backup). The consuming restore parses it with DeploymentBackupRunReceiptSchema and treats it as a pointer:
   * it binds the capture to the source Environment's own backup configuration and reads the manifest back from the
   * repository. Kept opaque here so every Action input union stays serializable. Never in Home's admission. */
  backup: z.optional(StrictJsonValueSchema),
});
