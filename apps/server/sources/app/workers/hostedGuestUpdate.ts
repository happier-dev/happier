import { posix } from 'node:path';
import { PUBLIC_RELEASE_RING_IDS } from '@happier-dev/release-runtime/releaseRings';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import { ManagedMachinePresetStoredContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { compareHomeGuestCliV1 } from '@happier-dev/protocol/machines/managed/homeGuestCliV1';
import { RetentionV1Schema } from '@happier-dev/protocol/machines/managed/retentionV1';
import { StoredMachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { ManagedMachineNativeRefusal } from '@happier-dev/cli-common/machines/managed/controllerErrors';
import { createEnrollMachineFlowExecutorFromHappierJsonExecutor } from '@happier-dev/cli-common/systemTasks';
import { assertManagedGuestCliUpdateHome, normalizeRemoteFirstPartyHomeDir } from '@happier-dev/cli-common/machines/managed/reconcile';
import { DEDICATED_DAEMON_INSTALL_HOME, resolveManagedGuestCliBuildIdentity, resolveRemoteFirstPartyInstallLayout } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { readHostedCredentialRef } from '@/app/machines/managed/managedMachineProjection';
import { readManagedAdmissionState, readStoredOpaquePresetLaunch, type StoredManagedMachine } from '@/app/machines/managed/managedRows';
import { readServerGuestCliIdentity, readServerReleaseVersion } from '@/app/runtime/serverRelease';
import { db } from '@/storage/db';
import { openHostedProvider, runManagedMachineProviderSandboxProvision } from './hostedMachineProviderEffectHost';
import { createHostedMachineMaterializer } from './hostedMachineProvisionerTargets';
import { openHostedServerGuest, readHostedHomeAddress } from './hostedServerGuest';

type HostedGuestRow = Pick<StoredManagedMachine, 'id' | 'homeId' | 'custodianAccountId' | 'admittedActionRequestId' | 'intentRevision'
    | 'admittedInput' | 'launch' | 'bootstrapCredentialRef' | 'retention' | 'enrolledMachineId'>;
type HostedGuestIO = Readonly<{ env: NodeJS.ProcessEnv; signal: AbortSignal; fetch: typeof fetch }>;

/** What this computer's daemon says about itself. */
async function readPublishedGuest(row: HostedGuestRow) {
    const machine = await db.machine.findUnique({ where: { id: row.enrolledMachineId! }, select: { metadata: true } });
    try {
        return StoredMachinePublishedMetadataV1Schema.safeParse(decodePlainMachineStoredContent(machine?.metadata ?? '')).data;
    } catch { return undefined; }
}

/** The Home's Happier package, when this computer's daemon says that it runs another one that is not newer. */
export async function findHostedGuestUpdate(row: HostedGuestRow, io: HostedGuestIO): Promise<Readonly<{ versionId: string }> | undefined> {
    const published = await readPublishedGuest(row);
    // An encrypted Account's own devices read and update its computers.
    if (!published) return undefined;
    const { platform, arch, happyCliVersion, happyLibDir } = published;
    if (arch === undefined || happyLibDir === undefined) return undefined;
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
    const guestCli = readServerGuestCliIdentity(io.env);
    assertManagedGuestCliUpdateHome(readManagedAdmissionState(row.admittedInput).guestCli?.channel, guestCli.channel);
    return await withHostedGuest(row, io, 'install', guestCli, async ({ executor, flow }) => {
        if (!await io.mayRestart()) return false;
        if (flow) await flow.restartDaemonService!({});
        else await executor.runHappierJson(['daemon', 'restart', '--json'], { signal: io.signal, includeStdoutInError: false });
        return true;
    });
}

/** Starts Happier on a computer that is on. One that already runs there goes on undisturbed, and a sleeping computer isn't woken. */
export async function startHostedGuest(row: HostedGuestRow, io: HostedGuestIO): Promise<void> {
    const pinned = readManagedAdmissionState(row.admittedInput).guestCli;
    await withHostedGuest(row, io, pinned ? 'pinned' : 'legacy', pinned ?? readServerGuestCliIdentity(io.env), async ({ executor, flow }) => {
        if (flow) await flow.startDaemonService!();
        else await executor.runHappierJson(['daemon', 'start', '--json'], { signal: io.signal, includeStdoutInError: false });
    });
}

/** Read the most recent running installation within the admitted daemon's state directory. */
function readHostedInstalledChannel(admitted: ReturnType<typeof readServerGuestCliIdentity>['channel'], lastRan: string, remoteHomeDir: string) {
    const admittedHome = normalizeRemoteFirstPartyHomeDir(undefined, admitted);
    const installPath = posix.relative(remoteHomeDir, lastRan);
    return PUBLIC_RELEASE_RING_IDS.find(channel => {
        if (normalizeRemoteFirstPartyHomeDir(undefined, channel) !== admittedHome) return false;
        const layout = resolveRemoteFirstPartyInstallLayout({ componentId: 'happier-cli', channel, versionId: 'current' });
        const versions = posix.relative(layout.remoteHomeDir, layout.versionsDir);
        const current = posix.relative(layout.remoteHomeDir, layout.currentPath);
        return installPath.startsWith(`${versions}/`) || installPath === current || installPath.startsWith(`${current}/`);
    }) ?? admitted;
}

/** Opens a computer that is on, with the Home's Happier or, on a provider's own sandbox, the one it has. `flow` is there when a service runs the daemon. */
async function withHostedGuest<T>(row: HostedGuestRow, io: HostedGuestIO, cli: 'install' | 'pinned' | 'legacy',
    guestCli: ReturnType<typeof readServerGuestCliIdentity>, use: (guest: Readonly<{
    executor: Awaited<ReturnType<typeof runManagedMachineProviderSandboxProvision>>['nativeExecutor'];
    flow?: ReturnType<typeof createEnrollMachineFlowExecutorFromHappierJsonExecutor>;
}>) => Promise<T>): Promise<T> {
    const stored = ManagedMachinePresetStoredContentV1Schema.safeParse(readStoredOpaquePresetLaunch(row.launch).content);
    const opened = stored.data?.t === 'plain' ? stored.data.v : undefined;
    const credentialRef = readHostedCredentialRef(row);
    const choices = opened?.launch?.choices;
    if (!opened?.launch || !isJsonObject(choices) || opened.nativeResult?.kind !== 'bound' || !credentialRef) {
        throw new ManagedMachineNativeRefusal('provider_unavailable');
    }
    const { launch, nativeResult } = opened;
    const { target, provider, policy, credential, account } = await openHostedProvider({
        managedId: row.id, requesterAccountId: row.custodianAccountId, requestId: row.admittedActionRequestId,
        pluginId: launch.provider.pluginId, localId: launch.provider.localId, credentialRef });
    const { PLUGIN: plugin } = provider;
    // The computer exists: without the choices of its preparation, the Home's own Happier is installed on it.
    const { preparationExecution: made, prepared: _image, ...rest } = opened;
    const published = cli === 'pinned' || (cli === 'legacy' && made) ? await readPublishedGuest(row) : undefined;
    const lastRan = published?.happyLibDir;
    // An update went into the computer's own folder, beside the older Happier of its image.
    const usesImage = cli !== 'install' && made && (lastRan === undefined || lastRan.startsWith(`${posix.dirname(posix.dirname(made.binaryPath))}/`));
    const preset = { ...rest, ...(usesImage ? { preparationExecution: made } : {}) };
    const installedChannel = cli === 'pinned' && !usesImage && published && lastRan
        ? readHostedInstalledChannel(guestCli.channel, lastRan, target.transport === 'ssh'
            ? DEDICATED_DAEMON_INSTALL_HOME : published.happyHomeDir)
        : guestCli.channel;
    const server = target.transport === 'ssh' ? await openHostedServerGuest({ env: io.env, managedId: row.id, credentialRef,
        enrolledMachineId: row.enrolledMachineId, correlation: { homeId: row.homeId, managedId: row.id,
            requestId: row.admittedActionRequestId, expectedIntentRevision: row.intentRevision } }) : undefined;
    // Unpinned SSH rows retain the installation fallback.
    const installed = cli === 'pinned' || (cli === 'legacy' && !server);
    // This also asks the new Happier for this computer's identity, so one that does not run here never replaces the daemon.
    const { nativeExecutor: executor, service, close } = await runManagedMachineProviderSandboxProvision({
        plugin, pluginId: plugin.manifest.id, localId: target.localId, managedId: row.id, choices,
        retention: RetentionV1Schema.parse(row.retention), signal: io.signal, fetch: io.fetch, requestId: row.admittedActionRequestId, ...policy,
        retainedResult: nativeResult, reportResult: async () => {},
        guest: { preset: { ...preset, launch }, guestCli: { ...guestCli, channel: installedChannel },
            ...(installed ? { installed: true as const } : {}),
            readHomeUrl: async () => (await readHostedHomeAddress(io.env)).applicationUrl, ...(server ? { server } : {}) },
        bindMaterializer: context => createHostedMachineMaterializer(target, provider, credential, context, account),
    });
    try {
        return await use({ executor, ...(service ? { flow: createEnrollMachineFlowExecutorFromHappierJsonExecutor({ executor }) } : {}) });
    } finally { await close?.(); }
}
