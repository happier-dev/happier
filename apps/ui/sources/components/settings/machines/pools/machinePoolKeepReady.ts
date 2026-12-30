import { POOL_KEEP_READY_MET } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { HOSTED_COMPUTE_SIZES } from '@happier-dev/protocol/plans/hostedComputeSizes';
import { isMachinePoolPresetMemberV1, type MachinePoolMemberInputV1, type MachinePoolMemberV1 } from '@happier-dev/protocol/machines/pools/v1';

import { randomUUID } from '@/platform/randomUUID';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin } from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { runManagedMachineCreation } from '../managed/managedMachineCreation';
import { describeKeepCosts } from '../managed/managedRetentionPresentation';

/** Only the Home leaves its own computers on; one that a person's computer manages keeps its own rule. */
export function canKeepPoolPresetReady(preset: OpenedManagedMachinePresetV1 | undefined): boolean {
    return preset !== undefined && managedMachinePresetOrigin(preset).homeCreates === true;
}

/** What computers kept ready cost, before anybody saves the number: they run day and night. */
export function describeKeepReadyCost(preset: Pick<OpenedManagedMachinePresetV1, 'funding' | 'reviewedFacts'>, count: number): string {
    const homePays = preset.funding?.kind === 'home' ? preset.funding : undefined;
    const hours = formatWithCachedNumberFormatter(24 * count * (homePays ? HOSTED_COMPUTE_SIZES[homePays.size].multiplier : 1),
        undefined, { maximumFractionDigits: 0 });
    if (homePays) return t('machinePools.keepReadyIncluded', { count, hours });
    const price = describeKeepCosts(preset.reviewedFacts?.prices).alwaysOn;
    return [t('machinePools.keepReadyBilled', { count, hours }), ...(price ? [t('machinePools.keepReadyPrice', { price })] : [])].join(' ');
}

/**
 * Starts needed to fill a saved target. A stopped computer counts: the next Session wakes it.
 * A restricted one doesn't: it takes no new work, so the Home doesn't keep it ready either.
 */
export function missingKeepReadyStarts(members: readonly MachinePoolMemberInputV1[], saved: readonly MachinePoolMemberV1[],
    presets: ReadonlyMap<string, OpenedManagedMachinePresetV1>, machines: readonly Pick<Machine, 'id' | 'accessClass'>[]): readonly OpenedManagedMachinePresetV1[] {
    const restricted = new Set(machines.flatMap(machine => machine.accessClass === 'restricted' ? [machine.id] : []));
    return members.flatMap(member => {
        if (!isMachinePoolPresetMemberV1(member) || !member.enabled || !member.keepReadyMachines) return [];
        const before = saved.find(row => isMachinePoolPresetMemberV1(row) && row.presetId === member.presetId);
        const known = before && isMachinePoolPresetMemberV1(before) ? before : undefined;
        const count = member.keepReadyMachines - (known?.machines.filter(({ machineId }) => !restricted.has(machineId)).length ?? 0);
        const preset = presets.get(member.presetId);
        const previousTarget = known?.enabled ? (known.keepReadyMachines ?? 0) : 0;
        if (!preset || count <= 0 || member.keepReadyMachines <= previousTarget) return [];
        const starts = managedMachinePresetOrigin(preset).homeCreates ? 1 : count;
        return Array.from({ length: starts }, () => preset);
    });
}

/** Start the computers selected for this Save using the preset's normal creation path. */
export async function startKeepReadyComputers(poolId: string, starts: readonly OpenedManagedMachinePresetV1[], binding: ServerCredentialAccountScopeBinding): Promise<string | null> {
    const lifetime = readServerAccountScopeOwnerLifetime(binding);
    const retired = new AbortController();
    const retirement = lifetime.onRetire(() => retired.abort());
    try {
        for (const preset of starts) {
            const origin = managedMachinePresetOrigin(preset);
            const draft = createManagedMachineSelectionDraft({ deferredAuthorPreset: true,
                selection: { kind: 'preset', homeId: preset.homeId, id: preset.id, revision: preset.revision, poolId },
                presetContentOverride: { content: preset.recipientProjection.content },
                presetOrigin: { ...origin, name: preset.name } });
            const made = await runManagedMachineCreation({ draft, acquireOnly: true, scope: binding.scope,
                ...(origin.homeCreates ? { keepReady: true } : {}),
                signal: retired.signal, isCurrent: lifetime.isCurrent,
                acquisition: { requestId: randomUUID(), selection: draft.selection },
                onAcquisitionChange: () => {}, onProgress: () => {}, onApprovalPending: () => {} });
            if (made.kind === 'failed' && made.code !== POOL_KEEP_READY_MET) return made.code;
        }
        return null;
    } finally { retirement.dispose(); }
}
