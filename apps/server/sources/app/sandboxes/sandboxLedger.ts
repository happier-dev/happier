import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { JsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { CONCURRENT_COMPUTER_LIMIT_REACHED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { HOSTED_COMPUTE_SIZES } from '@happier-dev/protocol/plans/hostedComputeSizes';
import { db } from '@/storage/db';
import { compareAndSetSimpleCacheInTx, readFromSimpleCache } from '@/storage/cache/simpleCache';
import { inTx, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { isPrismaErrorCode, prismaRuntime } from '@/storage/prisma';
import { prepaidLotBalance } from '@/app/plans/prepaidLotBalance';
import { readAccountPlanLapseStateInTx, readCloudComputerSourcesInTx, readSeatedComputeTeamsInTx, type CloudComputerSource } from '@/app/plans/accountPlanEntitlement';
import type { ComputePayerSpendLimitsV1 } from '@happier-dev/protocol/home/governance';
import { readStoredTeamComputeMemberLimit, readTeamComputeHoursForMember } from '@/app/teams/storedPolicyDocument';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { isHomeComputeStartAllowedInTx, readHomeComputeAccess, readHomeComputePayerSpendLimits, resolveHomeComputerPlans } from './homeComputeSettings';
import { countActiveHomeProviderLeasesInTx, matchesSignedBrokerRentalTerms, readBrokerRentalLeaseResource, readComputeLeaseEntryInTx, readComputeProviderSlotsInTx } from './homeComputeProviderStorage';
import type { ResolvedAllowance } from '@/app/plans/accountLimits';

// Keep the stored names of the first two tiers readable.
const resourceSizes = {
    standard_2vcpu_4gb: HOSTED_COMPUTE_SIZES.small,
    large_4vcpu_8gb: HOSTED_COMPUTE_SIZES.standard,
    '8vcpu_16gb': HOSTED_COMPUTE_SIZES.large,
    '16vcpu_32gb': HOSTED_COMPUTE_SIZES.xlarge,
} as const;
export type SandboxResourceTier = keyof typeof resourceSizes;
/** The ledger records the same fixed resource identity for acquisition and cleanup. */
export function extractHostedSandboxProviderResourceId(nativeResource: unknown, fallback: string): string {
    if (nativeResource && typeof nativeResource === 'object' && !Array.isArray(nativeResource)) {
        const record = nativeResource as Record<string, unknown>;
        for (const key of ['sandboxId', 'id', 'machineId', 'resourceId'] as const) {
            const value = record[key];
            if (typeof value === 'string' && value.trim().length > 0) return value;
        }
    }
    return fallback;
}

const hostedComputeSizeToTier = {
    small: 'standard_2vcpu_4gb',
    standard: 'large_4vcpu_8gb',
    large: '8vcpu_16gb',
    xlarge: '16vcpu_32gb',
} as const satisfies Record<keyof typeof HOSTED_COMPUTE_SIZES, SandboxResourceTier>;

export function resolveSandboxResourceTier(candidate: unknown): SandboxResourceTier {
    if (typeof candidate !== 'string') throw new SandboxCreditError('lease_unavailable');
    if (Object.hasOwn(resourceSizes, candidate)) return candidate as SandboxResourceTier;
    if (Object.hasOwn(HOSTED_COMPUTE_SIZES, candidate)) {
        return hostedComputeSizeToTier[candidate as keyof typeof HOSTED_COMPUTE_SIZES];
    }
    throw new SandboxCreditError('lease_unavailable');
}
/** The size a person chose, as the stored tier keeps it. */
export function hostedComputeSizeForTier(candidate: unknown): keyof typeof HOSTED_COMPUTE_SIZES {
    const tier = resolveSandboxResourceTier(candidate);
    return (Object.keys(hostedComputeSizeToTier) as (keyof typeof HOSTED_COMPUTE_SIZES)[]).find(size => hostedComputeSizeToTier[size] === tier)!;
}
export type SandboxFunding = NonNullable<ManagedMachinePresetContentV1['funding']>;
export type SandboxCredentialSource = 'user_saved_secret' | 'home_provider';
export function sandboxCredentialSource(funding: SandboxFunding | undefined): SandboxCredentialSource {
    return funding?.kind === 'home' ? 'home_provider' : 'user_saved_secret';
}

type ComputeSpendingLimitScope = Readonly<{ period: 'day'; teamId?: string } | { period: 'month'; providerId?: string; teamId?: string }>;

export class SandboxCreditError extends Error {
    constructor(readonly code: 'acquisition_disabled' | 'insufficient_credits' | 'spend_limit_reached'
        | typeof CONCURRENT_COMPUTER_LIMIT_REACHED | 'lease_unavailable' | 'plan_lapsed' | 'broker_rental_entry_changed',
        readonly spendingLimit?: ComputeSpendingLimitScope & Readonly<{ subject: string }>) {
        super(code);
        this.name = 'SandboxCreditError';
    }
}

const activeStatuses = ['reserved', 'running'] as const;
const measuredSpendKind = 'provider_spend';
const measuredTeamProviderSpendKind = 'team_provider_spend';
const measuredSpendKinds = [measuredSpendKind, measuredTeamProviderSpendKind];

function utcMonthStart(date: Date): Date {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function utcDayStart(date: Date): Date {
    const start = new Date(date);
    start.setUTCHours(0, 0, 0, 0);
    return start;
}

export function computeSpendingLimitError(now: Date, scope: ComputeSpendingLimitScope): SandboxCreditError {
    const subject = scope.period === 'day'
        ? `${scope.teamId ?? 'home-compute-daily'}:${utcDayStart(now).toISOString()}`
        : `${scope.providerId ?? scope.teamId ?? 'home-compute-monthly'}:${utcMonthStart(now).toISOString()}`;
    return new SandboxCreditError('spend_limit_reached', { ...scope, subject });
}

function nextUtcDay(date: Date): Date {
    const next = new Date(date);
    next.setUTCDate(next.getUTCDate() + 1);
    return next;
}

type SandboxWalletEntryRow = Readonly<{ key: string; bucket: string; credits: number; createdAt: Date }>;
const activeHoldSelect = { id: true, reservedCredits: true, includedReservedCredits: true, purchasedHolds: true, createdAt: true, startedAt: true, resourceTier: true } as const;
type ActiveSandboxLeaseHoldRow = Readonly<{ id: string; reservedCredits: number; includedReservedCredits: number; purchasedHolds: unknown; createdAt: Date; startedAt: Date | null; resourceTier: string }>;

/** What a stay used of its hold until then. */
function usedOfHold(lease: Pick<ActiveSandboxLeaseHoldRow, 'startedAt' | 'resourceTier' | 'reservedCredits'>, until: Date): number {
    const seconds = lease.startedAt ? Math.ceil(Math.max(0, until.getTime() - lease.startedAt.getTime()) / 1000) : 0;
    return Math.min(sandboxCreditsForAwakeSeconds(seconds, lease.resourceTier), lease.reservedCredits);
}

const purchasedHoldsSchema = z.array(z.object({ at: z.iso.datetime(), credits: z.number().int().positive(),
    /** What the stay had already held when these were added. */
    after: z.number().int().nonnegative().optional() }));

/** The purchased part of what a stay uses of its hold between `from` and `until`, each at the time it was held. The rest is included. */
function datePurchasedCredits(
    lease: Pick<ActiveSandboxLeaseHoldRow, 'reservedCredits' | 'includedReservedCredits' | 'purchasedHolds' | 'createdAt'>, from: number, until: number,
): Array<{ credits: number; createdAt: Date }> {
    const listed = purchasedHoldsSchema.parse(lease.purchasedHolds ?? []);
    // An older Server lists no holds: what it held counts from the start. One without its place comes after what is included.
    const unlisted = lease.reservedCredits - lease.includedReservedCredits - listed.reduce((sum, hold) => sum + hold.credits, 0);
    let end = lease.includedReservedCredits;
    return [{ at: lease.createdAt, credits: Math.max(0, unlisted), after: undefined }, ...listed].flatMap(hold => {
        const start = hold.after ?? end;
        end = start + hold.credits;
        const part = Math.min(until, end) - Math.max(from, start);
        return part > 0 ? [{ credits: part, createdAt: new Date(hold.at) }] : [];
    });
}

/** What a stay uses of the included hours it holds between `from` and `until`. */
function includedOfHold(lease: Parameters<typeof datePurchasedCredits>[0], from: number, until: number): number {
    return until - from - datePurchasedCredits(lease, from, until).reduce((sum, hold) => sum + hold.credits, 0);
}

function computeSandboxWallet(
    entries: readonly SandboxWalletEntryRow[],
    active: readonly ActiveSandboxLeaseHoldRow[],
    now: Date,
    allowance: ResolvedAllowance,
) {
    const monthStart = utcMonthStart(now);
    // What a month includes ends with it: only this month's grants and use count.
    const included = entries.filter(entry => entry.bucket === 'included' && entry.createdAt >= monthStart)
        .reduce((sum, entry) => sum + entry.credits,
            allowance.kind === 'limited' ? allowance.value * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR : 0);
    const purchased = prepaidLotBalance([
        ...entries.filter(entry => entry.bucket === 'purchased')
            .map(entry => ({ key: entry.key, amount: entry.credits, createdAt: entry.createdAt })),
        ...active.flatMap(lease => datePurchasedCredits(lease, 0, lease.reservedCredits)
            .map((hold, index) => ({ key: `sandbox:hold:${lease.id}:${index}`, amount: -hold.credits, createdAt: hold.createdAt }))),
    ], now);
    const availableIncluded = allowance.kind === 'unlimited' ? Infinity
        : included - active.reduce((sum, lease) =>
            // What a stay used before this month counts there.
            sum + includedOfHold(lease, usedOfHold(lease, monthStart), lease.reservedCredits), 0);
    const availablePurchased = purchased.balance;
    return { availableIncluded, availablePurchased, hasOwnHours: entries.some(entry => entry.credits > 0) };
}

type SandboxWalletOwner = Readonly<{ accountId: string; teamId: string | null }>;

function readSandboxWalletEntriesInTx(tx: Tx, { accountId, teamId }: SandboxWalletOwner, buckets: Array<'included' | 'purchased'>) {
    return tx.sandboxCreditEntry.findMany({
        where: { accountId, teamId, bucket: { in: buckets }, kind: { notIn: measuredSpendKinds } },
        select: { key: true, bucket: true, credits: true, createdAt: true },
    });
}

/** Billing's settled purchased credit is personal and excludes active holds. */
export async function readSettledSandboxPurchasedBalanceInTx(tx: Tx, accountId: string, now: Date): Promise<number> {
    const entries = await readSandboxWalletEntriesInTx(tx, { accountId, teamId: null }, ['purchased']);
    return prepaidLotBalance(entries.map(entry => ({ key: entry.key, amount: entry.credits, createdAt: entry.createdAt })), now).balance;
}

/** Of one source of hours: what this month includes, less what active leases hold. Bought time is the person's own. `Infinity` where nothing is metered. */
export async function readSandboxWalletInTx(tx: Tx, owner: SandboxWalletOwner, allowance: ResolvedAllowance, now: Date = new Date()) {
    const { accountId, teamId } = owner;
    const entries = await readSandboxWalletEntriesInTx(tx, owner, ['included', 'purchased']);
    const active = await tx.hostedSandboxLease.findMany({
        where: { accountId, teamId, status: { in: [...activeStatuses] } },
        select: activeHoldSelect,
    });
    return computeSandboxWallet(entries, active, now, allowance);
}

/** One standard hour is `SANDBOX_MILLICREDITS_PER_STANDARD_HOUR` integer millicredits; elapsed seconds round up. */
export function sandboxCreditsForAwakeSeconds(seconds: number, tier: string): number {
    if (!Number.isSafeInteger(seconds) || seconds < 0) throw new RangeError('Invalid awake seconds');
    if (!Object.hasOwn(resourceSizes, tier)) throw new SandboxCreditError('lease_unavailable');
    return Math.ceil(seconds * (SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * resourceSizes[tier as SandboxResourceTier].multiplier) / 3600);
}

export function sandboxAwakeSecondsForCredits(credits: number, tier: SandboxResourceTier): number {
    return Math.floor(credits * 3600 / (SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * resourceSizes[tier].multiplier));
}

export async function recordSandboxCreditEntryInTx(tx: Tx, input: Readonly<{
    key: string;
    accountId: string;
    kind: 'included' | 'purchased' | 'refund' | 'chargeback' | 'adjustment';
    credits: number;
    bucket?: 'included' | 'purchased';
    createdAt?: Date;
}>) {
    if (!Number.isSafeInteger(input.credits) || input.credits === 0) throw new RangeError('Invalid credit entry');
    if ((input.kind === 'included' || input.kind === 'purchased') && input.credits < 0)
        throw new RangeError('Credit grants must be positive');
    if ((input.kind === 'included' || input.kind === 'purchased')
        && input.bucket !== undefined && input.bucket !== input.kind) {
        throw new RangeError('Credit grant bucket must match its kind');
    }
    const bucket = input.bucket ?? (input.kind === 'included' ? 'included' : 'purchased');
    return await tx.sandboxCreditEntry.create({ data: { ...input, bucket } });
}

/** Reuse the hold for a pending provision only while its reservation remains live. */
export async function readPendingHostedSandboxReservation(managedMachineId: string, now: () => Date) {
    const lease = await db.hostedSandboxLease.findUnique({
        where: { managedMachineId },
        select: { id: true, fenceToken: true, status: true, expiresAt: true },
    });
    if (!lease) return null;
    if (lease.status !== 'reserved' || lease.expiresAt <= now()) throw new SandboxCreditError('lease_unavailable');
    return { id: lease.id, fenceToken: lease.fenceToken };
}

/** The time one hold covers; a computer that is still on gets the next one before it ends. */
const HOLD_SECONDS = 3600;

/** The part of an hour the person can still have, out of what the month includes first. */
async function planHoldInTx(tx: Tx, input: Readonly<{
    accountId: string; teamId: string | null; resourceTier: SandboxResourceTier; now: Date; env: NodeJS.ProcessEnv; maxSeconds?: number;
    seatedTeams?: Awaited<ReturnType<typeof readSeatedComputeTeamsInTx>>;
}>, plans = resolveHomeComputerPlans(input.env, input.now)) {
    const limit = Math.min(HOLD_SECONDS, input.maxSeconds ?? HOLD_SECONDS);
    if (input.teamId === null && (await readAccountPlanLapseStateInTx(tx, input.accountId, input.env, input.now)).lapsed) {
        throw new SandboxCreditError('plan_lapsed');
    }
    // A Team the person left pays for nothing more; their other hours don't take over.
    const sources = await readHomeComputerSourcesInTx(tx, input.accountId, input.env, input.now, plans, input.seatedTeams);
    const source = findHomeComputerSource(sources, input.teamId);
    if (!source) throw new SandboxCreditError('insufficient_credits');
    const wallet = await readSandboxWalletInTx(tx, input, source.allowance, input.now);
    const available = Math.max(wallet.availableIncluded, 0) + Math.max(wallet.availablePurchased, 0);
    const reservedCredits = Math.min(sandboxCreditsForAwakeSeconds(limit, input.resourceTier), Math.floor(available));
    // Where nobody gets hours, only somebody who was given or bought some can have used them up.
    if (reservedCredits <= 0) throw new SandboxCreditError(source.allowance.kind === 'disabled' && !wallet.hasOwnHours
        ? 'acquisition_disabled' : 'insufficient_credits');
    const seconds = Math.min(limit, sandboxAwakeSecondsForCredits(reservedCredits, input.resourceTier));
    if (seconds <= 0) throw new SandboxCreditError('insufficient_credits');
    const includedReservedCredits = Math.min(Math.max(wallet.availableIncluded, 0), reservedCredits);
    const purchased = reservedCredits - includedReservedCredits;
    return { reservedCredits, includedReservedCredits, seconds,
        purchasedHolds: purchased > 0 ? [{ at: input.now.toISOString(), credits: purchased, after: includedReservedCredits }] : [] };
}

/** Where an Account's hours come from each month: its plan and its Teams, or on a Home without plans what the operator set. The person's own is always first. */
export async function readHomeComputerSourcesInTx(tx: Tx, accountId: string, env: NodeJS.ProcessEnv, now: Date,
    { table, plansDecide } = resolveHomeComputerPlans(env, now),
    seatedTeams?: Awaited<ReturnType<typeof readSeatedComputeTeamsInTx>>): Promise<CloudComputerSource[]> {
    if (!table.ok) return [{ team: null, allowance: { kind: 'disabled' } }];
    if (plansDecide) return await readCloudComputerSourcesInTx(tx, accountId, table, now, seatedTeams);
    const access = readHomeComputeAccess(env);
    return [{ team: null, allowance: access.who === 'nobody' ? { kind: 'disabled' }
        : access.standardHoursPerPersonPerMonth === undefined ? { kind: 'unlimited' }
        : { kind: 'limited', value: access.standardHoursPerPersonPerMonth } }];
}

export function findHomeComputerSource(sources: readonly CloudComputerSource[], teamId: string | null) {
    return sources.find(({ team }) => (team?.id ?? null) === teamId);
}

function teamProviderHold(maxSeconds: number = HOLD_SECONDS) {
    return { seconds: Math.min(HOLD_SECONDS, maxSeconds), reservedCredits: 0, includedReservedCredits: 0, purchasedHolds: [] };
}

type TeamProviderMemberHours = Readonly<{ limit: number | null; committed: number }>;

/** Team provider time uses the same standard-hour units as the ledger, without debiting a plan wallet. */
async function planTeamProviderHoldInTx(tx: Tx, input: Readonly<{
    teamId: string | null; accountId: string; resourceTier: SandboxResourceTier; now: Date; maxSeconds?: number;
    teamProviderMemberHours?: TeamProviderMemberHours;
}>) {
    if (input.teamId === null) throw new SandboxCreditError('insufficient_credits');
    const { limit, committed } = input.teamProviderMemberHours ?? await readTeamProviderMemberHoursInTx(tx, input.teamId, input.accountId, input.now);
    const hold = teamProviderHold(input.maxSeconds);
    if (limit === null) return hold;

    const available = Math.floor(limit * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR - committed);
    const seconds = Math.min(hold.seconds, sandboxAwakeSecondsForCredits(available, input.resourceTier));
    if (seconds <= 0) throw new SandboxCreditError('insufficient_credits');
    return { ...hold, seconds };
}

async function readTeamProviderMemberHoursInTx(tx: Tx, teamId: string, accountId: string, now: Date): Promise<TeamProviderMemberHours> {
    const team = await tx.team.findUniqueOrThrow({ where: { id: teamId }, select: { managedDefaults: true } });
    const limit = readTeamComputeHoursForMember(team.managedDefaults, accountId);
    if (limit === null) return { limit, committed: 0 };
    const member = (await readTeamComputerUsageInTx(tx, teamId, now, { accountId })).get(accountId);
    return { limit, committed: (member?.teamProvider ?? 0) + (member?.teamProviderHeld ?? 0) };
}

type HostedSandboxHoldInput = Parameters<typeof planHoldInTx>[1] & Readonly<{
    suppliedByTeam?: boolean;
    teamProviderMemberHours?: TeamProviderMemberHours;
    alreadyReserved?: boolean;
}>;

async function personComputerCountReachedInTx(tx: Tx, input: Pick<HostedSandboxHoldInput, 'accountId' | 'env'>,
    plans: ReturnType<typeof resolveHomeComputerPlans>): Promise<boolean> {
    const capacity = plans.plansDecide ? undefined : readHomeComputeAccess(input.env).machinesAtOncePerPerson;
    return capacity !== undefined && await countActiveHomeProviderLeasesInTx(tx, input.accountId) >= capacity;
}

type HostedSandboxHold = Awaited<ReturnType<typeof planHoldInTx>>;

/** Time and count for a new computer, with the time refusal taking precedence. */
export async function planHostedSandboxStartInTx(tx: Tx, input: HostedSandboxHoldInput): Promise<
    | { kind: 'ready'; hold: HostedSandboxHold }
    | { kind: 'refused' | 'count_reached'; error: SandboxCreditError }
> {
    try {
        if (input.suppliedByTeam) return { kind: 'ready', hold: input.alreadyReserved
            ? teamProviderHold(input.maxSeconds) : await planTeamProviderHoldInTx(tx, input) };
        const plans = resolveHomeComputerPlans(input.env, input.now);
        if (!input.alreadyReserved && !(await isHomeComputeStartAllowedInTx(tx, input, plans))) {
            return { kind: 'refused', error: new SandboxCreditError('acquisition_disabled') };
        }
        const hold = await planHoldInTx(tx, input, plans);
        if (!input.alreadyReserved && await personComputerCountReachedInTx(tx, input, plans)) {
            return { kind: 'count_reached', error: new SandboxCreditError(CONCURRENT_COMPUTER_LIMIT_REACHED) };
        }
        return { kind: 'ready', hold };
    } catch (error) {
        if (error instanceof SandboxCreditError) return { kind: 'refused', error };
        throw error;
    }
}

function hostedSandboxReservationTime(now: Date, { seconds, ...hold }: HostedSandboxHold) {
    return { ...hold, expiresAt: new Date(now.getTime() + seconds * 1000) };
}

function hostedSandboxReservation(now: Date, hold: HostedSandboxHold) {
    return { ...hostedSandboxReservationTime(now, hold), fenceToken: randomUUID(), status: 'reserved', createdAt: now };
}

/** A Team provider definitely made nothing. Move the admitted lease onto the newly planned Home hours. */
export async function moveHostedSandboxReservationInTx(tx: Tx, leaseId: string, provider: string, now: Date, hold: HostedSandboxHold) {
    await tx.hostedSandboxLease.update({ where: { id: leaseId }, data: { provider, ...hostedSandboxReservationTime(now, hold) } });
}

export async function createHostedSandboxReservationInTx(tx: Tx, input: Readonly<{
    accountId: string; teamId: string | null; managedMachineId: string; provider: string; resourceTier: SandboxResourceTier; now: Date;
}>, hold: HostedSandboxHold) {
    const { now, ...row } = input;
    return await tx.hostedSandboxLease.create({ data: { ...row, ...hostedSandboxReservation(now, hold), settledCredits: 0 } });
}

/** Holds the first part of a computer's time, or the next start of one that was stopped. */
export async function reserveHostedSandboxLeaseInTx(tx: Tx, input: Readonly<{
    accountId: string;
    /** The Team whose hours pay for a new computer. A stopped one keeps its own. */
    teamId?: string;
    managedMachineId: string;
    /** The Home's provider entry the computer is made with. A stopped one keeps its own. */
    provider: string;
    resourceTier: SandboxResourceTier;
    now: Date;
    allowReopenHibernated?: boolean;
    providerCountReached?: boolean;
    suppliedByTeam?: boolean;
    maxSeconds?: number;
    env?: NodeJS.ProcessEnv;
}>) {
    const env = input.env ?? await readHomeEffectiveEnv({ tx });
    const existing = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (existing && (!input.allowReopenHibernated || existing.status !== 'hibernated' || existing.accountId !== input.accountId)) {
        throw new SandboxCreditError('lease_unavailable');
    }
    const resourceTier = existing ? resolveSandboxResourceTier(existing.resourceTier) : input.resourceTier;
    const teamId = existing ? existing.teamId : input.teamId ?? null;
    const reservation = await planHostedSandboxStartInTx(tx, { ...input, teamId, resourceTier, env });
    if (reservation.kind === 'refused') throw reservation.error;
    if (input.providerCountReached) throw new SandboxCreditError('spend_limit_reached');
    if (reservation.kind !== 'ready') throw reservation.error;
    const { hold } = reservation;
    return existing
        ? await tx.hostedSandboxLease.update({ where: { id: existing.id }, data: { ...hostedSandboxReservation(input.now, hold), startedAt: null, endedAt: null } })
        : await createHostedSandboxReservationInTx(tx, { accountId: input.accountId, teamId, managedMachineId: input.managedMachineId,
            provider: input.provider, resourceTier, now: input.now }, hold);
}

export const sandboxReserveTx = { isolationLevel: 'Serializable', transactionClass: 'sandbox-credit-reserve' } as const;

export async function reserveHostedSandboxLease(input: Parameters<typeof reserveHostedSandboxLeaseInTx>[1]) {
    return await inTx(tx => reserveHostedSandboxLeaseInTx(tx, input), sandboxReserveTx);
}

async function readSeatedComputeTeamInTx(tx: Tx, input: Readonly<{
    accountId: string; teamId: string | null; now: Date; env: NodeJS.ProcessEnv;
}>) {
    const { plansDecide } = resolveHomeComputerPlans(input.env, input.now);
    const seated = await readSeatedComputeTeamsInTx(tx, input.accountId, input.now, plansDecide);
    return seated.find(({ team }) => team.id === input.teamId)?.team;
}

export async function requireSeatedTeamComputeMemberInTx(
    tx: Tx, input: Parameters<typeof readSeatedComputeTeamInTx>[1],
) {
    const team = await readSeatedComputeTeamInTx(tx, input);
    if (!team) throw new SandboxCreditError('insufficient_credits');
    return team;
}

export async function readStandingComputePayerInTx(
    tx: Tx, holder: Awaited<ReturnType<typeof readComputeLeaseEntryInTx>>,
    input: Parameters<typeof readSeatedComputeTeamInTx>[1],
) {
    if (holder.kind === 'home') return { entries: holder.entries, limits: readHomeComputePayerSpendLimits(input.env) };
    const team = await requireSeatedTeamComputeMemberInTx(tx, input);
    const limits = readStoredTeamComputeMemberLimit(team.managedDefaults).payerSpendLimits;
    const entries = limits?.dailySpendUsd !== undefined || limits?.monthlySpendUsd !== undefined
        ? (await readComputeProviderSlotsInTx(tx, { kind: 'team', teamId: team.id })).flatMap(slot => slot.entry ? [slot.entry] : [])
        : [];
    return { entries, limits, teamId: team.id };
}

/** Holds the next part for a computer that is still on. Refuses as a start would: then it stops when this hold ends. */
export async function extendHostedSandboxLeaseInTx(tx: Tx, input: Readonly<{
    managedMachineId: string; now: Date; env?: NodeJS.ProcessEnv; latestEndAt?: number; ifExpiresAt?: Date;
}>) {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (!lease || lease.status !== 'running') throw new SandboxCreditError('lease_unavailable');
    const env = input.env ?? await readHomeEffectiveEnv({ tx });
    const holder = await readComputeLeaseEntryInTx(tx, lease, env);
    const { kind, entry } = holder;
    const rental = readBrokerRentalLeaseResource(lease.resource);
    // The Broker retains the original credential for an allocated computer. The Home checks the live Team offer for funding.
    if (rental && (!entry || kind === 'team' && (!rental.entryDigest || !entry.broker
        || entry.broker.signedEntry.entry.settings.rentalTeamId !== lease.teamId
        || !matchesSignedBrokerRentalTerms(entry, entry.broker.entryDigest)))) throw new SandboxCreditError('lease_unavailable');
    if (input.ifExpiresAt && input.ifExpiresAt.getTime() !== lease.expiresAt.getTime()) return { expiresAt: lease.expiresAt };
    const baseAt = Math.max(lease.expiresAt.getTime(), input.now.getTime());
    const maxSeconds = input.latestEndAt === undefined ? undefined : Math.floor((input.latestEndAt - baseAt) / 1000);
    if (maxSeconds !== undefined && maxSeconds <= 0) return { expiresAt: lease.expiresAt };
    if (kind === 'team' && !entry) throw new SandboxCreditError('lease_unavailable');
    const holdInput = { accountId: lease.accountId, teamId: lease.teamId,
        resourceTier: resolveSandboxResourceTier(lease.resourceTier), now: input.now, env, maxSeconds };
    const payer = await readStandingComputePayerInTx(tx, holder, holdInput);
    const { seconds, ...hold } = kind === 'team' ? await planTeamProviderHoldInTx(tx, holdInput) : await planHoldInTx(tx, holdInput);
    // The computer already has its place. Check the provider's spend before renewing its time.
    if (entry && (entry.monthlySpendUsd !== undefined || payer.limits?.dailySpendUsd !== undefined || payer.limits?.monthlySpendUsd !== undefined)) {
        const { monthlyLimitedProviders, refusal } = await readHomeComputeSpendInTx(tx, [entry], input.now, payer);
        if (refusal) throw refusal;
        if (monthlyLimitedProviders.has(entry.id)) {
            throw computeSpendingLimitError(input.now, {
                period: 'month', providerId: entry.id, ...(kind === 'team' && lease.teamId ? { teamId: lease.teamId } : {}),
            });
        }
    }
    const expiresAt = new Date(baseAt + seconds * 1000);
    const changed = await tx.hostedSandboxLease.updateMany({ where: { id: lease.id, fenceToken: lease.fenceToken, status: 'running' }, data: {
        reservedCredits: { increment: hold.reservedCredits }, includedReservedCredits: { increment: hold.includedReservedCredits },
        purchasedHolds: [...purchasedHoldsSchema.parse(lease.purchasedHolds ?? []),
            ...hold.purchasedHolds.map(added => ({ ...added, after: lease.reservedCredits + added.after }))], expiresAt,
    } });
    if (changed.count !== 1) throw new SandboxCreditError('lease_unavailable');
    return { expiresAt };
}

/** Whether a computer that is on ends because the hours paying for it are used up. */
export async function areHostedSandboxHoursUsedUpInTx(tx: Tx, input: Readonly<{ managedMachineId: string; now: Date }>): Promise<boolean> {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (!lease || lease.status !== 'running') return false;
    const env = await readHomeEffectiveEnv({ tx });
    const holder = await readComputeLeaseEntryInTx(tx, lease, env);
    const owner = { accountId: lease.accountId, teamId: lease.teamId, now: input.now, env };
    if (holder.kind === 'team' && (!holder.entry || !await readSeatedComputeTeamInTx(tx, owner))) return false;
    try {
        const holdInput = { ...owner, resourceTier: resolveSandboxResourceTier(lease.resourceTier) };
        if (holder.kind === 'team') await planTeamProviderHoldInTx(tx, holdInput);
        else await planHoldInTx(tx, holdInput);
        return false;
    } catch (error) {
        if (error instanceof SandboxCreditError) return error.code === 'insufficient_credits';
        throw error;
    }
}

type ProviderUsage = { on: number; millicredits: number; unusedHoldMillicredits: number; dailyMillicredits?: number };
type UsageOptions = { includeUnusedHolds?: boolean; includeDailySpend?: boolean; suppliedByTeam?: boolean };
const erasedProviderSpendSchema = z.object({
    month: z.string().regex(/^\d{4}-\d{2}$/),
    millicredits: z.number().int().nonnegative(),
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    dailyMillicredits: z.number().int().nonnegative().optional(),
    settledMillicredits: z.number().int().nonnegative().optional(),
    settledSpend: z.object({ millicredits: z.number().int().nonnegative(), milliUsd: z.string().regex(/^\d+$/) }).optional(),
});
const erasedPayerSpendSchema = erasedProviderSpendSchema.pick({ month: true }).extend({
    settledSpendMilliUsd: z.string().regex(/^\d+$/),
});

function erasedProviderSpendKey(provider: string): string {
    return `home-compute-erased-spend:${provider}`;
}

function erasedPayerSpendKey(teamId: string | null): string {
    return teamId === null ? 'home-compute-erased-payer-spend:home' : 'home-compute-erased-payer-spend:team:' + teamId;
}

function readErasedPayerSpend(value: string) {
    return erasedPayerSpendSchema.parse(JSON.parse(value));
}

function monthOfProviderSpend(now: Date): string {
    return now.toISOString().slice(0, 7);
}

function dayOfProviderSpend(now: Date): string {
    return now.toISOString().slice(0, 10);
}

function emptyProviderUsage(includeDailySpend?: boolean): ProviderUsage {
    return { on: 0, millicredits: 0, unusedHoldMillicredits: 0, ...(includeDailySpend ? { dailyMillicredits: 0 } : {}) };
}

function readErasedProviderSpend(value: string) {
    return erasedProviderSpendSchema.parse(JSON.parse(value));
}

/** The spend measured in this UTC month. */
function measuredThisMonth(now: Date) {
    return { kind: { in: measuredSpendKinds }, createdAt: { gte: utcMonthStart(now), lt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)) } };
}

function measuredPayer(teamId: string | null): Prisma.SandboxCreditEntryWhereInput {
    return teamId === null ? { kind: measuredSpendKind } : { kind: measuredTeamProviderSpendKind, teamId };
}

function measuredWithAmount(now: Date): Prisma.SandboxCreditEntryWhereInput {
    return { ...measuredThisMonth(now), settledSpendMilliUsd: { not: null } };
}

/** What a computer that is on used so far, counted from `since` at the earliest. */
function runningUsage(lease: Readonly<{ startedAt: Date | null; resourceTier: string }>, since: Date, now: Date): number {
    return lease.startedAt ? sandboxCreditsForAwakeSeconds(Math.ceil(Math.max(0,
        now.getTime() - Math.max(since.getTime(), lease.startedAt.getTime())) / 1000), lease.resourceTier) : 0;
}

/** The full commitment of an open member hold counts, even the part that lies in the next month. */
function teamProviderCommitment(lease: Readonly<{ startedAt: Date | null; resourceTier: string; expiresAt: Date }>,
    since: Date, now: Date, used: number): number {
    if (lease.expiresAt <= now) return used;
    return lease.startedAt ? runningUsage(lease, since, lease.expiresAt)
        : sandboxCreditsForAwakeSeconds(Math.ceil((lease.expiresAt.getTime() - now.getTime()) / 1000), lease.resourceTier);
}

/** Monthly usage per member, split between the Team plan and the Team's own providers. */
export async function readTeamComputerUsageInTx(tx: Tx, teamId: string, now: Date, member?: { accountId: string }) {
    const since = utcMonthStart(now);
    const slots = member ? null : await readComputeProviderSlotsInTx(tx, { kind: 'team', teamId });
    const providerIds = new Set((slots ?? await tx.teamComputeProvider.findMany({
        where: { teamId }, select: { id: true },
    })).map(row => row.id));
    const rates = new Map(slots?.map(({ id, entry }) => [id, entry?.standardHourUsd] as const));
    const measured = await tx.sandboxCreditEntry.groupBy({
        by: member ? ['accountId', 'kind'] : ['accountId', 'kind', 'bucket'],
        where: { ...measuredThisMonth(now), teamId, ...(member ? { ...member, kind: measuredTeamProviderSpendKind } : {}) },
        _sum: { credits: true },
    });
    const active = await tx.hostedSandboxLease.findMany({
        where: { teamId, status: { in: [...activeStatuses] }, ...(member ? { ...member, provider: { in: [...providerIds] } } : {}) },
        select: { accountId: true, resourceTier: true, startedAt: true, provider: true, expiresAt: true },
    });
    const usage = new Map<string, { plan: number; teamProvider: number; teamProviderHeld: number; estimatedCostUsd: number | null }>();
    const add = (accountId: string, source: 'plan' | 'teamProvider' | 'teamProviderHeld', credits: number, provider?: string) => {
        if (credits <= 0) return;
        const row = usage.get(accountId) ?? { plan: 0, teamProvider: 0, teamProviderHeld: 0, estimatedCostUsd: 0 };
        row[source] += credits;
        if (!member && source === 'teamProvider' && row.estimatedCostUsd !== null) {
            const rate = provider === undefined ? undefined : rates.get(provider);
            // A partial estimate would understate the total.
            row.estimatedCostUsd = rate === undefined ? null
                : row.estimatedCostUsd + (credits / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR) * rate;
        }
        usage.set(accountId, row);
    };
    for (const entry of measured) {
        add(entry.accountId, entry.kind === measuredTeamProviderSpendKind ? 'teamProvider' : 'plan', entry._sum.credits ?? 0, entry.bucket);
    }
    for (const lease of active) {
        const used = runningUsage(lease, since, now);
        const suppliedByTeam = providerIds.has(lease.provider);
        add(lease.accountId, suppliedByTeam ? 'teamProvider' : 'plan', used, lease.provider);
        if (member && suppliedByTeam) add(lease.accountId, 'teamProviderHeld', teamProviderCommitment(lease, since, now, used) - used);
    }
    return usage;
}

type LeaseUsageRow = Pick<LoadedHostedSandboxLeaseForSettlement, 'id' | 'status' | 'startedAt' | 'resourceTier'>;

/** Measured intervals and current running time for the leases on this page. */
export async function readTeamProviderMachineUsageInTx(tx: Tx, teamId: string, leases: readonly LeaseUsageRow[], now: Date) {
    const usage = new Map(leases.map(lease => [lease.id,
        lease.status === 'running' ? runningUsage(lease, utcMonthStart(now), now) : 0]));
    for (const chunk of portableQueryChunks({ values: leases, bindingsPerValue: 1, fixedBindings: 6 })) {
        const entries = await tx.sandboxCreditEntry.findMany({ where: {
            ...measuredThisMonth(now), teamId, kind: measuredTeamProviderSpendKind,
            OR: chunk.map(lease => ({ key: { startsWith: providerSpendKeyPrefix(lease.id) } })),
        }, select: { key: true, credits: true } });
        for (const { key, credits } of entries) {
            const id = key.split(':')[2]!;
            usage.set(id, (usage.get(id) ?? 0) + credits);
        }
    }
    return usage;
}

type TeamProviderMemberUsage = Readonly<{
    accountId: string;
    teamByProvider: ReadonlyMap<string, string>;
    committedByTeam: Map<string, number>;
}>;

async function readMeasuredProviderUsageInTx(tx: Tx, now: Date,
    scope: ({ accountId: string; retainedManagedIds?: ReadonlySet<string> } | { providers: readonly string[]; payer?: { teamId: string | null } }) & UsageOptions,
    member?: TeamProviderMemberUsage) {
    const dayStart = scope.includeDailySpend ? utcDayStart(now) : undefined;
    const dayEnd = dayStart && nextUtcDay(dayStart);
    const account = 'accountId' in scope ? { accountId: scope.accountId } : {};
    const providerIds = 'providers' in scope ? { in: [...scope.providers] } : undefined;
    const payer = 'providers' in scope ? scope.payer : undefined;
    // Settled spend is bucketed at UTC midnight. Without a daily limit, only the month is grouped.
    const measured = await tx.sandboxCreditEntry.groupBy({ by: dayStart ? ['bucket', 'createdAt'] : ['bucket'],
        where: { ...account, ...measuredThisMonth(now), ...(payer && measuredPayer(payer.teamId)), bucket: providerIds },
        _sum: { credits: true } });
    const includeUnusedHolds = scope.includeUnusedHolds === true;
    const retainedManagedIds = 'retainedManagedIds' in scope ? scope.retainedManagedIds : undefined;
    const active = await tx.hostedSandboxLease.findMany({ where: { ...account, provider: providerIds, teamId: payer?.teamId ?? undefined,
        status: { in: [...activeStatuses] } },
        select: { provider: true, resourceTier: true, startedAt: true, reservedCredits: includeUnusedHolds,
            managedMachineId: Boolean(retainedManagedIds?.size),
            expiresAt: includeUnusedHolds && scope.suppliedByTeam === true,
            accountId: member !== undefined, teamId: member !== undefined } });
    const usage = new Map<string, ProviderUsage>();
    for (const entry of measured) {
        const own = usage.get(entry.bucket) ?? emptyProviderUsage(scope.includeDailySpend);
        const credits = entry._sum.credits ?? 0;
        own.millicredits += credits;
        if (dayStart && dayEnd && entry.createdAt >= dayStart && entry.createdAt < dayEnd) {
            own.dailyMillicredits = (own.dailyMillicredits ?? 0) + credits;
        }
        usage.set(entry.bucket, own);
    }
    const since = utcMonthStart(now);
    for (const lease of active) {
        if (retainedManagedIds?.size && retainedManagedIds.has(lease.managedMachineId)) continue;
        const own = usage.get(lease.provider) ?? emptyProviderUsage(scope.includeDailySpend);
        const used = runningUsage(lease, since, now);
        own.on += 1;
        own.millicredits += used;
        if (member && lease.accountId === member.accountId && lease.teamId !== null && member.teamByProvider.get(lease.provider) === lease.teamId) {
            const committed = teamProviderCommitment(lease, since, now, used);
            member.committedByTeam.set(lease.teamId, (member.committedByTeam.get(lease.teamId) ?? 0) + committed);
        }
        if (dayStart) own.dailyMillicredits = (own.dailyMillicredits ?? 0) + runningUsage(lease, dayStart, now);
        if (includeUnusedHolds) {
            own.unusedHoldMillicredits += scope.suppliedByTeam
                ? sandboxCreditsForAwakeSeconds(Math.max(0, Math.floor((lease.expiresAt.getTime() - now.getTime()) / 1000)), lease.resourceTier)
                : lease.reservedCredits - usedOfHold(lease, now);
        }
        usage.set(lease.provider, own);
    }
    return usage;
}

/** Use of each provider entry: computers that are on or starting, and standard hours of this UTC month in millicredits. */
export async function readHomeProviderUsageInTx(tx: Tx, providers: readonly string[], now: Date, options?: UsageOptions) {
    return (await readProviderUsageAndCarryForwardInTx(tx, providers, now, options)).usage;
}

async function readProviderUsageAndCarryForwardInTx(tx: Tx, providers: readonly string[], now: Date,
    options?: UsageOptions & { payer?: { teamId: string | null } }, member?: TeamProviderMemberUsage) {
    const usage = await readMeasuredProviderUsageInTx(tx, now, { providers, ...options }, member);
    const keys = providers.map(erasedProviderSpendKey);
    const payerKey = options?.payer && erasedPayerSpendKey(options.payer.teamId);
    if (payerKey) keys.push(payerKey);
    const erased = await tx.simpleCache.findMany({
        where: { key: { in: keys } },
        select: { key: true, value: true },
    });
    const erasedByKey = new Map(erased.map(({ key, value }) => [key, value]));
    const month = monthOfProviderSpend(now);
    const day = options?.includeDailySpend ? dayOfProviderSpend(now) : undefined;
    const erasedProviders = new Map<string, z.infer<typeof erasedProviderSpendSchema>>();
    for (const provider of new Set(providers)) {
        const own = usage.get(provider) ?? emptyProviderUsage(options?.includeDailySpend);
        const value = erasedByKey.get(erasedProviderSpendKey(provider));
        const previous = value === undefined ? undefined : readErasedProviderSpend(value);
        if (previous?.month === month) {
            own.millicredits += previous.millicredits;
            erasedProviders.set(provider, previous);
        }
        if (day !== undefined && previous?.day === day) {
            own.dailyMillicredits = (own.dailyMillicredits ?? 0) + (previous.dailyMillicredits ?? 0);
        }
        usage.set(provider, own);
    }
    const value = payerKey ? erasedByKey.get(payerKey) : undefined;
    const erasedPayerSpend = value === undefined ? undefined : readErasedPayerSpend(value);
    return { usage, erasedProviders,
        erasedSpendMilliUsd: erasedPayerSpend?.month === month ? BigInt(erasedPayerSpend.settledSpendMilliUsd) : 0n };
}

type SettledProviderSpend = { millicredits: number; milliUsd: bigint };

async function readSettledProviderSpendInTx(tx: Tx, now: Date, scope: Prisma.SandboxCreditEntryWhereInput) {
    const rows = await tx.sandboxCreditEntry.groupBy({
        by: ['bucket'], where: { ...measuredWithAmount(now), ...scope },
        _sum: { credits: true, settledSpendMilliUsd: true },
    });
    return new Map(rows.map(row => [row.bucket, { millicredits: row._sum.credits ?? 0, milliUsd: row._sum.settledSpendMilliUsd ?? 0n }]));
}

function providerMonthlyLimits(entries: readonly HomeComputeProviderV1[]) {
    return entries.flatMap(({ id, standardHourUsd: rate, monthlySpendUsd: limit }) =>
        rate === undefined || limit === undefined ? [] : [{ id, rate, limit }]);
}

function monthlySpendMilliUsd(rate: number, millicredits: number, settled: SettledProviderSpend): Prisma.Decimal {
    return new prismaRuntime.Decimal(settled.milliUsd.toString())
        .plus(new prismaRuntime.Decimal(rate).times(millicredits - settled.millicredits));
}

function reachesSpendLimit(amount: number | undefined, total: Prisma.Decimal): boolean {
    return amount !== undefined && total.gte(new prismaRuntime.Decimal(amount).times(SANDBOX_MILLICREDITS_PER_STANDARD_HOUR));
}

function readMonthlyLimitedProviders(
    limits: ReturnType<typeof providerMonthlyLimits>,
    { usage, erasedProviders }: Pick<Awaited<ReturnType<typeof readProviderUsageAndCarryForwardInTx>>, 'usage' | 'erasedProviders'>,
    settled: ReadonlyMap<string, SettledProviderSpend>,
): ReadonlySet<string> {
    const limited = new Set<string>();
    for (const { id, rate, limit } of limits) {
        if (rate === 0) {
            if (limit === 0) limited.add(id);
            continue;
        }
        const own = usage.get(id)!;
        const live = settled.get(id);
        const erased = erasedProviders.get(id)?.settledSpend;
        // Older erasures retain hours but have no recoverable provider-specific price.
        const total = monthlySpendMilliUsd(rate, own.millicredits + own.unusedHoldMillicredits, {
            millicredits: (live?.millicredits ?? 0) + (erased?.millicredits ?? 0),
            milliUsd: (live?.milliUsd ?? 0n) + BigInt(erased?.milliUsd ?? 0),
        });
        if (reachesSpendLimit(limit, total)) limited.add(id);
    }
    return limited;
}

/** Read provider usage and the requester's capped Team time in one active-lease walk. */
export async function readTeamProviderOfferUsageInTx(tx: Tx, accountId: string, now: Date, activeProviders: readonly HomeComputeProviderV1[],
    teams: readonly Readonly<{ id: string; managedDefaults: unknown; providerIds: readonly string[] }>[]) {
    const limits = new Map<string, number | null>();
    const teamByProvider = new Map<string, string>();
    for (const { id, managedDefaults, providerIds } of teams) {
        const limit = readTeamComputeHoursForMember(managedDefaults, accountId);
        limits.set(id, limit);
        if (limit !== null) for (const provider of providerIds) teamByProvider.set(provider, id);
    }
    const committedByTeam = new Map<string, number>();
    if (teamByProvider.size > 0) {
        const settled = await tx.sandboxCreditEntry.groupBy({
            by: ['teamId'], where: { ...measuredThisMonth(now), accountId, kind: measuredTeamProviderSpendKind,
                teamId: { in: [...new Set(teamByProvider.values())] } },
            _sum: { credits: true },
        });
        for (const row of settled) committedByTeam.set(row.teamId!, Math.max(0, row._sum.credits ?? 0));
    }
    const providers = [...new Set([...activeProviders.map(entry => entry.id), ...teamByProvider.keys()])];
    const snapshot = providers.length ? await readProviderUsageAndCarryForwardInTx(tx, providers, now, { includeUnusedHolds: true, suppliedByTeam: true },
        teamByProvider.size ? { accountId, teamByProvider, committedByTeam } : undefined)
        : { usage: new Map<string, ProviderUsage>(), erasedProviders: new Map<string, z.infer<typeof erasedProviderSpendSchema>>() };
    const limitsToCheck = providerMonthlyLimits(activeProviders);
    const pricedIds = limitsToCheck.filter(({ rate }) => rate > 0).map(({ id }) => id);
    const settled = pricedIds.length ? await readSettledProviderSpendInTx(tx, now, { bucket: { in: pricedIds } }) : new Map<string, SettledProviderSpend>();
    const monthlyLimitedProviders = readMonthlyLimitedProviders(limitsToCheck, snapshot, settled);
    const memberHours = new Map<string, TeamProviderMemberHours>([...limits].map(([id, limit]) => [id, { limit, committed: committedByTeam.get(id) ?? 0 }]));
    return { usage: snapshot.usage, monthlyLimitedProviders, memberHours };
}

/** Reads provider usage, installation limits and the payer’s UTC spending windows from one snapshot. */
export async function readHomeComputeSpendInTx(tx: Tx, providers: readonly HomeComputeProviderV1[], now: Date, options: {
    entries: readonly HomeComputeProviderV1[]; limits?: ComputePayerSpendLimitsV1; includeUnusedHolds?: boolean; teamId?: string;
}) {
    const { dailySpendUsd, monthlySpendUsd } = options.limits ?? {};
    const priced = dailySpendUsd === undefined && monthlySpendUsd === undefined ? [] : options.entries.flatMap(entry =>
        entry.standardHourUsd === undefined ? [] : [{ id: entry.id, rate: entry.standardHourUsd }]);
    const providerLimits = providerMonthlyLimits(providers);
    const pricedProviderIds = providerLimits.filter(({ rate }) => rate > 0).map(({ id }) => id);
    const teamId = options.teamId ?? null;
    const snapshot = await readProviderUsageAndCarryForwardInTx(
        tx, [...new Set([...providers.map(entry => entry.id), ...priced.map(entry => entry.id)])], now, {
            includeUnusedHolds: options.includeUnusedHolds, suppliedByTeam: teamId !== null,
            includeDailySpend: dailySpendUsd !== undefined && priced.length > 0,
            payer: monthlySpendUsd === undefined ? undefined : { teamId },
        },
    );
    // A payer's monthly cap includes settlement on removed providers.
    const settledScope = monthlySpendUsd !== undefined ? measuredPayer(teamId)
        : pricedProviderIds.length > 0 ? { ...measuredPayer(teamId), bucket: { in: pricedProviderIds } } : undefined;
    const settled = settledScope ? await readSettledProviderSpendInTx(tx, now, settledScope) : new Map<string, SettledProviderSpend>();
    const { usage, erasedProviders, erasedSpendMilliUsd } = snapshot;
    // The payer also retains the money from legacy erasures without a provider breakdown.
    let settledPayerMilliUsd = erasedSpendMilliUsd;
    for (const row of settled.values()) settledPayerMilliUsd += row.milliUsd;
    let month = new prismaRuntime.Decimal(settledPayerMilliUsd.toString());
    let day = new prismaRuntime.Decimal(0);
    for (const { id, rate } of priced) {
        const own = usage.get(id)!;
        const held = options.includeUnusedHolds ? own.unusedHoldMillicredits : 0;
        if (dailySpendUsd !== undefined) day = day.plus(new prismaRuntime.Decimal(rate).times((own.dailyMillicredits ?? 0) + held));
        if (monthlySpendUsd !== undefined) {
            month = month.plus(monthlySpendMilliUsd(rate, own.millicredits + held, {
                millicredits: (settled.get(id)?.millicredits ?? 0) + (erasedProviders.get(id)?.settledMillicredits ?? 0),
                milliUsd: 0n, // Already included in the payer's settled total.
            }));
        }
    }
    const period = reachesSpendLimit(dailySpendUsd, day) ? 'day' : reachesSpendLimit(monthlySpendUsd, month) ? 'month' : undefined;
    return { usage, monthlyLimitedProviders: readMonthlyLimitedProviders(providerLimits, snapshot, settled),
        refusal: period === undefined ? undefined : computeSpendingLimitError(now, {
            period, ...(options.teamId ? { teamId: options.teamId } : {}),
        }) };
}

/** Preserve spend from the entries and leases this erasure pass removes. */
export async function anonymizeAccountProviderSpendInTx(
    tx: Tx, accountId: string, now: Date, retainedManagedIds?: ReadonlySet<string>,
): Promise<void> {
    const usage = await readMeasuredProviderUsageInTx(tx, now, { accountId, retainedManagedIds, includeDailySpend: true });
    const settled = await tx.sandboxCreditEntry.groupBy({
        by: ['kind', 'teamId', 'bucket'], where: { ...measuredWithAmount(now), accountId },
        _sum: { credits: true, settledSpendMilliUsd: true },
    });
    const settledByProvider = new Map<string, SettledProviderSpend>();
    const settledSpendByPayer = new Map<string, bigint>();
    for (const row of settled) {
        const key = erasedPayerSpendKey(row.kind === measuredTeamProviderSpendKind ? row.teamId : null);
        const provider = settledByProvider.get(row.bucket);
        const milliUsd = row._sum.settledSpendMilliUsd ?? 0n;
        settledByProvider.set(row.bucket, { millicredits: (provider?.millicredits ?? 0) + (row._sum.credits ?? 0),
            milliUsd: (provider?.milliUsd ?? 0n) + milliUsd });
        settledSpendByPayer.set(key, (settledSpendByPayer.get(key) ?? 0n) + milliUsd);
    }
    const month = monthOfProviderSpend(now);
    const day = dayOfProviderSpend(now);
    for (const provider of [...usage.keys()].sort()) {
        const { millicredits, dailyMillicredits = 0 } = usage.get(provider)!;
        if (millicredits === 0) continue;

        const key = erasedProviderSpendKey(provider);
        const value = await readFromSimpleCache(key, tx);
        const previous = value === null ? null : readErasedProviderSpend(value);
        // An erasure that began before midnight cannot overwrite the next month's total.
        if (previous && previous.month > month) continue;
        const latestDay = previous?.day && previous.day > day
            ? { day: previous.day, dailyMillicredits: previous.dailyMillicredits }
            : { day, dailyMillicredits: dailyMillicredits + (previous?.day === day ? previous.dailyMillicredits ?? 0 : 0) };
        const sameMonth = previous?.month === month;
        const settled = settledByProvider.get(provider);
        const previousSpend = sameMonth ? previous.settledSpend : undefined;
        const next = { month, millicredits: millicredits + (sameMonth ? previous.millicredits : 0), ...latestDay,
            settledMillicredits: (settled?.millicredits ?? 0) + (sameMonth ? previous.settledMillicredits ?? 0 : 0),
            ...(settled || previousSpend ? { settledSpend: {
                millicredits: (settled?.millicredits ?? 0) + (previousSpend?.millicredits ?? 0),
                milliUsd: ((settled?.milliUsd ?? 0n) + BigInt(previousSpend?.milliUsd ?? 0)).toString(),
            } } : {}),
        };
        await writeErasedSpendInTx(tx, key, value, next);
    }
    for (const key of [...settledSpendByPayer.keys()].sort()) {
        const amount = settledSpendByPayer.get(key)!;
        if (amount === 0n) continue;
        const value = await readFromSimpleCache(key, tx);
        const previous = value === null ? null : readErasedPayerSpend(value);
        if (previous && previous.month > month) continue;
        const retained = previous?.month === month ? BigInt(previous.settledSpendMilliUsd) : 0n;
        await writeErasedSpendInTx(tx, key, value, { month, settledSpendMilliUsd: (amount + retained).toString() });
    }
}

async function writeErasedSpendInTx(tx: Tx, key: string, value: string | null, next: object): Promise<void> {
    try {
        if (await compareAndSetSimpleCacheInTx(tx, key, value, JSON.stringify(next))) return;
    } catch (error) {
        // A concurrent first insert can abort the database transaction.
        if (value !== null || !isPrismaErrorCode(error, 'P2002')) throw error;
    }
    throw new TransactionReplayRequiredError('home-provider-erased-spend-changed');
}

const providerSpendKeyPrefix = (leaseId: string) => `sandbox:provider-spend:${leaseId}:`;
function providerSpendKey(leaseId: string, fenceToken: string, day: Date): string {
    return `${providerSpendKeyPrefix(leaseId)}${fenceToken}:${dayOfProviderSpend(day)}`;
}

export async function beginHostedSandboxLeaseInTx(tx: Tx, input: Readonly<{
    leaseId: string;
    fenceToken: string;
    providerResourceId: string;
    resource: Prisma.InputJsonValue;
    startedAt: Date;
}>) {
    const changed = await tx.hostedSandboxLease.updateMany({ where: {
        id: input.leaseId, fenceToken: input.fenceToken, status: 'reserved', expiresAt: { gt: input.startedAt },
    }, data: { status: 'running', providerResourceId: input.providerResourceId,
        resource: input.resource, startedAt: input.startedAt } });
    if (changed.count !== 1) throw new SandboxCreditError('lease_unavailable');
    return await tx.hostedSandboxLease.findUniqueOrThrow({ where: { id: input.leaseId } });
}

/** Gives back the hours held for a computer nobody got. It stays an active one until its provider has deleted it. */
export async function releaseHostedSandboxHold(managedMachineId: string): Promise<void> {
    await db.hostedSandboxLease.updateMany({ where: { managedMachineId, status: 'reserved', reservedCredits: { gt: 0 } },
        data: { reservedCredits: 0, includedReservedCredits: 0, purchasedHolds: [] } });
}

/** Record an acquired resource before bootstrap, so failed-start cleanup can find it. */
export async function recordHostedSandboxResourceInTx(tx: Tx, input: Readonly<{
    leaseId: string;
    fenceToken: string;
    providerResourceId: string;
    resource: Prisma.InputJsonValue;
}>) {
    const changed = await tx.hostedSandboxLease.updateMany({ where: {
        id: input.leaseId, fenceToken: input.fenceToken, status: 'reserved', providerResourceId: null,
    }, data: { providerResourceId: input.providerResourceId, resource: input.resource } });
    if (changed.count !== 1) throw new SandboxCreditError('lease_unavailable');
}

/** A direct provider's binding is retained with the reservation before any guest handoff. */
export async function recordHomeComputerResourceInTx(tx: Tx, managedMachineId: string, resource: JsonObject): Promise<void> {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId } });
    if (!lease) throw new SandboxCreditError('lease_unavailable');
    const providerResourceId = extractHostedSandboxProviderResourceId(resource, managedMachineId);
    if (lease.providerResourceId !== null) {
        if (lease.providerResourceId === providerResourceId && sameStrictJsonValue(lease.resource, resource)) return;
        throw new SandboxCreditError('lease_unavailable');
    }
    await recordHostedSandboxResourceInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, providerResourceId, resource });
}

