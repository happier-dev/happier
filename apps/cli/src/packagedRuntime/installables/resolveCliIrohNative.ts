import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';

import { ensureOptionalRuntime, resolveInstalledOptionalRuntime } from './optionalRuntimes';

type IrohNativeResult = ReturnType<typeof import('@happier-dev/iroh-native/node').loadIrohNodeNativeAtPath>;

export async function resolveCliIrohNative(mode: 'wait' | 'dont-wait'): Promise<IrohNativeResult> {
  const { loadIrohNodeNativeAtPath, SUPPORTED_IROH_NODE_TARGETS } = await import('@happier-dev/iroh-native/node');
  const key = INSTALLABLE_KEYS.IROH_NATIVE;
  const unavailable = { available: false, reason: 'native_unavailable',
    message: 'Iroh native lifecycle addon is unavailable', addonPath: null } as const;
  if (!SUPPORTED_IROH_NODE_TARGETS.some((target) => target === `${process.platform}-${process.arch}`)) return unavailable;

  const reportFailure = (error: unknown) => process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  try {
    if (mode === 'wait') return loadIrohNodeNativeAtPath(await ensureOptionalRuntime(key));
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

/** An npm install carries no addon: use the one downloaded for it, and release nothing until it is there. */
export async function trimCliProcessAllocator(): Promise<boolean> {
  const addonPath = await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.IROH_NATIVE);
  if (!addonPath) return false;
  const { trimProcessAllocator } = await import('@happier-dev/iroh-native/node');
  return await trimProcessAllocator(addonPath);
}

export async function requireCliIrohNative(): Promise<Extract<IrohNativeResult, { available: true }>['native']> {
  const loaded = await resolveCliIrohNative('wait');
  if (!loaded.available) {
    const { IrohError } = await import('@happier-dev/iroh-native/node');
    throw new IrohError('unavailable', loaded.message);
  }
  return loaded.native;
}
