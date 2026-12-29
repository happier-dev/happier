import { addAbortListener } from 'node:events';
import type { ManagedHomeHttpsBinding } from '@happier-dev/iroh-native/node';

import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';

export type CertificateScope = 'home' | 'accountService';
type Transport = ReturnType<typeof import('./managedHomeHttpsTransport').createManagedHomeHttpsTransport>;
type HeldBinding = { handle: string; transport: Transport };
type Preparation = { promise: Promise<Transport>; waiters: number };
type ManagedRoute = {
  origin: string;
  reference: string;
  proxyUrl: string | undefined;
  binding?: HeldBinding;
  preparing?: Preparation;
};

// The installed policy selects one origin for each purpose. Shared callers wait
// for the same preparation, and reconnect rechecks the OS grant behind its reference.
const routes = new Map<CertificateScope, ManagedRoute>();

function retireBinding(binding: HeldBinding | undefined): void {
  if (binding) void binding.transport.close().catch(() => {
    process.emitWarning('Failed to release a managed Home certificate connection.');
  });
}

export function retainManagedHomeHttpsRoute(
  scope: CertificateScope,
  permits: (origin: string, reference: string) => boolean,
): void {
  const route = routes.get(scope);
  if (!route || permits(route.origin, route.reference)) return;
  routes.delete(scope);
  retireBinding(route.binding);
}

export async function resolveManagedHomeHttpsTransport(input: Readonly<{
  scope: CertificateScope;
  origin: string;
  reference: string;
  proxyUrl?: string;
  recheck: boolean;
  signal?: AbortSignal;
  trial?: true;
}>): Promise<Transport> {
  const { scope, origin, reference, proxyUrl, signal, trial } = input;
  signal?.throwIfAborted();
  if (!trial) {
    retainManagedHomeHttpsRoute(scope, (heldOrigin, heldReference) => heldOrigin === origin && heldReference === reference
      && routes.get(scope)?.proxyUrl === proxyUrl);
  }
  const route: ManagedRoute = (!trial ? routes.get(scope) : undefined) ?? { origin, reference, proxyUrl };
  if (!trial) routes.set(scope, route);
  if (route.binding && !input.recheck && !route.preparing) return route.binding.transport;

  const prepare = async (): Promise<Transport> => {
    const [{ IrohNativeOperationError }, {
      createManagedHomeHttpsTransport, readManagedHomeHttpsFailure, readManagedHomeProxy,
    }, loaded] = await Promise.all([
      import('@happier-dev/iroh-native/node'), import('./managedHomeHttpsTransport'),
      import('@/packagedRuntime/installables/resolveCliIrohNative').then(({ resolveCliIrohNative }) => resolveCliIrohNative('wait')),
    ]);
    if (!loaded.available || !loaded.native.prepareManagedHomeHttps || !loaded.native.stopManagedHomeHttps) {
      throw new HomeClientCertificateUnavailableError('managed_identity_unavailable');
    }
    const stop = loaded.native.stopManagedHomeHttps;
    const previous = route.binding;
    const relevant = () => (trial || routes.get(scope) === route) && route.preparing === pending;
    let lease: ManagedHomeHttpsBinding;
    try {
      lease = await loaded.native.prepareManagedHomeHttps({
        origin, reference, proxy: readManagedHomeProxy(proxyUrl), ...(previous ? { previousHandle: previous.handle } : {}),
      });
    } catch (error) {
      if (relevant()) {
        route.binding = undefined;
        retireBinding(previous);
      }
      if (error instanceof IrohNativeOperationError) {
        throw readManagedHomeHttpsFailure(error.nativeCode) ?? new HomeClientCertificateUnavailableError('managed_identity_unavailable');
      }
      throw error;
    }
    if (previous?.handle === lease.handle) {
      if (relevant()) return previous.transport;
      throw new HomeClientCertificateUnavailableError('managed_identity_unavailable');
    }
    const transport = createManagedHomeHttpsTransport(origin, lease, () => stop(lease.handle));
    const binding = { handle: lease.handle, transport };
    if (!relevant()) {
      retireBinding(binding);
      throw new HomeClientCertificateUnavailableError('managed_identity_unavailable');
    }
    route.binding = binding;
    retireBinding(previous);
    return transport;
  };
  const pending = route.preparing ?? { promise: prepare(), waiters: 0 };
  route.preparing = pending;
  pending.waiters++;
  let listener: ReturnType<typeof addAbortListener> | undefined;
  try {
    if (!signal) return await pending.promise;
    return await Promise.race([pending.promise, new Promise<never>((_, reject) => {
      listener = addAbortListener(signal, () => reject(signal.reason));
    })]);
  } finally {
    listener?.[Symbol.dispose]();
    pending.waiters--;
    if (route.preparing === pending && pending.waiters === 0) route.preparing = undefined;
  }
}
