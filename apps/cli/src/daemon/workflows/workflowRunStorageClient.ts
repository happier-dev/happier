import { Readable } from 'node:stream';
import { iterateBinaryUploadFrameV1 } from '@happier-dev/transfers';
import axios from '@/api/client/credentialAxios';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { bindWorkflowRunFilmHttpPathV1, supportsWorkflowRunFilmV1, supportsScopedWorkflowOriginReportV1, supportsWorkflowRunOnStopV1, WORKFLOW_RUN_FILM_CAPABILITY_HTTP_PATH, WORKFLOW_RUN_FILM_CONTENT_TYPE_V1, WorkflowRunFilmUploadV1Schema,
  type WorkflowRunFilmUploadV1, WorkflowRunReportUploadV1Schema, WorkflowRunReportOutcomeV1Reader, type WorkflowRunReportOutcomeV1,
  type WorkflowRunReportUploadV1, isWorkflowRunExecutorStorageOperationV1, PRESSED_WORKFLOW_RUN_HEADER_V1, WORKFLOW_RUN_ON_STOP_HTTP_PROJECTION_V1, WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WorkflowRunHomeOriginResponseV1Schema, type WorkflowRunHomeOriginCancelV1, type WorkflowRunHomeOriginInputV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { WorkflowRunStorageOperation } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
export type { WorkflowRunStorageOperation } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { readWorkflowRunChangeHintV1 } from '@happier-dev/protocol/changes';
import { resolveWorkflowRunFollowEventV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';
import { projectActionFailureCauseV1, readActionErrorCodeV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import { classifyDaemonServerWorkError } from '@/daemon/serverWork/classifyDaemonServerWorkError';
import type { notifyDaemonSessionActivityChanged } from '@/daemon/controlClient';
import type { logger } from '@/ui/logger';

import { readRestrictedMachineCredentialScope } from '@/auth/restrictedMachineCredentialScope';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { captureServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { exchangeAfterHomeReconnect, type HomeReadConnection } from '@/api/client/retryHomeOperation';
import { observeAccountChanges } from '@/api/observeAccountChanges';
import {
  createDefaultPluginInstallationPublisherHeader,
  type CreatePluginInstallationPublisherHeader,
} from '@/plugins/installations/publisherProof';

export { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

/** An exact read can wait without repeating the Action that owns it. */
export function readWorkflowRunStorageAfterReconnect<T>(home: HomeReadConnection | undefined,
  signal: AbortSignal | undefined, operation: Readonly<{ operation: string }>, send: () => Promise<T>): Promise<T> {
  switch (operation.operation) {
    case 'get':
    case 'invocations.get':
    case 'invocations.list':
    case 'invocations.current':
    case 'run-key.census':
      return exchangeAfterHomeReconnect(home, signal, send);
    default:
      return send();
  }
}

export function createWorkflowHomeOriginInput(storage: Pick<ReturnType<typeof createWorkflowRunStorageClient>, 'execute'>) {
  return async (runId: string, request: Readonly<{ input?: WorkflowRunHomeOriginInputV1; cancel?: WorkflowRunHomeOriginCancelV1 }>,
    signal?: AbortSignal) =>
    WorkflowRunHomeOriginResponseV1Schema.parse(await storage.execute({ operation: 'origin-input.home', runId, ...request },
      signal ? { signal } : {}));
}

/** Keep the first storage boundary's safe cause when the coordinator parks a Run. */
export function readWorkflowRunStorageFailure(error: unknown): Readonly<{ failureCause: ActionFailureCauseV1; message: string }> | null {
  if (typeof error !== 'object' || error === null || !('workflowStorageOperation' in error)
    || classifyDaemonServerWorkError(error).kind !== 'server_error') return null;
  const metadata = error.workflowStorageOperation;
  const operation = typeof metadata === 'object' && metadata !== null && 'operation' in metadata
    && typeof metadata.operation === 'string' ? metadata.operation : null;
  const transportCause = projectActionFailureCauseV1(error,
    operation === null ? 'workflow.storage' : `workflow.storage.${operation.replaceAll('-', '_')}`);
  const failureCause: ActionFailureCauseV1 = { phase: transportCause.phase, errorClass: transportCause.errorClass,
    errorCode: readActionErrorCodeV1({ code: readAxiosResponseErrorCode(error) }) ?? transportCause.errorCode,
    httpStatus: transportCause.httpStatus };
  return { failureCause,
    message: `Workflow storage is temporarily unavailable (${failureCause.errorCode ?? 'storage_unavailable'}). Previously saved work is preserved; review the run before continuing.` };
}

function isInvalidParamsHttp400(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('response' in error)) return false;
  const response = (error as { response?: { status?: unknown; data?: unknown } }).response;
  if (!response || response.status !== 400) return false;
  const data = response.data;
  return typeof data === 'object' && data !== null && !Array.isArray(data)
    && (data as Record<string, unknown>).error === 'invalid-params';
}

type SharedProgressWatcher = {
  entityId: string;
  onChange: () => void;
  onError: (error: unknown) => void;
  lastSeenCursor: number | undefined;
};

type SharedProgressObserverEntry = {
  watchers: Set<SharedProgressWatcher>;
  watchersByEntityId: Map<string, Set<SharedProgressWatcher>>;
  disposeUpstream: () => Promise<void> | void;
};

const REJOINABLE_STORAGE_OPERATIONS: ReadonlySet<string> = new Set([
  'admit',
  'accepted-snapshot.resolve',
  'initialize',
  'observation.reserve',
  'usage.settle',
  'invocations.admit',
  'invocations.recover',
]);

const VALID_WORKFLOW_RUN_CUSTODY_STATES: ReadonlySet<unknown> = new Set(['pending', 'settled']);

let followNotifierPromise: Promise<Readonly<{
  notifyDaemonSessionActivityChanged: typeof notifyDaemonSessionActivityChanged;
  logger: typeof logger;
}>> | null = null;

function loadFollowNotifier() {
  followNotifierPromise ??= Promise.all([
    import('@/daemon/controlClient'),
    import('@/ui/logger'),
  ]).then(([controlClient, loggerModule]) => ({
    notifyDaemonSessionActivityChanged: controlClient.notifyDaemonSessionActivityChanged,
    logger: loggerModule.logger,
  }));
  return followNotifierPromise;
}

const sharedProgressObservers = new Map<string, SharedProgressObserverEntry>();

function acquireSharedProgressRunObserver(params: Readonly<{
  token: string;
  serverUrl: string;
  entityId: string;
  onChange: () => void;
  onError: (error: unknown) => void;
}>): { dispose: () => Promise<void> } {
  const key = `${params.serverUrl}\u0000${params.token}`;
  let entry = sharedProgressObservers.get(key);
  if (!entry) {
    const watchers = new Set<SharedProgressWatcher>();
    const watchersByEntityId = new Map<string, Set<SharedProgressWatcher>>();
    const upstream = observeAccountChanges(
      { token: params.token, serverUrl: params.serverUrl, accountChangeRows: ['account'] },
      {
        onError: (error) => {
          for (const watcher of [...watchers]) watcher.onError(error);
        },
        onChange: (change) => {
          if (!change) {
            for (const watcher of [...watchers]) {
              watcher.lastSeenCursor = undefined;
              watcher.onChange();
            }
            return;
          }
          if (change.t === 'account-change' && change.rows) {
            const { page } = change.rows;
            if (page.full) {
              for (const watcher of [...watchers]) {
                watcher.lastSeenCursor = undefined;
                watcher.onChange();
              }
              return;
            }
            const accountRowsByEntityId = new Map<string, (typeof page.changes)[number]>();
            for (const row of page.changes) {
              if (row.kind === 'account') accountRowsByEntityId.set(row.entityId, row);
            }
            for (const watcher of [...watchers]) {
              const row = accountRowsByEntityId.get(watcher.entityId);
              if (!row) {
                watcher.lastSeenCursor = page.nextCursor;
                continue;
              }
              const hint = readWorkflowRunChangeHintV1(row.hint);
              if (hint !== null && hint.summary === null && hint.attentionChanged === false
                && (hint.previousCursor === null
                  || (watcher.lastSeenCursor !== undefined && hint.previousCursor <= watcher.lastSeenCursor))) {
                watcher.lastSeenCursor = page.nextCursor;
                continue;
              }
              watcher.lastSeenCursor = page.nextCursor;
              watcher.onChange();
            }
            return;
          }
          if (change.t === 'account-change' && Array.isArray(change.entityIds) && change.entityIds.length > 0) {
            const notified = new Set<SharedProgressWatcher>();
            for (const changedId of change.entityIds) {
              const matched = watchersByEntityId.get(changedId);
              if (!matched) continue;
              for (const watcher of matched) notified.add(watcher);
            }
            for (const watcher of notified) {
              watcher.lastSeenCursor = undefined;
              watcher.onChange();
            }
            return;
          }
          for (const watcher of [...watchers]) {
            watcher.lastSeenCursor = undefined;
            watcher.onChange();
          }
        },
      },
    );
    entry = { watchers, watchersByEntityId, disposeUpstream: () => upstream.dispose() };
    sharedProgressObservers.set(key, entry);
  }
  const watcher: SharedProgressWatcher = {
    entityId: params.entityId,
    onChange: params.onChange,
    onError: params.onError,
    lastSeenCursor: undefined,
  };
  entry.watchers.add(watcher);
  let byEntity = entry.watchersByEntityId.get(params.entityId);
  if (!byEntity) {
    byEntity = new Set();
    entry.watchersByEntityId.set(params.entityId, byEntity);
  }
  byEntity.add(watcher);
  let disposed = false;
  return {
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      entry.watchers.delete(watcher);
      const group = entry.watchersByEntityId.get(params.entityId);
      if (group) {
        group.delete(watcher);
        if (group.size === 0) entry.watchersByEntityId.delete(params.entityId);
      }
      if (entry.watchers.size === 0 && sharedProgressObservers.get(key) === entry) {
        sharedProgressObservers.delete(key);
        await entry.disposeUpstream();
      }
    },
  };
}

/** Thin transport to the server's opaque workflow Run storage owner. */
export function createWorkflowRunStorageClient(params: Readonly<{
  token: string;
  machineId?: string;
  pressedRunId?: string;
  serverHttpBaseUrl?: string;
  homeReadConnection?: HomeReadConnection;
  createPublisherHeader?: CreatePluginInstallationPublisherHeader;
  resolveAuthorizationHeaders?: (request: Readonly<{ method: 'POST'; path: string; body: unknown }>) => Readonly<Record<string, string>> | null | Promise<Readonly<Record<string, string>> | null>;
}>) {
  const readDefaultBaseUrl = captureServerHttpBaseUrl();
  const readBaseUrl = () => params.serverHttpBaseUrl ?? readDefaultBaseUrl();
  const createPublisherHeader = params.createPublisherHeader ?? createDefaultPluginInstallationPublisherHeader;
  // A sign-in that belongs to one computer proves that computer on its reads too.
  const restrictedMachineId = readRestrictedMachineCredentialScope(params.token)?.machineId;
  const readStorageCapabilities = async (baseUrl: string, signal?: AbortSignal): Promise<unknown> => {
    try {
      const capability = await axios.get<unknown>(
        `${baseUrl}${WORKFLOW_RUN_FILM_CAPABILITY_HTTP_PATH}`, { timeout: 0, ...(signal ? { signal } : {}) });
      return capability.data;
    } catch {
      return undefined;
    }
  };
  const supportsTestFilms = async (signal?: AbortSignal): Promise<boolean> =>
    supportsWorkflowRunFilmV1(await readStorageCapabilities(readBaseUrl(), signal));
  type FileTarget = Readonly<{ runId: string; invocationId: string }>;
  const publisherMachineId = params.machineId ?? restrictedMachineId;
  const writeInvocationFile = async (target: FileTarget, body: WorkflowRunFilmUploadV1 | WorkflowRunReportUploadV1,
    bytes?: Uint8Array, signal?: AbortSignal): Promise<unknown> => {
    const path = bindWorkflowRunFilmHttpPathV1(target.runId, target.invocationId);
    const [publisherHeader, authorizationHeaders] = await Promise.all([
      createPublisherHeader({ method: 'POST', path, body }),
      params.resolveAuthorizationHeaders
        ? params.resolveAuthorizationHeaders({ method: 'POST', path, body })
        : { Authorization: `Bearer ${params.token}` },
    ]);
    if (!publisherHeader || !authorizationHeaders) throw Object.assign(new Error('storage_unavailable'), { code: 'storage_unavailable' });
    const frame = Readable.from(iterateBinaryUploadFrameV1(body, bytes ? [{ bytes, storedSizeBytes: bytes.byteLength }] : []));
    const response = await axios.post<unknown>(`${readBaseUrl()}${path}`, frame, {
      timeout: 0, ...(signal ? { signal } : {}),
      headers: {
        ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
        ...authorizationHeaders,
        'Content-Type': WORKFLOW_RUN_FILM_CONTENT_TYPE_V1,
        ...(params.pressedRunId === target.runId ? { [PRESSED_WORKFLOW_RUN_HEADER_V1]: target.runId } : {}),
        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherHeader,
      },
    });
    return response.data;
  };
  const client = {
    supportsTestFilms,
    async writeFilm(
      target: Readonly<{ runId: string; invocationId: string }>,
      receipt: Omit<WorkflowRunFilmUploadV1, 'publisherMachineId'>,
      bytes?: Uint8Array,
      signal?: AbortSignal,
    ): Promise<'saved' | 'unsupported' | 'quota_exceeded' | 'storage_unavailable'> {
      if (!publisherMachineId) return 'storage_unavailable';
      try {
        if (!await supportsTestFilms(signal)) return 'unsupported';
        const body = WorkflowRunFilmUploadV1Schema.parse({ ...receipt, publisherMachineId });
        const response = await writeInvocationFile(target, body, bytes, signal);
        return typeof response === 'object' && response !== null && 'saved' in response && response.saved === true ? 'saved' : 'storage_unavailable';
      } catch (error) {
        if (readAxiosResponseErrorCode(error) === 'quota_exceeded') return 'quota_exceeded';
        if (typeof error === 'object' && error !== null && 'response' in error
          && (error.response as { status?: number } | undefined)?.status === 404) return 'unsupported';
        return 'storage_unavailable';
      }
    },
    async writeReport(target: FileTarget, parentAttempt: number, bytes: Uint8Array, signal?: AbortSignal):
      Promise<WorkflowRunReportOutcomeV1> {
      try {
        const body = WorkflowRunReportUploadV1Schema.parse({
          purpose: 'invocation_report', publisherMachineId, parentAttempt, storedSizeBytes: bytes.byteLength,
        });
        return WorkflowRunReportOutcomeV1Reader.parse(await writeInvocationFile(target, body, bytes, signal));
      } catch (error) {
        signal?.throwIfAborted();
        const code = readAxiosResponseErrorCode(error) ?? readActionErrorCodeV1(error) ?? 'storage_unavailable';
        throw Object.assign(new Error(code, { cause: error }), { code });
      }
    },
    observeChanges: (
      runId: string,
      onChange: () => void,
      onError: (error: unknown) => void,
      options?: Readonly<{ suppressProgressOnly?: boolean }>,
    ) => {
      const entityId = `workflow-run:${runId}`;
      if (!options?.suppressProgressOnly) {
        return observeAccountChanges({ token: params.token, serverUrl: readBaseUrl(), entityId }, { onChange, onError });
      }
      return acquireSharedProgressRunObserver({
        token: params.token,
        serverUrl: readBaseUrl(),
        entityId,
        onChange,
        onError,
      });
    },
    execute: async (operation: WorkflowRunStorageOperation, options: Readonly<{ signal?: AbortSignal; publisherMachineId?: string; onTransportIssued?: () => void }> = {}): Promise<unknown> => {
      const baseUrl = readBaseUrl();
      const startedAtMs = Date.now();
      try {
        const sendOperation = async (currentOperation: WorkflowRunStorageOperation) => {
          const executorOperation = isWorkflowRunExecutorStorageOperationV1(currentOperation.operation);
          const pressedRun = params.pressedRunId !== undefined && params.pressedRunId === currentOperation.runId;
          const publisherMachineId = options.publisherMachineId ?? (executorOperation || pressedRun ? params.machineId : undefined) ?? restrictedMachineId;
          if ((executorOperation || pressedRun) && !publisherMachineId) {
            throw Object.assign(new Error('target_unavailable'), { code: 'target_unavailable' });
          }
          const body = { ...currentOperation, ...(publisherMachineId ? { publisherMachineId } : {}) };
          const [publisherHeader, authorizationHeaders] = await Promise.all([
            publisherMachineId
              ? createPublisherHeader({ method: 'POST', path: WORKFLOW_RUN_STORAGE_HTTP_PATH, body })
              : null,
            params.resolveAuthorizationHeaders
              ? params.resolveAuthorizationHeaders({ method: 'POST', path: WORKFLOW_RUN_STORAGE_HTTP_PATH, body })
              : { Authorization: `Bearer ${params.token}` },
          ]);
          if (!authorizationHeaders) throw Object.assign(new Error('not_authenticated'), { code: 'not_authenticated' });
          const request = () => {
            options.onTransportIssued?.();
            return axios.post<unknown>(`${baseUrl}${WORKFLOW_RUN_STORAGE_HTTP_PATH}`, body, {
              headers: {
                ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
                ...authorizationHeaders,
                'Content-Type': 'application/json',
                ...(currentOperation.operation === 'cancel' ? { Accept: WORKFLOW_RUN_ON_STOP_HTTP_PROJECTION_V1 } : {}),
                ...(pressedRun ? { [PRESSED_WORKFLOW_RUN_HEADER_V1]: params.pressedRunId } : {}),
                ...(publisherHeader ? { [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: publisherHeader } : {}),
              },
              // The containing Action, worker or recovery lifetime owns cancellation;
              // storage does not impose a shorter competing deadline.
              timeout: 0,
              ...(options.signal ? { signal: options.signal } : {}),
            });
          };
          return await request().catch(async (error: unknown) => {
            const ambiguous = typeof error !== 'object' || error === null
              || (!(error as { response?: unknown }).response && (error as { code?: unknown }).code !== 'ERR_CANCELED');
            if (!REJOINABLE_STORAGE_OPERATIONS.has(currentOperation.operation) || !ambiguous) throw error;
            // Direct Run admission, Automation accepted-snapshot attachment,
            // initialization, Usage observation settlement, and caller-bound row
            // admission/recovery have an exact lost-response rejoin contract. Reuse caller ids and sealed bytes
            // verbatim; never resolve a mutable source again here.
            return await request();
          });
        };
        let wireOperation = operation;
        // An older Home refuses an address, so no test starts there without a way back. Clearing one is safe to leave out.
        if (operation.operation === 'invocations.fact' && operation.onStop === null
          && !supportsWorkflowRunOnStopV1(await readStorageCapabilities(baseUrl, options.signal))) {
          const { onStop: _onStop, ...legacy } = operation;
          wireOperation = legacy;
        }
        if (operation.operation === 'transition' && operation.scopedOriginReport !== undefined) {
          const capability = await readStorageCapabilities(baseUrl, options.signal);
          if (capability !== undefined && !supportsScopedWorkflowOriginReportV1(capability)) {
            const { scopedOriginReport: _scopedOriginReport, ...legacy } = operation;
            wireOperation = legacy;
          }
        }
        const response = await readWorkflowRunStorageAfterReconnect(params.homeReadConnection, options.signal, operation,
          () => sendOperation(wireOperation)).catch(async (error: unknown) => {
          if (operation.operation !== 'get' || operation.includeUsage === undefined || !isInvalidParamsHttp400(error)) throw error;
          // An older Home rejects the additive usage-summary flag on exact reads; retry without it.
          const { includeUsage: _includeUsage, ...legacy } = operation;
          return await readWorkflowRunStorageAfterReconnect(params.homeReadConnection, options.signal, legacy,
            () => sendOperation(legacy));
        });
        const follow = (() => {
          const data = response.data !== null && typeof response.data === 'object' && !Array.isArray(response.data)
            ? response.data as Record<string, unknown> : null;
          if (!data) return;
          if (operation.operation === 'transition') {
            const id = typeof data.id === 'string' && data.id.length > 0 ? data.id : null;
            const revision = typeof data.revision === 'number' && Number.isInteger(data.revision) && data.revision > 0 ? data.revision : 0;
            const custody = data.workflowCustodyState;
            const state = typeof data.state === 'string' ? data.state as WorkflowRunSummaryV1['state'] : null;
            const attentionRequired = typeof data.attentionRequired === 'boolean' ? data.attentionRequired : null;
            const origin = data.origin !== null && typeof data.origin === 'object' && !Array.isArray(data.origin)
              ? data.origin as Record<string, unknown> : null;
            const originSessionId = origin && (typeof origin.originSessionId === 'string' || origin.originSessionId === null)
              ? origin.originSessionId : null;
            if (id && revision > 0 && VALID_WORKFLOW_RUN_CUSTODY_STATES.has(custody)
              && state !== null && attentionRequired !== null && origin !== null) {
              return { runId: id, revision, originSessionId, event: resolveWorkflowRunFollowEventV1({ state, attentionRequired }) };
            }
          }
          if (operation.operation === 'invocations.fact' && operation.frontier !== undefined) {
            const runId = typeof data.runId === 'string' && data.runId.length > 0 ? data.runId : null;
            const parentRevision = typeof data.parentRevision === 'number' && Number.isInteger(data.parentRevision) && data.parentRevision > 0
              ? data.parentRevision : 0;
            const committed = data.frontierCommitted !== null && typeof data.frontierCommitted === 'object' && !Array.isArray(data.frontierCommitted)
              ? data.frontierCommitted as Record<string, unknown> : null;
            const originSessionId = committed && (typeof committed.originSessionId === 'string' || committed.originSessionId === null)
              ? committed.originSessionId : undefined;
            const attentionRequired = committed && typeof committed.attentionRequired === 'boolean'
              ? committed.attentionRequired : null;
            if (runId && parentRevision > 0 && originSessionId !== undefined && attentionRequired !== null) {
              return { runId, revision: parentRevision, originSessionId,
                event: resolveWorkflowRunFollowEventV1({ state: 'running', attentionRequired }) };
            }
          }
          return undefined;
        })();
        if (follow?.event) {
          const { notifyDaemonSessionActivityChanged: notifyActivity, logger: daemonLogger } = await loadFollowNotifier();
          void notifyActivity(follow.originSessionId, {
            original: { source: { kind: 'workflow_run', runId: follow.runId }, revision: follow.revision },
            event: follow.event,
          }).catch(error => daemonLogger.debug('[workflowRunStorage] Follow occurrence remains in Run custody', error));
        }
        return response.data;
      } catch (error) {
        throw Object.assign(error instanceof Error ? error : new Error('workflow_storage_operation_failed', { cause: error }), {
          workflowStorageOperation: { operation: operation.operation, durationMs: Date.now() - startedAtMs },
        });
      }
    },
  };
  return client;
}

export type WorkflowRunStorageClient = ReturnType<typeof createWorkflowRunStorageClient>;
