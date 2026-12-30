import type { MachineIsolationConfiguredSandboxV1 } from '@happier-dev/protocol/machines/machineIsolationPolicyV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { MachineIsolationPolicyV1 } from '@happier-dev/protocol/machines/machineIsolationV1';
import type { MachineAuthorityPresentationV1 } from '@happier-dev/protocol/machines/machineAuthorityV1';
import { describeMachineShareTrust } from '@/components/sharing/machines/machineShareTrust';

import { BUNDLED_MACHINE_PROVISIONER_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { resolvePluginLocalizedText } from '@/sync/domains/plugins/ui/i18n';
import { t } from '@/text';

import { MACHINE_ISOLATION_WORK_KINDS } from './machineIsolationChoices';

export function readBundledConfiguredSandboxType(entry: MachineIsolationConfiguredSandboxV1 | undefined): string | undefined {
    if (!entry) return undefined;
    const declaration = BUNDLED_MACHINE_PROVISIONER_DECLARATIONS[buildQualifiedPluginContributionKey(entry.provisioner)];
    return declaration && resolvePluginLocalizedText({
        projection: null, pluginId: entry.provisioner.pluginId, value: declaration.descriptor.title,
    });
}

/**
 * The sentences that say a Machine's isolation policy back in plain words. The Isolation page leads with it and
 * Security and Overview show it as their row value; nothing else words the policy.
 */
export function describeMachineIsolationPolicy(input: Readonly<{
    policy: MachineIsolationPolicyV1;
    authority: Pick<MachineAuthorityPresentationV1, 'separateUsers' | 'isolation'>;
    machineName: string;
    /** A configured sandbox's preset name, or null while it is unknown. */
    nameOf: (configuredSandboxId: string) => string | null;
}>): readonly string[] {
    const { policy, machineName, authority } = input;
    const placement = authority.separateUsers.placement;
    // An unknown placement (the platform isn't read yet) says nothing about users; it is not a recipient's trust lead.
    const userIsolation = placement !== 'daemon' && placement !== null
        ? describeMachineShareTrust(placement, false, machineName, authority.isolation).lead : null;
    const name = (id: string) => input.nameOf(id) ?? readBundledConfiguredSandboxType(policy.configuredSandboxes[id])
        ?? t('machineDetailPage.isolation.summary.unnamed');
    const choices = MACHINE_ISOLATION_WORK_KINDS.map(kind => policy.workKinds[kind]);
    const [first] = choices;
    const same = first !== undefined && choices.every(choice => choice.kind === first.kind
        && (choice.kind === 'directly' || first.kind === 'sandbox'
            && choice.configuredSandboxId === first.configuredSandboxId && choice.lifecycle === first.lifecycle));
    if (same && first) {
        // Direct sandbox placement does not mean that everyone shares Happier's operating-system user.
        if (first.kind === 'directly' && userIsolation) return [userIsolation];
        return [...(userIsolation ? [userIsolation] : []), first.kind === 'directly' ? t('machineDetailPage.isolation.summary.allDirectly', { machine: machineName })
            : first.lifecycle === 'fresh' ? t('machineDetailPage.isolation.summary.allFresh', { name: name(first.configuredSandboxId) })
            : t('machineDetailPage.isolation.summary.allKept', { name: name(first.configuredSandboxId) })];
    }
    return [...(userIsolation ? [userIsolation] : []), ...MACHINE_ISOLATION_WORK_KINDS.map(kind => {
        const choice = policy.workKinds[kind];
        const subject = t(`machineDetailPage.isolation.workKinds.${kind}`);
        return choice.kind === 'directly' ? t('machineDetailPage.isolation.summary.directly', { kind: subject, machine: machineName })
            : choice.lifecycle === 'fresh' ? t('machineDetailPage.isolation.summary.fresh', { kind: subject, name: name(choice.configuredSandboxId) })
            : t('machineDetailPage.isolation.summary.kept', { kind: subject, name: name(choice.configuredSandboxId) });
    })];
}

/**
 * Where sessions run, as one short value (the machine page's How it's set up tile): "Directly", or the sandbox's
 * name, in the isolation owner's own words; work kinds that differ are each named once, in the policy's order.
 */
export function describeMachineIsolationTile(input: Readonly<{
    policy: MachineIsolationPolicyV1;
    /** A configured sandbox's preset name, or null while it is unknown. */
    nameOf: (configuredSandboxId: string) => string | null;
}>): string {
    const words = MACHINE_ISOLATION_WORK_KINDS.map(kind => {
        const choice = input.policy.workKinds[kind];
        return choice.kind === 'directly' ? t('machineDetailPage.isolation.directly')
            : input.nameOf(choice.configuredSandboxId)
                ?? readBundledConfiguredSandboxType(input.policy.configuredSandboxes[choice.configuredSandboxId])
                ?? t('machineDetailPage.isolation.summary.unnamed');
    });
    return [...new Set(words)].join(', ');
}

/**
 * The quiet line under that value: how long a sandbox is kept, or that directly run work has a system user of its own.
 * Work kinds that differ, and a separation that is not confirmed on the machine, say nothing.
 */
export function describeMachineIsolationTileDetail(input: Readonly<{
    policy: MachineIsolationPolicyV1;
    authority: Pick<MachineAuthorityPresentationV1, 'separateUsers' | 'isolation'>;
}>): string | null {
    const choices = MACHINE_ISOLATION_WORK_KINDS.map(kind => input.policy.workKinds[kind]);
    if (choices.every(choice => choice.kind === 'directly')) {
        const { placement } = input.authority.separateUsers;
        return placement !== null && placement !== 'daemon' && input.authority.isolation?.kind === 'effective'
            ? t('machineDetailPage.setupTiles.separateUser') : null;
    }
    const kept = new Set(choices.map(choice => choice.kind === 'sandbox' ? choice.lifecycle : null));
    if (kept.size !== 1) return null;
    return t(kept.has('fresh') ? 'machineDetailPage.isolation.newEachTime' : 'machineDetailPage.isolation.kept');
}
