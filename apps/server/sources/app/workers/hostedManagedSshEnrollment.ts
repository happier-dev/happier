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

/** Runs the ordinary managed SSH task with a per-invocation, provider-installed host pin. */
export function createHostedManagedSshTask(input: Readonly<{
    channel: PublicReleaseRingLabel;
    privateKey: string;
    signal: AbortSignal;
    onInstalled(): Promise<void>;
}>): SshTask {
    return async task => {
        const { channel } = input;
        if (!task.trustedHostKey) throw new SystemTaskExecutionError('credential_unavailable', 'The retained guest host key is required.');
        const scan = buildSshKeyscanInvocation({ host: task.carrier.address, port: task.carrier.port, keyType: 'ed25519' });
        const observed = await runOpenSshCommand({ command: scan.command, args: scan.args,
            signal: input.signal, timeoutMs: null, rejectOnNonZero: false, errorPrefix: 'SSH readiness probe failed' });
        if (observed.status !== 0 || !observed.stdout.trim()) {
            throw new SystemTaskExecutionError('native_ssh_host_key_unavailable', 'The guest has not presented its SSH host key.');
        }
        const scannedHostKeyLine = extractFirstScannedSshKnownHostLine(observed.stdout).line;
        if (resolveSshKnownHostTrust({ trustedHostKey: task.trustedHostKey, scannedHostKeyLine }).status !== 'trusted') {
            throw new SystemTaskExecutionError('ssh_host_key_changed', 'The guest did not present its retained SSH host key.');
        }
        const key = await materializeSshIdentityPrivateKeyToTempFile({ privateKey: input.privateKey, prefix: 'hosted-managed-ssh' });
        try {
            const knownHostsPath = join(dirname(key.identityFilePath), 'known_hosts');
            await writeFile(knownHostsPath, `${task.trustedHostKey}\n`, { mode: 0o600 });
            const ssh = {
                target: `${task.carrier.user}@${task.carrier.address}`,
                ...(task.carrier.port === undefined ? {} : { port: task.carrier.port }),
                auth: 'keyfile', identityFile: key.identityFilePath, sshConfigFile: 'none',
            } as const;
            const auth = { mode: 'keyFile', privateKeyPath: key.identityFilePath, identitiesOnly: true } as const;
            const transport = createOpenSshRemoteCliTransport({
                ssh, auth, knownHostsMode: 'app', knownHostsPath,
                channel, signal: input.signal,
            });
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
                createRemoteEnrollmentExecutor: ({ parsed }) => createOpenSshHappierJsonExecutor({
                    ssh, auth, knownHostsMode: 'app',
                    channel: resolvePublicReleaseRingIdForLabel(channel),
                    enrollmentIdentity: parsed.enrollmentIdentity, installedBinaryPath: parsed.installedBinaryPath,
                    runRemoteText: request => transport.exec({
                        command: request.remoteCommand, signal: request.signal, input: request.input,
                        timeoutMs: request.timeoutMs, onStdoutChunk: request.onStdoutChunk,
                    }),
                }),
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
            await key.cleanup().catch(() => { log({ module: 'hosted-managed-ssh' }, 'SSH identity cleanup failed'); });
        }
    };
}
