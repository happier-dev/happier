import { HOSTED_COMPUTE_SIZES } from '@happier-dev/protocol/plans/hostedComputeSizes';
import { isMachinePoolPresetMemberV1, type MachinePoolMemberInputV1, type MachinePoolMemberV1 } from '@happier-dev/protocol/machines/pools/v1';

import { randomUUID } from '@/platform/randomUUID';
import { readServerAccountScopeOwnerLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin } from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { OpenedManagedMachinePresetCreationV1, OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { runManagedMachineCreation } from '../managed/managedMachineCreation';
import { describeKeepCosts } from '../managed/managedRetentionPresentation';

type PoolPreset = OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1;

/** Only the Home leaves its own computers on; one that a person's computer manages keeps its own rule. */
export function canKeepPoolPresetReady(preset: PoolPreset | undefined): boolean {
    return preset !== undefined && managedMachinePresetOrigin(preset).homeCreates === true;
}

/** What computers kept ready cost, before anybody saves the number: they run day and night. */
export function describeKeepReadyCost(preset: Pick<PoolPreset, 'funding' | 'reviewedFacts'>, count: number): string {
    const homePays = preset.funding?.kind === 'home' ? preset.funding : undefined;
    const hours = formatWithCachedNumberFormatter(24 * count * (homePays ? HOSTED_COMPUTE_SIZES[homePays.size].multiplier : 1),
        getPreferredLanguage(), { maximumFractionDigits: 0 });
    if (homePays) return t('machinePools.keepReadyIncluded', { count, hours });
    const price = describeKeepCosts(preset.reviewedFacts?.prices).alwaysOn;
    return [t('machinePools.keepReadyBilled', { count, hours }), ...(price ? [t('machinePools.keepReadyPrice', { price })] : [])].join(' ');
}

export type KeepReadyStart = Readonly<{ preset: PoolPreset; count: number; keepReady: number }>;

/**
 * The computers a raised number still lacks. A stopped one counts: the next Session starts it, and then it stays on.
 * A restricted one doesn't: it takes no new work, so the Home doesn't keep it ready either.
 */
export function missingKeepReadyStarts(members: readonly MachinePoolMemberInputV1[], saved: readonly MachinePoolMemberV1[],
    presets: ReadonlyMap<string, PoolPreset>, machines: readonly Pick<Machine, 'id' | 'accessClass'>[]): readonly KeepReadyStart[] {
    const restricted = new Set(machines.flatMap(machine => machine.accessClass === 'restricted' ? [machine.id] : []));
    return members.flatMap(member => {
        if (!isMachinePoolPresetMemberV1(member) || !member.enabled || !member.keepReadyMachines) return [];
        const before = saved.find(row => isMachinePoolPresetMemberV1(row) && row.presetId === member.presetId);
        const known = before && isMachinePoolPresetMemberV1(before) ? before : undefined;
        const count = member.keepReadyMachines - (known?.machines.filter(({ machineId }) => !restricted.has(machineId)).length ?? 0);
        const preset = presets.get(member.presetId);
        return preset && count > 0 && member.keepReadyMachines > (known?.keepReadyMachines ?? 0)
            ? [{ preset, count, keepReady: member.keepReadyMachines }] : [];
    });
}

/** Asks the Home for each of them like any other start for this Pool. A refusal ends it and is returned: the next one would be refused too. */
export async function startKeepReadyComputers(poolId: string, starts: readonly KeepReadyStart[], binding: ServerCredentialAccountScopeBinding): Promise<string | null> {
    const lifetime = readServerAccountScopeOwnerLifetime(binding);
    const retired = new AbortController();
    const retirement = lifetime.onRetire(() => retired.abort());
    try {
        for (const { preset, count } of starts) {
            const draft = createManagedMachineSelectionDraft({ deferredAuthorPreset: true,
                selection: { kind: 'preset', homeId: preset.homeId, id: preset.id, revision: preset.revision, poolId },
                presetContentOverride: { content: preset.recipientProjection.content },
                presetOrigin: { ...managedMachinePresetOrigin(preset), name: preset.name } });
            for (let index = 0; index < count; index += 1) {
                const made = await runManagedMachineCreation({ draft, acquireOnly: true, scope: binding.scope,
                    signal: retired.signal, isCurrent: lifetime.isCurrent,
                    acquisition: { requestId: randomUUID(), selection: draft.selection },
                    onAcquisitionChange: () => {}, onProgress: () => {}, onApprovalPending: () => {} });
                if (made.kind === 'failed') return made.code;
            }
        }
        return null;
    } finally { retirement.dispose(); }
}
