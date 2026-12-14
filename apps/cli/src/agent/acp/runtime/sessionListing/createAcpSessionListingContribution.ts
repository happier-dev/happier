import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { isRecord } from '@happier-dev/plugin-sdk';

import type {
  AgentExternalSessionCandidate,
  AgentExternalSessionSource,
  AgentExternalSessionsContribution,
  AgentExternalSessionsInvocationBounds,
  AgentExternalSessionsInvocation,
  AgentExternalSessionsListCandidatesResult,
  AgentExternalSessionsResult,
} from '@happier-dev/plugin-sdk/sessions/external';
import type { ExecService } from '@happier-dev/plugin-sdk/exec';
import {
  createAgentExternalSessionsProducerOverflowFailure,
  getAgentExternalSessionsInvocationFailure,
} from '@happier-dev/plugin-sdk/sessions/external';

import type { AcpBackend } from '@/agent/acp/AcpBackend';
import { pageExternalAcpReplay, readAfterExternalAcpReplay } from '@/agent/acp/history/externalAcpReplayPage';
import { createAcpTransportHandlerFromDefinition } from '@/agent/acp/runtime/definition/transport';
import type { NormalizedPluginDeclarativeAcpRuntime } from '@/agent/acp/runtime/definition/plugin';
import {
  createPublicAcpManagedDependencies,
  createPublicAcpSystemTools,
  resolveAcpTransportLaunch,
} from '@/agent/acp/runtime/launch/acpTransportLaunch';
import { logger } from '@/ui/logger';

const unsupported = () => Object.freeze({ ok: false as const, code: 'unsupported' as const });
type AcpExternalHistory = NonNullable<AgentExternalSessionsContribution['acpHistory']>;

/**
 * Owns the one ACP connection a listing call creates, so the process/socket is
 * released exactly once no matter which of success, provider error, deadline,
 * cancellation or contribution retirement ends the call — including when the
 * boundary fires while the launch is still resolving.
 */
function createOwnedAcpConnection() {
  let disposed = false;
  let backend: AcpBackend | null = null;
  const releases: Array<() => void | Promise<void>> = [];
  const release = async (cleanup: () => void | Promise<void>): Promise<void> => {
    try { await cleanup(); } catch { logger.debug('[ACP] Finite history connection cleanup failed'); }
  };
  return Object.freeze({
    adoptRelease(next: (() => void | Promise<void>) | undefined): void {
      if (!next) return;
      if (disposed) {
        void release(next);
        return;
      }
      releases.push(next);
    },
    adoptBackend(next: AcpBackend): AcpBackend {
      if (disposed) {
        void release(() => next.dispose({ preserveProviderSession: true }));
        return next;
      }
      backend = next;
      return next;
    },
    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;
      const ownedBackend = backend;
      backend = null;
      if (ownedBackend) await release(() => ownedBackend.dispose({ preserveProviderSession: true }));
      for (const cleanup of releases.reverse()) await release(cleanup);
    },
  });
}

/**
 * Settles as soon as the host's cancellation signal or absolute deadline ends
 * the invocation, so a peer that accepts a request and never answers
 * cannot hold the connection open past its bounds.
 */
function watchInvocationBoundary(
  bounds: AgentExternalSessionsInvocationBounds,
): Readonly<{ expired: Promise<never>; dispose(): void }> {
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const expired = new Promise<never>((_, reject) => {
    const fail = (detail: string) => reject(new Error(detail));
    if (bounds.signal.aborted) {
      fail('ACP external-session request was cancelled');
      return;
    }
    onAbort = () => fail('ACP external-session request was cancelled');
    bounds.signal.addEventListener('abort', onAbort, { once: true });
    if (bounds.deadlineAtMs !== undefined) {
      timer = setTimeout(
        () => fail('ACP external-session request exceeded its deadline'),
        Math.max(0, bounds.deadlineAtMs - Date.now()),
      );
    }
  });
  // The boundary rejection is a race participant; the losing branch must not
  // surface as an unhandled rejection.
  expired.catch(() => undefined);
  return Object.freeze({
    expired,
    dispose() {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) bounds.signal.removeEventListener('abort', onAbort);
    },
  });
}

function readCandidateTitle(title: string | null | undefined): Readonly<{ title: string }> | undefined {
  return title ? Object.freeze({ title }) : undefined;
}

/**
 * The host-synthesized owner of a resume-only ACP source: the External Sessions
 * contribution it supplies to the plugin seam, plus the Agent session-lifecycle
 * controls that deliberately stay outside that seam. A plugin's External
 * Sessions contribution owns discovery and transcripts only, so destructive
 * control over an Agent's own session records is offered here — by the host —
 * or not at all.
 */
