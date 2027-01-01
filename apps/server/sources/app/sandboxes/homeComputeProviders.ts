import { INVALID_COMPUTE_PROVIDER_ENTRY } from '@happier-dev/protocol/home/governance';
import { allowsBrokerRentalPresetLaunchV1, BrokerHomeComputeTermsV1Schema, isComputeProviderPaused, type HomeComputeProviderV1, type HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { invalidateManagedMachineInTx, ManagedMachineError, readManagedAdmissionState, readStoredOpaquePresetLaunch, storeOpaquePresetLaunch,
    type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { hostedMachineProvisionerTargets, readHostedMachineProvisionerSizes,
    readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import type { Tx } from '@/storage/inTx';
import { isPaidComputeTeamGuestInTx, readSeatedComputeTeamsInTx } from '@/app/plans/accountPlanEntitlement';
import { acquireTeamMutationLockInTx } from '@/app/teams/actorContext';
import { readStoredTeamComputeMemberLimit } from '@/app/teams/storedPolicyDocument';
import type { ComputePayerSpendLimitsV1 } from '@happier-dev/protocol/home/governance';
import { matchesSignedBrokerRentalTerms, openComputeLeaseKeyInTx, readComputeLeaseEntryInTx, readComputeLeaseProvidersInTx, readComputeProviderSlotsInTx, readHomeComputeProviderSlots, teamOwnsStandingComputeProviderInTx } from './homeComputeProviderStorage';
import { readHomeComputePayerSpendLimits, resolveHomeComputerPlans } from './homeComputeSettings';
import { computeSpendingLimitError, createHostedSandboxReservationInTx, hostedComputeSizeForTier, moveHostedSandboxReservationInTx, planHostedSandboxStartInTx, readHomeComputeSpendInTx, readStandingComputePayerInTx, reserveHostedSandboxLeaseInTx, resolveSandboxResourceTier, SandboxCreditError, settleHostedSandboxLeaseInTx,
    withinHomeProviderMonthlySpend } from './sandboxLedger';

type Launch = NonNullable<ManagedMachinePresetContentV1['launch']>;
/** What a computer is made from, without the name its owner gave it. */
export type HomeComputerLaunch = Omit<Launch, 'name' | 'choices'> & Readonly<{
    choices: NonNullable<NonNullable<ReturnType<typeof readHostedMachineProvisionerSizes>>[HomeComputeSizeV1]>;
}>;
/** An entry a new computer can be made with: it has a key, and its plugin is loaded. */
type ProvisionerFacts = Readonly<{ schemaVersion: number; encryptedStartReady: boolean }>;
type LoadedProvider = Readonly<{ entry: HomeComputeProviderV1 }> & ProvisionerFacts;
export type HomeCompute = Readonly<{
    order: readonly string[];
    entries: readonly HomeComputeProviderV1[];
    payerSpendLimits?: ComputePayerSpendLimitsV1;
    providers: readonly LoadedProvider[];
    provisioners: ReadonlyMap<string, ProvisionerFacts>;
    teamId?: string;
    invalidEntries?: readonly string[];
}>;

export async function readHomeComputerProvisioners(keys: readonly string[] = Object.keys(hostedMachineProvisionerTargets)
    .filter(key => hostedMachineProvisionerTargets[key]!.sizes)): Promise<ReadonlyMap<string, ProvisionerFacts>> {
    const facts = await Promise.all([...new Set(keys)].map(async key => {
        const target = hostedMachineProvisionerTargets[key]!;
        const { PLUGIN } = await target.load();
        const provisioner = PLUGIN.manifest.contributes.machineProvisioners?.find(item => item.id === target.localId);
        if (provisioner?.schemaVersion === undefined) return [];
        return [[key, { schemaVersion: provisioner.schemaVersion,
            encryptedStartReady: provisioner.bootstrapTransport?.kind === 'native' }] as const];
    }));
    return new Map(facts.flat());
}

function readLoadedProviders(entries: readonly HomeComputeProviderV1[], provisioners: HomeCompute['provisioners']): LoadedProvider[] {
    return entries.flatMap(entry => {
        if (entry.state !== 'active') return [];
        const key = readHostedMachineProvisionerTargetKey(entry.provider.pluginId, entry.provider.localId);
        const facts = key ? provisioners.get(key) : undefined;
        return facts ? [{ entry, ...facts }] : [];
    });
}

/** Load bundled plugins before the transaction that chooses an entry. */
export async function loadHomeCompute(settings?: NodeJS.ProcessEnv, includeTeamTargets = false): Promise<HomeCompute> {
    const env = settings ?? await readHomeEffectiveEnv();
    const slots = readHomeComputeProviderSlots(env);
    const keyed = slots.flatMap(slot => slot.entry && slot.hasKey ? [slot.entry] : []);
    const provisioners = await readHomeComputerProvisioners(includeTeamTargets ? undefined : keyed.flatMap(entry => {
        const key = entry.state === 'active' && readHostedMachineProvisionerTargetKey(entry.provider.pluginId, entry.provider.localId);
        return key ? [key] : [];
    }));
    return { order: slots.filter(slot => !slot.entry?.broker?.withdrawn).map(slot => slot.id), entries: slots.flatMap(slot => slot.entry ? [slot.entry] : []),
        payerSpendLimits: readHomeComputePayerSpendLimits(env), providers: readLoadedProviders(keyed, provisioners), provisioners };
}

async function loadTeamComputeInTx(tx: Tx, teamId: string, { provisioners }: HomeCompute, managedDefaults: unknown): Promise<HomeCompute> {
    const slots = await readComputeProviderSlotsInTx(tx, { kind: 'team', teamId });
    return { teamId, payerSpendLimits: readStoredTeamComputeMemberLimit(managedDefaults).payerSpendLimits, order: slots.map(slot => slot.id), provisioners, entries: slots.flatMap(slot => slot.entry ? [slot.entry] : []),
        invalidEntries: slots.filter(slot => !slot.entry).map(slot => slot.id),
        providers: readLoadedProviders(slots.flatMap(slot => slot.entry && slot.hasKey ? [slot.entry] : []), provisioners) };
}

function readProviderSize({ provider }: HomeComputeProviderV1, size: HomeComputeSizeV1) {
    return readHostedMachineProvisionerSizes(provider.pluginId, provider.localId)?.[size];
}

/** The offer, placement and creation use the policy for new computers. */
export function readAllowedNewHomeComputerSize(entry: HomeComputeProviderV1, size: HomeComputeSizeV1) {
    const choices = readProviderSize(entry, size);
    if (!choices) return undefined;
    if (entry.allowedSizes?.length && !entry.allowedSizes.includes(size)) return 'policy_excluded' as const;
    return choices;
}

export function supportsBrokerPresetLaunch(entry: HomeComputeProviderV1, size: HomeComputeSizeV1, accountId: string, digest?: string): boolean {
    if (!entry.broker || entry.broker.withdrawn) return false;
    const signed = entry.broker.signedEntry.entry;
    const terms = BrokerHomeComputeTermsV1Schema.safeParse(signed.settings.rental);
    return terms.success && allowsBrokerRentalPresetLaunchV1(terms.data, size, {
        ownsEntry: signed.accountId === accountId, digest,
    });
}

export function isComputePolicyRefusal(code: string): code is 'home_compute_policy_excluded' | 'team_compute_policy_excluded' {
    return code === 'home_compute_policy_excluded' || code === 'team_compute_policy_excluded';
}

export function readHomeComputerLaunch({ entry, schemaVersion }: LoadedProvider, size: HomeComputeSizeV1) {
    const choices = readAllowedNewHomeComputerSize(entry, size);
    return choices && choices !== 'policy_excluded'
        ? { provider: { ...entry.provider }, schemaVersion, choices } : choices;
}

function withinComputerCount(entry: HomeComputeProviderV1, usage: Readonly<{ on: number }>): boolean {
    return entry.machinesAtOnce === undefined || usage.on < entry.machinesAtOnce;
}

function withinMonthlySpend(entry: HomeComputeProviderV1, usage: Readonly<{ millicredits: number; unusedHoldMillicredits: number }>): boolean {
    return withinHomeProviderMonthlySpend(entry, usage.millicredits + usage.unusedHoldMillicredits);
}

export function readComputeProviderLimitRefusal(entry: HomeComputeProviderV1, usage: Parameters<typeof withinMonthlySpend>[1] & { on: number }) {
    if (!withinMonthlySpend(entry, usage)) return 'spend_limit_reached' as const;
    if (!withinComputerCount(entry, usage)) return 'concurrent_computer_limit_reached' as const;
    return undefined;
}

type HomeComputerProvider = Readonly<{ id: string; launch: HomeComputerLaunch }>;
type ProviderFallbackRefusal = Readonly<{ refusal: ManagedMachineError['code'] }>;

/**
 * Choose the first of this owner's providers that takes
 * new ones, offers the size and is within its limits. After a refusal, only those behind the one that refused.
 */
async function selectHomeComputeProviderInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    size: HomeComputeSizeV1; now: Date; after?: string; recordInvalid?: boolean; encryptedStart?: boolean;
    mode?: 'placement' | 'privateBroker';
    accountId?: string; presetLaunchDigests?: ReadonlyMap<string, string>;
    rentalEntryDigests?: ReadonlyMap<string, string>;
}>): Promise<
    | { kind: 'ready'; provider: HomeComputerProvider }
    | { kind: 'refused'; error: ManagedMachineError | SandboxCreditError }
    | { kind: 'count_reached'; error: SandboxCreditError }
> {
    const { order, entries, teamId } = home;
    const pins = input.rentalEntryDigests;
    const providers = input.mode !== 'privateBroker' ? home.providers.filter(({ entry }) => !entry.broker)
        : !pins ? home.providers
        : [...pins].flatMap(([providerId, digest]) => {
            const provider = home.providers.find(({ entry }) => entry.id === providerId
                && entry.broker?.signedEntry.entry.settings.rentalTeamId === teamId
                && matchesSignedBrokerRentalTerms(entry, digest));
            return provider ? [provider] : [];
        });
    if (input.recordInvalid) {
        for (const id of home.invalidEntries ?? []) {
            await recordHomeProviderRefusalInTx(tx, { provider: id, code: INVALID_COMPUTE_PROVIDER_ENTRY, at: input.now });
        }
    }
    if (providers.length === 0) return { kind: 'refused', error: new ManagedMachineError('acquisition_disabled') };
    let behind = providers;
    if (input.after !== undefined) {
        const refusedAt = order.indexOf(input.after);
        if (refusedAt === -1) return { kind: 'refused', error: new ManagedMachineError('provider_unavailable') };
        const remaining = new Set(order.slice(refusedAt + 1));
        behind = providers.filter(({ entry }) => remaining.has(entry.id));
    }
    let policyExcluded = false;
    const offers = behind.flatMap(provider => {
        const pin = input.mode === 'privateBroker' ? input.presetLaunchDigests?.get(provider.entry.id) : undefined;
        if (pin !== undefined) {
            if (!input.accountId || !supportsBrokerPresetLaunch(provider.entry, input.size, input.accountId, pin)) {
                policyExcluded = true;
                return [];
            }
            // The funding reservation needs the provider identity. Only the Broker opens its launch choices.
            return [{ ...provider, launch: { provider: { ...provider.entry.provider }, schemaVersion: provider.schemaVersion, choices: {} } }];
        }
        if (input.encryptedStart && !provider.encryptedStartReady) return [];
        const launch = readHomeComputerLaunch(provider, input.size);
        if (launch === 'policy_excluded') {
            policyExcluded = true;
            return [];
        }
        return launch ? [{ ...provider, launch }] : [];
    });
    if (offers.length === 0) return { kind: 'refused', error: new ManagedMachineError(policyExcluded
        ? (teamId ? 'team_compute_policy_excluded' : 'home_compute_policy_excluded') : 'provider_unavailable') };
    const { usage, refusal } = await readHomeComputeSpendInTx(tx, offers.map(({ entry }) => entry.id), input.now, {
        entries, teamId, includeUnusedHolds: true,
        // Moving a hold between providers of the same payer reuses its admission.
        limits: input.after === undefined ? home.payerSpendLimits : undefined,
    });
    if (refusal) return { kind: 'refused', error: refusal };
    let countReached = false;
    for (const { entry, launch } of offers) {
        const limit = readComputeProviderLimitRefusal(entry, usage.get(entry.id)!);
        if (!limit) return { kind: 'ready', provider: { id: entry.id, launch } };
        if (limit === 'concurrent_computer_limit_reached') countReached = true;
    }
    if (countReached) return { kind: 'count_reached', error: new SandboxCreditError('spend_limit_reached') };
    return { kind: 'refused', error: computeSpendingLimitError(input.now, {
        period: 'month', providerId: offers[0]!.entry.id, ...(teamId ? { teamId } : {}),
    }) };
}

/**
 * What a computer the Home provides takes from a Preset: what its author may write, and the chosen provider's launch.
 * Everything else in there describes a computer or an image somebody else made, and the Home would act on it with its own key.
 */
export function homeComputerContent(preset: ManagedMachinePresetContentV1, launch: HomeComputerLaunch) {
    const { name, funding, setup, projectFiles, credentialBroker } = preset;
    return ManagedMachinePresetStoredContentV1Schema.parse({ t: 'plain', v: { v: 1, name, funding, launch: { ...launch, name },
        ...(setup ? { setup } : {}), ...(projectFiles ? { projectFiles } : {}), ...(credentialBroker === undefined ? {} : { credentialBroker }) } });
}

/** Decide provider and payer together. The private Broker uses Home providers with the chosen payer's hours. */
export async function planHomeComputerStartInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    accountId: string; teamId?: string; size: HomeComputeSizeV1; now: Date; maxSeconds?: number; env?: NodeJS.ProcessEnv;
    mode?: 'placement' | 'privateBroker';
    retryTeamProvider?: string; encryptedStart?: boolean; presetLaunchDigests?: ReadonlyMap<string, string>;
    rentalEntryDigests?: ReadonlyMap<string, string>;
}>) {
    const { accountId, now, maxSeconds, mode, retryTeamProvider } = input;
    const teamId = input.teamId ?? null;
    const resourceTier = resolveSandboxResourceTier(input.size);
    let env = input.env;
    let seatedTeams: Awaited<ReturnType<typeof readSeatedComputeTeamsInTx>> | undefined;
    let teamRefusal: { kind: 'refused' | 'count_reached'; error: ManagedMachineError | SandboxCreditError } | undefined;
    if (teamId !== null && (mode !== 'privateBroker' || input.rentalEntryDigests !== undefined)) {
        if (mode !== 'placement') await acquireTeamMutationLockInTx(tx, teamId);
        let managedDefaults: unknown;
        if (retryTeamProvider === undefined) {
            env ??= await readHomeEffectiveEnv({ tx });
            seatedTeams = await readSeatedComputeTeamsInTx(tx, accountId, now, resolveHomeComputerPlans(env, now).plansDecide);
            const seat = seatedTeams.find(({ team }) => team.id === teamId);
            if (!seat) {
                const error = await isPaidComputeTeamGuestInTx(tx, accountId, teamId, now)
                    ? new ManagedMachineError('team_seat_required') : new SandboxCreditError('insufficient_credits');
                return { kind: 'refused' as const, error };
            }
            managedDefaults = seat.team.managedDefaults;
        }
        const team = await loadTeamComputeInTx(tx, teamId, home, managedDefaults);
        const teamSelection = await selectHomeComputeProviderInTx(tx, team, {
            ...input, after: retryTeamProvider, recordInvalid: mode !== 'placement',
        });
        if (teamSelection.kind === 'ready') {
            const reservation = await planHostedSandboxStartInTx(tx, {
                accountId, teamId, resourceTier, now, maxSeconds, suppliedByTeam: true,
                alreadyReserved: retryTeamProvider !== undefined, env: env ?? await readHomeEffectiveEnv({ tx }),
            });
            if (reservation.kind === 'ready') return { kind: 'ready' as const, provider: teamSelection.provider,
                hold: reservation.hold, accountId, teamId, resourceTier, now, suppliedByTeam: true };
            teamRefusal = reservation;
        } else if (teamSelection.error instanceof SandboxCreditError || isComputePolicyRefusal(teamSelection.error.code)) {
            teamRefusal = teamSelection;
        }
    }
    const selection = await selectHomeComputeProviderInTx(tx, home, input);
    if (selection.kind === 'refused') return teamRefusal ?? selection;
    const reservation = await planHostedSandboxStartInTx(tx, {
        accountId, teamId, resourceTier, now, maxSeconds, seatedTeams,
        alreadyReserved: retryTeamProvider !== undefined, env: env ?? await readHomeEffectiveEnv({ tx }),
    });
    if (reservation.kind !== 'ready') return teamRefusal ?? reservation;
    if (selection.kind === 'count_reached') return teamRefusal ?? selection;
    return { kind: 'ready' as const, provider: selection.provider, hold: reservation.hold, accountId, teamId, resourceTier, now, suppliedByTeam: false };
}

