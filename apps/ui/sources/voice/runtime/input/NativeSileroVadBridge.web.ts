import type { NativeVadBridge } from './NativeVadController';

export async function resolveNativeSileroVadBridge(
    _nativeModule?: unknown,
    _options?: Readonly<{ frameSource?: unknown }>,
): Promise<NativeVadBridge | null> {
    return null;
}
