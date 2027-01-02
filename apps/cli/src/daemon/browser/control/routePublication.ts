import { randomUUID } from "node:crypto";
import { invalidateProcessLaunchDiscovery } from "@/processes/launchNotification";
import { join, resolve } from "node:path";
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import type { ActionExecutorContext } from "@happier-dev/protocol";
import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { AppShellActionOutputSchemas } from '@happier-dev/protocol/actions/appShellActionFamily';
import { BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD, BrowserCaptureTargetResultV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import type { ApiMachineClient } from "@/api/apiMachine";
import { createClientActionReverseDispatcher } from "@/session/actions/clientActionReverseDispatch";
import { configuration } from "@/configuration";
import { logger } from "@/ui/logger";
import type { ReadReviewTryItViewFacts } from '@/daemon/workflows/reviewTryItReport';
import { createBrowserDiagnosticsRoutes, type BrowserDiagnosticsRoutes } from "@/daemon/browser/diagnostics/routes";
import { createBrowserDiagnosticsActionRoutes, type BrowserDiagnosticsActionRoutes, type BrowserDiagnosticsInteractionTransport } from "@/daemon/browser/diagnostics/actionRoutes";
import { createBrowserDiagnosticsInteractionTransport } from "@/daemon/browser/diagnostics/interactionTransport";
import { createBrowserDiagnosticsDaemonStore } from "@/daemon/browser/diagnostics/store";
import { createBrowserDaemonControlBroker } from "@/daemon/browser/control/broker";
import { createBrowserDaemonControlRoutes, type BrowserDaemonControlRoutes } from "@/daemon/browser/control/routes";
import type { BrowserCommandScope, BrowserDaemonControlAdapter, BrowserDaemonControlViewIdentity } from "@/daemon/browser/control/types";
import { createExtensionBridgeControlAdapter } from "@/daemon/browser/extensionBridge/extensionBridgeBrokerAdapter";
import type { BrowserSidecarInteractions } from '@/daemon/browser/sidecar/interactions';
import { createExtensionTabHandoff } from '@/daemon/browser/extensionBridge/extensionTabHandoff';
import { createExtensionBridgeActionHandler, type BrowserBridgeActionHandler, type CreateExtensionBridgeActionHandlerInput } from "@/daemon/browser/extensionBridge/extensionBridgeActionHandler";
import { fetchAdmittedSessionBrowserPolicy } from "@/session/transport/http/sessionsHttp";
import { evaluateUserBrowserExtensionPolicyV1 } from "@happier-dev/protocol/browser/policy/v1";
import { captureBrowserContext } from "@/daemon/browser/extensionBridge/captureBrowserContext";
import type { BrowserContextMessagePayloadV1 } from "@happier-dev/protocol/browser/context/v1";
import { ExtensionBridgeTransportError, type ExtensionCdpControlTransport } from "@/daemon/browser/extensionBridge/extensionCdpControlTransport";
import { createBrowserContextRoutes, type BrowserContextRoutes } from "@/daemon/browser/context/routes";
import { createUnavailableBrowserContextSource, type BrowserContextSource } from "@/daemon/browser/context/source";
import { createSidecarCdpBrowserContextSource } from "@/daemon/browser/context/cdp/productSource";
import { createBrowserContextDiagnosticsSummarySource, type BrowserContextDiagnosticsSummarySource } from "@/daemon/browser/context/diagnostics/summary";
import { createSidecarCdpDiagnosticsRuntime } from "@/daemon/browser/sidecar/diagnostics/runtime";
import { createTransferPathAllowanceRegistry } from "@/transfers/targets/createTransferPathAllowanceRegistry";
import { createSessionImageMediaWriter } from "@/session/media/createSessionImageMediaWriter";
import { createBrowserAutomationDaemonService, type BrowserAutomationDaemonService } from "@/daemon/browser/automation/service";
import { createBrowserAutomationRuntimeProvisioner } from "@/daemon/browser/sidecar/provisioning";
import type { ProvisionBrowserAutomationRuntime } from "@/daemon/browser/actions/runtimeActionExecutor";
import { createBrowserAutomationRoutes, type BrowserAutomationRoutes } from "@/daemon/browser/automation/routes";
import { createBrowserAutomationCdpAdapter } from "@/daemon/browser/automation/adapters/cdp";
import type { BrowserAutomationCdpTransport } from "@/daemon/browser/automation/adapters/cdp";
import { createBrowserAutomationOwnerRegistry } from "@/daemon/browser/automation/owners";
import { createControlAdapterAutomationTransport } from "@/daemon/browser/automation/adapters/controlBridge";
import { createBrowserRecordingDaemonRuntime, type BrowserRecordingDaemonRuntime, type BrowserRecordingDaemonRuntimeOptions } from "@/daemon/browser/recording/runtime";
import { resolveBrowserRecordingStartContext as resolveBrowserRecordingStartContextForProducers } from "@/daemon/browser/recording/startContext";
import { createFfmpegBrowserRecordingStreamFrameEncoderFactory } from '@/daemon/recording/ffmpegStreamEncoder';
import { createBrowserRecordingNativeViewCaptureCommand } from "@/daemon/browser/recording/adapters/nativeViewCommand";
import { createBrowserRecordingCdpScreencastTransport } from "@/daemon/browser/recording/adapters/cdpScreencastTransport";
import { createBrowserCdpScreencastProducer } from "@/daemon/browser/capture/cdpScreencast";
import { registerBrowserLiveCapture } from "@/daemon/browser/capture/registration";
import { createDesktopBrowserRecordingNativeViewCaptureTransport, type DesktopBrowserRecordingFrameCaptureInvoke } from "@/daemon/browser/recording/adapters/nativeViewTransport";
import { createReverseDesktopBrowserRecordingNativeViewCaptureInvoke } from "@/daemon/browser/recording/adapters/reverseCaptureInvoke";
import { createDesktopReverseBrowserRecordingCaptureUiCall } from "@/daemon/browser/recording/reverseChannel/desktopReverseCaptureUiCall";
import { createBrowserAutomationReverseDispatcher, createMountedRenderReverseDispatcher } from "@/daemon/browser/automation/reverseDispatch";
import { createDaemonDesignRenderRoute, type DaemonDesignRenderRoute } from "@/daemon/browser/sidecar/designRenderRoute";
import type { BrowserUiAutomationRouteOwner } from "@/daemon/runtimeActionExecutor";
import type { BrowserRecordingRoutes } from "@/daemon/browser/recording/routes";
import type { BrowserProfileStore } from "@/daemon/browser/profiles/store";
import { createConfiguredBrowserProfileStore } from "@/daemon/browser/profiles/configuredStore";
import { createBrowserExtensionService } from "@/daemon/browser/extensions/service";
import { createBrowserProfilePasskeyImporter } from "@/daemon/browser/profiles/importPasskeys";
import { createBrowserProfileCookieImporter } from "@/daemon/browser/profiles/importCookies";
import { createBrowserProfilePasskeyAuthenticator } from "@/daemon/browser/profiles/passkeys";
import type { BrowserSidecarContextCaptureSurface, BrowserSidecarControlAdapterFactory, BrowserSidecarControlAdapterFactoryResult, BrowserSidecarResourceTarget } from "@/daemon/browser/sidecar/controlAdapter";
import { createProductBrowserSidecarControlAdapterFactory } from "@/daemon/browser/sidecar/productSource";
import { createBrowserRequestRulesOwner, type BrowserRequestRulesLifecycle } from "@/daemon/browser/sidecar/requestRulesOwner";
import { createBrowserSessionProfileAccess } from "@/daemon/browser/sidecar/sessionProfileAccess";
import { createBrowserDaemonViewDiscovery, type BrowserDaemonViewDiscovery } from './viewDiscovery';
import { createBrowserDaemonFeatureGate, type BrowserDaemonFeatureGate } from "@/daemon/browser/featureGate";
import type { MachineLiveStreamCaptureRegistry } from "@/daemon/peer/mediation/stream";
import { type CliServerFeaturesSnapshot } from "@/features/serverFeaturesClient";
import type { StoredCredentials } from '@/persistence';
import { createRecordingSessionMediaHost } from '../../recording/sessionMediaHost';
import type { DaemonSessionMutationCustody } from "@/daemon/connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody";

export type DaemonBrowserStoragePurgeOwner = Readonly<{
  store: BrowserProfileStore;
  purgeForSessionDeleted: (sessionId: string) => Promise<void>;
  purgeForLogout: () => Promise<void>;
}>;

export function createBrowserRoutePublication({
  params, runtimeActionRouteProviderTarget, resolveServerFeaturesSnapshot,
  setGuardBrowserResourceOwner, shutdownSignal, readSessionAccountId, sessionAccounts,
}: Readonly<{
  readSessionAccountId: (sessionId: string) => string | null;
  /** Machine core's requester custody: a recording saves with the named Session's own Account custody. */
  sessionAccounts?: Parameters<typeof createRecordingSessionMediaHost>[0]['sessionAccounts'];
  params: Readonly<{
readMachineResourcesPolicy?: import('@/processes/toolIdleTimeouts').MachineResourcesPolicyReader;
machineId: string;
serverId?: string;
credentials: StoredCredentials;
serverBaseUrl: string;
currentMachineHost?: string | null;
currentMachineHomeDir?: string | null;
daemonSessionMutationCustody: Pick<
      DaemonSessionMutationCustody,
      'stageTranscriptEvent' | 'stageTranscriptMessage'
    > &
      Partial<Pick<DaemonSessionMutationCustody, 'stage'>>;
getApiMachineForSessions: () => ApiMachineClient | null;
onBrowserDiagnosticsRoutesReady?: (
      routes: BrowserDiagnosticsRoutes,
    ) => void;
onBrowserRecordingRoutesReady?: (routes: BrowserRecordingRoutes) => void;
onBrowserRecordingRuntimeReady?: (runtime: BrowserRecordingDaemonRuntime | null) => void;
onReviewTryItViewReaderReady?: (read: ReadReviewTryItViewFacts | null) => void;
onBrowserControlRoutesReady?: (routes: BrowserDaemonControlRoutes) => void;
onBrowserViewDiscoveryReady?: (discovery: BrowserDaemonViewDiscovery, bridgeStatus?: Pick<BrowserBridgeActionHandler, 'watchStatus'>) => void;
onBrowserContextRoutesReady?: (routes: BrowserContextRoutes) => void;
onBrowserAutomationRoutesReady?: (routes: BrowserAutomationRoutes) => void;
liveStreamCaptureRegistry?: MachineLiveStreamCaptureRegistry;
browserSidecarControlAdapterFactory?: BrowserSidecarControlAdapterFactory;
browserDaemonFeatureGate?: BrowserDaemonFeatureGate;
browserContextSourceFactory?: (
      input: Readonly<{ machineId: string }>,
    ) => BrowserContextSource;
resolveBrowserRecordingStartContext?: BrowserRecordingDaemonRuntimeOptions['resolveStartContext'];
browserRecordingStreamFrameEncoderFactory?: BrowserRecordingDaemonRuntimeOptions['streamFrameEncoderFactory'];
browserRecordingNativeViewCapture?: BrowserRecordingDaemonRuntimeOptions['nativeViewCapture'];
desktopBrowserRecordingNativeViewCaptureInvoke?: DesktopBrowserRecordingFrameCaptureInvoke;
onBrowserStoragePurgeOwnerReady?: (
      owner: DaemonBrowserStoragePurgeOwner,
    ) => void;
extensionBridge?: ExtensionCdpControlTransport;
extensionBridgeCustodianAccountId?: string;
onExtensionBridgeCapture?: CreateExtensionBridgeActionHandlerInput['onCaptureAccepted'];
deliverExtensionBridgeSessionComposerCapture?: (input: Readonly<{
  sessionId: string;
  capture: Parameters<NonNullable<CreateExtensionBridgeActionHandlerInput['onCaptureAccepted']>>[0];
}>) => Promise<void> | void;
deliverExtensionBridgeSideChatCapture?: CreateExtensionBridgeActionHandlerInput['onCaptureAccepted'];
processEnv: NodeJS.ProcessEnv;
}>;
  runtimeActionRouteProviderTarget: Readonly<{
setBrowserDaemonControlRoutesProvider?: (
      provider: (() => BrowserDaemonControlRoutes | null) | null,
    ) => void;
setBrowserDaemonContextRoutesProvider?: (
      provider: (() => BrowserContextRoutes | null) | null,
    ) => void;
setBrowserDaemonAutomationRoutesProvider?: (
      provider: (() => BrowserAutomationRoutes | null) | null,
    ) => void;
setBrowserUiAutomationProvider?: (
      provider: (() => BrowserUiAutomationRouteOwner | null) | null,
    ) => void;
setBrowserDiagnosticsActionRoutesProvider?: (
      provider: (() => BrowserDiagnosticsActionRoutes | null) | null,
    ) => void;
setBrowserRecordingRoutesProvider?: (
      provider: (() => BrowserRecordingRoutes | null) | null,
    ) => void;
setDesignRenderRouteProvider?: (provider: (() => DaemonDesignRenderRoute | null) | null) => void;
setBrowserRecordingComposerAttachHandler?: (handler: BrowserRecordingDaemonRuntime['attachToComposer'] | undefined) => void;
}>;
  resolveServerFeaturesSnapshot: () => Promise<CliServerFeaturesSnapshot | undefined> | CliServerFeaturesSnapshot | undefined;
  setGuardBrowserResourceOwner: (owner: Pick<Extract<BrowserSidecarControlAdapterFactoryResult, { ok: true }>, 'adapter' | 'readProcessRoots' | 'readResourceTargets'>) => void;
  shutdownSignal: AbortSignal;
}>): Readonly<{
    refreshBrowserRouteOwners: () => Promise<void>;
    publishBrowserRouteOwners: () => void;
    provisionBrowserAutomationRuntime: ProvisionBrowserAutomationRuntime;
    publishDesignRenderRoute: () => void;
    retire: () => void;
    dispose: () => Promise<void>;
    releaseBrowserForEndedRunner: (sessionId: string) => Promise<void>;
    subscribeSimulatorRecordingChanges: (sourceId: string, listener: () => void) => () => void;
    endSimulatorRecordingsForStoppedSession: (sessionId: string) => Promise<void>;
    purgeBrowserStorageForSessionDeleted: (sessionId: string) => Promise<void>;
    purgeBrowserStorageForLogout: () => Promise<void>;
    purgeBrowserStorageForRoleDeactivation: () => Promise<void>;
}> {
  let controlRuntimeResourcesDisposed = false;
  // OWNER-GATE: one daemon-boundary browser feature gate. The first startup pass keeps the daemon
  // fail-closed when the server feature snapshot is unavailable; the returned
  // refreshBrowserRouteOwners() method re-runs the SAME gate/producer construction after the
  // central server-features store recovers (for example after machine-registration retry).
  const browserDaemonFeatureGate =
    params.browserDaemonFeatureGate ??
    createBrowserDaemonFeatureGate({
      env: params.processEnv,
      resolveServerFeaturesSnapshot,
      onError: (error) => {
        logger.debug(
          '[DAEMON RUN] Browser daemon feature gate refresh failed (non-fatal)',
          error,
        );
      },
    });
  const browserDiagnosticsStore = createBrowserDiagnosticsDaemonStore({
    machineId: params.machineId,
  });
  // SB-G: the offline-diagnostics summaries read the store on demand instead of retaining a second
  // copy of the same redacted event stream under the same view key. The store is the one retainer,
  // so a view's diagnostics are pruned exactly once by the bridge's view-close / session-close
  // clears (BRW-6 purge posture) and the two buffers cannot diverge.
  const browserContextDiagnosticsSummarySource: BrowserContextDiagnosticsSummarySource =
    createBrowserContextDiagnosticsSummarySource({
      store: browserDiagnosticsStore,
    });
  let browserDiagnosticsRoutes: BrowserDiagnosticsRoutes | null = null;
  // DEV-5 / DIAG-INTERACTION: the `browser.diagnostics.*` runtime-action route owner. snapshot/clear
  // are backed by the live daemon diagnostics store; the interactive verbs (pause/resume/eval/
  // getProperties/releaseObjectGroup/elementPicker) ride the live sidecar CDP interaction transport
  // when the managed-Chromium sidecar exposes one (constructed below, next to the offline-diagnostics
  // runtime, over the SAME live transport + view bindings). Absent ⇒ the interaction verbs stay
  // honestly fail-closed (`browser_diagnostics_route_unavailable`, never a fake success). The route
  // owner is assembled AFTER the sidecar block so it can carry the interaction transport.
  let browserDiagnosticsInteractionTransport: BrowserDiagnosticsInteractionTransport | null =
    null;
  let browserDiagnosticsActionRoutes: BrowserDiagnosticsActionRoutes | null =
    null;
  let browserDiagnosticsActionRoutesHasInteraction = false;
  const browserControlBroker = createBrowserDaemonControlBroker();
  const readExtensionBridgeSessionPolicy = (sessionId: string, signal?: AbortSignal) =>
    fetchAdmittedSessionBrowserPolicy({
      token: params.credentials.token,
      serverHttpBaseUrl: params.serverBaseUrl,
      sessionId,
      signal: signal ? AbortSignal.any([shutdownSignal, signal]) : shutdownSignal,
    });
  const browserAutomationOwners = createBrowserAutomationOwnerRegistry();
  const resolveBrowserInputControl = (
    view: Readonly<{ browserSessionId: string; viewId: string }>,
  ) => browserAutomationOwners.getInputControl(view);
  const extensionBridgeControlAdapter = params.extensionBridge
    ? createExtensionBridgeControlAdapter({
        bridge: params.extensionBridge,
        ...(params.extensionBridgeCustodianAccountId
          ? { custodianAccountId: params.extensionBridgeCustodianAccountId }
          : {}),
        featureGate: browserDaemonFeatureGate,
        readSessionBrowserPolicy: readExtensionBridgeSessionPolicy,
        resolveInputControl: resolveBrowserInputControl,
        restoreConfidentiality: browserAutomationOwners.restoreConfidentiality,
        ownsView: (view) => browserControlBroker.ownsView(view),
      })
    : null;
  const extensionBridgeClientActionDispatch = createClientActionReverseDispatcher(
    () => params.getApiMachineForSessions(),
  );

  function buildExtensionBridgeReverseContext(signal = shutdownSignal): ActionExecutorContext {
    return {
      surface: 'ui',
      authority: 'account_automation',
      ...(params.extensionBridgeCustodianAccountId
        ? { runtimeAccountId: params.extensionBridgeCustodianAccountId }
        : {}),
      ...(params.serverId ? { serverId: params.serverId } : {}),
      signal,
    };
  }

  const unregisterExtensionTabHandoff = params.extensionBridge?.setTabHandoff(createExtensionTabHandoff({
    machineId: params.machineId, context: buildExtensionBridgeReverseContext(), dispatch: extensionBridgeClientActionDispatch,
  }));

  async function resolveActiveCaptureTarget(signal: AbortSignal): Promise<{ sessionId: string; clientId: string } | undefined> {
    const client = params.getApiMachineForSessions();
    const principalAccountId = params.extensionBridgeCustodianAccountId;
    if (!client) throw new ExtensionBridgeTransportError('adapter_unavailable', "Happier isn't reachable. Open Happier, then capture again.");
    if (signal.aborted) throw new ExtensionBridgeTransportError('request_aborted', 'Browser capture was cancelled.');
    if (!principalAccountId) return undefined;
    const response = await client.callConnectedClientRpc(BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD, { v: 1 }, {
      principalAccountId, answeringClient: { requireSingle: true }, timeoutMs: null, signal,
    });
    if (!response.ok) {
      if (signal.aborted) {
        throw new ExtensionBridgeTransportError('request_aborted', 'Browser capture was cancelled.');
      }
      if (response.errorCode === RPC_ERROR_CODES.CLIENT_AMBIGUOUS) {
        throw new ExtensionBridgeTransportError('capture_target_unavailable',
          'More than one Happier app can receive this capture. Open the Session in one app, then capture again.');
      }
      throw new ExtensionBridgeTransportError('adapter_unavailable', "Happier isn't reachable. Open Happier, then capture again.");
    }
    if (!response.answeringClientId) return undefined;
    const target = BrowserCaptureTargetResultV1Schema.safeParse(response.result);
    return target.success && target.data.sessionId ? { sessionId: target.data.sessionId, clientId: response.answeringClientId } : undefined;
  }

  const sideChatTargetUnavailable = 'No open Side Chat target is available for capture delivery.';

  async function resolveOpenSideChatTarget(signal: AbortSignal): Promise<{ sessionId: string; clientId: string } | undefined | ActionExecuteFailure> {
    if (!params.getApiMachineForSessions()) {
      throw new ExtensionBridgeTransportError('adapter_unavailable', "Happier isn't reachable. Open Happier, then capture again.");
    }
    let clientId: string | undefined;
    const outcome = await extensionBridgeClientActionDispatch({
      actionId: 'ui.side_chat.list',
      input: {},
      context: buildExtensionBridgeReverseContext(signal),
      onAnsweringClient: id => { clientId = id; },
    });
    if (!outcome.ok) return outcome;
    const list = AppShellActionOutputSchemas['ui.side_chat.list'].parse(outcome.result);
    if (!clientId) return { ok: false, errorCode: 'client_not_available', error: sideChatTargetUnavailable };
    if (list.status === 'unavailable' && list.reason === 'side_chat_unmounted') return undefined;
    if (list.status !== 'ready' || !('chats' in list)) {
      return { ok: false, errorCode: 'capture_target_unavailable', error: sideChatTargetUnavailable };
    }
    const preferred = list.chats.find(chat => chat.focused) ?? list.chats[0];
    return preferred && { sessionId: preferred.target.sessionId, clientId };
  }

  async function openSideChatForCapture(
    target: { sessionId: string; clientId?: string } | { browserContext: BrowserContextMessagePayloadV1 },
    signal: AbortSignal,
  ): Promise<{ status: 'applied' | 'unmounted'; clientId?: string } | ActionExecuteFailure> {
    const serverId = params.serverId?.trim();
    if ('sessionId' in target && !serverId) {
      return { ok: false, errorCode: 'capture_target_unavailable', error: sideChatTargetUnavailable };
    }
    let clientId = 'clientId' in target ? target.clientId : undefined;
    const outcome = await extensionBridgeClientActionDispatch({
      actionId: 'ui.side_chat.open',
      input: 'sessionId' in target
        ? {
          ...(target.clientId ? { clientId: target.clientId } : {}),
          target: { serverId, sessionId: target.sessionId },
        }
        : { fresh: true, browserContext: target.browserContext },
      context: buildExtensionBridgeReverseContext(signal),
      ...('sessionId' in target && !clientId ? { onAnsweringClient: (id: string) => { clientId = id; } } : {}),
    });
    if (!outcome.ok) return outcome;
    const result = AppShellActionOutputSchemas['ui.side_chat.open'].parse(outcome.result);
    if (result.status === 'unavailable' && result.reason !== 'side_chat_unmounted') {
      return { ok: false, errorCode: result.reason ?? 'capture_target_unavailable', error: sideChatTargetUnavailable };
    }
    if ('sessionId' in target && !clientId) {
      return { ok: false, errorCode: 'client_not_available', error: sideChatTargetUnavailable };
    }
    return { status: result.status === 'applied' ? 'applied' : 'unmounted', ...(clientId ? { clientId } : {}) };
  }

  async function deliverCaptureToSessionDraft(
    sessionId: string, browserContext: BrowserContextMessagePayloadV1, destinationLabel: string, signal: AbortSignal, clientId?: string,
  ): Promise<ActionExecuteFailure | void> {
    const outcome = await extensionBridgeClientActionDispatch({
      actionId: 'session.draft.append',
      input: { sessionId, browserContext, ...(clientId ? { clientId } : {}) },
      // The authorized destination is in the Action input, independent of the Session the App currently shows.
      context: buildExtensionBridgeReverseContext(signal),
    });
    if (!outcome.ok) return outcome;
    const result = AppShellActionOutputSchemas['session.draft.append'].parse(outcome.result);
    if (result.status !== 'appended') {
      throw new ExtensionBridgeTransportError('capture_target_unavailable', `${destinationLabel} composer is unavailable for capture delivery.`);
    }
  }

  async function requireExtensionCaptureTarget(sessionId: string, scope?: BrowserCommandScope): Promise<void> {
    const owner = readSessionAccountId(sessionId);
    if (owner && params.extensionBridgeCustodianAccountId && owner !== params.extensionBridgeCustodianAccountId) {
      throw new ExtensionBridgeTransportError('permission_denied', 'Capture target Session does not belong to the Machine custodian account.');
    }
    // The signed Action already admitted this exact Session. Native Host ingress
    // and captures whose destination was resolved here use the existing Home Session read.
    if (scope?.sessionBrowserPolicy?.sessionId === sessionId) return;
    let policy;
    try {
      policy = await readExtensionBridgeSessionPolicy(sessionId, scope?.signal);
    } catch (error) {
      if (scope?.signal?.aborted || shutdownSignal.aborted) {
        throw new ExtensionBridgeTransportError('request_aborted', 'Browser capture was cancelled.');
      }
      throw new ExtensionBridgeTransportError('capture_target_unavailable',
        error instanceof Error ? error.message : 'Capture target Session policy is unavailable.');
    }
    if (!policy) throw new ExtensionBridgeTransportError('capture_target_unavailable', 'Capture target Session policy is unavailable.');
    const decision = evaluateUserBrowserExtensionPolicyV1(policy.userBrowserExtension, 'capture');
    if (!decision.allowed) throw new ExtensionBridgeTransportError('permission_denied', decision.message);
  }

  const extensionBridgeCaptureSink: CreateExtensionBridgeActionHandlerInput['onCaptureAccepted'] =
    async (capture, scope) => {
      const browserContext = captureBrowserContext(capture);
      if (params.onExtensionBridgeCapture) {
        if (capture.sessionId) await requireExtensionCaptureTarget(capture.sessionId, scope);
        await params.onExtensionBridgeCapture(capture, scope);
        return;
      }
      const signal = scope?.signal ? AbortSignal.any([shutdownSignal, scope.signal]) : shutdownSignal;
      if (capture.destination === 'side_chat' && capture.newSideChat === true && !capture.sessionId?.trim()
        && !params.deliverExtensionBridgeSideChatCapture) {
        const result = await openSideChatForCapture({ browserContext }, signal);
        if ('ok' in result) return result;
        if (result.status === 'applied') return;
        // A known missing Side Chat host leaves the capture unconsumed. Use the ordinary Session route.
      } else if (capture.destination === 'side_chat') {
        const explicitSessionId = capture.sessionId?.trim();
        if (explicitSessionId) await requireExtensionCaptureTarget(explicitSessionId, scope);
        if (params.deliverExtensionBridgeSideChatCapture) {
          await params.deliverExtensionBridgeSideChatCapture(capture);
          return;
        }
        const openTarget = explicitSessionId ? undefined : await resolveOpenSideChatTarget(signal);
        if (openTarget) {
          if ('ok' in openTarget) return openTarget;
          await requireExtensionCaptureTarget(openTarget.sessionId, scope);
          return deliverCaptureToSessionDraft(openTarget.sessionId, browserContext, 'Side Chat', signal, openTarget.clientId);
        }

        const target: { sessionId: string; clientId?: string } | undefined = explicitSessionId ? { sessionId: explicitSessionId } : await resolveActiveCaptureTarget(signal);
        if (!target) {
          throw new ExtensionBridgeTransportError('capture_target_unavailable', sideChatTargetUnavailable);
        }
        if (!explicitSessionId) await requireExtensionCaptureTarget(target.sessionId, scope);
        const result = await openSideChatForCapture(target, signal);
        if ('ok' in result) return result;
        return deliverCaptureToSessionDraft(target.sessionId, browserContext, 'Side Chat', signal, result.clientId);
      }

      const explicitSessionId = capture.sessionId?.trim();
      const target = explicitSessionId ? undefined : await resolveActiveCaptureTarget(signal);
      const targetSessionId = explicitSessionId || target?.sessionId;
      if (!targetSessionId) {
        throw new ExtensionBridgeTransportError('capture_target_unavailable', "Open the Session in Happier's main window, close other Session windows, then capture again.");
      }
      await requireExtensionCaptureTarget(targetSessionId, scope);
      if (params.deliverExtensionBridgeSessionComposerCapture) {
        await params.deliverExtensionBridgeSessionComposerCapture({ sessionId: targetSessionId, capture });
        return;
      }
      return deliverCaptureToSessionDraft(targetSessionId, browserContext, 'Active session', signal, target?.clientId);
    };
  const extensionBridgeActionHandler = params.extensionBridge
    ? createExtensionBridgeActionHandler({
        bridge: params.extensionBridge,
        ...(params.extensionBridgeCustodianAccountId
          ? { custodianAccountId: params.extensionBridgeCustodianAccountId }
          : {}),
        ...(extensionBridgeControlAdapter
          ? { adapter: extensionBridgeControlAdapter }
          : {}),
        featureGate: browserDaemonFeatureGate,
        processEnv: params.processEnv,
        readSessionBrowserPolicy: readExtensionBridgeSessionPolicy,
        onCaptureAccepted: extensionBridgeCaptureSink,
      })
    : null;
  const unregisterExtensionBridgeControlAdapter = extensionBridgeControlAdapter
    ? browserControlBroker.registerAdapter(extensionBridgeControlAdapter)
    : null;
  let browserSidecarContextCapture: BrowserSidecarContextCaptureSurface | null =
    null;
  const getActiveContextCaptureSurfaces =
    (): readonly BrowserSidecarContextCaptureSurface[] => {
      const surfaces: BrowserSidecarContextCaptureSurface[] = [];
      if (browserSidecarContextCapture) surfaces.push(browserSidecarContextCapture);
      if (extensionBridgeControlAdapter?.contextCapture) {
        surfaces.push(extensionBridgeControlAdapter.contextCapture);
      }
      return surfaces;
    };
  // A view shown in the person's Chrome reads from there, as its commands already do.
  const getViewContextCaptureSurfaces = (view: BrowserDaemonControlViewIdentity) =>
    extensionBridgeControlAdapter?.ownsView(view)
      ? [extensionBridgeControlAdapter.contextCapture]
      : getActiveContextCaptureSurfaces();
  const contextCaptureTargetOwners = new Map<
    string,
    BrowserSidecarContextCaptureSurface
  >();
  const compositeCdpEventListeners = new Set<
    Parameters<NonNullable<BrowserSidecarContextCaptureSurface['subscribeCdpEvents']>>[0]
  >();
  const compositeViewLifecycleListeners = new Set<
    Parameters<NonNullable<BrowserSidecarContextCaptureSurface['subscribeViewLifecycle']>>[0]
  >();
  const compositeSurfaceUnsubs = new Set<() => void>();
  const attachedCompositeSurfaces = new WeakSet<BrowserSidecarContextCaptureSurface>();
  const compositeInteractionListeners = new Set<Parameters<BrowserSidecarInteractions['subscribe']>[0]>();
  const resolveViewInteractions = (view: BrowserDaemonControlViewIdentity) => getViewContextCaptureSurfaces(view)
    .find(surface => surface.resolvePageHandle(view) !== null)?.interactions;

  function attachSurfaceToCompositeStreams(surface: BrowserSidecarContextCaptureSurface | null): void {
    if (!surface || attachedCompositeSurfaces.has(surface)) return;
    attachedCompositeSurfaces.add(surface);
    const unsubCdp = surface.subscribeCdpEvents?.((event) => {
      for (const listener of [...compositeCdpEventListeners]) {
        try {
          listener(event);
        } catch {
          // Non-fatal listener isolation.
        }
      }
    });
    if (unsubCdp) compositeSurfaceUnsubs.add(unsubCdp);
    const unsubLifecycle = surface.subscribeViewLifecycle?.((event) => {
      const other = getActiveContextCaptureSurfaces().find(candidate =>
        candidate !== surface && candidate.resolvePageHandle(event) !== null);
      // The old publisher stays live while a destination is opening. A failed
      // destination can drop its tentative binding without retiring that source.
      if (other && !event.transferred && (event.type === 'bound' || !event.sourceDestroyed)) return;
      for (const listener of [...compositeViewLifecycleListeners]) {
        try {
          listener(event);
          if (other) listener({ type: 'bound', browserSessionId: event.browserSessionId, viewId: event.viewId });
        } catch {
          // Non-fatal listener isolation.
        }
      }
    });
    if (unsubLifecycle) compositeSurfaceUnsubs.add(unsubLifecycle);
    const unsubscribeInteractions = surface.interactions?.subscribe((view) => {
      for (const listener of compositeInteractionListeners) listener(view);
    });
    if (unsubscribeInteractions) compositeSurfaceUnsubs.add(unsubscribeInteractions);
  }

  attachSurfaceToCompositeStreams(extensionBridgeControlAdapter?.contextCapture ?? null);

  const compositeContextCapture: BrowserSidecarContextCaptureSurface = {
    interactions: {
      getState: view => resolveViewInteractions(view)?.getState(view) ?? null,
      subscribe(listener) {
        compositeInteractionListeners.add(listener);
        return () => { compositeInteractionListeners.delete(listener); };
      },
      async execute(request) {
        return await resolveViewInteractions(request)?.execute(request) ?? { ok: false, errorCode: 'runtime_unavailable' };
      },
      async stageUpload(view, files) {
        const owner = resolveViewInteractions(view);
        if (!owner) throw new Error('Browser view is closed');
        return await owner.stageUpload(view, files);
      },
      async dispose() { compositeInteractionListeners.clear(); },
    },
    transport: {
      dispatchPageCommand: (cmd) => {
        const owner =
          contextCaptureTargetOwners.get(cmd.targetId) ??
          getActiveContextCaptureSurfaces()[0];
        if (!owner) {
          return Promise.reject(
            new Error('No browser context capture transport is available.'),
          );
        }
        return owner.transport.dispatchPageCommand(cmd);
      },
      dispatchBrowserCommand: (cmd) => {
        const owner = getActiveContextCaptureSurfaces().find(
          (surface) => surface.transport.dispatchBrowserCommand,
        );
        if (!owner?.transport.dispatchBrowserCommand) {
          return Promise.reject(
            new Error('No browser CDP transport supports browser commands.'),
          );
        }
        return owner.transport.dispatchBrowserCommand(cmd);
      },
      openPage: (cmd) => {
        const owner = getActiveContextCaptureSurfaces().find(
          (surface) => surface.transport.openPage,
        );
        if (!owner?.transport.openPage) {
          return Promise.reject(
            new Error('No browser CDP transport supports openPage.'),
          );
        }
        return owner.transport.openPage(cmd);
      },
    },
    resolvePageHandle: (view) => {
      for (const surface of getViewContextCaptureSurfaces(view)) {
        const handle = surface.resolvePageHandle(view);
        if (handle) {
          contextCaptureTargetOwners.set(handle.targetId, surface);
          return handle;
        }
      }
      return null;
    },
    resolveProfile: (view) => {
      for (const surface of getViewContextCaptureSurfaces(view)) {
        const profile = surface.resolveProfile?.(view);
        if (profile) return profile;
      }
      return null;
    },
    resolveViewportOwner: (view) => {
      for (const surface of getViewContextCaptureSurfaces(view)) {
        const owner = surface.resolveViewportOwner?.(view);
        if (owner) return owner;
      }
      return undefined;
    },
    resolveNativeObservation: (view) => {
      for (const surface of getViewContextCaptureSurfaces(view)) {
        const observation = surface.resolveNativeObservation?.(view);
        if (observation) return observation;
      }
      return undefined;
    },
    getNavigationEvent: (view) => {
      for (const surface of getViewContextCaptureSurfaces(view)) {
        const event = surface.getNavigationEvent?.(view);
        if (event) return event;
      }
      return null;
    },
    getNavigationState: (view) => {
      for (const surface of getViewContextCaptureSurfaces(view)) {
        const state = surface.getNavigationState?.(view);
        if (state) return state;
      }
      return null;
    },
    getDocumentLoaderId: (view) => {
      for (const surface of getViewContextCaptureSurfaces(view)) {
        const loaderId = surface.getDocumentLoaderId?.(view);
        if (loaderId !== undefined) return loaderId;
      }
      return undefined;
    },
    awaitInitialDocument: async (view) => {
      for (const surface of getViewContextCaptureSurfaces(view)) {
        if (surface.awaitInitialDocument) return surface.awaitInitialDocument(view);
      }
      return 'committed';
    },
    subscribeCdpEvents: (listener) => {
      attachSurfaceToCompositeStreams(browserSidecarContextCapture);
      attachSurfaceToCompositeStreams(extensionBridgeControlAdapter?.contextCapture ?? null);
      compositeCdpEventListeners.add(listener);
      return () => {
        compositeCdpEventListeners.delete(listener);
      };
    },
    subscribeViewLifecycle: (listener) => {
      attachSurfaceToCompositeStreams(browserSidecarContextCapture);
      attachSurfaceToCompositeStreams(extensionBridgeControlAdapter?.contextCapture ?? null);
      compositeViewLifecycleListeners.add(listener);
      return () => {
        compositeViewLifecycleListeners.delete(listener);
      };
    },
    subscribeBrowserEvents: (listener) => {
      const unsubscribers = getActiveContextCaptureSurfaces()
        .map((surface) => surface.subscribeBrowserEvents?.(listener))
        .filter((unsub): unsub is () => void => Boolean(unsub));
      return () => {
        for (const unsub of unsubscribers) unsub();
      };
    },
  };
  const brokerAutomationAdapter: BrowserDaemonControlAdapter = {
    adapterKind: 'chromiumSidecar',
    ownsView: (view) => browserControlBroker.ownsView(view),
    listViews: (browserSessionId, scope) =>
      browserControlBroker.listViews(browserSessionId, scope),
    supportsOpenView: () => false,
    dispatchCommand: (command, scope) =>
      browserControlBroker.dispatchCommand(command, scope),
  };
  const browserViewDiscovery = createBrowserDaemonViewDiscovery({ broker: browserControlBroker,
    captureRegistry: params.liveStreamCaptureRegistry });
  let browserAutomationCdpTransport: BrowserAutomationCdpTransport | null =
    null;
  const browserUiAutomation: BrowserUiAutomationRouteOwner = {
    ownsAutomationView: browserControlBroker.ownsView,
    uiAutomation: createBrowserAutomationReverseDispatcher({
      getMachineClient: params.getApiMachineForSessions,
    }),
  };
  runtimeActionRouteProviderTarget.setBrowserUiAutomationProvider?.(
    () => browserUiAutomation,
  );
  let unregisterBrowserSidecarControlAdapter: (() => void) | null = null;
  let disposeBrowserSidecarControlAdapter: (() => void | Promise<void>) | null =
    null;
  let stopBrowserSidecarSession: ((browserSessionId: string) => Promise<void>) | undefined;
  let browserSidecarRequestRulesLifecycle: BrowserRequestRulesLifecycle | undefined;
  let readBrowserResourceTargets: () => readonly BrowserSidecarResourceTarget[] = () => [];
  let renderFiniteBatch: Extract<BrowserSidecarControlAdapterFactoryResult, { ok: true }>['renderFiniteBatch'];
  let browserProfilePasskeys: ReturnType<typeof createBrowserProfilePasskeyAuthenticator> | null = null;
  let browserSidecarDiagnosticsRuntime: ReturnType<typeof createSidecarCdpDiagnosticsRuntime> | null = null;
  let browserControlRoutes: BrowserDaemonControlRoutes | null = null;
  let browserContextRoutes: BrowserContextRoutes | null = null;
  let browserAutomationRoutes: BrowserAutomationRoutes | null = null;
  let disposeBrowserAutomationService: (() => void) | null = null;
  let browserAutomationServiceForCapture: BrowserAutomationDaemonService | null =
    null;
  const browserCdpScreencastProducer = createBrowserCdpScreencastProducer({
    contextCapture: compositeContextCapture,
    resolveInputControl: resolveBrowserInputControl,
  });
  const browserLiveCaptureRegistration = params.liveStreamCaptureRegistry
    ? registerBrowserLiveCapture({
        registry: params.liveStreamCaptureRegistry,
        contextCapture: compositeContextCapture,
        producer: browserCdpScreencastProducer,
        automation: () => browserAutomationServiceForCapture,
        resolveInputControl: resolveBrowserInputControl,
        recordings: () => browserRecordingRuntime?.service ?? null,
      })
    : null;
  let browserRecordingRuntime: BrowserRecordingDaemonRuntime | null = null;
  params.onReviewTryItViewReaderReady?.(async (view, options) => {
    const viewport = compositeContextCapture.resolveViewportOwner?.(view)?.getViewport(view);
    const recorder = browserRecordingRuntime;
    if (options?.finishRecording && recorder) {
      await recorder.service.endActiveRecordings(recording =>
        recording.captureKind === 'cdpScreencast' && recording.browserSessionId === view.browserSessionId
        && recording.viewId === view.viewId && recorder.readMediaSessionId(recording.recordingId) === view.browserSessionId,
      'save');
    }
    return {
      ...(viewport ? { viewport: { width: viewport.width, height: viewport.height } } : {}),
      actions: browserAutomationServiceForCapture?.readReviewActions(view) ?? [],
      recordings: recorder?.service.listRecordingsForView(view).map(recording => {
        const sessionId = recorder.readMediaSessionId(recording.recordingId);
        const mediaRef = sessionId === view.browserSessionId ? recording.mediaRef : undefined;
        return {
          recordingId: recording.recordingId,
          coverage: mediaRef ? recording.outcomeReason === 'user_stopped' ? 'complete' : 'partial' : 'unavailable',
          // A recording stopped as asked has nothing to explain.
          ...(recording.outcomeReason && recording.outcomeReason !== 'user_stopped' ? { outcomeReason: recording.outcomeReason } : {}),
          ...(mediaRef ? { sessionId, mediaRef } : {}),
          durationMs: recording.durationMs,
          chapters: recording.actionChapters.filter(chapter => chapter.requesterClass === 'agent'),
        };
      }) ?? [],
    };
  });
  let unsubscribeRecordingChanges: (() => void) | undefined;
  const simulatorRecordingObservers = new Set<(sourceId: string) => void>();
  const subscribeSimulatorRecordingChanges = (sourceId: string, listener: () => void): (() => void) => {
    const observe = (changedSourceId: string) => { if (changedSourceId === sourceId) listener(); };
    simulatorRecordingObservers.add(observe);
    return () => { simulatorRecordingObservers.delete(observe); };
  };
  let browserControlRoutesPublished = false;
  let browserContextRoutesPublished = false;
  let browserAutomationRoutesPublished = false;
  let browserDiagnosticsRoutesPublished = false;
  let browserRecordingRoutesPublished = false;
  let refreshBrowserRouteOwnersInFlight: Promise<void> | null = null;
  const publishBrowserRouteOwners = (): void => {
    if (browserControlRoutes && !browserControlRoutesPublished) {
      browserControlRoutesPublished = true;
      runtimeActionRouteProviderTarget.setBrowserDaemonControlRoutesProvider?.(
        () => browserControlRoutes,
      );
      params.onBrowserControlRoutesReady?.(browserControlRoutes);
    }
    if (browserContextRoutes && !browserContextRoutesPublished) {
      browserContextRoutesPublished = true;
      runtimeActionRouteProviderTarget.setBrowserDaemonContextRoutesProvider?.(
        () => browserContextRoutes,
      );
      params.onBrowserContextRoutesReady?.(browserContextRoutes);
    }
    if (browserAutomationRoutes && !browserAutomationRoutesPublished) {
      browserAutomationRoutesPublished = true;
      runtimeActionRouteProviderTarget.setBrowserDaemonAutomationRoutesProvider?.(
        () => browserAutomationRoutes,
      );
      params.onBrowserAutomationRoutesReady?.(browserAutomationRoutes);
    }
    if (browserDiagnosticsRoutes && !browserDiagnosticsRoutesPublished) {
      browserDiagnosticsRoutesPublished = true;
      params.onBrowserDiagnosticsRoutesReady?.(browserDiagnosticsRoutes);
    }
    if (browserDiagnosticsActionRoutes) {
      runtimeActionRouteProviderTarget.setBrowserDiagnosticsActionRoutesProvider?.(
        () => browserDiagnosticsActionRoutes,
      );
    }
    if (browserRecordingRuntime && !browserRecordingRoutesPublished) {
      const browserRecordingRoutes = browserRecordingRuntime.routes;
      browserRecordingRoutesPublished = true;
      runtimeActionRouteProviderTarget.setBrowserRecordingRoutesProvider?.(
        () => browserRecordingRoutes,
      );
      runtimeActionRouteProviderTarget.setBrowserRecordingComposerAttachHandler?.(browserRecordingRuntime.attachToComposer);
      params.onBrowserRecordingRoutesReady?.(browserRecordingRoutes);
    }
  };
  const refreshBrowserRouteOwners = async (): Promise<void> => {
    if (controlRuntimeResourcesDisposed || shutdownSignal.aborted) return;
    if (refreshBrowserRouteOwnersInFlight)
      return refreshBrowserRouteOwnersInFlight;
    refreshBrowserRouteOwnersInFlight = (async () => {
      await browserDaemonFeatureGate.refresh();
      if (controlRuntimeResourcesDisposed || shutdownSignal.aborted) return;
      const browserDiagnosticsEnabled = browserDaemonFeatureGate.isEnabled(
        'browser.diagnostics',
      );
      if (browserDiagnosticsEnabled && !browserDiagnosticsRoutes) {
        browserDiagnosticsRoutes = createBrowserDiagnosticsRoutes({
          store: browserDiagnosticsStore,
          readRequestDetail: async request => browserSidecarDiagnosticsRuntime?.readRequestDetail(request)
            ?? { status: 'unavailable', reason: 'unsupported_engine' },
        });
      }
      if (
        browserDiagnosticsEnabled &&
        (!browserDiagnosticsActionRoutes ||
          (browserDiagnosticsInteractionTransport &&
            !browserDiagnosticsActionRoutesHasInteraction))
      ) {
        browserDiagnosticsActionRoutes = createBrowserDiagnosticsActionRoutes({
          store: browserDiagnosticsStore,
          ...(browserDiagnosticsInteractionTransport
            ? { interaction: browserDiagnosticsInteractionTransport }
            : {}),
        });
        browserDiagnosticsActionRoutesHasInteraction = Boolean(
          browserDiagnosticsInteractionTransport,
        );
      }

      const browserSidecarEnabled =
        browserDaemonFeatureGate.isEnabled('browser.sidecar');
      // E2-F1: this gate used to also require `params.resolveBrowserUseAllowed?.() === true`,
      // a browser-use consent hook that NO production caller has ever passed — `git log -S`
      // over the whole repository history finds it only inside this file and its own test. It
      // was therefore permanently `false`, and this block holds the sole
      // `browserControlBroker.registerAdapter` call plus the only assignments of
      // `browserControlRoutes` / `browserContextRoutes` / `browserAutomationRoutes`, so no
      // agent could ever reach a daemon browser route. It is not a lost producer: no
      // `browserUse` policy owner exists anywhere in the product. Consent for agent-driven
      // browser use is owned by the action-approval danger floor (every
      // `browser.automation.*` id is in `protocol/src/actions/danger.ts`, and
      // `readFeatureEnv.ts` says so verbatim); the server feature bit below is the
      // availability authority. One owner each — no second decision-maker.
      if (browserSidecarEnabled && !unregisterBrowserSidecarControlAdapter) {
        const browserSidecarControlAdapterFactory =
          params.browserSidecarControlAdapterFactory ??
          createProductBrowserSidecarControlAdapterFactory({
            profileStore: browserProfileStore,
            readSessionAccountId,
            readMachineResourcesPolicy: params.readMachineResourcesPolicy,
          });
        const browserSidecarControlAdapterResult =
          await browserSidecarControlAdapterFactory({
            machineId: params.machineId,
            resolveInputControl: resolveBrowserInputControl,
            readSessionIdle: browserAutomationOwners.readSessionIdle,
            requestRules: browserRequestRules,
          });
        if (controlRuntimeResourcesDisposed || shutdownSignal.aborted) {
          if (browserSidecarControlAdapterResult?.ok) {
            await browserSidecarControlAdapterResult.dispose?.();
          }
          return;
        }
        if (browserSidecarControlAdapterResult?.ok) {
          setGuardBrowserResourceOwner(browserSidecarControlAdapterResult);
          invalidateProcessLaunchDiscovery();
          unregisterBrowserSidecarControlAdapter =
            browserControlBroker.registerAdapter(
              browserSidecarControlAdapterResult.adapter,
            );
          disposeBrowserSidecarControlAdapter =
            browserSidecarControlAdapterResult.dispose ?? null;
          stopBrowserSidecarSession = browserSidecarControlAdapterResult.stopSession;
          browserSidecarRequestRulesLifecycle = browserSidecarControlAdapterResult.requestRulesLifecycle;
          readBrowserResourceTargets = browserSidecarControlAdapterResult.readResourceTargets ?? readBrowserResourceTargets;
          renderFiniteBatch = browserSidecarControlAdapterResult.renderFiniteBatch;
          browserSidecarContextCapture =
            browserSidecarControlAdapterResult.contextCapture ?? null;
          attachSurfaceToCompositeStreams(browserSidecarContextCapture);
          if (browserControlBroker.hasExecutableAdapters()) {
            if (browserSidecarControlAdapterResult.contextCapture) {
              browserProfilePasskeys = createBrowserProfilePasskeyAuthenticator({
                capture: browserSidecarControlAdapterResult.contextCapture,
                listViews: browserControlBroker.listViews,
              });
            }
            browserControlRoutes = createBrowserDaemonControlRoutes({
              ...browserRulesRouteInputs,
              har: browserSidecarControlAdapterResult.har,
              capturePagePicture: browserSidecarControlAdapterResult.capturePagePicture,
              profiles: browserProfileStore,
              extensions: createBrowserExtensionService({ profileStore: browserProfileStore,
                runtime: browserSidecarControlAdapterResult.extensions }),
              ...(extensionBridgeActionHandler ? { bridge: extensionBridgeActionHandler } : {}),
              importCookies: createBrowserProfileCookieImporter(browserSidecarControlAdapterResult.contextCapture, {
                getNativeClient: params.getApiMachineForSessions,
              }),
              importPasskeys: request => createBrowserProfilePasskeyImporter(browserSidecarControlAdapterResult.contextCapture, {
                activateManaged: browserProfilePasskeys?.activate,
                getNativeClient: params.getApiMachineForSessions,
              })({ browserSessionId: request.browserSessionId, viewId: request.viewId, profileId: request.profileId,
                credentials: request.credentials }, request.signal, request.principalAccountId),
              captureRegistry: params.liveStreamCaptureRegistry,
              automation: () => browserAutomationServiceForCapture,
            });
            browserControlRoutesPublished = false;
          }
        } else if (
          browserSidecarControlAdapterResult &&
          !browserSidecarControlAdapterResult.ok
        ) {
          logger.debug(
            '[DAEMON RUN] Browser sidecar control adapter unavailable',
            {
              errorCode: browserSidecarControlAdapterResult.errorCode,
              disabledReason: browserSidecarControlAdapterResult.disabledReason,
            },
          );
        }
      }
      if (
        browserDiagnosticsEnabled &&
        !browserSidecarDiagnosticsRuntime &&
        getActiveContextCaptureSurfaces().length > 0 &&
        compositeContextCapture.subscribeCdpEvents &&
        compositeContextCapture.subscribeViewLifecycle &&
        compositeContextCapture.getNavigationState
      ) {
        const subscribeCdpEvents = compositeContextCapture.subscribeCdpEvents;
        const subscribeViewLifecycle = compositeContextCapture.subscribeViewLifecycle;
        const getNavigationState = compositeContextCapture.getNavigationState;
        browserSidecarDiagnosticsRuntime = createSidecarCdpDiagnosticsRuntime({
          ownerAccountId: params.machineId,
          store: browserDiagnosticsStore,
          resolveInputControl: resolveBrowserInputControl,
          contextCapture: {
            transport: compositeContextCapture.transport,
            resolvePageHandle: (view) =>
              compositeContextCapture.resolvePageHandle(view),
            subscribeCdpEvents,
            subscribeViewLifecycle,
            getNavigationState,
          },
          isEnabled: () =>
            browserDaemonFeatureGate.isEnabled('browser.diagnostics'),
          onError: (error) => {
            logger.debug(
              '[DAEMON RUN] Browser diagnostics runtime error (non-fatal)',
              error,
            );
          },
        });
      }
      if (
        browserDiagnosticsEnabled &&
        !browserDiagnosticsInteractionTransport &&
        getActiveContextCaptureSurfaces().length > 0 &&
        compositeContextCapture.subscribeViewLifecycle &&
        compositeContextCapture.getNavigationState
      ) {
        const subscribeViewLifecycle = compositeContextCapture.subscribeViewLifecycle;
        const getNavigationState = compositeContextCapture.getNavigationState;
        browserDiagnosticsInteractionTransport =
          createBrowserDiagnosticsInteractionTransport({
            resolveInputControl: resolveBrowserInputControl,
            contextCapture: {
              transport: compositeContextCapture.transport,
              resolvePageHandle: (view) =>
                compositeContextCapture.resolvePageHandle(view),
              subscribeViewLifecycle,
              getNavigationState,
              ...(compositeContextCapture.subscribeCdpEvents
                ? {
                    subscribeCdpEvents:
                      compositeContextCapture.subscribeCdpEvents,
                  }
                : {}),
            },
            onError: (error) => {
              logger.debug(
                '[DAEMON RUN] Browser diagnostics interaction transport error (non-fatal)',
                error,
              );
            },
          });
        browserDiagnosticsActionRoutes =
          createBrowserDiagnosticsActionRoutes({
            store: browserDiagnosticsStore,
            interaction: browserDiagnosticsInteractionTransport,
          });
        browserDiagnosticsActionRoutesHasInteraction = true;
      }
      if (
        browserControlBroker.hasExecutableAdapters() &&
        browserDaemonFeatureGate.isEnabled('browser.context') &&
        !browserContextRoutes
      ) {
        const hasContextCaptureSurface =
          getActiveContextCaptureSurfaces().length > 0;
        const browserContextSource = params.browserContextSourceFactory
          ? params.browserContextSourceFactory({
              machineId: params.machineId,
            })
          : hasContextCaptureSurface
            ? createSidecarCdpBrowserContextSource({
                contextCapture: compositeContextCapture,
                resolveInputControl: resolveBrowserInputControl,
                prepareObservation: async (view) => {
                  await browserAutomationOwners.tryReleaseConfidentiality(view);
                },
                readFocusedCredentialTarget: (view) =>
                  browserAutomationCdpTransport?.readFocusedCredentialTarget?.(
                    view,
                  ) ?? Promise.resolve(undefined),
                workingDirectory: configuration.happyHomeDir,
                screenshotMediaStorage: 'daemon',
                pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
                diagnosticsSummarySource:
                  browserContextDiagnosticsSummarySource,
              })
            : createUnavailableBrowserContextSource();
        browserContextRoutes = createBrowserContextRoutes({
          ownerAccountId: params.machineId,
          source: browserContextSource,
          resolveSummaryNavigationGeneration: view =>
            compositeContextCapture.getNavigationState?.(view)?.navigationGeneration,
          resolveInputControl: resolveBrowserInputControl,
          // Recheck the live feature and active bound profile (or extension bridge view ownership).
          // The capture source supplies privacy facts to the shared Protocol export decision.
          resolveGate: (view) => {
            const isExtensionView = Boolean(
              extensionBridgeControlAdapter?.ownsView(view),
            );
            const profile = compositeContextCapture.resolveProfile?.(view);
            return {
              featureEnabled:
                browserDaemonFeatureGate.isEnabled('browser.context'),
              // Extension bridge views are strictly custody-checked by the extension bridge
              // adapter and do not carry a managed sidecar profile; sidecar views require an active profile.
              policyAllowed: isExtensionView
                ? true
                : profile?.lifecycleState === 'active',
              runtimeAvailable: Boolean(
                compositeContextCapture.resolvePageHandle(view),
              ),
            };
          },
        });
      }
      // Human commands can mutate a page while agent automation is disabled.
      // They share the same input authority and drain as automation and streamed human input.
      if (
        browserControlBroker.hasExecutableAdapters() &&
        !browserAutomationServiceForCapture
      ) {
        const hasContextCaptureSurface =
          getActiveContextCaptureSurfaces().length > 0;
        browserAutomationCdpTransport = createControlAdapterAutomationTransport(
          {
            adapter: brokerAutomationAdapter,
            summarizeDiagnostics: (view) => {
              const consoleSummary =
                browserContextDiagnosticsSummarySource.summarize({
                  ...view,
                  kind: 'browserConsoleSummary',
                });
              const networkSummary =
                browserContextDiagnosticsSummarySource.summarize({
                  ...view,
                  kind: 'browserNetworkSummary',
                });
              if (!consoleSummary && !networkSummary) return null;
              return {
                summary: [consoleSummary?.summary, networkSummary?.summary]
                  .filter(Boolean)
                  .join('\n'),
                ...(consoleSummary?.truncated || networkSummary?.truncated
                  ? { truncated: true }
                  : {}),
              };
            },
            ...(browserContextRoutes
              ? { browserContext: browserContextRoutes }
              : {}),
            ...(hasContextCaptureSurface
              ? { contextCapture: compositeContextCapture }
              : {}),
          },
        );
        const browserAutomationService = createBrowserAutomationDaemonService({
          owners: browserAutomationOwners,
          adapter: createBrowserAutomationCdpAdapter({
            transport: browserAutomationCdpTransport,
          }),
          subscribeViewLifecycle: (listener) =>
            compositeContextCapture.subscribeViewLifecycle!(listener),
        });
        disposeBrowserAutomationService = () =>
          browserAutomationService.dispose();
        browserAutomationServiceForCapture = browserAutomationService;
      }
      if (
        browserAutomationServiceForCapture &&
        browserDaemonFeatureGate.isEnabled('browser.automation') &&
        !browserAutomationRoutes
      ) {
        browserAutomationRoutes = createBrowserAutomationRoutes({
          service: browserAutomationServiceForCapture,
        });
      }
      if (
        browserDaemonFeatureGate.isEnabled('browser.recording') &&
        !browserRecordingRuntime
      ) {
        browserRecordingRuntime = createBrowserRecordingDaemonRuntime({
          workingDirectory: configuration.happyHomeDir,
          resolveInputControl: resolveBrowserInputControl,
          subscribeActionChapters: (view, listener) => browserAutomationServiceForCapture?.subscribeActionChapters(view, listener),
          ...createRecordingSessionMediaHost({
            credentials: params.credentials, serverHttpBaseUrl: params.serverBaseUrl,
            machineId: params.machineId, currentMachineHost: params.currentMachineHost ?? '',
            currentMachineHomeDir: params.currentMachineHomeDir ?? '', signal: shutdownSignal,
            mutationCustody: params.daemonSessionMutationCustody, sessionAccounts, title: 'Browser recording',
            resolveMediaPlacement: (context, workingDirectory) => params.getApiMachineForSessions()
              ?.resolveRecordingMediaPlacement(context, workingDirectory, shutdownSignal),
          }),
          liveStreamCaptureRegistry: params.liveStreamCaptureRegistry,
          streamFrameEncoderFactory: recordingEncoderFactory,
          ...(browserRecordingNativeViewCapture
            ? { nativeViewCapture: browserRecordingNativeViewCapture }
            : {}),
          cdpScreencast: {
            transport: {
              async start(input) {
                const contextCapture = browserSidecarContextCapture;
                if (!contextCapture) return null;
                return createBrowserRecordingCdpScreencastTransport({
                  producer: browserCdpScreencastProducer,
                  contextCapture,
                  resolveInputControl: resolveBrowserInputControl,
                }).start(input);
              },
            },
          },
          resolveStartContext: resolveBrowserRecordingStartContext,
        });
        const recordingService = browserRecordingRuntime.service;
        unsubscribeRecordingChanges = recordingService.subscribeStorageChanges((failure, recordingId) => {
          browserLiveCaptureRegistration?.recordingsChanged(failure);
          if (!simulatorRecordingObservers.size) return;
          const recording = recordingService.getRecordingStatus(recordingId);
          if (recording?.targetKind !== 'simulatorPreview') return;
          for (const observe of simulatorRecordingObservers) observe(recording.viewId);
        });
        params.onBrowserRecordingRuntimeReady?.(browserRecordingRuntime);
      }
      publishBrowserRouteOwners();
    })().finally(() => {
      refreshBrowserRouteOwnersInFlight = null;
    });
    return refreshBrowserRouteOwnersInFlight;
  };
  // Recording start-context: explicit override wins (QA/tests); otherwise the production
  // resolver flips each recording capability ON only where the matching producer actually
  // exists: PMS stream-frame registry, desktop native-view capture, and/or managed-Chromium
  // CDP screencast. A producer never stands in as proof for a different capture profile.
  // Desktop daemon entrypoint wiring (BA-4 + W2C-BA-1): prefer a directly-injected producer
  // (tests/QA), then a directly-injected desktop invoke (tests/QA), else the canonical CROSS-PROCESS
  // reverse channel — the spawned cli daemon cannot `invokeTauri` the desktop Wry WebView directly
  // (separate OS process), so it asks the connected desktop UI to capture each reference-only frame
  // over the persistent machine socket (`RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME`). Transport
  // construction is not proof of platform support. Start resolves the actual
  // producer through the live RPC registry, then its UI/native command validates
  // capture support before a frame or successful recording can exist. Positive
  // registration hints cannot prove non-support after reconnect.
  const desktopBrowserRecordingNativeViewCaptureInvoke: DesktopBrowserRecordingFrameCaptureInvoke =
    params.desktopBrowserRecordingNativeViewCaptureInvoke ??
    createReverseDesktopBrowserRecordingNativeViewCaptureInvoke({
      callUi: createDesktopReverseBrowserRecordingCaptureUiCall({
        getMachineClient: () => params.getApiMachineForSessions() ?? null,
      }),
    });
  const browserRecordingNativeViewCapture: NonNullable<BrowserRecordingDaemonRuntimeOptions['nativeViewCapture']> =
    params.browserRecordingNativeViewCapture ?? {
      captureCommand: createBrowserRecordingNativeViewCaptureCommand({
        transport: createDesktopBrowserRecordingNativeViewCaptureTransport({
          invokeRecordingFrameCapture:
            desktopBrowserRecordingNativeViewCaptureInvoke,
        }),
      }),
    };
  const recordingEncoderFactory = params.browserRecordingStreamFrameEncoderFactory
    ?? createFfmpegBrowserRecordingStreamFrameEncoderFactory({ workingDirectory: configuration.happyHomeDir });
  const resolveBrowserRecordingStartContext =
    params.resolveBrowserRecordingStartContext ??
    ((startInput) => resolveBrowserRecordingStartContextForProducers({
      hasLiveStreamCaptureRegistry: Boolean(params.liveStreamCaptureRegistry),
      hasNativeViewCapture: browserRecordingNativeViewCapture.isPlatformCaptureSupported?.() !== false,
      hasCdpScreencast: Boolean(browserSidecarContextCapture?.subscribeCdpEvents),
    })(startInput));
  // BRW-6 privacy: daemon-side owner of on-disk browser profile/partition purge. Subscribed
  // to the session-deleted signal (purges session profiles and cleanup-on-close ephemeral profiles) and the
  // logout transition (purges `ephemeral` profiles + partitions). Fail-closed: a failed disk
  // purge marks the profile `unusable` and emits an audit; it is never silently reused.
  const browserProfileStore: BrowserProfileStore = createConfiguredBrowserProfileStore({
    emitAudit: (record) => {
      logger.debug('[DAEMON RUN] Browser profile purge audit', record);
    },
  });
  // Keep prepared rules across the route refresh that attaches the managed browser.
  const browserRequestRules = createBrowserRequestRulesOwner({
    isOpen: browserSessionId => browserSidecarRequestRulesLifecycle?.isOpen(browserSessionId) ?? false,
    stop: async browserSessionId => { await browserSidecarRequestRulesLifecycle?.stop(browserSessionId); },
  });
  const sessionProfileAccess = createBrowserSessionProfileAccess({ profileStore: browserProfileStore, readSessionAccountId });
  const browserRulesRouteInputs: Pick<Parameters<typeof createBrowserDaemonControlRoutes>[0],
    'broker' | 'requestRules' | 'readRequestRulesRecording' | 'saveReviewedHar'> = {
    broker: {
      ...browserControlBroker,
      getCommandAccessFailure(command, scope) {
        const denied = browserControlBroker.getCommandAccessFailure(command, scope);
        if (denied || unregisterBrowserSidecarControlAdapter || 'kind' in command) return denied;
        if (command.commandId !== BROWSER_REQUEST_RULES_ACTION_IDS_V1.set
          && command.commandId !== BROWSER_REQUEST_RULES_ACTION_IDS_V1.read) return undefined;
        return sessionProfileAccess.getCommandAccessFailure(command, scope);
      },
    },
    requestRules: browserRequestRules,
    readRequestRulesRecording: async (path, context) => {
      const machine = params.getApiMachineForSessions();
      if (!machine) throw new Error('Workspace is unavailable');
      return await machine.readBrowserRequestRulesRecording(path, context);
    },
    saveReviewedHar: (review, context) =>
      params.getApiMachineForSessions()?.saveReviewedBrowserHar(review, context)
      ?? Promise.resolve({ ok: false, errorCode: 'workspace_target_unavailable', error: 'Workspace is unavailable' }),
  };
  // Saved profiles and extension records belong to the disk store, even before
  // managed Chromium is installed. The adapter success path upgrades these same routes.
  browserControlRoutes = createBrowserDaemonControlRoutes({
    ...browserRulesRouteInputs,
    profiles: browserProfileStore,
    extensions: createBrowserExtensionService({ profileStore: browserProfileStore }),
    ...(extensionBridgeActionHandler ? { bridge: extensionBridgeActionHandler } : {}),
    captureRegistry: params.liveStreamCaptureRegistry,
    automation: () => browserAutomationServiceForCapture,
  });
  const purgeBrowserStorageForSessionDeleted = async (
    sessionId: string,
  ): Promise<void> => {
    const trimmed = sessionId.trim();
    if (!trimmed) return;
    // Discard active capture before engine retirement can finish it as a save.
    await browserRecordingRuntime?.service.endActiveRecordings(recording => recording.browserSessionId === trimmed, 'discard');
    // Engine custody is Session-scoped even when its profile storage is retained.
    // Retire through the launch owner without depending on a discoverable view.
    if (stopBrowserSidecarSession) await stopBrowserSidecarSession(trimmed);
    else browserRequestRules.remove(trimmed);
    const outcome = await browserProfileStore.purgeForSessionDeleted({
      sessionId: trimmed,
    });
    if (outcome.failedProfileIds.length > 0) {
      logger.debug(
        '[DAEMON RUN] Browser storage session-delete purge failed for profiles',
        {
          sessionId: trimmed,
          failedProfileIds: outcome.failedProfileIds,
        },
      );
    }
  };
  /**
   * The Agent's process ended, not the Session: its next message starts it again. The Browser keeps its
   * page address and sign-ins until the Session is deleted; an engine nobody looks at stops.
   */
  const releaseBrowserForEndedRunner = async (sessionId: string): Promise<void> => {
    if (browserAutomationServiceForCapture?.hasSessionViewer(sessionId)) return;
    await Promise.all(readBrowserResourceTargets().filter(target => target.ownerRef === sessionId)
      .map(target => target.root.stop?.()));
  };
  const endSimulatorRecordingsForStoppedSession = async (sessionId: string): Promise<void> => {
    const trimmed = sessionId.trim();
    await browserRecordingRuntime?.service.endActiveRecordings(recording =>
      recording.targetKind === 'simulatorPreview' && recording.browserSessionId === trimmed, 'save');
  };
  // The devices role was turned off: no Session can reach its Session/ephemeral profiles until it
  // is on again, and nothing removes them when a Session is deleted meanwhile, so purge them now.
  const purgeBrowserStorageForRoleDeactivation = async (): Promise<void> => {
    const outcome = await browserProfileStore.purgeForExplicitRequest({ profileIds: (await browserProfileStore.listSessionProfiles())
      .map(profile => profile.profileId) });
    if (outcome.failedProfileIds.length > 0) {
      logger.debug('[DAEMON RUN] Browser storage role-deactivation purge failed for profiles',
        { failedProfileIds: outcome.failedProfileIds });
    }
  };
  const purgeBrowserStorageForLogout = async (): Promise<void> => {
    const outcome = await browserProfileStore.purgeForLogout();
    if (outcome.failedProfileIds.length > 0) {
      logger.debug(
        '[DAEMON RUN] Browser storage logout purge failed for profiles',
        {
          failedProfileIds: outcome.failedProfileIds,
        },
      );
    }
  };
  params.onBrowserStoragePurgeOwnerReady?.({
    store: browserProfileStore,
    purgeForSessionDeleted: purgeBrowserStorageForSessionDeleted,
    purgeForLogout: purgeBrowserStorageForLogout,
  });
  // Install-on-first-automation-attempt (user ruling, 2026-08-23). Startup deliberately does NOT
  // fetch the ~150MB managed Chromium; the provisioner is
  // published so the FIRST `browser.automation.*` dispatch that finds no route can start the
  // fetch and, when it lands, refresh these same route owners. No feature check here: the browser
  // action executor already refuses the family when `browser.automation` is server-disabled, and a
  // second gate would be a second decision-maker for one question.
  const browserAutomationRuntimeProvisioner =
    createBrowserAutomationRuntimeProvisioner({
      refreshRouteOwners: refreshBrowserRouteOwners,
      onError: (error) => {
        logger.debug(
          '[DAEMON RUN] Managed browser runtime provisioning failed (non-fatal)',
          error,
        );
      },
    });
  const designRenderRoute = createDaemonDesignRenderRoute({
    credentials: params.credentials, serverId: params.serverId ?? configuration.activeServerId, serverHttpBaseUrl: params.serverBaseUrl,
    readSessionAccountId,
    sessionImages: createSessionImageMediaWriter({ workingDirectory: configuration.happyHomeDir, storage: 'daemon',
      pathAllowanceRegistry: createTransferPathAllowanceRegistry() }),
    reverse: createMountedRenderReverseDispatcher({ getMachineClient: params.getApiMachineForSessions }),
    async render(frames, signal) {
      const unavailable = { ok: false, errorCode: 'design_renderer_unavailable' } as const;
      signal.throwIfAborted();
      if (controlRuntimeResourcesDisposed || shutdownSignal.aborted) return unavailable;
      await browserDaemonFeatureGate.refresh();
      if (!browserDaemonFeatureGate.isEnabled('browser.sidecar')) return unavailable;
      signal.throwIfAborted();
      if (controlRuntimeResourcesDisposed || shutdownSignal.aborted) return unavailable;
      if (!renderFiniteBatch) {
        const outcome = await browserAutomationRuntimeProvisioner.provision();
        if (outcome === 'failed') return { ok: false, errorCode: 'browser_runtime_provisioning_failed' };
      }
      signal.throwIfAborted();
      if (controlRuntimeResourcesDisposed || shutdownSignal.aborted) return unavailable;
      return renderFiniteBatch?.(frames, { signal: AbortSignal.any([signal, shutdownSignal]) }) ?? unavailable;
    },
  });
  const publishDesignRenderRoute = (): void => {
    runtimeActionRouteProviderTarget.setDesignRenderRouteProvider?.(() =>
      controlRuntimeResourcesDisposed || shutdownSignal.aborted ? null : designRenderRoute);
  };
  const retire = (): void => { controlRuntimeResourcesDisposed = true; };
  const dispose = async (): Promise<void> => {
    const retiringRecording = browserRecordingRuntime;
    browserRecordingRuntime = null;
    params.onReviewTryItViewReaderReady?.(null);
    unsubscribeRecordingChanges?.();
    unsubscribeRecordingChanges = undefined;
    runtimeActionRouteProviderTarget.setBrowserRecordingRoutesProvider?.(null);
    runtimeActionRouteProviderTarget.setBrowserRecordingComposerAttachHandler?.(undefined);
    params.onBrowserRecordingRuntimeReady?.(null);
    await retiringRecording?.stop();
    if (browserControlRoutes) {
      runtimeActionRouteProviderTarget.setBrowserDaemonControlRoutesProvider?.(
        null,
      );
    }
    if (browserContextRoutes) {
      runtimeActionRouteProviderTarget.setBrowserDaemonContextRoutesProvider?.(
        null,
      );
    }
    if (browserAutomationRoutes) {
      runtimeActionRouteProviderTarget.setBrowserDaemonAutomationRoutesProvider?.(
        null,
      );
    }
    runtimeActionRouteProviderTarget.setBrowserUiAutomationProvider?.(null);
    runtimeActionRouteProviderTarget.setDesignRenderRouteProvider?.(null);
    if (browserDiagnosticsActionRoutes) {
      runtimeActionRouteProviderTarget.setBrowserDiagnosticsActionRoutesProvider?.(
        null,
      );
    }
    await browserDiagnosticsInteractionTransport?.dispose();
    browserDiagnosticsInteractionTransport = null;
    browserLiveCaptureRegistration?.dispose();
    disposeBrowserAutomationService?.();
    disposeBrowserAutomationService = null;
    browserAutomationServiceForCapture = null;
    browserSidecarDiagnosticsRuntime?.dispose();
    browserSidecarDiagnosticsRuntime = null;
    unregisterBrowserSidecarControlAdapter?.();
    unregisterExtensionBridgeControlAdapter?.();
    unregisterExtensionTabHandoff?.();
    for (const unsub of compositeSurfaceUnsubs) unsub();
    compositeSurfaceUnsubs.clear();
    compositeCdpEventListeners.clear();
    compositeViewLifecycleListeners.clear();
    await compositeContextCapture.interactions?.dispose();
    await extensionBridgeControlAdapter?.dispose().catch((error: unknown) => {
      logger.debug('[DAEMON RUN] Failed to stop browser extension interactions.', error);
    });
    extensionBridgeActionHandler?.dispose();
    contextCaptureTargetOwners.clear();
    await browserCdpScreencastProducer.dispose().catch((error: unknown) => {
      logger.debug(
        '[DAEMON RUN] Failed to stop browser screencast producer',
        error,
      );
    });
    await browserProfilePasskeys?.dispose();
    browserProfilePasskeys = null;
    await disposeBrowserSidecarControlAdapter?.();
  };
  // Mounted views must be able to read and watch the broker while feature and Chromium setup is pending.
  params.onBrowserViewDiscoveryReady?.(browserViewDiscovery, extensionBridgeActionHandler ?? undefined);
  return { refreshBrowserRouteOwners, publishBrowserRouteOwners,
    provisionBrowserAutomationRuntime: browserAutomationRuntimeProvisioner.provision, publishDesignRenderRoute,
    retire, dispose, subscribeSimulatorRecordingChanges, releaseBrowserForEndedRunner, endSimulatorRecordingsForStoppedSession,
    purgeBrowserStorageForSessionDeleted, purgeBrowserStorageForLogout,
    purgeBrowserStorageForRoleDeactivation };
}
