import { isDeepStrictEqual } from 'node:util';
import { isLegacyEncryptedDataKeyEnvelopeV1, parseEncryptedDataKeyEnvelopeV1, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ScheduledArtifactKeyHandoffSchema, verifyScheduledArtifactBindingTag,
    type ScheduledArtifactBinding, type ScheduledArtifactKeyHandoff } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { SESSION_DATA_KEY_NONCE_BYTES, SESSION_DATA_KEY_TAG_BYTES } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { decodeBase64 } from 'privacy-kit';

import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import type { Tx } from '@/storage/inTx';
import { resolveResourceGrantAccessInTx } from '@/app/teams/resourceGrantAccess';
import { openArtifactBlobBytes } from './artifactBlobService';
import { artifactVisibleWhere } from './artifactClassification';
import { artifactGrantStorageAdapter } from './artifactGrantStorageAdapter';
import { readConfiguredGrowthWorkerRecipientPublic } from '@/app/growth/growthWorkerRecipient';

export { ScheduledArtifactKeyHandoffSchema } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
export type { ScheduledArtifactBinding, ScheduledArtifactKeyHandoff } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';

type CustodyFailure = Readonly<{ ok: false; error: 'artifact_not_found' | 'artifact_content_unavailable'
    | 'growth_worker_recipient_unavailable' | 'artifact_recipient_mismatch' | 'artifact_media_too_large' }>;

/** Select encrypted media once through the existing Artifact grant and Account-mode owner. */
export async function admitScheduledArtifactBlobInTx(tx: Tx, handoff: ScheduledArtifactKeyHandoff,
    limits: Readonly<{ maxStoredBytes: number; maxPlaintextBytes: number }>): Promise<
    Readonly<{ ok: true; ownerAccountId: string; storedSizeBytes: number }> | CustodyFailure
> {
    const parsed = ScheduledArtifactKeyHandoffSchema.safeParse(handoff);
    if (!parsed.success) return { ok: false, error: 'artifact_content_unavailable' };
    const { binding } = parsed.data;
    let envelope;
    try { envelope = decodeBase64(handoff.keyEnvelope); }
    catch { return { ok: false, error: 'artifact_content_unavailable' }; }
    if (!isLegacyEncryptedDataKeyEnvelopeV1(envelope)) return { ok: false, error: 'artifact_content_unavailable' };
    const recipient = readConfiguredGrowthWorkerRecipientPublic();
    if (!recipient) return { ok: false, error: 'growth_worker_recipient_unavailable' };
    if (binding.recipientKeyId !== recipient.recipientKeyId) return { ok: false, error: 'artifact_recipient_mismatch' };
    const access = await resolveResourceGrantAccessInTx(tx, artifactGrantStorageAdapter, {
        actorAccountId: binding.requesterAccountId, resourceId: binding.artifactId,
    });
    if (!access) return { ok: false, error: 'artifact_not_found' };
    const personal = access.level === 'owner' || access.matchedGrants.some(grant =>
        grant.kind === 'account' && grant.accountId === binding.requesterAccountId);
    const team = binding.teamId !== null && (access.matchedGrants.some(grant =>
        grant.kind === 'team' && grant.teamId === binding.teamId)
        || await tx.teamGroup.findFirst({ where: { id: { in: access.matchedGrants.flatMap(grant =>
            grant.kind === 'group' && grant.teamGroupId ? [grant.teamGroupId] : []) }, teamId: binding.teamId },
            select: { id: true } }) !== null);
    if (binding.teamId === null ? !personal : !team) return { ok: false, error: 'artifact_not_found' };
    if (access.encryptionMode !== 'e2ee') return { ok: false, error: 'artifact_content_unavailable' };
    const row = await tx.artifact.findFirst({ where: { id: binding.artifactId, ...artifactVisibleWhere },
        select: { accountId: true, currentBlobId: true, bodyVersion: true } });
    if (!row || row.currentBlobId !== binding.blobId || row.bodyVersion !== binding.revision) {
        return { ok: false, error: 'artifact_content_unavailable' };
    }
    const blob = await tx.artifactBlob.findFirst({ where: { id: binding.blobId, artifactId: binding.artifactId,
        encryptionMode: 'e2ee' }, select: { storedSizeBytes: true } });
    if (!blob || blob.storedSizeBytes > BigInt(Number.MAX_SAFE_INTEGER)) {
        return { ok: false, error: 'artifact_content_unavailable' };
    }
    // Both binary writers persist the v0 AES-GCM frame unchanged: version + nonce + payload + tag.
    // The frame is authenticated when the worker opens it; an invalid frame cannot yield larger plaintext.
    const frameOverhead = 1 + SESSION_DATA_KEY_NONCE_BYTES + SESSION_DATA_KEY_TAG_BYTES;
    if (blob.storedSizeBytes < BigInt(frameOverhead)) return { ok: false, error: 'artifact_content_unavailable' };
    if (blob.storedSizeBytes > BigInt(limits.maxStoredBytes)
        || blob.storedSizeBytes - BigInt(frameOverhead) > BigInt(limits.maxPlaintextBytes)) {
        return { ok: false, error: 'artifact_media_too_large' };
    }
    return { ok: true, ownerAccountId: row.accountId, storedSizeBytes: Number(blob.storedSizeBytes) };
}

