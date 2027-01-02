import { EXTERNAL_SESSIONS_AGENT_IDS_BY_SOURCE_KIND_V1 } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { AgentSurfaceAvailabilityV1, AgentNativeResumeIdentityV1, PluginAgentExternalSessionLinkDataValue, RuntimeDescriptorV1 } from '@happier-dev/protocol';
import { deriveLinkFromHostedMetadata } from '../../session/controls/deriveLinkFromHostedMetadata.js';
import type {
  AgentSessionLaunchHintsV1,
  AgentSurfaceResultV1,
} from './primitives.js';
import { readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata } from '../identity/readAgentSurfaceRuntimeDescriptorV1.js';

export type HandoffAvailabilityRequestV1 = Readonly<{
  operation: 'exportBundle' | 'importBundle';
  sessionId?: string;
  metadata?: HandoffExportSessionMetadataV1;
  /** Host-owned transcript custody supplied as an availability fact. */
  transcriptStorage?: 'direct' | 'persisted';
  /** `importBundle`: the format the source computer's `exportBundle` availability named. */
  bundleFormat?: string;
  /** The Session belongs to somebody other than the owner of the computer that is asked. */
  guest?: true;
  /** That Session has an Agent home of its own there, which the move reads from or writes to. */
  ownHome?: true;
}>;

/** An Agent whose versions can't all read each other's bundles names the one this computer writes. */
export type HandoffAvailabilityV1 =
  | Extract<AgentSurfaceAvailabilityV1, Readonly<{ available: false }>>
  | Readonly<{ available: true; bundleFormat?: string }>;

export type HandoffRuntimeLocalExternalSessionSourceV1 = Readonly<{
  kind: string;
} & Record<string, PluginAgentExternalSessionLinkDataValue>>;

export type HandoffExportSessionMetadataV1 = Readonly<Partial<{
  path: string;
  /** Bounded Session runtime identity, interpreted only by the target Agent. */
  runtimeDescriptorV1: RuntimeDescriptorV1;
  externalSessionSource: HandoffRuntimeLocalExternalSessionSourceV1;
}>>;

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function isExternalSessionSourceOwnedByAgent(
  agentId: string,
  sourceKind: string,
): boolean {
  const knownAgentIds = Object.entries(
    EXTERNAL_SESSIONS_AGENT_IDS_BY_SOURCE_KIND_V1,
  ).find(([knownSourceKind]) => knownSourceKind === sourceKind)?.[1];
  return knownAgentIds === undefined || knownAgentIds.some(
    (knownAgentId) => knownAgentId === agentId,
  );
}

/** Strict metadata view for every Agent-owned handoff callback. Host-only facts stay separate. */
export function projectSessionMetadataForAgentHandoff(
  value: unknown,
): HandoffExportSessionMetadataV1 {
  const metadata = asRecord(value);
  const linkedExternalSessionV1 = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(metadata)
    ?? deriveLinkFromHostedMetadata(metadata, { requireExactSource: true });
  const runtimeDescriptorV1 = readAgentSurfaceRuntimeDescriptorV1FromSessionMetadata(metadata);
  const linkedExternalSessionSource = linkedExternalSessionV1
    && isExternalSessionSourceOwnedByAgent(
      linkedExternalSessionV1.agentId,
      linkedExternalSessionV1.source.kind,
    )
    ? linkedExternalSessionV1.source
    : undefined;
  return Object.freeze({
    ...(readString(metadata.path) !== undefined
      ? { path: readString(metadata.path) }
      : {}),
    ...(runtimeDescriptorV1 ? { runtimeDescriptorV1 } : {}),
    ...(linkedExternalSessionSource ? { externalSessionSource: linkedExternalSessionSource } : {}),
  });
}

export type HandoffExportRequestV1 = Readonly<{
  sessionId: string;
  metadata: HandoffExportSessionMetadataV1;
  directory: string;
  /**
   * Set when the Session has an Agent home of its own: the complete environment that names it.
   * The conversation is read from and written to that home only.
   */
  environmentVariables?: Readonly<Record<string, string>>;
}>;

export type HandoffExportResultV1 = Readonly<{
  bundle: Readonly<Record<string, unknown>>;
}>;

