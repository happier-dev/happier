import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ManagedMachineEnrollmentDependencies } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import {
    buildRemoteBootstrapCommand, createOpenSshHappierJsonExecutor, createRemoteSshBootstrapMachineTaskKind,
    installRemoteCli, SystemTaskExecutionError,
} from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { createOpenSshRemoteCliTransport, materializeSshIdentityPrivateKeyToTempFile,
    normalizeRemoteBootstrapCliJsonResult, extractFirstScannedSshKnownHostLine,
    resolveSshKnownHostTrust } from '@happier-dev/cli-common/systemTasks';
import { parseJsonLinesBestEffort, runOpenSshCommand } from '@happier-dev/cli-common/ssh';
import { buildSshKeyscanInvocation } from '@happier-dev/cli-common/ssh/keyscanInvocation';
import { resolvePublicReleaseRingIdForLabel, type PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';
import { log } from '@/utils/logging/log';

type SshTask = NonNullable<ManagedMachineEnrollmentDependencies['runSshTask']>;
type SshTaskInput = Parameters<SshTask>[0];

/**
 * The Home's one way into a computer over SSH: it proves a retained host key first, pins it for every command and signs in with
 * the login key that belongs to it.
 */
export async function openHostedManagedSsh(input: Readonly<{
    carrier: SshTaskInput['carrier'];
    identities: readonly Readonly<{ trustedHostKey: string; privateKey: string; publicKey?: string }>[];
    channel: PublicReleaseRingLabel;
    signal: AbortSignal;
    homeFetchImpl?: Parameters<typeof createOpenSshRemoteCliTransport>[0]['homeFetchImpl'];
}>) {
    const { carrier, channel, signal } = input;
    const scan = buildSshKeyscanInvocation({ host: carrier.address, port: carrier.port, keyType: 'ed25519' });
    const observed = await runOpenSshCommand({ command: scan.command, args: scan.args,
        signal, timeoutMs: null, rejectOnNonZero: false, errorPrefix: 'SSH readiness probe failed' });
    if (observed.status !== 0 || !observed.stdout.trim()) {
        throw new SystemTaskExecutionError('native_ssh_host_key_unavailable', 'The guest has not presented its SSH host key.');
    }
    const scannedHostKeyLine = extractFirstScannedSshKnownHostLine(observed.stdout).line;
    const identity = input.identities.find(({ trustedHostKey }) => resolveSshKnownHostTrust({ trustedHostKey, scannedHostKeyLine }).status === 'trusted');
    if (!identity) {
        throw new SystemTaskExecutionError('ssh_host_key_changed', 'The guest did not present its retained SSH host key.');
    }
    const key = await materializeSshIdentityPrivateKeyToTempFile({ privateKey: identity.privateKey, prefix: 'hosted-managed-ssh' });
    const close = async () => {
        await key.cleanup().catch(() => { log({ module: 'hosted-managed-ssh' }, 'SSH identity cleanup failed'); });
    };
    try {
        const knownHostsPath = join(dirname(key.identityFilePath), 'known_hosts');
        await writeFile(knownHostsPath, `${identity.trustedHostKey}\n`, { mode: 0o600 });
        const ssh = {
            target: `${carrier.user}@${carrier.address}`,
            ...(carrier.port === undefined ? {} : { port: carrier.port }),
            auth: 'keyfile', identityFile: key.identityFilePath, sshConfigFile: 'none',
        } as const;
        const auth = { mode: 'keyFile', privateKeyPath: key.identityFilePath, identitiesOnly: true } as const;
        const transport = createOpenSshRemoteCliTransport({ ssh, auth, knownHostsMode: 'app', knownHostsPath, channel, signal,
            homeFetchImpl: input.homeFetchImpl });
        const createExecutor = (guest: Pick<Parameters<typeof createOpenSshHappierJsonExecutor>[0], 'enrollmentIdentity' | 'installedBinaryPath'>) =>
            createOpenSshHappierJsonExecutor({
                ssh, auth, knownHostsMode: 'app',
                channel: resolvePublicReleaseRingIdForLabel(channel),
                enrollmentIdentity: guest.enrollmentIdentity, installedBinaryPath: guest.installedBinaryPath,
                runRemoteText: request => transport.exec({
                    command: request.remoteCommand, signal: request.signal, input: request.input,
                    timeoutMs: request.timeoutMs, onStdoutChunk: request.onStdoutChunk,
                }),
            });
        return { ssh, transport, createExecutor, close, publicKey: identity.publicKey };
    } catch (error) {
        await close();
        throw error;
    }
}

/** Runs the ordinary managed SSH task with a per-invocation, provider-installed host pin. */
export function createHostedManagedSshTask(input: Readonly<{
    privateKey: string;
    signal: AbortSignal;
    onInstalled(): Promise<void>;
}>): SshTask {
    return async task => {
        const { privateKey } = input;
        const { carrier, trustedHostKey, configuration: { channel } } = task;
        if (!trustedHostKey) throw new SystemTaskExecutionError('credential_unavailable', 'The retained guest host key is required.');
        const { ssh, transport, createExecutor, close } = await openHostedManagedSsh({ carrier,
            identities: [{ trustedHostKey, privateKey }], channel, signal: input.signal });
        try {
            const bootstrap = createRemoteSshBootstrapMachineTaskKind({
                resumeMachineId: task.resumeMachineId,
                assertManagedEnrollmentCurrent: task.assertCurrent,
                onEnrollmentDeadline: task.onEnrollmentDeadline,
                resolveHostTrust: async () => ({ status: 'trusted' }), // OpenSSH enforces the retained pin on every connection.
                async installRemoteCli({ parsed, context, signal }) {
                    const installed = await installRemoteCli({
                        channel, transport, signal,
                        bootstrap: { parsed, context, createPromptId: randomUUID, prepareManagedBootstrap: task.prepareDedicatedBootstrap },
                    });
                    await input.onInstalled();
                    return installed;
                },
                approveLocalAuthRequest: async () => {
                    throw new SystemTaskExecutionError('admission_unavailable', 'Admitted Browser approval is required.');
                },
                approveAdmittedEnrollmentRequest: task.approveAdmittedEnrollmentRequest,
                createRemoteEnrollmentExecutor: ({ parsed }) => createExecutor(parsed),
                async runRemoteCommand({ label, parsed, data, signal, timeoutMs }) {
                    const result = await transport.exec({ command: buildRemoteBootstrapCommand({
                        label, channel, serverUrl: parsed.relay.relayUrl,
                        localServerUrl: typeof data?.localServerUrl === 'string' ? data.localServerUrl : undefined,
                        webappUrl: parsed.relay.webappUrl, daemonServiceMode: parsed.serviceMode,
                        enrollmentIdentity: parsed.enrollmentIdentity, installedBinaryPath: parsed.installedBinaryPath, data,
                    }), signal, timeoutMs });
                    const parsedResult = parseJsonLinesBestEffort<Record<string, unknown>>(result.stdout);
                    return normalizeRemoteBootstrapCliJsonResult(parsedResult ?? { ok: false }, label === 'auth.status');
                },
            });
            const result = await bootstrap.run({
                params: { ...task.configuration, ssh, knownHostsMode: 'app' },
                signal: input.signal, emit: () => {},
                prompt: async () => { throw new SystemTaskExecutionError('admission_unavailable', 'This bootstrap requires an interactive native controller.'); },
            });
            if (!result.machineId) throw new SystemTaskExecutionError('machine_registration_unconfirmed', 'The managed guest did not register.');
            return { machineId: result.machineId };
        } finally {
            await close();
        }
    };
}
