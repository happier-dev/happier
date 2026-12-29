import { createHash, createHmac } from 'node:crypto';
import { createSessionSubagentCustodyKeyV1, createSessionSubagentCustodyPlainContentFingerprintV1, serializeSessionSubagentCustodyEncryptedFingerprintInputV1, SessionSubagentCustodyMutationRequestV1Schema } from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import { SessionIndexedIdentifierMaxLengthV1 } from '@happier-dev/protocol/sessions/idsV1';
import type { SessionSubagentCustodyContentFingerprintV1, SessionSubagentCustodyContentV1, SessionSubagentCustodyRecordV1 } from '@happier-dev/protocol';
import {
  SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1,
  SessionSubagentCustodyContentV1Schema,
  SessionSubagentCustodyNativeProjectionV1Schema,
  type SessionSubagentCustodyContentRecordV1,
  type SessionSubagentCustodyNativeChildV1,
} from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountEncryptionCurrentnessObservation';

import type { StoredCredentials } from '@/persistence';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { SessionDetailInvalidResponseError } from '@/session/transport/http/sessionDetailInvalidResponse';
import {
  resolveSessionEncryptionContextFromCredentials,
  resolveSessionStoredContentEncryptionMode,
  openSessionStoredContent,
  openSessionReadEncryptionContext,
  sealSessionStoredContent,
  SessionStoredContentError,
  type SessionStoredContentCryptoContext,
} from '@/session/transport/encryption/sessionEncryptionContext';
import type {
  PluginSubagentDurableCustody,
  PluginSubagentDurableSummary,
  PluginSubagentHostIdentity,
} from './pluginSubagentsService';
import {
  listSessionSubagentCustody,
  mutateSessionSubagentCustody,
  probeSessionSubagentCustody,
  readSessionSubagentCustodyContent,
  retireSessionSubagentCustodySource,
  SessionSubagentCustodyHttpError,
} from '@/session/transport/http/sessionSubagentCustodyHttp';

