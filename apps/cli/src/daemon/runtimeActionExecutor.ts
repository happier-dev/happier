import { createUnavailableRuntimeActionExecutor, resolveRuntimeActionExecutionFamily, isRuntimeActionExecutorReal } from '@happier-dev/protocol/actions/executor/dispatch';
import type { RuntimeActionExecute } from '@happier-dev/protocol';
import { ActionExecuteFailureAnswerSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserCommandDispatchResultV1AnswerSchema } from '@happier-dev/protocol/browser/control/v1';
import type { HostActionOperationRuntime } from './actionOperations/createHostActionOperationRuntime';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { readRequesterAccountActionContext } from "@/daemon/sessionEncryption/requesterAccountActionContext";
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DaemonDesignRenderRoute } from './browser/sidecar/designRenderRoute';

import {
  createBrowserDaemonRuntimeActionExecutor,
  type ProvisionBrowserAutomationRuntime,
} from './browser/actions/runtimeActionExecutor';
import type { BrowserAutomationRoutes } from './browser/automation/routes';
import { createBrowserDaemonFeatureGate } from './browser/featureGate';
import type { BrowserDaemonControlRoutes } from './browser/control/routes';
import type { BrowserContextRoutes } from './browser/context/routes';
import type { BrowserDiagnosticsActionRoutes } from './browser/diagnostics/actionRoutes';
import { createBrowserRecordingActionRoutes } from './browser/recording/actionRoutes';
import {
  createBrowserRecordingAttachToComposer,
  type BrowserRecordingComposerAttachInput,
  type BrowserRecordingComposerAttachResult,
} from './recording/attachToComposer';
import type { BrowserRecordingRoutes } from './browser/recording/routes';
import { createSimulatorDaemonRuntimeActionExecutor } from './devices/simulator/actions/runtimeActionExecutor';
import { createSimulatorDaemonFeatureGate } from './devices/simulator/featureGate';
import type { SimulatorPreviewRoutes } from './devices/simulator/previewRoutes.types';
import { createLocalServicesDaemonRuntimeActionExecutor, type LocalServicesRuntimeActionRoutes } from './local/services/actions/runtimeActionExecutor';
import { createLocalServicesDaemonFeatureGate } from './local/services/featureGate';
import {
  createPeerMediationObservabilityDaemonRuntimeActionExecutor,
  type DaemonPeerMediationObservabilityRuntimeActionContext,
} from './peer/mediation/observability/runtimeActionExecutor';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import type { ComputerRoutes } from './computer/routes';
import type { ProcessEnvInput } from '@/utils/processEnv/buildScopedProcessEnv';

export type BrowserUiAutomationRouteOwner = Readonly<{
  ownsAutomationView: (view: Readonly<{ browserSessionId: string; viewId: string }>) => boolean;
  uiAutomation: RuntimeActionExecute;
}>;

/**
 * Daemon-owned routes for runtime Action families. Consumers provide their current daemon route
 * owners; this module alone dispatches the families and refreshes their feature gates.
 */
export type DaemonRuntimeActionRouteOwners = Readonly<{
  computer?: ComputerRoutes | null;
  browserControl?: BrowserDaemonControlRoutes | null;
  browserContext?: BrowserContextRoutes | null;
  browserAutomation?: BrowserAutomationRoutes | null;
  browserUiAutomation?: BrowserUiAutomationRouteOwner | null;
  /**
   * Provisions the managed browser runtime when an agent asks for automation and no route exists
   * (user ruling, 2026-08-23: install on first automation attempt, never at daemon startup).
   * Resolved per dispatch like every other owner here.
   */
  provisionBrowserAutomationRuntime?: ProvisionBrowserAutomationRuntime | null;
  browserDiagnostics?: BrowserDiagnosticsActionRoutes | null;
  browserRecording?: BrowserRecordingRoutes | null;
  designRender?: DaemonDesignRenderRoute | null;
  attachBrowserRecordingToComposer?: (
    input: BrowserRecordingComposerAttachInput,
  ) => Promise<BrowserRecordingComposerAttachResult>;
  localServices?: LocalServicesRuntimeActionRoutes | null;
  simulatorPreview?: SimulatorPreviewRoutes | null;
  peerMediationObservability?: DaemonPeerMediationObservabilityRuntimeActionContext | null;
}>;

