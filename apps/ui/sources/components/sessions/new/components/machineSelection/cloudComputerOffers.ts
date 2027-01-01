import type { HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

import { cloudComputerFromTeamProvider, cloudComputerHoursUsedUp, cloudComputerPaidByTeamProviderOnly, describeCloudComputerSizeRefusal, formatCloudComputerHours, formatCloudComputerHoursReset, type CloudComputerFunding, type CloudComputerSource, type RunningCloudComputer } from '@/components/settings/machines/managed/cloudComputerPresentation';
import type { CloudComputerOffer } from '@/sync/api/machines/cloudComputerOfferApi';
import { isOpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1, type OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { isUserFacingSession } from '@/sync/domains/session/listing/isUserFacingSession';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { storage } from '@/sync/domains/state/storageStore';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { t } from '@/text';

import { managedMachineSelectionOptionId, type ManagedMachineSelectionOffer } from './managedMachineSelection';

function readStopRunningComputers(homeId: string, computers: readonly RunningCloudComputer[]) {
    const rows = readSessionListRowsForServerId(storage.getState().sessionListRowsByServerId, homeId);
    const sessionIdsByMachine = new Map<string, string[]>();
    if (rows) {
        for (const { enrolledMachineId } of computers) {
            if (enrolledMachineId) sessionIdsByMachine.set(enrolledMachineId, []);
        }
        // The latest first: a list that names only a few names those.
        for (const row of Object.values(rows).sort((a, b) => b.updatedAt - a.updatedAt)) {
            if (!row.active || row.archivedAt != null || !isSessionAccessOwner(row.access, row.accessLevel) || !isUserFacingSession(row)) continue;
            const machineId = resolveSessionMachineId(readSessionListRenderableOwnerMetadataView(row));
            if (machineId) sessionIdsByMachine.get(machineId)?.push(row.id);
        }
    }
    return computers.map(({ managedId, enrolledMachineId }) => ({
        managedId, sessionIds: enrolledMachineId ? sessionIdsByMachine.get(enrolledMachineId) ?? null : null,
    }));
}

/** The name of a source's computer, and of the preset made for it. The person's own needs no owner beside it. */
export function cloudComputerName(source: Pick<CloudComputerSource, 'team'>): string {
    return source.team ? t('cloudComputers.forTeam', { team: source.team.name }) : t('cloudComputers.title');
}

/**
 * Who can get into a cloud computer the Home provides and, on an encrypted Account, that this device stays open until
 * the start. The picker explains it for its group; a composer says both in short about the one it is about to start.
 */
export function cloudComputerDisclosure(input: Readonly<{ home: string; encrypted: boolean; place: 'composer' | 'picker'; several?: boolean }>): string {
    return [t(input.several ? 'cloudComputers.operatorNoteMany' : 'cloudComputers.operatorNote', { home: input.home }),
        ...(input.encrypted ? [t(input.place === 'composer' ? 'cloudComputers.keepDeviceOpen' : 'cloudComputers.encryptedStartNote')] : [])].join(' ');
}

/** The group's one row while its first read runs, or after it failed. */
export function buildCloudComputerReadRow(homeId: string, read: 'pending' | 'failed', onRetry: () => void): ManagedMachineSelectionOffer {
    return { homeId, kind: 'cloud', id: `managed-machine:${homeId}:cloud:${read}`, read,
        ...(read === 'pending' ? { title: t('common.loading'), disabled: true } : { title: t('cloudComputers.loadFailed'), onSelect: onRetry }) };
}

/**
 * The default computer and any explicitly named Setup presets for each source of hours, the current Project's Team first.
 * A source without hours stays in its place, so nothing starts on another one's hours unnoticed.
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
    personalOnly?: boolean;
    /** Resolve the exact funding of the preset chosen by a Pool. */
    poolPresetId?: string;
    separatesFreshPreset?: boolean;
    /** The person's computers that run now: each has set hours of its source aside until it stops. */
    running?: readonly RunningCloudComputer[];
    /** Their names by enrolled Machine; a computer without one is called like its source. */
    runningNames?: Readonly<Record<string, string>>;
    onOpenRunning?: (managedId: string) => void;
    nowMs: number;
    partsFor?: (size: HomeComputeSizeV1) => Pick<ManagedMachineSelectionOffer, 'mark' | 'columns'>;
    onChoose: (funding: CloudComputerFunding, preset: OpenedManagedMachinePresetV1 | null, poolId?: string) => void;
}>): readonly ManagedMachineSelectionOffer[] {
    const { homeId, homeName, offer } = params;
    if (!offer) return [];
    const base = { homeId, kind: 'cloud' as const, provisionerKind: 'cloud' as const };
    const mode = offer.encrypted ? 'e2ee' : 'plain';
    const fundedPresets = params.presets.filter(isOpenedManagedMachinePresetV1).flatMap(preset => {
        const { owner, archivedAt, funding } = preset;
        return preset.homeId === homeId && owner.kind === 'account' && owner.accountId === params.accountId
            && archivedAt === undefined && preset.contentEncryptionMode === mode && funding?.kind === 'home' && !preset.launch
            && (!params.personalOnly || funding.teamId === undefined)
            && (params.poolPresetId === undefined || params.poolPresetId === preset.id)
            ? [{ preset, funding, refusal: describeCloudComputerSizeRefusal(offer, funding) }] : [];
    });
    const refusedPresets: ManagedMachineSelectionOffer[] = fundedPresets.flatMap(({ preset, funding, refusal }) =>
        refusal ? [{ ...base, ...params.partsFor?.(funding.size), title: preset.name,
            id: managedMachineSelectionOptionId({ kind: 'preset', homeId, id: preset.id, revision: preset.revision }),
            presetId: preset.id, disabled: true, unavailableText: refusal }] : []);
    const teamRefusals = new Map((params.personalOnly ? [] : offer.teamFundingRefusals ?? []).map(({ team, code }) => [team.id, { team, code }]));
    // A member can't change the Team's provider: each reason says when it ends and who can do something about it.
    const teamRefusalText = ({ code }: NonNullable<CloudComputerOffer['teamFundingRefusals']>[number]) => {
        switch (code) {
            case 'team_seat_required': return t('cloudComputers.teamSeatRequired');
            case 'concurrent_computer_limit_reached': return t('cloudComputers.teamComputersInUse');
            case 'spend_limit_reached': return t('cloudComputers.teamProviderLimitReached', { date: formatCloudComputerHoursReset(params.nowMs) });
        }
    };
    const refusedTeams: ManagedMachineSelectionOffer[] = [...teamRefusals.values()]
        .filter(({ team }) => !offer.sources.some(source => source.team?.id === team.id))
        .map(refusal => ({
            ...base, mark: params.partsFor?.('standard').mark, id: `managed-machine:${homeId}:cloud:${refusal.team.id}`,
            title: cloudComputerName(refusal), disabled: true, unavailableText: teamRefusalText(refusal),
        }));
    const poolPreset = params.poolPresetId === undefined ? undefined : fundedPresets[0];
    if (params.poolPresetId !== undefined && (!poolPreset || poolPreset.refusal)) return refusedPresets;
    // The smallest offered size makes the hours last longest. A Team's own provider has sizes of its own.
    const sizeOf = (source: CloudComputerSource) => source.directTeamProviderSizes?.[0] ?? offer.sizes[0];
    const sources = offer.sources.filter(source => (!params.personalOnly || source.team === undefined)
        && (sizeOf(source) || source.directTeamProviderSizes?.length === 0));
    if (sources.length === 0) return [...refusedTeams, ...refusedPresets];
    const countsHours = (source: CloudComputerSource) => source.availableMillicredits !== null && !cloudComputerPaidByTeamProviderOnly(source);
    const firstSize = sources.find(source => sizeOf(source));
    if (firstSize && (offer.encryptedStartReady === false || (offer.encrypted && offer.encryptedStartReady !== true))) {
        return [{ ...base, mark: params.partsFor?.(sizeOf(firstSize)!).mark, id: `managed-machine:${homeId}:cloud`, title: t('cloudComputers.title'),
            disabled: true, unavailableText: offer.encrypted ? t('cloudComputers.encrypted', { home: homeName })
                : t('cloudComputers.teamProviderNotReady') }, ...refusedTeams, ...refusedPresets];
    }
    const only = sources.length === 1;
    const runningOn = (source: CloudComputerSource) => (params.running ?? []).filter(computer => computer.teamId === source.team?.id);
    // The operator and encrypted-start disclosure belong to the offer group.
    const note = [cloudComputerDisclosure({ home: homeName, encrypted: offer.encrypted, place: 'picker', several: !only }),
        ...(sources.some(countsHours) ? [t('cloudComputers.hoursNote')] : []),
        ...(sources.some(source => countsHours(source) && !cloudComputerHoursUsedUp(source) && runningOn(source).length > 0) ? [t('cloudComputers.heldWhileOn')] : [])].join(' ');
    const offersSize = (source: CloudComputerSource, size: HomeComputeSizeV1) =>
        offer.sizes.includes(size) || source.directTeamProviderSizes?.includes(size);
    const ofProject = (source: CloudComputerSource) => source.team !== undefined && source.team.id === params.projectTeamId;
    const availableSources = [...sources.filter(ofProject), ...sources.filter(source => !ofProject(source))];
    const sourceRows = availableSources.flatMap((source): readonly ManagedMachineSelectionOffer[] => {
        const size = sizeOf(source);
        const title = source.team && (!only || !cloudComputerFromTeamProvider(source))
            ? cloudComputerName(source) : t('managedMachines.receipt.newCloudComputer');
        const id = `managed-machine:${homeId}:cloud:${source.team?.id ?? 'own'}`;
        const hoursUnavailable = () => t('cloudComputers.noneUntil', { date: formatCloudComputerHoursReset(params.nowMs) });
        const stop = (): readonly ManagedMachineSelectionOffer[] => {
            const stoppable = runningOn(source);
            return stoppable.length > 0 ? [{ ...base, id: `${id}:stop`, title: t('cloudComputers.stopRunning'),
                subtitle: t('cloudComputers.stopRunningHint'),
                stopRunning: {
                    computers: stoppable.map(({ managedId, enrolledMachineId }) => ({ managedId,
                        name: (enrolledMachineId && params.runningNames?.[enrolledMachineId]) || cloudComputerName(source) })),
                    readComputers: () => readStopRunningComputers(homeId, stoppable),
                    onOpen: managedId => params.onOpenRunning?.(managedId),
                } }] : [];
        };
        const refusal = source.team && teamRefusals.get(source.team.id);
        if (refusal || !size) return [{ ...base, id, title, sectionNote: note, disabled: true,
            unavailableText: refusal ? teamRefusalText(refusal) : hoursUnavailable() }, ...stop()];
        const funding: CloudComputerFunding = { kind: 'home', size, ...(source.team ? { teamId: source.team.id } : {}) };
        const forSource = fundedPresets.filter(candidate => !candidate.refusal && candidate.funding.teamId === funding.teamId);
        const defaultPreset = params.separatesFreshPreset ? null : forSource.find(candidate => candidate.funding.size === size
            && !candidate.preset.setup && !candidate.preset.preparation && !candidate.preset.projectFiles)?.preset ?? null;
        const row = (choice: CloudComputerFunding, preset: OpenedManagedMachinePresetV1 | null, title: string, named = false): ManagedMachineSelectionOffer => {
            const payingSource = source.directTeamProviderSizes?.includes(choice.size) ? source : { ...source, directTeamProviderSizes: [] };
            const provider = source.team && cloudComputerFromTeamProvider(payingSource)
                ? t(countsHours(payingSource) ? 'cloudComputers.teamProviderPaysFirst' : 'cloudComputers.teamProviderPays', { team: source.team.name }) : null;
            const whose = source.team ? named && !provider ? t('cloudComputers.teamHours', { team: source.team.name }) : null
                : only ? null : t('cloudComputers.yourHours');
            const left = !countsHours(payingSource) ? null
                : t(params.compact || source.purchasedMillicredits ? 'cloudComputers.hoursLeftShort' : 'cloudComputers.hoursLeft', { hours: formatCloudComputerHours(source.availableMillicredits!) });
            return { ...base, ...params.partsFor?.(choice.size), title,
                id: preset ? managedMachineSelectionOptionId({ kind: 'preset', homeId, id: preset.id, revision: preset.revision })
                    : id,
                ...(preset ? { presetId: preset.id } : {}),
                subtitle: [whose, provider, left].filter(Boolean).join(' · ') || undefined,
                sectionNote: note,
                ...(cloudComputerHoursUsedUp(payingSource)
                    ? { disabled: true, unavailableText: [whose, hoursUnavailable()].filter(Boolean).join(' · ') }
                    : { onSelect: options => params.onChoose(choice, preset, options?.poolId) }) };
        };
        if (poolPreset) {
            const { preset, funding: choice } = poolPreset;
            return choice.teamId === funding.teamId && offersSize(source, choice.size)
                ? [row(choice, preset, preset.name, true)] : [];
        }
        const standard = row(funding, defaultPreset, title);
        const authored = offer.encrypted || params.separatesFreshPreset ? forSource.flatMap(({ preset, funding: choice }) => (params.separatesFreshPreset || preset.setup)
            && offersSize(source, choice.size)
            ? [row(choice, preset, preset.name, true)] : []) : [];
        return [standard, ...authored, ...(standard.disabled || authored.some(option => option.disabled) ? stop() : [])];
    });
    return [...sourceRows, ...refusedTeams, ...refusedPresets];
}