export async function requireHomeComputerStartInTx(...args: Parameters<typeof planHomeComputerStartInTx>) {
    const start = await planHomeComputerStartInTx(...args);
    if (start.kind !== 'ready') throw start.error;
    return start;
}

export async function reserveHomeComputerInTx(tx: Tx, managedMachineId: string, start: Awaited<ReturnType<typeof requireHomeComputerStartInTx>>) {
    const { provider, hold, accountId, teamId, resourceTier, now } = start;
    return await createHostedSandboxReservationInTx(tx, { accountId, teamId, resourceTier, now, managedMachineId, provider: provider.id }, hold);
}

/** The provider and resource stay with the lease, including while its hours are settled. */
export async function readHomeComputerLeaseTargetInTx(tx: Tx, managedMachineId: string) {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId },
        select: { provider: true, teamId: true, resource: true, resourceTier: true } });
    if (!lease) return null;
    const { entry } = await readComputeLeaseEntryInTx(tx, lease, await readHomeEffectiveEnv({ tx }));
    return entry && { entry, provider: entry.provider, resource: (lease.resource ?? undefined) as JsonValue | undefined,
        size: hostedComputeSizeForTier(lease.resourceTier) };
}

export async function readHomeComputerLeaseProvidersInTx(tx: Tx, leases: Parameters<typeof readComputeLeaseProvidersInTx>[1]) {
    return await readComputeLeaseProvidersInTx(tx, leases, await readHomeEffectiveEnv({ tx }));
}

