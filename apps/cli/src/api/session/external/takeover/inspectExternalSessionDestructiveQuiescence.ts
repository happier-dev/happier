import { isDeepStrictEqual } from 'node:util';

import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { doesExternalSessionDestructiveQuiescencePermitAdmissionV1, ExternalSessionDestructiveQuiescenceResultV1Schema, type ExternalSessionDestructiveQuiescenceEvidenceV1 } from '@happier-dev/protocol/sessions/external/takeoverV1';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { SessionTerminalMetadataSchema } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import type { ExternalSessionDestructiveQuiescenceResultV1, ExternalSessionDestructiveQuiescenceStatusV1, ExternalAgentObservationSnapshotV1 } from '@happier-dev/protocol';

import {
  verifySessionMarkerProcessLiveness,
  verifyProcessLiveness,
  type VerifiedProcessLiveness,
} from '@/daemon/processIdentity';
import {
  listSessionMarkers,
  type DaemonSessionMarker,
} from '@/daemon/sessionRegistry';
import type { SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { preservesExternalSessionSourceIdentity } from '@/session/external/sourceIdentity';

import { findTrustedExternalSessionOwners } from './findTrustedExternalSessionOwners';
import type { LoadedLinkedExternalSession } from './loadLinkedExternalSession';

type DestructiveQuiescenceLinkedSession = Pick<
  LoadedLinkedExternalSession,
  | 'agentId'
  | 'linkGeneration'
  | 'machineId'
  | 'metadata'
  | 'remoteSessionId'
  | 'source'
  | 'canonicalResolvedSourceKey'
>;

export type ExternalSessionDestructiveQuiescenceInspection = Readonly<{
  status: ExternalSessionDestructiveQuiescenceStatusV1;
  permitsAdmission: boolean;
  protocolResult: ExternalSessionDestructiveQuiescenceResultV1 | null;
  /** The conversation this answer is about; null when the link itself can't be checked. */
  sourceIdentity: ExternalSessionDestructiveQuiescenceResultV1['sourceIdentity'] | null;
  ownerMarker: DaemonSessionMarker | null;
  observedAtMs: number;
}>;

/** What the Agent itself reports about the conversation, where it offers that. */
export type ExternalSessionAgentStatusReader = (input: Readonly<{
  linked: LoadedLinkedExternalSession;
  sessionId: string;
}>) => Promise<ExternalAgentObservationSnapshotV1['status'] | null>;

function readStoppedNativeWriter(
  linked: DestructiveQuiescenceLinkedSession,
  linkedSessionId: string,
) {
  const { metadata } = linked;
  if (metadata.lifecycleState !== 'stopped') return null;
  const terminal = SessionTerminalMetadataSchema.safeParse(metadata.terminal);
  const retirement = terminal.data?.controlServiceabilityV1;
  if (retirement?.retired !== true) return null;
  const managedWriter = retirement.nativeWriterSessionEndV1;
  const writer = managedWriter ?? retirement.nativeWriterExitV1;
  if (!writer
    || writer.sessionId !== linkedSessionId
    || writer.address.machineId !== linked.machineId
    || writer.address.remoteSessionId !== linked.remoteSessionId
    || !areSameAgentRoutingIdentity(writer.agentId, linked.agentId)
    || !preservesExternalSessionSourceIdentity(writer.address.source, linked.source)
    || writer.pid !== metadata.hostPid
    || writer.startedAtMs !== metadata.hostProcessStartTimeMs) return null;
  return { pid: writer.pid, startedAtMs: writer.startedAtMs, managedKind: managedWriter?.kind };
}

/**
 * The one answer to "is this conversation in use": known busy, proven stopped,
 * or unknown. No Agent can tell whether another program has it open.
 */
export async function inspectExternalSessionDestructiveQuiescence(params: Readonly<{
  linked: DestructiveQuiescenceLinkedSession;
  linkedSessionId: string;
  machineId: string;
  observedAtMs?: number;
  retainedQuiescence?: ExternalSessionDestructiveQuiescenceResultV1;
  provisionalTargetTrackingKey?: SessionTrackingKey;
  readAgentStatus?: () => Promise<ExternalAgentObservationSnapshotV1['status'] | null>;
  listSessionMarkersFn?: typeof listSessionMarkers;
  verifySessionMarkerProcessLivenessFn?: (
    marker: DaemonSessionMarker,
  ) => Promise<VerifiedProcessLiveness>;
}>): Promise<ExternalSessionDestructiveQuiescenceInspection> {
  const observedAtMs = params.observedAtMs ?? Date.now();
  const unknown = (
    ownerMarker: DaemonSessionMarker | null,
  ): ExternalSessionDestructiveQuiescenceInspection => ({
    status: 'unknown',
    permitsAdmission: false,
    protocolResult: null,
    sourceIdentity: null,
    ownerMarker,
    observedAtMs,
  });

  if (params.machineId !== params.linked.machineId) return unknown(null);
  const persistedLink = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(params.linked.metadata);
  if (!persistedLink?.qualifiedIdentity) return unknown(null);
  const sourceKey = params.linked.canonicalResolvedSourceKey ?? null;
  if (!sourceKey) return unknown(null);
  const sourceIdentity = {
    machineId: params.machineId,
    linkedSessionId: params.linkedSessionId,
    remoteSessionId: params.linked.remoteSessionId,
    linkGeneration: params.linked.linkGeneration,
    sourceKey,
    qualifiedIdentity: persistedLink.qualifiedIdentity,
  };
  const [inspection, agentStatus] = await Promise.all([
    inspectOwnerProcesses(params, sourceIdentity, observedAtMs),
    params.readAgentStatus?.(),
  ]);
  if (inspection.status !== 'verified_running'
    && (agentStatus === 'working' || agentStatus === 'retrying')) {
    return { ...unknown(null), status: 'verified_running', sourceIdentity };
  }
  return inspection;
}

async function inspectOwnerProcesses(
  params: Parameters<typeof inspectExternalSessionDestructiveQuiescence>[0],
  sourceIdentity: ExternalSessionDestructiveQuiescenceResultV1['sourceIdentity'],
  observedAtMs: number,
): Promise<ExternalSessionDestructiveQuiescenceInspection> {
  const unknown = (
    ownerMarker: DaemonSessionMarker | null,
  ): ExternalSessionDestructiveQuiescenceInspection => ({
    status: 'unknown', permitsAdmission: false, protocolResult: null, sourceIdentity, ownerMarker, observedAtMs,
  });

  const markers = await (params.listSessionMarkersFn ?? listSessionMarkers)({ requireComplete: true }).catch(() => null);
  if (!markers) return unknown(null);
  const { provisionalTargetTrackingKey } = params;
  const ownerMarkers = findTrustedExternalSessionOwners({
    markers: provisionalTargetTrackingKey
      ? markers.filter((marker) => marker.trackingKey !== provisionalTargetTrackingKey
        || marker.happySessionId !== params.linkedSessionId)
      : markers,
    agentId: params.linked.agentId,
    remoteSessionId: params.linked.remoteSessionId,
  });
  const inspectionFromEvidence = (
    ownerMarker: DaemonSessionMarker | null,
    kind: ExternalSessionDestructiveQuiescenceEvidenceV1['kind'],
    status: ExternalSessionDestructiveQuiescenceStatusV1,
    pid: number,
    startedAtMs: number,
  ): ExternalSessionDestructiveQuiescenceInspection => {
    const processIdentity = { machineId: params.machineId, pid, startedAtMs };
    const parsed = ExternalSessionDestructiveQuiescenceResultV1Schema.safeParse({
      status, sourceIdentity, processIdentity,
      evidence: { kind, processState: status, observedAtMs, sourceIdentity, processIdentity },
    });
    return parsed.success ? {
      status: parsed.data.status,
      permitsAdmission: doesExternalSessionDestructiveQuiescencePermitAdmissionV1(parsed.data),
      protocolResult: parsed.data,
      sourceIdentity,
      ownerMarker,
      observedAtMs,
    } : unknown(ownerMarker);
  };

  // Current native owners take precedence. With no current owner, only the
  // exact private Stop record can establish that a shared host ended its
  // Session. The host can still be running other Sessions at this PID.
  const writer = ownerMarkers.length === 0 ? readStoppedNativeWriter(params.linked, params.linkedSessionId) : null;
  if (writer?.managedKind) {
    return inspectionFromEvidence(null, writer.managedKind, 'verified_stopped', writer.pid, writer.startedAtMs);
  }
  const retained = ExternalSessionDestructiveQuiescenceResultV1Schema.safeParse(
    params.retainedQuiescence,
  );
  // A current owner always wins, including an owner whose liveness is unknown.
  // A retained observation supplies identity only; restart never revives its
  // old liveness verdict. A live/reused PID cannot be admitted without a marker.
  const retainedIdentity = ownerMarkers.length === 0
    && retained.success
    && retained.data.status === 'verified_stopped'
    && retained.data.evidence.kind === 'operating_system_process_state'
    && isDeepStrictEqual(retained.data.sourceIdentity, sourceIdentity)
      ? retained.data.processIdentity
      : writer;
  if (ownerMarkers.length === 0 && !retainedIdentity) return unknown(null);
  let admitted: ExternalSessionDestructiveQuiescenceInspection | null = null;
  let unverified: ExternalSessionDestructiveQuiescenceInspection | null = null;
  // Several Happier processes can resume the same provider Session. Every
  // matching owner must be stopped; a newer dead marker cannot hide a writer.
  const markersToInspect = ownerMarkers.length > 0 ? ownerMarkers : [null];
  const verifyMarkerLiveness = params.verifySessionMarkerProcessLivenessFn ?? verifySessionMarkerProcessLiveness;
  const livenessChecks = await Promise.all(markersToInspect.map(async (ownerMarker) => {
    if (ownerMarker && ownerMarker.processStartTimeMs === undefined) {
      return { ownerMarker, missingStartTime: true as const };
    }
    const pid = ownerMarker?.pid ?? retainedIdentity!.pid;
    const startedAtMs = ownerMarker?.processStartTimeMs ?? retainedIdentity!.startedAtMs;
    const liveness = ownerMarker
      ? await verifyMarkerLiveness(ownerMarker).catch(() => null)
      : await verifyProcessLiveness({
          pid,
          processStartTimeMs: startedAtMs,
          verifyIdentity: async () => 'unknown',
        });
    return { ownerMarker, missingStartTime: false as const, pid, startedAtMs, liveness };
  }));
  for (const check of livenessChecks) {
    const inspection = check.missingStartTime
      || !check.liveness
      || check.liveness.pid !== check.pid
      || check.liveness.processStartTimeMs !== check.startedAtMs
      ? unknown(check.ownerMarker)
      : inspectionFromEvidence(
          check.ownerMarker, 'operating_system_process_state', check.liveness.status, check.pid, check.startedAtMs,
        );
    if (inspection.status === 'verified_running') return inspection;
    if (inspection.permitsAdmission) admitted ??= inspection;
    else unverified ??= inspection;
  }
  return unverified ?? admitted ?? unknown(null);
}

export type ExternalSessionTakeoverRefusal = 'external_process_active' | 'source_unavailable';

/** The person asked for the takeover, so only a conversation known to be busy, or a link that can't be checked, refuses. */
export function readExternalSessionTakeoverRefusal(
  inspection: ExternalSessionDestructiveQuiescenceInspection,
): ExternalSessionTakeoverRefusal | null {
  if (inspection.status === 'verified_running') return 'external_process_active';
  return inspection.sourceIdentity ? null : 'source_unavailable';
}
