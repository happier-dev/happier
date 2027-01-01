import { BoundReviewCommentEventSensitiveEnvelopeV1Schema, ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema, openReviewCommentEventSensitiveEnvelopeV1, openReviewCommentSensitiveMigrationSourceV1, bindReviewCommentEventSensitiveEnvelopeV1, reviewCommentEventSensitiveBindingMatchesV1, sealReviewCommentEventSensitiveEnvelopeV1, sealReviewCommentSensitiveEnvelopeV1, splitReviewCommentV1, type BoundReviewCommentEventSensitiveEnvelopeV1, type ReviewCommentAccountEncryptionMigrationInventoryResponseV1, type ReviewCommentSensitiveMigrationSourceV1 } from '@happier-dev/protocol/reviews/comments/content';
import { ReviewCommentEventV1Schema, type ReviewCommentEventV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { isAccountScopedBlobCiphertextForKind, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createRecoverySelectedResealHistoryReader, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import type { StoredJsonContentEnvelope } from '@happier-dev/protocol/storage/storedJsonContentEnvelope';
import { AccountEncryptionMigrationItemReadError } from '@/sync/ops/account/accountEncryptionMigrationItemReadError';

export type ReviewCommentAccountEncryptionMigrationDirectiveInputV1 =
    | Readonly<{ action: 'assert_empty' }>
    | Readonly<{
        action: 'migrate';
        items: readonly Readonly<{
            commentId: string;
            expectedServerRevision: number;
            expectedBodyVersion: number;
            expectedSensitiveSource: ReviewCommentSensitiveMigrationSourceV1;
            targetSensitiveEnvelope: StoredJsonContentEnvelope;
            events: readonly Readonly<{
                eventId: string;
                expectedSensitiveEnvelope:
                    BoundReviewCommentEventSensitiveEnvelopeV1;
                targetSensitiveEnvelope:
                    BoundReviewCommentEventSensitiveEnvelopeV1;
            }>[];
        }>[];
    }>;

function requireTargetMaterial(
    material: AccountScopedContentCryptoMaterial | undefined,
): AccountScopedContentCryptoMaterial {
    if (!material) {
        throw new Error('review_comment_migration_target_material_unavailable');
    }
    return material;
}

function cannotOpen(reason: string): never {
    throw new AccountEncryptionMigrationItemReadError({ kind: 'reviewComment' }, new Error(reason));
}

function requireRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        cannotOpen('review_comment_migration_event_source_unreadable');
    }
    return value as Record<string, unknown>;
}

async function openLegacyEventDetails(params: Readonly<{
    event: ReviewCommentAccountEncryptionMigrationInventoryResponseV1[
        'items'
    ][number]['events'][number]['event'];
    sensitiveEnvelope: BoundReviewCommentEventSensitiveEnvelopeV1;
    openLegacyCiphertext?: (ciphertext: string) => Promise<unknown | null>;
}>): Promise<ReviewCommentEventV1['event']> {
    if (!reviewCommentEventSensitiveBindingMatchesV1({
        event: params.event,
        bound: params.sensitiveEnvelope,
    })) {
        throw new Error('review_comment_migration_event_binding_mismatch');
    }
    const sensitive = params.sensitiveEnvelope.sensitive;
    const raw = sensitive.t === 'plain'
        ? sensitive.v
        : params.openLegacyCiphertext
            ? await params.openLegacyCiphertext(sensitive.c)
            : null;
    if (raw === null) {
        cannotOpen('review_comment_migration_event_source_locked');
    }
    const details = requireRecord(raw);
    const reconstructed = ReviewCommentEventV1Schema.parse({
        ...params.event,
        event: details,
    });
    if (!reviewCommentEventSensitiveBindingMatchesV1({
        event: reconstructed,
        bound: params.sensitiveEnvelope,
    })) {
        throw new Error('review_comment_migration_event_binding_mismatch');
    }
    return reconstructed.event;
}

async function openEventDetails(params: Readonly<{
    item: ReviewCommentAccountEncryptionMigrationInventoryResponseV1[
        'items'
    ][number]['events'][number];
    sourceMaterial?: AccountScopedContentCryptoMaterial;
    readSourceHistory: () => Promise<RecoverySelectedResealHistory | null>;
    openLegacyCiphertext?: (ciphertext: string) => Promise<unknown | null>;
}>): Promise<Readonly<{
    details: ReviewCommentEventV1['event'];
    requestBinding: BoundReviewCommentEventSensitiveEnvelopeV1['binding']['requestBinding'];
}>> {
    const bound = BoundReviewCommentEventSensitiveEnvelopeV1Schema.parse(
        params.item.sensitiveEnvelope,
    );
    if (params.item.sourceLayout === 'legacy_split_v1') {
        return {
            details: await openLegacyEventDetails({
            event: params.item.event,
            sensitiveEnvelope: bound,
            openLegacyCiphertext: params.openLegacyCiphertext,
            }),
            requestBinding: bound.binding.requestBinding,
        };
    }
    const open = (predecessorHistory?: RecoverySelectedResealHistory) => openReviewCommentEventSensitiveEnvelopeV1({
        event: params.item.event,
        bound,
        mode: bound.sensitive.t === 'encrypted' ? 'e2ee' : 'plain',
        material: params.sourceMaterial,
        predecessorHistory,
    });
    let opened = open();
    if (opened.status === 'locked' && opened.reason === 'content_unreadable' && bound.sensitive.t === 'encrypted'
        && isAccountScopedBlobCiphertextForKind({ kind: 'review_comment_event_sensitive', ciphertext: bound.sensitive.c })) {
        const history = await params.readSourceHistory();
        if (history) opened = open(history);
    }
    if (opened.status !== 'available') {
        if (opened.reason !== 'encryption_material_unavailable') cannotOpen(opened.reason);
        throw new Error('review_comment_migration_event_source_locked');
    }
    return {
        details: opened.event.event,
        requestBinding: bound.binding.requestBinding,
    };
}

