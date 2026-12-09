import { createHash, createHmac } from 'node:crypto';
import { createSessionSubagentCustodyKeyV1, createSessionSubagentCustodyPlainContentFingerprintV1, serializeSessionSubagentCustodyEncryptedFingerprintInputV1, SessionSubagentCustodyMutationRequestV1Schema } from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import { SessionIndexedIdentifierMaxLengthV1 } from '@happier-dev/protocol/sessions/idsV1';
import type { SessionSubagentCustodyContentFingerprintV1, SessionSubagentCustodyContentV1, SessionSubagentCustodyRecordV1 } from '@happier-dev/protocol';
import { SessionSubagentCustodyContentV1Schema } from '@happier-dev/protocol/sessions/subagents/durableCustodyV1';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { JsonValue } from '@happier-dev/plugin-sdk';

import type { StoredCredentials } from '@/persistence';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { SessionDetailInvalidResponseError } from '@/session/transport/http/sessionDetailInvalidResponse';
import {
  resolveSessionEncryptionContextFromCredentials,
  resolveSessionStoredContentEncryptionMode,
  openSessionStoredContent,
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

function project(record: SessionSubagentCustodyRecordV1, parentSessionId: string, retainedDetail?: unknown): PluginSubagentDurableSummary {
  return Object.freeze({
    id: record.subagentId,
    parentSessionId,
    ...(record.groupId === null ? {} : { groupId: record.groupId }),
    status: record.status === 'pending' ? 'starting' : record.status,
    revision: String(record.revision),
    updatedAtMs: record.updatedAt,
    ...(retainedDetail === undefined ? {} : { retainedDetail }),
  });
}

function fail(error: unknown): never {
  const code = error instanceof SessionSubagentCustodyHttpError
    ? error.code
    : error instanceof SessionStoredContentError ? error.code : 'plugin_subagent_durable_custody_unavailable';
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
}>): PluginSubagentDurableCustody {
  const scope = Object.freeze({
    pluginId: params.identity.pluginId,
    contributionId: params.identity.contributionId,
    sourceCustody: params.identity.sourceCustody,
  });
  const key = createSessionSubagentCustodyKeyV1({ ...scope, sessionId: params.identity.parentSessionId });
  let capability: 'unknown' | 'available' = 'unknown';
  let capabilityPromise: Promise<void> | null = null;
  const knownRevisions = new Map<string, number>();
  const rememberRevision = (record: SessionSubagentCustodyRecordV1): void => {
    if ((knownRevisions.get(record.subagentId) ?? -1) < record.revision) {
      knownRevisions.set(record.subagentId, record.revision);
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
    const mode = resolveSessionStoredContentEncryptionMode(rawSession);
    if (mode === 'plain') return { mode, ctx: null };
    const ctx = resolveSessionEncryptionContextFromCredentials(credentials, rawSession);
    if (!ctx) throw new SessionSubagentCustodyHttpError('encryption_material_unavailable');
    return { mode, ctx };
  };

  const buildContent = async (
    credentials: StoredCredentials,
    detail: JsonValue | undefined,
    signal?: AbortSignal,
  ): Promise<Readonly<{
    content: SessionSubagentCustodyContentV1;
    contentFingerprint: SessionSubagentCustodyContentFingerprintV1;
  }>> => {
    const payload = detail ?? null;
    const crypto = await readCryptoContext(credentials, signal);
    const content = SessionSubagentCustodyContentV1Schema.parse(sealSessionStoredContent({ ...crypto, payload }));
    if (crypto.mode === 'plain') {
      return {
        content,
        contentFingerprint: createSessionSubagentCustodyPlainContentFingerprintV1(payload),
      };
    }
    return {
      content,
      contentFingerprint: encryptedContentFingerprint({
        key: crypto.ctx.encryptionKey,
        sessionId: params.identity.parentSessionId,
        custodyKey: key,
        detail: payload,
      }),
    };
  };

  return Object.freeze({
    normalizeGroupId(groupId) {
      return boundedGroupId(groupId)!;
    },
    availability() {
      return capability === 'available'
        ? Object.freeze({ status: 'available' as const })
        : Object.freeze({ status: 'unavailable' as const, code: 'plugin_subagent_durable_custody_unverified' });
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
        let crypto: Awaited<ReturnType<typeof readCryptoContext>> | undefined;
        for (const record of records) {
          rememberRevision(record);
          if (!options.reconstruct || Number(options.reconstruct.get(record.subagentId) ?? -1) >= record.revision) {
            summaries.push(project(record, params.identity.parentSessionId));
            continue;
          }
          const retained = await readSessionSubagentCustodyContent({
            token: credentials.token, sessionId: params.identity.parentSessionId,
            scope, custodyKey: key, subagentId: record.subagentId, signal: options.signal,
          });
          if (!retained) continue;
          if (retained.revision < record.revision) {
            throw new SessionSubagentCustodyHttpError('plugin_subagent_server_response_invalid');
          }
          crypto ??= await readCryptoContext(credentials, options.signal);
          const detail = openSessionStoredContent({ ...crypto, content: retained.content });
          rememberRevision(retained);
          summaries.push(project(retained, params.identity.parentSessionId, detail));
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
        const { content, contentFingerprint } = await buildContent(credentials, input.detail, input.signal);
        if (input.signal?.aborted) throw aborted();
        const normalizedGroupId = boundedGroupId(input.groupId);
        let expectedRevision: number | null = knownRevisions.get(input.subagentId) ?? null;
        for (let attempt = 0; attempt < 2; attempt += 1) {
          try {
            const result = await mutateSessionSubagentCustody({
              token: credentials.token,
              sessionId: params.identity.parentSessionId,
              request: {
                operationId: boundedOperationId(input.operationId),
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
            rememberRevision(result.record);
            return project(result.record, params.identity.parentSessionId, input.detail);
          } catch (error) {
            if (
              attempt !== 0
              || !(error instanceof SessionSubagentCustodyHttpError)
              || error.code !== 'plugin_subagent_revision_conflict'
            ) throw error;
            const records = await listSessionSubagentCustody({
              token: credentials.token,
              sessionId: params.identity.parentSessionId,
              scope,
              custodyKey: key,
              signal: input.signal,
            });
            knownRevisions.clear();
            for (const record of records) {
              knownRevisions.set(record.subagentId, record.revision);
            }
            expectedRevision = knownRevisions.get(input.subagentId) ?? null;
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
        knownRevisions.clear();
      } catch (error) {
        fail(error);
      }
    },
  });
}
