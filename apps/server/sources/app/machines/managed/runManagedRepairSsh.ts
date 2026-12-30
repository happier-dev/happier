import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { join } from 'node:path';

import { readOpenSshSignInFailure, runOpenSshCommand, runOpenSshRemoteCommand } from '@happier-dev/cli-common/ssh';

import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { resolvePublicMonitorAddress } from '@/app/net/outboundIdentityFetch';
import { isSelfHostedLimitTable, resolveLimitTable } from '@/app/plans/accountLimits';

import { MANAGED_REPAIR_SSH_USER, ManagedRepairHostKeyV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';

export type ManagedRepairCommand = 'status' | 'restart' | 'reboot';
export type ManagedRepairSshOutcome = 'service_active' | 'service_failed' | 'service_inactive' | 'dispatched' | 'host_key_changed'
    | 'authentication_failed' | 'custody_unavailable' | 'ssh_unavailable' | 'uncertain';
export type ManagedRepairSshResult = Readonly<{ outcome: ManagedRepairSshOutcome; bootedAt?: number; cleanupWarning?: true }>;

export function normalizeManagedRepairAddress(address: string): string | null {
    if (isIP(address)) return address;
    return /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.?(?![\s\S])/iu.test(address)
        ? address.toLowerCase() : null;
}


export async function managedRepairRequiresPublicAddress(): Promise<boolean> {
    const table = resolveLimitTable(await readHomeEffectiveEnv());
    return !table.ok || !isSelfHostedLimitTable(table);
}

function failedBeforeSshDelivery(stderr: string, address: string, port: number): boolean {
    const connect = `ssh: connect to host ${address} port ${port}: `;
    const lines = stderr.split('\n');
    // Once authenticated, a disconnect can hide a result even when the command ran.
    if (lines.some(line => line.startsWith('Authenticated to '))) return false;
    return lines.some(line => {
        if (line.trimEnd() === 'kex_exchange_identification: Connection closed by remote host') return true;
        if (line.startsWith(`ssh: Could not resolve hostname ${address}: `)) return true;
        if (!line.startsWith(connect)) return false;
        return /^(?:Connection refused|Connection timed out|Operation timed out|No route to host|Network is unreachable)$/u
            .test(line.slice(connect.length).trimEnd());
    });
}

export async function managedRepairSshAvailable(signal: AbortSignal): Promise<boolean> {
    if (process.platform !== 'linux') return false;
    try {
        await runOpenSshCommand({ command: 'ssh', args: ['-V'], errorPrefix: 'SSH repair unavailable', signal });
        await rm(await mkdtemp('/dev/shm/happier-repair-'), { recursive: true });
        return true;
    } catch {
        return false;
    }
}

export async function runManagedRepairSsh(input: Readonly<{
    address: string;
    port: number;
    hostKey: string;
    privateKey: string;
    command: ManagedRepairCommand;
    publicAddressRequired?: true;
    signal: AbortSignal;
}>): Promise<ManagedRepairSshResult> {
    const address = normalizeManagedRepairAddress(input.address);
    if (!address || !ManagedRepairHostKeyV1Schema.safeParse(input.hostKey).success || !Number.isInteger(input.port)
        || input.port < 1 || input.port > 65535) return { outcome: 'uncertain' };
    let peer = address;
    let folder: string;
    try {
        if (input.publicAddressRequired || await managedRepairRequiresPublicAddress()) peer = await resolvePublicMonitorAddress(address, input.signal);
        folder = await mkdtemp('/dev/shm/happier-repair-');
    } catch {
        return { outcome: 'ssh_unavailable' };
    }
    const keyFile = join(folder, 'key');
    const knownHosts = join(folder, 'known_hosts');
    const host = input.port === 22 ? peer : `[${peer}]:${input.port}`;
    const target = `${MANAGED_REPAIR_SSH_USER}@${peer}`;
    let outcome: ManagedRepairSshOutcome = 'uncertain';
    let cleanupWarning: true | undefined;
    let bootedAt: number | undefined;
    try {
        await writeFile(keyFile, input.privateKey, { mode: 0o600, flag: 'wx' });
        await writeFile(knownHosts, `${host} ${input.hostKey}\n`, { mode: 0o600, flag: 'wx' });
        const result = await runOpenSshRemoteCommand({
            target, port: input.port, remoteCommand: [input.command], signal: input.signal,
            sshConfigFile: 'none', logLevel: 'VERBOSE', knownHostsPath: knownHosts, knownHostsMode: 'app',
            env: { ...process.env, LC_ALL: 'C' },
            auth: { mode: 'keyFile', privateKeyPath: keyFile, identitiesOnly: true },
            includeStdoutInError: false, rejectOnNonZero: false, errorPrefix: 'SSH repair command failed',
        });
        if (result.status === 0) outcome = input.command === 'reboot' ? 'dispatched' : 'service_active';
        else if ((result.status === 40 && input.command === 'restart') || (result.status === 42 && input.command === 'status')) {
            outcome = 'service_failed';
        } else if (result.status === 43 && input.command === 'status') outcome = 'service_inactive';
        if (input.command === 'reboot' || (input.command === 'restart' && (outcome === 'service_active' || outcome === 'service_failed'))) {
            const match = /^BOOTED_AT=([1-9][0-9]*)\n?(?![\s\S])/u.exec(result.stdout);
            const epoch = Number(match?.[1]);
            if (Number.isSafeInteger(epoch) && epoch > 0) bootedAt = epoch;
            else if (outcome === 'service_failed') outcome = 'uncertain';
        }
        if (result.status === 255) {
            const problem = readOpenSshSignInFailure(result.stderr, { target, mode: 'keyFile' })?.code;
            if (problem === 'ssh_host_key_changed' || problem === 'ssh_host_key_unverified') outcome = 'host_key_changed';
            else if (problem === 'native_ssh_key_authentication_failed') outcome = 'authentication_failed';
            else if (!result.stdout && failedBeforeSshDelivery(result.stderr, peer, input.port)) outcome = 'ssh_unavailable';
        }
    } catch {
        // The operation may have reached the server. Never retry or escalate on this result.
    } finally {
        try {
            await rm(folder, { force: true, recursive: true });
        } catch {
            cleanupWarning = true;
        }
    }
    return { outcome, ...(bootedAt === undefined ? {} : { bootedAt }), ...(cleanupWarning ? { cleanupWarning } : {}) };
}
