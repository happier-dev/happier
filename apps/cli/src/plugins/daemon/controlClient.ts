import { DAEMON_CONTROL_NOT_SENT_NO_DAEMON, daemonPost, type DaemonControlRequestOptions } from '@/daemon/controlHttp';
import {
  type PluginChangeDecision,
  type PluginChangeDecisionResult,
  type PluginChangeRequest,
  type PluginChangeRequestResult,
  type PluginChangeStatusRequest,
  type PluginChangeStatusResult,
  type PluginChangeTerminalResult,
  type PluginInstallPreviewRequest,
  type PluginInstallPreviewResult,
  type PluginPendingChangeEntry,
} from './changeContract';
import type { UserPluginChangeListResult } from './changeClient';
import type { PluginChangePendingReviewResult } from '@happier-dev/protocol/marketplace/internal';
import {
  PLUGIN_ACTION_EXECUTE_PATH,
  PLUGIN_CATALOG_READ_PATH,
  PLUGIN_CHANGE_DECISION_PATH,
  PLUGIN_CHANGE_LIST_PATH,
  PLUGIN_CHANGE_REQUEST_PATH,
  PLUGIN_CHANGE_STATUS_PATH,
  PLUGIN_DEVELOPMENT_CONTROL_PATH,
  PLUGIN_INSTALL_PREVIEW_PATH,
} from './controlRoutePaths';
import type { PluginActionExecuteRequest } from './controlRoutes';
import type {
  DaemonPluginDevelopmentControlRequest,
  DaemonPluginDevelopmentControlResult,
} from './developmentRoots';
import type { PluginActionExecutionAttempt } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import type { PluginCatalogEntry } from '@/plugins/projection/catalog/installed';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { resolveAbsolutePathFromWorkingDirectory } from '@/utils/path/expandHomeDirPath';

async function parseDaemonPluginChangeReviewResult(
  result: unknown,
): Promise<PluginChangePendingReviewResult | null | undefined> {
  if (!result || typeof result !== 'object') return undefined;
  const kind = (result as Readonly<Record<string, unknown>>).kind;
  // Non-review arms fall through to the caller's own result handling.
  if (kind !== 'reviewRequired') return undefined;
  const { PluginChangePendingReviewResultSchema } = await import('@happier-dev/protocol/marketplace/internal');
  const parsed = PluginChangePendingReviewResultSchema.safeParse(result);
  return parsed.success ? parsed.data : null;
}

export function pluginControlOptions(options: DaemonControlRequestOptions): DaemonControlRequestOptions {
  // Plugin work follows its caller lifetime, including an explicit untimed wait.
  return { ...options, timeoutMs: options.timeoutMs ?? null };
}

export async function requestDaemonPluginChange(
  request: PluginChangeRequest,
  options: DaemonControlRequestOptions = {},
): Promise<PluginChangeRequestResult | Readonly<{ kind: 'unavailable'; code: string }>> {
  const result = await daemonPost(PLUGIN_CHANGE_REQUEST_PATH, request, {
    ...pluginControlOptions(options),
    mutation: true,
  });
  if (result && typeof result === 'object' && typeof result.error === 'string') {
    return { kind: 'unavailable', code: result.errorCode ?? 'daemon_unavailable' };
  }
  const review = await parseDaemonPluginChangeReviewResult(result);
  if (review === null) return { kind: 'unavailable', code: 'daemon_invalid_response' };
  if (review) return review;
  return result as PluginChangeRequestResult;
}

/** Asks a running daemon only: a preview never starts one, and says so when there is none. */
export async function previewDaemonPluginInstall(
  request: PluginInstallPreviewRequest,
  options: DaemonControlRequestOptions = {},
): Promise<PluginInstallPreviewResult | Readonly<{ kind: 'daemonNotRunning' }>> {
  const result = await daemonPost(PLUGIN_INSTALL_PREVIEW_PATH, request, {
    ...pluginControlOptions(options),
    reportNoDaemonBeforeDispatch: true,
  });
  if (result === DAEMON_CONTROL_NOT_SENT_NO_DAEMON) return { kind: 'daemonNotRunning' };
  if (!result || typeof result !== 'object' || typeof result.kind !== 'string') {
    return { kind: 'failed', code: 'plugin_install_preview_unavailable',
      ...(typeof result?.error === 'string' ? { message: result.error } : {}) };
  }
  if (result.kind !== 'preview') return result as PluginInstallPreviewResult;
  const { PluginInstallationReviewSchema } = await import('@happier-dev/protocol/marketplace/internal');
  const review = PluginInstallationReviewSchema.safeParse(result.review);
  return review.success
    ? { kind: 'preview', alreadyInstalled: result.alreadyInstalled === true, review: review.data,
      ...(Array.isArray(result.managedDependencies) ? { managedDependencies: result.managedDependencies.map(String) } : {}) }
    : { kind: 'unavailable', code: 'daemon_invalid_response' };
}

