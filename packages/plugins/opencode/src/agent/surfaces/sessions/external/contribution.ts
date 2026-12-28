import type {
  AgentExternalSessionCandidate,
  AgentExternalSessionLinkData,
  AgentExternalSessionLinkDataValue,
  AgentExternalSessionSource,
  AgentExternalSessionTranscriptItem,
  AgentExternalSessionsContribution,
  AgentExternalSessionsFailureCode,
  AgentExternalSessionsInvocation,
  AgentExternalSessionsReadAfterTranscriptResult,
  AgentExternalSessionsResolvedIdentity,
  AgentExternalSessionsResult,
  AgentExternalSessionsTranscriptPage,
  AgentLocalHistoryContribution,
} from '@happier-dev/plugin-sdk/sessions/external';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  getAgentExternalSessionsInvocationFailure,
  isAgentExternalSessionsResultWithinByteBudget,
} from '@happier-dev/plugin-sdk/sessions/external';
import {
  getOpenCodeExternalSessionVerifiedWorkingDirectory,
  listOpenCodeSessionCandidates,
  type OpenCodeExternalSessionCandidate,
} from './candidates.js';
import type { OpenCodeServerDialect } from '../../../runtime/server/dialect.js';
import {
  createOpenCodeExternalSessionClient,
  OpenCodeExternalSessionNotFoundError,
  type OpenCodeExternalSessionSource,
  projectOpenCodeExternalSessionSource,
  validateOpenCodeExternalSessionsSource,
} from './client.js';
import { asRecord } from '../../../runtime/server/openCodeParsing.js';
import {
  resolveOpenCodeExternalSessionIdentity,
  resolveOpenCodeLinkedExternalSessionIdentity,
} from './identity.js';
import {
  resolveOpenCodeExternalSessionsDialect,
  resolveOpenCodeExternalSessionsManagedService,
} from './managedServer.js';
import { pageOpenCodeTranscript } from './pageTranscript.js';
import { OPENCODE_NATIVE_ACCOUNTING_SOURCE, readOpenCodeNativeAccounting } from '../../../usage/nativeAccounting.js';
import { describeOpenCodeAccountingSource } from './observation.js';
import {
  readAfterOpenCodeTranscript,
  type OpenCodeExternalReadAfterOutcome,
} from './readAfterTranscript.js';

function ok<T>(value: T): AgentExternalSessionsResult<T> {
  return { ok: true, value };
}

function failed(
  code: AgentExternalSessionsFailureCode,
  message: string,
  retryable?: boolean,
): AgentExternalSessionsResult<never> {
  return {
    ok: false,
    code,
    message,
    ...(typeof retryable === 'boolean' ? { retryable } : {}),
  };
}

function invocationFailure(
  invocation: AgentExternalSessionsInvocation,
): AgentExternalSessionsResult<never> | null {
  return getAgentExternalSessionsInvocationFailure(invocation);
}

function invalidLimit(maxItems: number, noun: string): AgentExternalSessionsResult<never> | null {
  return !Number.isFinite(maxItems) || maxItems < 1
    ? failed('invalid_request', `OpenCode external-session ${noun} limit must be positive.`)
    : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isLinkDataValue(
  value: unknown,
  ancestors: ReadonlySet<object>,
): value is AgentExternalSessionLinkDataValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || ancestors.has(value)) return false;
  const nextAncestors = new Set(ancestors).add(value);
  if (Array.isArray(value)) {
    return value.every((entry) => isLinkDataValue(entry, nextAncestors));
  }
  if (!isPlainObject(value) || Reflect.ownKeys(value).some((key) => typeof key !== 'string')) return false;
  return Object.values(value).every((entry) => isLinkDataValue(entry, nextAncestors));
}

function isLinkData(value: unknown): value is AgentExternalSessionLinkData {
  return isPlainObject(value)
    && Reflect.ownKeys(value).every((key) => typeof key === 'string')
    && Object.values(value).every((entry) => isLinkDataValue(entry, new Set([value])));
}