export type HandoffImportRequestV1 = Readonly<{
  bundle: Readonly<Record<string, unknown>>;
  targetDirectory: string;
  /**
   * Set when the Session has an Agent home of its own: the complete environment that names it.
   * The conversation is read from and written to that home only.
   */
  environmentVariables?: Readonly<Record<string, string>>;
}>;

/** Read-only native acquisition; the SDK projects this request without private Protocol declarations. */
export type HandoffExistingStateRequestV1 = Readonly<{
  sessionId: string;
  metadata: HandoffExportSessionMetadataV1;
  targetDirectory: string;
  /** Complete effective child environment when supplied; absent keys remain absent. */
  environmentVariables?: Readonly<Record<string, string>>;
}>;

export type HandoffImportResultV1 = Readonly<{
  providerSessionId: string;
  source?: Readonly<{ kind: string }>;
  warning?: Readonly<{ code: string; message: string }>;
  launch: AgentSessionLaunchHintsV1;
}>;

/** Agent-owned decoding of an otherwise opaque exported handoff bundle. */
export type HandoffMediaScannableRecordsRequestV1 = Readonly<{
  bundle: Readonly<Record<string, unknown>>;
}>;

/** Bounded host identity supplied to an Agent-owned local-handoff projection. */
export type HandoffRuntimeLocalMetadataIdentityV1 = Readonly<{
  machineId: string | null;
  workingDirectory: string | null;
  transcriptStorage: 'direct' | 'persisted' | null;
  vendorResumeId: string;
}>;

/**
 * Agent-owned local metadata is limited to its external-session source. The
 * host remains the sole writer of Session identity, machine, timestamp, and
 * persisted metadata.
 */
export type HandoffRuntimeLocalMetadataV1 = Readonly<Partial<{
  externalSessionSource: HandoffRuntimeLocalExternalSessionSourceV1;
}>>;

export type HandoffRuntimeLocalMetadataRequestV1 = Readonly<{
  identity: HandoffRuntimeLocalMetadataIdentityV1;
  runtimeDescriptorV1: RuntimeDescriptorV1;
}>;

/** Agent-native transcript layout candidate; host verifies the real path and containment. */
export type HandoffNativeTranscriptPathCandidateV1 = Readonly<{
  path: string;
  containmentRoot: string;
}>;

export type HandoffNativeTranscriptPathCandidateRequestV1 = Readonly<{
  identity: AgentNativeResumeIdentityV1;
  runtimeDescriptorV1: RuntimeDescriptorV1;
}>;

export type HandoffFailureCodeV1 =
  | 'bundle_invalid'
  | 'target_import_failed'
  | 'target_identity_conflict'
  | 'agent_version_unsupported'
  | 'existing_session_state_unavailable'
  | 'existing_session_state_unsupported'
  | 'handoff_failed';

export type HandoffSurfaceV1 = Readonly<{
  evaluateAvailability?: (request: HandoffAvailabilityRequestV1) => HandoffAvailabilityV1 | Promise<HandoffAvailabilityV1>;
  exportBundle: (request: HandoffExportRequestV1) => AgentSurfaceResultV1<HandoffExportResultV1, HandoffFailureCodeV1> | Promise<AgentSurfaceResultV1<HandoffExportResultV1, HandoffFailureCodeV1>>;
  importBundle: (request: HandoffImportRequestV1) => AgentSurfaceResultV1<HandoffImportResultV1, HandoffFailureCodeV1> | Promise<AgentSurfaceResultV1<HandoffImportResultV1, HandoffFailureCodeV1>>;
  resolveExistingState?: (request: HandoffExistingStateRequestV1) => AgentSurfaceResultV1<HandoffImportResultV1, HandoffFailureCodeV1> | Promise<AgentSurfaceResultV1<HandoffImportResultV1, HandoffFailureCodeV1>>;
  extractMediaScannableRecords?: (request: HandoffMediaScannableRecordsRequestV1) => readonly unknown[] | Promise<readonly unknown[]>;
  buildRuntimeLocalMetadata?: (request: HandoffRuntimeLocalMetadataRequestV1) => HandoffRuntimeLocalMetadataV1 | null | Promise<HandoffRuntimeLocalMetadataV1 | null>;
  resolveNativeTranscriptPathCandidate?: (request: HandoffNativeTranscriptPathCandidateRequestV1) => HandoffNativeTranscriptPathCandidateV1 | null | Promise<HandoffNativeTranscriptPathCandidateV1 | null>;
}>;
