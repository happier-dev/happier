import { MANAGED_POWER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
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
import { isManagedMachineBeingDeleted, managedReceiptPowerIntents, readManagedMachineRetentionCapabilities } from '../managed/managedCreationPresentation';
import { createManagedProvisionerClient } from '../managed/managedProvisionerClient';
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

type Wake = Readonly<{ machine: ManagedMachineV1; intent: 'start' | 'resume' }>;
type KeepReadyStart = OpenedManagedMachinePresetV1 | Wake;

/** On a raise, wake retained Home computers up to the target, then fill unallocated places. */
export async function missingKeepReadyStarts(members: readonly MachinePoolMemberInputV1[], saved: readonly MachinePoolMemberV1[],
    presets: ReadonlyMap<string, OpenedManagedMachinePresetV1>, machines: readonly Pick<Machine, 'id' | 'accessClass'>[],
    readManaged?: () => Promise<readonly ManagedMachineV1[] | undefined>): Promise<readonly KeepReadyStart[]> {
    const wakes: Wake[] = [];
    const fills: OpenedManagedMachinePresetV1[] = [];
    let byEnrollment: Map<string | undefined, ManagedMachineV1> | undefined;
    const restricted = new Set(machines.flatMap(machine => machine.accessClass === 'restricted' ? [machine.id] : []));
    for (const member of members) {
        if (!isMachinePoolPresetMemberV1(member) || !member.enabled || !member.keepReadyMachines) continue;
        const before = saved.find(row => isMachinePoolPresetMemberV1(row) && row.presetId === member.presetId);
        const known = before && isMachinePoolPresetMemberV1(before) ? before : undefined;
        const retained = known?.machines.filter(({ machineId }) => !restricted.has(machineId)) ?? [];
        const preset = presets.get(member.presetId);
        const previousTarget = known?.enabled ? (known.keepReadyMachines ?? 0) : 0;
        if (!preset || member.keepReadyMachines <= previousTarget) continue;
        const homeCreates = canKeepPoolPresetReady(preset);
        if (homeCreates && retained.length && readManaged) {
            byEnrollment ??= new Map(((await readManaged()) ?? [])
                .filter(machine => machine.archivedAt === undefined).map(machine => [machine.enrolledMachineId, machine]));
            const sleeping: Wake[] = [];
            let ready = 0;
            for (const { machineId, state } of retained) {
                const machine = byEnrollment.get(machineId);
                const intent = machine?.creationState === 'active' && machine.allocation === 'bound'
                    ? managedReceiptPowerIntents(machine, readManagedMachineRetentionCapabilities(machine)?.supportedIntents ?? ['start'])
                        .find(value => value === 'start' || value === 'resume')
                    : undefined;
                if (machine && intent) sleeping.push({ machine, intent });
                else if (machine ? !isManagedMachineBeingDeleted(machine) : state === 'connected') ready++;
            }
            wakes.push(...sleeping.slice(0, Math.max(0, member.keepReadyMachines - ready)));
        }
        const count = member.keepReadyMachines - retained.length;
        const starts = count <= 0 ? 0 : homeCreates ? 1 : count;
        for (let index = 0; index < starts; index++) fills.push(preset);
    }
    return [...wakes, ...fills];
}

/** Start retained computers first, then use the preset's normal creation path. */
export async function startKeepReadyComputers(poolId: string, starts: readonly KeepReadyStart[], binding: ServerCredentialAccountScopeBinding): Promise<string | null> {
    const lifetime = readServerAccountScopeOwnerLifetime(binding);
    const retired = new AbortController();
    const retirement = lifetime.onRetire(() => retired.abort());
    try {
        let refusal: string | null = null;
        for (const entry of starts) {
            if (!lifetime.isCurrent()) return refusal;
            if ('machine' in entry) {
                const { machine, intent } = entry;
                const result = await createManagedProvisionerClient(binding.scope, machine.homeId).execute(MANAGED_POWER_SET_ACTION_ID_V1, {
                    homeId: machine.homeId, managedId: machine.id, intent, when: 'now', expectedRevision: machine.intentRevision,
                }, { signal: retired.signal });
                if (result.kind === 'failed') refusal ??= result.code;
                if (result.kind === 'succeeded' && result.value.kind !== 'accepted') {
                    refusal ??= result.value.kind === 'refused' ? result.value.code : 'intent_changed';
                }
                continue;
            }
            const preset = entry;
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
            if (made.kind === 'failed' && made.code !== POOL_KEEP_READY_MET) return refusal ?? made.code;
        }
        return refusal;
    } finally { retirement.dispose(); }
}
