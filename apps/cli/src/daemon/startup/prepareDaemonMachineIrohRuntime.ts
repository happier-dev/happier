import { resolveDescriptorApplicationOrigin, type HomeApplicationCarrierEligibility } from '@happier-dev/cli-common/homeEnrollment';
import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol';
import { createDaemonMachineIrohRuntime } from '../peer/iroh/daemonMachineIrohRuntime';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { reportAccountConnectionProviderBrokerOpenFailure, withAccountConnectionProviderBrokerFailureDiagnostic, type OpenAccountConnectionProviderBrokerAccess } from '@/providers/broker/accountConnectionClient';
import { logger } from '@/ui/logger';
import { resolveCliIrohNative } from '@/packagedRuntime/installables/resolveCliIrohNative';

export function createNativeRuntimeAbsentProviderBrokerError(request: Parameters<OpenAccountConnectionProviderBrokerAccess>[0]) {
  const diagnostic = { reason: 'native_runtime_absent' } as const;
  reportAccountConnectionProviderBrokerOpenFailure(diagnostic);
  return withAccountConnectionProviderBrokerFailureDiagnostic(createProviderErrorV1('provider_endpoint_unavailable', {
    connectionId: request.connectionId, machineId: request.targetMachineId,
  }), diagnostic);
}

/** The daemon startup policy; Home transport selection remains independent. */
export async function prepareDaemonMachineIrohRuntime(input: Readonly<{
  applicationCarrierEligibility: HomeApplicationCarrierEligibility;
  homeDescriptor?: Pick<HomeConnectionDescriptorV1, 'endpoints'>;
  readRuntimeOptions(): Parameters<typeof createDaemonMachineIrohRuntime>[0];
}>) {
  const options = input.applicationCarrierEligibility === 'standard_only' ? null : input.readRuntimeOptions();
  // Startup stops when it can't reach such a Home, so the first start of an npm install waits for its download.
  const irohIsTheOnlyRoute = input.homeDescriptor !== undefined && resolveDescriptorApplicationOrigin(input.homeDescriptor) === null;
  const runtime = options && await createDaemonMachineIrohRuntime({
    ...options,
    ...(options.native ? {} : { nativeLoad: options.nativeLoad ?? await resolveCliIrohNative(irohIsTheOnlyRoute ? 'wait' : 'dont-wait') }),
  });
  const decision = runtime?.available
    ? { status: 'created', reason: input.applicationCarrierEligibility } as const
    : { status: 'skipped', reason: runtime?.reason ?? 'standard_only' } as const;
  try { logger.infoFile('[DAEMON RUN] Native Machine Iroh runtime decision', decision); }
  catch { /* Diagnostics cannot change startup or cleanup custody. */ }
  return runtime;
}
