import { createHash } from 'node:crypto';
import { SESSION_LOOKUP_BY_TAGS_MAX_TAGS_V2 } from '@happier-dev/protocol/sessions/control/contract';

import type {
  ExternalSessionsAgentId,
  ExternalSessionsSource,
} from '@happier-dev/protocol';

export type ExternalSessionTagLookupCandidate = Readonly<
  | {
      kind: 'canonical' | 'released-source-key';
      tag: string;
      expectedSource: ExternalSessionsSource;
    }
  | {
      kind: 'connected-service-group-predecessor';
      tag: string;
      expectedSource: ExternalSessionsSource;
      expectedConnectedServiceGroupId: string;
    }
>;

function normalizedNonEmptyString(value: unknown): string | null {
  const normalized = String(value ?? '').trim();
  return normalized.length > 0 ? normalized : null;
}

/**
 * The one derivation of an external conversation's opaque identity
 * (`direct:v1:<sha256(machine|agent|native id|source key)>`). It is both the
 * creation tag of a Session linked from Browse and the value the server records
 * as that Session's `externalIdentityTag`.
 */
export function resolveExternalSessionIdentityTag(
  params: Readonly<{
    machineId: string;
    agentId: ExternalSessionsAgentId;
    remoteSessionId: string;
  }>,
  sourceKey: string,
): string {
  const fingerprint =
    `${params.machineId}|${params.agentId}|${params.remoteSessionId}|${sourceKey}`;
  return `direct:v1:${
    createHash('sha256').update(fingerprint, 'utf8').digest('hex')
  }`;
}

/** Claude's project selects a log within its config root. */
export function resolveNativeConversationRootSource(source: ExternalSessionsSource): ExternalSessionsSource {
  if (source.kind !== 'claudeConfig' || source.projectId === undefined) return source;
  const { projectId: _projectId, ...root } = source;
  return root;
}

/** Happier-started Sessions claim the root. Browse links claim the row's selector. */
export function resolveNativeConversationIdentityTags(
  identity: Parameters<typeof resolveExternalSessionIdentityTag>[0],
  sourceRootKey: string,
  selectorKey: string | null,
): { root: string; selector: string | null } {
  const root = resolveExternalSessionIdentityTag(identity, sourceRootKey);
  return {
    root,
    selector: selectorKey === null ? null : selectorKey === sourceRootKey
      ? root : resolveExternalSessionIdentityTag(identity, selectorKey),
  };
}

function resolveConnectedServiceGroupPredecessor(
  params: Readonly<{
    machineId: string;
    agentId: ExternalSessionsAgentId;
    remoteSessionId: string;
    source: ExternalSessionsSource;
  }>,
): ExternalSessionTagLookupCandidate | null {
  if (
    params.source.kind !== 'codexHome'
    || params.source.home !== 'connectedService'
  ) {
    return null;
  }
  const expectedConnectedServiceGroupId =
    normalizedNonEmptyString(params.source.connectedServiceGroupId);
  if (!expectedConnectedServiceGroupId) return null;

  const connectedServiceId =
    normalizedNonEmptyString(params.source.connectedServiceId) ?? '';
  const connectedServiceProfileId =
    normalizedNonEmptyString(params.source.connectedServiceProfileId) ?? '';
  const homePath = normalizedNonEmptyString(params.source.homePath) ?? '';
  const sourceKey =
    `codexHome:connectedService:${connectedServiceId}:`
    + `${connectedServiceProfileId}:${homePath}`;
  return {
    kind: 'connected-service-group-predecessor',
    tag: resolveExternalSessionIdentityTag(params, sourceKey),
    expectedSource: params.source,
    expectedConnectedServiceGroupId,
  };
}

export function resolveExternalSessionTagLookupCandidates(
  params: Readonly<{
    machineId: string;
    agentId: ExternalSessionsAgentId;
    remoteSessionId: string;
    source: ExternalSessionsSource;
    releasedPersistedSource: ExternalSessionsSource;
    sourceKey: string;
    releasedSourceKeys: readonly [string, ...string[]];
  }>,
): readonly [
  ExternalSessionTagLookupCandidate,
  ...ExternalSessionTagLookupCandidate[],
] {
  const candidates: ExternalSessionTagLookupCandidate[] = [{
    kind: 'canonical',
    tag: resolveExternalSessionIdentityTag(params, params.sourceKey),
    expectedSource: params.source,
  }];

  // Stable cli-v0.2.1 and preview cli-v0.2.2 writers hashed the caller source
  // before the public Agent contribution normalized it. New writes use only
  // the canonical tag above; these proven keys remain exact read aliases.
  for (const sourceKey of params.releasedSourceKeys) {
    const tag = resolveExternalSessionIdentityTag(params, sourceKey);
    if (candidates.some((candidate) => candidate.tag === tag)) continue;
    candidates.push({
      kind: 'released-source-key',
      tag,
      expectedSource: params.releasedPersistedSource,
    });
  }

  const predecessor = resolveConnectedServiceGroupPredecessor(params);
  if (
    predecessor
    && !candidates.some((candidate) => candidate.tag === predecessor.tag)
  ) {
    candidates.push(predecessor);
  }

  if (candidates.length > SESSION_LOOKUP_BY_TAGS_MAX_TAGS_V2) {
    throw new Error('External-session tag lookup exceeds the wire limit');
  }
  return candidates as [
    ExternalSessionTagLookupCandidate,
    ...ExternalSessionTagLookupCandidate[],
  ];
}
