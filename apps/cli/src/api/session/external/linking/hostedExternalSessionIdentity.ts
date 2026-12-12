import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents/runtime/identity/resolveAgentIdFromSessionMetadata';
import { deriveLinkFromHostedMetadata } from '@happier-dev/agents';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { resolveVendorResumeIdFromSessionMetadata } from '@happier-dev/agents/session/controls/vendorResumePolicy';
import { resolveExternalHistoryImportV1FromMetadata, resolveLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { ExternalSessionsAgentId, ExternalSessionsSource, ExternalSessionStorageStateV1 } from '@happier-dev/protocol';
import { preservesExternalSessionSourceIdentity } from '@/session/external/sourceIdentity';

type ExpectedNativeSessionIdentity = Readonly<{
  machineId: string;
  agentId: ExternalSessionsAgentId;
  remoteSessionId: string;
  source?: ExternalSessionsSource;
}>;

export type HostedExternalSessionIdentityProof =
  | Readonly<{ state: 'matched' | 'not_matched' }>
  | Readonly<{
      state: 'conflict';
      error:
        | 'external_history_import_invalid'
        | 'linked_session_invalid'
        | 'linked_session_reconciliation_required';
    }>;

export function resolveHostedExternalSessionIdentityProof(params: Readonly<{
  metadata: Readonly<Record<string, unknown>>;
  currentStorageState: ExternalSessionStorageStateV1 | undefined;
  currentStorageStateWasOmitted: boolean;
  expected: ExpectedNativeSessionIdentity;
}>): HostedExternalSessionIdentityProof {
  const historyImport = resolveExternalHistoryImportV1FromMetadata(
    params.metadata,
    'stored',
  );
  if (historyImport.state === 'invalid') {
    return { state: 'conflict', error: historyImport.error };
  }

  // Stable server-v0.2.1 and its prospective predecessor omitted this field
  // before non-hosted storage states existed. Current servers persist it.
  const storageProvesHosted =
    params.currentStorageState === 'hosted'
    || (
      params.currentStorageStateWasOmitted
      && params.currentStorageState === undefined
    );
  const swept = params.currentStorageState === 'machine_only';
  const metadataAgentId = resolveAgentIdFromSessionMetadata(params.metadata);
  if (
    (!storageProvesHosted && !swept)
    || historyImport.state === 'valid'
    || params.metadata.machineId !== params.expected.machineId
    || !metadataAgentId || !areSameAgentRoutingIdentity(metadataAgentId, params.expected.agentId)
    || resolveVendorResumeIdFromSessionMetadata(
      params.expected.agentId,
      params.metadata,
    ) !== params.expected.remoteSessionId
  ) {
    return { state: 'not_matched' };
  }

  const linked = resolveLinkedExternalSessionMetadataV1(params.metadata, 'stored');
  if (linked.ok) return { state: 'not_matched' };
  if (linked.error !== 'linked_session_not_found') return { state: 'conflict', error: linked.error };
  if (!swept) return { state: 'matched' };
  const exact = deriveLinkFromHostedMetadata(params.metadata, { requireExactSource: true });
  return {
    state: exact && params.expected.source && preservesExternalSessionSourceIdentity(exact.source, params.expected.source)
      ? 'matched' : 'not_matched',
  };
}

export function metadataProvesHostedExternalSessionIdentity(params: Readonly<{
  metadata: Readonly<Record<string, unknown>>;
  currentStorageState: ExternalSessionStorageStateV1 | undefined;
  currentStorageStateWasOmitted: boolean;
  expected: ExpectedNativeSessionIdentity;
}>): boolean {
  return resolveHostedExternalSessionIdentityProof(params).state === 'matched';
}
