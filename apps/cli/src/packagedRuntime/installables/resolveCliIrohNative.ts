import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';

import { ensureOptionalRuntime, resolveInstalledOptionalRuntime } from './optionalRuntimes';

export async function resolveCliIrohNative(mode: 'daemon-startup' | 'managed-https') {
  const { loadIrohNodeNativeAtPath, SUPPORTED_IROH_NODE_TARGETS } = await import('@happier-dev/iroh-native/node');
  const key = INSTALLABLE_KEYS.IROH_NATIVE;
  const unavailable = { available: false, reason: 'native_unavailable',
    message: 'Iroh native lifecycle addon is unavailable', addonPath: null } as const;
  if (!SUPPORTED_IROH_NODE_TARGETS.some((target) => target === `${process.platform}-${process.arch}`)) return unavailable;

  const reportFailure = (error: unknown) => process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  try {
    if (mode === 'managed-https') return loadIrohNodeNativeAtPath(await ensureOptionalRuntime(key));
    const path = await resolveInstalledOptionalRuntime(key);
    if (path) return loadIrohNodeNativeAtPath(path);
    void ensureOptionalRuntime(key).then(
      () => process.stderr.write('Iroh native addon installed. Restart the daemon to use direct connections.\n'),
      reportFailure,
    );
  } catch (error) {
    reportFailure(error);
  }
  return unavailable;
}