export async function readHomeComputerLeaseLaunch(target: NonNullable<Awaited<ReturnType<typeof readHomeComputerLeaseTargetInTx>>>) {
    const key = readHostedMachineProvisionerTargetKey(target.provider.pluginId, target.provider.localId);
    if (!key) return null;
    const facts = (await readHomeComputerProvisioners([key])).get(key);
    const choices = readProviderSize(target.entry, target.size);
    return facts && choices ? { provider: { ...target.provider }, schemaVersion: facts.schemaVersion, choices } : null;
}

export { isComputeProviderPaused } from '@happier-dev/protocol/machines/managed/homeComputeV1';

/** Starts a stopped computer again with the provider it is at: a draining one still does, a paused one doesn't. */
export async function reopenHomeComputerInTx(tx: Tx, input: Readonly<{ accountId: string; managedMachineId: string; now: Date }>) {
    const env = await readHomeEffectiveEnv({ tx });
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (!lease) throw new SandboxCreditError('lease_unavailable');
    const holder = await readComputeLeaseEntryInTx(tx, lease, env);
    const { kind, entry } = holder;
    if (!entry || isComputeProviderPaused(entry)) throw new ManagedMachineError('acquisition_disabled');
    const suppliedByTeam = kind === 'team';
    const payer = await readStandingComputePayerInTx(tx, holder, { ...input, teamId: lease.teamId, env });
    const { usage, refusal } = await readHomeComputeSpendInTx(tx, [entry.id], input.now, { ...payer, includeUnusedHolds: true });
    const providerUsage = usage.get(entry.id)!;
    if (refusal) throw refusal;
    if (!withinMonthlySpend(entry, providerUsage)) {
        throw computeSpendingLimitError(input.now, {
            period: 'month', providerId: entry.id, ...(suppliedByTeam && lease.teamId ? { teamId: lease.teamId } : {}),
        });
    }
    return await reserveHostedSandboxLeaseInTx(tx, { ...input, provider: lease.provider,
        resourceTier: resolveSandboxResourceTier(lease.resourceTier), allowReopenHibernated: true,
        providerCountReached: !withinComputerCount(entry, providerUsage), suppliedByTeam, env });
}

