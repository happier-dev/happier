import { MANAGED_REPAIR_SSH_USER, ManagedRepairPublicKeyV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

const usage = 'Usage: happier machine repair-access remove | install <public-key> [daemon-pid]';

/** The one Happier daemon running in this computer's Homes. The installer still proves that it is a user service. */
async function findRunningDaemonPid(): Promise<number | undefined> {
    const { listDaemonStatusesForAllKnownServers } = await import('@/daemon/multiDaemon');
    const pids = new Set((await listDaemonStatusesForAllKnownServers()).flatMap(({ daemon }) =>
        daemon.running && daemon.pid !== null ? [daemon.pid] : []));
    return pids.size === 1 ? [...pids][0] : undefined;
}

export async function runMachineRepairAccessCommand(args: readonly string[]): Promise<number> {
    if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
        process.stdout.write(`${usage}\nRun this command as root on the computer. The first install finds the running Happier service itself. Supply its daemon PID only if several run here.\n`);
        return 0;
    }
    const [command, publicKey, pid] = args;
    const validInstall = command === 'install' && (args.length === 2 || args.length === 3);
    if (!validInstall && (args.length !== 1 || command !== 'remove')) {
        process.stderr.write(`${usage}\n`);
        return 1;
    }
    if (process.platform !== 'linux') {
        process.stderr.write('platform_unsupported: SSH repair access is supported on Linux.\n');
        return 1;
    }
    if (process.getuid?.() !== 0) {
        process.stderr.write(`${validInstall ? 'needs_admin_to_install_repair_access' : 'needs_admin_to_remove_repair_access'}: Run this command as root on the computer.\n`);
        return 1;
    }

    const { applyManagedSshRepairAccess } = await import('@happier-dev/plugins-machine-recipes');
    const result = validInstall ? await (async () => {
        if (!ManagedRepairPublicKeyV1Schema.safeParse(publicKey).success || !publicKey) {
            return { status: 'refused', reason: 'invalid_repair_public_key' } as const;
        }
        const daemonPid = pid === undefined ? undefined : Number(pid);
        if (pid !== undefined && (!/^[1-9]\d*$/u.test(pid) || !Number.isSafeInteger(daemonPid))) {
            return { status: 'refused', reason: 'unsupported_repair_service' } as const;
        }
        const native = await import('@happier-dev/cli-common/machineSetup');
        const { terminateProcessTree } = await import('@/processes/terminate/terminateProcessTree');
        const install = (servicePid: number | undefined) => applyManagedSshRepairAccess({ kind: 'install', repairPublicKey: publicKey }, {
            manualBrokerInstall: { daemonPid: servicePid },
            readEffectiveSshPolicy: () => native.readNativeEffectiveSshPolicy(
                (executable, args, env, inputBytes, discardOutput) => native.runMachineSetupNativeCommand(
                    { executable, args, env, inputBytes, discardOutput }, { terminateOnAbort: terminateProcessTree }),
                { user: MANAGED_REPAIR_SSH_USER, host: 'localhost', address: '127.0.0.1' }),
        });
        const installed = await install(daemonPid);
        if (daemonPid !== undefined || installed.status !== 'refused' || installed.reason !== 'unsupported_repair_service') return installed;
        // Without an earlier install the installer needs the running service.
        const runningPid = await findRunningDaemonPid();
        return runningPid === undefined ? installed : install(runningPid);
    })() : await applyManagedSshRepairAccess({ kind: 'remove' });
    if (result.status === 'installed') {
        process.stdout.write(`${result.hostPublicKey}\n`);
        return 0;
    }
    if (result.status === 'removed') {
        process.stdout.write('SSH repair access removed.\n');
        return 0;
    }
    const reason = result.status === 'refused' ? result.reason : 'repair_access_apply_failed';
    process.stderr.write(`${reason}\n`);
    if (validInstall && pid === undefined && reason === 'unsupported_repair_service') {
        process.stderr.write('Sign in as the person who runs Happier here, check that its service is running, and run this command again. If several Happier services run here, add the daemon PID of the right one after the public key.\n');
    }
    return 1;
}
