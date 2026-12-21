import type { ActionId } from '@happier-dev/protocol/actions/actionIds';

/** The inventory Action each native capability probe answers. */
export const NATIVE_INVENTORY_ACTION_BY_PROBE = {
  probeModels: 'agents.models.list',
  probeModes: 'agents.session_modes.list',
  probeConfigOptions: 'agents.config_options.list',
} as const satisfies Record<string, ActionId>;

export type NativeInventoryProbe = keyof typeof NATIVE_INVENTORY_ACTION_BY_PROBE;

export function readNativeInventoryProbeActionId(method: string): ActionId | null {
  return Object.hasOwn(NATIVE_INVENTORY_ACTION_BY_PROBE, method)
    ? NATIVE_INVENTORY_ACTION_BY_PROBE[method as NativeInventoryProbe] : null;
}
