import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionExecuteResult, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { ExternalSessionMaterializeActionInputV1Schema, ExternalSessionOperationStatusInputV1Schema, projectExternalSessionMaterializeActionResultV1 } from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import type { ExternalSessionOperationAuthorIntentV1 } from '@happier-dev/protocol';

import {
  authenticateOwnedExternalSessionRecord,
  loadPersistedLinkedExternalSession,
  readPersistedLinkedExternalSessionFromAdmission,
} from '@/api/session/external/takeover/loadLinkedExternalSession';
import type { StoredCredentials } from '@/persistence';
import { callMachineRpc } from '@/session/transport/rpc/machineRpc';
import { configuration } from '@/configuration';
import { captureNativeImportAccountAdmission } from './nativeImportAdmission';
import {
  readExternalSessionOperationStoredEntry,
  projectExternalSessionTerminalReceiptStatus,
  captureExternalSessionOperationAccountAdmission,
  resolveExternalSessionPluginOperationPreflightAdmission,
} from './operationRecordStore';
import {
  deriveExternalSessionPluginOperationDurableKey,
} from '@/session/external/pluginOperationDurableKey';
import type {
  ExternalSessionPluginMaterializeStart,
} from './materializeStartAction';
import { executeBackgroundFollowTransport } from './backgroundFollowTransport';

type PluginExternalSessionActionArgs = Parameters<
  NonNullable<ActionExecutorDeps['externalSessionAction']>
>[0];

export type PluginExternalSessionMaterializeStart =
  ExternalSessionPluginMaterializeStart;

type PluginExternalSessionActionExecutorOptions = Readonly<{
  materializeStart?: PluginExternalSessionMaterializeStart;
  activeServerDir?: string;
}>;

function readSessionId(input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const record = input as Readonly<Record<string, unknown>>;
  const request = record.request;
  const nestedSessionId = request && typeof request === 'object' && !Array.isArray(request)
    ? (request as Readonly<Record<string, unknown>>).sessionId
    : null;
  const sessionId = nestedSessionId ?? record.sessionId;
  return typeof sessionId === 'string' ? sessionId : null;
}

// Viewer-facing viewer-lease RPCs reachable from the plugin-provenance
// registration. The low-level ephemeral lease Actions
// (`sessions.external.follow`/`unfollow`) are excluded from the plugin
// projection and never arrive here; `SessionsService.external` owns the
// author-facing dynamic follow surface.
function isViewerAction(actionId: PluginExternalSessionActionArgs['actionId']): boolean {
  return actionId === 'sessions.external.status.get';
}

function operationStatusFailure(
  code: 'internal_error' | 'operation_not_found',
  message: string,
): ActionExecuteResult {
  return { ok: true, result: { ok: false, error: { code, message } } };
}

function projectMaterializeResult(
  result: Awaited<ReturnType<PluginExternalSessionMaterializeStart>>,
  sessionId: string,
): ActionExecuteResult {
  try {
    return { ok: true, result: projectExternalSessionMaterializeActionResultV1(result, sessionId) };
  } catch {
    return { ok: false, errorCode: 'external_session_action_failed', error: 'external_session_action_failed' };
  }
}

