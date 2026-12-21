import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { SystemTaskExecutionError, type parseRemoteBootstrapMachineParams } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';

import { approveTerminalPairing } from '@/auth/terminal/approveTerminalPairing';
import { TokenStorage, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { buildHomeConnectionDescriptorForProfile, getServerProfileById, listServerProfiles } from '@/sync/domains/server/serverProfiles';
import { createServerUrlComparableKey } from '@/sync/domains/server/url/serverUrlCanonical';
import { t } from '@/text';

import { resolveHomeEnrollmentTransport } from './homeEnrollmentTransport';

type RemoteBootstrapMachineParams = ReturnType<typeof parseRemoteBootstrapMachineParams>;

function readRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}

function decodeTerminalPublicKey(value: string): Uint8Array {
    try {
        return decodeBase64(value, 'base64url');
    } catch {
        return decodeBase64(value, 'base64');
    }
}

function readNativePairingContext(value: unknown): Readonly<{
    secret: Uint8Array;
    createdAtMs: number;
    expiresAtMs: number;
}> {
    const record = readRecord(value);
    const keys = Object.keys(record).sort();
    if (keys.length !== 3 || keys.join(',') !== 'createdAtMs,expiresAtMs,secretB64Url') {
        throw new SystemTaskExecutionError(
            'native_ssh_terminal_pairing_context_required',
            'Native SSH pairing requires the authenticated v3 context from the remote auth request.',
        );
    }
    const secretB64Url = typeof record.secretB64Url === 'string' ? record.secretB64Url : '';
    const createdAtMs = record.createdAtMs;
    const expiresAtMs = record.expiresAtMs;
    let secret: Uint8Array;
    try {
        secret = decodeBase64(secretB64Url, 'base64url');
    } catch {
        secret = new Uint8Array();
    }
    if (
        secret.length !== 32
        || encodeBase64(secret, 'base64url') !== secretB64Url
        || typeof createdAtMs !== 'number'
        || !Number.isSafeInteger(createdAtMs)
        || createdAtMs < 0
        || typeof expiresAtMs !== 'number'
        || !Number.isSafeInteger(expiresAtMs)
        || expiresAtMs <= createdAtMs
        || Date.now() > expiresAtMs
    ) {
        throw new SystemTaskExecutionError(
            'native_ssh_terminal_pairing_context_invalid',
            'The remote authenticated terminal pairing context is malformed or expired.',
        );
    }
    return { secret, createdAtMs, expiresAtMs };
}

function resolveNativeApprovalTarget(parsed: Pick<RemoteBootstrapMachineParams, 'homeTarget' | 'relay'>): Readonly<{
    endpointUrl: string;
    credentialUrl: string;
    profileId: string;
    homeServerIdentityId: string;
    descriptor: HomeConnectionDescriptorV1;
}> {
    if (parsed.homeTarget) {
        const descriptor = parsed.homeTarget.descriptor;
        const profileId = parsed.homeTarget.profileId;
        const homeServerIdentityId = parsed.homeTarget.homeServerIdentityId;
        if (!descriptor || !profileId || !homeServerIdentityId) {
            throw new SystemTaskExecutionError(
                'native_ssh_local_approval_target_unavailable',
                'Native SSH bootstrap requires an identity-bearing saved Home target for local approval.',
            );
        }
        const profile = getServerProfileById(profileId);
        if (!profile || profile.serverIdentityId?.trim() !== homeServerIdentityId) {
            throw new SystemTaskExecutionError(
                'native_ssh_local_approval_target_mismatch',
                'The selected Home profile no longer matches the resolved Home target.',
            );
        }
        return {
            endpointUrl: parsed.homeTarget.applicationUrl,
            credentialUrl: parsed.homeTarget.applicationUrl,
            profileId,
            homeServerIdentityId,
            descriptor,
        };
    }

    // Compatibility/manual URL tasks predate the identity-bearing target. They
    // may resolve one already-known local profile, but cannot supply identity.
    const endpointUrl = parsed.relay.relayUrl.trim();
    const credentialUrl = parsed.relay.publicRelayUrl?.trim() || endpointUrl;
    const credentialKey = createServerUrlComparableKey(credentialUrl);
    const matches = credentialKey
        ? listServerProfiles().filter((profile) => (
            createServerUrlComparableKey(profile.serverUrl) === credentialKey
            || createServerUrlComparableKey(profile.canonicalServerUrl ?? '') === credentialKey
            || createServerUrlComparableKey(profile.publicServerUrl ?? '') === credentialKey
        ))
        : [];
    const identities = [...new Set(matches.map((profile) => (
        profile.serverIdentityId?.trim()
    )).filter((identity): identity is string => Boolean(identity)))];
    if (!endpointUrl || identities.length !== 1) {
        throw new SystemTaskExecutionError(
            'native_ssh_local_approval_target_unavailable',
            'Native SSH bootstrap could not resolve one exact Home credential target.',
        );
    }
    const matchedProfile = matches.find((profile) => profile.serverIdentityId?.trim() === identities[0]);
    const descriptor = matchedProfile
        ? buildHomeConnectionDescriptorForProfile(matchedProfile)
        : null;
    if (!matchedProfile || !descriptor) {
        throw new SystemTaskExecutionError(
            'native_ssh_local_approval_target_unavailable',
            'Native SSH bootstrap could not resolve a verified Home connection descriptor.',
        );
    }
    return {
        endpointUrl,
        credentialUrl,
        profileId: matchedProfile.id,
        homeServerIdentityId: descriptor.homeServerIdentityId,
        descriptor,
    };
}

