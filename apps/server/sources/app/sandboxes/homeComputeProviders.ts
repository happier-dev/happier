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
import { readHomeProviderUsageInTx, reserveHostedSandboxLeaseInTx, resolveSandboxResourceTier, SandboxCreditError } from './sandboxLedger';

type Launch = NonNullable<ManagedMachinePresetContentV1['launch']>;
/** An entry a new computer can be made with: it has a key, and its plugin is loaded. */
type LoadedProvider = Readonly<{ entry: HomeComputeProviderV1; schemaVersion: number }>;
export type HomeCompute = Readonly<{ providers: readonly LoadedProvider[] }>;

/** Read before the transaction that chooses: loading a provider plugin must not hold one open. */
export async function loadHomeCompute(): Promise<HomeCompute> {
    const env = await readHomeEffectiveEnv();
    const keys = readHomeComputeProviderKeys(env);
    const providers: LoadedProvider[] = [];
    for (const entry of readHomeComputeProviders(env)) {
        if (entry.state !== 'active' || !Object.hasOwn(keys, entry.id)) continue;
        const key = readHostedMachineProvisionerTargetKey(entry.provider.pluginId, entry.provider.localId);
        if (!key) continue;
        const { PLUGIN } = await hostedMachineProvisionerTargets[key].load();
        const provisioner = PLUGIN.manifest.contributes.machineProvisioners?.find(item => item.id === entry.provider.localId);
        if (provisioner?.schemaVersion !== undefined) providers.push({ entry, schemaVersion: provisioner.schemaVersion });
    }
    return { providers };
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
    /** What the person calls this kind of computer. */
    name: string; size: HomeComputeSizeV1; now: Date; after?: string;
}>): Promise<Readonly<{ id: string; launch: Launch }>> {
    const { providers } = home;
    if (providers.length === 0) throw new ManagedMachineError('acquisition_disabled');
    const behind = input.after === undefined ? providers : providers.slice(providers.findIndex(({ entry }) => entry.id === input.after) + 1);
    const offers = behind.flatMap(provider => {
        const choices = readHostedMachineProvisionerSizes(provider.entry.provider.pluginId, provider.entry.provider.localId)?.[input.size];
        return choices ? [{ ...provider, choices }] : [];
    });
    if (offers.length === 0) throw new ManagedMachineError('provider_unavailable');
    const usage = await readHomeProviderUsageInTx(tx, offers.map(({ entry }) => entry.id), input.now);
    const chosen = offers.find(({ entry }) => withinLimits(entry, usage.get(entry.id)!));
    if (!chosen) throw new SandboxCreditError('spend_limit_reached');
    return { id: chosen.entry.id, launch: { provider: { ...chosen.entry.provider }, schemaVersion: chosen.schemaVersion,
        name: input.name, choices: chosen.choices } };
}

/**
 * What a computer the Home provides takes from a Preset: what its author may write, and the chosen provider's launch.
 * Everything else in there describes a computer or an image somebody else made, and the Home would act on it with its own key.
 */
export function homeComputerContent(preset: ManagedMachinePresetContentV1, launch: Launch) {
    const { name, funding, setup, projectFiles, credentialBroker } = preset;
    return ManagedMachinePresetStoredContentV1Schema.parse({ t: 'plain', v: { v: 1, name, funding, launch,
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
    accountId: string; teamId?: string; managedMachineId: string; provider: string; size: HomeComputeSizeV1; now: Date;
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

/** Gives a computer that its provider refused to make to the next one that can; null when it isn't such a computer or nobody is left. */
export async function moveToNextHomeProviderInTx(tx: Tx, home: HomeCompute, input: Readonly<{
    managedMachineId: string; now: Date;
}>): Promise<StoredManagedMachine | null> {
    const row = await tx.managedMachine.findUnique({ where: { id: input.managedMachineId } });
    // Unsubmitted: the key was gone before anything was asked. Confirmed absent: the provider said no.
    if (!row || (row.allocation !== 'confirmed-absent' && row.allocation !== 'unsubmitted') || row.desired !== 'start') return null;
    const stored = readStoredOpaquePresetLaunch(row.launch);
    const content = ManagedMachinePresetStoredContentV1Schema.parse(stored.content);
    if (content.t !== 'plain' || content.v.funding?.kind !== 'home') return null;
    const lease = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: row.id } });
    if (lease?.status !== 'reserved') return null;
    let next: Awaited<ReturnType<typeof selectHomeComputeProviderInTx>>;
    try {
        next = await selectHomeComputeProviderInTx(tx, home, { name: content.v.name, size: content.v.funding.size,
            now: input.now, after: lease.provider });
    } catch (error) {
        if (error instanceof ManagedMachineError || error instanceof SandboxCreditError) return null;
        throw error;
    }
    await tx.hostedSandboxLease.update({ where: { id: lease.id }, data: { provider: next.id } });
    const moved = await tx.managedMachine.update({ where: { id: row.id }, data: { allocation: 'unsubmitted',
        launch: storeOpaquePresetLaunch({ ...stored, content: homeComputerContent(content.v, next.launch) }) } });
    await invalidateManagedMachineInTx(tx, moved);
    return moved;
}
