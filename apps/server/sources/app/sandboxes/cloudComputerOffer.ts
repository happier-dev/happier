import { CLOUD_COMPUTER_OFFER_PATH_V1, CloudComputerOfferV1Schema, HomeComputeSizeV1Schema, type CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import type { Fastify } from '@/app/api/types';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import { inReadSnapshot } from '@/storage/inTx';
import type { Tx } from '@/storage/inTx';
import { readPaidComputeTeamGuestTeamsInTx, readSeatedComputeTeamsInTx } from '@/app/plans/accountPlanEntitlement';
import { matchesSignedBrokerRentalTerms, readComputeLeaseEntryInTx, readComputeProviderSlotsInTx, readTeamComputeProviderSlotsInTx, STANDING_COMPUTE_LEASE_STATUSES } from './homeComputeProviderStorage';
import { isHomeComputeStartAllowedInTx, resolveHomeComputerPlans } from './homeComputeSettings';
import { isComputeProviderPaused, readAllowedNewHomeComputerSize, readHomeComputerProvisioners, supportsBrokerPresetLaunch, readComputeProviderLimitRefusal } from './homeComputeProviders';
import { planHostedSandboxStartInTx, readHomeComputerSourcesInTx, readSandboxWalletInTx, readTeamProviderOfferUsageInTx, resolveSandboxResourceTier, sandboxAwakeSecondsForCredits } from './sandboxLedger';

function offeredSizes(providers: Awaited<ReturnType<typeof readComputeProviderSlotsInTx>>,
    allowed: (id: string, entry: NonNullable<(typeof providers)[number]['entry']>) => boolean, brokerPresetAccountId?: string) {
    const entries = providers.flatMap(({ id, entry, hasKey }) =>
        entry?.state === 'active' && hasKey ? [{ id, entry }] : []);
    return HomeComputeSizeV1Schema.options.filter(size => entries.some(({ id, entry }) => {
        if (brokerPresetAccountId && supportsBrokerPresetLaunch(entry, size, brokerPresetAccountId)) return true;
        const choices = allowed(id, entry) && readAllowedNewHomeComputerSize(entry, size);
        return Boolean(choices && choices !== 'policy_excluded');
    }));
}

/** Classify the policy for new computers before funding, usage limits, and reservation. */
function readSizePolicy(providers: Awaited<ReturnType<typeof readComputeProviderSlotsInTx>>,
    supportsStart: (entry: NonNullable<(typeof providers)[number]['entry']>) => boolean) {
    const entries = providers.flatMap(({ entry, hasKey }) =>
        entry?.state === 'active' && hasKey && supportsStart(entry) ? [entry] : []);
    const policy = new Map<CloudComputerOfferV1['sizes'][number], 'allowed' | 'excluded'>();
    for (const size of HomeComputeSizeV1Schema.options) {
        for (const entry of entries) {
            const choices = readAllowedNewHomeComputerSize(entry, size);
            if (choices && choices !== 'policy_excluded') {
                policy.set(size, 'allowed');
                break;
            }
            // Broker providers can offer another way to start but do not decide direct admission.
            if (choices === 'policy_excluded' && !entry.broker) policy.set(size, 'excluded');
        }
    }
    return policy;
}

/** The existing computer uses its own provider and payer, even when new computers can use other providers. */
async function readExistingComputerOfferInTx(tx: Tx, input: Readonly<{
    managedMachineId: string; accountId: string; now: Date; env: NodeJS.ProcessEnv;
    seated: Awaited<ReturnType<typeof readSeatedComputeTeamsInTx>>;
    memberHours: Awaited<ReturnType<typeof readTeamProviderOfferUsageInTx>>['memberHours'];
    homeSources?: CloudComputerOfferV1['sources'];
    reportStartRefusal: boolean;
    homeStartAllowed: boolean;
}>): Promise<Pick<CloudComputerOfferV1, 'existingTeamFunding' | 'existingStartRefusal'> | undefined> {
    const { managedMachineId, accountId, now, env, seated } = input;
    const lease = await tx.hostedSandboxLease.findUnique({
        where: { managedMachineId, accountId },
        select: { teamId: true, provider: true, status: true, resourceTier: true },
    });
    if (!lease || !STANDING_COMPUTE_LEASE_STATUSES.some(status => status === lease.status)) return undefined;
    if (lease.teamId && !seated.some(({ team }) => team.id === lease.teamId)) return { existingTeamFunding: 'gone' };
    if (!lease.teamId && !input.reportStartRefusal) return undefined;
    const holder = await readComputeLeaseEntryInTx(tx, lease, env);
    const offer: { -readonly [Key in 'existingTeamFunding' | 'existingStartRefusal']?: CloudComputerOfferV1[Key] } = {};
    if (input.reportStartRefusal && holder.kind === 'home' && (!input.homeStartAllowed || isComputeProviderPaused(holder.entry))) {
        offer.existingStartRefusal = 'acquisition_disabled';
    }
    if (!lease.teamId) return offer;
    if (!holder.entry || (holder.kind === 'team' && isComputeProviderPaused(holder.entry))) return { existingTeamFunding: 'gone' };
    const suppliedByTeam = holder.kind === 'team';
    const resourceTier = resolveSandboxResourceTier(lease.resourceTier);
    if (!suppliedByTeam && input.homeSources) {
        const available = input.homeSources.find(({ team }) => team?.id === lease.teamId)?.availableMillicredits;
        if (typeof available === 'number' && sandboxAwakeSecondsForCredits(available, resourceTier) === 0) {
            offer.existingTeamFunding = 'usedUp';
        }
        return offer;
    }
    // A draining Home provider can wake its computers without advertising new sizes.
    const plan = await planHostedSandboxStartInTx(tx, { accountId, teamId: lease.teamId, now, env, seatedTeams: seated,
        resourceTier, suppliedByTeam, alreadyReserved: !suppliedByTeam,
        teamProviderMemberHours: input.memberHours.get(lease.teamId) });
    if (plan.kind !== 'ready') offer.existingTeamFunding = 'usedUp';
    else if (suppliedByTeam) offer.existingTeamFunding = 'provider';
    return offer;
}

/** The offer is advisory. Direct and private Broker starts each choose in their own admitted transaction. */
export async function readCloudComputerOfferInTx(tx: Tx, accountId: string, now: Date, funding?: 'direct',
    existing?: Readonly<{ managedId: string; reportStartRefusal: boolean }>, encryptedProvisioners?: Awaited<ReturnType<typeof readHomeComputerProvisioners>>,
    reportBrokerRentalOffer?: true, reportSizePolicyRefusals = false, reportTeamFundingRefusals = false, reportBrokerPresets = false,
    brokerProvisioners = encryptedProvisioners): Promise<CloudComputerOfferV1> {
    const env = await readHomeEffectiveEnv({ tx });
    type Entry = NonNullable<Awaited<ReturnType<typeof readComputeProviderSlotsInTx>>[number]['entry']>;
    const supportsNativeStart = ({ provider }: Entry, provisioners: NonNullable<typeof brokerProvisioners>) => {
        const key = readHostedMachineProvisionerTargetKey(provider.pluginId, provider.localId);
        return key !== null && provisioners.get(key)?.encryptedStartReady === true;
    };
    const supportsStart = (entry: Entry) => !encryptedProvisioners || supportsNativeStart(entry, encryptedProvisioners);
    const homeSlots = await readComputeProviderSlotsInTx(tx, { kind: 'home', env });
    const brokerPresetAccountId = reportBrokerPresets ? accountId : undefined;
    const offeredHomeSizes = offeredSizes(homeSlots, (_id, entry) => supportsStart(entry), brokerPresetAccountId);
    if (offeredHomeSizes.length === 0 && !funding) return { sizes: [], sources: [] };
    const plans = resolveHomeComputerPlans(env, now);
    const seated = funding === 'direct' ? await readSeatedComputeTeamsInTx(tx, accountId, now, plans.plansDecide) : undefined;
    const homeStartAllowed = await isHomeComputeStartAllowedInTx(tx, { accountId, now, env, seatedTeams: seated }, plans);
    const sizes = homeStartAllowed ? offeredHomeSizes : [];
    const entries = await readTeamComputeProviderSlotsInTx(tx, seated?.map(({ team }) => team.id) ?? []);
    const activeProviders = [...entries.values()].flatMap(slots =>
        slots.flatMap(({ entry }) => entry?.state === 'active' ? [entry] : []));
    const { usage, monthlyLimitedProviders, memberHours } = await readTeamProviderOfferUsageInTx(tx, accountId, now, activeProviders,
        (seated ?? []).map(({ team }) => ({ ...team, providerIds: entries.get(team.id)?.map(({ id }) => id) ?? [] })));
    const sizePolicyRefusals: NonNullable<CloudComputerOfferV1['sizePolicyRefusals']> = [];
    const homePolicy = reportSizePolicyRefusals && homeStartAllowed
        ? readSizePolicy(homeSlots, entry => (!entry.broker || Boolean(encryptedProvisioners && reportBrokerRentalOffer)) && supportsStart(entry))
        : undefined;
    for (const [size, state] of homePolicy ?? []) {
        if (state === 'excluded') sizePolicyRefusals.push({ size, code: 'home_compute_policy_excluded' });
    }
    const directSizes = new Map<string, CloudComputerOfferV1['sizes']>();
    const teamBrokerProviders: NonNullable<CloudComputerOfferV1['providers']> = [];
    let hasUnreadyTeamBroker = false;
    type TeamFundingRefusal = NonNullable<CloudComputerOfferV1['teamFundingRefusals']>[number];
    const limitRefusals: TeamFundingRefusal[] = [];
    for (const { team: { id: teamId, name } } of seated ?? []) {
        const slots = entries.get(teamId) ?? [];
        if (reportSizePolicyRefusals) {
            const teamPolicy = readSizePolicy(slots, supportsStart);
            for (const size of HomeComputeSizeV1Schema.options) {
                const team = teamPolicy.get(size);
                const home = homePolicy?.get(size);
                if (team === 'allowed' || home === 'allowed') continue;
                if (team === 'excluded') sizePolicyRefusals.push({ size, teamId, code: 'team_compute_policy_excluded' });
                else if (home === 'excluded') sizePolicyRefusals.push({ size, teamId, code: 'home_compute_policy_excluded' });
            }
        }
        const limit = (id: string, entry: Entry) => readComputeProviderLimitRefusal(entry, usage.get(id)!, monthlyLimitedProviders.has(id));
        const withinLimits = (id: string, entry: Entry) => limit(id, entry) === undefined;
        const directSlots = slots.filter(({ entry }) => entry && !entry.broker && supportsStart(entry));
        const direct = offeredSizes(directSlots, withinLimits);
        const teamBrokerSlots = reportBrokerRentalOffer && brokerProvisioners ? slots.filter(({ entry }) => {
            const broker = entry?.broker;
            return entry && broker && broker.signedEntry.entry.settings.rentalTeamId === teamId
                && matchesSignedBrokerRentalTerms(entry, broker.entryDigest);
        }) : [];
        const readyBrokerSlots = brokerProvisioners
            ? teamBrokerSlots.filter(({ entry }) => entry && supportsNativeStart(entry, brokerProvisioners)) : [];
        const brokerSizes = offeredSizes(readyBrokerSlots, withinLimits);
        if (!encryptedProvisioners && brokerProvisioners && !hasUnreadyTeamBroker) {
            hasUnreadyTeamBroker = offeredSizes(teamBrokerSlots,
                (id, entry) => !supportsNativeStart(entry, brokerProvisioners) && withinLimits(id, entry)).length > 0;
        }
        const candidates = HomeComputeSizeV1Schema.options.filter(size => direct.includes(size) || brokerSizes.includes(size));
        if (candidates.length === 0) {
            if (reportTeamFundingRefusals) {
                const caps = [...directSlots, ...readyBrokerSlots].flatMap(slot => {
                    if (!slot.entry || offeredSizes([slot], () => true).length === 0) return [];
                    const code = limit(slot.id, slot.entry);
                    return code ? [code] : [];
                });
                const code = caps.includes('concurrent_computer_limit_reached') ? 'concurrent_computer_limit_reached' : caps[0];
                if (code) limitRefusals.push({ team: { id: teamId, name }, code });
            }
            continue;
        }
        const eligible: CloudComputerOfferV1['sizes'] = [];
        for (const size of candidates) {
            const plan = await planHostedSandboxStartInTx(tx, { accountId, teamId, now, env, resourceTier: resolveSandboxResourceTier(size),
                suppliedByTeam: true, teamProviderMemberHours: memberHours.get(teamId)! });
            if (plan.kind === 'ready') eligible.push(size);
        }
        // An empty list records an exhausted member limit on a Team provider that could otherwise start.
        directSizes.set(teamId, eligible);
        for (const slot of readyBrokerSlots) {
            const sizes = offeredSizes([slot], withinLimits).filter(size => eligible.includes(size) && !direct.includes(size));
            const broker = slot.entry?.broker;
            if (broker && sizes.length) teamBrokerProviders.push({
                providerId: slot.id, sizes, entryDigest: broker.entryDigest, signedTerms: broker.signedEntry,
            });
        }
    }

    const sources: CloudComputerOfferV1['sources'] = [];
    for (const { team, allowance } of sizes.length ? await readHomeComputerSourcesInTx(tx, accountId, env, now, plans, seated) : []) {
        const wallet = await readSandboxWalletInTx(tx, { accountId, teamId: team?.id ?? null }, allowance, now);
        const purchased = Math.max(0, wallet.availablePurchased);
        const available = Math.max(0, wallet.availableIncluded) + purchased;
        const teamSizes = team && directSizes.get(team.id);
        if (allowance.kind === 'disabled' && available === 0 && !teamSizes) continue;
        sources.push({ ...(team ? { team } : {}),
            includedMillicredits: allowance.kind === 'unlimited' ? null
                : allowance.kind === 'limited' ? allowance.value * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR : 0,
            availableMillicredits: Number.isFinite(available) ? available : null,
            ...(purchased > 0 ? { purchasedMillicredits: purchased } : {}),
            ...(teamSizes ? { directTeamProviderSizes: teamSizes } : {}) });
        if (team) directSizes.delete(team.id);
    }
    for (const { team: { id, name } } of seated ?? []) {
        const teamSizes = directSizes.get(id);
        if (teamSizes) sources.push({ team: { id, name }, includedMillicredits: 0, availableMillicredits: 0,
            directTeamProviderSizes: teamSizes });
    }
    const existingOffer = existing && seated
        ? await readExistingComputerOfferInTx(tx, { managedMachineId: existing.managedId, reportStartRefusal: existing.reportStartRefusal,
            accountId, now, env, seated, memberHours, homeStartAllowed, homeSources: sizes.length ? sources : undefined }) : undefined;
    const homeProviders = reportBrokerRentalOffer && homeStartAllowed && (sizes.length && sources.length || brokerPresetAccountId) ? homeSlots.flatMap(slot => {
        const providerSizes = offeredSizes([slot], (_id, entry) => supportsStart(entry), brokerPresetAccountId);
        const entry = slot.entry;
        const broker = entry?.broker;
        const presetSizes = brokerPresetAccountId && entry?.state === 'active' && broker && !broker.withdrawn && slot.hasKey
            ? HomeComputeSizeV1Schema.options.filter(size => readAllowedNewHomeComputerSize(entry, size) === undefined) : [];
        if (!providerSizes.length && !presetSizes.length) return [];
        return [{ providerId: slot.id, sizes: providerSizes, ...(presetSizes.length ? { presetSizes } : {}),
            ...(broker ? { entryDigest: broker.entryDigest, signedTerms: broker.signedEntry } : {}) }];
    }) : [];
    const providers = [...teamBrokerProviders, ...homeProviders];
    const teamFundingRefusals: TeamFundingRefusal[] = reportTeamFundingRefusals
        ? (await readPaidComputeTeamGuestTeamsInTx(tx, accountId, now)).map(team => ({ team, code: 'team_seat_required' }))
        : [];
    for (const refusal of limitRefusals) {
        const remaining = sources.find(({ team }) => team?.id === refusal.team.id)?.availableMillicredits;
        const hasAlternativeHours = remaining === null || (remaining !== undefined &&
            sizes.some(size => sandboxAwakeSecondsForCredits(remaining, resolveSandboxResourceTier(size)) > 0));
        if (!hasAlternativeHours) teamFundingRefusals.push(refusal);
    }
    const reportNativeStart = encryptedProvisioners || teamBrokerProviders.length > 0 || hasUnreadyTeamBroker;
    const startReady = sizes.length > 0 || sources.some(source => source.directTeamProviderSizes?.length);
    return { sizes, sources, ...existingOffer, ...(reportNativeStart ? { encryptedStartReady: startReady } : {}), ...(teamFundingRefusals.length ? { teamFundingRefusals } : {}), ...(providers.some(provider => provider.entryDigest) ? { providers } : {}),
        ...(sizePolicyRefusals.length ? { sizePolicyRefusals } : {}) };
}

export function registerCloudComputerOfferRoute(app: Fastify): void {
    app.get(CLOUD_COMPUTER_OFFER_PATH_V1, { preHandler: app.authenticate, schema: { response: { 200: CloudComputerOfferV1Schema } } },
        async request => {
            const query = request.query as { funding?: unknown; existingManagedId?: unknown; existingStartRefusal?: unknown;
                encryptedStartReadiness?: unknown; brokerRentalOffer?: unknown; brokerPresetLaunches?: unknown; sizePolicyRefusals?: unknown; teamFundingRefusals?: unknown } | undefined;
            const funding = query?.funding === 'direct' ? 'direct' : undefined;
            // Earlier readers parse a strict response, so only include the reason when requested.
            const existing = typeof query?.existingManagedId === 'string'
                ? { managedId: query.existingManagedId, reportStartRefusal: query.existingStartRefusal === '1' } : undefined;
            const reportReadiness = funding === 'direct' && query?.encryptedStartReadiness === '1';
            const reportBroker = query?.brokerRentalOffer === '1' ? true : undefined;
            const provisioners = reportReadiness || (funding && reportBroker) ? await readHomeComputerProvisioners() : undefined;
            return await inReadSnapshot(async tx => {
                const account = reportReadiness ? await tx.account.findUniqueOrThrow({ where: { id: request.userId },
                    select: { encryptionMode: true } }) : undefined;
                const encryptedProvisioners = account?.encryptionMode === 'e2ee' ? provisioners : undefined;
                return await readCloudComputerOfferInTx(tx, request.userId, new Date(), funding, existing, encryptedProvisioners,
                    reportBroker, funding === 'direct' && query?.sizePolicyRefusals === '1',
                    funding === 'direct' && query?.teamFundingRefusals === '1',
                    Boolean(encryptedProvisioners && reportBroker && query?.brokerPresetLaunches === '1'), provisioners);
            });
        });
}