export async function approveRemoteMachinePairing(params: Readonly<{
    publicKey: string;
    homeServerIdentityId: string;
    pairing?: unknown;
    supportsTokenOnly?: boolean;
    /** Home relayed this pairing instead of the approver reading it over its own SSH channel. */
    relayedByHome?: true;
    /** An admitted Account operation retains its captured credentials through ordinary pairing. */
    credentials?: AuthCredentials;
    signal?: AbortSignal;
    parsed: Pick<RemoteBootstrapMachineParams, 'homeTarget' | 'relay'>;
}>): Promise<void> {
    const target = resolveNativeApprovalTarget(params.parsed);
    if (params.homeServerIdentityId.trim() !== target.homeServerIdentityId) {
        throw new SystemTaskExecutionError(
            'native_ssh_local_approval_target_mismatch',
            'The remote authentication request belongs to a different Home identity.',
        );
    }
    const credentials = params.credentials ?? await TokenStorage.getCredentialsForServerUrl(
        target.credentialUrl,
        { serverId: target.profileId },
    );
    if (!credentials) {
        throw new SystemTaskExecutionError(
            'native_ssh_local_approval_unauthenticated',
            'Native SSH bootstrap cannot approve remote account pairing because this device is not signed in.',
        );
    }

    const publicKey = decodeTerminalPublicKey(params.publicKey);
    const pairing = readNativePairingContext(params.pairing);
    const transportResolution = await resolveHomeEnrollmentTransport(target.descriptor);
    if (!transportResolution.ok) {
        throw new SystemTaskExecutionError(
            'native_ssh_local_approval_target_unavailable',
            `Native SSH bootstrap could not acquire its Home transport: ${transportResolution.reason}`,
        );
    }
    let result: Awaited<ReturnType<typeof approveTerminalPairing>>;
    try {
        result = await approveTerminalPairing({
            target: transportResolution.transport,
            requesterPublicKey: publicKey,
            pairingContext: pairing,
            targetCredentials: credentials,
            supportsTokenOnly: params.supportsTokenOnly === true,
            ...(params.relayedByHome ? { relayedByHome: true } : {}),
            ...(params.signal ? { signal: params.signal } : {}),
        });
    } finally {
        await transportResolution.transport.close();
    }
    if (result === 'plain_pairing_disabled') {
        throw new SystemTaskExecutionError(result, t('modals.terminalPlainPairingDisabled'));
    }
    if (result === 'not_found') {
        throw new SystemTaskExecutionError(
            'native_ssh_local_approval_not_found',
            'Native SSH bootstrap could not find the remote account pairing request.',
        );
    }
}