/** The key of the provider a computer was made with. It leaves this process only toward that provider. */
export async function readHomeComputerKeyInTx(tx: Tx, managedMachineId: string): Promise<Readonly<{ provider: string; key: string }> | null> {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId }, select: { provider: true, teamId: true } });
    if (!lease) return null;
    const key = await openHomeComputeConnectionKeyInTx(tx, lease, { fromLease: true });
    return key ? { provider: lease.provider, key } : null;
}

/** Opens a standing Home or Team key at the same custody boundary as allocation. */
export async function openHomeComputeConnectionKeyInTx(tx: Tx, connection: Readonly<{ provider: string; teamId: string | null }>,
    options?: Readonly<{ fromLease?: true; env?: NodeJS.ProcessEnv }>): Promise<string | null> {
    return await openComputeLeaseKeyInTx(tx, connection, () => options?.env ? Promise.resolve(options.env) : readHomeEffectiveEnv({ tx }),
        options?.fromLease !== true);
}

const providerRefusalKey = (providerId: string) => `home-compute-refusal:${providerId}`;
/** The provider doesn't take the Home's key. Most provisioners call that `credential_unavailable`; the operator's console has one word for it. */
const KEY_REFUSED = 'native_authorization_failed';

/** Keeps why a provider last started nothing, for its operator: the computer itself goes on to the next provider. */
export async function recordHomeProviderRefusalInTx(tx: Tx, refusal: Readonly<{ provider: string; code: string; at: Date }>): Promise<void> {
    const key = providerRefusalKey(refusal.provider);
    const code = refusal.code === 'credential_unavailable' ? KEY_REFUSED : refusal.code;
    const value = JSON.stringify({ code, at: refusal.at.getTime() });
    await tx.simpleCache.upsert({ where: { key }, create: { key, value }, update: { value } });
}