export type LoadedHostedSandboxLeaseForSettlement = Readonly<{
    id: string;
    accountId: string;
    teamId: string | null;
    provider: string;
    resourceTier: string;
    reservedCredits: number;
    includedReservedCredits: number;
    purchasedHolds: unknown;
    settledCredits: number;
    fenceToken: string;
    status: string;
    createdAt: Date;
    startedAt: Date | null;
    hibernatedAt: Date | null;
    providerResourceId: string | null;
    resource: unknown;
}>;

type SandboxCreditEntryInsert = {
    key: string;
    accountId: string;
    teamId: string | null;
    kind: string;
    bucket: string;
    credits: number;
    createdAt: Date;
    settledSpendMilliUsd?: bigint;
};

/** Settle an already-loaded lease inside the same transaction without redundant re-reads. */
export async function settleLoadedHostedSandboxLeaseInTx(
    tx: Tx,
    lease: LoadedHostedSandboxLeaseForSettlement,
    input: Readonly<{
        fenceToken: string;
        endedAt: Date;
        status: 'settled' | 'hibernated' | 'failed';
        /** A confirmed absence ends a failed Wake without charging the reservation. */
        confirmedAbsent?: true;
        /** The computer never became usable: the operator pays for that time. */
        unusable?: boolean;
    }>,
    options?: Readonly<{
        skipReadback?: boolean;
        pendingEntries?: SandboxCreditEntryInsert[];
    }>,
) {
    if (lease.fenceToken !== input.fenceToken || !activeStatuses.includes(lease.status as typeof activeStatuses[number]))
        throw new SandboxCreditError('lease_unavailable');
    if (input.status === 'failed' && lease.status !== 'reserved') throw new SandboxCreditError('lease_unavailable');
    // An unanswered Broker Start can have ordered a computer even when the Home canceled the row.
    // Keep the reservation visible to the Broker sweep until it confirms absence or records a stopped resource.
    if (lease.status === 'reserved' && lease.providerResourceId === null && !input.confirmedAbsent
        && readBrokerRentalLeaseResource(lease.resource)?.start) {
        return options?.skipReadback ? undefined : await tx.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
    }
    // A failed Wake releases the hold. Confirmed absence also ends retained storage.
    if (input.status === 'failed' && lease.hibernatedAt !== null) {
        const reverted = await tx.hostedSandboxLease.updateMany({
            where: { id: lease.id, fenceToken: input.fenceToken, status: 'reserved' },
            data: input.confirmedAbsent ? { status: 'settled', endedAt: input.endedAt }
                : { status: 'hibernated', endedAt: lease.hibernatedAt },
        });
        if (reverted.count !== 1) throw new SandboxCreditError('lease_unavailable');
        return options?.skipReadback ? undefined : await tx.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
    }
    const seconds = lease.startedAt ? Math.ceil(Math.max(0, input.endedAt.getTime() - lease.startedAt.getTime()) / 1000) : 0;
    // A provider resource that never reached a usable sandbox is an operator loss.
    const sessionCredits = input.status === 'failed' || input.unusable ? 0
        : sandboxCreditsForAwakeSeconds(seconds, lease.resourceTier);
    // The operator owns time beyond the authorized hold. Keep it in measured usage
    // without borrowing credits reserved for another lease or purchased later.
    const debit = Math.min(sessionCredits, lease.reservedCredits);
    const changed = await tx.hostedSandboxLease.updateMany({ where: {
        id: lease.id, fenceToken: input.fenceToken, status: lease.status,
    }, data: { status: input.status, endedAt: input.endedAt, settledCredits: lease.settledCredits + sessionCredits,
        ...(input.status === 'hibernated' ? { hibernatedAt: input.endedAt } : {}) } });
    if (changed.count !== 1) throw new SandboxCreditError('lease_unavailable');
    const entries: SandboxCreditEntryInsert[] = [];
    const spendStart = lease.startedAt ?? (lease.providerResourceId ? lease.createdAt : null);
    if (spendStart) {
        const holder = await readComputeLeaseEntryInTx(tx, lease, () => readHomeEffectiveEnv({ tx }));
        const kind = holder.kind === 'team' ? measuredTeamProviderSpendKind : measuredSpendKind;
        const rate = holder.entry?.standardHourUsd;
        for (let day = utcDayStart(spendStart); day < input.endedAt; day = nextUtcDay(day)) {
            const overlap = Math.min(input.endedAt.getTime(), nextUtcDay(day).getTime())
                - Math.max(spendStart.getTime(), day.getTime());
            const credits = sandboxCreditsForAwakeSeconds(Math.ceil(overlap / 1000), lease.resourceTier);
            // Use the ledger's dollar-millicredit unit and round up as for measured credits. Without a price the amount stays unknown.
            const settledSpendMilliUsd = rate === undefined ? undefined : BigInt(new prismaRuntime.Decimal(rate).times(credits).ceil().toFixed(0));
            entries.push({ key: providerSpendKey(lease.id, lease.fenceToken, day), accountId: lease.accountId, teamId: lease.teamId,
                kind, bucket: lease.provider, credits, createdAt: day, settledSpendMilliUsd });
        }
    }
    // Breaker accounting for these intervals comes from measured spend. The customer debit is capped independently.
    const keyBase = `sandbox:customer-debit:${lease.id}:${lease.fenceToken}`;
    // Each UTC month counts what was used in it, and each part comes from the hours held for it.
    for (let until = debit, month = utcMonthStart(input.endedAt); until > 0; month = utcMonthStart(new Date(month.getTime() - 1))) {
        const isFirst = month <= (lease.startedAt ?? lease.createdAt);
        const usedBefore = isFirst ? 0 : Math.min(until, usedOfHold(lease, month));
        const credits = includedOfHold(lease, usedBefore, until);
        if (credits > 0) entries.push({ key: isFirst ? `${keyBase}:included` : `${keyBase}:included:${month.toISOString().slice(0, 7)}`,
            accountId: lease.accountId, teamId: lease.teamId, kind: 'adjustment', bucket: 'included', credits: -credits,
            createdAt: isFirst ? lease.startedAt ?? lease.createdAt : month });
        until = usedBefore;
    }
    for (const [index, { credits, createdAt }] of datePurchasedCredits(lease, 0, debit).entries()) {
        entries.push({ key: index === 0 ? `${keyBase}:purchased` : `${keyBase}:purchased:${index}`, accountId: lease.accountId,
            teamId: lease.teamId, kind: 'adjustment', bucket: 'purchased', credits: -credits, createdAt });
    }
    if (entries.length > 0) {
        if (options?.pendingEntries) {
            options.pendingEntries.push(...entries);
        } else {
            await tx.sandboxCreditEntry.createMany({ data: entries });
        }
    }
    return options?.skipReadback ? undefined : await tx.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
}

