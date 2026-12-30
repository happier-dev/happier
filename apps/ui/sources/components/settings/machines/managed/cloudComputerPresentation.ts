import type { CloudComputerOfferV1, HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { HOSTED_COMPUTE_SIZES } from '@happier-dev/protocol/plans/hostedComputeSizes';

import { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import type { ManagedMachineIncludedHoursV1 } from '@/sync/ops/machines/machinePresetCollectionClient';
import type { ManagedAsleepHours } from '@/sync/domains/pending/managedWakeProjection';
import type { ManagedReceiptFact } from './managedMachineDisplay';
import { t } from '@/text';
import { formatCalendarDate, formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

export type CloudComputerSource = CloudComputerOfferV1['sources'][number];
export type CloudComputerFunding = Extract<NonNullable<ManagedMachinePresetContentV1['funding']>, { kind: 'home' }>;

/** A cloud computer that runs, and the Team whose hours it holds; without one, the person's own. */
export type RunningCloudComputer = Readonly<{ managedId: string; enrolledMachineId?: string; teamId?: string }>;

/** Hours as the plan counts them. Rounded down, so nobody is told of an hour they don't have. */
export function formatCloudComputerHours(millicredits: number): string {
    return formatWithCachedNumberFormatter(Math.floor(millicredits / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * 10) / 10, undefined,
        { maximumFractionDigits: 1 });
}

/** The monthly hours start again on the first day of the next UTC month. */
export function formatCloudComputerHoursReset(nowMs: number): string {
    const now = new Date(nowMs);
    // Noon keeps the calendar day the same in the person's own time zone.
    return formatCalendarDate(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 12), undefined, nowMs);
}

/** The Team's own provider makes the computer and is paid for it; the Team's hours only take over where it can't. */
export function cloudComputerFromTeamProvider(source: Pick<CloudComputerSource, 'directTeamProviderSizes'>): boolean {
    return (source.directTeamProviderSizes?.length ?? 0) > 0;
}

/** No hours for even a moment of the smallest computer; hours that aren't counted never run out, nor does a Team's own provider. */
export function cloudComputerHoursUsedUp(source: CloudComputerSource): boolean {
    return !cloudComputerFromTeamProvider(source) && source.availableMillicredits !== null && source.availableMillicredits <= 0;
}

export function cloudComputerSizeFacts(size: HomeComputeSizeV1): Readonly<{ cpuCores: number; memoryBytes: number }> {
    const { cpuCores, memoryGb } = HOSTED_COMPUTE_SIZES[size];
    return { cpuCores, memoryBytes: memoryGb * 1024 ** 3 };
}

/** The source a computer's hours come from: its Team's, or the person's own. `null`: those hours are not theirs any more. */
export function findCloudComputerSource(offer: CloudComputerOfferV1, funding: Readonly<{ teamId?: string }>): CloudComputerSource | null {
    return offer.sources.find(source => source.team?.id === funding.teamId) ?? null;
}

/** Explain the Home's decision for the saved size and its exact payer. */
export function describeCloudComputerSizeRefusal(offer: CloudComputerOfferV1 | null, funding: CloudComputerFunding): string | null {
    const refusal = offer?.sizePolicyRefusals?.find(({ size, teamId }) => size === funding.size && teamId === funding.teamId);
    return refusal ? describeManagedAcquisitionRefusal(refusal.code) : null;
}

/** Why the hours that pay for this computer can't start it; `null` when they can, or until the Home has answered. */
export function readCloudComputerAsleepHours(funding: ManagedMachineIncludedHoursV1 | null, offer: CloudComputerOfferV1 | null): ManagedAsleepHours | null {
    if (!offer || !funding?.kind) return null;
    if (offer.existingTeamFunding === 'provider') return null;
    if (offer.existingTeamFunding) return offer.existingTeamFunding;
    // A Home that makes no new computers lists nobody's plan hours.
    if (offer.sizes.length === 0) return null;
    const source = findCloudComputerSource(offer, funding);
    return source === null ? 'gone' : cloudComputerHoursUsedUp(source) ? 'usedUp' : null;
}

/**
 * The receipt's facts for a computer that hours pay for: whose they are, and what is left of them this month. `held`: a
 * computer that runs has set hours of this source aside, so the number is lower than what was used. `exists`: the offer
 * says who would pay for a new computer today, not who pays for this one, so a Team's computer names only the Team.
 */
export function describeCloudComputerHours(funding: ManagedMachineIncludedHoursV1, read: Readonly<{ offer: CloudComputerOfferV1 | null; loading: boolean }>, held: boolean, exists = false): readonly ManagedReceiptFact[] {
    const paidBy = { id: 'paid-by', label: t('managedMachines.receipt.paidBy') };
    if (!funding.kind) return [{ ...paidBy, value: t('managedMachines.receipt.paidByIncludedHours') }];
    const source = read.offer ? findCloudComputerSource(read.offer, funding) : null;
    // Hours that are gone pay for nothing; the page says what that means for the computer.
    const payer = source ? exists && source.team ? source.team.name : describeCloudComputerPayer(source)
        : readCloudComputerAsleepHours(funding, read.offer) === 'gone' ? null
        : funding.teamId ? exists ? t('cloudComputers.teamPays') : null : describeCloudComputerPayer({});
    const left = { id: 'hours-left', label: t('cloudComputers.hoursLeftLabel') };
    if (read.loading) return [{ ...paidBy, value: payer }, { ...left, value: null }];
    const rate = funding.size ? describeCloudComputerRate(funding.size) : null;
    const boundProvider = exists && (read.offer?.existingTeamFunding === 'provider' || read.offer?.existingTeamFunding === 'usedUp');
    const counted = !boundProvider && source && source.includedMillicredits !== null && source.availableMillicredits !== null
        && !(exists && source.team ? source.includedMillicredits <= 0 && source.availableMillicredits <= 0 : cloudComputerPaidByTeamProviderOnly(source));
    return [...(payer ? [{ ...paidBy, value: payer }] : []), ...(counted ? [{ ...left,
        value: describeHoursLeft(source.includedMillicredits!, source.availableMillicredits!, source.purchasedMillicredits ?? 0),
        note: [...(rate ? [rate] : []), t('cloudComputers.preview')].join(' · ') + (held ? `\n${t('cloudComputers.heldWhileOn')}` : '') }] : [])];
}

/** How fast this size uses up hours, against the standard one it isn't. */
export function describeCloudComputerRate(size: HomeComputeSizeV1): string | null {
    const rate = HOSTED_COMPUTE_SIZES[size].multiplier;
    return rate === 1 ? null : rate === 0.5 ? t('cloudComputers.rateHalf')
        : t('cloudComputers.rateTimes', { times: formatWithCachedNumberFormatter(rate, undefined, { maximumFractionDigits: 2 }) });
}

/** The month's hours against what it includes, and those added on top beside them. */
function describeHoursLeft(included: number, available: number, purchased: number): string {
    return [...(included > 0 || purchased === 0 ? [t('cloudComputers.hoursLeftOf',
        { left: formatCloudComputerHours(available - purchased), total: formatCloudComputerHours(included) })] : []),
        ...(purchased > 0 ? [t('cloudComputers.hoursAdded', { hours: formatCloudComputerHours(purchased) })] : [])].join(' · ');
}

/** A Team without hours of its plan: there is no number of hours to name. */
export function cloudComputerPaidByTeamProviderOnly(source: CloudComputerSource): boolean {
    return cloudComputerFromTeamProvider(source) && source.availableMillicredits !== null && source.availableMillicredits <= 0;
}

/** Who pays, in the words of the computer's receipt: the Team's own provider, or whose hours. */
export function describeCloudComputerPayer(source: Readonly<{ team?: Readonly<{ name: string }> }> | CloudComputerSource): string {
    if (source.team && 'includedMillicredits' in source && cloudComputerFromTeamProvider(source)) {
        return t(cloudComputerPaidByTeamProviderOnly(source) ? 'cloudComputers.teamProvider' : 'cloudComputers.teamProviderThenHours', { team: source.team.name });
    }
    return source.team ? t('cloudComputers.teamHours', { team: source.team.name }) : t('cloudComputers.yourHours');
}
