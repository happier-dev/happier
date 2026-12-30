import { configuration } from '@/configuration';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { logger } from '@/ui/logger';
import { DEFAULT_COMPUTER_USE_SETTINGS_V1, readComputerUseSettingsForMachine } from '@happier-dev/protocol/computer/v1';
import type { ActionExecutorContext, SimulatorDeviceOperationV1, SimulatorDeviceResourceV1 } from '@happier-dev/protocol';

import { createBrowserRoutePublication } from '@/daemon/browser/control/routePublication';
import type { BrowserSidecarControlAdapterFactoryResult } from '@/daemon/browser/sidecar/controlAdapter';
import type { ComputerRequesterHost } from '@/daemon/computer/requester';
import { createComputerRoutes, type ComputerRoutes } from '@/daemon/computer/routes';
import type { ComputerRecordingOptions } from '@/daemon/computer/recording';
import { createComposedSimulatorPreviewAdapter, type SimulatorPlatformPreviewAdapter } from '@/daemon/devices/simulator/adapter';
import { createDefaultAndroidSimulatorResourcesDiscovery } from '@/daemon/devices/simulator/android/discovery';
import { createAndroidScrcpyTunnelOwner } from '@/daemon/devices/simulator/android/tunnelOwner';
import { createSimulatorCaptureAdapterForResource } from '@/daemon/devices/simulator/captureAdapters';
import { withSimulatorSidebands } from '@/daemon/devices/simulator/capture/logs';
import { createSimulatorCaptureRegistryReconciler } from '@/daemon/devices/simulator/captureRegistration';
import { createDefaultIosSimulatorResourcesDiscovery } from '@/daemon/devices/simulator/ios/discovery';
import { resolveIosSimulatorNativeProducer } from '@/daemon/devices/simulator/ios/native';
import { createIosSimulatorNativeSession } from '@/daemon/devices/simulator/ios/nativeSession';
import type { HappierProcessRootSource } from '@/daemon/processes/roots/listHappierProcessRoots';
import type { SimulatorInputLeaseManager } from '@/daemon/devices/simulator/lease';
import { createAndroidSimulatorPlatformAdapter } from '@/daemon/devices/simulator/platform/android';
import { createIosSimulatorPlatformAdapter } from '@/daemon/devices/simulator/platform/ios';
import type { SimulatorPreviewRoutes } from '@/daemon/devices/simulator/previewRoutes.types';
import { createSimulatorPreviewDaemonRuntime } from '@/daemon/devices/simulator/runtime';
import { createSimulatorStreamControlBridge } from '@/daemon/devices/simulator/streamControlBridge';
import { createSimulatorDeviceOperations } from '@/daemon/devices/simulator/operations/deviceOperations';
import { createSimulatorDeviceOperationRoutes } from '@/daemon/devices/simulator/operations/routes';
import { createRecordingSessionMediaHost } from '@/daemon/recording/sessionMediaHost';
import { createSessionImageMediaWriter } from '@/session/media/createSessionImageMediaWriter';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';

import type { MachineRoleStopReason } from '../types';


type BrowserRoutePublicationInput = Parameters<typeof createBrowserRoutePublication>[0];
type BrowserResourceOwner = Pick<Extract<BrowserSidecarControlAdapterFactoryResult, { ok: true }>, 'adapter' | 'readProcessRoots' | 'readResourceTargets'>;

