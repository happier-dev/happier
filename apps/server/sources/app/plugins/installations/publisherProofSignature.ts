import { createHash } from 'node:crypto';

import { verifyMachineInstallationStatement } from '@happier-dev/protocol/machines/identity/installationSignature';
import {
    createPluginInstallationManifestPublisherSigningInputV1,
    PluginInstallationManifestPublisherHeaderV1Schema,
    stringifyPluginInstallationManifestCanonicalJsonV1,
    type PluginInstallationManifestPublisherProofV1,
} from '@happier-dev/protocol/plugins/installations/manifests';

const DEFAULT_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_MAX_AGE_MS = 5 * 60_000;
const DEFAULT_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_CLOCK_SKEW_MS = 60_000;

function readPositiveIntegerEnv(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function resolvePluginInstallationPublisherProofExpiresAt(
    proof: Pick<PluginInstallationManifestPublisherProofV1, 'issuedAt'>,
): Date {
    const maxAgeMs = readPositiveIntegerEnv(
        'HAPPIER_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_MAX_AGE_MS',
        DEFAULT_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_MAX_AGE_MS,
    );
    return new Date(proof.issuedAt + maxAgeMs);
}

export function isPluginInstallationPublisherProofFresh(
    proof: Pick<PluginInstallationManifestPublisherProofV1, 'issuedAt'>,
    now = Date.now(),
): boolean {
    const clockSkewMs = readPositiveIntegerEnv(
        'HAPPIER_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_CLOCK_SKEW_MS',
        DEFAULT_PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_PROOF_CLOCK_SKEW_MS,
    );
    const expiresAt = resolvePluginInstallationPublisherProofExpiresAt(proof);
    return proof.issuedAt <= now + clockSkewMs && now <= expiresAt.getTime();
}

export function parseEncodedPluginInstallationPublisherProof(raw: string) {
    try {
        const decoded = Buffer.from(raw, 'base64url').toString('utf8');
        return PluginInstallationManifestPublisherHeaderV1Schema.safeParse(JSON.parse(decoded)).data ?? null;
    } catch {
        return null;
    }
}

export function createPublisherBodyHash(body: unknown): string {
    return createHash('sha256')
        .update(stringifyPluginInstallationManifestCanonicalJsonV1(body ?? null))
        .digest('base64url');
}

export function verifyPluginInstallationPublisherSignature(
    { signatureBase64Url, ...proof }: PluginInstallationManifestPublisherProofV1,
    publicKey: Uint8Array,
): boolean {
    return verifyMachineInstallationStatement(createPluginInstallationManifestPublisherSigningInputV1({ proof }), signatureBase64Url, publicKey);
}