export async function executePluginExternalSessionAction(args: Readonly<
  PluginExternalSessionActionArgs & { credentials: StoredCredentials }
>, options: PluginExternalSessionActionExecutorOptions = {}): Promise<ActionExecuteResult> {
  const sessionId = readSessionId(args.input);
  if (!sessionId) {
    return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
  }
  if (args.actionId === 'sessions.external.backgroundFollow.set') {
    return await executeBackgroundFollowTransport({ credentials: args.credentials, input: args.input,
      context: { surface: 'plugin', actionCaller: { kind: 'plugin', pluginId: args.pluginId } },
      ...(args.signal ? { signal: args.signal } : {}) });
  }
  if (args.actionId === 'sessions.external.materialize.start') {
    const parsed = ExternalSessionMaterializeActionInputV1Schema.safeParse(args.input);
    if (!parsed.success) {
      return { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' };
    }
    const authorIntent = {
      v: 1,
      surface: 'plugin',
      kind: 'materialize',
      sessionId: parsed.data.request.sessionId,
      targetStorageMode: 'external-linked',
    } as const satisfies Extract<
      ExternalSessionOperationAuthorIntentV1,
      { kind: 'materialize' }
    >;
    let durableIdempotencyKey: string;
    try {
      durableIdempotencyKey = deriveExternalSessionPluginOperationDurableKey({
        pluginId: args.pluginId,
        callerKey: parsed.data.request.idempotencyKey,
      });
    } catch (error) {
      const code = error && typeof error === 'object'
        && typeof (error as Readonly<{ code?: unknown }>).code === 'string'
        ? (error as Readonly<{ code: string }>).code
        : 'plugin_external_operation_idempotency_key_invalid';
      return { ok: false, errorCode: code, error: code };
    }
    const activeServerDir = options.activeServerDir ?? configuration.activeServerDir;
    if (parsed.data.request.targetAgent) {
      if (!options.materializeStart) {
        return { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action:sessions.external.materialize.start' };
      }
      const accountAdmission = await captureNativeImportAccountAdmission({
        activeServerDir, credentials: args.credentials, context: args.context, signal: args.signal,
      });
      if (!accountAdmission) return { ok: false, errorCode: 'not_allowed', error: 'not_allowed', effectAttempted: false };
      const result = await options.materializeStart({
        sessionId, durableIdempotencyKey, authorIntent, accountAdmission,
        targetAgent: parsed.data.request.targetAgent, signal: args.signal, approvalContext: args.context,
      });
      return projectMaterializeResult(result, sessionId);
    }
    // Operation admission order is fixed: (1) authenticate the exact
    // Session/account ownership — the durable owner must never become an
    // idempotency oracle for a caller that cannot read the Session's owner
    // metadata; (2) consult the durable author-intent owner so an already
    // committed record or retained receipt replays, and changed intent
    // conflicts, without reading the mutable current link; (3) only a true
    // miss parses/resolves the current external link before Start.
    const ownership = await authenticateOwnedExternalSessionRecord({
      credentials: args.credentials,
      sessionId: parsed.data.request.sessionId,
      ...(args.signal ? { signal: args.signal } : {}),
    });
    if (!ownership.ok) {
      return {
        ok: false,
        errorCode: ownership.errorCode,
        error: ownership.error,
      };
    }
    const accountAdmission = await captureExternalSessionOperationAccountAdmission(
      activeServerDir,
      args.credentials,
    );
    const { accountScope } = accountAdmission;
    if (!accountScope) {
      return {
        ok: true,
        result: {
          ok: false,
          error: {
            code: 'source_unavailable',
            message: 'Current Account identity is unavailable.',
          },
        },
      };
    }
    const preflight = await resolveExternalSessionPluginOperationPreflightAdmission({
      activeServerDir,
      accountScope,
      durableIdempotencyKey,
      authorIntent,
    });
    if (preflight.kind === 'conflict') {
      return {
        ok: true,
        result: {
          ok: false,
          error: {
            code: 'operation_conflict',
            message: 'Materialization idempotency request changed.',
          },
        },
      };
    }
    if (preflight.kind === 'legacy_unavailable') {
      return {
        ok: true,
        result: {
          ok: false,
          error: {
            code: 'source_unavailable',
            message: 'A legacy operation cannot be safely resumed.',
          },
        },
      };
    }
    if (preflight.kind === 'existing_record') {
      return {
        ok: true,
        result: {
          ok: true,
          operation: {
            sessionId: preflight.record.request.sessionId,
            operationId: preflight.record.operationId,
            revision: preflight.record.revision,
          },
        },
      };
    }
    if (preflight.kind === 'terminal_receipt') {
      return {
        ok: true,
        result: {
          ok: true,
          operation: preflight.receipt.reference,
        },
      };
    }
    if (!options.materializeStart) {
      return {
        ok: false,
        errorCode: 'unsupported_action',
        error: 'unsupported_action:sessions.external.materialize.start',
      };
    }
    const linked = readPersistedLinkedExternalSessionFromAdmission(ownership);
    if (!linked.ok) {
      return {
        ok: false,
        errorCode: linked.errorCode,
        error: linked.error,
      };
    }
    const result = await options.materializeStart({
      sessionId: parsed.data.request.sessionId,
      durableIdempotencyKey,
      authorIntent,
      accountAdmission,
      ...(args.signal ? { signal: args.signal } : {}),
    });
    return projectMaterializeResult(result, sessionId);
  }

  const linked = await loadPersistedLinkedExternalSession({
    credentials: args.credentials,
    sessionId,
    ...(args.signal ? { signal: args.signal } : {}),
  });
  if (!linked.ok) {
    return isViewerAction(args.actionId)
      ? {
          ok: true,
          result: {
            ok: false,
            errorCode: linked.errorCode,
            error: linked.error,
          },
        }
      : {
          ok: false,
          errorCode: linked.errorCode,
          error: linked.error,
      };
  }

  if (args.actionId === 'sessions.external.operation.status.get') {
    const parsed = ExternalSessionOperationStatusInputV1Schema.safeParse(
      args.input,
    );
    if (!parsed.success) {
      return {
        ok: false,
        errorCode: 'invalid_parameters',
        error: 'invalid_parameters',
      };
    }
    let stored: Awaited<ReturnType<
      typeof readExternalSessionOperationStoredEntry
    >>;
    try {
      stored = await readExternalSessionOperationStoredEntry(
        options.activeServerDir ?? configuration.activeServerDir,
        parsed.data.operationId,
      );
    } catch {
      return operationStatusFailure(
        'internal_error',
        'External session operation status could not be read.',
      );
    }
    if (!stored) {
      return operationStatusFailure(
        'operation_not_found',
        'External session operation was not found.',
      );
    }
    if (stored.kind === 'terminal_receipt') {
      if (stored.receipt.reference.sessionId !== parsed.data.sessionId) {
        return operationStatusFailure(
          'operation_not_found',
          'External session operation was not found.',
        );
      }
      return {
        ok: true,
        result: projectExternalSessionTerminalReceiptStatus(stored.receipt, parsed.data.revision),
      };
    }
  }

  const semantic = args.input as Readonly<Record<string, unknown>>;
  const transportInput = isViewerAction(args.actionId)
    ? {
        ...semantic,
        machineId: linked.session.machineId,
        agentId: linked.session.agentId,
        remoteSessionId: linked.session.remoteSessionId,
        source: linked.session.source,
      }
    : semantic;
  const spec = getActionSpec(args.actionId);
  const rpcMethod = spec.bindings?.rpcMethod;
  if (!rpcMethod) {
    return {
      ok: false,
      errorCode: 'unsupported_action',
      error: `unsupported_action:${args.actionId}`,
    };
  }
  try {
    const response = await callMachineRpc({
      credentials: args.credentials,
      machineId: linked.session.machineId,
      method: rpcMethod,
      request: transportInput,
      ...(args.signal ? { signal: args.signal } : {}),
    });
    const projectOutput = spec.surfaceBindings?.plugin?.projectOutput;
    return {
      ok: true,
      result: projectOutput ? await projectOutput(response, {
        actionId: args.actionId,
        surface: 'plugin',
        caller: { kind: 'plugin', pluginId: args.pluginId },
        input: args.input,
        ...(args.signal ? { signal: args.signal } : {}),
      }) : response,
    };
  } catch (error) {
    const code = error && typeof error === 'object'
      && typeof (error as Readonly<{ code?: unknown }>).code === 'string'
      ? (error as Readonly<{ code: string }>).code
      : 'external_session_action_failed';
    return { ok: false, errorCode: code, error: code };
  }
}
