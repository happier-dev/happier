import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { readDeploymentRuntimeLinkCollectorPinV1, readDeploymentTargetLinkArtifactV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import type { DeploymentTargetLinkHeaderV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkHeaderV1';
import { readOwnMachineRecipientV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { computeMachineInstallationKeyFingerprintsV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { hasDeploymentArtifactContentV1, readDeploymentArtifactHeaderV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import type { DeploymentEnvironmentHeaderV1, DeploymentEnvironmentListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { createActionExecuteFailureError, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { refuseRuntimeLinkCollectorKeyV1, type InstallationKeyPinV1, type SavedHealthWatcherKeyPinV1, type TelemetryCollectorKeyPinV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import type { DeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { readSourceTelemetryCollectorGrantV1 } from './sourceCollectorGrant.js';
import {
  readDeploymentEnvironmentArtifactV1,
  type DeploymentArtifactDocumentV1,
} from '../artifacts/deploymentArtifacts.js';

type EnvironmentKeyPinPage = Pick<
  Extract<ReturnType<typeof DeploymentEnvironmentListResultV1Schema.parse>, { ok: true }>,
  'items' | 'runtimeTargetLinks' | 'coverage' | 'nextCursor'
>;

export type TelemetryCollectorKeyPinPortsV1 = Readonly<{
  /** The reader's own Home page for these exact Environments, or headers from a reader without Link projections. */
  listEnvironments(
    environmentIds: readonly string[],
  ): Promise<EnvironmentKeyPinPage | readonly DeploymentEnvironmentHeaderV1[]>;
  /** The reader's own Account Artifact opener, in request order; null when unavailable. */
  readArtifacts(
    artifactIds: readonly string[],
  ): Promise<readonly (DeploymentArtifactDocumentV1 | null)[]>;
  readRuntimeLink?(environmentId: string, linkId: string): Promise<DeploymentTargetLinkHeaderV1 | null>;
  readSourceGrantArtifact?(artifactId: string, projectSourceId: string): Promise<DeploymentArtifactDocumentV1 | null>;
  readArtifactWithKey?(artifactId: string): Promise<(DeploymentArtifactDocumentV1 & {
    encryptionMode: 'plain' | 'e2ee'; dataKey: Uint8Array | null;
  }) | null>;
}>;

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
  const openedGrants = new Map<string, ReturnType<NonNullable<TelemetryCollectorKeyPinPortsV1['readSourceGrantArtifact']>>>();
  const { headers, runtimeTargetLinks } = await readEnvironmentKeyPinHeaders(environmentIds, ports, 'deployment.telemetry.pin.list');
  const linksById = new Map(runtimeTargetLinks?.map(link => [link.id, link]));
  const environments = await openEnvironmentKeyPinContents(headers.filter(header => !header.contentRedacted), ports,
    'deployment.telemetry.pin.list');
  const byId = new Map(environments.map(entry => [entry.header.id, entry.content]));
  return Promise.all(headers.map(async header => {
    if (header.contentRedacted) {
      const linkId = header.runtimeTargetLinkId;
      const link = linkId && (linksById.get(linkId) ?? await ports.readRuntimeLink?.(header.id, linkId));
      if (!link || link.id !== header.runtimeTargetLinkId || link.environmentId !== header.id || !link.contentArtifactId)
        refuseRuntimeLinkCollectorKeyV1(header.id);
      const artifact = await ports.readArtifactWithKey?.(link.contentArtifactId);
      if (artifact?.encryptionMode === 'plain') {
        if (artifact.dataKey !== null) throw unavailable(pinPhase('deployment.telemetry.pin.key'));
        const opened = readDeploymentTargetLinkArtifactV1(link, artifact);
        if (!opened.ok) throw unavailable(opened.failureCause);
        return { environmentId: header.id, runtimeLinkPin: 'plain' as const };
      }
      const runtimeLinkPin = artifact?.encryptionMode === 'e2ee' && artifact.dataKey !== null
        ? readDeploymentRuntimeLinkCollectorPinV1(link, artifact, header.id) : undefined;
      if (!runtimeLinkPin) refuseRuntimeLinkCollectorKeyV1(header.id);
      return { environmentId: header.id, runtimeLinkPin };
    }
    const content = byId.get(header.id)!;
    if (!content.ok) {
      const grant = header.telemetryCollectorGrant;
      if (!grant || !ports.readSourceGrantArtifact) throw unavailable(content.failureCause);
      const { projectSourceId } = header;
      let pending = openedGrants.get(projectSourceId);
      if (!pending) {
        pending = ports.readSourceGrantArtifact(grant.contentArtifactId, projectSourceId);
        openedGrants.set(projectSourceId, pending);
      }
      const opened = readSourceTelemetryCollectorGrantV1(grant, await pending);
      if (!opened.ok) throw unavailable(opened.failureCause);
      if (opened.content.projectSourceId !== projectSourceId) throw unavailable(pinPhase('deployment.telemetry.pin.source'));
      const collector = opened.content.pins.find(pin => pin.environmentId === header.id)?.collector;
      return { environmentId: header.id, ...(collector ? { collector } : {}) };
    }
    const collector = content.content.telemetryCollector;
    return { environmentId: header.id, ...(collector ? { collector } : {}) };
  }));
}

/** Returns the reader-verified pin for this exact saved installation, without its Environment key. */
export async function readSavedHealthWatcherKeyPinV1(
  request: Readonly<{ environmentId: string; machineId: string; installationId: string }>,
  ports: TelemetryCollectorKeyPinPortsV1,
): Promise<SavedHealthWatcherKeyPinV1 | undefined> {
  const [opened] = await readEnvironmentKeyPinContents([request.environmentId], ports, 'deployment.health.watcher_pin.list');
  if (!opened) return undefined;
  if (!opened.content.ok) throw unavailable(opened.content.failureCause);
  const watcher = opened.content.content.savedHealthWatcherPins?.find(pin =>
    pin.machineId === request.machineId && pin.installationId === request.installationId);
  return watcher ? { environmentId: request.environmentId, watcher } : undefined;
}

async function readEnvironmentKeyPinContents(
  environmentIds: readonly string[], ports: TelemetryCollectorKeyPinPortsV1, listPhase: string,
) {
  const { headers } = await readEnvironmentKeyPinHeaders(environmentIds, ports, listPhase);
  return openEnvironmentKeyPinContents(headers, ports, listPhase);
}

async function readEnvironmentKeyPinHeaders(
  environmentIds: readonly string[], ports: TelemetryCollectorKeyPinPortsV1, listPhase: string,
) {
  const result = await ports.listEnvironments(environmentIds);
  const items = 'items' in result ? result.items : result;
  const headers = new Map(items.map(header => [header.id, header]));
  const selected = environmentIds.flatMap(environmentId => {
    const header = headers.get(environmentId);
    return header ? [header] : [];
  });
  if (selected.length !== environmentIds.length) throw unavailable(pinPhase(listPhase));
  const runtimeTargetLinks = 'items' in result && result.coverage === 'complete' && result.nextCursor === null
    ? result.runtimeTargetLinks : undefined;
  return { headers: selected, runtimeTargetLinks };
}

async function openEnvironmentKeyPinContents(
  selected: readonly DeploymentEnvironmentHeaderV1[], ports: TelemetryCollectorKeyPinPortsV1, listPhase: string,
) {
  const readable = selected.filter(hasDeploymentArtifactContentV1);
  if (!readable.length && !selected.length) return [];

  if (readable.length !== selected.length) throw unavailable(pinPhase(listPhase));
  const artifacts = await ports.readArtifacts(
    readable.map(header => header.contentArtifactId),
  );
  return readable.map((header, index) => ({
    header, content: readDeploymentEnvironmentArtifactV1(header, artifacts[index] ?? null),
  }));
}

/** Own Machines use their Account self binding. Shared Machines use the fingerprints opened from the Environment. */
export function prepareRuntimeLinkCollectorPinHeaderV1(input: Parameters<typeof readOwnMachineRecipientV1>[0] & Readonly<{
  machineId: string; environmentId: string; link: DeploymentTargetLinkHeaderV1; artifact: DeploymentArtifactDocumentV1;
  sharedCollector?: InstallationKeyPinV1;
}>): Readonly<Record<string, unknown>> | undefined {
  const { machine, machineId, environmentId, artifact, link } = input;
  if (machine.id !== machineId || link.environmentId !== environmentId
    || !readDeploymentArtifactHeaderV1(link, artifact, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1).ok) return undefined;
  const { sharedCollector } = input;
  if (sharedCollector && sharedCollector.machineId !== machineId) return undefined;
  const recipient = sharedCollector ? null : readOwnMachineRecipientV1(input);
  const installationId = recipient?.installationId ?? machine.installationId;
  const fingerprints = sharedCollector ?? (recipient && computeMachineInstallationKeyFingerprintsV1({
    installationMlDsa65PublicKey: decodeBase64(recipient.installationMlDsa65PublicKey, 'base64url'),
    installationXWingPublicKey: decodeBase64(recipient.installationXWingPublicKey, 'base64url') }));
  if (!installationId || !fingerprints) return undefined;
  const { installationKeyFingerprint, installationXWingKeyFingerprint } = fingerprints;
  const collector = { machineId, installationId, installationKeyFingerprint, installationXWingKeyFingerprint };
  const existing = readDeploymentRuntimeLinkCollectorPinV1(link, artifact, environmentId);
  if (existing?.machineId === machineId && existing.installationId === collector.installationId
    && existing.installationKeyFingerprint === installationKeyFingerprint
    && existing.installationXWingKeyFingerprint === installationXWingKeyFingerprint) return undefined;
  return { ...artifact.header, telemetryCollectorPin: { environmentId, collector } };
}
