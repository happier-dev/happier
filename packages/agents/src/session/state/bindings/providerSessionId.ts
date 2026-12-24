import { AgentNativeResumeIdentityV1Schema } from '@happier-dev/protocol/agents/nativeResumeIdentityV1';
import { readNonBlankOpaqueIdentifier } from '@happier-dev/protocol/strings/opaqueIdentifier';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata, removeLinkedExternalSessionMetadataV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { ExternalSessionsSourceSchema, type ExternalSessionsSource } from '@happier-dev/protocol/sessions/external/sourceCatalog';
import type { SessionMetadata } from '@happier-dev/protocol';

import { AGENT_IDS } from '../../../types.js';
import { getAgentResumeConfig } from '../../../manifest.js';
import type { SessionStateBinding, SessionStateFieldWriteValue, SessionStateStoredValue } from '../_types.js';
import { writeRuntimeDescriptorSessionState } from './runtimeDescriptor.js';

export type ProviderSessionIdMetadataKey = keyof SessionMetadata & string;

const PROVIDER_SESSION_ID_METADATA_KEY_BY_PROVIDER_ID = Object.freeze(Object.fromEntries(
  AGENT_IDS.map((agentId) => {
    const resume = getAgentResumeConfig(agentId);
    return [agentId, resume.vendorResumeIdField];
  }),
)) as Readonly<Record<string, ProviderSessionIdMetadataKey>>;

const LEGACY_PROVIDER_SESSION_ID_KEYS = Object.freeze(
  Object.values(PROVIDER_SESSION_ID_METADATA_KEY_BY_PROVIDER_ID),
);

/**
 * Catalog-declared native-session-log-path keys, indexed by the vendor resume id
 * key whose conversation they name. The path names ONE conversation, so the two
 * keys are always written and cleared together: an id write that inherited the
 * previous id's path would point a reader at the wrong log.
 */
const NATIVE_SESSION_LOG_PATH_METADATA_KEY_BY_RESUME_ID_KEY = Object.freeze(Object.fromEntries(
  AGENT_IDS.flatMap((agentId) => {
    const resume = getAgentResumeConfig(agentId);
    const logPathField = resume.vendorResumeContinuityProofField?.trim();
    return resume.vendorResumeIdField && logPathField
      ? [[resume.vendorResumeIdField, logPathField] as const]
      : [];
  }),
)) as Readonly<Record<string, string>>;

const AGENT_NATIVE_SESSION_LOG_PATH_KEYS = Object.freeze(
  Object.values(NATIVE_SESSION_LOG_PATH_METADATA_KEY_BY_RESUME_ID_KEY),
);

export function getLegacyProviderSessionIdMetadataKeys(): readonly ProviderSessionIdMetadataKey[] {
  return LEGACY_PROVIDER_SESSION_ID_KEYS;
}

/** Every catalog-declared native-session-log-path metadata key, in catalog order. */
export function getAgentNativeSessionLogPathMetadataKeys(): readonly string[] {
  return AGENT_NATIVE_SESSION_LOG_PATH_KEYS;
}

/** The native-session-log-path key that belongs to one vendor resume id key, if any. */
export function getAgentNativeSessionLogPathMetadataKey(
  vendorResumeIdMetadataKey: string,
): string | null {
  return NATIVE_SESSION_LOG_PATH_METADATA_KEY_BY_RESUME_ID_KEY[vendorResumeIdMetadataKey] ?? null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readLegacyProviderSessionId(metadata: SessionMetadata): string | null {
  for (const key of LEGACY_PROVIDER_SESSION_ID_KEYS) {
    const value = readNonBlankOpaqueIdentifier((metadata as Record<string, unknown>)[key]);
    if (value) return value;
  }
  return null;
}

function readNativeResumeIdentity(metadata: SessionMetadata): string | null {
  const parsed = AgentNativeResumeIdentityV1Schema.safeParse(
    (metadata as Record<string, unknown>).nativeResumeIdentityV1,
  );
  return parsed.success ? parsed.data.vendorResumeId : null;
}

function resolveProviderSessionIdMetadataKey(metadata: SessionMetadata): ProviderSessionIdMetadataKey | null {
  const providerId = readRuntimeDescriptorV1FromMetadata(metadata)?.agentId;
  if (providerId && providerId in PROVIDER_SESSION_ID_METADATA_KEY_BY_PROVIDER_ID) {
    return PROVIDER_SESSION_ID_METADATA_KEY_BY_PROVIDER_ID[
      providerId as keyof typeof PROVIDER_SESSION_ID_METADATA_KEY_BY_PROVIDER_ID
    ];
  }

  for (const key of LEGACY_PROVIDER_SESSION_ID_KEYS) {
    // Presence only: this selects which metadata slot is in use, never a value.
    if (readNonBlankOpaqueIdentifier((metadata as Record<string, unknown>)[key])) {
      return key;
    }
  }

  return null;
}

export function readProviderSessionIdSessionState(
  metadata: SessionMetadata,
): SessionStateStoredValue<'identity.providerSessionId'> {
  return {
    value: readNativeResumeIdentity(metadata) ?? readLegacyProviderSessionId(metadata),
    updatedAt: null,
  };
}

/**
 * The generic Session identity slot for an Agent with no catalog-declared flat
 * field. A valid descriptor envelope must still name the current Agent, but
 * its `agent` payload is never read or changed.
 */
function writeNativeResumeIdentity<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  providerSessionId: string,
): TMetadata {
  const descriptor = readRuntimeDescriptorV1FromMetadata(metadata);
  if (!descriptor) return metadata;
  const current = readNativeResumeIdentity(metadata as SessionMetadata);
  if (current === providerSessionId) return metadata;
  return {
    ...metadata,
    nativeResumeIdentityV1: { v: 1, vendorResumeId: providerSessionId },
  };
}

