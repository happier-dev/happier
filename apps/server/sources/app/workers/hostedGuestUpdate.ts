import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { compareHomeGuestCliV1 } from '@happier-dev/protocol/machines/managed/homeGuestCliV1';
import { RetentionV1Schema } from '@happier-dev/protocol/machines/managed/retentionV1';
import { decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { createEnrollMachineFlowExecutorFromHappierJsonExecutor } from '@happier-dev/cli-common/systemTasks';
import { resolveManagedGuestCliBuildIdentity } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { readHostedCredentialRef } from '@/app/machines/managed/managedMachineProjection';
import { readStoredOpaquePresetLaunch, type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { readServerGuestCliIdentity, readServerReleaseVersion } from '@/app/runtime/serverRelease';
import { db } from '@/storage/db';
import { openHostedProvider, runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';
import { createHostedMachineMaterializer } from './hostedMachineProvisionerTargets';
import { openHostedServerGuest, readHostedHomeAddress } from './hostedServerGuest';

type HostedGuestRow = Pick<StoredManagedMachine, 'id' | 'homeId' | 'custodianAccountId' | 'admittedActionRequestId' | 'intentRevision'
    | 'launch' | 'bootstrapCredentialRef' | 'retention' | 'enrolledMachineId'>;
type HostedGuestIO = Readonly<{ env: NodeJS.ProcessEnv; signal: AbortSignal; fetch: typeof fetch }>;

/** The Home's Happier package, when this computer's daemon says that it runs another one that is not newer. */
export async function findHostedGuestUpdate(row: HostedGuestRow, io: HostedGuestIO): Promise<Readonly<{ versionId: string }> | undefined> {
    const machine = await db.machine.findUnique({ where: { id: row.enrolledMachineId! }, select: { metadata: true } });
    let published: unknown;
    // An encrypted Account's own devices read and update its computers.
    try { published = decodePlainMachineStoredContent(machine?.metadata ?? ''); } catch { return undefined; }
    if (!isJsonObject(published)) return undefined;
    const { platform, arch, happyCliVersion, happyLibDir } = published;
    if (typeof platform !== 'string' || typeof arch !== 'string' || typeof happyCliVersion !== 'string' || typeof happyLibDir !== 'string') return undefined;
    const guestCli = readServerGuestCliIdentity(io.env);
    if (guestCli.source === 'home-payload' && !guestCli.payloads) return undefined;
    const { versionId } = await resolveManagedGuestCliBuildIdentity({ guestCli, target: { os: platform, arch: arch },
        homeUrl: guestCli.source === 'home-payload' ? (await readHostedHomeAddress(io.env)).applicationUrl : '',
        fetchImpl: io.fetch, signal: io.signal });
    const version = guestCli.source === 'home-payload' ? readServerReleaseVersion() : versionId;
    return version && compareHomeGuestCliV1({ happyLibDir, happyCliVersion }, { versionId, version }) === 'older' ? { versionId } : undefined;
}

/** Puts the Home's Happier on a running computer and restarts its daemon. False when `mayRestart` no longer holds: the old daemon stays. */
export async function updateHostedGuest(row: HostedGuestRow, io: HostedGuestIO & Readonly<{ mayRestart(): Promise<boolean> }>): Promise<boolean> {
    const stored = ManagedMachinePresetStoredContentV1Schema.safeParse(readStoredOpaquePresetLaunch(row.launch).content);
    const opened = stored.data?.t === 'plain' ? stored.data.v : undefined;
    const credentialRef = readHostedCredentialRef(row);
    if (!opened?.launch || !isJsonObject(opened.launch.choices) || opened.nativeResult?.kind !== 'bound' || !credentialRef) {
        throw new ManagedMachineNativeRefusal('provider_unavailable');
    }
    const { launch, nativeResult } = opened;
    const { target, provider, policy, credential, account } = await openHostedProvider({
        managedId: row.id, requesterAccountId: row.custodianAccountId, requestId: row.admittedActionRequestId,
        pluginId: launch.provider.pluginId, localId: launch.provider.localId, credentialRef });
    const { PLUGIN: plugin } = provider;
    // The computer exists: without the choices of its preparation, the Home's own Happier is installed on it.
    const { preparationExecution: _made, prepared: _image, ...preset } = opened;
    const server = target.transport === 'ssh' ? await openHostedServerGuest({ env: io.env, managedId: row.id, credentialRef,
        enrolledMachineId: row.enrolledMachineId, correlation: { homeId: row.homeId, managedId: row.id,
            requestId: row.admittedActionRequestId, expectedIntentRevision: row.intentRevision } }) : undefined;
    // This also asks the new Happier for this computer's identity, so one that does not run here never replaces the daemon.
    const { nativeExecutor: executor, service, close } = await runManagedMachineProviderSandboxProvision({
        plugin, pluginId: plugin.manifest.id, localId: target.localId, managedId: row.id, choices: launch.choices,
        retention: RetentionV1Schema.parse(row.retention), signal: io.signal, fetch: io.fetch, requestId: row.admittedActionRequestId, ...policy,
        retainedResult: nativeResult, reportResult: async () => {},
        guest: { preset: { ...preset, launch }, guestCli: readServerGuestCliIdentity(io.env),
            readHomeUrl: async () => (await readHostedHomeAddress(io.env)).applicationUrl, ...(server ? { server } : {}) },
        bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, account),
    });
    try {
        if (!await io.mayRestart()) return false;
        if (service) await createEnrollMachineFlowExecutorFromHappierJsonExecutor({ executor }).restartDaemonService!({});
        else await executor.runHappierJson(['daemon', 'restart', '--json'], { signal: io.signal, includeStdoutInError: false });
        return true;
    } finally { await close?.(); }
}
