import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ManagedCredentialSelectionV1, ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { ManagedAcquireInputV1Schema, resolveManagedAcquireReviewV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { formatManagedAcquireReviewLine, managedAcquireApprovalPresentation } from '@happier-dev/protocol/actions/specs/managedAcquireApproval';

import { BUNDLED_MACHINE_PROVISIONER_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { storage } from '@/sync/domains/state/storageStore';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { resolveServerScopedMachines } from '@/sync/domains/machines/resolveServerScopedMachines';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { machineInventoryPresentation } from '@/sync/store/machineInventoryPresentation';
import { t } from '@/text';
import { getSettledMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

/** The provider's own declaration of its machines; null for a provider this app can't read. */
export function readManagedProvisionerDescriptor(provider: PluginContributionIdentityV1) {
    return BUNDLED_MACHINE_PROVISIONER_DECLARATIONS[buildQualifiedPluginContributionKey(provider)]?.descriptor ?? null;
}

/** What the person knows a managed resource as: its provider and kind ("Lima VM"), from the provisioner's own declaration. */
export function describeManagedProvisionerKind(provider: PluginContributionIdentityV1): Readonly<{ provider: string; name: string }> | null {
    const declaration = BUNDLED_MACHINE_PROVISIONER_DECLARATIONS[buildQualifiedPluginContributionKey(provider)];
    if (!declaration) return null;
    const localized = createPluginLocalizedTextResolver({ projection: null });
    const title = localized(declaration.contribution.pluginId, declaration.descriptor.title);
    const kind = declaration.descriptor.kindTitle ? localized(declaration.contribution.pluginId, declaration.descriptor.kindTitle) : null;
    return { provider: title, name: kind ? t('managedMachines.detail.kindFact', { provider: title, kind }) : title };
}

/**
 * What a provider's machines are, from its own declaration (machine-pick-1204 Kind filter): a sandbox wherever it
 * runs, else a machine in the cloud; null for one on your own hardware or a provider this app can't read.
 */
export function classifyManagedProvisionerKind(provider: PluginContributionIdentityV1): 'sandbox' | 'cloud' | null {
    const descriptor = readManagedProvisionerDescriptor(provider);
    if (!descriptor) return null;
    if (descriptor.enrollmentRole === 'sandbox') return 'sandbox';
    return descriptor.billing.location === 'cloud' ? 'cloud' : null;
}

type ManagedMachineKindFacts = Readonly<{
    launch?: Readonly<{ provider: PluginContributionIdentityV1 }>;
    enrollmentIdentity?: ManagedMachineV1['enrollmentIdentity'];
}>;

/** What one made machine is: its provider's declaration, else the role it was enrolled with. A private preset may name neither. */
export function classifyManagedMachineKind(managed: ManagedMachineKindFacts | undefined): 'sandbox' | 'cloud' | null {
    return (managed?.launch ? classifyManagedProvisionerKind(managed.launch.provider) : null)
        ?? (managed?.enrollmentIdentity?.role === 'sandbox' ? 'sandbox' : null);
}

/**
 * Whether turning Happier's firewall on is offered as a Fix. A provider runs its sandboxes through a program inside
 * them, over a connection that firewall could cut; a server of one's own keeps its SSH. `unknown`: Happier made the
 * machine and this device can't read what it is (yet), so nothing is offered.
 */
export function readHappierFirewallFix(machine: Readonly<{ managedMachineRef?: unknown }>,
    managed: ManagedMachineKindFacts | undefined): 'offer' | 'sandbox' | 'unknown' {
    if (classifyManagedMachineKind(managed) === 'sandbox') return 'sandbox';
    if (!managed) return machine.managedMachineRef ? 'unknown' : 'offer';
    return managed.enrollmentIdentity || managed.launch && readManagedProvisionerDescriptor(managed.launch.provider) ? 'offer' : 'unknown';
}

/** A sandbox on the person's own computer holds one Session; other machines can share several. */
export function isLocalSandboxProvisioner(provider: PluginContributionIdentityV1): boolean {
    const descriptor = readManagedProvisionerDescriptor(provider);
    return descriptor?.enrollmentRole === 'sandbox' && descriptor.billing.location === 'local';
}

/** Whether a personal preset of this provider can name the Home itself as its "Managed from"; the Home reads only plain content. */
export function canHomeManageProvider(provider: PluginContributionIdentityV1, encryptionMode: 'plain' | 'e2ee' | null): boolean {
    return encryptionMode === 'plain' && BUNDLED_MACHINE_PROVISIONER_DECLARATIONS[buildQualifiedPluginContributionKey(provider)]?.runsOnHome === true;
}

/**
 * The person's own provider account that machines of this kind run on when their Home starts them with no machine of
 * theirs in between; null when no such account is chosen, or the Home can't start this provider by itself. A server
 * reached over SSH is set up by the Home itself, which it only does for content it can read.
 */
export function readHomeRunnableProviderAccount(provider: PluginContributionIdentityV1,
    credentials: readonly ManagedCredentialSelectionV1[] | undefined, encryptionMode: 'plain' | 'e2ee' | null): QualifiedConnectedAccountRef | null {
    const declaration = BUNDLED_MACHINE_PROVISIONER_DECLARATIONS[buildQualifiedPluginContributionKey(provider)];
    if (!declaration?.runsOnHome || !declaration.descriptor.bootstrapTransport && encryptionMode !== 'plain') return null;
    for (const credential of credentials ?? []) {
        if ('account' in credential && credential.account.service.pluginId === provider.pluginId) return credential.account;
    }
    return null;
}

/** A Machine by its settled name; null when this device can't name it yet. */
export function readSettledMachineName(machineId: string, serverId?: string | null): string | null {
    const home = serverId ?? getActiveServerSnapshot().serverId;
    if (!home) return null;
    const state = storage.getState();
    const machine = resolveServerScopedMachine(state, home, machineId);
    return getSettledMachineDisplayName(machine, machineInventoryPresentation(storage).home(state, home, 'name') ?? []);
}

/** The computer the Home made as this managed resource, by its settled name; null when this device can't name it. */
export function readSettledManagedMachineName(managedId: string, serverId: string): string | null {
    const state = storage.getState();
    const machine = resolveServerScopedMachines({ serverId, activeServerId: getActiveServerSnapshot().serverId, activeMachineRecords: state.machines,
        machineListByServerId: state.machineListByServerId, machineRecordsByServerId: state.machineRecordsByServerId,
        machineListStatusByServerId: state.machineListStatusByServerId })?.find(row => row.managedMachineRef?.managedId === managedId);
    return machine ? readSettledMachineName(machine.id, serverId) : null;
}

/**
 * A managed Create's fact line as the person reads it: the kind in words and the machine that manages it ("Lima VM
 * on Studio Mac"), then the facts Protocol's line keeps. A kind this app can't name leaves the provider out rather
 * than showing its raw id. Null when the input is not a Create.
 */
export function describeManagedAcquireApprovalLine(actionArgs: unknown, serverId?: string | null): string | null {
    const parsed = ManagedAcquireInputV1Schema.safeParse(actionArgs);
    if (!parsed.success) return null;
    const review = managedAcquireApprovalPresentation.projectInput(parsed.data);
    const { selection } = parsed.data;
    const kind = selection.kind === 'one-off' ? describeManagedProvisionerKind(selection.launch.provider)?.name ?? null : null;
    const controllerId = resolveManagedAcquireReviewV1(parsed.data).controller?.machineId;
    const machine = controllerId ? readSettledMachineName(controllerId, serverId) : null;
    const label = kind && machine ? t('managedMachines.detail.kindOnMachine', { kind, machine }) : kind;
    // A provisioner title the request reviewed already reads as words; only a raw fallback is dropped.
    const reviewedTitle = selection.kind === 'one-off' && review.provider !== selection.launch.provider.pluginId ? review.provider : null;
    return formatManagedAcquireReviewLine(review, label ?? reviewedTitle);
}
