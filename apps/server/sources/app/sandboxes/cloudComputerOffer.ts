import { CLOUD_COMPUTER_OFFER_PATH_V1, CloudComputerOfferV1Schema, HomeComputeSizeV1Schema, type CloudComputerOfferV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import type { Fastify } from '@/app/api/types';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { readHostedMachineProvisionerSizes, readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import { inReadSnapshot } from '@/storage/inTx';
import type { Tx } from '@/storage/inTx';
import { readSeatedComputeTeamsInTx } from '@/app/plans/accountPlanEntitlement';
import { readComputeLeaseEntryInTx, readComputeProviderSlotsInTx, readTeamComputeProviderSlotsInTx, STANDING_COMPUTE_LEASE_STATUSES } from './homeComputeProviderStorage';
import { resolveHomeComputerPlans } from './homeComputeSettings';
import { readHomeComputerProvisioners, withinComputeProviderLimits } from './homeComputeProviders';
import { planHostedSandboxStartInTx, readHomeComputerSourcesInTx, readSandboxWalletInTx, readTeamProviderOfferUsageInTx, resolveSandboxResourceTier } from './sandboxLedger';

function offeredSizes(providers: Awaited<ReturnType<typeof readComputeProviderSlotsInTx>>,
    allowed: (id: string, entry: NonNullable<(typeof providers)[number]['entry']>) => boolean) {
    const choices = providers.flatMap(({ id, entry, hasKey }) => entry?.state === 'active' && hasKey && allowed(id, entry)
        ? [readHostedMachineProvisionerSizes(entry.provider.pluginId, entry.provider.localId)] : []);
    return HomeComputeSizeV1Schema.options.filter(size => choices.some(offered => offered && Object.hasOwn(offered, size)));
}

/** The selected lease's funding survives temporary limits on what its provider can start. */
async function readExistingTeamFundingInTx(tx: Tx, input: Readonly<{
    managedMachineId: string; accountId: string; now: Date; env: NodeJS.ProcessEnv;
    seated: Awaited<ReturnType<typeof readSeatedComputeTeamsInTx>>;
    memberHours: Awaited<ReturnType<typeof readTeamProviderOfferUsageInTx>>['memberHours'];
    homeSources?: CloudComputerOfferV1['sources'];
}>): Promise<CloudComputerOfferV1['existingTeamFunding']> {
    const { managedMachineId, accountId, now, env, seated } = input;
    const lease = await tx.hostedSandboxLease.findUnique({
        where: { managedMachineId, accountId },
        select: { teamId: true, provider: true, status: true, resourceTier: true },
    });
    if (!lease?.teamId || !STANDING_COMPUTE_LEASE_STATUSES.some(status => status === lease.status)) return undefined;
    if (!seated.some(({ team }) => team.id === lease.teamId)) return 'gone';
    const holder = await readComputeLeaseEntryInTx(tx, lease, env);
    if (!holder.entry || (holder.kind === 'team' && holder.entry.state === 'paused')) return 'gone';
    const suppliedByTeam = holder.kind === 'team';
    if (!suppliedByTeam && input.homeSources) {
        const source = input.homeSources.find(({ team }) => team?.id === lease.teamId);
        return source?.availableMillicredits === 0 ? 'usedUp' : undefined;
    }
    // A draining Home provider can wake its computers without advertising new sizes.
    const plan = await planHostedSandboxStartInTx(tx, { accountId, teamId: lease.teamId, now, env, seatedTeams: seated,
        resourceTier: resolveSandboxResourceTier(lease.resourceTier), suppliedByTeam, alreadyReserved: !suppliedByTeam,
        teamProviderMemberHours: input.memberHours.get(lease.teamId) });
    return plan.kind !== 'ready' ? 'usedUp' : suppliedByTeam ? 'provider' : undefined;
}

/** The offer is advisory. Direct and private Broker starts each choose in their own admitted transaction. */
export async function readCloudComputerOfferInTx(tx: Tx, accountId: string, now: Date, funding?: 'direct', existingManagedId?: string,
    encryptedProvisioners?: Awaited<ReturnType<typeof readHomeComputerProvisioners>>): Promise<CloudComputerOfferV1> {
    const env = await readHomeEffectiveEnv({ tx });
    const supportsStart = ({ provider }: NonNullable<Awaited<ReturnType<typeof readComputeProviderSlotsInTx>>[number]['entry']>) => {
        if (!encryptedProvisioners) return true;
        const key = readHostedMachineProvisionerTargetKey(provider.pluginId, provider.localId);
        return key !== null && encryptedProvisioners.get(key)?.encryptedStartReady === true;
    };
    const sizes = offeredSizes(await readComputeProviderSlotsInTx(tx, { kind: 'home', env }), (_id, entry) => supportsStart(entry));
    if (sizes.length === 0 && !funding) return { sizes, sources: [] };
    const plans = resolveHomeComputerPlans(env, now);
    const seated = funding === 'direct' ? await readSeatedComputeTeamsInTx(tx, accountId, now, plans.plansDecide) : undefined;
    const entries = await readTeamComputeProviderSlotsInTx(tx, seated?.map(({ team }) => team.id) ?? []);
    const ids = [...entries.values()].flatMap(slots => slots.filter(({ entry }) => entry?.state === 'active').map(({ id }) => id));
    const { usage, memberHours } = await readTeamProviderOfferUsageInTx(tx, accountId, now, ids,
        (seated ?? []).map(({ team }) => ({ ...team, providerIds: entries.get(team.id)?.map(({ id }) => id) ?? [] })));
    const directSizes = new Map<string, CloudComputerOfferV1['sizes']>();
    for (const [teamId, slots] of entries) {
        const candidates = offeredSizes(slots, (entryId, entry) => supportsStart(entry) && withinComputeProviderLimits(entry, usage.get(entryId)!));
        if (candidates.length === 0) continue;
        const eligible: CloudComputerOfferV1['sizes'] = [];
        for (const size of candidates) {
            const plan = await planHostedSandboxStartInTx(tx, { accountId, teamId, now, env, resourceTier: resolveSandboxResourceTier(size),
                suppliedByTeam: true, teamProviderMemberHours: memberHours.get(teamId)! });
            if (plan.kind === 'ready') eligible.push(size);
        }
        // An empty list records an exhausted member limit on a Team provider that could otherwise start.
        directSizes.set(teamId, eligible);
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
    const existingTeamFunding = existingManagedId && seated
        ? await readExistingTeamFundingInTx(tx, { managedMachineId: existingManagedId, accountId, now, env, seated, memberHours,
            homeSources: sizes.length ? sources : undefined }) : undefined;
    return { sizes, sources, ...(existingTeamFunding ? { existingTeamFunding } : {}) };
}

export function registerCloudComputerOfferRoute(app: Fastify): void {
    app.get(CLOUD_COMPUTER_OFFER_PATH_V1, { preHandler: app.authenticate, schema: { response: { 200: CloudComputerOfferV1Schema } } },
        async request => {
            const query = request.query as { funding?: unknown; existingManagedId?: unknown; encryptedStartReadiness?: unknown } | undefined;
            const funding = query?.funding === 'direct' ? 'direct' : undefined;
            const existingManagedId = typeof query?.existingManagedId === 'string' ? query.existingManagedId : undefined;
            const provisioners = funding && query?.encryptedStartReadiness === '1' ? await readHomeComputerProvisioners() : undefined;
            return await inReadSnapshot(async tx => {
                const account = provisioners ? await tx.account.findUniqueOrThrow({ where: { id: request.userId },
                    select: { encryptionMode: true } }) : undefined;
                const encryptedProvisioners = account?.encryptionMode === 'e2ee' ? provisioners : undefined;
                const offer = await readCloudComputerOfferInTx(tx, request.userId, new Date(), funding, existingManagedId, encryptedProvisioners);
                return encryptedProvisioners
                    ? { ...offer, encryptedStartReady: offer.sizes.length > 0 || offer.sources.some(source => source.directTeamProviderSizes?.length) }
                    : offer;
            });
        });
}