type HomeProviderRefusal = Readonly<{ code: string; at: number; isEnded?: true }>;

/** The provider accepted a new key at `at`: what it refused because of the old one is over. Any other refusal, an unpaid bill say, stays. */
export async function endHomeProviderKeyRefusalInTx(tx: Tx, input: Readonly<{ provider: string; at: Date }>): Promise<void> {
    const refusal = await readHomeProviderRefusalInTx(tx, input.provider);
    if (refusal?.code !== KEY_REFUSED) return;
    const ended: HomeProviderRefusal = { code: refusal.code, at: input.at.getTime(), isEnded: true };
    await tx.simpleCache.update({ where: { key: providerRefusalKey(input.provider) }, data: { value: JSON.stringify(ended) } });
}

/** A provider's last refusal, or since when it is over; null once a computer started there after it. */
export async function readHomeProviderRefusalInTx(tx: Tx, provider: string): Promise<HomeProviderRefusal | null> {
    const stored = await tx.simpleCache.findUnique({ where: { key: providerRefusalKey(provider) }, select: { value: true } });
    if (!stored) return null;
    const refusal = JSON.parse(stored.value) as HomeProviderRefusal;
    if (refusal.isEnded) return refusal;
    return await tx.hostedSandboxLease.count({ where: { provider, startedAt: { gt: new Date(refusal.at) } } }) > 0 ? null : refusal;
}