export type DevicesRoleContext = Readonly<{
  /** The daemon-level inputs; the browser route publication reads the same object. */
  params: BrowserRoutePublicationInput['params'] & Readonly<{
    simulatorInputLeaseManager?: SimulatorInputLeaseManager;
    onComputerRoutesReady?: (resolveComputer: () => ComputerRoutes | null) => void;
    readRecordingTransferLifecycle?: ComputerRecordingOptions['readTransferLifecycle'];
    onSimulatorPreviewRoutesReady?: (routes: SimulatorPreviewRoutes) => void;
    /** The role stopped: every route it published through these callbacks is withdrawn. */
    onDevicesRoleStopped?: () => void;
  }>;
  /** Runtime-action route providers on the daemon's Action executor (computer, simulator, browser). */
  runtimeActionRouteProviderTarget: BrowserRoutePublicationInput['runtimeActionRouteProviderTarget'] & Readonly<{
    setComputerRoutesProvider?: (provider: (() => ComputerRoutes | null) | null) => void;
    setSimulatorPreviewRoutesProvider?: (provider: (() => SimulatorPreviewRoutes | null) | null) => void;
  }>;
  resolveServerFeaturesSnapshot: BrowserRoutePublicationInput['resolveServerFeaturesSnapshot'];
  readSessionAccountId: BrowserRoutePublicationInput['readSessionAccountId'];
  /** Requester custody is machine core's; computer use consumes it. */
  computerRequesterHost: ComputerRequesterHost;
  /** Machine core's tracked-Session custody; recordings save with the named Session's own Account custody. */
  sessionAccounts: NonNullable<BrowserRoutePublicationInput['sessionAccounts']>;
  /** Daemon work signal: aborts on daemon shutdown. */
  shutdownSignal: AbortSignal;
  loadDevicePools?: () => Promise<readonly SimulatorPlatformPreviewAdapter[]>;
}>;

export type DevicesRoleActivation = Readonly<{
  computerRoutes: () => ComputerRoutes | null;
  simulatorPreviewRoutes: SimulatorPreviewRoutes;
  browser: Readonly<{
    refreshRouteOwners: () => Promise<void>;
    provisionRuntime: ReturnType<typeof createBrowserRoutePublication>['provisionBrowserAutomationRuntime'];
    /** The Agent's process ended; the Session can still be woken, so its sign-ins stay. */
    releaseForEndedRunner: (sessionId: string) => Promise<void>;
    endSimulatorRecordingsForStoppedSession: (sessionId: string) => Promise<void>;
    purgeForSessionDeleted: (sessionId: string) => Promise<void>;
    purgeForLogout: () => Promise<void>;
    /** The managed browser's resources for Guard and the process census (null until one runs). */
    resourceOwner: () => BrowserResourceOwner | null;
  }>;
  /** Long-lived helper processes the role owns. */
  readHelperProcessRoots: () => readonly HappierProcessRootSource[];
  /**
   * `inactive`: the role was turned off, so the data only it can reach (Session and ephemeral
   * browser profiles) is purged first. `shutdown`: the daemon stops; data stays as today.
   */
  stop: (reason?: MachineRoleStopReason) => Promise<void>;
}>;

/**
 * `devices` role: simulator preview, computer use and the browser runtime, with their RPC families
 * and runtime-action routes. Loaded by `import()` only while the role is active; `stop()` withdraws
 * every route it published and stops its helpers.
 */