export async function decideDaemonPluginChange(
  decision: PluginChangeDecision,
  options: DaemonControlRequestOptions = {},
): Promise<PluginChangeDecisionResult | Readonly<{ kind: 'unavailable'; code: string }>> {
  const result = await daemonPost(PLUGIN_CHANGE_DECISION_PATH, decision, {
    ...pluginControlOptions(options),
    mutation: true,
  });
  if (result && typeof result === 'object' && typeof result.error === 'string') {
    return { kind: 'unavailable', code: result.errorCode ?? 'daemon_unavailable' };
  }
  const review = await parseDaemonPluginChangeReviewResult(result);
  if (review === null) return { kind: 'unavailable', code: 'daemon_invalid_response' };
  if (review) return review;
  return result as PluginChangeDecisionResult;
}

export async function readDaemonPluginChangeStatus(
  request: PluginChangeStatusRequest,
  options: DaemonControlRequestOptions = {},
): Promise<PluginChangeStatusResult> {
  const result = await daemonPost(PLUGIN_CHANGE_STATUS_PATH, request, pluginControlOptions(options));
  if (result && typeof result === 'object' && typeof result.error === 'string') {
    return { kind: 'daemonUnavailable' };
  }
  const review = await parseDaemonPluginChangeReviewResult(result);
  if (review) return review;
  if (!result || typeof result !== 'object') return { kind: 'daemonUnavailable' };
  const record = result as Readonly<Record<string, unknown>>;
  const pendingChangeId = typeof record.pendingChangeId === 'string'
    ? record.pendingChangeId.trim()
    : '';
  const terminalResult = record.result;
  if (record.kind === 'applying' && pendingChangeId) {
    return { kind: 'applying', pendingChangeId };
  }
  if (
    record.kind === 'terminal'
    && pendingChangeId
    && terminalResult
    && typeof terminalResult === 'object'
    && 'kind' in terminalResult
    && typeof terminalResult.kind === 'string'
  ) {
    return {
      kind: 'terminal',
      pendingChangeId,
      result: terminalResult as PluginChangeTerminalResult,
    };
  }
  if (record.kind === 'expired' || record.kind === 'daemonUnavailable') {
    return { kind: record.kind };
  }
  return { kind: 'daemonUnavailable' };
}

/**
 * Enumerates the daemon's outstanding plugin-change decisions.
 *
 * Absence of pending changes is authoritative only when the daemon answers
 * successfully. Transport failures and malformed responses remain distinct so
 * callers cannot present unknown daemon state as a truthful empty list.
 */
export async function listDaemonPluginChanges(
  options: DaemonControlRequestOptions = {},
): Promise<UserPluginChangeListResult> {
  const result = await daemonPost(PLUGIN_CHANGE_LIST_PATH, {}, pluginControlOptions(options));
  if (!result || typeof result !== 'object' || typeof result.error === 'string') {
    return {
      kind: 'unavailable',
      code: result && typeof result === 'object' && typeof result.errorCode === 'string'
        ? result.errorCode
        : 'daemon_unavailable',
    };
  }
  return await parseDaemonPluginChangeListResult(result);
}

