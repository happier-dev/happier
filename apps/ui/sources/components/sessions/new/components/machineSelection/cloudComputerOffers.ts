import type { HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { cloudComputerFromTeamProvider, cloudComputerHoursUsedUp, cloudComputerPaidByTeamProviderOnly, formatCloudComputerHours, formatCloudComputerHoursReset, type CloudComputerFunding, type CloudComputerSource, type RunningCloudComputer } from '@/components/settings/machines/managed/cloudComputerPresentation';
import type { CloudComputerOffer } from '@/sync/api/machines/cloudComputerOfferApi';
import { isOpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1, type OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { t } from '@/text';

import { managedMachineSelectionOptionId, type ManagedMachineSelectionOffer } from './managedMachineSelection';

/** The Account's own preset that makes exactly this computer and nothing else: found by what it pays with, not by its name. */
export function findCloudComputerPreset(presets: readonly ManagedMachinePresetListEntryV1[], accountId: string,
    funding: CloudComputerFunding): OpenedManagedMachinePresetV1 | null {
    return presets.filter(isOpenedManagedMachinePresetV1).find(({ owner, archivedAt, funding: made, ...preset }) =>
        owner.kind === 'account' && owner.accountId === accountId && archivedAt === undefined && preset.contentEncryptionMode === 'plain'
        && made?.kind === 'home' && made.size === funding.size && made.teamId === funding.teamId
        && !preset.launch && !preset.setup && !preset.preparation && !preset.projectFiles) ?? null;
}

/** The name of a source's computer, and of the preset made for it. The person's own needs no owner beside it. */
export function cloudComputerName(source: Pick<CloudComputerSource, 'team'>): string {
    return source.team ? t('cloudComputers.forTeam', { team: source.team.name }) : t('cloudComputers.title');
}

/** The group's one row while its first read runs, or after it failed. */
export function buildCloudComputerReadRow(homeId: string, read: 'pending' | 'failed', onRetry: () => void): ManagedMachineSelectionOffer {
    return { homeId, kind: 'cloud', id: `managed-machine:${homeId}:cloud:${read}`, read,
        ...(read === 'pending' ? { title: t('common.loading'), disabled: true } : { title: t('cloudComputers.loadFailed'), onSelect: onRetry }) };
}

/**
 * One entry per source of hours, the current Project's Team first. A source without hours stays in its place, so
 * nothing starts on another one's hours unnoticed.
 */
export function buildCloudComputerOffers(params: Readonly<{
    homeId: string;
    homeName: string;
    accountId: string;
    offer: CloudComputerOffer | null;
    /** On a phone: its hours without "this month", so the line doesn't break for it. */
    compact?: boolean;
    presets: readonly ManagedMachinePresetListEntryV1[];
    projectTeamId: string | null;
    /** The person's computers that run now: each has set hours of its source aside until it stops. */
    running?: readonly RunningCloudComputer[];
    onStopRunning?: (managedIds: readonly string[]) => void;
    nowMs: number;
    partsFor?: (size: HomeComputeSizeV1) => Pick<ManagedMachineSelectionOffer, 'mark' | 'columns'>;
    onChoose: (funding: CloudComputerFunding, preset: OpenedManagedMachinePresetV1 | null, poolId?: string) => void;
}>): readonly ManagedMachineSelectionOffer[] {
    const { homeId, homeName, offer } = params;
    if (!offer) return [];
    // The smallest offered size makes the hours last longest. A Team's own provider has sizes of its own.
    const sizeOf = (source: CloudComputerSource) => source.directTeamProviderSizes?.[0] ?? offer.sizes[0];
    const sources = offer.sources.filter(source => sizeOf(source));
    if (sources.length === 0) return [];
    const base = { homeId, kind: 'cloud' as const, provisionerKind: 'cloud' as const };
    const countsHours = (source: CloudComputerSource) => source.availableMillicredits !== null && !cloudComputerPaidByTeamProviderOnly(source);
    if (offer.encrypted) return [{ ...base, mark: params.partsFor?.(sizeOf(sources[0]!)!).mark, id: `managed-machine:${homeId}:cloud`, title: t('cloudComputers.title'),
        disabled: true, unavailableText: t('cloudComputers.encrypted', { home: homeName }) }];
    const only = sources.length === 1;
    const runningOn = (source: CloudComputerSource) => (params.running ?? []).filter(computer => computer.teamId === source.team?.id);
    // Said once for the group, and only where a number of hours stands.
    const note = [t(only ? 'cloudComputers.operatorNote' : 'cloudComputers.operatorNoteMany', { home: homeName }),
        ...(sources.some(countsHours) ? [t('cloudComputers.hoursNote')] : []),
        ...(sources.some(source => countsHours(source) && !cloudComputerHoursUsedUp(source) && runningOn(source).length > 0) ? [t('cloudComputers.heldWhileOn')] : [])].join(' ');
    const ofProject = (source: CloudComputerSource) => source.team !== undefined && source.team.id === params.projectTeamId;
    return [...sources.filter(ofProject), ...sources.filter(source => !ofProject(source))].flatMap((source): readonly ManagedMachineSelectionOffer[] => {
        const size = sizeOf(source)!;
        const funding: CloudComputerFunding = { kind: 'home', size, ...(source.team ? { teamId: source.team.id } : {}) };
        const preset = findCloudComputerPreset(params.presets, params.accountId, funding);
        const whose = only || source.team ? null : t('cloudComputers.yourHours');
        const provider = source.team && cloudComputerFromTeamProvider(source)
            ? t(countsHours(source) ? 'cloudComputers.teamProviderPaysFirst' : 'cloudComputers.teamProviderPays', { team: source.team.name }) : null;
        const left = !countsHours(source) ? null
            : t(params.compact || source.purchasedMillicredits ? 'cloudComputers.hoursLeftShort' : 'cloudComputers.hoursLeft', { hours: formatCloudComputerHours(source.availableMillicredits!) });
        const usedUp = cloudComputerHoursUsedUp(source);
        const stoppable = usedUp ? runningOn(source).map(computer => computer.managedId) : [];
        return [{ ...base, ...params.partsFor?.(size), title: source.team && !only ? cloudComputerName(source) : t('managedMachines.receipt.newCloudComputer'),
            id: preset ? managedMachineSelectionOptionId({ kind: 'preset', homeId, id: preset.id, revision: preset.revision })
                : `managed-machine:${homeId}:cloud:${source.team?.id ?? 'own'}`,
            ...(preset ? { presetId: preset.id } : {}),
            subtitle: [whose, provider, left].filter(Boolean).join(' · ') || undefined,
            sectionNote: note,
            ...(usedUp
                ? { disabled: true, unavailableText: [whose, t('cloudComputers.noneUntil', { date: formatCloudComputerHoursReset(params.nowMs) })].filter(Boolean).join(' · ') }
                : { onSelect: options => params.onChoose(funding, preset, options?.poolId) }) },
        ...(stoppable.length > 0 ? [{ homeId, kind: 'cloud' as const, provisionerKind: 'cloud' as const, id: `managed-machine:${homeId}:cloud:${source.team?.id ?? 'own'}:stop`,
            title: t('cloudComputers.stopRunning'), subtitle: t('cloudComputers.stopRunningHint'), onSelect: () => params.onStopRunning?.(stoppable) }] : [])];
    });
}