export async function settleHostedSandboxLeaseInTx(tx: Tx, input: Readonly<{
    leaseId: string;
    fenceToken: string;
    endedAt: Date;
    status: 'settled' | 'hibernated' | 'failed';
}>) {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { id: input.leaseId } });
    if (!lease) throw new SandboxCreditError('lease_unavailable');
    return (await settleLoadedHostedSandboxLeaseInTx(tx, lease, input))!;
}

export type HostedSandboxLeasePruneCursor = Readonly<{
    expiresAt: Date;
    id: string;
}>;

export type PruneExpiredTerminalHostedSandboxLeasesResult = Readonly<{
    deleted: number;
    examined: number;
    hasMore: boolean;
    nextCursor?: HostedSandboxLeasePruneCursor;
}>;

export const managedMachineExpectingProviderResource = {
    archivedAt: null, allocation: { not: 'confirmed-absent' },
} satisfies Prisma.ManagedMachineWhereInput;

/**
 * Sweeps terminal (`settled` / `failed`) operational `HostedSandboxLease` rows
 * whose lease expiry and UTC daily-spend accounting day have both passed and
 * whose `ManagedMachine` is absent, archived, or `confirmed-absent`. Active
 * (`reserved` / `running`), `hibernated`, same-UTC-day, and live-machine leases
 * are always preserved.
 *
 * Accepts an optional keyset cursor (`after`) ordered by `(expiresAt ASC, id ASC)`
 * so older leases owned by live `ManagedMachine`s never starve pruning of newer
 * eligible leases within a sweep or across budget-limited sweeps.
 */
