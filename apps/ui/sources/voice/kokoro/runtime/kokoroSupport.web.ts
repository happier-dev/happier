export function isKokoroRuntimeSupported(
    _globals?: Partial<typeof globalThis>,
    _overrides?: { platformOs?: string; hasNativeModule?: boolean },
): boolean {
    return false;
}
