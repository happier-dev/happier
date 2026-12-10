import { randomUUID } from "node:crypto";
import { invalidateProcessLaunchDiscovery } from "@/processes/launchNotification";
import { join, resolve } from "node:path";
import type { ActionExecutorContext } from "@happier-dev/protocol";
import type { ApiMachineClient } from "@/api/apiMachine";
import { createClientActionReverseDispatcher } from "@/session/actions/clientActionReverseDispatch";
import { configuration } from "@/configuration";
import { logger } from "@/ui/logger";
import { createBrowserDiagnosticsRoutes, type BrowserDiagnosticsRoutes } from "@/daemon/browser/diagnostics/routes";
import { createBrowserDiagnosticsActionRoutes, type BrowserDiagnosticsActionRoutes, type BrowserDiagnosticsInteractionTransport } from "@/daemon/browser/diagnostics/actionRoutes";
import { createBrowserDiagnosticsInteractionTransport } from "@/daemon/browser/diagnostics/interactionTransport";
import { createBrowserDiagnosticsDaemonStore } from "@/daemon/browser/diagnostics/store";
import { createBrowserDaemonControlBroker } from "@/daemon/browser/control/broker";
import { createBrowserDaemonControlRoutes, type BrowserDaemonControlRoutes } from "@/daemon/browser/control/routes";
import type { BrowserDaemonControlAdapter } from "@/daemon/browser/control/types";
import { createExtensionBridgeControlAdapter } from "@/daemon/browser/extensionBridge/extensionBridgeBrokerAdapter";
import { createExtensionBridgeActionHandler, type CreateExtensionBridgeActionHandlerInput } from "@/daemon/browser/extensionBridge/extensionBridgeActionHandler";
import type { ExtensionCdpControlTransport } from "@/daemon/browser/extensionBridge/extensionCdpControlTransport";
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
import { createBrowserCdpScreencastProducer, type BrowserCdpScreencastProducer } from "@/daemon/browser/capture/cdpScreencast";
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
import type { BrowserSidecarContextCaptureSurface, BrowserSidecarControlAdapterFactory, BrowserSidecarControlAdapterFactoryInput, BrowserSidecarControlAdapterFactoryResult } from "@/daemon/browser/sidecar/controlAdapter";
import { createProductBrowserSidecarControlAdapterFactory } from "@/daemon/browser/sidecar/productSource";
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
onBrowserControlRoutesReady?: (routes: BrowserDaemonControlRoutes) => void;
onBrowserViewDiscoveryReady?: (discovery: BrowserDaemonViewDiscovery) => void;
onBrowserContextRoutesReady?: (routes: BrowserContextRoutes) => void;
onBrowserAutomationRoutesReady?: (routes: BrowserAutomationRoutes) => void;
liveStreamCaptureRegistry?: MachineLiveStreamCaptureRegistry;
browserSidecarControlAdapterFactory?: BrowserSidecarControlAdapterFactory;
readMachineMemory?: BrowserSidecarControlAdapterFactoryInput['readMachineMemory'];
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
resolveActiveSessionCaptureTarget?: () => Promise<string | null | undefined> | string | null | undefined;
deliverExtensionBridgeSessionComposerCapture?: (input: Readonly<{
  sessionId: string;
  capture: Parameters<NonNullable<CreateExtensionBridgeActionHandlerInput['onCaptureAccepted']>>[0];
}>) => Promise<void> | void;
deliverExtensionBridgeSideChatCapture?: CreateExtensionBridgeActionHandlerInput['onCaptureAccepted'];
userBrowserExtensionPolicy?: CreateExtensionBridgeActionHandlerInput['userBrowserExtensionPolicy'];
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
setBrowserAutomationRuntimeProvisionerProvider?: (
      provider: (() => ProvisionBrowserAutomationRuntime | null) | null,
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
    publishBrowserAutomationRuntimeProvisioner: () => void;
    retire: () => void;
    dispose: () => Promise<void>;
    stopRecording: () => Promise<void>;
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
  const extensionBridgeControlAdapter = params.extensionBridge
    ? createExtensionBridgeControlAdapter({
        bridge: params.extensionBridge,
        ...(params.extensionBridgeCustodianAccountId
          ? { custodianAccountId: params.extensionBridgeCustodianAccountId }
          : {}),
        ...(params.userBrowserExtensionPolicy !== undefined
          ? { userBrowserExtensionPolicy: params.userBrowserExtensionPolicy }
          : {}),
      })
    : null;
  const extensionBridgeClientActionDispatch = createClientActionReverseDispatcher(
    () => params.getApiMachineForSessions(),
  );

  function buildExtensionBridgeReverseContext(sessionId?: string): ActionExecutorContext {
    return {
      surface: 'ui',
      authority: 'account_automation',
      ...(params.extensionBridgeCustodianAccountId
        ? { runtimeAccountId: params.extensionBridgeCustodianAccountId }
        : {}),
      ...(params.serverId ? { serverId: params.serverId } : {}),
      ...(sessionId ? { defaultSessionId: sessionId } : {}),
      signal: shutdownSignal,
    };
  }

  function formatExtensionBridgeCaptureText(
    capture: Parameters<NonNullable<CreateExtensionBridgeActionHandlerInput['onCaptureAccepted']>>[0],
  ): string {
    const label = capture.title?.trim() || capture.url || `Browser ${capture.mode} capture`;
    const payloadObj =
      capture.payload && typeof capture.payload === 'object' && !Array.isArray(capture.payload)
        ? (capture.payload as Record<string, unknown>)
        : null;
    const bodyParts: string[] = [`[Browser ${capture.mode} capture] ${label}`];
    if (capture.url) bodyParts.push(`URL: ${capture.url}`);
    if (typeof payloadObj?.selection === 'string' && payloadObj.selection.trim()) {
      bodyParts.push(`Selection:\n${payloadObj.selection.trim()}`);
    }
    if (typeof payloadObj?.textExcerpt === 'string' && payloadObj.textExcerpt.trim()) {
      bodyParts.push(payloadObj.textExcerpt.trim());
    } else if (typeof payloadObj?.text === 'string' && payloadObj.text.trim()) {
      bodyParts.push(payloadObj.text.trim());
    }
    if (typeof payloadObj?.outerHTML === 'string' && payloadObj.outerHTML.trim()) {
      bodyParts.push(`\`\`\`html\n${payloadObj.outerHTML.trim()}\n\`\`\``);
    }
    if (Array.isArray(payloadObj?.errors) && payloadObj.errors.length > 0) {
      const lines = payloadObj.errors
        .map((e) => (e && typeof e === 'object' && 'text' in e ? String((e as { text?: unknown }).text ?? '') : String(e)))
        .filter(Boolean);
      if (lines.length > 0) bodyParts.push(`Console errors:\n${lines.join('\n')}`);
    }
    return bodyParts.join('\n\n');
  }

  function extractSessionIdFromRecord(value: unknown, depth = 0): string | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value) || depth > 2) return undefined;
    const record = value as Record<string, unknown>;
    if (typeof record.sessionId === 'string' && record.sessionId.trim()) {
      return record.sessionId.trim();
    }
    if (record.kind === 'session') {
      if (typeof record.id === 'string' && record.id.trim()) return record.id.trim();
      if (typeof record.reference === 'string' && record.reference.trim()) return record.reference.trim();
    }
    for (const nestedKey of ['pin', 'recordPin', 'recordRef', 'target', 'reference'] as const) {
      const nested = extractSessionIdFromRecord(record[nestedKey], depth + 1);
      if (nested) return nested;
    }
    return undefined;
  }

  function extractSessionIdFromCurrentUiContext(result: unknown): string | undefined {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined;
    const snapshot = result as Record<string, unknown>;
    for (const candidate of [
      snapshot.pin,
      snapshot.recordPin,
      snapshot.recordRef,
      snapshot.target,
      snapshot.entity,
      snapshot.detail,
      snapshot,
    ]) {
      const sessionId = extractSessionIdFromRecord(candidate);
      if (sessionId) return sessionId;
    }
    return undefined;
  }

  async function resolveActiveSessionFromCurrentUi(): Promise<string | undefined> {
    if (!params.getApiMachineForSessions()) return undefined;
    const outcome = await extensionBridgeClientActionDispatch({
      actionId: 'ui.current_context.read',
      input: {},
      context: buildExtensionBridgeReverseContext(),
    });
    if (!outcome.ok) return undefined;
    return extractSessionIdFromCurrentUiContext(outcome.result);
  }

  async function resolveOpenSideChatSessionId(): Promise<string | undefined> {
    if (!params.getApiMachineForSessions()) return undefined;
    const outcome = await extensionBridgeClientActionDispatch({
      actionId: 'ui.side_chat.list',
      input: {},
      context: buildExtensionBridgeReverseContext(),
    });
    if (!outcome.ok || !outcome.result || typeof outcome.result !== 'object' || Array.isArray(outcome.result)) {
      return undefined;
    }
    const listResult = outcome.result as {
      status?: unknown;
      chats?: ReadonlyArray<{ target?: { sessionId?: unknown }; focused?: unknown }>;
    };
    if (listResult.status !== 'ready' || !Array.isArray(listResult.chats) || listResult.chats.length === 0) {
      return undefined;
    }
    const preferred = listResult.chats.find((chat) => chat?.focused === true) ?? listResult.chats[0];
    const sessionId = preferred?.target?.sessionId;
    return typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : undefined;
  }

  async function openSideChatForSession(sessionId: string): Promise<string | undefined> {
    if (!params.getApiMachineForSessions()) return undefined;
    const serverId = params.serverId?.trim();
    if (!serverId) return undefined;
    const outcome = await extensionBridgeClientActionDispatch({
      actionId: 'ui.side_chat.open',
      input: {
        target: {
          serverId,
          sessionId,
        },
      },
      context: buildExtensionBridgeReverseContext(sessionId),
    });
    if (!outcome.ok || !outcome.result || typeof outcome.result !== 'object' || Array.isArray(outcome.result)) {
      return undefined;
    }
    const openResult = outcome.result as {
      status?: unknown;
      sessionId?: unknown;
      target?: { sessionId?: unknown };
    };
    if (openResult.status !== 'applied') return undefined;
    if (typeof openResult.sessionId === 'string' && openResult.sessionId.trim()) {
      return openResult.sessionId.trim();
    }
    if (typeof openResult.target?.sessionId === 'string' && openResult.target.sessionId.trim()) {
      return openResult.target.sessionId.trim();
    }
    return sessionId;
  }

  async function openFreshSideChatDraft(prompt: string): Promise<boolean> {
    if (!params.getApiMachineForSessions()) return false;
    const outcome = await extensionBridgeClientActionDispatch({
      actionId: 'ui.side_chat.open',
      input: { fresh: true, prompt },
      context: buildExtensionBridgeReverseContext(),
    });
    if (!outcome.ok || !outcome.result || typeof outcome.result !== 'object' || Array.isArray(outcome.result)) {
      return false;
    }
    return (outcome.result as { status?: unknown }).status === 'applied';
  }

  async function deliverCaptureToSessionDraft(sessionId: string, text: string, destinationLabel: string): Promise<void> {
    const outcome = await extensionBridgeClientActionDispatch({
      actionId: 'session.draft.append',
      input: { sessionId, text },
      context: buildExtensionBridgeReverseContext(sessionId),
    });
    const status =
      outcome.ok && outcome.result && typeof outcome.result === 'object' && !Array.isArray(outcome.result)
        ? (outcome.result as { status?: unknown }).status
        : undefined;
    if (!outcome.ok || status !== 'appended') {
      throw new Error(`${destinationLabel} composer is unavailable for capture delivery.`);
    }
  }

  const extensionBridgeCaptureSink: CreateExtensionBridgeActionHandlerInput['onCaptureAccepted'] =
    params.onExtensionBridgeCapture ??
    (async (capture) => {
      if (capture.destination === 'side_chat') {
        const explicitSessionId = capture.sessionId?.trim();
        if (explicitSessionId && params.extensionBridgeCustodianAccountId) {
          const sessionOwnerAccountId = readSessionAccountId(explicitSessionId);
          if (sessionOwnerAccountId && sessionOwnerAccountId !== params.extensionBridgeCustodianAccountId) {
            throw new Error('Capture target session does not belong to the Machine custodian account.');
          }
        }
        if (params.deliverExtensionBridgeSideChatCapture) {
          await params.deliverExtensionBridgeSideChatCapture(capture);
          return;
        }
        if (capture.newSideChat === true && !explicitSessionId) {
          const opened = await openFreshSideChatDraft(formatExtensionBridgeCaptureText(capture));
          if (!opened) {
            throw new Error('No open Side Chat target is available for capture delivery.');
          }
          return;
        }
        let sideChatSessionId: string | undefined;
        if (explicitSessionId) {
          sideChatSessionId = (await openSideChatForSession(explicitSessionId)) ?? explicitSessionId;
        } else {
          sideChatSessionId = await resolveOpenSideChatSessionId();
          if (!sideChatSessionId) {
            const activeSessionId =
              (await params.resolveActiveSessionCaptureTarget?.())?.trim() ||
              (await resolveActiveSessionFromCurrentUi()) ||
              undefined;
            if (activeSessionId) {
              if (params.extensionBridgeCustodianAccountId) {
                const sessionOwnerAccountId = readSessionAccountId(activeSessionId);
                if (sessionOwnerAccountId && sessionOwnerAccountId !== params.extensionBridgeCustodianAccountId) {
                  throw new Error('Capture target session does not belong to the Machine custodian account.');
                }
              }
              sideChatSessionId = await openSideChatForSession(activeSessionId);
            }
          }
        }
        if (!sideChatSessionId) {
          throw new Error('No open Side Chat target is available for capture delivery.');
        }
        if (params.extensionBridgeCustodianAccountId) {
          const sessionOwnerAccountId = readSessionAccountId(sideChatSessionId);
          if (sessionOwnerAccountId && sessionOwnerAccountId !== params.extensionBridgeCustodianAccountId) {
            throw new Error('Capture target session does not belong to the Machine custodian account.');
          }
        }
        await deliverCaptureToSessionDraft(sideChatSessionId, formatExtensionBridgeCaptureText(capture), 'Side Chat');
        return;
      }

      const targetSessionId =
        capture.sessionId?.trim() ||
        (await params.resolveActiveSessionCaptureTarget?.())?.trim() ||
        (await resolveActiveSessionFromCurrentUi()) ||
        undefined;
      if (!targetSessionId) {
        throw new Error('No explicit active session target is available for capture delivery.');
      }
      if (params.extensionBridgeCustodianAccountId) {
        const sessionOwnerAccountId = readSessionAccountId(targetSessionId);
        if (sessionOwnerAccountId && sessionOwnerAccountId !== params.extensionBridgeCustodianAccountId) {
          throw new Error('Capture target session does not belong to the Machine custodian account.');
        }
      }
      if (params.deliverExtensionBridgeSessionComposerCapture) {
        await params.deliverExtensionBridgeSessionComposerCapture({ sessionId: targetSessionId, capture });
        return;
      }
      await deliverCaptureToSessionDraft(targetSessionId, formatExtensionBridgeCaptureText(capture), 'Active session');
    });
  const extensionBridgeActionHandler = params.extensionBridge
    ? createExtensionBridgeActionHandler({
        bridge: params.extensionBridge,
        ...(params.extensionBridgeCustodianAccountId
          ? { custodianAccountId: params.extensionBridgeCustodianAccountId }
          : {}),
        ...(params.userBrowserExtensionPolicy !== undefined
          ? { userBrowserExtensionPolicy: params.userBrowserExtensionPolicy }
          : {}),
        ...(extensionBridgeControlAdapter
          ? { adapter: extensionBridgeControlAdapter }
          : {}),
        featureGate: browserDaemonFeatureGate,
        processEnv: params.processEnv,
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
      for (const listener of [...compositeViewLifecycleListeners]) {
        try {
          listener(event);
        } catch {
          // Non-fatal listener isolation.
        }
      }
    });
    if (unsubLifecycle) compositeSurfaceUnsubs.add(unsubLifecycle);
  }

  attachSurfaceToCompositeStreams(extensionBridgeControlAdapter?.contextCapture ?? null);

  const compositeContextCapture: BrowserSidecarContextCaptureSurface = {
    get interactions() {
      return getActiveContextCaptureSurfaces().find(
        (surface) => surface.interactions,
      )?.interactions;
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
      for (const surface of getActiveContextCaptureSurfaces()) {
        const handle = surface.resolvePageHandle(view);
        if (handle) {
          contextCaptureTargetOwners.set(handle.targetId, surface);
          return handle;
        }
      }
      return null;
    },
    resolveProfile: (view) => {
      for (const surface of getActiveContextCaptureSurfaces()) {
        const profile = surface.resolveProfile?.(view);
        if (profile) return profile;
      }
      return null;
    },
    resolveViewportOwner: (view) => {
      for (const surface of getActiveContextCaptureSurfaces()) {
        const owner = surface.resolveViewportOwner?.(view);
        if (owner) return owner;
      }
      return undefined;
    },
    resolveNativeObservation: (view) => {
      for (const surface of getActiveContextCaptureSurfaces()) {
        const observation = surface.resolveNativeObservation?.(view);
        if (observation) return observation;
      }
      return undefined;
    },
    getNavigationEvent: (view) => {
      for (const surface of getActiveContextCaptureSurfaces()) {
        const event = surface.getNavigationEvent?.(view);
        if (event) return event;
      }
      return null;
    },
    getNavigationState: (view) => {
      for (const surface of getActiveContextCaptureSurfaces()) {
        const state = surface.getNavigationState?.(view);
        if (state) return state;
      }
      return null;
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
  const browserAutomationOwners = createBrowserAutomationOwnerRegistry();
  let browserAutomationCdpTransport: BrowserAutomationCdpTransport | null =
    null;
  const resolveBrowserInputControl = (
    view: Readonly<{ browserSessionId: string; viewId: string }>,
  ) => browserAutomationOwners.getInputControl(view);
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
  let renderFiniteBatch: Extract<BrowserSidecarControlAdapterFactoryResult, { ok: true }>['renderFiniteBatch'];
  let browserProfilePasskeys: ReturnType<typeof createBrowserProfilePasskeyAuthenticator> | null = null;
  let browserSidecarDiagnosticsRuntime: ReturnType<typeof createSidecarCdpDiagnosticsRuntime> | null = null;
  let browserControlRoutes: BrowserDaemonControlRoutes | null = null;
  let browserContextRoutes: BrowserContextRoutes | null = null;
  let browserAutomationRoutes: BrowserAutomationRoutes | null = null;
  let disposeBrowserAutomationService: (() => void) | null = null;
  let browserAutomationServiceForCapture: BrowserAutomationDaemonService | null =
    null;
  let browserLiveCaptureRegistration: ReturnType<
    typeof registerBrowserLiveCapture
  > | null = null;
  let browserRecordingRuntime: BrowserRecordingDaemonRuntime | null = null;
  let browserSidecarContextCaptureForRecording: BrowserSidecarContextCaptureSurface | null =
    null;
  let browserCdpScreencastProducer: BrowserCdpScreencastProducer | null = null;
  let browserRecordingRuntimeHasCdpScreencast = false;
  let browserRecordingCdpScreencastAvailable = false;
  let browserViewDiscoveryPublished = false;
  let browserControlRoutesPublished = false;
  let browserContextRoutesPublished = false;
  let browserAutomationRoutesPublished = false;
  let browserDiagnosticsRoutesPublished = false;
  let browserRecordingRoutesPublished = false;
  let refreshBrowserRouteOwnersInFlight: Promise<void> | null = null;
  const publishBrowserRouteOwners = (): void => {
    if (!browserViewDiscoveryPublished) {
      browserViewDiscoveryPublished = true;
      params.onBrowserViewDiscoveryReady?.(browserViewDiscovery);
    }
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
            readMachineMemory: params.readMachineMemory,
            resolveInputControl: resolveBrowserInputControl,
            readSessionIdle: browserAutomationOwners.readSessionIdle,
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
              broker: browserControlBroker,
              captureRegistry: params.liveStreamCaptureRegistry,
              automation: () => browserAutomationServiceForCapture,
            });
            browserControlRoutesPublished = false;
          }
          browserSidecarContextCaptureForRecording =
            browserSidecarContextCapture ?? null;
          if (
            browserSidecarContextCapture?.subscribeCdpEvents &&
            !browserCdpScreencastProducer
          ) {
            browserCdpScreencastProducer = createBrowserCdpScreencastProducer({
              contextCapture: browserSidecarContextCapture,
              resolveInputControl: resolveBrowserInputControl,
            });
          }
          if (
            params.liveStreamCaptureRegistry &&
            browserSidecarContextCapture &&
            browserCdpScreencastProducer &&
            !browserLiveCaptureRegistration
          ) {
            browserLiveCaptureRegistration = registerBrowserLiveCapture({
              registry: params.liveStreamCaptureRegistry,
              contextCapture: browserSidecarContextCapture,
              producer: browserCdpScreencastProducer,
              automation: () => browserAutomationServiceForCapture,
              resolveInputControl: resolveBrowserInputControl,
            });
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
        compositeContextCapture.subscribeViewLifecycle
      ) {
        const subscribeViewLifecycle = compositeContextCapture.subscribeViewLifecycle;
        browserDiagnosticsInteractionTransport =
          createBrowserDiagnosticsInteractionTransport({
            resolveInputControl: resolveBrowserInputControl,
            contextCapture: {
              transport: compositeContextCapture.transport,
              resolvePageHandle: (view) =>
                compositeContextCapture.resolvePageHandle(view),
              subscribeViewLifecycle,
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
        browserRecordingRuntime &&
        browserSidecarContextCaptureForRecording?.subscribeCdpEvents &&
        !browserRecordingRuntimeHasCdpScreencast
      ) {
        await browserRecordingRuntime.stop();
        browserRecordingRuntime = null;
        params.onBrowserRecordingRuntimeReady?.(null);
        browserRecordingRoutesPublished = false;
        runtimeActionRouteProviderTarget.setBrowserRecordingRoutesProvider?.(
          null,
        );
        runtimeActionRouteProviderTarget.setBrowserRecordingComposerAttachHandler?.(undefined);
        browserRecordingRuntimeHasCdpScreencast = false;
      }
      if (
        browserDaemonFeatureGate.isEnabled('browser.recording') &&
        !browserRecordingRuntime
      ) {
        const cdpScreencastTransport = browserCdpScreencastProducer && browserSidecarContextCaptureForRecording
          ? createBrowserRecordingCdpScreencastTransport({
              producer: browserCdpScreencastProducer,
              contextCapture: browserSidecarContextCaptureForRecording,
              resolveInputControl: resolveBrowserInputControl,
            })
          : null;
        browserRecordingCdpScreencastAvailable = Boolean(
          cdpScreencastTransport,
        );
        browserRecordingRuntime = createBrowserRecordingDaemonRuntime({
          workingDirectory: configuration.happyHomeDir,
          resolveInputControl: resolveBrowserInputControl,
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
          ...(cdpScreencastTransport
            ? { cdpScreencast: { transport: cdpScreencastTransport } }
            : {}),
          resolveStartContext: resolveBrowserRecordingStartContext,
        });
        params.onBrowserRecordingRuntimeReady?.(browserRecordingRuntime);
        browserRecordingRuntimeHasCdpScreencast = Boolean(
          cdpScreencastTransport,
        );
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
    (async (startInput) => {
      const mimeType = recordingEncoderFactory.resolveOutputMimeType
        ? await recordingEncoderFactory.resolveOutputMimeType() : 'video/webm';
      return resolveBrowserRecordingStartContextForProducers({
        frameMimeType: mimeType ?? undefined,
        hasLiveStreamCaptureRegistry: Boolean(params.liveStreamCaptureRegistry),
        hasNativeViewCapture: browserRecordingNativeViewCapture.isPlatformCaptureSupported?.() !== false,
        hasCdpScreencast: browserRecordingCdpScreencastAvailable,
        hasFrameEncoder: mimeType !== null,
      })(startInput);
    });
  // BRW-6 privacy: daemon-side owner of on-disk browser profile/partition purge. Subscribed
  // to the session-deleted signal (purges session profiles and cleanup-on-close ephemeral profiles) and the
  // logout transition (purges `ephemeral` profiles + partitions). Fail-closed: a failed disk
  // purge marks the profile `unusable` and emits an audit; it is never silently reused.
  const browserProfileStore: BrowserProfileStore = createConfiguredBrowserProfileStore({
    emitAudit: (record) => {
      logger.debug('[DAEMON RUN] Browser profile purge audit', record);
    },
  });
  // Saved profiles and extension records belong to the disk store, even before
  // managed Chromium is installed. The adapter success path upgrades these same routes.
  browserControlRoutes = createBrowserDaemonControlRoutes({
    profiles: browserProfileStore,
    extensions: createBrowserExtensionService({ profileStore: browserProfileStore }),
    ...(extensionBridgeActionHandler ? { bridge: extensionBridgeActionHandler } : {}),
    broker: browserControlBroker,
    captureRegistry: params.liveStreamCaptureRegistry,
    automation: () => browserAutomationServiceForCapture,
  });
  const purgeBrowserStorageForSessionDeleted = async (
    sessionId: string,
  ): Promise<void> => {
    const trimmed = sessionId.trim();
    if (!trimmed) return;
    // Engine custody is Session-scoped even when its profile storage is retained.
    // Retire through the launch owner without depending on a discoverable view.
    await stopBrowserSidecarSession?.(trimmed);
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
  // The devices role was turned off: no Session can reach its Session/ephemeral profiles until it
  // is on again, and this in-memory registry goes with the role, so purge them now.
  const purgeBrowserStorageForRoleDeactivation = async (): Promise<void> => {
    const outcome = await browserProfileStore.purgeForExplicitRequest({ profileIds: browserProfileStore.listProfiles()
      .filter(profile => profile.storageMode === 'session' || profile.storageMode === 'ephemeral')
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
  const publishBrowserAutomationRuntimeProvisioner = (): void => {
    runtimeActionRouteProviderTarget.setBrowserAutomationRuntimeProvisionerProvider?.(
      () => browserAutomationRuntimeProvisioner.provision,
    );
    runtimeActionRouteProviderTarget.setDesignRenderRouteProvider?.(() =>
      controlRuntimeResourcesDisposed || shutdownSignal.aborted ? null : designRenderRoute);
  };
  const retire = (): void => { controlRuntimeResourcesDisposed = true; };
  const dispose = async (): Promise<void> => {
    await stopRecording();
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
    runtimeActionRouteProviderTarget.setBrowserAutomationRuntimeProvisionerProvider?.(
      null,
    );
    runtimeActionRouteProviderTarget.setBrowserUiAutomationProvider?.(null);
    runtimeActionRouteProviderTarget.setDesignRenderRouteProvider?.(null);
    if (browserDiagnosticsActionRoutes) {
      runtimeActionRouteProviderTarget.setBrowserDiagnosticsActionRoutesProvider?.(
        null,
      );
    }
    if (browserRecordingRuntime) {
      runtimeActionRouteProviderTarget.setBrowserRecordingRoutesProvider?.(
        null,
      );
    }
    await browserDiagnosticsInteractionTransport?.dispose();
    browserDiagnosticsInteractionTransport = null;
    browserLiveCaptureRegistration?.dispose();
    browserLiveCaptureRegistration = null;
    disposeBrowserAutomationService?.();
    disposeBrowserAutomationService = null;
    browserAutomationServiceForCapture = null;
    browserSidecarDiagnosticsRuntime?.dispose();
    browserSidecarDiagnosticsRuntime = null;
    unregisterBrowserSidecarControlAdapter?.();
    unregisterExtensionBridgeControlAdapter?.();
    for (const unsub of compositeSurfaceUnsubs) unsub();
    compositeSurfaceUnsubs.clear();
    compositeCdpEventListeners.clear();
    compositeViewLifecycleListeners.clear();
    extensionBridgeControlAdapter?.dispose();
    extensionBridgeActionHandler?.dispose();
    contextCaptureTargetOwners.clear();
    await browserCdpScreencastProducer?.dispose().catch((error: unknown) => {
      logger.debug(
        '[DAEMON RUN] Failed to stop browser screencast producer',
        error,
      );
    });
    browserCdpScreencastProducer = null;
    await browserProfilePasskeys?.dispose();
    browserProfilePasskeys = null;
    await disposeBrowserSidecarControlAdapter?.();
  };
  const stopRecording = async (): Promise<void> => {
    await browserRecordingRuntime?.stop();
    browserRecordingRuntime = null;
    runtimeActionRouteProviderTarget.setBrowserRecordingComposerAttachHandler?.(undefined);
    params.onBrowserRecordingRuntimeReady?.(null);
  };
  return { refreshBrowserRouteOwners, publishBrowserRouteOwners, publishBrowserAutomationRuntimeProvisioner,
    retire, dispose, stopRecording, purgeBrowserStorageForSessionDeleted, purgeBrowserStorageForLogout,
    purgeBrowserStorageForRoleDeactivation };
}
