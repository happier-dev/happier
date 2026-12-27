import { resolveDescriptorApplicationOrigin, type HomeApplicationCarrierEligibility } from '@happier-dev/cli-common/homeEnrollment';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { createDaemonMachineIrohRuntime } from '../peer/iroh/daemonMachineIrohRuntime';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { reportAccountConnectionProviderBrokerOpenFailure, withAccountConnectionProviderBrokerFailureDiagnostic, type OpenAccountConnectionProviderBrokerAccess } from '@/providers/broker/accountConnectionClient';
import { logger } from '@/ui/logger';
import { resolveCliIrohNative } from '@/packagedRuntime/installables/resolveCliIrohNative';
import { resolveInstalledOptionalRuntime } from '@/packagedRuntime/installables/optionalRuntimes';
import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';

export function createNativeRuntimeAbsentProviderBrokerError(request: Parameters<OpenAccountConnectionProviderBrokerAccess>[0]) {
  const diagnostic = { reason: 'native_runtime_absent' } as const;
  reportAccountConnectionProviderBrokerOpenFailure(diagnostic);
  return withAccountConnectionProviderBrokerFailureDiagnostic(createProviderErrorV1('provider_endpoint_unavailable', {
    connectionId: request.connectionId, machineId: request.targetMachineId,
  }), diagnostic);
}

type HomeRoutes = Pick<HomeConnectionDescriptorV1, 'endpoints'>;

function isIrohTheOnlyRoute(homeDescriptor: HomeRoutes | undefined): boolean {
  return homeDescriptor !== undefined && resolveDescriptorApplicationOrigin(homeDescriptor) === null;
}

/** Why a daemon that has already exited couldn't start: its Home has no route but Iroh, and Iroh isn't installed. */
export async function readMissingIrohForHome(homeDescriptor: HomeRoutes | undefined): Promise<'native_unavailable' | undefined> {
  if (!isIrohTheOnlyRoute(homeDescriptor)) return undefined;
  return await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.IROH_NATIVE) ? undefined : 'native_unavailable';
}

/** The daemon startup policy; Home transport selection remains independent. */
export async function prepareDaemonMachineIrohRuntime(input: Readonly<{
  applicationCarrierEligibility: HomeApplicationCarrierEligibility;
  homeDescriptor?: HomeRoutes;
  readRuntimeOptions(): Parameters<typeof createDaemonMachineIrohRuntime>[0];
}>) {
  const options = input.applicationCarrierEligibility === 'standard_only' ? null : input.readRuntimeOptions();
  // Startup stops when it can't reach such a Home, so the first start of an npm install waits for its download.
  const runtime = options && await createDaemonMachineIrohRuntime({
    ...options,
    ...(options.native ? {} : { nativeLoad: options.nativeLoad ?? await resolveCliIrohNative(isIrohTheOnlyRoute(input.homeDescriptor) ? 'wait' : 'dont-wait') }),
  });
  const decision = runtime?.available
    ? { status: 'created', reason: input.applicationCarrierEligibility } as const
    : { status: 'skipped', reason: runtime?.reason ?? 'standard_only' } as const;
  try { logger.infoFile('[DAEMON RUN] Native Machine Iroh runtime decision', decision); }
  catch { /* Diagnostics cannot change startup or cleanup custody. */ }
  return runtime;
}
