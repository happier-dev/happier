import type { SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import type { ManagedMachineEnrollmentIdentityV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { buildSshTarget, parseSshTarget, splitSshHostPort } from '@happier-dev/protocol/ssh/sshTarget';
import type { ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import type { PublicReleaseRingLabel } from '@happier-dev/release-runtime/releaseRings';

export type RemoteSshPromptResolution = Readonly<{
    hostTrust?: Readonly<{
        kind: 'ssh.trustHost' | 'ssh.replaceHostKey';
        fingerprint: string;
        existingFingerprint?: string | null;
    }>;
    authApproval?: Readonly<{
        publicKey: string;
    }>;
}>;

export function buildRemoteSshBootstrapMachineSystemTaskSpec(params: Readonly<{
    relayUrl: string;
    webappUrl?: string;
    publicRelayUrl?: string;
    homeTarget?: ResolvedHomeTarget;
    expectedAccountId?: string;
    channel: PublicReleaseRingLabel;
    sshTarget?: string;
    sshUsername?: string;
    sshHost?: string;
    sshPort?: string;
    sshAuth: 'agent' | 'keyfile' | 'password';
    sshConfigFilePath?: string;
    identityFilePath?: string;
    serviceMode?: 'user' | 'none';
    enrollmentIdentity?: ManagedMachineEnrollmentIdentityV1;
    sshPassword?: string;
    identityPrivateKey?: string;
    installRelayRuntime?: boolean;
    promptResolution?: RemoteSshPromptResolution;
}>): SystemTaskSpec {
    const parsedTarget = parseSshTarget(params.sshTarget ?? '');
    const username = String(params.sshUsername ?? parsedTarget.username ?? '').trim();
    const { host, port: writtenPort } = splitSshHostPort(params.sshHost ?? parsedTarget.host);
    const portText = String(params.sshPort ?? '').trim() || writtenPort;
    const target = buildSshTarget({
        username,
        host,
    });
    const port = portText ? Number.parseInt(portText, 10) : Number.NaN;
    const serviceMode = params.serviceMode === 'none' ? 'none' : 'user';
    const passwordRaw = typeof params.sshPassword === 'string' ? params.sshPassword.trim() : '';
    const identityPrivateKeyRaw = typeof params.identityPrivateKey === 'string' ? params.identityPrivateKey.trim() : '';

    return {
        protocolVersion: 1,
        kind: 'remote.ssh.bootstrapMachine.v1',
        params: {
            ssh: {
                target,
                ...(Number.isInteger(port) && port > 0 ? { port } : {}),
                auth: params.sshAuth,
                ...(params.sshAuth === 'keyfile' && params.identityFilePath?.trim()
                    ? { identityFile: params.identityFilePath.trim() }
                    : {}),
                ...(params.sshAuth === 'keyfile' && identityPrivateKeyRaw
                    ? { identityPrivateKey: identityPrivateKeyRaw }
                    : {}),
                ...(params.sshAuth === 'password' && passwordRaw
                    ? { password: passwordRaw }
                    : {}),
                ...(params.sshConfigFilePath?.trim()
                    ? { sshConfigFile: params.sshConfigFilePath.trim() }
                    : {}),
            },
            relay: {
                relayUrl: params.relayUrl.trim(),
                webappUrl: (params.webappUrl ?? params.relayUrl).trim(),
                ...(params.publicRelayUrl?.trim()
                    ? { publicRelayUrl: params.publicRelayUrl.trim() }
                    : {}),
            },
            ...(params.homeTarget ? { homeTarget: params.homeTarget } : {}),
            ...(params.expectedAccountId ? { expectedAccountId: params.expectedAccountId } : {}),
            ...(params.enrollmentIdentity ? { enrollmentIdentity: params.enrollmentIdentity } : {}),
            channel: params.channel,
            serviceMode,
            knownHostsMode: 'app',
            ...(params.installRelayRuntime === true
                ? {
                    relayRuntime: {
                        enabled: true,
                        mode: 'user',
                    },
                }
                : {}),
            ...(hasPromptResolution(params.promptResolution)
                ? { promptResolution: params.promptResolution }
                : {}),
        },
    };
}

function hasPromptResolution(value: RemoteSshPromptResolution | undefined): value is RemoteSshPromptResolution {
    return Boolean(value && (value.hostTrust || value.authApproval));
}
