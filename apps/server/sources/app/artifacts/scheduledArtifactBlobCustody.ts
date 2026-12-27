import { isDeepStrictEqual } from 'node:util';
import { decodeEncryptedDataKeyEnvelopeV1Base64, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ScheduledArtifactKeyHandoffSchema, ScheduledArtifactMediaHandoffSchema, scheduledMediaWorkerRecipientTag, verifyScheduledArtifactBindingTag,
    type ScheduledArtifactBinding, type ScheduledArtifactKeyHandoff, type ScheduledArtifactMediaHandoff,
    type ScheduledMediaWorkerRecipientTag } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { SESSION_DATA_KEY_NONCE_BYTES, SESSION_DATA_KEY_TAG_BYTES } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';

import { captureReadSnapshot } from '@/storage/captureReadSnapshot';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { resolveResourceGrantAccessFromFacts, resolveResourceGrantContributedAccessFromFacts } from '@/app/teams/resourceGrantAccess';
import { openArtifactBlobBytes } from './artifactBlobService';
import { artifactVisibleWhere } from './artifactClassification';
import { artifactGrantStorageAdapter } from './artifactGrantStorageAdapter';
import { openArtifactStoredContentBytes } from './artifactStoredContent';
import { readConfiguredGrowthWorkerRecipientPublic, type GrowthWorkerRecipientSecret } from '@/app/growth/growthWorkerRecipient';

export { ScheduledArtifactKeyHandoffSchema, ScheduledArtifactMediaHandoffSchema } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
export type { ScheduledArtifactBinding, ScheduledArtifactKeyHandoff } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';

type CustodyFailure = Readonly<{ ok: false; error: 'artifact_not_found' | 'artifact_content_unavailable'
    | 'growth_worker_recipient_unavailable' | 'artifact_recipient_mismatch' | 'artifact_media_too_large' }>;

/** Select media once through the existing Artifact grant and Account-mode owner. */
export async function admitScheduledArtifactBlobInTx(tx: Tx, handoff: ScheduledArtifactMediaHandoff,
    limits: Readonly<{ maxStoredBytes: number; maxPlaintextBytes: number }>): Promise<
    Readonly<{ ok: true; ownerAccountId: string; storedSizeBytes: number }> | CustodyFailure