function clearNativeResumeIdentity<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
): TMetadata {
  if (!Object.hasOwn(metadata, 'nativeResumeIdentityV1')) return metadata;
  const { nativeResumeIdentityV1: _nativeResumeIdentityV1, ...rest } = metadata;
  return rest as TMetadata;
}

type NativeSessionIdentityUpdate<TMetadata> = Readonly<{
  metadataKey: (keyof TMetadata & string) | null;
  value: string | null | undefined;
  nativeSessionLogPath?: string | null;
  nativeExternalTranscriptSource?: ExternalSessionsSource | null;
}>;

export function writeProviderSessionIdSessionState<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  update: NativeSessionIdentityUpdate<TMetadata>,
): TMetadata {
  const before = readRuntimeDescriptorV1FromMetadata(metadata)?.nativeExternalTranscriptSource;
  const updated = writeNativeSessionAddress(metadata, update);
  if (!isRecord(before)) return updated;
  const after = readRuntimeDescriptorV1FromMetadata(updated)?.nativeExternalTranscriptSource;
  if (isRecord(after) && after.remoteSessionId === before.remoteSessionId && after.machineId === before.machineId) return updated;
  // Opening the Session stored a link to the conversation its runner has now left. The App reads that link first.
  const link = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(updated);
  return link && link.remoteSessionId === before.remoteSessionId && link.machineId === before.machineId
    ? removeLinkedExternalSessionMetadataV1(updated) as TMetadata : updated;
}

function writeNativeSessionAddress<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  update: NativeSessionIdentityUpdate<TMetadata>,
): TMetadata {
  const updated = writeProviderSessionId(metadata, update);
  const providerSessionId = readNonBlankOpaqueIdentifier(update.value);
  if (!providerSessionId && update.value !== null) return updated;
  const descriptor = readRuntimeDescriptorV1FromMetadata(updated);
  if (!descriptor) return updated;
  const { nativeExternalTranscriptSource: previous, ...identity } = descriptor;
  const machineId = readNonBlankOpaqueIdentifier(updated.machineId);
  if (providerSessionId && machineId && update.nativeExternalTranscriptSource) {
    return writeRuntimeDescriptorSessionState(updated, {
      ...identity,
      nativeExternalTranscriptSource: { machineId, remoteSessionId: providerSessionId, source: update.nativeExternalTranscriptSource },
    });
  }
  if (!isRecord(previous)) return updated;
  const keepsAddress = update.nativeExternalTranscriptSource === undefined
    && providerSessionId === previous.remoteSessionId && machineId === previous.machineId;
  return keepsAddress ? updated : writeRuntimeDescriptorSessionState(updated, { ...identity, nativeExternalTranscriptSource: undefined });
}

function writeProviderSessionId<TMetadata extends Record<string, unknown>>(
  metadata: TMetadata,
  update: NativeSessionIdentityUpdate<TMetadata>,
): TMetadata {
  // The Agent minted this id; it is stored byte for byte. Only presence is
  // decided here, and an all-whitespace value still means "no identity".
  const next = readNonBlankOpaqueIdentifier(update.value);
  if (!next) {
    // `null` is the explicit clear operation. It must only remove the selected
    // Agent's id (and its paired log path), never every provider's identity.
    // `undefined` and blank strings remain no-ops so an incomplete publisher
    // cannot erase an established native conversation.
    if (update.value !== null) return metadata;
    if (!update.metadataKey) {
      return clearNativeResumeIdentity(metadata);
    }

    const withoutProviderSessionId: Record<string, unknown> = {
      ...clearNativeResumeIdentity(metadata),
    };
    delete withoutProviderSessionId[update.metadataKey];
    const logPathMetadataKey = getAgentNativeSessionLogPathMetadataKey(update.metadataKey);
    if (!logPathMetadataKey) {
      return withoutProviderSessionId as TMetadata;
    }
    delete withoutProviderSessionId[logPathMetadataKey];
    return withoutProviderSessionId as TMetadata;
  }

  if (!update.metadataKey) {
    return writeNativeResumeIdentity(metadata, next);
  }

  const written = {
    ...metadata,
    [update.metadataKey]: next,
  };
  delete (written as Record<string, unknown>).nativeResumeIdentityV1;

  const logPathMetadataKey = getAgentNativeSessionLogPathMetadataKey(update.metadataKey);
  if (!logPathMetadataKey) {
    return written;
  }

  // The log path names exactly one conversation. Writing an id therefore always
  // rewrites its path slot — setting the matched path, or clearing whatever was
  // there — so a new id can never inherit the previous id's log. This is why the
  // path rides inside this write rather than being a separately publishable
  // field.
  const logPathValue = update.nativeSessionLogPath?.trim() ?? '';
  if (!logPathValue) {
    const { [logPathMetadataKey]: _clearedLogPath, ...withoutLogPath } = written;
    return withoutLogPath as TMetadata;
  }
  return {
    ...written,
    [logPathMetadataKey]: logPathValue,
  };
}

