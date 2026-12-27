import type { HomeComputeProviderV1, HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { invalidateManagedMachineInTx, ManagedMachineError, readStoredOpaquePresetLaunch, storeOpaquePresetLaunch,
    type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { hostedMachineProvisionerTargets, readHostedMachineProvisionerSizes,
    readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import type { Tx } from '@/storage/inTx';
import { readHomeComputeDailySpendUsd, readHomeComputeProviderKeys, readHomeComputeProviders } from './homeComputeSettings';
import { createHostedSandboxReservationInTx, planHostedSandboxStartInTx, readHomeComputeSpendInTx, reserveHostedSandboxLeaseInTx, resolveSandboxResourceTier, SandboxCreditError, settleHostedSandboxLeaseInTx,
    withinHomeProviderMonthlySpend } from './sandboxLedger';

type Launch = NonNullable<ManagedMachinePresetContentV1['launch']>;
/** What a computer is made from, without the name its owner gave it. */
export type HomeComputerLaunch = Omit<Launch, 'name' | 'choices'> & Readonly<{
    choices: NonNullable<NonNullable<ReturnType<typeof readHostedMachineProvisionerSizes>>[HomeComputeSizeV1]>;
}>;
/** An entry a new computer can be made with: it has a key, and its plugin is loaded. */
type LoadedProvider = Readonly<{ entry: HomeComputeProviderV1; schemaVersion: number }>;
export type HomeCompute = Readonly<{ entries: readonly HomeComputeProviderV1[]; providers: readonly LoadedProvider[]; dailySpendUsd?: number }>;

/** Read before the transaction that chooses: loading a provider plugin must not hold one open. */
export async function loadHomeCompute(settings?: NodeJS.ProcessEnv): Promise<HomeCompute> {
    const env = settings ?? await readHomeEffectiveEnv();
    const keys = readHomeComputeProviderKeys(env);
    const entries = readHomeComputeProviders(env);
    const providers: LoadedProvider[] = [];
    for (const entry of entries) {
        if (entry.state !== 'active' || !Object.hasOwn(keys, entry.id)) continue;
        const key = readHostedMachineProvisionerTargetKey(entry.provider.pluginId, entry.provider.localId);
        if (!key) continue;
        const { PLUGIN } = await hostedMachineProvisionerTargets[key].load();
        const provisioner = PLUGIN.manifest.contributes.machineProvisioners?.find(item => item.id === entry.provider.localId);
        if (provisioner?.schemaVersion !== undefined) providers.push({ entry, schemaVersion: provisioner.schemaVersion });
    }
    return { entries, providers, dailySpendUsd: readHomeComputeDailySpendUsd(env) };
}

/** What an entry makes a computer of this size from; null when its provider doesn't offer the size. */
export function readHomeComputerLaunch({ entry, schemaVersion }: LoadedProvider, size: HomeComputeSizeV1): HomeComputerLaunch | null {
    const choices = readHostedMachineProvisionerSizes(entry.provider.pluginId, entry.provider.localId)?.[size];
    return choices ? { provider: { ...entry.provider }, schemaVersion, choices } : null;
}

function withinComputerCount(entry: HomeComputeProviderV1, usage: Readonly<{ on: number }>): boolean {
    return entry.machinesAtOnce === undefined || usage.on < entry.machinesAtOnce;
}

function withinMonthlySpend(entry: HomeComputeProviderV1, usage: Readonly<{ millicredits: number; unusedHoldMillicredits: number }>): boolean {
    return withinHomeProviderMonthlySpend(entry, usage.millicredits + usage.unusedHoldMillicredits);
}

type HomeComputerProvider = Readonly<{ id: string; launch: HomeComputerLaunch }>;

/**
 * The one decision which provider makes a computer the Home pays for: the first in the operator's order that takes
 * new ones, offers the size and is within its limits. After a refusal, only those behind the one that refused.
 */
async function selectHomeComputeProviderInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    size: HomeComputeSizeV1; now: Date; after?: string;
}>): Promise<
    | { kind: 'ready'; provider: HomeComputerProvider }
    | { kind: 'refused'; error: ManagedMachineError | SandboxCreditError }
    | { kind: 'count_reached'; error: SandboxCreditError }
> {
    const { entries, providers } = home;
    if (providers.length === 0) return { kind: 'refused', error: new ManagedMachineError('acquisition_disabled') };
    let behind = providers;
    if (input.after !== undefined) {
        const order = entries.map(entry => entry.id);
        const refusedAt = order.indexOf(input.after);
        if (refusedAt === -1) return { kind: 'refused', error: new ManagedMachineError('provider_unavailable') };
        const remaining = new Set(order.slice(refusedAt + 1));
        behind = providers.filter(({ entry }) => remaining.has(entry.id));
    }
    const offers = behind.flatMap(provider => {
        const launch = readHomeComputerLaunch(provider, input.size);
        return launch ? [{ ...provider, launch }] : [];
    });
    if (offers.length === 0) return { kind: 'refused', error: new ManagedMachineError('provider_unavailable') };
    const { usage, withinDailySpend } = await readHomeComputeSpendInTx(tx, offers.map(({ entry }) => entry.id), input.now, {
        entries,
        // Moving an existing hold after a definite refusal reuses its admission.
        dailySpendUsd: input.after === undefined ? home.dailySpendUsd : undefined,
        includeUnusedHolds: true,
    });
    if (!withinDailySpend) return { kind: 'refused', error: new SandboxCreditError('spend_limit_reached') };
    const withinSpend = ({ entry }: LoadedProvider) => withinMonthlySpend(entry, usage.get(entry.id)!);
    const chosen = offers.find(offer => withinComputerCount(offer.entry, usage.get(offer.entry.id)!) && withinSpend(offer));
    if (chosen) return { kind: 'ready', provider: { id: chosen.entry.id, launch: chosen.launch } };
    return { kind: offers.some(withinSpend) ? 'count_reached' : 'refused', error: new SandboxCreditError('spend_limit_reached') };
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

/** A count result means count alone prevents this start. Money and hours keep their own refusals. */
export async function planHomeComputerStartInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    accountId: string; teamId?: string; size: HomeComputeSizeV1; now: Date; maxSeconds?: number; env?: NodeJS.ProcessEnv;
}>) {
    const selection = await selectHomeComputeProviderInTx(tx, home, input);
    if (selection.kind === 'refused') return selection;
    const { accountId, now, maxSeconds } = input;
    const teamId = input.teamId ?? null;
    const resourceTier = resolveSandboxResourceTier(input.size);
    const reservation = await planHostedSandboxStartInTx(tx, { accountId, teamId, resourceTier, now, maxSeconds,
        env: input.env ?? await readHomeEffectiveEnv({ tx }) });
    if (reservation.kind !== 'ready') return reservation;
    if (selection.kind === 'count_reached') return selection;
    return { kind: 'ready' as const, provider: selection.provider, hold: reservation.hold, accountId, teamId, resourceTier, now };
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

/** Starts a stopped computer again with the provider it is at: a draining one still does, a paused one doesn't. */
export async function reopenHomeComputerInTx(tx: Tx, input: Readonly<{ accountId: string; managedMachineId: string; now: Date }>) {
    const env = await readHomeEffectiveEnv({ tx });
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (!lease) throw new SandboxCreditError('lease_unavailable');
    const entries = readHomeComputeProviders(env);
    const entry = entries.find(item => item.id === lease.provider);
    if (!entry || entry.state === 'paused') throw new ManagedMachineError('acquisition_disabled');
    const { usage, withinDailySpend } = await readHomeComputeSpendInTx(tx, [entry.id], input.now, {
        entries, dailySpendUsd: readHomeComputeDailySpendUsd(env), includeUnusedHolds: true,
    });
    const providerUsage = usage.get(entry.id)!;
    if (!withinDailySpend || !withinComputerCount(entry, providerUsage)
        || !withinMonthlySpend(entry, providerUsage)) {
        throw new SandboxCreditError('spend_limit_reached');
    }
    return await reserveHostedSandboxLeaseInTx(tx, { ...input, provider: lease.provider,
        resourceTier: resolveSandboxResourceTier(lease.resourceTier), allowReopenHibernated: true, env });
}

/** The key of the provider a computer was made with. It leaves this process only toward that provider. */
export async function readHomeComputerKeyInTx(tx: Tx, managedMachineId: string): Promise<Readonly<{ provider: string; key: string }> | null> {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId }, select: { provider: true } });
    const keys = lease && readHomeComputeProviderKeys(await readHomeEffectiveEnv({ tx }));
    return lease && keys && Object.hasOwn(keys, lease.provider) ? { provider: lease.provider, key: keys[lease.provider]! } : null;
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

