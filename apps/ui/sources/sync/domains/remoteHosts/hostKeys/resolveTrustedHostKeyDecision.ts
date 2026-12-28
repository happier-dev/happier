import { resolveSshHostTrust } from '@happier-dev/protocol/ssh/hostTrust';
import type { NativeSshHostKeyPromptEvent, NativeSshHostKeyVerification } from '@happier-dev/ssh-native';

import type { RemoteHostTrustedHostKeyLookup, RemoteHostTrustedHostKeyRecord, RemoteHostTrustedHostKeyStore } from './model';

export type RemoteHostTrustedHostKeyDecision =
    | Readonly<{
        action: 'accept';
        verification: NativeSshHostKeyVerification;
    }>
    | Readonly<{
        action: 'prompt';
        promptKind: 'ssh.trustHost' | 'ssh.replaceHostKey';
        existingFingerprintSha256?: string;
    }>;

export function resolveTrustedHostKeyDecision(params: Readonly<{
    event: Readonly<{
        host: string;
        port: number;
        algorithm: string;
        fingerprintSha256: string;
    }>;
    trusted: RemoteHostTrustedHostKeyRecord | null;
}>): RemoteHostTrustedHostKeyDecision {
    const trust = resolveSshHostTrust({
        host: params.event.host,
        port: params.event.port,
        algorithm: params.event.algorithm,
        fingerprintSha256: params.event.fingerprintSha256,
        trusted: params.trusted
            ? {
                host: params.trusted.hostLower,
                port: params.trusted.port,
                algorithm: params.trusted.algorithm,
                fingerprintSha256: params.trusted.fingerprintSha256,
            }
            : null,
    });

    if (trust.status === 'trusted') {
        return {
            action: 'accept',
            verification: {
                decision: 'accept-once',
                fingerprintSha256: params.event.fingerprintSha256,
            },
        };
    }

    return {
        action: 'prompt',
        promptKind: trust.promptKind,
        ...(trust.existingFingerprintSha256
            ? { existingFingerprintSha256: trust.existingFingerprintSha256 }
            : {}),
    };
}

export function resolveNativeSshHostKeyPrompt(
    event: NativeSshHostKeyPromptEvent,
    store: RemoteHostTrustedHostKeyStore | null,
): Readonly<{ action: 'accept'; verification: NativeSshHostKeyVerification; lookup: RemoteHostTrustedHostKeyLookup }>
    | Readonly<{ action: 'prompt'; event: NativeSshHostKeyPromptEvent }> {
    if (!store) return { action: 'prompt', event };
    const { host, port, algorithm } = event;
    const lookup = { host, port, algorithm };
    const decision = resolveTrustedHostKeyDecision({ event, trusted: store.get(lookup) });
    if (decision.action === 'accept') return { ...decision, lookup };
    return {
        action: 'prompt',
        event: decision.promptKind === 'ssh.replaceHostKey'
            ? { ...event, status: 'changed', existingFingerprintSha256: decision.existingFingerprintSha256 ?? event.existingFingerprintSha256 }
            : event,
    };
}
