import { createHash, randomUUID } from 'node:crypto';

import tweetnacl from 'tweetnacl';

import { createPluginInstallationManifestPublisherSigningInputV1, stringifyPluginInstallationManifestCanonicalJsonV1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { readCurrentMachineInstallation } from '@/daemon/identity/currentMachineInstallation';

export type CreatePluginInstallationPublisherHeader = (request: Readonly<{
    method: 'GET' | 'POST';
    path: string;
    body: unknown;
}>) => Promise<string | null> | string | null;

function encodePublisherHeader(value: unknown): string {
    return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

/** The installation's own signing identity; a holder that already decoded its key passes the bytes. */
type PublisherSigningIdentity = Readonly<{ installationId: string; privateKey: string | Uint8Array }>;

const decodedPrivateKeys = new WeakMap<PublisherSigningIdentity, Readonly<{ raw: string; bytes: Uint8Array }>>();

function decodeIdentityPrivateKey(identity: PublisherSigningIdentity): Uint8Array {
    if (typeof identity.privateKey !== 'string') return identity.privateKey;
    const cached = decodedPrivateKeys.get(identity);
    if (cached && cached.raw === identity.privateKey) {
        return cached.bytes;
    }
    const bytes = decodeBase64(identity.privateKey, 'base64url');
    if (bytes.length !== tweetnacl.sign.secretKeyLength) {
        throw new Error(`Invalid plugin installation publisher private key length: expected ${tweetnacl.sign.secretKeyLength} bytes`);
    }
    decodedPrivateKeys.set(identity, { raw: identity.privateKey, bytes });
    return bytes;
}

export function signPluginInstallationPublisherHeader(params: Readonly<{
    identity: PublisherSigningIdentity;
    machineId: string;
    path: string;
    body: unknown;
    method?: 'GET' | 'POST';
}>): string {
    const proof = {
        v: 1 as const,
        alg: 'ed25519-machine-installation-v1' as const,
        machineId: params.machineId,
        installationId: params.identity.installationId,
        issuedAt: Date.now(),
        nonce: randomUUID(),
        method: params.method ?? 'POST',
        path: params.path,
        bodySha256Base64Url: createHash('sha256')
            .update(stringifyPluginInstallationManifestCanonicalJsonV1(params.body ?? null))
            .digest('base64url'),
        signatureBase64Url: '',
    };
    const signingInput = createPluginInstallationManifestPublisherSigningInputV1({
        proof: {
            v: proof.v,
            alg: proof.alg,
            machineId: proof.machineId,
            installationId: proof.installationId,
            issuedAt: proof.issuedAt,
            nonce: proof.nonce,
            method: proof.method,
            path: proof.path,
            bodySha256Base64Url: proof.bodySha256Base64Url,
        },
    });
    const privateKey = decodeIdentityPrivateKey(params.identity);
    return encodePublisherHeader({
        proof: {
            ...proof,
            signatureBase64Url: Buffer.from(tweetnacl.sign.detached(signingInput, privateKey)).toString('base64url'),
        },
    });
}

export async function createDefaultPluginInstallationPublisherHeader(
    request: Parameters<CreatePluginInstallationPublisherHeader>[0],
): Promise<string | null> {
    const current = await readCurrentMachineInstallation();
    if (!current) {
        return null;
    }
    return signPluginInstallationPublisherHeader({
        identity: current.identity,
        machineId: current.machineId,
        method: request.method,
        path: request.path,
        body: request.body,
    });
}