/**
 * A structured id write. `metadataKey` is the CATALOG-DECLARED flat slot when the
 * publisher knows one; a key no Agent catalog declares is not honored as a
 * metadata key (a caller must never be able to name an arbitrary metadata
 * field) and the write falls through to `nativeResumeIdentityV1`.
 */
function readStructuredProviderSessionIdWrite(
  value: SessionStateFieldWriteValue<'identity.providerSessionId'>,
): Readonly<{
  value: string | null | undefined;
  metadataKey: ProviderSessionIdMetadataKey | null;
  nativeSessionLogPath: string | null;
  nativeExternalTranscriptSource?: ExternalSessionsSource | null;
}> | null {
  if (!isRecord(value)) return null;
  const rawMetadataKey = typeof value.metadataKey === 'string' && value.metadataKey.trim().length > 0
    ? value.metadataKey.trim()
    : null;
  const metadataKey = rawMetadataKey
    && (LEGACY_PROVIDER_SESSION_ID_KEYS as readonly string[]).includes(rawMetadataKey)
    ? rawMetadataKey
    : null;
  const rawLogPath = typeof value.nativeSessionLogPath === 'string'
    ? value.nativeSessionLogPath.trim()
    : '';
  return {
    metadataKey,
    value: typeof value.value === 'string' ? value.value : null,
    // A non-string or blank path is treated as no path: the seed offers the
    // successor nothing rather than a pointer it cannot follow.
    nativeSessionLogPath: rawLogPath || null,
    ...(Object.hasOwn(value, 'nativeExternalTranscriptSource') && {
      nativeExternalTranscriptSource: ExternalSessionsSourceSchema.safeParse(value.nativeExternalTranscriptSource).data ?? null,
    }),
  };
}

function readProviderSessionIdWriteValue(
  value: SessionStateFieldWriteValue<'identity.providerSessionId'>,
): string | null | undefined {
  const structured = readStructuredProviderSessionIdWrite(value);
  if (structured) return structured.value;
  return typeof value === 'string' ? value : null;
}

export function createProviderSessionIdBinding(
  metadataKey: ProviderSessionIdMetadataKey,
): SessionStateBinding<'identity.providerSessionId'> {
  return {
    read: readProviderSessionIdSessionState,
    write: (metadata, update) => {
      const structured = readStructuredProviderSessionIdWrite(update.value);
      return writeProviderSessionIdSessionState(
        metadata as SessionMetadata & Record<string, unknown>,
        {
          metadataKey,
          value: readProviderSessionIdWriteValue(update.value),
          nativeSessionLogPath: structured?.nativeSessionLogPath ?? null,
          nativeExternalTranscriptSource: structured?.nativeExternalTranscriptSource,
        },
      ) as SessionMetadata;
    },
  };
}

/**
 * ONE writer for a Session's native provider session id.
 *
 * A catalog-declared released flat `<vendor>SessionId` slot wins when the Agent
 * has one; otherwise the id goes to `nativeResumeIdentityV1`. The descriptor
 * envelope identifies the Agent but its opaque payload is never a Session
 * identity carrier.
 */
export const providerSessionIdBinding: SessionStateBinding<'identity.providerSessionId'> = {
  read: readProviderSessionIdSessionState,
  write: (metadata, update) => {
    const structured = readStructuredProviderSessionIdWrite(update.value);
    const metadataKey = structured?.metadataKey ?? resolveProviderSessionIdMetadataKey(metadata);
    return writeProviderSessionIdSessionState(
      metadata as SessionMetadata & Record<string, unknown>,
      {
        metadataKey,
        value: structured?.value ?? readProviderSessionIdWriteValue(update.value),
        nativeSessionLogPath: structured?.nativeSessionLogPath ?? null,
        nativeExternalTranscriptSource: structured?.nativeExternalTranscriptSource,
      },
    ) as SessionMetadata;
  },
};