function digest(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function encryptedContentFingerprint(params: Readonly<{
  key: Uint8Array;
  sessionId: string;
  custodyKey: string;
  detail: JsonValue;
}>): `hmac-sha256:${string}` {
  const value = createHmac('sha256', params.key)
    .update(serializeSessionSubagentCustodyEncryptedFingerprintInputV1({
      sessionId: params.sessionId,
      custodyKey: params.custodyKey,
      detail: params.detail,
    }), 'utf8')
    .digest('hex');
  return `hmac-sha256:${value}`;
}

/** The incoming id can be a plain hash of private detail, so an encrypted Session sends only a keyed form of it. */
function encryptedOperationId(params: Readonly<{
  key: Uint8Array;
  sessionId: string;
  custodyKey: string;
  operationId: string;
}>): string {
  const value = createHmac('sha256', params.key)
    .update(`happier:session-subagent-custody-encrypted-operation:v1\0${JSON.stringify([
      params.sessionId, params.custodyKey, params.operationId,
    ])}`, 'utf8')
    .digest('hex');
  return `plugin-operation-v1:hmac-sha256:${value}`;
}

function boundedOperationId(value: string): string {
  const prefix = 'plugin-operation-v1:sha256:';
  return value.length <= SessionIndexedIdentifierMaxLengthV1 && !value.startsWith(prefix)
    ? value
    : `${prefix}${digest(value)}`;
}

const GroupIdSchema = SessionSubagentCustodyMutationRequestV1Schema.shape.groupId;

function boundedGroupId(value: string | undefined): string | null {
  if (value === undefined) return null;
  const prefix = 'plugin-group-v1:sha256:';
  const probe = GroupIdSchema.safeParse(value);
  return probe.success && !value.startsWith(prefix) ? value : `${prefix}${digest(value)}`;
}

function project(
  record: SessionSubagentCustodyRecordV1,
  parentSessionId: string,
  nativeChild?: SessionSubagentCustodyNativeChildV1,
  replayed?: boolean,
): PluginSubagentDurableSummary {
  return Object.freeze({
    id: record.subagentId,
    parentSessionId,
    ...(record.groupId === null ? {} : { groupId: record.groupId }),
    status: record.status === 'pending' ? 'starting' : record.status,
    revision: String(record.revision),
    updatedAtMs: record.updatedAt,
    ...(nativeChild === undefined ? {} : { nativeChild }),
    ...(replayed ? { replayed } : {}),
  });
}

function fail(error: unknown): never {
  const code = error instanceof SessionSubagentCustodyHttpError
    ? error.code
    : error instanceof SessionStoredContentError || error instanceof AccountModeDowngradeUnverifiedError
      ? error.code : 'plugin_subagent_durable_custody_unavailable';
  throw new PluginError({ code, message: code });
}

function aborted(): SessionSubagentCustodyHttpError {
  return new SessionSubagentCustodyHttpError('plugin_operation_aborted');
}

async function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await promise;
  if (signal.aborted) throw aborted();
  return await new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(aborted());
    signal.addEventListener('abort', onAbort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export function createServerPluginSubagentDurableCustody(params: Readonly<{
  credentials: StoredCredentials;
  readCredentials?: () => Promise<StoredCredentials | null>;
  identity: PluginSubagentHostIdentity;
  admittedE2ee?: boolean;
}>): PluginSubagentDurableCustody {
  const scope = Object.freeze({
    pluginId: params.identity.pluginId,
    contributionId: params.identity.contributionId,
    sourceCustody: params.identity.sourceCustody,
  });
  const key = createSessionSubagentCustodyKeyV1({ ...scope, sessionId: params.identity.parentSessionId });
  let capability: 'unknown' | 'available' = 'unknown';
  let capabilityPromise: Promise<void> | null = null;
  type KnownRecord = Readonly<{ revision: number; nativeChild?: SessionSubagentCustodyNativeChildV1 | null }>;
  const knownRecords = new Map<string, KnownRecord>();
  const remember = (record: SessionSubagentCustodyRecordV1, nativeChild?: SessionSubagentCustodyNativeChildV1 | null): void => {
    const previous = knownRecords.get(record.subagentId);
    if (!previous || previous.revision < record.revision || (previous.revision === record.revision && nativeChild !== undefined)) {
      knownRecords.set(record.subagentId, { revision: record.revision, nativeChild });
    }
  };

  const readCurrentCredentials = async (signal?: AbortSignal): Promise<StoredCredentials> => {
    if (signal?.aborted) throw aborted();
    const credentials = params.readCredentials ? await params.readCredentials() : params.credentials;
    if (signal?.aborted) throw aborted();
    if (!credentials) {
      throw new PluginError({
        code: 'plugin_subagent_credentials_unavailable',
        message: 'Plugin subagent credentials are unavailable',
      });
    }
    return credentials;
  };

  const ensureCapability = async (credentials: StoredCredentials, signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) throw new PluginError({ code: 'plugin_operation_aborted', message: 'plugin_operation_aborted' });
    if (capability === 'available') return;
    if (!capabilityPromise) {
      let pending!: Promise<void>;
      pending = probeSessionSubagentCustody({
        token: credentials.token,
        sessionId: params.identity.parentSessionId,
      }).then(() => {
        capability = 'available';
      }).catch((error: unknown) => {
        capability = 'unknown';
        throw error;
      }).finally(() => {
        if (capabilityPromise === pending) capabilityPromise = null;
      });
      capabilityPromise = pending;
    }
    try {
      await awaitWithAbort(capabilityPromise, signal);
    } catch (error) {
      fail(error);
    }
  };

  const readCryptoContext = async (
    credentials: StoredCredentials,
    usage: 'read' | 'write',
    signal?: AbortSignal,
  ): Promise<SessionStoredContentCryptoContext> => {
    let rawSession: Awaited<ReturnType<typeof fetchSessionById>>;
    try {
      rawSession = await awaitWithAbort(fetchSessionById({
        reason: 'session-control',
        token: credentials.token,
        sessionId: params.identity.parentSessionId,
      }), signal);
    } catch (error) {
      if (error instanceof SessionDetailInvalidResponseError) {
        throw new SessionSubagentCustodyHttpError('plugin_subagent_server_response_invalid');
      }
      throw error;
    }
    if (signal?.aborted) throw aborted();
    if (!rawSession) fail(new SessionSubagentCustodyHttpError('plugin_subagent_durable_custody_unavailable'));
    if (rawSession.id !== params.identity.parentSessionId) {
      throw new SessionSubagentCustodyHttpError('plugin_subagent_server_response_invalid');
    }
    const mode = resolveSessionStoredContentEncryptionMode(rawSession, params.admittedE2ee === true, { credentials });
    if (mode === 'plain') return { mode, ctx: null };
    const ctx = usage === 'read'
      ? await awaitWithAbort(openSessionReadEncryptionContext(credentials, rawSession), signal)
      : resolveSessionEncryptionContextFromCredentials(credentials, rawSession);
    if (!ctx) throw new SessionSubagentCustodyHttpError('encryption_material_unavailable');
    return { mode, ctx };
  };

  const buildContent = (
    crypto: SessionStoredContentCryptoContext,
    detail: JsonValue | undefined,
    nativeChild: SessionSubagentCustodyNativeChildV1 | null | undefined,
  ): Readonly<{
    content: SessionSubagentCustodyContentV1;
    contentFingerprint: SessionSubagentCustodyContentFingerprintV1;
  }> => {
    const observation = detail ?? null;
    const payload = nativeChild ? { observation, nativeChild } : observation;
    const sealed = sealSessionStoredContent({ ...crypto, payload });
    const content = SessionSubagentCustodyContentV1Schema.parse(nativeChild
      ? { ...sealed, format: SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1 }
      : sealed);
    // The fingerprint represents the submitted observation, even after CAS merges earlier lineage.
    if (crypto.mode === 'plain') {
      return {
        content,
        contentFingerprint: createSessionSubagentCustodyPlainContentFingerprintV1(observation),
      };
    }
    return {
      content,
      contentFingerprint: encryptedContentFingerprint({
        key: crypto.ctx.encryptionKey,
        sessionId: params.identity.parentSessionId,
        custodyKey: key,
        detail: observation,
      }),
    };
  };

  const readNativeChild = async (
    retained: SessionSubagentCustodyContentRecordV1,
    readCrypto: () => Promise<SessionStoredContentCryptoContext>,
  ): Promise<SessionSubagentCustodyNativeChildV1 | null> => {
    if (retained.content.format !== SESSION_SUBAGENT_CUSTODY_NATIVE_CHILD_FORMAT_V1) return null;
    const { format: _format, ...content } = retained.content;
    const payload = openSessionStoredContent({ ...await readCrypto(), content });
    const parsed = SessionSubagentCustodyNativeProjectionV1Schema.safeParse(payload);
    if (!parsed.success) throw new SessionSubagentCustodyHttpError('plugin_subagent_server_response_invalid');
    return parsed.data.nativeChild;
  };

  const readSelected = (credentials: StoredCredentials, subagentId: string, signal?: AbortSignal) => readSessionSubagentCustodyContent({
    token: credentials.token, sessionId: params.identity.parentSessionId,
    scope, custodyKey: key, subagentId, signal,
  });

  return Object.freeze({
    normalizeGroupId(groupId) {
      return boundedGroupId(groupId)!;
    },
    availability() {
      return capability === 'available'
        ? Object.freeze({ status: 'available' as const })
        : Object.freeze({ status: 'unavailable' as const, code: 'plugin_subagent_durable_custody_unverified' });
    },
    async get(options) {
      const credentials = await readCurrentCredentials(options.signal);
      await ensureCapability(credentials, options.signal);
      if (options.subagentId.trim().length === 0 || options.subagentId.length > 4_096) return null;
      try {
        const retained = await readSelected(credentials, options.subagentId, options.signal);
        if (!retained) return null;
        if (options.knownRevision !== undefined && Number(options.knownRevision) >= retained.revision) {
          remember(retained);
          return project(retained, params.identity.parentSessionId);
        }
        const nativeChild = await readNativeChild(retained, () => readCryptoContext(credentials, 'read', options.signal));
        remember(retained, nativeChild);
        return project(retained, params.identity.parentSessionId, nativeChild ?? undefined);
      } catch (error) {
        fail(error);
      }
    },
    async list(options) {
      const credentials = await readCurrentCredentials(options.signal);
      await ensureCapability(credentials, options.signal);
      try {
        const records = await listSessionSubagentCustody({
          token: credentials.token,
          sessionId: params.identity.parentSessionId,
          scope,
          custodyKey: key,
          signal: options.signal,
        });
        const summaries: PluginSubagentDurableSummary[] = [];
        let crypto: SessionStoredContentCryptoContext | undefined;
        for (const record of records) {
          remember(record);
          if (!options.reconstruct || Number(options.reconstruct.get(record.subagentId) ?? -1) >= record.revision) {
            summaries.push(project(record, params.identity.parentSessionId));
            continue;
          }
          const retained = await readSelected(credentials, record.subagentId, options.signal);
          if (!retained) continue;
          if (retained.revision < record.revision) {
            throw new SessionSubagentCustodyHttpError('plugin_subagent_server_response_invalid');
          }
          const nativeChild = await readNativeChild(retained, async () => crypto ??= await readCryptoContext(credentials, 'read', options.signal));
          remember(retained, nativeChild);
          summaries.push(project(retained, params.identity.parentSessionId, nativeChild ?? undefined));
        }
        return Object.freeze(summaries);
      } catch (error) {
        fail(error);
      }
    },
    async mutate(input) {
      const credentials = await readCurrentCredentials(input.signal);
      await ensureCapability(credentials, input.signal);
      try {
        const crypto = await readCryptoContext(credentials, 'write', input.signal);
        if (input.signal?.aborted) throw aborted();
        const normalizedGroupId = boundedGroupId(input.groupId);
        const operationId = crypto.mode === 'plain' ? boundedOperationId(input.operationId) : encryptedOperationId({
          key: crypto.ctx.encryptionKey, sessionId: params.identity.parentSessionId, custodyKey: key,
          operationId: input.operationId,
        });
        const refresh = async (): Promise<KnownRecord | undefined> => {
          const retained = await readSelected(credentials, input.subagentId, input.signal);
          if (!retained) return undefined;
          const nativeChild = await readNativeChild(retained, async () => crypto);
          remember(retained, nativeChild);
          return { revision: retained.revision, nativeChild };
        };
        let previous = knownRecords.get(input.subagentId);
        if (previous && previous.nativeChild === undefined) previous = await refresh();
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const expectedRevision = previous?.revision ?? null;
          const nativeChild = input.nativeChild ? { ...previous?.nativeChild, ...input.nativeChild } : previous?.nativeChild;
          const { content, contentFingerprint } = buildContent(crypto, input.detail, nativeChild);
          try {
            const result = await mutateSessionSubagentCustody({
              token: credentials.token,
              sessionId: params.identity.parentSessionId,
              request: {
                operationId,
                scope,
                custodyKey: key,
                subagentId: input.subagentId,
                groupId: normalizedGroupId,
                expectedRevision,
                status: input.status === 'starting' ? 'pending' : input.status,
                contentFingerprint,
                content,
              },
              signal: input.signal,
            });
            if (
              result.record.subagentId !== input.subagentId
              || result.record.groupId !== normalizedGroupId
              || result.record.status !== (input.status === 'starting' ? 'pending' : input.status)
              || (!result.replayed && result.record.revision !== (expectedRevision === null ? 0 : expectedRevision + 1))
            ) {
              throw new SessionSubagentCustodyHttpError('plugin_subagent_server_response_invalid');
            }
            if (result.replayed) return project(result.record, params.identity.parentSessionId, undefined, true);
            remember(result.record, nativeChild ?? null);
            return project(result.record, params.identity.parentSessionId, nativeChild ?? undefined);
          } catch (error) {
            if (
              attempt !== 0
              || !(error instanceof SessionSubagentCustodyHttpError)
              || error.code !== 'plugin_subagent_revision_conflict'
            ) throw error;
            previous = await refresh();
          }
        }
        throw new SessionSubagentCustodyHttpError('plugin_subagent_revision_conflict');
      } catch (error) {
        fail(error);
      }
    },
    async retire(options = {}) {
      const credentials = await readCurrentCredentials(options.signal);
      await ensureCapability(credentials, options.signal);
      try {
        await retireSessionSubagentCustodySource({
          token: credentials.token,
          pluginId: scope.pluginId,
          sourceCustody: scope.sourceCustody,
          signal: options.signal,
        });
        knownRecords.clear();
      } catch (error) {
        fail(error);
      }
    },
  });
}