> {
    const parsed = ScheduledArtifactMediaHandoffSchema.safeParse(handoff);
    if (!parsed.success) return { ok: false, error: 'artifact_content_unavailable' };
    const media = parsed.data;
    const { binding } = media;
    const plain = 'custody' in media;
    if (!plain) {
        if (readEncryptedDataKeyEnvelopeV1Base64Tag(media.keyEnvelope) !== scheduledMediaWorkerRecipientTag) {
            return { ok: false, error: 'artifact_content_unavailable' };
        }
        const recipient = readConfiguredGrowthWorkerRecipientPublic();
        if (!recipient) return { ok: false, error: 'growth_worker_recipient_unavailable' };
        if (binding.recipientKeyId !== recipient.recipientKeyId) return { ok: false, error: 'artifact_recipient_mismatch' };
    }
    const facts = await artifactGrantStorageAdapter.readAccessFactsInTx(tx, binding.artifactId, binding.requesterAccountId);
    if (!facts) return { ok: false, error: 'artifact_not_found' };
    const access = binding.teamId === null
        ? resolveResourceGrantAccessFromFacts(facts, binding.requesterAccountId)
        : resolveResourceGrantContributedAccessFromFacts(facts, binding.requesterAccountId);
    if (!access) return { ok: false, error: 'artifact_not_found' };
    const personal = access.level === 'owner' || access.matchedGrants.some(grant =>
        grant.kind === 'account' && grant.accountId === binding.requesterAccountId);
    let team = false;
    if (binding.teamId !== null) {
        if (access.matchedGrants.some(grant => grant.kind === 'team' && grant.teamId === binding.teamId)) {
            team = true;
        } else {
            const matchedGroupIds = [...new Set(access.matchedGrants.flatMap(grant =>
                grant.kind === 'group' && grant.teamGroupId ? [grant.teamGroupId] : []))];
            for (const ids of portableQueryChunks({ values: matchedGroupIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                const found = await tx.teamGroup.findFirst({
                    where: { id: { in: [...ids] }, teamId: binding.teamId },
                    select: { id: true },
                });
                if (found !== null) {
                    team = true;
                    break;
                }
            }
        }
    }
    if (binding.teamId === null ? !personal : !team) return { ok: false, error: 'artifact_not_found' };
    if (facts.encryptionMode !== (plain ? 'plain' : 'e2ee')) return { ok: false, error: 'artifact_content_unavailable' };
    const row = await tx.artifact.findFirst({ where: { id: binding.artifactId, ...artifactVisibleWhere },
        select: { accountId: true, currentBlobId: true, bodyVersion: true, body: true, dataEncryptionKey: true } });
    if (!row || row.accountId == null || row.currentBlobId !== binding.blobId || row.bodyVersion !== binding.revision) {
        return { ok: false, error: 'artifact_content_unavailable' };
    }
    const blob = await tx.artifactBlob.findFirst({ where: { id: binding.blobId, artifactId: binding.artifactId,
        encryptionMode: plain ? 'plain' : 'e2ee' }, select: { storedSizeBytes: true } });
    if (!blob || blob.storedSizeBytes > BigInt(Number.MAX_SAFE_INTEGER)) {
        return { ok: false, error: 'artifact_content_unavailable' };
    }
    let plaintextSizeBytes: bigint;
    if (plain) {
        const openedBody = openArtifactStoredContentBytes({ accountId: row.accountId,
            artifactId: binding.artifactId, mode: 'plain', field: 'body', dataEncryptionKey: row.dataEncryptionKey,
            content: row.body });
        const plainBody = openedBody ? decodePlainArtifactStoredContent(Buffer.from(openedBody).toString('base64')) : null;
        const plainReference = plainBody && typeof plainBody === 'object' && 'body' in plainBody
            ? ArtifactBlobReferenceV1Schema.safeParse(plainBody.body) : null;
        if (!plainReference?.success || plainReference.data.blobId !== binding.blobId) {
            return { ok: false, error: 'artifact_content_unavailable' };
        }
        plaintextSizeBytes = BigInt(plainReference.data.sizeBytes);
    } else {
        // E2EE binary writes retain the v0 AES-GCM frame. The worker authenticates it before publication.
        const frameOverhead = BigInt(1 + SESSION_DATA_KEY_NONCE_BYTES + SESSION_DATA_KEY_TAG_BYTES);
        if (blob.storedSizeBytes < frameOverhead) return { ok: false, error: 'artifact_content_unavailable' };
        plaintextSizeBytes = blob.storedSizeBytes - frameOverhead;
    }
    if (blob.storedSizeBytes > BigInt(limits.maxStoredBytes) || plaintextSizeBytes > BigInt(limits.maxPlaintextBytes)) {
        return { ok: false, error: 'artifact_media_too_large' };
    }
    return { ok: true, ownerAccountId: row.accountId, storedSizeBytes: Number(blob.storedSizeBytes) };
}

/** The worker opens only the envelope stored on the admitted occurrence. */
export async function openScheduledArtifactKey(input: Readonly<{
    handoff: ScheduledArtifactKeyHandoff;
    expectedBinding: ScheduledArtifactBinding;
    readWorkerRecipient: (tag: ScheduledMediaWorkerRecipientTag) => Promise<GrowthWorkerRecipientSecret | null>;
}>): Promise<Uint8Array | null> {
    if (!ScheduledArtifactKeyHandoffSchema.safeParse(input.handoff).success
        || !isDeepStrictEqual(input.handoff.binding, input.expectedBinding)) return null;
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(input.handoff.keyEnvelope);
    if (!envelope) return null;
    const tag = envelope[0];
    if (tag !== ENCRYPTED_DATA_KEY_LEGACY_TAG && tag !== ENCRYPTED_DATA_KEY_OTHER_TAG) return null;
    const worker = await input.readWorkerRecipient(tag);
    if (!worker || worker.tag !== tag || input.handoff.binding.recipientKeyId !== worker.recipientKeyId) return null;
    const key = worker.tag === ENCRYPTED_DATA_KEY_LEGACY_TAG
        ? openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: worker.secretKey })
        : openEncryptedDataKeyEnvelopeV1({ envelope, recipient: worker.recipient, kem: await loadXWingDraft11(), purpose: 'artifact' });
    return key && verifyScheduledArtifactBindingTag(key, input.handoff.binding, input.handoff.bindingTag) ? key : null;
}

/** Active-job admission precedes this exact byte read; do not re-check the human grant per vendor fetch. */
export async function readAdmittedScheduledArtifactBlob(input: Readonly<{
    ownerAccountId: string;
    artifactId: string;
    blobId: string;
    revision: number;
    encryptionMode?: 'plain' | 'e2ee';
}>): Promise<Readonly<{ ok: true; ciphertext: Uint8Array }> | Readonly<{ ok: true; plaintext: Uint8Array }> | CustodyFailure> {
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
                artifactId: input.artifactId, encryptionMode: input.encryptionMode ?? 'e2ee' } });
            return blob ? { ok: true as const, blob } : { ok: false as const, error: 'artifact_content_unavailable' as const };
        },
        materialize: async captured => {
            if (!captured.ok) return captured;
            const bytes = await openArtifactBlobBytes(input.ownerAccountId, captured.blob);
            return input.encryptionMode === 'plain'
                ? { ok: true as const, plaintext: bytes }
                : { ok: true as const, ciphertext: bytes };
        },
    });
}