function bounded<T>(
  invocation: AgentExternalSessionsInvocation,
  result: AgentExternalSessionsResult<T>,
  message: string,
): AgentExternalSessionsResult<T> {
  return isAgentExternalSessionsResultWithinByteBudget(result, invocation.maxSerializedBytes)
    ? result
    : createAgentExternalSessionsProducerOverflowFailure(message);
}

function toAgentSource(source: OpenCodeExternalSessionSource): AgentExternalSessionSource | null {
  return isLinkData(source)
    ? { ...source }
    : null;
}

function validateSource(params: Readonly<{
  source: AgentExternalSessionSource;
  env: Readonly<Record<string, string | undefined>>;
  baseUrlAuthority?: 'configured' | 'canonical';
}>): AgentExternalSessionsResult<Readonly<{
  source: OpenCodeExternalSessionSource;
  agentSource: AgentExternalSessionSource;
}>> {
  const source = projectOpenCodeExternalSessionSource(params.source);
  if (!source) return failed('source_invalid', 'provider/source mismatch');
  const validation = validateOpenCodeExternalSessionsSource({
    source,
    env: params.env,
    ...(params.baseUrlAuthority ? { baseUrlAuthority: params.baseUrlAuthority } : {}),
  });
  if (!validation.ok) return failed('source_invalid', validation.error);
  const agentSource = toAgentSource(validation.source);
  return agentSource
    ? ok({ source: validation.source, agentSource })
    : failed('agent_error', 'OpenCode produced a source outside the public JSON contract.');
}

function mapCandidate(
  candidate: OpenCodeExternalSessionCandidate,
  source: AgentExternalSessionSource,
): AgentExternalSessionCandidate {
  return {
    remoteSessionId: candidate.remoteSessionId,
    ...(candidate.title ? { title: candidate.title } : {}),
    ...(candidate.cwd ? { cwd: candidate.cwd } : {}),
    // The source a link of this conversation is stored with, so the list finds that link.
    ...(candidate.cwd && !('directory' in source) ? { resolvedSource: { ...source, directory: candidate.cwd } } : {}),
    updatedAtMs: candidate.updatedAtMs,
    ...(candidate.match ? { match: candidate.match } : {}),
    ...(candidate.createdAtMs !== undefined ? { createdAtMs: candidate.createdAtMs } : {}),
    ...(candidate.archived !== undefined ? { archived: candidate.archived } : {}),
    ...(isLinkDataValue(candidate.runtimeDescriptor, new Set())
      ? { linkData: { runtimeDescriptorV1: candidate.runtimeDescriptor } }
      : {}),
  };
}

function mapTranscriptItem(
  item: AgentExternalSessionTranscriptItem,
): AgentExternalSessionTranscriptItem | null {
  if (!isLinkData(item.raw)) return null;
  return {
    id: item.id,
    createdAtMs: item.createdAtMs,
    ...(item.localId !== undefined ? { localId: item.localId } : {}),
    ...(item.messageRole !== undefined ? { messageRole: item.messageRole } : {}),
    raw: item.raw,
  };
}

function mapTranscriptPage(page: Readonly<{
  items: readonly AgentExternalSessionTranscriptItem[];
  nextCursor: string | null;
  tailCursor?: string | null;
  hasMore?: boolean;
  truncated?: boolean;
  diagnostics?: AgentExternalSessionsTranscriptPage['diagnostics'];
}>): AgentExternalSessionsResult<AgentExternalSessionsTranscriptPage> {
  const items = page.items.map(mapTranscriptItem);
  if (items.some((item) => item === null)) {
    return failed('agent_error', 'OpenCode produced a transcript item outside the public JSON contract.');
  }
  return ok({
    items: items.filter((item): item is AgentExternalSessionTranscriptItem => item !== null),
    nextCursor: page.nextCursor,
    ...(page.tailCursor !== undefined ? { tailCursor: page.tailCursor } : {}),
    ...(page.hasMore !== undefined ? { hasMore: page.hasMore } : {}),
    ...(page.truncated !== undefined ? { truncated: page.truncated } : {}),
    ...(page.diagnostics !== undefined ? { diagnostics: page.diagnostics } : {}),
  });
}