export async function activateDevicesRole(ctx: DevicesRoleContext): Promise<DevicesRoleActivation> {
  const { params, runtimeActionRouteProviderTarget } = ctx;
  let stopped = false;
  let guardBrowserResourceOwner: BrowserResourceOwner | null = null;
  const androidScrcpyTunnelOwner = createAndroidScrcpyTunnelOwner();
  const iosSimulatorNativeProducer = resolveIosSimulatorNativeProducer();
  const iosSimulatorNativeSession = iosSimulatorNativeProducer.ok
    ? createIosSimulatorNativeSession({ addon: iosSimulatorNativeProducer.addon })
    : null;
  const simulatorStreamControlBridge = createSimulatorStreamControlBridge();
  const localDeviceOperations = createSimulatorDeviceOperations();
  const executeDeviceOperation = (operation: SimulatorDeviceOperationV1, context: ActionExecutorContext) =>
    localDeviceOperations.execute(operation, context.signal);
  const createCaptureAdapter = (resource: SimulatorDeviceResourceV1) => createSimulatorCaptureAdapterForResource(resource, {
    android: {
      ensureServer: androidScrcpyTunnelOwner.ensureServer,
      restartServer: androidScrcpyTunnelOwner.restartServer,
      adaptiveBitrate: true,
    },
    ios: iosSimulatorNativeSession ? { producer: iosSimulatorNativeSession.createProducer(resource.deviceId) } : {},
  });
  const simulatorPreviewAdapter = createComposedSimulatorPreviewAdapter({
    loadPools: ctx.loadDevicePools,
    executeUnlistedLocalDeviceOperation: executeDeviceOperation,
    platforms: [
      { ...createIosSimulatorPlatformAdapter({
        discoverResources: createDefaultIosSimulatorResourcesDiscovery({
          captureAdapterAvailable: iosSimulatorNativeSession !== null,
          readProducerHealth: () => iosSimulatorNativeProducer.health,
        }),
        ...(iosSimulatorNativeSession ? { sendInputCommand: iosSimulatorNativeSession.sendCommand } : {}),
      }), createCaptureAdapter, executeDeviceOperation },
      { ...createAndroidSimulatorPlatformAdapter({
        discoverResources: createDefaultAndroidSimulatorResourcesDiscovery(),
        resolveScrcpyControl: ({ serial }) => androidScrcpyTunnelOwner.getControl({ serial }),
        stopScrcpyControl: () => androidScrcpyTunnelOwner.stop(),
      }), createCaptureAdapter, executeDeviceOperation },
    ],
  });
  const simulatorPreviewRuntime = createSimulatorPreviewDaemonRuntime({
    machineId: params.machineId,
    adapter: simulatorPreviewAdapter,
    dispatchStreamControl: simulatorStreamControlBridge.dispatch,
    ...(params.simulatorInputLeaseManager ? { leaseManager: params.simulatorInputLeaseManager } : {}),
    ...(params.liveStreamCaptureRegistry
      ? {
          captureReconciler: createSimulatorCaptureRegistryReconciler({
            registry: params.liveStreamCaptureRegistry,
            createAdapter: (resource) => {
              const selected = simulatorPreviewAdapter.resolveCaptureAdapter(resource);
              if (!selected) return null;
              const adapter = withSimulatorSidebands(resource, selected.adapter,
                (sourceId, listener) => browserRoutePublication.subscribeSimulatorRecordingChanges(sourceId, listener));
              return { ...selected, adapter: simulatorStreamControlBridge.wrapCaptureAdapter(adapter) };
            },
          }),
        }
      : {}),
  });
  const simulatorPreviewRoutes = createSimulatorDeviceOperationRoutes({
    previewRoutes: simulatorPreviewRuntime.routes,
    execute: simulatorPreviewAdapter.executeDeviceOperation,
    mediaWriter: createSessionImageMediaWriter({
      workingDirectory: configuration.happyHomeDir,
      storage: 'daemon',
      pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
    }),
  });
  // Driver installation/capture is lazy and follows an approved explicit-target Action,
  // never daemon startup. Native lifecycle uses the already-published capture registry.
  let computerRoutes: ComputerRoutes | null = params.liveStreamCaptureRegistry
    ? createComputerRoutes({
        machineId: params.machineId,
        machineDisplayName: params.currentMachineHost ?? undefined,
        registry: params.liveStreamCaptureRegistry,
        defaultDisplayId: process.env.DISPLAY,
        recording: {
          workingDirectory: configuration.happyHomeDir,
          readTransferLifecycle: params.readRecordingTransferLifecycle,
          ...createRecordingSessionMediaHost({
            credentials: params.credentials, serverHttpBaseUrl: params.serverBaseUrl,
            machineId: params.machineId, currentMachineHost: params.currentMachineHost ?? '',
            currentMachineHomeDir: params.currentMachineHomeDir ?? '',
            signal: ctx.shutdownSignal,
            mutationCustody: params.daemonSessionMutationCustody, sessionAccounts: ctx.sessionAccounts,
            title: 'Computer recording',
            resolveMediaPlacement: (context, workingDirectory) => params.getApiMachineForSessions()
              ?.resolveRecordingMediaPlacement(context, workingDirectory, ctx.shutdownSignal),
          }),
        },
        requesterHost: ctx.computerRequesterHost,
        resolveProviderSettings: () => {
          const settings = getActiveAccountSettingsSnapshot()?.settings;
          return settings ? readComputerUseSettingsForMachine(settings, params.machineId) : DEFAULT_COMPUTER_USE_SETTINGS_V1;
        },
      })
    : null;
  const resolveComputer = () => computerRoutes;
  runtimeActionRouteProviderTarget.setComputerRoutesProvider?.(resolveComputer);
  // Machine registration may finish after startup: the core attachment cache keeps what these
  // callbacks publish and replays it onto each Machine transport as one owned RPC set.
  params.onComputerRoutesReady?.(resolveComputer);
  const browserRoutePublication = createBrowserRoutePublication({
    params,
    runtimeActionRouteProviderTarget,
    resolveServerFeaturesSnapshot: ctx.resolveServerFeaturesSnapshot,
    readSessionAccountId: ctx.readSessionAccountId,
    sessionAccounts: ctx.sessionAccounts,
    shutdownSignal: ctx.shutdownSignal,
    setGuardBrowserResourceOwner: (owner) => { guardBrowserResourceOwner = owner; },
  });
  browserRoutePublication.publishDesignRenderRoute();
  // Browser artifact verification is optional to control readiness. The same
  // refresh owner publishes routes only after its source and feature proof;
  // retirement disposes a late adapter before it can become reachable.
  void browserRoutePublication.refreshBrowserRouteOwners().catch((error) => {
    logger.debug('[DAEMON RUN] Browser route startup refresh failed (non-fatal)', error);
  });
  runtimeActionRouteProviderTarget.setSimulatorPreviewRoutesProvider?.(() => simulatorPreviewRoutes);
  params.onSimulatorPreviewRoutesReady?.(simulatorPreviewRoutes);

  return {
    computerRoutes: resolveComputer,
    simulatorPreviewRoutes,
    browser: {
      refreshRouteOwners: browserRoutePublication.refreshBrowserRouteOwners,
      provisionRuntime: browserRoutePublication.provisionBrowserAutomationRuntime,
      releaseForEndedRunner: browserRoutePublication.releaseBrowserForEndedRunner,
      endSimulatorRecordingsForStoppedSession: browserRoutePublication.endSimulatorRecordingsForStoppedSession,
      purgeForSessionDeleted: browserRoutePublication.purgeBrowserStorageForSessionDeleted,
      purgeForLogout: browserRoutePublication.purgeBrowserStorageForLogout,
      resourceOwner: () => guardBrowserResourceOwner,
    },
    readHelperProcessRoots: () => [],
    stop: async (reason = 'shutdown') => {
      if (stopped) return;
      stopped = true;
      // Retire first so a late browser refresh cannot publish after the withdrawal.
      browserRoutePublication.retire();
      params.onDevicesRoleStopped?.();
      // The purge settles each profile's engine before deleting its bytes.
      if (reason === 'inactive') await browserRoutePublication.purgeBrowserStorageForRoleDeactivation();
      runtimeActionRouteProviderTarget.setComputerRoutesProvider?.(null);
      const retiringComputerRoutes = computerRoutes;
      computerRoutes = null;
      await retiringComputerRoutes?.dispose();
      await browserRoutePublication.dispose();
      runtimeActionRouteProviderTarget.setSimulatorPreviewRoutesProvider?.(null);
      await simulatorPreviewRuntime.stop();
      guardBrowserResourceOwner = null;
      await iosSimulatorNativeSession?.stop().catch((error: unknown) => {
        logger.debug('[DAEMON RUN] Failed to stop iOS simulator native session', error);
      });
    },
  };
}
