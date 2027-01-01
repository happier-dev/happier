import { QualifiedConnectedAccountRefListV4Schema, QualifiedConnectedAccountSummaryListResponseV4AnswerSchema, QualifiedConnectedAccountConfigurationSnapshotV4AnswerSchema, QualifiedConnectedAccountConfigurationTargetV4Schema, QualifiedConnectedAccountCredentialSnapshotV4AnswerSchema, QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountGroupRefSchema, QualifiedConnectedAccountServiceRefSchema, QualifiedConnectedAccountListResponseV4Schema, type QualifiedConnectedAccountListResponseV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { QualifiedConnectedAccountGroupCreateV4Schema, QualifiedConnectedAccountGroupDeleteV4Schema, QualifiedConnectedAccountGroupListResponseV4Schema, QualifiedConnectedAccountGroupMemberDeleteV4Schema, QualifiedConnectedAccountGroupMemberMutationV4Schema, QualifiedConnectedAccountGroupPatchV4Schema, QualifiedConnectedAccountGroupResponseV4Schema, QualifiedConnectedAccountQuotaResponseV4Schema, type QualifiedConnectedAccountConfigurationSnapshotV4, type QualifiedConnectedAccountCredentialSnapshotV4, type QualifiedConnectedAccountGroupRef, type QualifiedConnectedAccountGroupV4, type QualifiedConnectedAccountServiceRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { QualifiedConnectedAccountRefSchema, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { buildQualifiedConnectedAccountGroupMutationRequestV4 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountGroupRequestsV4';
import type { ProtocolComposableSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { z } from 'zod/mini';

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
  serverFetch,
  createServerFetchForActiveServer,
  type ServerFetch,
  type ExpectedActiveServerFetchBasis,
} from '@/sync/http/client';
import {
  buildHttpConditionalCacheKey,
  invalidateConditionalHttpCacheForScope,
  readConditionalHttpCache,
  resolveHttpConditionalScope,
  runCoalescedConditionalHttpRequest,
  writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
import { HappyError } from '@/utils/errors/errors';
import { throwIfAborted } from '@/utils/runtime/abortSignals';
import { backoff } from '@/utils/timing/time';
import { throwConnectedServiceApiError } from './connectedServiceApiError';
import { invalidateAccountProfileHttpCache } from './accountProfileHttpCache';

function headers(credentials: AuthCredentials): HeadersInit {
  return {
    Authorization: `Bearer ${credentials.token}`,
    'Content-Type': 'application/json',
  };
}

export type QualifiedConnectedAccountReadOptions = Readonly<{
  request?: ServerFetch;
  signal?: AbortSignal;
  requestPurpose?: 'connected-accounts:qualification' | 'connected-accounts:quota-qualification' | 'connected-accounts:persistence' | 'connected-accounts:encryption-migration';
  retry?: 'none';
}>;

const QUALIFIED_CONNECTED_ACCOUNTS_CACHE_NAMESPACE = 'qualified-connected-accounts-v4';
const qualifiedAccountListAnswer = answerReader(QualifiedConnectedAccountListResponseV4Schema);

async function readQualifiedSnapshot<T>(params: Readonly<{
  credentials: AuthCredentials;
  path: string;
  parse(value: unknown): T;
  expectedActiveServer?: ExpectedActiveServerFetchBasis;
}> & QualifiedConnectedAccountReadOptions): Promise<T> {
  const request = params.request ?? createServerFetchForActiveServer(params.expectedActiveServer);
  const scope = resolveHttpConditionalScope({
    namespace: QUALIFIED_CONNECTED_ACCOUNTS_CACHE_NAMESPACE,
    token: params.credentials.token,
    credentials: params.credentials,
    serverId: params.expectedActiveServer?.serverId,
    generation: params.expectedActiveServer?.generation,
    request,
  });
  const cacheKey = buildHttpConditionalCacheKey(
    scope,
    `${params.requestPurpose ?? ''}\u0000${params.path}`,
  );
  const executeRead = async (effectiveSignal: AbortSignal, isCurrent?: () => boolean): Promise<T> => {
    const read = async () => {
      throwIfAborted(effectiveSignal);
      const cached = isCurrent?.() ? readConditionalHttpCache<T>(cacheKey) : undefined;
      const response = await request(
        params.path,
        {
          method: 'GET',
          signal: effectiveSignal,
          headers: {
            ...headers(params.credentials),
            ...(params.requestPurpose ? { 'X-Happier-Request-Purpose': params.requestPurpose } : {}),
            ...(cached ? { 'If-None-Match': cached.etag } : {}),
          },
        },
        {
          includeAuth: false,
          ...(params.retry ? { retry: params.retry } : {}),
          ...(params.expectedActiveServer
            ? { expectedActiveServer: params.expectedActiveServer }
            : {}),
        },
      );
      throwIfAborted(effectiveSignal);
      if (response.status === 304 && cached) {
        return cached.value;
      }
      if (!response.ok) {
        if (isCurrent?.() && (response.status === 401 || response.status === 403 || response.status === 404)) {
          writeConditionalHttpCache(scope, cacheKey, null);
        }
        await throwConnectedServiceApiError(response);
      }
      const json: unknown = await response.json().catch(() => null);
      throwIfAborted(effectiveSignal);
      let parsed: T;
      try {
        parsed = params.parse(json);
      } catch {
        throw new HappyError(
          'invalid response',
          false,
          { status: response.status, kind: 'server' },
        );
      }
      const etag = response.headers?.get?.('etag')?.trim();
      if (isCurrent?.()) writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed } : null);
      return parsed;
    };
    return params.retry === 'none' ? read() : backoff(read, { signal: effectiveSignal });
  };
  // Explicitly borrowed transports with caller-owned cancellation run independently.
  // Only a read registered with the coalescer owns shared validators.
  if (params.request && params.signal) {
    return executeRead(params.signal);
  }
  return runCoalescedConditionalHttpRequest(cacheKey, executeRead, params.signal);
}

/** After a write, reads of the Account's qualified resources start fresh: no stored validator and no shared in-flight read. */
export function forgetQualifiedConnectedAccountReads(
  credentials: AuthCredentials,
  expectedActiveServer?: ExpectedActiveServerFetchBasis,
): void {
  invalidateConditionalHttpCacheForScope(resolveHttpConditionalScope({
    namespace: QUALIFIED_CONNECTED_ACCOUNTS_CACHE_NAMESPACE,
    token: credentials.token,
    credentials,
    serverId: expectedActiveServer?.serverId,
    generation: expectedActiveServer?.generation,
  }));
}

async function mutateQualifiedSnapshot<T>(params: Readonly<{
  credentials: AuthCredentials;
  path: string;
  method: 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  parse(value: unknown): T;
  expectedActiveServer?: ExpectedActiveServerFetchBasis;
}>): Promise<T> {
  const response = await serverFetch(
    params.path,
    {
      method: params.method,
      headers: headers(params.credentials),
      ...(params.body === undefined
        ? {}
        : { body: JSON.stringify(params.body) }),
    },
    {
      includeAuth: false,
      ...(params.expectedActiveServer
        ? { expectedActiveServer: params.expectedActiveServer }
        : {}),
    },
  );
  if (!response.ok) {
    await throwConnectedServiceApiError(response);
  }
  forgetQualifiedConnectedAccountReads(params.credentials, params.expectedActiveServer);
  invalidateAccountProfileHttpCache({
    credentials: params.credentials,
    serverId: params.expectedActiveServer?.serverId,
    generation: params.expectedActiveServer?.generation,
  });
  const json: unknown = await response.json().catch(() => null);
  try {
    return params.parse(json);
  } catch {
    throw new HappyError(
      'invalid response',
      false,
      { status: response.status, kind: 'server' },
    );
  }
}

function structuredQuery<T>(
  key: string,
  schema: Pick<ProtocolComposableSchema<T>, 'parse'>,
  value: T,
): string {
  const encoded = encodeURIComponent(
    encodeQualifiedConnectedAccountV4StructuredQueryValue(schema, value),
  );
  return `${key}=${encoded}`;
}

export async function getQualifiedConnectedAccountCredentialV4(
  credentials: AuthCredentials,
  ref: QualifiedConnectedAccountRef,
  opts?: QualifiedConnectedAccountReadOptions & Readonly<{ forEncryptionMigration?: true }>,
): Promise<QualifiedConnectedAccountCredentialSnapshotV4> {
  const encoded = encodeURIComponent(
    encodeQualifiedConnectedAccountV4StructuredQueryValue(
      QualifiedConnectedAccountRefSchema,
      ref,
    ),
  );
  return await readQualifiedSnapshot({
    credentials,
    path: `/v4/connect/qualified/credential?ref=${encoded}`,
    ...opts,
    // The request purpose also keys the cache and concurrent reads. Migration writes
    // the metadata back and must read it before the display projection discards fields.
    requestPurpose: opts?.forEncryptionMigration
      ? 'connected-accounts:encryption-migration'
      : opts?.requestPurpose ?? 'connected-accounts:qualification',
    parse: (value) => opts?.forEncryptionMigration
      ? QualifiedConnectedAccountCredentialSnapshotV4Schema.parse(value)
      : QualifiedConnectedAccountCredentialSnapshotV4AnswerSchema.parse(value),
  });
}

export async function listQualifiedConnectedAccountsV4(
  credentials: AuthCredentials,
  params: Readonly<{ service: QualifiedConnectedAccountServiceRef }> & QualifiedConnectedAccountReadOptions,
): Promise<QualifiedConnectedAccountListResponseV4> {
  const { service, ...options } = params;
  return await readQualifiedSnapshot({
    credentials,
    path: `/v4/connect/qualified/accounts?${structuredQuery('service', QualifiedConnectedAccountServiceRefSchema, service)}`,
    parse: qualifiedAccountListAnswer.parse,
    ...options,
  });
}

export async function listQualifiedConnectedAccountSummariesV4(
  credentials: AuthCredentials,
  account: QualifiedConnectedAccountRef,
  opts?: QualifiedConnectedAccountReadOptions,
): Promise<ReturnType<typeof QualifiedConnectedAccountSummaryListResponseV4AnswerSchema.parse>> {
  return await readQualifiedSnapshot({
    credentials,
    path: `/v4/connect/qualified/accounts?${structuredQuery('accounts', QualifiedConnectedAccountRefListV4Schema, [account])}`,
    parse: value => QualifiedConnectedAccountSummaryListResponseV4AnswerSchema.parse(value),
    ...opts,
  });
}

export async function listQualifiedConnectedAccountGroupsV4(
  credentials: AuthCredentials,
  params: Readonly<{ service: QualifiedConnectedAccountServiceRef }> & QualifiedConnectedAccountReadOptions,
): Promise<{ groups: QualifiedConnectedAccountGroupV4[] }> {
  const { service, ...options } = params;
  return await readQualifiedSnapshot({
    credentials,
    path: `/v4/connect/qualified/groups?${structuredQuery(
      'service',
      QualifiedConnectedAccountServiceRefSchema,
      service,
    )}`,
    parse: (value) =>
      QualifiedConnectedAccountGroupListResponseV4Schema.parse(value),
    ...options,
  });
}

export async function getQualifiedConnectedAccountGroupV4(
  credentials: AuthCredentials,
  params: Readonly<{
    group: QualifiedConnectedAccountGroupRef;
    expectedRuntimeStateRevision?: number;
  }> & QualifiedConnectedAccountReadOptions,
): Promise<{ group: QualifiedConnectedAccountGroupV4 }> {
  const { group, expectedRuntimeStateRevision, ...options } = params;
  const query = new URLSearchParams();
  query.set(
    'group',
    encodeQualifiedConnectedAccountV4StructuredQueryValue(
      QualifiedConnectedAccountGroupRefSchema,
      group,
    ),
  );
  if (expectedRuntimeStateRevision !== undefined) {
    query.set(
      'expectedRuntimeStateRevision',
      String(expectedRuntimeStateRevision),
    );
  }
  return await readQualifiedSnapshot({
    credentials,
    path: `/v4/connect/qualified/group?${query.toString()}`,
    parse: (value) =>
      QualifiedConnectedAccountGroupResponseV4Schema.parse(value),
    ...options,
  });
}

export async function createQualifiedConnectedAccountGroupV4(
  credentials: AuthCredentials,
  params: z.input<typeof QualifiedConnectedAccountGroupCreateV4Schema>,
): Promise<{ group: QualifiedConnectedAccountGroupV4 }> {
  return await mutateQualifiedSnapshot({
    credentials,
    ...buildQualifiedConnectedAccountGroupMutationRequestV4('create', params),
    parse: (value) =>
      QualifiedConnectedAccountGroupResponseV4Schema.parse(value),
  });
}

export async function patchQualifiedConnectedAccountGroupV4(
  credentials: AuthCredentials,
  params: z.input<typeof QualifiedConnectedAccountGroupPatchV4Schema>,
): Promise<{ group: QualifiedConnectedAccountGroupV4 }> {
  return await mutateQualifiedSnapshot({
    credentials,
    ...buildQualifiedConnectedAccountGroupMutationRequestV4('patch', params),
    parse: (value) =>
      QualifiedConnectedAccountGroupResponseV4Schema.parse(value),
  });
}

export async function deleteQualifiedConnectedAccountGroupV4(
  credentials: AuthCredentials,
  params: z.input<typeof QualifiedConnectedAccountGroupDeleteV4Schema>,
): Promise<boolean> {
  await mutateQualifiedSnapshot({
    credentials,
    ...buildQualifiedConnectedAccountGroupMutationRequestV4('delete', params),
    parse: (value) => {
      if (
        typeof value !== 'object'
        || value === null
        || (value as { success?: unknown }).success !== true
      ) {
        throw new Error('invalid response');
      }
      return true;
    },
  });
  return true;
}

export async function addQualifiedConnectedAccountGroupMemberV4(
  credentials: AuthCredentials,
  params: z.input<
    typeof QualifiedConnectedAccountGroupMemberMutationV4Schema
  >,
): Promise<{ group: QualifiedConnectedAccountGroupV4 }> {
  return await mutateQualifiedSnapshot({
    credentials,
    ...buildQualifiedConnectedAccountGroupMutationRequestV4('addMember', params),
    parse: (value) =>
      QualifiedConnectedAccountGroupResponseV4Schema.parse(value),
  });
}

export async function patchQualifiedConnectedAccountGroupMemberV4(
  credentials: AuthCredentials,
  params: z.input<
    typeof QualifiedConnectedAccountGroupMemberMutationV4Schema
  >,
): Promise<{ group: QualifiedConnectedAccountGroupV4 }> {
  return await mutateQualifiedSnapshot({
    credentials,
    ...buildQualifiedConnectedAccountGroupMutationRequestV4('patchMember', params),
    parse: (value) =>
      QualifiedConnectedAccountGroupResponseV4Schema.parse(value),
  });
}

export async function removeQualifiedConnectedAccountGroupMemberV4(
  credentials: AuthCredentials,
  params: z.input<
    typeof QualifiedConnectedAccountGroupMemberDeleteV4Schema
  >,
): Promise<{ group: QualifiedConnectedAccountGroupV4 }> {
  return await mutateQualifiedSnapshot({
    credentials,
    ...buildQualifiedConnectedAccountGroupMutationRequestV4('removeMember', params),
    parse: (value) =>
      QualifiedConnectedAccountGroupResponseV4Schema.parse(value),
  });
}

export async function getQualifiedConnectedAccountQuotaV4(
  credentials: AuthCredentials,
  ref: QualifiedConnectedAccountRef,
  opts?: Readonly<{
    expectedActiveServer?: ExpectedActiveServerFetchBasis;
    request?: ServerFetch;
  }>,
): Promise<z.infer<typeof QualifiedConnectedAccountQuotaResponseV4Schema> | null> {
  try {
    return await readQualifiedSnapshot({
      credentials,
      path: `/v4/connect/qualified/quotas?${structuredQuery(
        'ref',
        QualifiedConnectedAccountRefSchema,
        ref,
      )}`,
      requestPurpose: 'connected-accounts:quota-qualification',
      ...(opts?.request ? { request: opts.request } : {}),
      parse: (value) =>
        QualifiedConnectedAccountQuotaResponseV4Schema.parse(value),
      ...(opts?.expectedActiveServer
        ? { expectedActiveServer: opts.expectedActiveServer }
        : {}),
    });
  } catch (error) {
    if (
      error
      && typeof error === 'object'
      && ((error as { code?: unknown }).code === 'connect_quotas_not_found'
        || (error as { code?: unknown }).code === 'no_usage_observed')
    ) {
      return null;
    }
    throw error;
  }
}

export async function getQualifiedConnectedAccountConfigurationV4(
  credentials: AuthCredentials,
  ref: QualifiedConnectedAccountRef,
  opts?: QualifiedConnectedAccountReadOptions,
): Promise<QualifiedConnectedAccountConfigurationSnapshotV4> {
  const target = { kind: 'account' as const, ref };
  const encoded = encodeURIComponent(
    encodeQualifiedConnectedAccountV4StructuredQueryValue(
      QualifiedConnectedAccountConfigurationTargetV4Schema,
      target,
    ),
  );
  return await readQualifiedSnapshot({
    credentials,
    path: `/v4/connect/qualified/configuration?target=${encoded}`,
    requestPurpose: opts?.requestPurpose ?? 'connected-accounts:qualification',
    parse: (value) =>
      QualifiedConnectedAccountConfigurationSnapshotV4AnswerSchema.parse(
        value,
      ),
    ...opts,
  });
}