export async function buildReviewCommentAccountEncryptionMigrationDirective(
    params: Readonly<{
        toMode: 'plain' | 'e2ee';
        inventory: ReviewCommentAccountEncryptionMigrationInventoryResponseV1;
        sourceMaterial?: AccountScopedContentCryptoMaterial;
        targetMaterial?: AccountScopedContentCryptoMaterial;
        targetWritePolicy?: AdmittedAccountWritePolicy;
        readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
        openLegacyCiphertext?: (ciphertext: string) => Promise<unknown | null>;
        randomBytes: (length: number) => Uint8Array;
    }>,
): Promise<ReviewCommentAccountEncryptionMigrationDirectiveInputV1> {
    const inventory =
        ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema.parse(
            params.inventory,
        );
    if (inventory.items.length === 0) {
        return { action: 'assert_empty' };
    }
    const target = params.toMode === 'e2ee' && params.targetWritePolicy
        ? { material: requireTargetMaterial(params.targetMaterial), writePolicy: params.targetWritePolicy }
        : null;
    if (params.toMode === 'e2ee' && !target) throw new Error('review_comment_migration_target_material_unavailable');
    const sourceHistory = createRecoverySelectedResealHistoryReader(params.readPredecessorHistory);
    try {
        const items = [];
        for (const item of inventory.items) {
            const open = (predecessorHistory?: RecoverySelectedResealHistory) => openReviewCommentSensitiveMigrationSourceV1({
                structural: item.structural,
                source: item.sensitiveSource,
                material: params.sourceMaterial,
                openLegacyCiphertext: params.openLegacyCiphertext,
                predecessorHistory,
            });
            let opened = await open();
            if (opened.status === 'locked' && opened.reason === 'content_unreadable' && item.sensitiveSource.layout === 'canonical_v1'
                && item.sensitiveSource.envelope.t === 'encrypted' && isAccountScopedBlobCiphertextForKind({
                    kind: 'review_comment_sensitive', ciphertext: item.sensitiveSource.envelope.c,
                })) {
                const history = await sourceHistory.read();
                if (history) opened = await open(history);
            }
            if (opened.status !== 'available') {
                if (opened.reason !== 'encryption_material_unavailable') cannotOpen(opened.reason);
                throw new Error('review_comment_migration_source_locked');
            }
            const sensitive = splitReviewCommentV1(opened.comment).sensitive;
            const targetSensitiveEnvelope = !target
                ? sealReviewCommentSensitiveEnvelopeV1({
                    structural: item.structural,
                    sensitive,
                    mode: 'plain',
                })
                : sealReviewCommentSensitiveEnvelopeV1({
                    structural: item.structural,
                    sensitive,
                    mode: 'e2ee',
                    ...target,
                    randomBytes: params.randomBytes,
                });
            const events = [];
            for (const sourceEvent of item.events) {
                const openedEvent = await openEventDetails({
                    item: sourceEvent,
                    sourceMaterial: params.sourceMaterial,
                    readSourceHistory: sourceHistory.read,
                    openLegacyCiphertext: params.openLegacyCiphertext,
                });
                const sensitive = !target
                    ? sealReviewCommentEventSensitiveEnvelopeV1({
                        payload: {
                            v: 1,
                            requestBinding: openedEvent.requestBinding,
                            details: openedEvent.details,
                        },
                        mode: 'plain',
                    })
                    : sealReviewCommentEventSensitiveEnvelopeV1({
                        payload: {
                            v: 1,
                            requestBinding: openedEvent.requestBinding,
                            details: openedEvent.details,
                        },
                        mode: 'e2ee',
                        ...target,
                        randomBytes: params.randomBytes,
                    });
                events.push({
                    eventId: sourceEvent.event.eventId,
                    expectedSensitiveEnvelope: sourceEvent.sensitiveEnvelope,
                    targetSensitiveEnvelope:
                        bindReviewCommentEventSensitiveEnvelopeV1({
                            event: sourceEvent.event,
                            requestBinding: openedEvent.requestBinding,
                            sensitive,
                        }),
                });
            }
            items.push({
                commentId: item.structural.id,
                expectedServerRevision: item.structural.serverRevision,
                expectedBodyVersion: item.structural.bodyVersion,
                expectedSensitiveSource: item.sensitiveSource,
                targetSensitiveEnvelope,
                events,
            });
        }
        return { action: 'migrate', items };
    } finally {
        sourceHistory.dispose();
    }
}
