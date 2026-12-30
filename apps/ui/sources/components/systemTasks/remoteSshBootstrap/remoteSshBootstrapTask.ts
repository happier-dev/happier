import type { ResolvedHomeTarget } from '@happier-dev/cli-common/homeTarget';
import type { SystemTaskResult, SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import { HomeConnectionDescriptorV1Schema, type HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import type { ManagedMachineEnrollmentIdentityV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { SystemTaskRunState, SystemTaskRunner } from '../types';
import { resolvePreferredPublicReleaseRingLabelForCurrentApp } from '@/sync/runtime/resolvePublicReleaseRing';
import { adoptHomeProfile, type ServerProfile } from '@/sync/domains/server/serverProfiles';
import { buildRemoteSshManageHostSystemTaskSpec } from '../specs/remoteSsh/buildRemoteSshManageHostSystemTaskSpec';
import { buildRemoteSshBootstrapMachineSystemTaskSpec, type RemoteSshPromptResolution } from './buildRemoteSshBootstrapMachineSystemTaskSpec';
import type { RemoteSshBootstrapFormState, RemoteSshBootstrapPrompt } from './useRemoteSshBootstrapTask';

export type RemoteSshTaskTarget = Readonly<{
    runner: SystemTaskRunner; relayUrl: string; homeTarget?: ResolvedHomeTarget; expectedAccountId?: string;
    webappUrl?: string; publicRelayUrl?: string; serviceMode?: 'user' | 'none';
    enrollmentIdentity?: ManagedMachineEnrollmentIdentityV1;
    intent?: 'machineSetup' | 'personalHome.create';
    signInInvokingApp?: boolean;
    startSpec?: (spec: SystemTaskSpec) => Promise<string>;
}>;

/**
 * Saves the Personal Home a finished set-up over SSH made, as that server described it. Its main address is that
 * server's own loopback, so the description is what reaches it from here. Null when the task made no Home.
 */
export async function adoptCreatedPersonalHome(result: SystemTaskResult | null | undefined, suggestedName?: string): Promise<ServerProfile | null> {
    const data = result?.ok ? result.data : null;
    const personalHome = data && typeof data === 'object' && 'personalHome' in data ? data.personalHome : null;
    if (!personalHome || typeof personalHome !== 'object' || !('descriptor' in personalHome)) return null;
    return await adoptCreatedPersonalHomeDescriptor(HomeConnectionDescriptorV1Schema.parse(personalHome.descriptor), suggestedName);
}

export async function adoptCreatedPersonalHomeDescriptor(
    descriptor: HomeConnectionDescriptorV1,
    suggestedName?: string,
    signal?: AbortSignal,
): Promise<ServerProfile> {
    return await adoptHomeProfile({
        descriptor, source: 'manual', preserveUserLabel: true, descriptorAuthority: 'current_connection_observation',
        ...(suggestedName ? { suggestedName } : {}),
    }, signal);
}

/** One imperative task producer for the hook and the Action client. */
export async function startRemoteSshBootstrapTask(options: RemoteSshTaskTarget, form: RemoteSshBootstrapFormState, promptResolution: RemoteSshPromptResolution = {}): Promise<string> {
    const channel = resolvePreferredPublicReleaseRingLabelForCurrentApp();
    const ssh = { sshUsername: form.sshUsername, sshHost: form.sshHost, sshPort: form.sshPort, sshAuth: form.sshAuth,
        sshPassword: form.sshPassword, identityFilePath: form.identityFilePath, sshConfigFilePath: form.sshConfigFilePath,
        identityPrivateKey: form.sshAuth === 'keyfile' ? form.identityPrivateKey : undefined };
    const startSpec = options.startSpec ?? ((spec: SystemTaskSpec) => options.runner.start(spec));
    return startSpec(options.intent === 'personalHome.create'
        ? buildRemoteSshManageHostSystemTaskSpec({ ...ssh, action: 'personalHome.create', channel,
            relayRuntime: { channel, mode: 'user' }, enrollInvokingClient: true, serviceMode: 'none',
            signInInvokingApp: options.signInInvokingApp })
        : buildRemoteSshBootstrapMachineSystemTaskSpec({ ...ssh, relayUrl: options.relayUrl, webappUrl: options.webappUrl,
            publicRelayUrl: options.publicRelayUrl, homeTarget: options.homeTarget, serviceMode: options.serviceMode,
            enrollmentIdentity: options.enrollmentIdentity, expectedAccountId: options.expectedAccountId,
            channel, installRelayRuntime: form.installRelayRuntime, promptResolution }));
}

/** Preserves native live responses and desktop prompt-resolution restarts. */
export async function continueRemoteSshBootstrapTask(params: Readonly<{
    options: RemoteSshTaskTarget; form: RemoteSshBootstrapFormState; taskId: string;
    snapshot: SystemTaskRunState | null; prompt: RemoteSshBootstrapPrompt;
    resolution: RemoteSshPromptResolution; accept?: boolean;
}>): Promise<Readonly<{ taskId: string; resolution: RemoteSshPromptResolution }>> {
    const { options, form, taskId, snapshot, prompt } = params;
    const accepted = params.accept ?? true;
    if (prompt.kind === 'ssh.password' || prompt.kind === 'administrator.establish') throw new Error('Secret prompts require their transient response owner.');
    if (prompt.kind === 'daemon.replaceRemoteBackgroundServices' || prompt.kind === 'releaseChannel.switchDefaultForSetup') {
        await options.runner.respond(taskId, prompt.kind === 'daemon.replaceRemoteBackgroundServices'
            ? { replaceExistingServices: accepted } : { switchDefaultReleaseChannel: accepted });
        return { taskId, resolution: params.resolution };
    }
    if (!accepted) {
        await options.runner.cancel(taskId);
        return { taskId, resolution: params.resolution };
    }
    // A waiting task takes the answer itself. Starting it again would make a new sign-in key on that computer and ask again.
    if (snapshot?.result == null) {
        await options.runner.respond(taskId, prompt.kind === 'auth.approveRemoteProvisioning' ? { approved: true } : { trusted: true });
        return { taskId, resolution: params.resolution };
    }
    const resolution: RemoteSshPromptResolution = prompt.kind === 'auth.approveRemoteProvisioning'
        ? { ...params.resolution, ...(prompt.publicKey ? { authApproval: { publicKey: prompt.publicKey } } : {}) }
        : { ...params.resolution, hostTrust: { kind: prompt.kind, fingerprint: prompt.fingerprint,
            ...(prompt.kind === 'ssh.replaceHostKey' ? { existingFingerprint: prompt.existingFingerprint } : {}) } };
    return { taskId: await startRemoteSshBootstrapTask(options, form, resolution), resolution };
}
