import type { IconName } from '@/components/ui/icons/Icon';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import type { WorkspaceAddressV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { t } from '@/text';

type NameParts = Readonly<{ name: string; hint: string | null }>;

/** The SSH Remote Host provisioner uses the canonical server glyph; Coder workspaces use the terminal glyph. */
export const REMOTE_HOST_SSH_PROVISIONER_PLUGIN_ID = 'happier.machine.ssh';

export function managedCheckoutIcon(providerPluginId: string | null | undefined): IconName {
  return providerPluginId === REMOTE_HOST_SSH_PROVISIONER_PLUGIN_ID ? 'hard-drives' : 'terminal';
}

/**
 * Where the checkout chip says the files live (remote workspaces lab `project-ok`): a Machine by its name, or an
 * attached workspace by its own name with "via <controller>" as the hint the chip already draws after a name.
 * A name still resolving stays empty, never a placeholder (owner 11-15).
 */
export function describeManagedCheckoutPlace(input: Readonly<{
  controllerMachineId: string;
  machineNameParts: (machineId: string) => NameParts | null;
  /** The attached workspace's name from the managed resource owner; null while it resolves. */
  managedName: string | null;
  /** The managed provisioner plugin id (SSH Remote Host vs Coder) that selects the provider glyph. */
  providerPluginId?: string | null;
}>): Readonly<{ machineName: string; machineNameParts: NameParts; machineIcon: IconName }> {
  const name = input.managedName?.trim() ?? '';
  const controller = input.machineNameParts(input.controllerMachineId)?.name ?? '';
  const hint = name && controller ? t('projects.checkouts.via', { machine: controller }) : null;
  return {
    machineName: name,
    machineNameParts: { name, hint },
    machineIcon: managedCheckoutIcon(input.providerPluginId),
  };
}

/**
 * The current checkout row inside the checkout chip popover for an attached remote workspace (lab `project-chip`):
 * keeps the workspace/host name, branch, controller hint, and provider glyph visible even for single-checkout projects.
 */
export function describeLocalManagedCheckoutItem(input: Readonly<{
  place: Readonly<{ machineName: string; machineNameParts: NameParts; machineIcon: IconName }>;
  branch: string | null;
  path: string;
  fallbackTitle: string;
}>): Readonly<{ title: string; subtitle: string; icon: IconName }> {
  const branchOrFolder = input.branch ?? input.fallbackTitle;
  const title = [input.place.machineName || null, branchOrFolder || null].filter(Boolean).join(' · ');
  const subtitle = [input.place.machineNameParts.hint, input.path].filter(Boolean).join(' · ');
  return { title, subtitle, icon: input.place.machineIcon };
}

/**
 * The place a checkout lives, from its exact address: a Machine, or an attached workspace (its managed resource).
 * A managed checkout names no Machine of its own, so comparing flat Machine ids would hide its siblings.
 */
export function checkoutPlaceKey(address: WorkspaceAddressV2): string {
  return 'kind' in address && address.kind === 'managed'
    ? JSON.stringify([address.serverId, 'managed', address.managedId])
    : JSON.stringify([address.serverId, 'machine', address.machineId]);
}

/**
 * A sibling checkout in the chip's menu, by its place (lab `project-chip`): a Machine under "Other machines" with its
 * name, or an attached workspace under "On servers" with its own name and "via <controller>". A name still resolving
 * stays out of the line, never a placeholder.
 */
export function describeSiblingCheckoutPlace(ref: WorkspaceRefV1, names: Readonly<{
  machineName: (machineId: string) => string;
  managedName: (managedId: string) => string | null;
  managedProviderPluginId?: (managedId: string) => string | null;
}>): Readonly<{ subtitle: string; category: string; icon: IconName }> {
  const address = workspaceAddressFromRefV2(ref);
  if ('kind' in address && address.kind === 'managed') {
    const controller = names.machineName(address.controller.machineId);
    const parts = [names.managedName(address.managedId)?.trim() || null,
      controller ? t('projects.checkouts.via', { machine: controller }) : null, address.rootPath];
    return {
      subtitle: parts.filter(Boolean).join(' · '),
      category: t('projects.checkouts.onServers'),
      icon: managedCheckoutIcon(names.managedProviderPluginId?.(address.managedId)),
    };
  }
  const machine = names.machineName(address.machineId);
  return { subtitle: [machine || null, address.rootPath].filter(Boolean).join(' · '),
    category: t('projects.checkouts.otherMachines'), icon: 'desktop' };
}

/**
 * The chip menu's headings: the places other checkouts live, by the categories `describeSiblingCheckoutPlace` sorts them
 * into. This checkout's own group and the Open operation stay untitled.
 */
export function checkoutPlaceCategoryTitles(): Readonly<Record<string, string>> {
  const otherMachines = t('projects.checkouts.otherMachines');
  const onServers = t('projects.checkouts.onServers');
  return { [otherMachines]: otherMachines, [onServers]: onServers };
}