export type CreateDaemonRuntimeActionExecutorInput = Readonly<{
  env: ProcessEnvInput;
  /** Resolve at dispatch time so route replacement cannot leave plugin actions stale. */
  resolveRouteOwners: () => DaemonRuntimeActionRouteOwners;
  /** The daemon's cached, synchronous server feature snapshot accessor. */
  resolveServerFeaturesSnapshot: () => CliServerFeaturesSnapshot | undefined;
  /** Existing Machine operation owner observes every admitted Browser open. */
  observeExecution?: HostActionOperationRuntime['observeExecution'];
}>;

export type DaemonRuntimeActionExecutor = RuntimeActionExecute & Readonly<{
  designRender?: DaemonDesignRenderRoute;
}>;

/**
 * The canonical daemon runtime-Action composition. Physical browser ownership chooses the daemon
 * route or the exact mounted UI owner; feature decisions stay with their owning executors.
 */
export function createDaemonRuntimeActionExecutor(
  input: CreateDaemonRuntimeActionExecutorInput,
): DaemonRuntimeActionExecutor {
  const unavailableRuntimeActionExecutor = createUnavailableRuntimeActionExecutor();
  const browserDaemonFeatureGate = createBrowserDaemonFeatureGate({
    env: input.env,
    resolveServerFeaturesSnapshot: input.resolveServerFeaturesSnapshot,
  });
  const localServicesDaemonFeatureGate = createLocalServicesDaemonFeatureGate({
    env: input.env,
    resolveServerFeaturesSnapshot: input.resolveServerFeaturesSnapshot,
  });
  const simulatorDaemonFeatureGate = createSimulatorDaemonFeatureGate({
    env: input.env,
    resolveServerFeaturesSnapshot: input.resolveServerFeaturesSnapshot,
  });

  const execute: RuntimeActionExecute = async (args) => {
    args.context.signal?.throwIfAborted();
    // Native target availability/OS grants and consent have their own canonical owners;
    // browser/server feature bits do not decide native computer-use admission.
    const family = resolveRuntimeActionExecutionFamily(args.actionId);
    if (family === 'computer') {
      const routes = isRuntimeActionExecutorReal(args.actionId) ? input.resolveRouteOwners().computer : undefined;
      return routes ? await routes.dispatch(args.actionId, args.input, args.context, args.hostInternal) : unavailableRuntimeActionExecutor(args);
    }
    switch (family) {
      case 'browser':
        // OS prerequisite recovery is independent of browser availability.
        if (args.actionId !== 'browser.sandbox.install') await browserDaemonFeatureGate.refresh();
        break;
      case 'localServices':
        await localServicesDaemonFeatureGate.refresh();
        break;
      case 'devices.simulator':
        await simulatorDaemonFeatureGate.refresh();
        break;
    }
    args.context.signal?.throwIfAborted();

    const routes = input.resolveRouteOwners();
    if (family === 'peerMediation') {
      if (!routes.peerMediationObservability) return unavailableRuntimeActionExecutor(args);
      return createPeerMediationObservabilityDaemonRuntimeActionExecutor({
        ...routes.peerMediationObservability,
        featurePayload: () => {
          const snapshot = input.resolveServerFeaturesSnapshot();
          return snapshot?.status === 'ready' ? snapshot.features : {};
        },
        fallback: unavailableRuntimeActionExecutor,
      })(args);
    }
    if (family === 'devices.simulator') {
      if (!routes.simulatorPreview) return unavailableRuntimeActionExecutor(args);
      return createSimulatorDaemonRuntimeActionExecutor({
        routes: routes.simulatorPreview,
        featureGate: simulatorDaemonFeatureGate,
      })(args);
    }
    if (family === 'localServices') {
      if (!routes.localServices) return unavailableRuntimeActionExecutor(args);
      return createLocalServicesDaemonRuntimeActionExecutor({
        routes: routes.localServices,
        featureGate: localServicesDaemonFeatureGate,
      })(args);
    }

    const browserRecordingAttachToComposer = (
      routes.browserRecording && routes.attachBrowserRecordingToComposer
    )
      ? createBrowserRecordingAttachToComposer({
          routes: routes.browserRecording,
          attachToComposer: routes.attachBrowserRecordingToComposer,
          resolveInputControl: routes.browserAutomation?.resolveInputControl,
        })
      : undefined;
    const browserRecordingActionRoutes = routes.browserRecording
      ? createBrowserRecordingActionRoutes({ routes: routes.browserRecording })
      : undefined;
    const browserRuntimeActionExecutor = createBrowserDaemonRuntimeActionExecutor({
      ...(routes.browserControl ? { control: routes.browserControl } : {}),
      resolveControl: () => input.resolveRouteOwners().browserControl,
      resolveRunFilmRecorder: () => input.resolveRouteOwners().browserRecording?.beginRunFilm,
      ...(routes.browserContext ? { context: routes.browserContext } : {}),
      ...(routes.browserAutomation ? { automation: routes.browserAutomation } : {}),
      resolveAutomation: () => input.resolveRouteOwners().browserAutomation,
      // Without a current daemon ownership source, an unknown view must never provision Chromium.
      ownsAutomationView: routes.browserUiAutomation?.ownsAutomationView ?? (() => false),
      ...(routes.browserUiAutomation ? { uiAutomation: routes.browserUiAutomation.uiAutomation } : {}),
      ...(routes.provisionBrowserAutomationRuntime
        ? { provisionAutomationRuntime: routes.provisionBrowserAutomationRuntime }
        : {}),
      ...(routes.browserDiagnostics ? { diagnostics: routes.browserDiagnostics } : {}),
      ...(browserRecordingActionRoutes ? { recording: browserRecordingActionRoutes } : {}),
      ...(browserRecordingAttachToComposer ? { recordingAttach: browserRecordingAttachToComposer } : {}),
      featureGate: browserDaemonFeatureGate,
      fallback: unavailableRuntimeActionExecutor,
    });
    // Once dispatched, the owning leaf settles cancellation and effect completion. Admission
    // aborts above must not overwrite an acknowledged or explicitly uncertain owner result.
    return browserRuntimeActionExecutor(args);
  };

  const executeObserved: RuntimeActionExecute = async args => {
    args.context.signal?.throwIfAborted();
    // Route availability changes provisioning, not operation ownership. Approval
    // replay and Session dispatch must observe installed opens through this same
    // runner; an already-observed RPC carries its acceptance port instead.
    if (args.actionId !== 'browser.view.open' || !input.observeExecution
      || args.context.operationAcceptance?.actionId === args.actionId) return await execute(args);
    const context: RpcActionExecutorContext = args.context;
    const observed = await input.observeExecution({ actionId: args.actionId, input: args.input,
      ...(context.actionRequestId ? { actionRequestId: context.actionRequestId } : {}),
      ...(context.defaultSessionId ? { sessionId: context.defaultSessionId } : {}),
      rpcContext: context,
      execute: async operation => {
        // Acceptance returns before installation settles. Keep the admitted
        // requester alive through this operation's actual effect and completion.
        const release = readRequesterAccountActionContext(context.externalActionExecutionAuthorization)?.retain();
        try {
          const result = await execute({ ...args, context: { ...context, ...operation } });
          const failure = ActionExecuteFailureAnswerSchema.safeParse(result);
          if (failure.success) return failure.data;
          const terminal = BrowserCommandDispatchResultV1AnswerSchema.safeParse(result);
          if (!terminal.success) return { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
          // A typed command failure is still the Action's valid result. Retain
          // its completion and retryability facts for callers and bound get readers.
          return { ok: true, result: terminal.data };
        } finally { await release?.(); }
      },
    });
    return observed.ok ? observed.result : observed;
  };
  const designRender: DaemonDesignRenderRoute = async (...args) => {
    const route = input.resolveRouteOwners().designRender;
    if (!route) throw new PluginError({ code: 'design_renderer_unavailable', message: 'The Design renderer is unavailable on this host.' });
    return route(...args);
  };
  return Object.assign(executeObserved, { designRender });
}