/** Moves a creation hold once after a definite refusal, or ends it. Returns null when there is no such hold. */
export async function moveHoldToNextHomeProviderInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    row: Pick<StoredManagedMachine, 'id' | 'admittedInput'>; size: HomeComputeSizeV1; refusal: string; now: Date;
    direct?: boolean; encryptedStart?: boolean; mode?: 'privateBroker';
}>): Promise<HomeComputerProvider | ProviderFallbackRefusal | null> {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.row.id } });
    if (lease?.status !== 'reserved') return null;
    await recordHomeProviderRefusalInTx(tx, { provider: lease.provider, code: input.refusal, at: input.now });
    const admitted = readManagedAdmissionState(input.row.admittedInput);
    let nextProvider: HomeComputerProvider | undefined;
    let refusal = isComputePolicyRefusal(input.refusal) ? input.refusal : 'provider_unavailable' as const;
    if (!admitted.homeProviderFallbackUsed) {
        const teamId = input.direct ? lease.teamId : null;
        const teamProvider = teamId !== null && await teamOwnsStandingComputeProviderInTx(tx, lease);
        const maxSeconds = Math.floor((lease.expiresAt.getTime() - input.now.getTime()) / 1000);
        if (teamProvider && maxSeconds > 0) {
            const next = await planHomeComputerStartInTx(tx, home, { size: input.size, now: input.now, accountId: lease.accountId,
                teamId, retryTeamProvider: lease.provider, maxSeconds, encryptedStart: input.encryptedStart });
            if (next.kind === 'ready') {
                if (next.suppliedByTeam) {
                    await tx.hostedSandboxLease.update({ where: { id: lease.id }, data: { provider: next.provider.id } });
                } else {
                    await moveHostedSandboxReservationInTx(tx, lease.id, next.provider.id, input.now, next.hold);
                }
                nextProvider = next.provider;
            } else if (isComputePolicyRefusal(next.error.code)) {
                refusal = next.error.code;
            }
        } else if (!teamProvider) {
            const next = await selectHomeComputeProviderInTx(tx, home, {
                size: input.size, now: input.now, after: lease.provider, encryptedStart: input.encryptedStart, mode: input.mode,
            });
            if (next.kind === 'ready') {
                await tx.hostedSandboxLease.update({ where: { id: lease.id }, data: { provider: next.provider.id } });
                nextProvider = next.provider;
            } else if (isComputePolicyRefusal(next.error.code)) {
                refusal = next.error.code;
            }
        }
    }
    if (nextProvider) {
        await tx.managedMachine.update({ where: { id: input.row.id }, data: { admittedInput: { ...admitted, homeProviderFallbackUsed: true } } });
        return nextProvider;
    }
    await settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: input.now, status: 'failed' });
    return { refusal };
}