/**
 * The request-local capability cell one listing request writes. It exists only
 * for the duration of {@link AcpSessionListingOwner.runListingRequest}, so a
 * capability can never outlive, or be read by, a different request.
 */
type ListingCapabilityScope = {
  observed: boolean;
  deleteSupported: boolean;
};

export type AcpSessionListingOwner = Readonly<{
  contribution: AgentExternalSessionsContribution;
  /**
   * Runs one candidate-listing request and reports the ACP `session/delete`
   * support negotiated by the connection(s) that actually served it. Fail-closed
   * by construction: a request whose page came from anywhere other than a live
   * ACP listing — an indexed continuation, a failed listing, no listing at all —
   * observes nothing and reports `false`, and when a request lists more than
   * once every serving handshake must have negotiated it. The delete call
   * re-checks negotiation on its own connection anyway.
   */
  runListingRequest<T>(run: () => Promise<T>): Promise<Readonly<{
    value: T;
    negotiatedDeleteSupport: boolean;
  }>>;
  deleteCandidate(request: Readonly<{
    source: AgentExternalSessionSource;
    remoteSessionId: string;
    exec: ExecService;
  }> & AgentExternalSessionsInvocationBounds): Promise<AgentExternalSessionsResult<void>>;
}>;

/** Maps standard ACP session/list results only into resume-in-Happier candidates. */
export function createAcpSessionListingOwner(params: Readonly<{
  pluginId: string;
  agentId: string;
  runtime: NormalizedPluginDeclarativeAcpRuntime;
  sourceKinds: ReadonlySet<string>;
  history?: Omit<AcpExternalHistory, 'sourceKind' | 'transport'>;
}>): AcpSessionListingOwner {
  const listingCapabilityScope = new AsyncLocalStorage<ListingCapabilityScope>();
  const openListingConnection = async (
    request: Readonly<{ exec: ExecService; signal: AbortSignal }>,
    owned: ReturnType<typeof createOwnedAcpConnection>,
  ): Promise<AcpBackend> => {
    const transport = params.runtime.transport;
    const configKey = params.history?.emptyConfigDirectoryEnvKey;
    let launchEnvironment: { values: Record<string, string>; unset: readonly string[] } | undefined;
    if (configKey) {
      const directory = await mkdtemp(join(tmpdir(), 'happier-acp-history-'));
      owned.adoptRelease(() => rm(directory, { recursive: true, force: true }));
      launchEnvironment = { values: { [configKey]: directory }, unset: [] };
    }
    const launch = await resolveAcpTransportLaunch({
      transport,
      pluginId: params.pluginId,
      purpose: `agent-acp-session-list:${params.agentId}`,
      // `cwd` is deliberately absent: a listing request carries no workspace, so
      // executable resolution runs without a hint rather than borrowing the
      // daemon's own directory.
      systemTools: createPublicAcpSystemTools(request.exec, params.pluginId),
      managedDependencies: createPublicAcpManagedDependencies(request.exec, params.pluginId),
      launchEnvironment,
      signal: request.signal,
    });
    if (launch.kind === 'stdio') owned.adoptRelease(launch.release);
    const timeouts = launch.timeouts;
    const { createAcpBackend } = await import('@/agent/acp/createAcpBackend');
    return owned.adoptBackend(createAcpBackend({
      agentName: params.agentId,
      // This is the child process working directory. Detached history uses the
      // workspace returned by the peer for the selected Session.
      cwd: process.cwd(),
      fsEnabled: false,
      ...(params.history ? { disableRawIoCapture: true } : {}),
      ...(launch.kind === 'stdio'
        ? {
            command: launch.command,
            args: [...launch.args],
            env: { ...launch.env },
            unsetEnv: launch.unsetEnv,
          }
        : {
            networkTransport: launch.kind === 'webSocket'
              ? {
                  kind: 'webSocket' as const,
                  url: launch.url,
                  ...(launch.headers ? { headers: launch.headers } : {}),
                }
              : { kind: 'tcp' as const, host: launch.host, port: launch.port },
          }),
      transportHandler: createAcpTransportHandlerFromDefinition({
        backendId: params.agentId,
        timeouts: {
          ...(timeouts.initializeMs ? { initMs: timeouts.initializeMs } : {}),
          ...(timeouts.idleMs ? { idleMs: timeouts.idleMs } : {}),
          ...(params.runtime.definition?.timeouts ?? {}),
        },
        ...(params.runtime.definition?.stderrRules
          ? { stderrRules: params.runtime.definition.stderrRules }
          : {}),
      }),
    }));
  };

  const listPage = (backend: AcpBackend, cursor?: string) => backend.listSessions({
    cwd: null,
    cursor,
    metadata: params.history?.requestMetadata,
  });
  type NativeListingRow = Awaited<ReturnType<typeof listPage>>['sessions'][number];
  const belongsToSource = (row: NativeListingRow): boolean => !params.history
    || params.history.acceptsListedSession(isRecord(row._meta) ? row._meta : null);

  async function runConnection<T>(
    request: Readonly<{ exec: ExecService }> & AgentExternalSessionsInvocationBounds,
    operation: (backend: AcpBackend) => Promise<AgentExternalSessionsResult<T>>,
  ): Promise<AgentExternalSessionsResult<T>> {
    const inadmissible = getAgentExternalSessionsInvocationFailure(request);
    if (inadmissible) return inadmissible;
    const owned = createOwnedAcpConnection();
    const boundary = watchInvocationBoundary(request);
    try {
      const work = openListingConnection(request, owned).then(operation);
      return await Promise.race([work, boundary.expired]);
    } catch (error) {
      return getAgentExternalSessionsInvocationFailure(request) ?? {
        ok: false, code: 'agent_error',
        // Legacy resume inventory already exposes its transport error. A history
        // peer's refusal may contain private native Session details.
        ...(params.history ? {} : { message: error instanceof Error ? error.message : String(error) }),
      };
    } finally {
      boundary.dispose();
      await owned.dispose();
    }
  }

  async function withSelectedSession<T>(
    request: AgentExternalSessionsInvocation & Readonly<{ source: AgentExternalSessionSource; remoteSessionId: string }>,
    operation: (backend: AcpBackend, selected: NativeListingRow) => Promise<AgentExternalSessionsResult<T>>,
  ): Promise<AgentExternalSessionsResult<T>> {
    if (!params.history) return unsupported();
    if (!params.sourceKinds.has(request.source.kind)) return { ok: false, code: 'source_invalid' };
    return runConnection(request, async (backend) => {
      let cursor: string | undefined;
      do {
        request.signal.throwIfAborted();
        const page = await listPage(backend, cursor);
        const selected = page.sessions.find(row => row.sessionId === request.remoteSessionId && belongsToSource(row));
        if (selected) return operation(backend, selected);
        if (page.nextCursor === cursor) break;
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined);
      return { ok: false, code: 'candidate_not_found' };
    });
  }

  const resolveHistoryLink: AgentExternalSessionsContribution['resolveLinkIdentity'] = (request) =>
    withSelectedSession(request, async (_backend, selected) => ({
      ok: true, value: { source: request.source, remoteSessionId: selected.sessionId, linkData: {} },
    }));

  async function withReplay<T>(
    request: Parameters<AgentExternalSessionsContribution['pageTranscript']>[0]
      | Parameters<AgentExternalSessionsContribution['readAfterTranscript']>[0],
    project: (boundary: string, replay: Awaited<ReturnType<AcpBackend['loadSessionWithReplayCapture']>>['replay']) =>
      Promise<AgentExternalSessionsResult<T>>,
  ): Promise<AgentExternalSessionsResult<T>> {
    return withSelectedSession(request, async (backend, selected) => {
      if (typeof selected.cwd !== 'string' || !isAbsolute(selected.cwd)) {
        return { ok: false, code: 'source_unreachable' };
      }
      if (!backend.getNegotiatedSessionCapabilities().loadSession) return unsupported();
      const capture = await backend.loadSessionWithReplayCapture(selected.sessionId, {
        kind: 'detached', cwd: selected.cwd, metadata: params.history?.requestMetadata,
      });
      const boundary = createHash('sha256')
        .update(JSON.stringify([params.agentId, request.source.kind, selected.sessionId]))
        .digest('base64url');
      return project(boundary, capture.replay);
    });
  }

  /**
   * Writes into the calling request's scope only. Outside one — a listing the
   * host did not open a request scope for — the fact is simply not published,
   * which is the fail-closed answer.
   */
  const publishNegotiatedDeleteSupport = (negotiated: boolean): void => {
    const scope = listingCapabilityScope.getStore();
    if (!scope) return;
    scope.deleteSupported = scope.observed
      ? scope.deleteSupported && negotiated
      : negotiated;
    scope.observed = true;
  };

  const contribution: AgentExternalSessionsContribution = {
    async resolveSource(request) {
      return params.sourceKinds.has(request.source.kind)
        ? { ok: true, value: { source: request.source } }
        : { ok: false, code: 'source_invalid' };
    },
    async listCandidates(request) {
      if (!params.sourceKinds.has(request.source.kind)) return { ok: false, code: 'source_invalid' };
      return runConnection<AgentExternalSessionsListCandidatesResult>(request, async (backend) => {
        const listed = await listPage(backend, request.cursor);
        // Only the handshake that served this page establishes delete capability.
        publishNegotiatedDeleteSupport(backend.getNegotiatedSessionCapabilities().deleteSession);
        const scopedSessions = params.history ? listed.sessions.filter(belongsToSource) : listed.sessions;

        if (scopedSessions.length > request.maxItems) {
          // Slicing an oversized page silently drops sessions the provider's own
          // continuation cursor will never return. Refuse the page instead.
          return createAgentExternalSessionsProducerOverflowFailure(
            `ACP session/list returned ${scopedSessions.length} sessions for a ${request.maxItems}-candidate page`,
          );
        }

        const searchTerm = request.searchTerm?.trim().toLocaleLowerCase();
        const candidates: AgentExternalSessionCandidate[] = scopedSessions
          .filter((session) => !searchTerm || [session.title, session.cwd, session.sessionId]
            .some((value) => value?.toLocaleLowerCase().includes(searchTerm)))
          .map((session) => {
            const parsedUpdatedAt = session.updatedAt ? Date.parse(session.updatedAt) : Number.NaN;
            return Object.freeze({
              remoteSessionId: session.sessionId,
              updatedAtMs: Number.isFinite(parsedUpdatedAt) ? parsedUpdatedAt : 0,
              ...readCandidateTitle(session.title),
              ...(params.history && session.cwd ? { cwd: session.cwd } : {}),
            });
          });
        return {
          ok: true,
          value: {
            candidates: Object.freeze(candidates),
            nextCursor: listed.nextCursor ?? null,
            ...(searchTerm ? { searchIncomplete: true } : {}),
            ...(params.history && request.searchTarget === 'content' ? { contentCoverage: 'unsupported' as const } : {}),
          },
        };
      });
    },
    resolveLinkIdentity: resolveHistoryLink,
    resolveLinkedIdentity: resolveHistoryLink,
    pageTranscript: request => withReplay(request, (boundary, replay) =>
      pageExternalAcpReplay(params.agentId, boundary, replay, request)),
    readAfterTranscript: async request => {
      const result = await withReplay(request, (boundary, replay) =>
        readAfterExternalAcpReplay(params.agentId, boundary, replay, request));
      return !result.ok && result.code === 'candidate_not_found'
        ? { ok: true, value: { outcome: 'source_unavailable' } }
        : result;
    },
  };
  return Object.freeze({
    contribution: Object.freeze(contribution),
    async runListingRequest(run) {
      const scope: ListingCapabilityScope = { observed: false, deleteSupported: false };
      const value = await listingCapabilityScope.run(scope, run);
      return Object.freeze({
        value,
        negotiatedDeleteSupport: scope.observed && scope.deleteSupported,
      });
    },
    async deleteCandidate(request) {
      if (!params.sourceKinds.has(request.source.kind)) return { ok: false, code: 'source_invalid' };
      if (params.history) return unsupported();
      return runConnection(request, async (backend) => {
        // The reused connection still has to negotiate deletion itself.
        await backend.deleteSession(request.remoteSessionId);
        return { ok: true, value: undefined };
      });
    },
  });
}

/** Route a manifest-declared ACP history source through the shared finite reader. */
export function composeAcpExternalHistorySource(
  contribution: AgentExternalSessionsContribution,
  identity: Readonly<{ pluginId: string; agentId: string }>,
): AgentExternalSessionsContribution {
  const history = contribution.acpHistory;
  if (!history) return contribution;
  const acp = createAcpSessionListingOwner({
    ...identity,
    runtime: { transport: history.transport },
    sourceKinds: new Set([history.sourceKind]),
    history,
  }).contribution;
  const select = (source: AgentExternalSessionSource) =>
    source.kind === history.sourceKind ? acp : contribution;
  return Object.freeze({
    ...contribution,
    resolveSource: request => select(request.source).resolveSource(request),
    listCandidates: request => select(request.source).listCandidates(request),
    resolveLinkIdentity: request => select(request.source).resolveLinkIdentity(request),
    resolveLinkedIdentity: request => select(request.source).resolveLinkedIdentity(request),
    pageTranscript: request => select(request.source).pageTranscript(request),
    readAfterTranscript: request => select(request.source).readAfterTranscript(request),
  } satisfies AgentExternalSessionsContribution);
}
