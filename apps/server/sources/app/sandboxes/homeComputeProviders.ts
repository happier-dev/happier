import type { HomeComputeProviderV1, HomeComputeSizeV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { invalidateManagedMachineInTx, ManagedMachineError, readStoredOpaquePresetLaunch, storeOpaquePresetLaunch,
    type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { hostedMachineProvisionerTargets, readHostedMachineProvisionerSizes,
    readHostedMachineProvisionerTargetKey } from '@/app/workers/hostedMachineProvisionerTargets';
import type { Tx } from '@/storage/inTx';
import { readHomeComputeAccess, readHomeComputeProviderKeys, readHomeComputeProviders } from './homeComputeSettings';
import { readHomeProviderUsageInTx, reserveHostedSandboxLeaseInTx, resolveSandboxResourceTier, SandboxCreditError, settleHostedSandboxLeaseInTx } from './sandboxLedger';

type Launch = NonNullable<ManagedMachinePresetContentV1['launch']>;
/** What a computer is made from, without the name its owner gave it. */
export type HomeComputerLaunch = Omit<Launch, 'name' | 'choices'> & Readonly<{
    choices: NonNullable<NonNullable<ReturnType<typeof readHostedMachineProvisionerSizes>>[HomeComputeSizeV1]>;
}>;
/** An entry a new computer can be made with: it has a key, and its plugin is loaded. */
type LoadedProvider = Readonly<{ entry: HomeComputeProviderV1; schemaVersion: number }>;
export type HomeCompute = Readonly<{ order: readonly string[]; providers: readonly LoadedProvider[] }>;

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
    return { order: entries.map(entry => entry.id), providers };
}

/** What an entry makes a computer of this size from; null when its provider doesn't offer the size. */
export function readHomeComputerLaunch({ entry, schemaVersion }: LoadedProvider, size: HomeComputeSizeV1): HomeComputerLaunch | null {
    const choices = readHostedMachineProvisionerSizes(entry.provider.pluginId, entry.provider.localId)?.[size];
    return choices ? { provider: { ...entry.provider }, schemaVersion, choices } : null;
}

function withinLimits(entry: HomeComputeProviderV1, usage: Readonly<{ on: number; millicredits: number }>): boolean {
    return (entry.machinesAtOnce === undefined || usage.on < entry.machinesAtOnce)
        && (entry.monthlySpendUsd === undefined || entry.standardHourUsd === undefined
            || usage.millicredits / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * entry.standardHourUsd < entry.monthlySpendUsd);
}

/**
 * The one decision which provider makes a computer the Home pays for: the first in the operator's order that takes
 * new ones, offers the size and is within its limits. After a refusal, only those behind the one that refused.
 */
export async function selectHomeComputeProviderInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    size: HomeComputeSizeV1; now: Date; after?: string;
}>): Promise<Readonly<{ id: string; launch: HomeComputerLaunch }>> {
    const { order, providers } = home;
    if (providers.length === 0) throw new ManagedMachineError('acquisition_disabled');
    let behind = providers;
    if (input.after !== undefined) {
        const refusedAt = order.indexOf(input.after);
        if (refusedAt === -1) throw new ManagedMachineError('provider_unavailable');
        const remaining = new Set(order.slice(refusedAt + 1));
        behind = providers.filter(({ entry }) => remaining.has(entry.id));
    }
    const offers = behind.flatMap(provider => {
        const launch = readHomeComputerLaunch(provider, input.size);
        return launch ? [{ ...provider, launch }] : [];
    });
    if (offers.length === 0) throw new ManagedMachineError('provider_unavailable');
    const usage = await readHomeProviderUsageInTx(tx, offers.map(({ entry }) => entry.id), input.now);
    const chosen = offers.find(({ entry }) => withinLimits(entry, usage.get(entry.id)!));
    if (!chosen) throw new SandboxCreditError('spend_limit_reached');
    return { id: chosen.entry.id, launch: chosen.launch };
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

async function assertOneMoreForPersonInTx(tx: Tx, accountId: string, env: NodeJS.ProcessEnv): Promise<void> {
    const { machinesAtOncePerPerson } = readHomeComputeAccess(env);
    if (machinesAtOncePerPerson !== undefined && await tx.hostedSandboxLease.count({
        where: { accountId, status: { in: ['reserved', 'running'] } } }) >= machinesAtOncePerPerson) {
        throw new SandboxCreditError('spend_limit_reached');
    }
}

/** The person's own side of the same admission: their hours, and how many they may have on at once. */
export async function reserveHomeComputerInTx(tx: Tx, input: Readonly<{
    accountId: string; teamId?: string; managedMachineId: string; provider: string; size: HomeComputeSizeV1; now: Date; maxSeconds?: number;
}>) {
    const env = await readHomeEffectiveEnv({ tx });
    await assertOneMoreForPersonInTx(tx, input.accountId, env);
    const { size, ...lease } = input;
    return await reserveHostedSandboxLeaseInTx(tx, { ...lease, resourceTier: resolveSandboxResourceTier(size), env });
}

/** Starts a stopped computer again with the provider it is at: a draining one still does, a paused one doesn't. */
export async function reopenHomeComputerInTx(tx: Tx, input: Readonly<{ accountId: string; managedMachineId: string; now: Date }>) {
    const env = await readHomeEffectiveEnv({ tx });
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (!lease) throw new SandboxCreditError('lease_unavailable');
    const entry = readHomeComputeProviders(env).find(item => item.id === lease.provider);
    if (!entry || entry.state === 'paused') throw new ManagedMachineError('acquisition_disabled');
    if (!withinLimits(entry, (await readHomeProviderUsageInTx(tx, [entry.id], input.now)).get(entry.id)!)) {
        throw new SandboxCreditError('spend_limit_reached');
    }
    await assertOneMoreForPersonInTx(tx, input.accountId, env);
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
}>): Promise<Awaited<ReturnType<typeof selectHomeComputeProviderInTx>> | 'none_left' | null> {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
    if (lease?.status !== 'reserved') return null;
    await recordHomeProviderRefusalInTx(tx, { provider: lease.provider, code: input.refusal, at: input.now });
    let next: Awaited<ReturnType<typeof selectHomeComputeProviderInTx>>;
    try {
        next = await selectHomeComputeProviderInTx(tx, home, { size: input.size, now: input.now, after: lease.provider });
    } catch (error) {
        if (!(error instanceof ManagedMachineError || error instanceof SandboxCreditError)) throw error;
        await settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: input.now, status: 'failed' });
        return 'none_left';
    }
    await tx.hostedSandboxLease.update({ where: { id: lease.id }, data: { provider: next.id } });
    return next;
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