export async function pruneExpiredTerminalHostedSandboxLeases(params: Readonly<{
    batchSize: number;
    now: Date;
    after?: HostedSandboxLeasePruneCursor;
}>): Promise<PruneExpiredTerminalHostedSandboxLeasesResult> {
    const limit = Math.max(1, Math.floor(params.batchSize));
    const cutoff = utcDayStart(params.now);
    const after = params.after;
    const andClauses: Prisma.HostedSandboxLeaseWhereInput[] = [
        { OR: [{ endedAt: null }, { endedAt: { lte: cutoff } }] },
    ];
    if (after) {
        andClauses.push({
            OR: [
                { expiresAt: { gt: after.expiresAt } },
                { expiresAt: after.expiresAt, id: { gt: after.id } },
            ],
        });
    }
    const candidates = await db.hostedSandboxLease.findMany({
        where: {
            status: { in: ['settled', 'failed'] },
            expiresAt: after ? { gte: after.expiresAt, lte: cutoff } : { lte: cutoff },
            createdAt: { lt: cutoff },
            AND: andClauses,
        },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        select: { id: true, expiresAt: true, managedMachineId: true },
        take: limit,
    });
    if (candidates.length === 0) return { deleted: 0, examined: 0, hasMore: false };

    const lastCandidate = candidates[candidates.length - 1]!;
    const nextCursor: HostedSandboxLeasePruneCursor = {
        expiresAt: lastCandidate.expiresAt,
        id: lastCandidate.id,
    };
    const hasMore = candidates.length >= limit;

    const distinctMachineIds = [...new Set(candidates.map(row => row.managedMachineId))];
    const liveMachineIds = new Set<string>();
    for (const chunk of portableQueryChunks({ values: distinctMachineIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const machines = await db.managedMachine.findMany({
            where: {
                id: { in: [...chunk] },
                ...managedMachineExpectingProviderResource,
            },
            select: { id: true },
        });
        for (const machine of machines) liveMachineIds.add(machine.id);
    }

    const eligibleIds = candidates
        .filter(row => !liveMachineIds.has(row.managedMachineId))
        .map(row => row.id);
    if (eligibleIds.length === 0) {
        return { deleted: 0, examined: candidates.length, hasMore, nextCursor };
    }

    let deleted = 0;
    for (const chunk of portableQueryChunks({ values: eligibleIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        const result = await db.hostedSandboxLease.deleteMany({
            where: {
                id: { in: [...chunk] },
                status: { in: ['settled', 'failed'] },
                expiresAt: { lte: cutoff },
            },
        });
        deleted += result.count;
    }
    return { deleted, examined: candidates.length, hasMore, nextCursor };
}