function mapReadAfterOutcome(
  outcome: OpenCodeExternalReadAfterOutcome,
): AgentExternalSessionsResult<AgentExternalSessionsReadAfterTranscriptResult> {
  if (outcome.outcome !== 'advanced') return ok(outcome);
  const items = outcome.items.map(mapTranscriptItem);
  if (items.some((item) => item === null)) {
    return ok({ outcome: 'read_failed' });
  }
  return ok({
    ...outcome,
    items: items.filter((item): item is AgentExternalSessionTranscriptItem => item !== null),
  });
}

function readRuntimeDescriptor(
  linkData: AgentExternalSessionLinkData | undefined,
): unknown {
  const runtimeDescriptorV1 = linkData?.runtimeDescriptorV1;
  return isPlainObject(runtimeDescriptorV1)
    ? runtimeDescriptorV1
    : undefined;
}

function stripManagedEndpointAuthority(
  linkData: AgentExternalSessionLinkData,
): AgentExternalSessionLinkData {
  const {
    opencodeServerBaseUrl: _serverBaseUrl,
    opencodeServerBaseUrlExplicit: _serverBaseUrlExplicit,
    ...safeLinkData
  } = linkData;
  return safeLinkData;
}

function mapResolvedIdentity(params: Readonly<{
  resolved: ReturnType<typeof resolveOpenCodeExternalSessionIdentity>;
  fallbackLinkData?: AgentExternalSessionLinkData;
}>): AgentExternalSessionsResult<AgentExternalSessionsResolvedIdentity> {
  const source = toAgentSource(params.resolved.source);
  if (!source) {
    return failed('agent_error', 'OpenCode produced a linked source outside the public JSON contract.');
  }
  if (
    params.resolved.vendorMetadata !== undefined
    && !isLinkData(params.resolved.vendorMetadata)
  ) {
    return failed('agent_error', 'OpenCode produced linked metadata outside the public JSON contract.');
  }
  const mergedLinkData: AgentExternalSessionLinkData = {
    ...(params.fallbackLinkData ?? {}),
    ...(params.resolved.vendorMetadata ?? {}),
    ...(isLinkDataValue(params.resolved.runtimeDescriptor, new Set())
      ? { runtimeDescriptorV1: params.resolved.runtimeDescriptor }
      : {}),
  };
  const linkData = params.resolved.source.managedEndpoint === true
    ? stripManagedEndpointAuthority(mergedLinkData)
    : mergedLinkData;
  return ok({
    source,
    remoteSessionId: params.resolved.providerSessionId,
    linkData,
  });
}

async function canonicalizeMissingOpenCodeDirectory(params: Readonly<{
  resolved: ReturnType<typeof resolveOpenCodeExternalSessionIdentity>;
  invocation: AgentExternalSessionsInvocation;
  env: Readonly<Record<string, string | undefined>>;
}>): Promise<AgentExternalSessionsResult<
  ReturnType<typeof resolveOpenCodeExternalSessionIdentity>
>> {
  if (params.resolved.source.kind !== 'opencodeServer') {
    return failed('agent_error', 'OpenCode produced a non-server linked source.');
  }
  const existingDirectory =
    typeof params.resolved.source.directory === 'string'
      ? params.resolved.source.directory.trim()
      : '';
  if (existingDirectory) return ok(params.resolved);

  const directory = await getOpenCodeExternalSessionVerifiedWorkingDirectory({
    source: params.resolved.source,
    dialect: await resolveRequestDialect(params.resolved.source, params.invocation),
    providerSessionId: params.resolved.providerSessionId,
    signal: params.invocation.signal,
    env: params.env,
    managedEndpointRead: params.invocation.managedEndpointRead,
    baseUrlAuthority: 'canonical',
  });
  const stopped = invocationFailure(params.invocation);
  if (stopped) return stopped;
  if (!directory) {
    return failed(
      'agent_unavailable',
      'OpenCode could not verify the session directory required for live event correlation.',
      true,
    );
  }
  return ok({
    ...params.resolved,
    source: {
      ...params.resolved.source,
      directory,
    },
  });
}