/** Gives a computer that its provider refused to make to the next one that can; null when it isn't such a computer. */
export async function moveToNextHomeProviderInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    managedMachineId: string; refusal: string; now: Date;
}>): Promise<StoredManagedMachine | ProviderFallbackRefusal | null> {
    const row = await tx.managedMachine.findUnique({ where: { id: input.managedMachineId } });
    // Unsubmitted: the key was gone before anything was asked. Confirmed absent: the provider said no.
    if (!row || row.archivedAt !== null || (row.allocation !== 'confirmed-absent' && row.allocation !== 'unsubmitted') || row.desired !== 'start') return null;
    const stored = readStoredOpaquePresetLaunch(row.launch);
    const content = ManagedMachinePresetStoredContentV1Schema.parse(stored.content);
    const { homeFunding } = readManagedAdmissionState(row.admittedInput);
    const funding = content.t === 'plain' ? content.v.funding : homeFunding;
    if (funding?.kind !== 'home') return null;
    const next = await moveHoldToNextHomeProviderInTx(tx, home, { row, size: funding.size,
        refusal: input.refusal, now: input.now, direct: true, encryptedStart: homeFunding !== undefined });
    if (!next || 'refusal' in next) return next;
    const moved = await tx.managedMachine.update({ where: { id: row.id }, data: { allocation: 'unsubmitted',
        ...(content.t === 'plain' ? { launch: storeOpaquePresetLaunch({ ...stored, content: homeComputerContent(content.v, next.launch) }) } : {}),
    } });
    await invalidateManagedMachineInTx(tx, moved);
    return moved;
}
