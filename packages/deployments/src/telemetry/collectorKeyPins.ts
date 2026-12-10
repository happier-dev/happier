import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createActionExecuteFailureError, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { TelemetryCollectorKeyPinV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { DeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import {
  readDeploymentEnvironmentArtifactV1,
  type DeploymentArtifactDocumentV1,
} from '../artifacts/deploymentArtifacts.js';

export type TelemetryCollectorKeyPinPortsV1 = Readonly<{
  /** The reader's own Home header read for these exact Environments. */
  listEnvironments(
    environmentIds: readonly string[],
  ): Promise<readonly DeploymentEnvironmentHeaderV1[]>;
  /** The reader's own Account Artifact opener, in request order; null when unavailable. */
  readArtifacts(
    artifactIds: readonly string[],
  ): Promise<readonly (DeploymentArtifactDocumentV1 | null)[]>;
  readArtifactWithKey?(artifactId: string): Promise<(DeploymentArtifactDocumentV1 & {
    encryptionMode: 'plain' | 'e2ee'; dataKey: Uint8Array | null;
  }) | null>;
}>;

/**
 * Opens each admitted Environment's private content with the reader's own
 * opener and returns its collector pin for the codec sealing owner, which
 * decides whether the Home-delivered key may be used.
 */
export async function readTelemetryCollectorKeyPinsV1(
  environmentIds: readonly string[],
  ports: TelemetryCollectorKeyPinPortsV1,
  admitted?: Readonly<{ environmentId: string; environmentContent?: DeploymentArtifactContentReferenceV1 }>,
): Promise<TelemetryCollectorKeyPinV1[]> {
  const unavailable = (failureCause?: ActionFailureCauseV1) =>
    createActionExecuteFailureError({
      ok: false,
      errorCode: 'deployment_content_unavailable',
      error: 'deployment_content_unavailable',
      effectAttempted: false,
      ...(failureCause ? { failureCause } : {}),
    });
  const pinPhase = (phase: string): ActionFailureCauseV1 => ({
    phase,
    errorClass: 'Error',
    errorCode: 'deployment_content_unavailable',
    httpStatus: null,
  });
  const reference = admitted?.environmentContent;
  if (reference) {
    const artifact = await ports.readArtifactWithKey?.(reference.contentArtifactId);
    const opened = readDeploymentEnvironmentArtifactV1(reference, artifact ?? null);
    if (!opened.ok) throw unavailable(opened.failureCause);
    if (!artifact || (artifact.encryptionMode === 'e2ee') !== (artifact.dataKey !== null)) {
      throw unavailable(pinPhase('deployment.telemetry.pin.key'));
    }
    const collector = opened.content.telemetryCollector;
    return [{ environmentId: admitted.environmentId, ...(collector ? { collector } : {}),
      environmentContent: { reference, contentKey: artifact.dataKey } }];
  }
  const headers = new Map(
    (await ports.listEnvironments(environmentIds)).map((header) => [
      header.id,
      header,
    ]),
  );
  const selected = environmentIds.map((environmentId) =>
    headers.get(environmentId),
  );
  if (selected.some((header) => !header)) throw unavailable(pinPhase('deployment.telemetry.pin.list'));
  const artifacts = await ports.readArtifacts(
    selected.map((header) => header!.contentArtifactId),
  );
  return selected.map((header, index) => {
    const content = readDeploymentEnvironmentArtifactV1(
      header!,
      artifacts[index] ?? null,
    );
    if (!content.ok) throw unavailable(content.failureCause);
    const collector = content.content.telemetryCollector;
    return { environmentId: header!.id, ...(collector ? { collector } : {}) };
  });
}