/**
 * Which OpenCode surface this call's reads must speak, from the host-stamped
 * execution authority every External Sessions invocation carries.
 *
 * It is the same question, asked of the same owner, as the readiness route of the
 * server the host declares for this source — so a browse-owned `opencode2`
 * server is declared healthy on `/api/health` and then read over `/api/*`. The
 * two resolutions are independent calls because the host owns the declaration
 * boundary, but they read one deterministic fact: where the OpenCode system tool
 * resolves for this Agent.
 */
async function resolveRequestDialect(
  source: OpenCodeExternalSessionSource,
  invocation: AgentExternalSessionsInvocation,
): Promise<OpenCodeServerDialect> {
  return await resolveOpenCodeExternalSessionsDialect({
    source,
    managedEndpointRead: invocation.managedEndpointRead,
    signal: invocation.signal,
  });
}

function operationFailure(
  invocation: AgentExternalSessionsInvocation,
  error: unknown,
  fallbackMessage: string,
): AgentExternalSessionsResult<never> {
  return invocationFailure(invocation)
    ?? failed(
      'agent_unavailable',
      error instanceof Error ? error.message : fallbackMessage,
      true,
    );
}

/**
 * The host compares the source it admitted against the source this leaf returns
 * and refuses the link when they differ. Validation canonicalizes `baseUrl`
 * (it drops a query, fragment and trailing slash), so resolution must carry the
 * caller's admitted bytes back out; re-canonicalizing them here silently rewrites
 * the admitted identity. Validation still owns whether the address is admissible
 * and the client still connects through the canonical form.
 */
function withAdmittedBaseUrl(
  validatedSource: OpenCodeExternalSessionSource,
  requestedSource: AgentExternalSessionSource,
): OpenCodeExternalSessionSource {
  const admitted = typeof requestedSource.baseUrl === 'string' ? requestedSource.baseUrl.trim() : '';
  return admitted && typeof validatedSource.baseUrl === 'string'
    ? { ...validatedSource, baseUrl: admitted }
    : validatedSource;
}