export async function parseDaemonPluginChangeListResult(result: Readonly<Record<string, unknown>>): Promise<UserPluginChangeListResult> {
  const changes = result.changes;
  if (!Array.isArray(changes)) return { kind: 'unavailable', code: 'invalid_daemon_response' };
  const parsedChanges: PluginPendingChangeEntry[] = [];
  for (const entry of changes) {
    const review = await parseDaemonPluginChangeReviewResult(entry);
    if (review) {
      parsedChanges.push(review);
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Readonly<Record<string, unknown>>;
    const pendingChangeId = typeof record.pendingChangeId === 'string'
      ? record.pendingChangeId.trim()
      : '';
    if (record.kind === 'applying' && pendingChangeId) {
      parsedChanges.push({ kind: 'applying', pendingChangeId });
    }
  }
  return {
    kind: 'available',
    changes: parsedChanges,
  };
}

export async function controlDaemonPluginDevelopment(
  request: DaemonPluginDevelopmentControlRequest,
  options: DaemonControlRequestOptions = {},
): Promise<DaemonPluginDevelopmentControlResult> {
  const normalizedRequest: DaemonPluginDevelopmentControlRequest = request.kind === 'status'
    ? request
    : request.kind === 'registerWorkspace'
      ? {
          ...request,
          projectRoot: resolveAbsolutePathFromWorkingDirectory(request.projectRoot)
            ?? request.projectRoot,
        }
      : {
          ...request,
          rootPath: resolveAbsolutePathFromWorkingDirectory(request.rootPath)
            ?? request.rootPath,
        };
  const result = await daemonPost(PLUGIN_DEVELOPMENT_CONTROL_PATH, normalizedRequest, {
    ...pluginControlOptions(options),
    mutation: request.kind !== 'status',
  });
  if (result && typeof result === 'object' && typeof result.error === 'string') {
    return {
      kind: 'failed',
      code: result.errorCode ?? 'daemon_unavailable',
      message: result.error,
      status: { roots: [], plugins: [] },
    };
  }
  if (!result || typeof result !== 'object' || typeof result.kind !== 'string') {
    return {
      kind: 'failed',
      code: 'daemon_invalid_response',
      message: 'The daemon returned an invalid plugin development response',
      status: { roots: [], plugins: [] },
    };
  }
  return result as DaemonPluginDevelopmentControlResult;
}

export async function requestDaemonPluginActionExecution(
  request: Readonly<PluginActionExecuteRequest>,
  options: DaemonControlRequestOptions = {},
): Promise<PluginActionExecutionAttempt> {
  const result = await daemonPost(PLUGIN_ACTION_EXECUTE_PATH, request, {
    ...pluginControlOptions(options),
    mutation: true,
  });
  if (result && typeof result === 'object' && typeof result.error === 'string') {
    return {
      matched: true,
      result: {
        ok: false,
        errorCode: result.errorCode ?? 'daemon_unavailable',
        error: result.error,
      },
    };
  }
  return result as PluginActionExecutionAttempt;
}

export async function readDaemonPluginCatalog(
  options: DaemonControlRequestOptions & import('@/plugins/daemon/catalogProjection').DaemonPluginCatalogReadRequest = {},
): Promise<
  | Readonly<{
      kind: 'available';
      plugins: readonly PluginCatalogEntry[];
      tools: readonly ProjectedPluginToolCatalogEntry[];
      projection?: import('@/plugins/daemon/catalogProjection').DaemonPluginCatalogProjection;
    }>
  | Readonly<{ kind: 'unavailable'; code: string }>
> {
  const { selection, ...transportOptions } = options;
  const result = await daemonPost(PLUGIN_CATALOG_READ_PATH, selection ? { selection } : {}, transportOptions);
  if (result && typeof result === 'object' && typeof result.error === 'string') {
    // The catalog route carries its typed refusal in a service-unavailable
    // body. HTTP transport retains that body under `response`; preserve the
    // catalog owner's code rather than replacing it with a transport label.
    const response: unknown = result.response;
    if (response && typeof response === 'object' && 'kind' in response
      && response.kind === 'unavailable' && 'code' in response
      && typeof response.code === 'string') {
      return { kind: 'unavailable', code: response.code };
    }
    return { kind: 'unavailable', code: result.errorCode ?? 'daemon_unavailable' };
  }
  const parsed = result as
    | Readonly<{
        kind: 'available';
        plugins: readonly PluginCatalogEntry[];
        tools?: readonly ProjectedPluginToolCatalogEntry[];
        projection?: import('@/plugins/daemon/catalogProjection').DaemonPluginCatalogProjection;
      }>
    | Readonly<{ kind: 'unavailable'; code: string }>;
  return parsed.kind === 'available'
    ? {
        ...parsed,
        tools: Array.isArray(parsed.tools) ? parsed.tools : Object.freeze([]),
      }
    : parsed;
}
