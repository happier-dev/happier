import { HUGE_ICON_REGISTRY } from './iconRegistryHuge.generated';
import type { IconName } from './iconRegistry.generated';

/**
 * Concepts in `scripts/icons/mapping.json` that do not yet have a HugeIcons
 * equivalent and fall through to the lazy Phosphor registry. Keeping this tiny
 * list alongside `HUGE_ICON_REGISTRY` lets allowlist checks stay synchronous
 * without statically importing `iconRegistry.generated` (~798 KB of Phosphor).
 * Verified against `ICON_REGISTRY` by `iconRegistryCoverage.test.ts`.
 */
export const PHOSPHOR_ONLY_ICON_NAMES: ReadonlySet<string> = new Set<string>([
    'backspace',
    'brain',
    'diamond',
    'markdown-logo',
    'phone-hang-up',
    'planet',
    'plug',
    'storefront',
    'waveform',
    'wifi-slash',
]);

export function isKnownIconName(value: unknown): value is IconName {
    return typeof value === 'string'
        && (Object.hasOwn(HUGE_ICON_REGISTRY, value) || PHOSPHOR_ONLY_ICON_NAMES.has(value));
}