/** Gives a hold whose provider certainly made nothing to the next entry that can, or ends it when there is none; null when there is no such hold any more. */
export async function moveHoldToNextHomeProviderInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    managedMachineId: string; size: HomeComputeSizeV1; refusal: string; now: Date;
}>): Promise<HomeComputerProvider | 'none_left' | null> {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (lease?.status !== 'reserved') return null;
    await recordHomeProviderRefusalInTx(tx, { provider: lease.provider, code: input.refusal, at: input.now });
    const next = await selectHomeComputeProviderInTx(tx, home, { size: input.size, now: input.now, after: lease.provider });
    if (next.kind !== 'ready') {
        await settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: input.now, status: 'failed' });
        return 'none_left';
    }
    await tx.hostedSandboxLease.update({ where: { id: lease.id }, data: { provider: next.provider.id } });
    return next.provider;
}

/** Gives a computer that its provider refused to make to the next one that can; null when it isn't such a computer. */
export async function moveToNextHomeProviderInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    managedMachineId: string; refusal: string; now: Date;
}>): Promise<StoredManagedMachine | 'none_left' | null> {
    const row = await tx.managedMachine.findUnique({ where: { id: input.managedMachineId } });
    // Unsubmitted: the key was gone before anything was asked. Confirmed absent: the provider said no.
    if (!row || row.archivedAt !== null || (row.allocation !== 'confirmed-absent' && row.allocation !== 'unsubmitted') || row.desired !== 'start') return null;
    const stored = readStoredOpaquePresetLaunch(row.launch);
    const content = ManagedMachinePresetStoredContentV1Schema.parse(stored.content);
    if (content.t !== 'plain' || content.v.funding?.kind !== 'home') return null;
    const next = await moveHoldToNextHomeProviderInTx(tx, home, { managedMachineId: row.id, size: content.v.funding.size,
        refusal: input.refusal, now: input.now });
    if (!next || next === 'none_left') return next;
    const moved = await tx.managedMachine.update({ where: { id: row.id }, data: { allocation: 'unsubmitted',
        launch: storeOpaquePresetLaunch({ ...stored, content: homeComputerContent(content.v, next.launch) }) } });
    await invalidateManagedMachineInTx(tx, moved);
    return moved;
}
