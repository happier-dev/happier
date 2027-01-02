import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { BrowserRequestRulesReadInputV1Schema, BrowserRequestRulesSetInputV1Schema } from '@happier-dev/protocol/browser/requestRules/v1';
import { readWorkflowOperationProblemCopyV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { projectActionExecuteFailure, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { readArtifactWorkspaceFile } from '@/session/actions/publishArtifactFromWorkspaceFile';
import { logger } from '@/ui/logger';
import { readApprovedWorkflowRecordingBrowser } from '../../workflows/workflowRecordingBrowser';
import { ACTION_ID_FAMILIES_V1, isBrowserBridgeActionIdV1, isBrowserExtensionActionIdV1, isBrowserProfileActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { PublicActionInputById } from '@happier-dev/protocol/actions/actionSpecs';
import { requiredMachineRoleForBrowserAction } from '@happier-dev/protocol/actions/browserMachineRole';
import { isBrowserHarActionIdV1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { MACHINE_ROLE_INACTIVE_ERROR_CODE } from '@happier-dev/protocol/machines/roles/machineRolesV1';
import { executeBrowserProfileAction } from '../profiles/actions';
import type { BrowserExtensionActionInputV1 } from '@happier-dev/protocol/actions';
import { createUnavailableRuntimeActionExecutor, resolveRuntimeActionExecutionFamily } from '@happier-dev/protocol/actions/executor/dispatch';
import { BrowserCommandV1Schema, BrowserOpenViewInProgressV1Schema, type DaemonBrowserViewListRequestV1, type DaemonBrowserViewListResponseV1 } from '@happier-dev/protocol/browser/control/v1';
import { BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/browser';
import { getActionRequiredServerFeatureId } from '@happier-dev/protocol/actions/actionRequiredServerFeature';
import { MOUNTED_BROWSER_DIAGNOSTICS_ACTION_IDS, EXISTING_VIEW_BROWSER_CONTROL_ACTION_IDS } from '@happier-dev/protocol/browser/automation/reverseDispatchV1';
import type { ActionExecuteResult, RuntimeActionExecute, RuntimeActionExecuteArgs, RuntimeActionIdV1 } from '@happier-dev/protocol';

import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import type { BrowserDaemonControlRoutes } from '../control/routes';
import { BROWSER_ADAPTER_UNAVAILABLE_MESSAGE, browserCommandScope, managesBrowserMachine } from '../control/types';
import type { BrowserBridgeActionHandler } from '../extensionBridge/extensionBridgeActionHandler';
import type { BrowserContextRoutes } from '../context/routes';
import type { BrowserAutomationRoutes } from '../automation/routes';
import type { BrowserDiagnosticsActionRoutes } from '../diagnostics/actionRoutes';
import type { BrowserRecordingActionRoutes } from '../recording/actionRoutes';
import type { BrowserDaemonFeatureGate } from '../featureGate';
import type { BrowserRecordingRoutes } from '../recording/routes';
import { RECORDING_VIDEO_MIME_TYPE } from '../../recording/ffmpegStreamEncoder';
import { executeManagedChromiumSandboxInstall } from '../sidecar/sandbox';
import { harFailure } from '../diagnostics/saveHar';
import type {
  BrowserRecordingAttachToComposerInput,
  BrowserRecordingAttachToComposerResult,
} from '../../recording/attachToComposer';

export type BrowserDaemonRuntimeActionDisabledReason =
  | 'browser_action_unbacked'
  | 'browser_automation_route_unavailable'
  | 'browser_ui_automation_unavailable'
  | 'browser_context_route_unavailable'
  | 'browser_control_route_unavailable'
  | 'browser_sidecar_disabled'
  | 'browser_diagnostics_route_unavailable'
  | 'browser_recording_attachments_unavailable'
  | 'browser_recording_route_unavailable';

type BrowserDaemonRuntimeActionFailure = Extract<ActionExecuteResult, Readonly<{ ok: false }>>;

type BrowserControlUnavailableDetails = Readonly<
  | { cause: 'browser_sidecar_disabled'; phase: 'browser.control.feature_decision'; retryable: false }
  | { cause: 'browser_control_route_unavailable'; phase: 'browser.control.route_resolution'; retryable: false }
>;

export type BrowserRecordingAttachToComposerExecutor = (
  input: BrowserRecordingAttachToComposerInput,
) => Promise<BrowserRecordingAttachToComposerResult>;

/**
 * What a provisioning attempt says about the managed browser runtime.
 *
 * - `ready` — installation and the canonical route refresh have completed.
 * - `failed` — an install was attempted and did not succeed.
 * - `unavailable` — nothing can be provisioned on this host at all (unsupported platform, or a
 *   pinned asset with no verifiable digest). This is the pre-existing honest answer and keeps the
 *   pre-existing reason code.
 * - `machine_role_inactive` — the Machine has Local tools turned off.
 */
export type BrowserAutomationRuntimeProvisionOutcome =
  | 'ready'
  | 'failed'
  | 'unavailable'
  | typeof MACHINE_ROLE_INACTIVE_ERROR_CODE;

export type ProvisionBrowserAutomationRuntime =
  (options?: Readonly<{ onProvisioning?: () => void }>) => Promise<BrowserAutomationRuntimeProvisionOutcome>;

export type CreateBrowserDaemonRuntimeActionExecutorInput = Readonly<{
  control?: BrowserDaemonControlRoutes;
  /** Re-read the same route owner after provisioning replaces its routes. */
  resolveControl?: () => BrowserDaemonControlRoutes | null | undefined;
  resolveRunFilmRecorder?: () => BrowserRecordingRoutes['beginRunFilm'];
  bridge?: BrowserBridgeActionHandler;
  context?: BrowserContextRoutes;
  automation?: BrowserAutomationRoutes;
  resolveAutomation?: () => BrowserAutomationRoutes | null | undefined;
  /** Physical ownership is read from the existing daemon control broker. */
  ownsAutomationView?: (view: Readonly<{ browserSessionId: string; viewId: string }>) => boolean;
  uiAutomation?: RuntimeActionExecute;
  diagnostics?: BrowserDiagnosticsActionRoutes;
  // Non-attach `browser.recording.*` lifecycle (start/stop/cancel/status/listForView/discard/
  // cleanupExpired). `attachToComposer` keeps its dedicated `recordingAttach` executor below.
  recording?: BrowserRecordingActionRoutes;
  recordingAttach?: BrowserRecordingAttachToComposerExecutor;
  // OWNER-GATE: defense-in-depth at the action chokepoint. Each dispatchable browser family is
  // refused on server-disable even if a route owner was registered.
  featureGate: BrowserDaemonFeatureGate;
  /**
   * Dispatch-time provisioning for the managed browser runtime (user ruling, 2026-08-23). The
   * ~150MB Chrome-for-Testing fetch is acceptable as a consequence of an agent asking for
   * automation, and unacceptable as a silent cost on every daemon start — including machines that
   * never touch the browser. The startup factory only resolves installed artifacts, and
   * acquisition is checked here on explicit open and on owned automation without a route.
   * A published route alone cannot establish that its executable remains installed.
   * Absent ⇒ the family stays fail-closed exactly as before.
   */
  provisionAutomationRuntime?: ProvisionBrowserAutomationRuntime;
  fallback?: RuntimeActionExecute;
}>;

const BROWSER_CONTROL_ACTION_IDS = new Set<string>(ACTION_ID_FAMILIES_V1.browser_control);
const BROWSER_AUTOMATION_ACTION_IDS = new Set<string>(ACTION_ID_FAMILIES_V1.browser_automation);
const BROWSER_DIAGNOSTICS_ACTION_IDS = new Set<string>(ACTION_ID_FAMILIES_V1.browser_diagnostics);
const BROWSER_CONTEXT_ACTION_IDS = new Set<string>(ACTION_ID_FAMILIES_V1.browser_context);
const BROWSER_RECORDING_ACTION_IDS = new Set<string>(ACTION_ID_FAMILIES_V1.browser_recording);

const failClosedBrowserDaemonFeatureGate = {
  isEnabled: () => false,
  refresh: async () => {},
} satisfies BrowserDaemonFeatureGate;

const machineRoleRequiredResult = {
  ok: false,
  errorCode: 'access_denied',
  error: 'access_denied',
} as const satisfies BrowserDaemonRuntimeActionFailure;

const invalidParametersResult = {
  ok: false,
  errorCode: 'invalid_parameters',
  error: 'invalid_parameters',
} as const satisfies BrowserDaemonRuntimeActionFailure;

const sessionAccessDeniedResult = {
  ok: false,
  errorCode: 'permission_denied',
  error: 'This browser belongs to another Session. Use that Session to control it.',
} as const satisfies BrowserDaemonRuntimeActionFailure;

function browserRuntimeActionDisabledResult(
  reason: BrowserDaemonRuntimeActionDisabledReason,
): BrowserDaemonRuntimeActionFailure {
  const details: BrowserControlUnavailableDetails | undefined = reason === 'browser_sidecar_disabled'
    ? { cause: reason, phase: 'browser.control.feature_decision', retryable: false }
    : reason === 'browser_control_route_unavailable'
      ? { cause: reason, phase: 'browser.control.route_resolution', retryable: false }
      : undefined;
  return {
    ok: false,
    errorCode: 'runtime_action_disabled',
    error: `runtime_action_disabled:browser:${reason}`,
    ...(details ? { details, failureCause: {
      phase: details.phase, errorClass: 'Error' as const,
      // This refusal has no underlying platform/transport exception code.
      errorCode: null, httpStatus: null,
    } } : {}),
  };
}

function isBrowserRuntimeAction(actionId: RuntimeActionIdV1): boolean {
  return resolveRuntimeActionExecutionFamily(actionId) === 'browser';
}

function parseRuntimeActionInput(args: RuntimeActionExecuteArgs): Readonly<
  | { ok: true; input: unknown }
  | { ok: false; result: typeof invalidParametersResult }
> {
  const schema = BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS[args.actionId as keyof typeof BROWSER_RUNTIME_ACTION_INPUT_SCHEMAS];
  if (!schema) return { ok: false, result: invalidParametersResult };
  const parsed = schema.safeParse(args.input ?? {});
  return parsed.success
    ? { ok: true, input: parsed.data }
    : { ok: false, result: invalidParametersResult };
}

/**
 * Home admits an Action without seeing its content, so what only a manager of this Machine may do is decided here,
 * for signed calls and Sessions alike. The owner's own signed and local calls carry no admission.
 */
function lacksMachineRole(args: RuntimeActionExecuteArgs): boolean {
  if (requiredMachineRoleForBrowserAction(args.actionId, args.input) !== 'manage') return false;
  const context: RpcActionExecutorContext = args.context;
  const { requester } = browserCommandScope(context);
  if (!requester || managesBrowserMachine(requester)) return false;
  return Boolean(requester.role || requester.custodianAccountId || context.requesterSessionBootstrap);
}

function isUserBrowserControlRequest(
  args: RuntimeActionExecuteArgs,
  control: BrowserDaemonControlRoutes | null | undefined,
): boolean {
  const record = args.input && typeof args.input === 'object' && !Array.isArray(args.input)
    ? args.input as Record<string, unknown>
    : null;
  if (!record) return false;
  if (record.engineOverride === 'userBrowser') return true;
  if (typeof record.browserSessionId === 'string' && typeof record.viewId === 'string' && control) {
    return control.listViews(record.browserSessionId, args.context).some(
      (view) => view.viewId === record.viewId && view.adapterKind === 'userBrowserExtension',
    );
  }
  return false;
}

const inactiveBrowserRoleFailure = { ok: false, errorCode: MACHINE_ROLE_INACTIVE_ERROR_CODE,
  error: MACHINE_ROLE_INACTIVE_ERROR_CODE, details: { roleId: 'devices' } } as const;

async function executeBrowserControlAction(
  args: RuntimeActionExecuteArgs,
  input: CreateBrowserDaemonRuntimeActionExecutorInput,
): Promise<unknown> {
  if (args.actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.set || args.actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.read) {
    const control = input.control ?? input.resolveControl?.();
    const owner = control?.requestRules;
    const unsupported = { ok: false, errorCode: 'browser_request_rules_unsupported', error: 'browser_request_rules_unsupported' };
    if (!owner) return unsupported;
    const browserSessionId = BrowserRequestRulesReadInputV1Schema.shape.browserSessionId.parse(
      (args.input as { browserSessionId: unknown }).browserSessionId);
    const denied = control.getCommandAccessFailure?.({ commandId: args.actionId, browserSessionId }, args.context);
    if (denied) return { ok: false, errorCode: denied.error.code, error: denied.error.message };
    if (args.actionId === BROWSER_REQUEST_RULES_ACTION_IDS_V1.read) return owner.read(browserSessionId);
    const request = args.input as ReturnType<typeof BrowserRequestRulesSetInputV1Schema.parse>;
    const run = args.context.browserRequestRulesRun;
    if (args.context.actionCaller?.kind === 'workflowRun' && !run) return unsupported;
    return await owner.set(browserSessionId, request.rules, {
      liveAnswers: request.liveAnswers,
      signal: args.context.signal,
      retainForRun: run && ((finish, read, source, inherit) => run.retain(finish, read, source, (target, rules, retain, frame) => {
        if (target !== source && control.getCommandAccessFailure?.({
          commandId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, browserSessionId: target,
        }, args.context)) return false;
        return inherit(target, rules, retain, frame);
      })),
      suiteRules: run?.suiteRules,
      answerRecording: run?.answerRecording,
      saveRecording: control.saveReviewedHar && ((input, signal) =>
        control.saveReviewedHar!(input, { ...args.context, signal })),
      readRecording: async path => {
        if (run) {
          const { directory, machineId } = run.workspace;
          return (await readArtifactWorkspaceFile({ caller: { rootPath: directory, directory, machineId },
            path, signal: args.context.signal })).bytes;
        }
        if (!args.context.defaultSessionId || !control.readRequestRulesRecording) throw new Error('Workspace unavailable');
        return await control.readRequestRulesRecording(path, args.context);
      },
    });
  }
  if (isBrowserProfileActionIdV1(args.actionId)) {
    const control = input.control ?? input.resolveControl?.();
    if (!control?.profiles) return { status: 'unavailable', code: 'managed_browser_required' };
    return executeBrowserProfileAction(control.profiles, args.actionId,
      args.input as PublicActionInputById[typeof args.actionId], control, args.context);
  }
  if (isBrowserExtensionActionIdV1(args.actionId)) {
    const control = input.control ?? input.resolveControl?.();
    if (!control?.extensions) return { status: 'unavailable', code: 'managed_browser_required' };
    return await control.extensions.execute(args.actionId, args.input as BrowserExtensionActionInputV1, args.context);
  }
  if (isBrowserBridgeActionIdV1(args.actionId)) {
    const control = input.control ?? input.resolveControl?.();
    const bridge = input.bridge ?? control?.bridge;
    if (!bridge) return browserRuntimeActionDisabledResult('browser_control_route_unavailable');
    return await bridge.execute(args.actionId, args.input, args.context);
  }

  if (args.actionId === 'browser.view.list') {
    const control = input.control ?? input.resolveControl?.();
    if (!control) return browserRuntimeActionDisabledResult('browser_control_route_unavailable');
    // The Action spec above already parsed the canonical list request.
    const request = args.input as DaemonBrowserViewListRequestV1;
    return { protocolVersion: 1, views: [...control.listViews(request.browserSessionId, args.context)] } satisfies DaemonBrowserViewListResponseV1;
  }

  const command = BrowserCommandV1Schema.safeParse(args.input);
  if (!command.success) {
    return invalidParametersResult;
  }

  const opened = command.data;
  const automatic = opened.kind === 'openView'
    ? args.context.browserRequestRulesRun?.automaticBrowser
      ?? readApprovedWorkflowRecordingBrowser(args.context, opened.browserSessionId, opened.commandId)
    : undefined;
  const noteFilmUnavailable = (reasonCode: string) => automatic?.film?.noteUnavailable?.(reasonCode);
  if ((command.data.kind === 'openView' || command.data.kind === 'setTarget')
    && command.data.engineOverride === 'embedded') {
    noteFilmUnavailable('unsupported_command');
    return { v: 1, commandId: command.data.commandId, status: 'failed',
      error: { code: 'unsupported_command', message: 'Embedded pages open through browser.workspace.open.', retryable: false } };
  }

  let control = input.control ?? input.resolveControl?.();
  // A published control route does not prove its managed executable still exists:
  // the product adapter resolves that binary before publishing its Session launcher.
  // Recheck acquisition on explicit open so a removed install can refresh that owner.
  if (command.data.kind === 'openView' && command.data.engineOverride !== 'userBrowser' && input.provisionAutomationRuntime) {
    const open = command.data;
    const outcome = await input.provisionAutomationRuntime({ onProvisioning: () => {
      args.context.operationOwnerUpdate?.update({ state: 'running',
        progress: { phase: 'browser_runtime_provisioning' } });
      const acceptance = args.context.operationAcceptance;
      // The capture caller uses the live view during this invocation. Early completion
      // would end the scope that owns the view before the caller can capture it.
      if (!open.retireOnAbort && !automatic && acceptance?.actionId === args.actionId) {
        acceptance.accept(BrowserOpenViewInProgressV1Schema.parse({ v: 1, status: 'in_progress',
          phase: 'browser_runtime_provisioning', commandId: open.commandId,
          browserSessionId: open.browserSessionId, viewId: open.viewId, operationId: acceptance.operationId }));
      }
    } });
    if (outcome === MACHINE_ROLE_INACTIVE_ERROR_CODE) {
      noteFilmUnavailable(outcome);
      return inactiveBrowserRoleFailure;
    }
    if (outcome === 'failed') {
      noteFilmUnavailable('browser_runtime_provisioning_failed');
      return provisioningFailure();
    }
    if (outcome === 'ready') {
      await input.featureGate.refresh();
      if (!input.featureGate.isEnabled('browser.sidecar')) {
        noteFilmUnavailable('browser_sidecar_disabled');
        return browserRuntimeActionDisabledResult('browser_sidecar_disabled');
      }
      control = input.resolveControl?.();
    }
  }
  if (!control) {
    noteFilmUnavailable('browser_control_route_unavailable');
    return args.context.actionCaller?.kind === 'workflowRun' && input.featureGate.isEnabled('browser.sidecar')
      ? workflowBrowserUnavailable() : browserRuntimeActionDisabledResult('browser_control_route_unavailable');
  }
  if (args.context.signal?.aborted) noteFilmUnavailable('browser_open_aborted');
  if (opened.kind !== 'openView' || !automatic || args.context.signal?.aborted) {
    const result = await control.dispatchCommand(opened, args.context);
    // Keep this known refusal readable by Apps whose Browser command code list predates it.
    if (result.status === 'failed' && result.error.code === 'browser_root_unsupported') {
      return projectActionExecuteFailure({ ok: false, errorCode: result.error.code, error: result.error.message });
    }
    return result;
  }

  const owner = control;
  const { browserSessionId, commandId } = opened;
  const cleanupContext = { ...args.context, signal: undefined };
  // Own the lifetime before sending Open. The Action deadline can end before
  // Chromium answers, so settlement drains submitted Opens before listing views.
  automatic.finish ??= async () => {
    let failed = false;
    try {
      for (const { viewId } of owner.listViews(browserSessionId, cleanupContext)) {
        try {
          const result = await owner.dispatchCommand({
            kind: 'closeView', browserSessionId, viewId, commandId: `${commandId}/close/${viewId}`,
          }, cleanupContext);
          failed ||= result.status === 'failed' && result.error.code !== 'view_not_found';
        } catch { failed = true; }
      }
    } finally {
      const purged = await owner.profiles?.purgeForSessionDeleted({ sessionId: browserSessionId });
      failed ||= Boolean(purged?.failedProfileIds.length);
    }
    if (failed) throw new Error('Automatic Browser cleanup failed.');
  };
  const pending = owner.dispatchCommand(opened, args.context).then(result => {
    const film = automatic.film;
    if (!film || film.started) return result;
    if (result.status !== 'dispatched') {
      noteFilmUnavailable(result.status === 'failed' ? result.error.code : 'browser_open_not_dispatched');
      return result;
    }
    if (!input.featureGate.isEnabled('browser.recording')) {
      noteFilmUnavailable('browser_recording_disabled');
      return result;
    }
    const view = result.events.find(event => event.kind === 'viewOpened' && event.viewId === opened.viewId);
    if (!view || view.kind !== 'viewOpened') {
      noteFilmUnavailable('browser_view_opened_event_missing');
      return result;
    }
    if (view.adapterKind !== 'chromiumSidecar') {
      noteFilmUnavailable('browser_recording_adapter_unsupported');
      return result;
    }
    const recorder = input.resolveRunFilmRecorder?.();
    if (!recorder) {
      noteFilmUnavailable('browser_recording_route_unavailable');
      return result;
    }
    film.started = true;
    const handle = Promise.resolve().then(() => recorder({
      browserSessionId, viewId: view.viewId, profileId: opened.profileId,
      targetKind: view.target.kind, adapterKind: view.adapterKind, renderEngineKind: view.engineKind,
      captureKind: 'cdpScreencast', fidelity: 'cdp', navigationGeneration: view.navigationGeneration ?? 0,
      mimeType: RECORDING_VIDEO_MIME_TYPE, retentionClass: 'preSend',
    }, film.requesterAccountId)).catch((error: unknown) => {
      logger.warn('[recording] Run film start failed', {
        browserSessionId, viewId: view.viewId, failureCause: projectActionFailureCauseV1(error, 'recording.capture_start'),
      });
      return undefined;
    });
    film.retainFinish({
      finish: async onSourceStopped => (await handle)?.finish(onSourceStopped) ?? { kind: 'unavailable', reason: 'capture_unavailable' },
      discard: async () => (await handle)?.discard(),
    });
    return result;
  });
  automatic.pendingOpens.add(pending);
  try { return await pending; }
  catch (error) {
    noteFilmUnavailable('browser_open_failed');
    throw error;
  } finally { automatic.pendingOpens.delete(pending); }
}

async function executeBrowserContextAction(
  args: RuntimeActionExecuteArgs,
  context: BrowserContextRoutes | undefined,
): Promise<unknown> {
  if (!context) {
    return browserRuntimeActionDisabledResult('browser_context_route_unavailable');
  }
  const { signal, deadlineAtMs }: RpcActionExecutorContext = args.context;
  return await context.dispatch(args.actionId, args.input, { signal, deadlineMs: deadlineAtMs });
}

function workflowBrowserUnavailable(): BrowserDaemonRuntimeActionFailure {
  return { ok: false, errorCode: 'browser_adapter_unavailable', error: BROWSER_ADAPTER_UNAVAILABLE_MESSAGE };
}

function provisioningFailure(): BrowserDaemonRuntimeActionFailure {
  return { ok: false, errorCode: 'browser_runtime_provisioning_failed',
    error: 'Could not prepare the browser. Check the machine’s internet connection and free disk space, then try opening the page again.' };
}

async function executeBrowserAutomationAction(
  args: RuntimeActionExecuteArgs,
  input: CreateBrowserDaemonRuntimeActionExecutorInput,
): Promise<unknown> {
  let automation = input.automation ?? input.resolveAutomation?.();
  if (!automation) {
    // No route means the sidecar adapter failed closed at startup, and on an unprovisioned host
    // that is `managed_package_missing`. Asking for automation is what authorizes the fetch, so
    // this is where it starts. Retain this invocation through installation and route refresh.
    if (!input.provisionAutomationRuntime) {
      return args.context.actionCaller?.kind === 'workflowRun'
        ? workflowBrowserUnavailable() : browserRuntimeActionDisabledResult('browser_automation_route_unavailable');
    }
    const outcome = await input.provisionAutomationRuntime();
    if (outcome === MACHINE_ROLE_INACTIVE_ERROR_CODE) return inactiveBrowserRoleFailure;
    if (outcome === 'failed') return provisioningFailure();
    if (outcome === 'ready') {
      await input.featureGate.refresh();
      if (input.featureGate.isEnabled('browser.automation')) automation = input.resolveAutomation?.();
    }
    if (!automation) {
      return args.context.actionCaller?.kind === 'workflowRun' && input.featureGate.isEnabled('browser.automation')
        ? workflowBrowserUnavailable() : browserRuntimeActionDisabledResult('browser_automation_route_unavailable');
    }
  }
  return await automation.dispatch(args.actionId, args.input, args.context);
}

async function executeBrowserRecordingAttachAction(
  args: RuntimeActionExecuteArgs,
  recordingAttach: BrowserRecordingAttachToComposerExecutor | undefined,
): Promise<unknown> {
  if (!recordingAttach) {
    return browserRuntimeActionDisabledResult('browser_recording_route_unavailable');
  }
  const record = args.input as Readonly<{ recordingId?: unknown; sessionId?: unknown }>;
  const recordingId = typeof record.recordingId === 'string' ? record.recordingId.trim() : '';
  if (!recordingId) {
    return invalidParametersResult;
  }
  const sessionId = typeof record.sessionId === 'string' ? record.sessionId.trim() : '';
  return await recordingAttach({
    recordingId,
    ...(sessionId ? { sessionId } : {}),
  });
}

export function createBrowserDaemonRuntimeActionExecutor(
  input: CreateBrowserDaemonRuntimeActionExecutorInput,
): RuntimeActionExecute {
  const fallback = input.fallback ?? createUnavailableRuntimeActionExecutor();
  const featureGate = input.featureGate ?? failClosedBrowserDaemonFeatureGate;

  return async (args) => {
    if (!isBrowserRuntimeAction(args.actionId)) {
      return await fallback(args);
    }

    const parsed = parseRuntimeActionInput(args);
    if (!parsed.ok) return parsed.result;
    args = { ...args, input: parsed.input };
    if (lacksMachineRole(args)) return machineRoleRequiredResult;

    if (args.actionId === 'browser.sandbox.install') {
      return await executeManagedChromiumSandboxInstall(args);
    }

    const requiredFeatureId = getActionRequiredServerFeatureId(args.actionId, args.context);
    // Native Attach shares its admission with Chrome's drag-in and Hand back.
    if (args.actionId !== 'browser.bridge.attachTab' && requiredFeatureId === 'browser.automation' && !featureGate.isEnabled(requiredFeatureId)) {
      return browserRuntimeActionDisabledResult('browser_automation_route_unavailable');
    }

    // Use the canonical schema's normalized identity for custody and dispatch.
    const sessionId = args.context.defaultSessionId;
    const actionInput = args.input && typeof args.input === 'object' && !Array.isArray(args.input)
      ? args.input as Record<string, unknown> : {};
    const recording = BROWSER_RECORDING_ACTION_IDS.has(args.actionId) && typeof actionInput.recordingId === 'string'
      ? await input.recording?.getRecordingStatus?.({ recordingId: actionInput.recordingId }) : undefined;
    const control = input.control ?? input.resolveControl?.();
    const harAction = isBrowserHarActionIdV1(args.actionId);
    const harScope = harAction ? browserCommandScope(args.context) : undefined;
    const harRunId = args.context.executionRunWorkflowRunId;
    const harCaller = harRunId ? ['run', harRunId]
      : harScope?.callerSessionId ? ['session', harScope.callerSessionId] : undefined;
    const harAccount = harScope?.requester?.actorAccountId ?? args.context.runtimeAccountId;
    const harOwner = harAction && harCaller && harAccount ? JSON.stringify([harAccount, ...harCaller]) : undefined;
    const browserSessionId = recording?.browserSessionId ?? actionInput.browserSessionId
      ?? (harOwner ? control?.har?.browserForOwner(harOwner) : undefined);
    const sessionBrowserMismatch = Boolean(sessionId && typeof browserSessionId === 'string' && browserSessionId !== sessionId);
    // Control dispatch and discovery already consume this owner's decision. All
    // other session-owned Browser Actions must do so before their route effects.
    if (!BROWSER_CONTROL_ACTION_IDS.has(args.actionId)) {
      const targets = BROWSER_CONTEXT_ACTION_IDS.has(args.actionId) && input.context?.resolveAccessTargets
        ? input.context.resolveAccessTargets(args.actionId, args.input)
        : typeof browserSessionId === 'string' ? [{ browserSessionId, ...(recording ? { existingProfile: recording } : {}) }] : [];
      for (const target of targets) {
        const failure = control?.getCommandAccessFailure?.({ commandId: args.actionId, ...target }, args.context);
        if (failure) return { ok: false, errorCode: failure.error.code, error: failure.error.message };
      }
    }

    const preparedRules = args.context.preparedBrowserRules;
    if (preparedRules && (typeof browserSessionId !== 'string' || !control?.requestRules?.forBrowser(browserSessionId, preparedRules))) {
      const errorCode = 'browser_request_rules_unsupported';
      return { ok: false, errorCode, error: readWorkflowOperationProblemCopyV1(errorCode).text, effectAttempted: false };
    }

    if (BROWSER_AUTOMATION_ACTION_IDS.has(args.actionId)) {
      const view = args.input as Readonly<{ browserSessionId: string; viewId: string }>;
      if (input.ownsAutomationView && !input.ownsAutomationView(view)) {
        return input.uiAutomation
          ? await input.uiAutomation(args)
          : browserRuntimeActionDisabledResult('browser_ui_automation_unavailable');
      }
      if (sessionBrowserMismatch) return sessionAccessDeniedResult;
      return await executeBrowserAutomationAction(args, input);
    }
    if (BROWSER_CONTROL_ACTION_IDS.has(args.actionId)) {
      // Client view effects belong to the exact answering client's mounted page,
      // not to the Machine's BrowserCommand broker or its system browser.
      if (args.actionId === 'browser.view.openExternal' || args.actionId === 'browser.view.openDevtools') {
        return input.uiAutomation
          ? await input.uiAutomation(args)
          : browserRuntimeActionDisabledResult('browser_ui_automation_unavailable');
      }
      if ((EXISTING_VIEW_BROWSER_CONTROL_ACTION_IDS as readonly string[]).includes(args.actionId)) {
        const view = args.input as Readonly<{ browserSessionId: string; viewId: string }>;
        if (input.ownsAutomationView && !input.ownsAutomationView(view)) {
          // Mounted-page dispatch needs an invoking Session. Without that route,
          // let the lifecycle owner settle an absent managed view as view_not_found.
          if (input.uiAutomation && args.context.defaultSessionId) return await input.uiAutomation(args);
        }
      }
      if ((!isBrowserProfileActionIdV1(args.actionId) || args.actionId === 'browser.profile.select')
        && !isBrowserBridgeActionIdV1(args.actionId)
        && !isUserBrowserControlRequest(args, control)
        && !featureGate.isEnabled('browser.sidecar')) {
        return browserRuntimeActionDisabledResult('browser_sidecar_disabled');
      }
      if (sessionBrowserMismatch) return sessionAccessDeniedResult;
      return await executeBrowserControlAction(args, input);
    }
    if (BROWSER_DIAGNOSTICS_ACTION_IDS.has(args.actionId)) {
      if (!featureGate.isEnabled('browser.diagnostics')) {
        return browserRuntimeActionDisabledResult('browser_diagnostics_route_unavailable');
      }
      if (harAction) {
        if (sessionBrowserMismatch && !harRunId) return sessionAccessDeniedResult;
        if (!harOwner || !control?.har || typeof browserSessionId !== 'string') return harFailure('browser_har_unavailable');
        if (args.actionId === 'browser.har.record.start') {
          const { origins } = args.input as PublicActionInputById['browser.har.record.start'];
          return await control.har.start(browserSessionId, origins, harOwner)
            ? { ok: true } : harFailure('browser_har_unavailable');
        }
        if (args.actionId === 'browser.har.record.stop') {
          const reviewed = await control.har.stop(browserSessionId, harOwner);
          return reviewed ? { entries: reviewed.entries, partial: reviewed.partial } : harFailure('browser_har_unavailable');
        }
        const reviewed = await control.har.review(browserSessionId, harOwner);
        const { recordingFile } = args.input as PublicActionInputById['browser.har.record.save'];
        if (!reviewed || !control.saveReviewedHar) return harFailure('browser_har_unavailable');
        try {
          return await control.saveReviewedHar({ recordingFile, bytes: reviewed.bytes }, args.context);
        } catch (error) {
          if (!isPluginError(error)) throw error;
          return projectActionExecuteFailure({ ...harFailure(error.code, error.message), details: error.data.details,
            effectAttempted: error.data.effectAttempted, failureCause: error.data.failureCause });
        }
      }
      if ((MOUNTED_BROWSER_DIAGNOSTICS_ACTION_IDS as readonly string[]).includes(args.actionId)) {
        const view = args.input as Readonly<{ browserSessionId: string; viewId: string }>;
        if (input.ownsAutomationView && !input.ownsAutomationView(view)) {
          return input.uiAutomation ? await input.uiAutomation(args)
            : browserRuntimeActionDisabledResult('browser_ui_automation_unavailable');
        }
      }
      if (sessionBrowserMismatch) return sessionAccessDeniedResult;
      if (!input.diagnostics) {
        return browserRuntimeActionDisabledResult('browser_diagnostics_route_unavailable');
      }
      return await input.diagnostics.dispatch(args.actionId, args.input);
    }
    if (sessionBrowserMismatch) return sessionAccessDeniedResult;
    if (BROWSER_CONTEXT_ACTION_IDS.has(args.actionId)) {
      if (!featureGate.isEnabled('browser.context')) {
        return browserRuntimeActionDisabledResult('browser_context_route_unavailable');
      }
      if (args.actionId === 'browser.bridge.captureToTarget') {
        const bridge = input.bridge ?? control?.bridge;
        if (!bridge) return browserRuntimeActionDisabledResult('browser_context_route_unavailable');
        return await bridge.execute(args.actionId, args.input, args.context);
      }
      return await executeBrowserContextAction(args, input.context);
    }
    if (BROWSER_RECORDING_ACTION_IDS.has(args.actionId)) {
      if (!featureGate.isEnabled('browser.recording')) {
        return browserRuntimeActionDisabledResult('browser_recording_route_unavailable');
      }
      if (args.actionId === 'browser.recording.attachToComposer') {
        if (!featureGate.isEnabled('browser.recording.attachments')) {
          return browserRuntimeActionDisabledResult('browser_recording_attachments_unavailable');
        }
        return await executeBrowserRecordingAttachAction(args, input.recordingAttach);
      }
      if (!input.recording) {
        return browserRuntimeActionDisabledResult('browser_recording_route_unavailable');
      }
      return await input.recording.dispatch(args.actionId, args.input, args.context, {
        includeRecording: target => !control?.getCommandAccessFailure?.({
          commandId: args.actionId, browserSessionId: target.browserSessionId, existingProfile: target,
        }, args.context),
      });
    }
    return browserRuntimeActionDisabledResult('browser_action_unbacked');
  };
}