/** The worker opens only the envelope stored on the admitted occurrence. */
export function openScheduledArtifactKey(input: Readonly<{
    handoff: ScheduledArtifactKeyHandoff;
    expectedBinding: ScheduledArtifactBinding;
    workerRecipientKeyId: string;
    workerSecretKey: Uint8Array;
}>): Uint8Array | null {
    if (!ScheduledArtifactKeyHandoffSchema.safeParse(input.handoff).success
        || input.handoff.binding.recipientKeyId !== input.workerRecipientKeyId
        || !isDeepStrictEqual(input.handoff.binding, input.expectedBinding)) return null;
    let envelope;
    try { envelope = parseEncryptedDataKeyEnvelopeV1(decodeBase64(input.handoff.keyEnvelope)); }
    catch { return null; }
    if (!envelope) return null;
    const key = openEncryptedDataKeyEnvelopeV1({ envelope: envelope.encryptedDataKey,
        recipientSecretKeyOrSeed: input.workerSecretKey });
    return key && verifyScheduledArtifactBindingTag(key, input.handoff.binding, input.handoff.bindingTag) ? key : null;
}

/** Active-job admission precedes this exact byte read; do not re-check the human grant per vendor fetch. */
export async function readAdmittedScheduledArtifactBlob(input: Readonly<{
    ownerAccountId: string;
    artifactId: string;
    blobId: string;
    revision: number;
}>): Promise<Readonly<{ ok: true; ciphertext: Uint8Array }> | CustodyFailure> {
    return captureReadSnapshot({
        capture: async tx => {
            const artifact = await tx.artifact.findFirst({ where: { id: input.artifactId,
                accountId: input.ownerAccountId, ...artifactVisibleWhere },
                select: { currentBlobId: true, bodyVersion: true } });
            if (!artifact) return { ok: false as const, error: 'artifact_not_found' as const };
            const head = artifact.currentBlobId === input.blobId && artifact.bodyVersion === input.revision;
            if (!head && !await tx.artifactRevision.findFirst({ where: { artifactId: input.artifactId,
                blobId: input.blobId, bodyVersion: input.revision }, select: { bodyVersion: true } })) {
                return { ok: false as const, error: 'artifact_content_unavailable' as const };
            }
            const blob = await tx.artifactBlob.findFirst({ where: { id: input.blobId,
                artifactId: input.artifactId, encryptionMode: 'e2ee' } });
            return blob ? { ok: true as const, blob } : { ok: false as const, error: 'artifact_content_unavailable' as const };
        },
        materialize: async captured => captured.ok
            ? { ok: true as const, ciphertext: await openArtifactBlobBytes(input.ownerAccountId, captured.blob) }
            : captured,
    });
}