export function createOpenCodeExternalSessionsContribution(params: Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
}> = {}): AgentExternalSessionsContribution {
  const readEnv = () => params.env ?? process.env;
  const historyClient = async (
    source: OpenCodeExternalSessionSource,
    request: AgentExternalSessionsInvocation,
  ) => await createOpenCodeExternalSessionClient({
    source,
    dialect: await resolveRequestDialect(source, request),
    env: readEnv(),
    managedEndpointRead: request.managedEndpointRead,
  });

  return Object.freeze({
    localHistory: {
      // Native activity belongs to each OpenCode instance and DELETE can cascade
      // through its shared database. The browse endpoint cannot reconcile those authorities.
      storage: 'database',
      async describeLogs(request) {
        const stopped = invocationFailure(request);
        if (stopped) return stopped;
        const validation = validateSource({ source: request.source, env: readEnv() });
        if (!validation.ok) return validation;
        try {
          const client = await historyClient(validation.value.source, request);
          const logs = await Promise.all(request.candidates.map(async ({ remoteSessionId }) => {
            const exists = await client.sessionGet({ sessionId: remoteSessionId, signal: request.signal }).then((row) => {
              if (asRecord(row)?.id !== remoteSessionId) throw new Error('OpenCode returned different session metadata.');
              return true;
            }, (error: unknown) => {
              if (error instanceof OpenCodeExternalSessionNotFoundError) return false;
              throw error;
            });
            return { remoteSessionId, exists, paths: null, sizeBytes: null, subagentTranscripts: null, mtimeMs: null };
          }));
          return invocationFailure(request) ?? ok({ logs });
        } catch (error) {
          return operationFailure(request, error, 'OpenCode database session metadata is unavailable.');
        }
      },
    } satisfies AgentLocalHistoryContribution,
    async readAccounting(request) {
      const stopped = invocationFailure(request); if (stopped) return stopped;
      const validation = validateSource({ source: request.source, env: readEnv() });
      if (!validation.ok) return validation;
      try { return await readOpenCodeNativeAccounting(request, validation.value.source, await resolveRequestDialect(validation.value.source, request)); }
      catch { return invocationFailure(request) ?? ok({ outcome: 'read_failed' as const }); }
    },
    resolveManagedEndpointService(request) {
      return resolveOpenCodeExternalSessionsManagedService(request);
    },

    resolveSource(request) {
      const stopped = invocationFailure(request);
      if (stopped) return stopped;
      const validation = validateSource({ source: request.source, env: readEnv() });
      return bounded(
        request,
        validation.ok ? ok({ source: validation.value.agentSource,
          accountingSource: { ...describeOpenCodeAccountingSource(validation.value.agentSource, readEnv()),
            accountingSources: [OPENCODE_NATIVE_ACCOUNTING_SOURCE] } }) : validation,
        'OpenCode source result exceeds the host byte bound.',
      );
    },

    async listCandidates(request) {
      const stopped = invocationFailure(request);
      if (stopped) return stopped;
      const badLimit = invalidLimit(request.maxItems, 'candidate');
      if (badLimit) return badLimit;
      const env = readEnv();
      const validation = validateSource({ source: request.source, env });
      if (!validation.ok) return validation;
      try {
        const listed = await listOpenCodeSessionCandidates({
          source: validation.value.source,
          dialect: await resolveRequestDialect(validation.value.source, request),
          ...(request.cursor ? { cursor: request.cursor } : {}),
          limit: request.maxItems,
          searchTerm: request.searchTerm,
          searchMode: request.searchMode,
          searchTarget: request.searchTarget,
          deadlineAtMs: request.deadlineAtMs,
          scanDeadlineAtMs: request.scanDeadlineAtMs,
          signal: request.signal,
          env,
          managedEndpointRead: request.managedEndpointRead,
        });
        const after = invocationFailure(request);
        if (after) return after;
        const candidates = listed.candidates.map(candidate => mapCandidate(candidate, validation.value.agentSource));
        const value = {
          candidates,
          nextCursor: listed.nextCursor,
          ...(listed.contentCoverage ? { contentCoverage: listed.contentCoverage } : {}),
          ...(listed.searchIncomplete ? { searchIncomplete: true } : {}),
        };
        const success = ok(value);
        const result = isAgentExternalSessionsResultWithinByteBudget(
          success,
          request.maxSerializedBytes,
        )
          ? success
          : createAgentExternalSessionsProducerOverflowFailure(
            'OpenCode candidate result byte budget cannot fit the page envelope.',
          );
        return bounded(
          request,
          result,
          'OpenCode candidate result byte budget cannot fit the page envelope.',
        );
      } catch (error) {
        return operationFailure(request, error, 'OpenCode external-session listing failed.');
      }
    },

    async resolveLinkIdentity(request) {
      const stopped = invocationFailure(request);
      if (stopped) return stopped;
      const env = readEnv();
      const validation = validateSource({
        source: request.source,
        env,
        baseUrlAuthority: 'canonical',
      });
      if (!validation.ok) return validation;
      const runtimeDescriptor = readRuntimeDescriptor(request.linkData);
      const recorded = asRecord(asRecord(runtimeDescriptor)?.nativeExternalTranscriptSource);
      const useRecordedSource = recorded?.remoteSessionId === request.remoteSessionId;
      if (useRecordedSource) {
        try {
          const client = await historyClient(validation.value.source, request);
          try {
            const native = asRecord(await client.sessionGet({ sessionId: request.remoteSessionId, signal: request.signal }));
            if (native?.id !== request.remoteSessionId || native.directory !== validation.value.source.directory) {
              return failed('source_invalid', 'OpenCode returned a different native Session identity.');
            }
          } finally {
            await client.dispose().catch(() => undefined);
          }
        } catch (error) {
          if (error instanceof OpenCodeExternalSessionNotFoundError) {
            return failed('candidate_not_found', 'The native OpenCode Session was not found.');
          }
          return operationFailure(request, error, 'OpenCode database session metadata is unavailable.');
        }
      }
      const canonical = await canonicalizeMissingOpenCodeDirectory({
        resolved: resolveOpenCodeExternalSessionIdentity({
          providerSessionId: request.remoteSessionId,
          source: withAdmittedBaseUrl(validation.value.source, request.source),
          runtimeDescriptor: useRecordedSource ? undefined : runtimeDescriptor,
        }),
        invocation: request,
        env,
      });
      if (!canonical.ok) return canonical;
      const result = mapResolvedIdentity({
        resolved: canonical.value,
        fallbackLinkData: request.linkData,
      });
      return bounded(
        request,
        result,
        'OpenCode linked identity exceeds the host byte bound.',
      );
    },

    async resolveLinkedIdentity(request) {
      const stopped = invocationFailure(request);
      if (stopped) return stopped;
      const env = readEnv();
      const validation = validateSource({
        source: request.source,
        env,
        baseUrlAuthority: 'canonical',
      });
      if (!validation.ok) return validation;
      const canonical = await canonicalizeMissingOpenCodeDirectory({
        resolved: resolveOpenCodeLinkedExternalSessionIdentity({
          providerSessionId: request.remoteSessionId,
          source: withAdmittedBaseUrl(validation.value.source, request.source),
          metadata: request.linkData,
          runtimeDescriptor: readRuntimeDescriptor(request.linkData),
        }),
        invocation: request,
        env,
      });
      if (!canonical.ok) return canonical;
      const result = mapResolvedIdentity({
        resolved: canonical.value,
        fallbackLinkData: request.linkData,
      });
      return bounded(
        request,
        result,
        'OpenCode linked identity exceeds the host byte bound.',
      );
    },

    async pageTranscript(request) {
      const stopped = invocationFailure(request);
      if (stopped) return stopped;
      const badLimit = invalidLimit(request.maxItems, 'transcript');
      if (badLimit) return badLimit;
      if (request.direction !== 'older') {
        return failed(
          'unsupported',
          'OpenCode external-session newer transcript paging is unsupported.',
        );
      }
      const env = readEnv();
      const validation = validateSource({ source: request.source, env });
      if (!validation.ok) return validation;
      try {
        const page = await pageOpenCodeTranscript({
          source: validation.value.source,
          dialect: await resolveRequestDialect(validation.value.source, request),
          providerSessionId: request.remoteSessionId,
          direction: request.direction,
          cursor: request.cursor,
          maxBytes: request.maxSerializedBytes,
          maxItems: request.maxItems,
          signal: request.signal,
          env,
          managedEndpointRead: request.managedEndpointRead,
        });
        const after = invocationFailure(request);
        if (after) return after;
        return bounded(
          request,
          mapTranscriptPage(page),
          'OpenCode transcript result byte budget cannot fit the page envelope.',
        );
      } catch (error) {
        if (error instanceof OpenCodeExternalSessionNotFoundError) {
          return invocationFailure(request) ?? failed('candidate_not_found', 'The native OpenCode Session was not found.');
        }
        return operationFailure(request, error, 'OpenCode external-session transcript operation failed.');
      }
    },

    async readAfterTranscript(request) {
      const stopped = invocationFailure(request);
      if (stopped) return stopped;
      const badLimit = invalidLimit(request.maxItems, 'transcript');
      if (badLimit) return badLimit;
      const env = readEnv();
      const validation = validateSource({ source: request.source, env });
      if (!validation.ok) return validation;
      try {
        const page = await readAfterOpenCodeTranscript({
          source: validation.value.source,
          dialect: await resolveRequestDialect(validation.value.source, request),
          providerSessionId: request.remoteSessionId,
          cursor: request.cursor,
          maxBytes: request.maxSerializedBytes,
          maxItems: request.maxItems,
          signal: request.signal,
          env,
          managedEndpointRead: request.managedEndpointRead,
        });
        const after = invocationFailure(request);
        if (after) return after;
        return bounded(
          request,
          mapReadAfterOutcome(page),
          'OpenCode transcript result byte budget cannot fit the page envelope.',
        );
      } catch (error) {
        const after = invocationFailure(request);
        return after ?? ok({
          outcome: error instanceof OpenCodeExternalSessionNotFoundError ? 'source_unavailable' : 'read_failed',
        });
      }
    },
  });
}

export const openCodeExternalSessionsContribution: AgentExternalSessionsContribution = createOpenCodeExternalSessionsContribution();
