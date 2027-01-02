import { encodeArtifactRevisionDetailsFrameV1, readArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { buildAccountEncryptionTodosDirective } from './buildAccountEncryptionTodosDirective';
import { AccountEncryptionMigrateArtifactsDirectiveSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { gcm } from '@noble/ciphers/aes.js';
import * as nativeEncryption from 'rn-encryption';
import { buildTaskAddressKeyV1 } from '@happier-dev/protocol/todos/taskResourceV1';
import { admitItemRecipientsV1, buildItemSharesKvKeyV1, emptyItemSharesV1, ItemSharesV1Schema, type ItemSharesV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { createE2eeAccountScopedStorageFixture, PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { openManagedMachinePresetRecipientProjectionWithDataKeyV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { makeSignedAccountResourceRecipient, saveAccountResourceRecipientTestHome } from '@/dev/testkit/harness/accountResourceRecipient';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { describe, expect, it, vi } from 'vitest';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { HappyError } from '@/utils/errors/errors';
import { createHash, randomBytes } from 'node:crypto';
import { ed25519, x25519 } from '@noble/curves/ed25519';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { ArtifactBlobStoredContentV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    decodePlainArtifactStoredContent,
    encodePlainArtifactStoredContent} from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    computeContentPublicKeyFingerprint} from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import {
    createAccountScopedCryptoMaterialSnapshotV1} from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createUiTaskResourceCrypto } from '@/sync/encryption/taskResourceCrypto';
import { openDiscussionArtifactWrappedKeyV1 } from '@happier-dev/protocol/discussions/taskKeys';
import { createUiAccountKvCipher } from '@/sync/encryption/accountKvCipher';
import {
    convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1} from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import {
    openSessionOwnerMetadataEnvelopeV1,
    computeSessionKeyDigestV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import {
    projectSessionDisplayV1,
    sealSessionSharedDisplayEnvelopeV1,
    sealSessionOwnerDisplayEnvelopeV1,
    openSessionOwnerDisplayEnvelopeV1} from '@happier-dev/protocol/sessions';
import {
    signAccountContentKeyBindingV1} from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import {
    sealEncryptedDataKeyEnvelopeV1,
    openEncryptedDataKeyEnvelopeV1} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { encodeBase64 } from '@/encryption/base64';
import { openResourceDataKey } from '@/sync/encryption/resourceDataKey';
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES, ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import {
    WorkflowDefinitionArtifactHeaderV1Schema} from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import {
    workflowDefinitionArtifactSharingAdapterV1,
} from '@happier-dev/protocol/artifacts/artifactSharingV1';
import {
    openPrivateLabelV1,
    projectPrivateLabelForRecipientV1,
    sealPrivateLabelV1,
} from '@happier-dev/protocol/crypto/privateLabelV1';
import { AutomationActionTriggerSchema } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import {
    AutomationTriggerDefinitionBindingV1Schema,
    AutomationTriggerDefinitionStoredPayloadV1Schema,
    openAutomationTriggerDefinitionStoredEnvelopeV1,
} from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';

import { Encryption } from '@/sync/encryption/encryption';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { createAccountArtifactStoredEnvelope, openArtifactPrivateRevisionMetadata, sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { AES256Encryption, SecretBoxEncryption } from '@/sync/encryption/encryptor';
import type { MachinePublishedRowV1 } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { splitReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1, buildReviewCommentEventRequestBindingV1, buildReviewCommentEventSensitivePayloadV1, bindReviewCommentEventSensitiveEnvelopeV1 } from '@happier-dev/protocol/reviews/comments/content';
import type { ReviewCommentV1, ReviewCommentEventV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { createPackageAssetArchiveV1, encodePackageAssetArchiveBodyV1 } from '@happier-dev/protocol/plugins/availability';
import { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1, openPluginUiArtifactArchiveV1, preparePluginUiArtifactArchive } from '@happier-dev/protocol/plugins/ui';
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
    decodePlainMachineStoredContent,
} from '@happier-dev/protocol/machines/machineStoredContent';
import { decodeAccountStoredJsonContent, encodeAccountStoredJsonContent } from '@/sync/encryption/accountStoredJsonContent';
import {
    buildAccountEncryptionMigrationStorageDirectives as buildStorageDirectivesFromSource,
    type AccountEncryptionMigrationArtifactRow,
} from './buildAccountEncryptionMigrationStorageDirectives';
import { fetchAccountEncryptionMigrationArtifactInventory } from './fetchAccountEncryptionMigrationArtifactInventory';

describe('buildAccountEncryptionMigrationStorageDirectives', () => {
    const tokenOnlyCredentials = { token: 'token' } as const;
    const legacyCredentials = {
        token: 'token',
        secret: Buffer.from(new Uint8Array(32).fill(7)).toString('base64url'),
    };
    const conversionHomeId = 'srv_account_conversion_test';
    const targetRecipient = async (seed: number) => (await makeSignedAccountResourceRecipient({
        homeId: conversionHomeId, accountId: 'account-a', recoverySecret: new Uint8Array(32).fill(seed),
    })).verified;

    type StorageDirectiveInput = Parameters<typeof buildStorageDirectivesFromSource>[0];
    function buildAccountEncryptionMigrationStorageDirectives(input: Omit<StorageDirectiveInput, 'sourceStorage'>) {
        return buildStorageDirectivesFromSource({
            ...input,
            sourceStorage: input.fromMode === 'plain' ? PLAIN_ACCOUNT_SCOPED_STORAGE_FIXTURE
                : createE2eeAccountScopedStorageFixture(legacyCredentials),
        });
    }

    const emptyTransitionInventories = {
        sourceAccountCurrentness: { mode: 'e2ee' as const, version: 1, updatedAt: 1, signingKeyFingerprint: null,
            contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
                    material: { type: 'legacy', secret: new Uint8Array(32).fill(7) } }).contentPublicKeyFingerprint) },
        readArtifactRecipients: async (artifactId: string) => ({ artifactId,
            ownerAccountId: 'account-a', access: 'owner' as const, encryptionMode: 'plain' as const,
            dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] }),
        scope: {
            scope: { serverId: 'home-a', accountId: 'account-a' },
            isCurrent: () => true,
        },
        reviewCommentsInventory: { v: 1 as const, items: [] },
        sessionOrganizationInventory: {
            version: 0,
            folders: [],
            tags: [],
            labels: [],
        },
    };

    it('reseals the complete Review graph under the replacement Artifact key and preserves recipient authorship', async () => {
        const reviewId = '00000000-0000-4000-8000-000000000001';
        const encryption = await Encryption.create(new Uint8Array(32).fill(31));
        const comments = ['account-a', 'recipient'].map((accountId, index) => {
            const comment: ReviewCommentV1 = { v: 1, id: `comment-${index}`, accountId: 'account-a', reviewId, projectId: 'project',
                anchor: { kind: 'file', filePath: 'private.ts' },
                snapshot: { kind: 'text', selectedLines: ['private source'], beforeContext: [], afterContext: [], selectedLinesHash: 'selected',
                    contextWindowHash: 'context', capturedAt: 1, fileLength: 1, source: 'workingTree', isUncommitted: true, isUntracked: false,
                    truncated: false, hasBidiControls: false, likelyMinified: false },
                body: `private body ${index}`, bodyVersion: 1, edits: [], author: { kind: 'user', userId: accountId }, state: 'open',
                flags: {}, dispositions: {}, threadId: `comment-${index}`, transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1 };
            const { structural, sensitive } = splitReviewCommentV1(comment);
            const event: ReviewCommentEventV1 = { eventId: `event-${index}`, commentId: comment.id, accountId: 'account-a', reviewId,
                projectId: 'project', eventKind: 'created', actor: { kind: 'user', userId: 'recipient' }, createdAt: 1, serverRevision: 1,
                event: { clientMutationId: `mutation-${index}` } };
            const requestBinding = buildReviewCommentEventRequestBindingV1({ accountId: 'recipient', reviewId, projectId: 'project',
                actor: event.actor, actionId: 'reviews.comments.create', input: { reviewId, projectId: 'project', clientMutationId: `mutation-${index}` } });
            return { stored: { v: 1 as const, structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({ structural, sensitive, mode: 'plain' }) },
                events: [{ event, sensitiveEnvelope: bindReviewCommentEventSensitiveEnvelopeV1({ event, requestBinding,
                    sensitive: { t: 'plain' as const, v: buildReviewCommentEventSensitivePayloadV1({ event, requestBinding, details: { ...event.event, reason: 'private event' } }) } }) }] };
        });
        const verdict = { reviewId, roundOrdinal: 1, accountId: 'recipient', revision: 2,
            content: { t: 'plain' as const, v: { reviewId, roundOrdinal: 1, accountId: 'recipient', revision: 2, body: 'private verdict' } } };
        const graph = { comments, verdicts: [verdict, { ...verdict, accountId: 'no-prose', content: null }] };
        const row = { id: reviewId, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const, dataKeyPurpose: 'review' as const,
            headerVersion: 1, bodyVersion: 1, header: encodePlainArtifactStoredContent({ kind: 'review.v1', title: 'Review' }),
            body: encodePlainArtifactStoredContent({ body: 'Review' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, revisions: [], reviewGraph: graph };
        const input = { ...emptyTransitionInventories, fromMode: 'plain' as const, toMode: 'e2ee' as const, sourceEncryption: null,
            targetAccountRecipient: (await makeSignedAccountResourceRecipient({ homeId: 'srv_artifact_conversion_test',
            accountId: 'account-a', recoverySecret: new Uint8Array(32).fill(31) })).verified,
            targetEncryption: encryption, machines: [], todos: [], sessions: [], artifacts: [row],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials };
        const sealed = await buildAccountEncryptionMigrationStorageDirectives(input);
        expect(sealed.artifacts).toMatchObject({ action: 'migrate', items: [{ reviewGraph: { expected: graph,
            target: { comments: comments.map(comment => ({ stored: { structural: comment.stored.structural, sensitiveEnvelope: { t: 'encrypted' } },
                events: [{ sensitiveEnvelope: { sensitive: { t: 'encrypted' } } }] })),
                verdicts: [{ content: { t: 'encrypted' } }, { content: null }] } } }] });
        if (sealed.artifacts.action !== 'migrate') throw new Error('Expected Artifact conversion');
        const item = sealed.artifacts.items[0]!;
        const opened = await openResourceDataKey({ mode: 'e2ee', dataEncryptionKey: item.dataEncryptionKey,
            decryptDataEncryptionKey: key => encryption.decryptEncryptionKey(key, { dataKeyPurpose: 'review' }) });
        expect(opened).toMatchObject({ authoredBy: 'account' });
        if (!item.reviewGraph) throw new Error('Expected complete Review graph');
        const converted = item.reviewGraph;
        expect(JSON.stringify(converted.target)).not.toContain('private body');
        expect(JSON.stringify(converted.target)).not.toContain('private event');
        expect(JSON.stringify(converted.target)).not.toContain('private verdict');
        const reversed = await buildAccountEncryptionMigrationStorageDirectives({ ...input, fromMode: 'e2ee', toMode: 'plain',
            sourceEncryption: encryption, targetEncryption: null, sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
            artifacts: [{ ...row, headerVersion: 2, bodyVersion: 2, header: item.header, body: item.body,
                dataEncryptionKey: item.dataEncryptionKey, reviewGraph: converted.target }] });
        expect(reversed.artifacts).toMatchObject({ action: 'migrate', items: [{ reviewGraph: { target: JSON.parse(JSON.stringify(graph)) } }] });
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...input,
            artifacts: [{ ...row, reviewGraph: { ...graph, comments: [{ ...comments[0]!, events: comments[1]!.events }, comments[1]!] } }] }))
            .rejects.toMatchObject({ item: { kind: 'artifact', title: 'Review' }, cause: { message: 'review_comment_migration_event_binding_mismatch' } });
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...input,
            artifacts: [{ ...row, reviewGraph: { ...graph, verdicts: [{ ...verdict, content: { t: 'plain', v: { ...verdict.content.v, accountId: 'outsider' } } }] } }] }))
            .rejects.toMatchObject({ item: { kind: 'artifact', title: 'Review' }, cause: { message: 'review_verdict_content_mismatch' } });
    });

    it('reseals Workflow Action definitions with the replacement Artifact key and preserves their exact bindings', async () => {
        const artifactId = '00000000-0000-4000-8000-000000000002';
        const firstAccountEncryption = await Encryption.create(new Uint8Array(32).fill(29));
        const rotatedAccountEncryption = await Encryption.create(new Uint8Array(32).fill(30));
        const binding = AutomationTriggerDefinitionBindingV1Schema.parse({ v: 1, automationId: 'automation-a',
            triggerId: 'trigger-a', triggerRevision: 3, triggerKind: 'action' });
        const definition = AutomationActionTriggerSchema.parse({ kind: 'action', phase: 'after',
            actionIds: ['notifications.notify_me'],
            filter: { v: 1, all: [{ field: '/requestId', op: 'eq', value: 'private-filter-match' }] } });
        const payload = AutomationTriggerDefinitionStoredPayloadV1Schema.parse({ v: 1, binding, definition });
        const sourceDefinitions = [{ automationId: binding.automationId, triggerId: binding.triggerId,
            triggerRevision: binding.triggerRevision, content: { t: 'plain' as const, v: payload } }];
        const row = { id: artifactId, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
            headerVersion: 1, bodyVersion: 1,
            header: encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', definitionId: artifactId,
                revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Shared Action check' } }),
            body: encodePlainArtifactStoredContent({ body: 'Workflow' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            revisions: [], actionTriggerDefinitions: sourceDefinitions };
        const common = { ...emptyTransitionInventories, machines: [], todos: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials };

        const targetAccountRecipient = (await makeSignedAccountResourceRecipient({ homeId: 'srv_artifact_conversion_test',
            accountId: 'account-a', recoverySecret: new Uint8Array(32).fill(29) })).verified;
        const encrypted = await buildAccountEncryptionMigrationStorageDirectives({ ...common,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: firstAccountEncryption, targetAccountRecipient,
            artifacts: [row] });
        if (encrypted.artifacts.action !== 'migrate') throw new Error('Expected Artifact conversion');
        const encryptedItem = encrypted.artifacts.items[0]!;
        expect(encryptedItem.actionTriggerDefinitions).toMatchObject({ expected: sourceDefinitions,
            target: [{ automationId: binding.automationId, triggerId: binding.triggerId,
                triggerRevision: binding.triggerRevision, content: { t: 'encrypted' } }] });
        expect(JSON.stringify(encryptedItem.actionTriggerDefinitions?.target)).not.toContain('private-filter-match');
        const encryptedDefinitions = encryptedItem.actionTriggerDefinitions?.target;
        if (!encryptedDefinitions) throw new Error('Expected encrypted Workflow Action definitions');

        const rotated = await buildAccountEncryptionMigrationStorageDirectives({ ...common,
            fromMode: 'e2ee', toMode: 'e2ee', sourceEncryption: firstAccountEncryption,
            targetAccountRecipient: (await makeSignedAccountResourceRecipient({ homeId: 'srv_artifact_conversion_test',
            accountId: 'account-a', recoverySecret: new Uint8Array(32).fill(30) })).verified,
            targetEncryption: rotatedAccountEncryption, sessionSourceCredentials: legacyCredentials,
            artifacts: [{ ...row, headerVersion: 2, bodyVersion: 2, header: encryptedItem.header,
                body: encryptedItem.body, dataEncryptionKey: encryptedItem.dataEncryptionKey,
                actionTriggerDefinitions: encryptedDefinitions }],
            readArtifactRecipients: async () => ({ artifactId, ownerAccountId: 'account-a', access: 'owner',
                encryptionMode: 'e2ee', dataEncryptionKey: encryptedItem.dataEncryptionKey,
                callerDataEncryptionKey: encryptedItem.dataEncryptionKey, recipients: [] }),
        });
        if (rotated.artifacts.action !== 'migrate') throw new Error('Expected Artifact key rotation');
        const rotatedItem = rotated.artifacts.items[0]!;
        const rotatedDefinitions = rotatedItem.actionTriggerDefinitions?.target;
        if (!rotatedDefinitions) throw new Error('Expected rotated Workflow Action definitions');
        expect(rotatedDefinitions[0]?.content).toMatchObject({ t: 'encrypted' });
        expect(rotatedDefinitions[0]?.content).not.toEqual(encryptedDefinitions[0]?.content);

        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...common,
            fromMode: 'e2ee', toMode: 'plain', sourceEncryption: rotatedAccountEncryption, targetEncryption: null,
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
            artifacts: [{ ...row, headerVersion: 3, bodyVersion: 3, header: rotatedItem.header,
                body: rotatedItem.body, dataEncryptionKey: rotatedItem.dataEncryptionKey,
                actionTriggerDefinitions: rotatedDefinitions }],
        });
        if (plain.artifacts.action !== 'migrate') throw new Error('Expected plain Artifact conversion');
        const restored = plain.artifacts.items[0]!.actionTriggerDefinitions?.target[0];
        expect(restored).toEqual(sourceDefinitions[0]);
        if (restored?.content.t !== 'plain') throw new Error('Expected plain Workflow Action definition');
        expect(openAutomationTriggerDefinitionStoredEnvelopeV1({ mode: 'plain', binding,
            envelope: restored.content })).toEqual({ kind: 'available', definition });

        const wrongBinding = AutomationTriggerDefinitionStoredPayloadV1Schema.parse({ v: 1,
            binding: { ...binding, triggerRevision: binding.triggerRevision + 1 }, definition });
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...common,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: firstAccountEncryption, targetAccountRecipient,
            artifacts: [{ ...row, actionTriggerDefinitions: [{ ...sourceDefinitions[0]!,
                content: { t: 'plain' as const, v: wrongBinding } }] }],
        })).rejects.toMatchObject({ item: { kind: 'workflow' }, cause: { message: 'artifact_action_trigger_definition_migration_binding_mismatch' } });
    });

    it('includes personal preset content in the atomic Account encryption transition', async () => {
        const targetEncryption = await Encryption.create(new Uint8Array(32).fill(31));
        const content = { t: 'plain' as const, v: { v: 1 as const, name: 'Private launch recipe',
            setup: { scripts: [{ body: 'printf private-preset-setup' }] } } };
        const input = {
            ...emptyTransitionInventories,
            fromMode: 'plain' as const,
            toMode: 'e2ee' as const,
            sourceEncryption: null,
            targetEncryption, targetAccountRecipient: await targetRecipient(31),
            machines: [], todos: [], artifacts: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials,
            sessionTargetCredentials: legacyCredentials,
            managedMachinePresetsInventory: { presets: [{ presetId: 'private-preset', expectedRevision: 7, contentEncryptionMode: 'plain' as const,
                content, recipientEnvelope: null }], snapshots: [] },
        };
        const result = await buildAccountEncryptionMigrationStorageDirectives(input);

        expect(result).toMatchObject({ managedMachinePresets: {
            presets: [{ presetId: 'private-preset', expectedRevision: 7,
                replacement: { content: { t: 'encrypted' }, recipients: [{ accountId: 'account-a' }] } }],
            snapshots: [],
        } });
        expect(JSON.stringify(result)).not.toContain('private-preset-setup');
        const migrated = result.managedMachinePresets?.presets[0];
        if (!migrated) throw new Error('Expected the personal preset replacement');
        const ownerEnvelope = migrated.replacement.recipients.find(row => row.accountId === 'account-a')?.envelope;
        if (!ownerEnvelope) throw new Error('Expected the target owner envelope');
        await expect(openManagedMachinePresetRecipientProjectionWithDataKeyV1({
            presetId: 'private-preset', projection: { content: migrated.replacement.content,
                recipientEnvelope: ownerEnvelope },
            openDataKey: async envelope => readEncryptedDataKeyEnvelopeV1Base64Tag(envelope) === ENCRYPTED_DATA_KEY_SELF_TAG
                ? (await targetEncryption.decryptEncryptionKey(envelope, { dataKeyPurpose: 'machine-preset' })) ?? null
                : null,
        })).resolves.toEqual(content.v);
        const reversed = await buildAccountEncryptionMigrationStorageDirectives({
            ...input, fromMode: 'e2ee', toMode: 'plain', sourceEncryption: targetEncryption, targetEncryption: null,
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
            managedMachinePresetsInventory: { presets: [{ presetId: 'private-preset', expectedRevision: 8,
                contentEncryptionMode: 'e2ee', content: migrated.replacement.content, recipientEnvelope: ownerEnvelope }],
                snapshots: [{ managedId: 'retained-acquisition', presetId: 'private-preset',
                    contentEncryptionMode: 'e2ee', content: migrated.replacement.content, recipientEnvelope: ownerEnvelope }] },
        });
        expect(reversed.managedMachinePresets).toEqual({
            presets: [{ presetId: 'private-preset', expectedRevision: 8, replacement: { content, recipients: [] } }],
            snapshots: [{ managedId: 'retained-acquisition', presetId: 'private-preset',
                expectedContentEncryptionMode: 'e2ee', expectedContent: migrated.replacement.content,
                expectedRecipientEnvelope: ownerEnvelope, replacement: { content, recipients: [] } }],
        });
    });

    it('includes Account private-label replacements in the signed storage directive', async () => {
        const targetEncryption = await Encryption.create(new Uint8Array(32).fill(31));
        const tokenId = '11111111-1111-4111-8111-111111111111';
        const stored = sealPrivateLabelV1({
            mode: 'plain',
            binding: { entity: 'account_api_token', field: 'label', id: tokenId },
            value: 'Private deployment credential',
        });
        const label = projectPrivateLabelForRecipientV1({ stored, recipientAccountId: 'account-a' });

        const result = await buildAccountEncryptionMigrationStorageDirectives({
            ...emptyTransitionInventories,
            fromMode: 'plain',
            toMode: 'e2ee',
            sourceEncryption: null,
            targetEncryption, targetAccountRecipient: await targetRecipient(31),
            machines: [],
            todos: [],
            artifacts: [],
            sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials,
            sessionTargetCredentials: legacyCredentials,
            privateLabels: [{ entity: 'account_api_token', field: 'label', id: tokenId, label }],
        });

        expect(result.privateLabels?.items).toHaveLength(1);
        const item = result.privateLabels?.items[0];
        const envelope = item?.label.recipients[0]?.envelope;
        const dataKey = envelope
            ? await targetEncryption.decryptEncryptionKey(envelope.encryptedDataKey, { dataKeyPurpose: 'private-label' })
            : null;
        expect(dataKey && item ? openPrivateLabelV1({
            binding: { entity: item.entity, field: item.field, id: item.id },
            label: item.label,
            dataKey,
            readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' },
        }) : null).toBe('Private deployment credential');
    });

    it.each(['plain', 'e2ee'] as const)('preserves Coach suppression content and version when converting a %s Account', async (fromMode) => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const toMode = fromMode === 'plain' ? 'e2ee' : 'plain';
        const value = { v: 1, suppressions: [{ kind: 'dismissed', evidenceKey: 'dismissed' },
            { kind: 'snoozed', evidenceKey: 'snoozed', untilMs: 3 }] };
        const encoded = await encodeAccountStoredJsonContent({ mode: fromMode, value, encryption });
        const { machineOutcomeSummaryAddress } = await import('@happier-dev/protocol/machines/resources/machineOutcomeSummaryV1');
        const outcome = { kind: 'backup', serverId: 'home', machineId: 'machine', environmentId: 'environment',
            operationId: 'native-failure', state: 'failed', occurredAt: 100, errorCode: 'backup_failed' } as const;
        const summaryKey = machineOutcomeSummaryAddress(outcome).key;
        const summary = { v: 1, outcomes: [outcome] };
        const summaryEncoded = await encodeAccountStoredJsonContent({ mode: fromMode, value: summary, encryption });
        const result = await buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
            fromMode, toMode, sourceEncryption: fromMode === 'e2ee' ? encryption : null,
            targetEncryption: toMode === 'e2ee' ? encryption : null,
            machines: [], todos: [], workspace: [{ key: 'workspace:usage-coach:suppressions', version: 9, value: encoded },
                { key: summaryKey, version: 4, value: summaryEncoded }], artifacts: [], sessions: [],
            sessionSourceCredentials: fromMode === 'e2ee' ? legacyCredentials : tokenOnlyCredentials,
            sessionTargetCredentials: toMode === 'e2ee' ? legacyCredentials : null,
        });
        expect(result.workspace).toMatchObject({ action: 'migrate', items: [
            { key: 'workspace:usage-coach:suppressions', expectedVersion: 9 }, { key: summaryKey, expectedVersion: 4 }] });
        if (result.workspace?.action !== 'migrate') throw new Error('Expected Coach conversion');
        expect(await decodeAccountStoredJsonContent({ encoded: result.workspace.items[0]!.value, expectedMode: toMode, encryption })).toEqual(value);
        expect(await decodeAccountStoredJsonContent({ encoded: result.workspace.items[1]!.value, expectedMode: toMode, encryption })).toEqual(summary);
    });

    it('opens shared Todo content with its resource key and emits explicit target envelopes during Account conversion', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const dataKey = new Uint8Array(32).fill(42);
        const dataEncryptionKey = Buffer.from(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'session' })).toString('base64');
        const task = { id: 'shared', title: 'Resource encrypted task', done: false, createdAt: 1, updatedAt: 1,
            futureDiscussion: { id: 'new-thread' }, links: [{ url: 'https://example.com', futureLabel: 'keep' }],
            state: 'started', attemptBinding: { sessionId: 'worker' }, claimedAt: 1,
            about: { source: { pluginId: 'happier.github', localId: 'tracker' },
                kindId: 'issue', collisionScope: 'github-connection', entryId: 'outside-issue' } };
        const privateTask = { ...task, id: 'private' };
        const privateEncoded = await encodeAccountStoredJsonContent({ mode: 'e2ee', value: privateTask, encryption });
        const cipher = new AES256Encryption(dataKey);
        const content = { t: 'encrypted', k: 'task', c: Buffer.from((await cipher.encrypt([task]))[0]!).toString('base64') };
        const result = await buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
            fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, targetEncryption: null,
            machines: [], todos: [{ key: 'todo.shared', version: 3, value: Buffer.from(JSON.stringify(content)).toString('base64'),
                resource: { ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'e2ee',
                    dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, recipients: [] } },
                { key: 'todo.private', version: 3, value: privateEncoded }],
            artifacts: [], sessions: [], sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null });
        expect(result.todos.action).toBe('migrate');
        if (result.todos.action !== 'migrate') throw new Error('Expected converted task');
        expect(result.todos.items[0]).toMatchObject({ key: 'todo.shared', expectedVersion: 3, recipientKeyEnvelopes: [] });
        expect(JSON.parse(Buffer.from(result.todos.items[0]!.value, 'base64').toString())).toEqual({ t: 'plain', v: task });
        expect(await decodeAccountStoredJsonContent({ encoded: result.todos.items[1]!.value, expectedMode: 'plain', encryption: null })).toEqual(privateTask);
        const serverId = await saveAccountResourceRecipientTestHome(conversionHomeId);
        const peer = await makeSignedAccountResourceRecipient({ homeId: conversionHomeId,
            accountId: 'recipient', recoverySecret: new Uint8Array(32).fill(8) });
        const fingerprint = peer.verified.bindingFingerprint;
        const reverse = await buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption,
            scope: { ...emptyTransitionInventories.scope, scope: { serverId, accountId: 'account-a' } },
            targetAccountRecipient: await targetRecipient(7),
            machines: [], todos: [{ key: 'todo.shared', version: 4, value: result.todos.items[0]!.value,
                resource: { ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null,
                    recipients: [{ recipientAccountId: 'recipient', contentPublicKeyFingerprint: fingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null,
                        ...peer.projection, contentKey: { status: 'unavailable', reason: 'encryption_setup_required' } }] } },
                { key: 'todo.private', version: 4, value: result.todos.items[1]!.value }],
            artifacts: [], sessions: [], sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials });
        if (reverse.todos.action !== 'migrate') throw new Error('Expected encrypted task conversion');
        const replacement = reverse.todos.items[0]!;
        expect(replacement.recipientKeyEnvelopes?.map(envelope => envelope.recipientAccountId)).toEqual(['account-a', 'recipient']);
        const ownerEnvelope = replacement.recipientKeyEnvelopes![0]!;
        const ownerKey = await encryption.decryptEncryptionKey(ownerEnvelope.encryptedDataKey, { dataKeyPurpose: 'task' });
        if (!ownerKey) throw new Error('Missing target owner resource key');
        const recipientEnvelope = replacement.recipientKeyEnvelopes![1]!;
        expect(openEncryptedDataKeyEnvelopeV1({ envelope: Buffer.from(recipientEnvelope.encryptedDataKey, 'base64'),
            recipient: await createXWingDraft11Recipient(peer.xWingSeed), purpose: 'task', kem: await loadXWingDraft11() })).toEqual(ownerKey);
        const stored = JSON.parse(Buffer.from(replacement.value, 'base64').toString());
        expect(stored).toMatchObject({ t: 'encrypted', k: 'task' });
        expect(stored).not.toHaveProperty('v');
        expect((await new AES256Encryption(ownerKey).decrypt([Buffer.from(stored.c, 'base64')]))[0]).toEqual(task);
        expect(await decodeAccountStoredJsonContent({ encoded: reverse.todos.items[1]!.value, expectedMode: 'e2ee', encryption })).toEqual(privateTask);
    });

    it('converts Task content only to the admitted target Account key', async () => {
        const targetEncryption = await Encryption.create(new Uint8Array(32).fill(7));
        const target = await createXWingDraft11Recipient(randomBytes(32));
        const task = { id: 'shared', title: 'Private after conversion', done: false, createdAt: 1, updatedAt: 1 };
        const content = Buffer.from(JSON.stringify({ t: 'plain', v: task })).toString('base64');
        const inputs = {
            ...emptyTransitionInventories,
            sourceAccountCurrentness: { ...emptyTransitionInventories.sourceAccountCurrentness, mode: 'plain', contentKeyFingerprint: null },
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption,
            machines: [], artifacts: [], sessions: [], sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            todos: [{ key: 'todo.shared', version: 4, value: content,
                resource: { ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain',
                    dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } }],
        } satisfies Parameters<typeof buildAccountEncryptionMigrationStorageDirectives>[0];
        await expect(buildAccountEncryptionMigrationStorageDirectives(inputs))
            .rejects.toMatchObject({ code: 'recipient_key_unavailable' });
        const bindingFingerprint = computeContentPublicKeyFingerprint(target.publicKey);
        const admitted = { publicKey: target.publicKey, bindingFingerprint };
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            targetAccountRecipient: { ...admitted, recipientAccountId: 'another-account' },
        })).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
        const result = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            targetAccountRecipient: { ...admitted, recipientAccountId: 'account-a' },
        });
        if (result.todos.action !== 'migrate') throw new Error('Expected the managed Task conversion');
        const replacement = result.todos.items[0]!;
        expect(replacement.recipientKeyEnvelopes).toEqual([{ recipientAccountId: 'account-a',
            recipientContentPublicKeyFingerprint: bindingFingerprint, encryptedDataKey: expect.any(String) }]);
        const envelope = replacement.recipientKeyEnvelopes![0]!.encryptedDataKey;
        expect(await targetEncryption.decryptEncryptionKey(envelope, { dataKeyPurpose: 'task' })).toBeNull();
        const dataKey = openEncryptedDataKeyEnvelopeV1({ envelope: Buffer.from(envelope, 'base64'),
            recipient: target, purpose: 'task', kem: await loadXWingDraft11() });
        if (!dataKey) throw new Error('Expected the admitted target to open the Task data key');
        const stored = JSON.parse(Buffer.from(replacement.value, 'base64').toString());
        expect(stored).toMatchObject({ t: 'encrypted', k: 'task' });
        expect((await new AES256Encryption(dataKey).decrypt([Buffer.from(stored.c, 'base64')]))[0]).toEqual(task);
    });

    it.each([
        { toMode: 'plain', sessionMode: 'plain' },
        { toMode: 'e2ee', sessionMode: 'plain' },
        { toMode: 'plain', sessionMode: 'e2ee' },
        { toMode: 'e2ee', sessionMode: 'e2ee' },
    ] as const)('reseals owner display for a $toMode Account target while retaining a $sessionMode Session', async ({ toMode, sessionMode }) => {
        const fromMode = toMode === 'plain' ? 'e2ee' : 'plain';
        const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) };
        const sharedMetadata = { v: 1 as const, bot: { kind: 'bot' as const } };
        const ownerMetadata = { v: 1 as const, workspace: { name: 'Retained private title', path: '/private/project' },
            ...(sessionMode === 'e2ee' ? { work: { bot: sharedMetadata.bot } } : {}) };
        const semantic = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
        const cipher = new AES256Encryption(new Uint8Array(32).fill(28));
        const shared = await sealSessionSharedDisplayEnvelopeV1({
            sessionMode, display: semantic.shared,
            encryptPayload: async payload => Buffer.from((await cipher.encrypt([payload]))[0]!).toString('base64'),
        });
        if (!shared.ok || !semantic.owner) throw new Error('Expected canonical display fixture');
        const owner = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: fromMode, accountScopedWriteV2At: null }), accountMode: fromMode, display: { v: 1, name: 'Older display', ...(fromMode === 'e2ee' ? { isBot: true } : {}) },
            material, randomBytes: length => new Uint8Array(length).fill(12) });
        if (!owner.ok) throw new Error('Expected owner display fixture');
        const sourceOwnerMetadata = fromMode === 'plain' ? { t: 'plain' as const, v: ownerMetadata }
            : sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material, ownerMetadata, randomBytes: length => new Uint8Array(length).fill(11) });
        const displayProjectionV1 = { v: 1 as const, metadataLayoutVersion: 1 as const,
            sourceMetadataVersion: 7, shared: shared.envelope, owner: owner.envelope };
        const input = { ...emptyTransitionInventories,
            fromMode, toMode, sourceEncryption: null, targetEncryption: null, machines: [], todos: [], artifacts: [],
            sourceAccountCurrentness: { mode: fromMode, version: 1, updatedAt: 1, signingKeyFingerprint: null,
                contentKeyFingerprint: fromMode === 'plain' ? null : convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(
                    createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material }).contentPublicKeyFingerprint) },
            sessionSourceCredentials: fromMode === 'plain' ? tokenOnlyCredentials : legacyCredentials,
            sessionTargetCredentials: toMode === 'plain' ? null : legacyCredentials,
            sessions: [
                { id: 'current', metadataLayoutVersion: 1, metadataVersion: 7, agentStateVersion: 8,
                    ownerMetadata: sourceOwnerMetadata, encryptionMode: sessionMode, displayProjectionV1 },
                { id: 'stale', metadataLayoutVersion: 1, metadataVersion: 8, agentStateVersion: 8,
                    ownerMetadata: sourceOwnerMetadata, encryptionMode: sessionMode, displayProjectionV1 },
                { id: 'missing', metadataLayoutVersion: 1, metadataVersion: 7, agentStateVersion: 8,
                    ownerMetadata: sourceOwnerMetadata, encryptionMode: sessionMode, displayProjectionV1: null },
            ],
        } satisfies Parameters<typeof buildAccountEncryptionMigrationStorageDirectives>[0];
        const result = await buildAccountEncryptionMigrationStorageDirectives(input);
        if (result.sessions.action !== 'migrate') throw new Error('Expected Session transition');
        expect(result.sessions.items[0]).toHaveProperty('expectedOwnerDisplay', owner.envelope);
        expect(result.sessions.items[0]).toHaveProperty('ownerDisplay');
        expect(result.sessions.items[1]).not.toHaveProperty('expectedOwnerDisplay');
        expect(result.sessions.items[2]).not.toHaveProperty('expectedOwnerDisplay');
        expect(openSessionOwnerDisplayEnvelopeV1({ accountMode: toMode,
            envelope: result.sessions.items[0]!.ownerDisplay, material })).toEqual({
            ok: true, display: { ...semantic.owner, ...(toMode === 'e2ee' ? { isBot: true } : {}) },
        });
        expect(result.sessions.items[1]).not.toHaveProperty('ownerDisplay');
        expect(result.sessions.items[2]).not.toHaveProperty('ownerDisplay');
        if (fromMode === 'e2ee') {
            const wrongSource = createE2eeAccountScopedStorageFixture({
                token: legacyCredentials.token,
                secret: Buffer.from(new Uint8Array(32).fill(8)).toString('base64url'),
            });
            await expect(buildStorageDirectivesFromSource({ ...input, sourceStorage: wrongSource }))
                .rejects.toMatchObject({ name: 'HappyError', canTryAgain: true });
        }
    });

    it('preserves complete predecessor Machine blobs and pins the observed DEK in both conversion directions', async () => {
        const targetEncryption = await Encryption.create(new Uint8Array(32).fill(7));
        const metadata = { host: 'old-host', platform: 'linux', happyCliVersion: '0.2', homeDir: '/tmp', happyHomeDir: '/tmp/.happier',
            displayName: 'User edit', predecessorExtension: { preserve: ['all', 'bytes'] } };
        const daemonState = { status: 'running', pid: 42, predecessorExtension: { private: true } };
        const inputs = { ...emptyTransitionInventories, todos: [], artifacts: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials };
        const encrypted = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'plain', toMode: 'e2ee',
            sourceEncryption: null, targetEncryption, targetAccountRecipient: await targetRecipient(7),
            machines: [{ id: 'history', metadata: encodePlainMachineStoredContent(metadata),
                metadataVersion: 2, daemonState: encodePlainMachineStoredContent(daemonState), daemonStateVersion: 3,
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }] });
        if (encrypted.machines.action !== 'migrate') throw new Error('Missing Machine conversion');
        const item = encrypted.machines.items[0]!;
        expect(item).toMatchObject({ expectedDataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER });
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(item.dataEncryptionKey ?? '')).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
        const dataKey = await targetEncryption.decryptEncryptionKey(item.dataEncryptionKey!, { dataKeyPurpose: 'machine' });
        if (!dataKey) throw new Error('Missing Machine key');
        const codec = new AES256Encryption(dataKey);
        expect((await codec.decrypt([Buffer.from(item.metadata, 'base64')]))[0]).toEqual(metadata);
        expect((await codec.decrypt([Buffer.from(item.daemonState!, 'base64')]))[0]).toEqual(daemonState);
        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'e2ee', toMode: 'plain',
            sourceEncryption: targetEncryption, targetEncryption: null, machines: [{ id: 'history', metadata: item.metadata,
                metadataVersion: 3, daemonState: item.daemonState, daemonStateVersion: 4, dataEncryptionKey: item.dataEncryptionKey }] });
        if (plain.machines.action !== 'migrate') throw new Error('Missing reverse Machine conversion');
        expect(plain.machines.items[0]).toMatchObject({ expectedDataEncryptionKey: item.dataEncryptionKey });
        expect(decodePlainMachineStoredContent(plain.machines.items[0]!.metadata)).toEqual(metadata);
        expect(decodePlainMachineStoredContent(plain.machines.items[0]!.daemonState!)).toEqual(daemonState);
    });

    it.each(['current', 'predecessor'] as const)('converts an enrolled Machine with a %s recipient wrapper', async custody => {
        const homeId = 'srv_synthetic_machine_home';
        const accountId = 'account-a';
        const recoverySecret = new Uint8Array(32).fill(44);
        const { projection } = await makeSignedAccountResourceRecipient({ homeId, accountId, recoverySecret });
        const contentRoot = deriveAccountContentRootV2(recoverySecret);
        const machineKey = new Uint8Array(32).fill(23);
        const holderKey = x25519.getPublicKey(machineKey);
        const writer = await Encryption.createFromContentKeyPair({ publicKey: holderKey, machineKey, contentRoot });
        const readerRoot = custody === 'current' ? contentRoot : deriveAccountContentRootV2(new Uint8Array(32).fill(45));
        const readContent = vi.fn(async () => ({
            legacyContentKey: machineKey.slice(),
            predecessorContentRoots: [contentRoot.slice()],
        }));
        const currentReader = Encryption.createForRotatedAccount({
            readContentRoot: async () => readerRoot.slice(),
            readHistory: { readContent },
        });
        const metadata = { host: 'synthetic-host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/synthetic',
            happyHomeDir: '/home/synthetic/.happier', privateFixture: ['keep this field'] };
        const daemonState = { status: 'running', pid: 42, privateFixture: { counter: 1 } };
        const historical = new AES256Encryption(machineKey);
        const [encodedMetadata, encodedDaemon] = await historical.encrypt([metadata, daemonState]);
        let row: MachinePublishedRowV1 = { id: 'machine', managedMachineRef: null, dataEncryptionKey: null,
            metadata: Buffer.from(encodedMetadata!).toString('base64'), metadataVersion: 3,
            daemonState: Buffer.from(encodedDaemon!).toString('base64'), daemonStateVersion: 4, storageMode: 'e2ee' };
        try {
            await writer.prepareMachineContentKey({ machineId: row.id, custodianAccountId: accountId, readAccountMode: async () => 'e2ee',
                accountE2eeCustody: 'active', observe: async () => row, accountRecipient: { homeId, read: async () => projection },
                transition: async ({ next }) => {
                    row = { ...row, ...next, metadataVersion: 4, daemonStateVersion: 5 };
                    return { kind: 'committed', machine: row };
                }, isCurrent: () => true,
            });
            expect(readEncryptedDataKeyEnvelopeV1Base64Tag(row.dataEncryptionKey ?? '')).toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
            const converted = await buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
                fromMode: 'e2ee', toMode: 'plain', sourceEncryption: currentReader, targetEncryption: null, machines: [row],
                todos: [], artifacts: [], sessions: [], sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: tokenOnlyCredentials,
            }).catch(error => ({ machines: null, failure: error instanceof Error ? error.message : String(error) }));
            expect(converted).toMatchObject({ machines: { action: 'migrate', items: [{ expectedDataEncryptionKey: row.dataEncryptionKey }] } });
            expect(readContent).toHaveBeenCalledTimes(custody === 'current' ? 0 : 1);
            if (converted.machines === null) throw new Error('Missing Machine directive');
            if (converted.machines.action !== 'migrate') throw new Error('Missing Machine conversion');
            expect(decodePlainMachineStoredContent(converted.machines.items[0]!.metadata)).toEqual(metadata);
            expect(decodePlainMachineStoredContent(converted.machines.items[0]!.daemonState!)).toEqual(daemonState);
        } finally {
            currentReader.retireAccountMaterial();
            writer.retireAccountMaterial();
        }
    });

    it.each([
        'available history', 'unavailable history', 'scope retired', 'malformed metadata',
    ] as const)('handles a retained Machine registered without a wrapper (%s)', async scenario => {
        const predecessorSecret = new Uint8Array(32).fill(28);
        const replacementRoot = deriveAccountContentRootV2(new Uint8Array(32).fill(29));
        const readContent = async () => ({ legacyContentKey: new Uint8Array(32).fill(31), predecessorContentRoots: [] });
        const historyStarted = createDeferred<void>();
        const finishHistoryRead = createDeferred<void>();
        const readSelected = vi.fn(async () => {
            if (scenario === 'unavailable history') return null;
            if (scenario === 'scope retired') {
                historyStarted.resolve();
                await finishHistoryRead.promise;
            }
            return { ...await readContent(), legacySecretboxKey: predecessorSecret.slice() };
        });
        const reader = Encryption.createForRotatedAccount({
            contentKeyFingerprint: 'verified-rotation-fingerprint',
            readContentRoot: async () => replacementRoot.slice(),
            readHistory: { readContent, readSelected },
        });
        const metadata = { host: 'retained-host', platform: 'linux', happyCliVersion: '0.2.27', homeDir: '/home/fixture',
            happyHomeDir: '/home/fixture/.happier', privateFixture: 'retained metadata' };
        const daemonState = { status: 'running', pid: 31, privateFixture: 'retained daemon state' };
        // The released legacy registration path writes SecretBox documents with no data-key field.
        const [encodedMetadata, encodedState] = await new SecretBoxEncryption(predecessorSecret).encrypt([
            scenario === 'malformed metadata' ? 'not a Machine object' : metadata, daemonState,
        ]);
        let isCurrent = true;
        try {
            const conversion = buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
                scope: { ...emptyTransitionInventories.scope, isCurrent: () => isCurrent },
                fromMode: 'e2ee', toMode: 'plain', sourceEncryption: reader, targetEncryption: null,
                machines: [{ id: 'legacy', metadata: Buffer.from(encodedMetadata!).toString('base64'), metadataVersion: 3,
                    daemonState: Buffer.from(encodedState!).toString('base64'), daemonStateVersion: 4, dataEncryptionKey: null }],
                todos: [], artifacts: [], sessions: [], sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: tokenOnlyCredentials,
            });
            if (scenario === 'unavailable history') {
                await expect(conversion).rejects.toMatchObject({ code: 'machine_encryption_key_unavailable', machineId: 'legacy' });
                return;
            }
            if (scenario === 'scope retired') {
                await Promise.race([historyStarted.promise, conversion]);
                isCurrent = false;
                finishHistoryRead.resolve();
                await expect(conversion).rejects.toThrow('Account Settings request scope changed');
                return;
            }
            if (scenario === 'malformed metadata') {
                await expect(conversion).rejects.toThrow('Invalid Machine metadata');
                return;
            }
            const converted = await conversion;
            expect(converted).toMatchObject({ machines: { action: 'migrate', items: [{ expectedDataEncryptionKey: null }] } });
            if (converted.machines.action !== 'migrate') throw new Error('Missing Machine directive');
            expect(decodePlainMachineStoredContent(converted.machines.items[0]!.metadata)).toEqual(metadata);
            expect(decodePlainMachineStoredContent(converted.machines.items[0]!.daemonState!)).toEqual(daemonState);
            expect(readSelected).toHaveBeenCalledTimes(1);
        } finally {
            reader.retireAccountMaterial();
        }
    });

    it('identifies the live Machine whose E2EE envelope cannot be opened', async () => {
        const sourceEncryption = await Encryption.create(new Uint8Array(32).fill(7));
        const otherEncryption = await Encryption.create(new Uint8Array(32).fill(8));
        const dataEncryptionKey = Buffer.from(await otherEncryption.encryptEncryptionKey(new Uint8Array(32).fill(9), { suite: 'legacy', purpose: 'session' })).toString('base64');
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
            fromMode: 'e2ee', toMode: 'plain', sourceEncryption, targetEncryption: null,
            machines: [{ id: 'unreadable-machine', metadata: 'encrypted', metadataVersion: 1, dataEncryptionKey }],
            todos: [], artifacts: [], sessions: [],
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: tokenOnlyCredentials,
        })).rejects.toMatchObject({ code: 'machine_encryption_key_unavailable', machineId: 'unreadable-machine' });
    });

    it('refuses an inventory containing a Machine with unavailable metadata instead of omitting it', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption,
            machines: [{ id: 'machine-unavailable', metadata: null, metadataVersion: 1,
                dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER }],
            todos: [], artifacts: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
        })).rejects.toThrow();
    });

    it('converts qualified package archives and retained bodies without ordinary recipient authority', async () => {
        const archive = createPackageAssetArchiveV1({
            manifest: { schemaVersion: 2, id: 'com.acme.archive', version: '1.0.0', displayName: 'Archive',
                runtime: { apiVersion: 1 }, contributes: { resources: [{ id: 'icon', kind: 'asset', path: 'icon.png', contentType: 'image/png' }] } },
            files: [{ path: 'icon.png', bytes: Uint8Array.of(137, 80, 78) }],
        });
        if (!archive) throw new Error('Invalid package fixture');
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const row = { id: 'plugin-archive', dataKeyPurpose: 'plugin-archive' as const, ownership: { kind: 'packageAsset' as const, pluginId: 'com.acme.archive', descriptor: archive.descriptor }, publicAudience: 'none' as const,
            header: encodePlainArtifactStoredContent(archive.header), body: encodePlainArtifactStoredContent({ body: encodePackageAssetArchiveBodyV1(archive.body) }),
            headerVersion: 1, bodyVersion: 2, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            revisions: [{ bodyVersion: 1, body: encodePlainArtifactStoredContent({ body: encodePackageAssetArchiveBodyV1(archive.body) }) }] };
        const inputs = { ...emptyTransitionInventories, targetAccountRecipient: await targetRecipient(7), readArtifactRecipients: undefined, machines: [], todos: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials };
        const result = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption, artifacts: [row] });
        if (result.artifacts.action !== 'migrate') throw new Error('Missing conversion');
        const item = result.artifacts.items[0]!;
        expect(item.recipientKeyEnvelopes).toEqual([]);
        expect(item.blobs).toEqual([]);
        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, targetEncryption: null,
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
            artifacts: [{ ...row, header: item.header, body: item.body, dataEncryptionKey: item.dataEncryptionKey,
                revisions: item.revisions.map(revision => ({ bodyVersion: revision.bodyVersion, body: revision.body })) }] });
        if (plain.artifacts.action !== 'migrate') throw new Error('Missing reverse conversion');
        expect(decodePlainArtifactStoredContent(plain.artifacts.items[0]!.header)).toEqual(archive.header);
        expect(decodePlainArtifactStoredContent(plain.artifacts.items[0]!.revisions[0]!.body))
            .toEqual({ body: encodePackageAssetArchiveBodyV1(archive.body) });
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption,
            artifacts: [{ ...row, body: encodePlainArtifactStoredContent({ body: 'corrupt archive' }) }] })).rejects.toThrow();
    });

    it('converts a compressed hosted UI archive and retained revision to the plaintext reader format', async () => {
        const pluginId = 'com.acme.archive';
        const path = 'hosted-web/office-docx/index.html';
        const bytes = new TextEncoder().encode('<p>Word preview</p>');
        const files = [{ relativePath: path, bytes }];
        const artifactDigest = computePluginUiArtifactFileSetSha256DigestV1(files);
        const slot = { contributionId: 'office-docx', artifactId: 'office-docx', artifactDigest,
            tier: 'hostedWeb' as const, platform: 'web' as const, hostUiApiRange: '^1.0.0' };
        const archive = preparePluginUiArtifactArchive({ pluginId, files,
            artifactGraph: { artifactId: slot.artifactId, tier: slot.tier, entry: path,
                files: [{ relativePath: path, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
                digest: artifactDigest, builtWith: { staging: 'staticDirectory' }, hostUiApiRange: slot.hostUiApiRange },
        });
        if (!archive) throw new Error('Invalid hosted UI fixture');
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const stored = await createAccountArtifactStoredEnvelope({
            mode: 'e2ee', header: archive.header, body: { body: await archive.encodeBody({ compression: 'zip' }) },
            encryptDataEncryptionKey: key => encryption.sealOwnResourceDataKey(key, { custody: 'content-root', purpose: 'plugin-archive' }),
        });
        if (!stored) throw new Error('Missing encrypted envelope');
        expect(openPluginUiArtifactArchiveV1({ pluginId, expectedArtifactDigest: artifactDigest, header: archive.header,
            body: await archive.encodeBody({ compression: 'zip' }) })).toBeNull();
        const result = await buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
            fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, targetEncryption: null,
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
            machines: [], todos: [], sessions: [],
            artifacts: [{ ...stored, id: 'hosted-ui-archive', dataKeyPurpose: 'plugin-archive',
                ownership: { kind: 'pluginUi', pluginId, slot }, publicAudience: 'none',
                headerVersion: 1, bodyVersion: 2, revisions: [{ bodyVersion: 1, body: stored.body }] }],
        });
        if (result.artifacts.action !== 'migrate') throw new Error('Missing conversion');
        const converted = result.artifacts.items[0]!;
        const header = decodePlainArtifactStoredContent(converted.header);
        for (const encoded of [converted.body, converted.revisions[0]!.body]) {
            const body = decodePlainArtifactStoredContent(encoded);
            expect(body).toEqual({ body: await archive.encodeBody() });
            expect(header).toEqual(archive.header);
        }
    });

    it('refuses retained Artifact links before opening content or staging private bytes', async () => {
        let stages = 0;
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: null,
            machines: [], todos: [], sessions: [], sessionSourceCredentials: tokenOnlyCredentials,
            sessionTargetCredentials: legacyCredentials,
            artifacts: [{ id: 'linked', ownership: { kind: 'ordinary' }, publicAudience: 'retained',
                header: 'unopened', body: 'unopened', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                headerVersion: 1, bodyVersion: 1, revisions: [] }],
            stageArtifactBlob: async () => { stages += 1; throw new Error('Must not upload'); },
        })).rejects.toSatisfy((error: unknown) => error instanceof HappyError
            && error.code === 'migration_incomplete'
            && error.details !== null && typeof error.details === 'object'
            && 'domain' in error.details && error.details.domain === 'artifacts');
        expect(stages).toBe(0);
    });

    it('converts Build manifests, decisions, and each distinct retained picture with the replacement Artifact key', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const payloads = [new Uint8Array([0, 255, 128]), new Uint8Array([1, 0, 254, 12]),
            new Uint8Array([2, 255, 12]), new Uint8Array([3, 10, 128])];
        const references = payloads.map((bytes, index) => ({
            blobId: `00000000-0000-4000-8000-00000000000${index + 1}`,
            mime: 'image/png', sizeBytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
        }));
        const manifest = (first: number, second: number, note: string) => ({
            v: 1,
            views: [{
                id: 'hero', frameId: 'home', frameTitle: 'Home', viewportId: 'desktop', modeId: 'drawn',
                reference: { ...references[first]!, width: 10, height: 20 },
                built: { ...references[second]!, width: 10, height: 20, wholePage: true,
                    seen: { x: 0, y: 0, width: 10, height: 20 }, capture: { kind: 'added' } },
            }, {
                id: 'footer', frameId: 'home', frameTitle: 'Home', viewportId: 'desktop', modeId: 'drawn',
                built: { ...references[second]!, width: 10, height: 20, wholePage: true,
                    seen: { x: 0, y: 0, width: 10, height: 20 }, capture: { kind: 'added' } },
            }],
            note,
        });
        const decisions = { t: 'plain' as const, v: {
            v: 1, decisions: { first: 'accepted', later: 'reopened' },
            repairs: [
                { kind: 'repair', sessionId: 'repair-session', at: 1, observationId: 'first' },
                { kind: 'change', sessionId: 'design-session', inputId: 'sent-input', at: 1, observationId: 'later' },
            ],
            failedLook: { kind: 'failedLook', sessionId: 'repair-session', at: 2,
                title: 'No picture', reason: 'The app did not start', viewIds: [] },
        } };
        const designBuilds = [
            { number: 1, manifest: { t: 'plain' as const, v: manifest(0, 2, 'First look') }, decisions,
                blobIds: [references[0]!.blobId, references[2]!.blobId] },
            { number: 3, manifest: { t: 'plain' as const, v: manifest(2, 3, 'After repair') },
                blobIds: [references[2]!.blobId, references[3]!.blobId] },
        ];
        const row = { id: artifactId, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const, header: encodePlainArtifactStoredContent({ kind: 'artifact.legacy', title: 'Binary' }),
            headerVersion: 1, bodyVersion: 3, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            designBuilds,
            body: encodePlainArtifactStoredContent({ body: references[0] }),
            revisions: [references[1], references[0]].map((body, index) => ({ bodyVersion: index + 1, body: encodePlainArtifactStoredContent({ body }) })),
        };
        const inputs = { ...emptyTransitionInventories, machines: [], todos: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials };
        const staged = new Map<string, ArtifactBlobStoredContentV1>();
        const stagedIds: string[] = [];
        const stageArtifactBlob = async (_id: string, blobId: string, content: ArtifactBlobStoredContentV1) => {
            stagedIds.push(blobId);
            staged.set(blobId, content);
            const encoded = content.t === 'plain' ? content.v : content.c;
            return { t: content.t, uploadId: `11111111-1111-4111-8111-${String(stagedIds.length).padStart(12, '0')}`,
                contentSha256: createHash('sha256').update(Buffer.from(encoded, 'base64')).digest('hex') };
        };
        const readInventory = (mode: 'plain' | 'e2ee', item: StorageDirectiveInput['artifacts'][number]) =>
            fetchAccountEncryptionMigrationArtifactInventory({
                credentials: tokenOnlyCredentials,
                encryptionMode: mode,
                scope: inputs.scope,
                request: async () => Response.json({
                    ownerAccountId: inputs.scope.scope.accountId, encryptionMode: mode, items: [item], nextCursor: null,
                }),
            });
        const encrypt = async (sourceRow: typeof row) => buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            stageArtifactBlob,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption, artifacts: await readInventory('plain', sourceRow),
            targetAccountRecipient: (await makeSignedAccountResourceRecipient({ homeId: 'srv_artifact_conversion_test',
            accountId: 'account-a', recoverySecret: new Uint8Array(32).fill(7) })).verified,
            readArtifactBlob: async (_id, blobId) => ({ blobId, content: { t: 'plain' as const,
                v: Buffer.from(payloads[references.findIndex(ref => ref.blobId === blobId)]!).toString('base64') } }),
        });
        const encrypted = await encrypt(row);
        const encryptedDirective = AccountEncryptionMigrateArtifactsDirectiveSchema.parse(encrypted.artifacts);
        if (encryptedDirective.action !== 'migrate') throw new Error('Missing directive');
        const item = encryptedDirective.items[0]!;
        const key = await encryption.decryptEncryptionKey(item.dataEncryptionKey, { dataKeyPurpose: 'artifact' });
        if (!key) throw new Error('Missing target Artifact key');
        const codec = new ArtifactEncryption(key);
        expect(item.blobs.map(blob => blob.blobId).sort()).toEqual(references.map(ref => ref.blobId));
        expect([...stagedIds].sort()).toEqual(references.map(ref => ref.blobId));
        const encryptedBuilds = item.designBuilds!;
        expect(encryptedBuilds.map(build => build.number)).toEqual([1, 3]);
        await Promise.all(encryptedBuilds.map(async (build, index) => {
            expect(build.expectedManifest).toEqual(designBuilds[index]!.manifest);
            if (build.manifest.t !== 'encrypted') throw new Error('Build manifest is unsealed');
            await expect(codec.decryptHeaderRaw(build.manifest.c)).resolves.toEqual(designBuilds[index]!.manifest.v);
        }));
        const encryptedDecisions = encryptedBuilds[0]!.decisions!;
        expect(encryptedDecisions.expected).toEqual(decisions);
        if (encryptedDecisions.replacement.t !== 'encrypted') throw new Error('Build decisions are unsealed');
        await expect(codec.decryptHeaderRaw(encryptedDecisions.replacement.c)).resolves.toEqual(decisions.v);
        expect(encryptedBuilds[1]!.decisions).toBeUndefined();
        for (const blob of item.blobs) {
            const index = references.findIndex(reference => reference.blobId === blob.blobId);
            expect(blob.expectedContentSha256).toBe(references[index]!.sha256);
            expect(blob.content).toEqual({ t: 'encrypted', uploadId: expect.any(String), contentSha256: expect.any(String) });
            const stored = staged.get(blob.blobId)!;
            if (stored.t !== 'encrypted') throw new Error('Wrong target mode');
            await expect(codec.decryptBytes(stored.c)).resolves.toEqual(payloads[index]);
        }
        const encryptedBlobs = new Map(staged);
        stagedIds.length = 0;
        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            stageArtifactBlob,
            fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, targetEncryption: null,
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
            artifacts: await readInventory('e2ee', { ...row, header: item.header, body: item.body, dataEncryptionKey: item.dataEncryptionKey,
                designBuilds: designBuilds.map(({ decisions, ...build }, index) => ({
                    ...build, manifest: encryptedBuilds[index]!.manifest,
                    ...(decisions ? { decisions: encryptedDecisions.replacement } : {}),
                })),
                revisions: item.revisions.map(revision => ({ bodyVersion: revision.bodyVersion, body: revision.body })) }),
            readArtifactBlob: async (_id, blobId) => ({ blobId, content: encryptedBlobs.get(blobId)! }),
        });
        const plainDirective = AccountEncryptionMigrateArtifactsDirectiveSchema.parse(plain.artifacts);
        if (plainDirective.action !== 'migrate') throw new Error('Missing plain directive');
        expect(plainDirective.items[0]!.designBuilds).toEqual(designBuilds.map((build, index) => ({
            number: build.number, expectedManifest: encryptedBuilds[index]!.manifest, manifest: build.manifest,
            ...(build.decisions ? { decisions: { expected: encryptedDecisions.replacement, replacement: build.decisions } } : {}),
        })));
        expect([...stagedIds].sort()).toEqual(references.map(ref => ref.blobId));
        for (const [index, reference] of references.entries()) {
            expect(staged.get(reference.blobId)).toEqual({ t: 'plain', v: Buffer.from(payloads[index]!).toString('base64') });
        }
        for (const blob of plainDirective.items[0]!.blobs) {
            const stored = encryptedBlobs.get(blob.blobId)!;
            if (stored.t !== 'encrypted') throw new Error('Wrong source mode');
            expect(blob.expectedContentSha256).toBe(createHash('sha256').update(Buffer.from(stored.c, 'base64')).digest('hex'));
        }

        stagedIds.length = 0;
        await expect(encrypt({ ...row, designBuilds: [
            { ...designBuilds[0]!, blobIds: [references[0]!.blobId, references[3]!.blobId] },
        ] })).rejects.toMatchObject({ item: { kind: 'document' }, cause: { message: 'Artifact Design Build pictures do not match the retained blobs' } });
        expect(stagedIds).toEqual([]);
    });

    it('starts the records of what the person shared empty when a Plain Account becomes encrypted', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const documents = [
            ['workspace:item-shares:saved_secret:v1', { v: 1, kind: 'item_shares', itemKind: 'saved_secret',
                items: [{ id: 'secret', audience: { accountIds: ['stranger'], teamIds: [], groupIds: [] } }] },
            { v: 1, kind: 'item_shares', itemKind: 'saved_secret', items: [] }],
            ['workspace:team-credential-shares:v1', { v: 1, kind: 'team_credential_shares', shares: [{ stranger: true }] },
                { v: 1, kind: 'team_credential_shares', shares: [] }],
        ] as const;
        const workspace = await Promise.all(documents.map(async ([key, value], index) => ({ key, version: index + 4,
            value: await encodeAccountStoredJsonContent({ mode: 'plain', value, encryption: null }) })));
        const { workspace: directive } = await buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption, workspace,
            machines: [], todos: [], artifacts: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials });
        if (directive?.action !== 'migrate') throw new Error('Missing Workspace migration');
        // The Home checks that every row is answered at its version.
        expect(directive.items.map(item => [item.key, item.expectedVersion])).toEqual(workspace.map(row => [row.key, row.version]));
        for (const [index, [, , empty]] of documents.entries()) {
            expect(await decodeAccountStoredJsonContent({ encoded: directive.items[index]!.value, expectedMode: 'e2ee', encryption })).toEqual(empty);
        }
    });

    it('round-trips canonical shared and handoff workspace tabs across Account modes with their exact CAS versions', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const record = { v: 1, tabsById: { tab: { id: 'tab', target: { kind: 'session', params: { sessionId: 'private-session' } }, pinned: true } }, order: ['tab'], pairs: [] };
        const stored = { ...record, savedBy: 'other-client', tabsById: { tab: { ...record.tabsById.tab, savedBy: 'other-client', target: { ...record.tabsById.tab.target, savedBy: 'other-client' } } } };
        const keys = ['workspace:tabs:v1', 'workspace:handoff-tabs:v1:device:window'];
        const inputs = { ...emptyTransitionInventories, machines: [], todos: [], artifacts: [], sessions: [], sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials };
        const workspace = await Promise.all(keys.map(async (key, index) => ({ key, version: index + 4,
            value: await encodeAccountStoredJsonContent({ mode: 'plain', value: stored, encryption: null }),
        })));
        const encrypted = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption, workspace });
        expect(encrypted).toHaveProperty('workspace.action', 'migrate');
        if (encrypted.workspace?.action !== 'migrate') throw new Error('Missing Workspace migration');
        const items = encrypted.workspace.items;
        expect(items.map(item => ({ key: item.key, version: item.expectedVersion }))).toEqual(workspace.map(row => ({ key: row.key, version: row.version })));
        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, targetEncryption: null, workspace: items.map(item => ({ key: item.key, version: item.expectedVersion + 1, value: item.value })) });
        if (plain.workspace?.action !== 'migrate') throw new Error('Missing plain Workspace migration');
        expect(plain.workspace.items.map(item => JSON.parse(Buffer.from(item.value, 'base64').toString('utf8')))).toEqual(keys.map(() => ({ t: 'plain', v: record })));
    });

    it('encrypts the converted Task index and Workspace KV with the retained Account write switch', async () => {
        const secret = new Uint8Array(32).fill(7);
        const targetEncryption = await Encryption.create(secret);
        const index = { undoneOrder: ['task-a'], completedOrder: [] };
        const workspace = { provider: { suppressed: true } };
        const encoded = (value: unknown) => encodeAccountStoredJsonContent({ mode: 'plain', value, encryption: null });
        const target = await buildAccountEncryptionMigrationStorageDirectives({
            ...emptyTransitionInventories,
            sourceAccountCurrentness: { ...emptyTransitionInventories.sourceAccountCurrentness, mode: 'plain', accountScopedWriteV2At: 12 },
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption,
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            machines: [], artifacts: [], sessions: [],
            todos: [{ key: 'todo.index', version: 3, value: await encoded(index) }],
            workspace: [{ key: 'workspace:usage-coach:suppressions', version: 5, value: await encoded(workspace) }],
        });
        if (target.todos.action !== 'migrate' || target.workspace?.action !== 'migrate') throw new Error('Missing KV migration');
        const cipher = createUiAccountKvCipher('e2ee', { type: 'contentRoot', contentRoot: deriveAccountContentRootV2(secret) });
        for (const [row, value, version] of [[target.todos.items[0]!, index, 3], [target.workspace.items[0]!, workspace, 5]] as const) {
            expect(row.expectedVersion).toBe(version);
            await expect(cipher.open(row.value)).resolves.toEqual({ value });
        }
    });

    it('keeps the original Account Notice key purpose and refuses a flipped inventory hint', async () => {
        const secret = new Uint8Array(32).fill(7);
        const owner = await makeSignedAccountResourceRecipient({ homeId: 'srv_artifact_conversion_notice',
            accountId: 'account-a', recoverySecret: secret });
        const encryption = await Encryption.create(secret);
        const dataKey = randomBytes(32);
        const content = new ArtifactEncryption(dataKey);
        const header = { v: 1, title: 'Recent sign-in', kind: ACCOUNT_NOTICE_ARTIFACT_KIND_V1,
            status: 'open', type: 'update', resolved: false, signInId: 'notice-after-rotation',
            source: { kind: 'host', topic: 'account_sign_in' } };
        const envelope = await sealAccountRecipientDataKey({ recipient: { kind: 'other', recipient: owner.verified },
            purpose: 'account-notice', dataKey, randomBytes });
        const row = { id: 'notice', ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
            dataKeyPurpose: 'account-notice' as const, dataEncryptionKey: envelope.encryptedDataKey,
            header: await content.encryptHeader(header), headerVersion: 1,
            body: await content.encryptBody({ body: 'Notice body' }), bodyVersion: 1, revisions: [] };
        const inputs = { ...emptyTransitionInventories, machines: [], todos: [], sessions: [],
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: tokenOnlyCredentials,
            fromMode: 'e2ee' as const, toMode: 'plain' as const, sourceEncryption: encryption, targetEncryption: null };
        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, artifacts: [row] });
        if (plain.artifacts.action !== 'migrate') throw new Error('Missing Notice conversion');
        expect(decodePlainArtifactStoredContent(plain.artifacts.items[0]!.header)).toEqual(header);
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            artifacts: [{ ...row, dataKeyPurpose: 'artifact' as const }] })).rejects.toMatchObject({ item: { kind: 'artifact' }, cause: expect.objectContaining({ message: 'Failed to open Artifact data key' }) });

        const plainRow = plain.artifacts.items[0]!;
        const reprotected = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption,
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            targetAccountRecipient: owner.verified,
            artifacts: [{ ...row, header: plainRow.header, body: plainRow.body, dataEncryptionKey: plainRow.dataEncryptionKey }] });
        if (reprotected.artifacts.action !== 'migrate') throw new Error('Missing protected Notice conversion');
        const replacement = reprotected.artifacts.items[0]!.dataEncryptionKey;
        const replacementKey = await encryption.decryptEncryptionKey(replacement, { dataKeyPurpose: 'account-notice' });
        if (!replacementKey) throw new Error('Missing replacement Notice key');
        await expect(new ArtifactEncryption(replacementKey).decryptHeaderRaw(reprotected.artifacts.items[0]!.header)).resolves.toEqual({ ...header, sealedFor: { artifactId: 'notice', ownerAccountId: 'account-a' } });
        await expect(encryption.decryptEncryptionKey(replacement, { dataKeyPurpose: 'artifact' })).resolves.toBeNull();
    });

    it.each(['review', 'artifact'] as const)('converts a Review sealed for %s and back, with the key purpose of Reviews', async purpose => {
        const secret = new Uint8Array(32).fill(7);
        const encryption = await Encryption.create(secret);
        const dataKey = randomBytes(32);
        const content = new ArtifactEncryption(dataKey);
        const header = { kind: 'review.v1', v: 1, reviewId: 'review', title: 'Review' };
        const row = { id: 'review', ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const, dataKeyPurpose: 'review' as const,
            dataEncryptionKey: Buffer.from(await encryption.sealOwnResourceDataKey(dataKey, { custody: 'content-root', purpose })).toString('base64'),
            header: await content.encryptHeader(header), headerVersion: 1, body: await content.encryptBody({ body: '{}' }), bodyVersion: 1, revisions: [] };
        const inputs = { ...emptyTransitionInventories, machines: [], todos: [], sessions: [], targetAccountRecipient: await targetRecipient(7) };
        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption,
            targetEncryption: null, sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: tokenOnlyCredentials, artifacts: [row] });
        if (plain.artifacts.action !== 'migrate') throw new Error('Missing Review conversion');
        const plainRow = plain.artifacts.items[0]!;
        expect(decodePlainArtifactStoredContent(plainRow.header)).toEqual(header);
        const encrypted = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null,
            targetEncryption: encryption, sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            artifacts: [{ ...row, header: plainRow.header, body: plainRow.body, dataEncryptionKey: plainRow.dataEncryptionKey }],
            readArtifactRecipients: async () => ({ artifactId: 'review', ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain',
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] }) });
        if (encrypted.artifacts.action !== 'migrate') throw new Error('Missing protected Review conversion');
        const item = encrypted.artifacts.items[0]!;
        const key = await encryption.decryptEncryptionKey(item.dataEncryptionKey, { dataKeyPurpose: 'review' });
        if (!key) throw new Error('Missing Review key');
        await expect(new ArtifactEncryption(key).decryptHeaderRaw(item.header)).resolves.toMatchObject(header);
    });

    it('rewraps a deployment Version from the migration inventory when ordinary access is unavailable', async () => {
        const ownerSecret = new Uint8Array(32).fill(7);
        const peerSecret = new Uint8Array(32).fill(23);
        const homeId = 'srv_version_conversion_test';
        const owner = await makeSignedAccountResourceRecipient({ homeId, accountId: 'account-a', recoverySecret: ownerSecret });
        const peer = await makeSignedAccountResourceRecipient({ homeId, accountId: 'project-owner', recoverySecret: peerSecret });
        if (!owner || !peer) throw new Error('Missing Account recipients');
        const serverId = await saveAccountResourceRecipientTestHome(homeId);
        const row = {
            id: 'foreign-project-version', ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
            kindHint: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1,
            header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: 'Private Version' }),
            body: encodePlainArtifactStoredContent({ body: 'Private content' }), headerVersion: 1, bodyVersion: 1,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, revisions: [],
            migrationRecipients: [{ recipientAccountId: 'project-owner', contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const },
                ...peer.projection, contentPublicKeyFingerprint: peer.verified.bindingFingerprint,
                encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
        } satisfies AccountEncryptionMigrationArtifactRow;
        const targetEncryption = await Encryption.create(ownerSecret);
        const inputs = emptyTransitionInventories;
        const build = (artifact: AccountEncryptionMigrationArtifactRow) => buildAccountEncryptionMigrationStorageDirectives({
            ...inputs, machines: [], todos: [], sessions: [], artifacts: [artifact],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption,
            scope: { ...inputs.scope, scope: { ...inputs.scope.scope, serverId } },
            targetAccountRecipient: owner.verified,
            readArtifactRecipients: async () => { throw new Error('Ordinary Version census returned 404'); },
        });
        const { migrationRecipients: _migrationRecipients, ...incomplete } = row;
        await expect(build(incomplete)).rejects.toThrow('inventory content is inconsistent');

        const result = await build(row);
        expect(result.artifacts).toMatchObject({ action: 'migrate', items: [{ artifactId: row.id,
            recipientKeyEnvelopes: [{ recipientAccountId: 'project-owner',
                recipientContentPublicKeyFingerprint: peer.verified.bindingFingerprint }] }] });
    });

    it('wraps the replacement Artifact key for current recipients and emits no envelopes for a plain target', async () => {
        const ownerSecret = new Uint8Array(32).fill(7);
        const targetEncryption = await Encryption.create(ownerSecret);
        const homeId = 'srv_artifact_conversion_test';
        const owner = await makeSignedAccountResourceRecipient({ homeId, accountId: 'account-a', recoverySecret: ownerSecret });
        const peer = await makeSignedAccountResourceRecipient({ homeId, accountId: 'peer', recoverySecret: new Uint8Array(32).fill(23) });
        const serverId = owner ? await saveAccountResourceRecipientTestHome(homeId) : 'home-a';
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const signingSecret = randomBytes(32);
        const signingPublic = ed25519.getPublicKey(signingSecret);
        const contentSecret = randomBytes(32);
        const contentPublic = x25519.getPublicKey(contentSecret);
        const fingerprint = computeContentPublicKeyFingerprint(contentPublic);
        const signature = signAccountContentKeyBindingV1({ accountSigningSecretKey: new Uint8Array([...signingSecret, ...signingPublic]), contentPublicKey: contentPublic });
        const oldEnvelope = Buffer.from(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: randomBytes(32), recipientPublicKey: contentPublic, randomBytes })).toString('base64');
        const workflowHeader = { kind: 'workflow-definition.v1', definitionId: artifactId,
            revision: { headerVersion: 1, bodyVersion: 3 }, metadata: { title: '  Shared  ' } };
        const expectedWorkflowHeader = { kind: workflowHeader.kind, definitionId: artifactId, metadata: { title: 'Shared' } };
        const source = { sessionId: 'source-session', runId: 'source-run', machineId: 'source-machine', path: 'private/workspace.txt', sha: 'a'.repeat(64) };
        const retainedProvenance = { savedBy: { kind: 'agent' as const, accountId: 'account-a', sessionId: 'historic-session' }, source, restoredFromBodyVersion: 1,
            checks: { by: { kind: 'agent' as const, accountId: 'account-a', sessionId: 'historic-session' }, at: 4, items: [{ name: 'Links', outcome: 'failed' as const }] } };
        const headProvenance = { savedBy: { kind: 'person' as const, accountId: 'account-a' }, source,
            checks: { by: { kind: 'person' as const, accountId: 'account-a' }, at: 5, items: [{ name: 'Opened on a phone', outcome: 'passed' as const }] } };
        expect(workflowDefinitionArtifactSharingAdapterV1.canShare({ artifactId, header: workflowHeader,
            revision: workflowHeader.revision })).toBe(true);
        const rows = [{ id: artifactId, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const, header: encodePlainArtifactStoredContent(workflowHeader),
            body: encodePlainArtifactStoredContent({ body: 'Private content' }), headerVersion: 1, bodyVersion: 3,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId, bodyVersion: 3, provenance: headProvenance }),
            provenanceDataEncryptionKey: null,
            revisions: [{ bodyVersion: 1, body: encodePlainArtifactStoredContent({ body: 'Retained private content' }),
                provenance: await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId, bodyVersion: 1, provenance: retainedProvenance }) }] }];
        const inputs = { ...emptyTransitionInventories, machines: [], todos: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials };
        const result = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption, artifacts: rows,
            scope: { ...inputs.scope, scope: { ...inputs.scope.scope, serverId } },
            targetAccountRecipient: owner?.verified,
            readArtifactRecipients: async () => ({ artifactId, ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain',
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [{ recipientAccountId: 'peer',
                    contentKey: { status: 'available', accountSigningPublicKey: Buffer.from(signingPublic).toString('hex'),
                        contentPublicKey: Buffer.from(contentPublic).toString('base64'), contentPublicKeySignature: Buffer.from(signature).toString('base64') },
                    ...peer?.projection, contentPublicKeyFingerprint: peer?.verified.bindingFingerprint ?? fingerprint,
                    encryptedDataKey: oldEnvelope, recipientContentPublicKeyFingerprint: fingerprint }] }),
        });
        if (result.artifacts.action !== 'migrate') throw new Error('Missing Artifact directive');
        const item = result.artifacts.items[0]!;
        expect(item.expectedDataEncryptionKey).toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        expect(item).toMatchObject({ expectedProvenance: rows[0]!.provenance, expectedProvenanceDataEncryptionKey: null });
        expect(item.recipientKeyEnvelopes?.map(row => row.recipientAccountId)).toEqual(['peer']);
        const tag = ENCRYPTED_DATA_KEY_OTHER_TAG;
        expect([
            readEncryptedDataKeyEnvelopeV1Base64Tag(item.dataEncryptionKey),
            readEncryptedDataKeyEnvelopeV1Base64Tag(item.provenanceDataEncryptionKey ?? ''),
            readEncryptedDataKeyEnvelopeV1Base64Tag(item.recipientKeyEnvelopes?.[0]?.encryptedDataKey ?? ''),
        ]).toEqual([ENCRYPTED_DATA_KEY_SELF_TAG, tag, tag]);
        const ownerKey = await targetEncryption.decryptEncryptionKey(item.dataEncryptionKey, { dataKeyPurpose: 'library-item', artifactId });
        expect(ownerKey).not.toBeNull();
        const privateKey = await targetEncryption.decryptEncryptionKey(item.provenanceDataEncryptionKey!, { dataKeyPurpose: 'artifact-provenance' });
        expect(privateKey).not.toBeNull();
        expect(privateKey).not.toEqual(ownerKey);
        await expect(openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId, bodyVersion: 3,
            provenance: item.provenance, dataKey: privateKey, contentDataKey: ownerKey })).resolves.toEqual(headProvenance);
        await expect(openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId, bodyVersion: 3,
            provenance: item.provenance, contentDataKey: ownerKey })).resolves.toEqual({ savedBy: headProvenance.savedBy, checks: headProvenance.checks });
        const [storedHeader] = await new AES256Encryption(ownerKey!).decrypt([new Uint8Array(Buffer.from(item.header, 'base64'))]);
        const { sealedFor, ...encryptedHeader } = storedHeader as Record<string, unknown>;
        expect(sealedFor).toEqual({ artifactId, ownerAccountId: 'account-a' });
        const targetHeader = WorkflowDefinitionArtifactHeaderV1Schema.parse(encryptedHeader);
        expect(encryptedHeader).toEqual({ ...expectedWorkflowHeader, revision: { headerVersion: 2, bodyVersion: 3 } });
        expect(workflowDefinitionArtifactSharingAdapterV1.canShare({ artifactId, header: targetHeader,
            revision: { headerVersion: 2, bodyVersion: 3 } })).toBe(true);
        expect(item.revisions).toHaveLength(1);
        expect(item.revisions[0]).toMatchObject({ bodyVersion: 1, expectedBody: rows[0]!.revisions[0]!.body });
        await expect(new ArtifactEncryption(ownerKey!).decryptBody(item.revisions[0]!.body))
            .resolves.toEqual({ body: 'Retained private content' });
        expect(item.revisions[0]!.expectedProvenance).toBe(rows[0]!.revisions[0]!.provenance);
        await expect(openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId, bodyVersion: 1,
            provenance: item.revisions[0]!.provenance, dataKey: privateKey, contentDataKey: ownerKey })).resolves.toEqual(retainedProvenance);
        const peerEnvelope = item.recipientKeyEnvelopes![0]!;
        if (peer) {
            const peerEncryption = await Encryption.create(new Uint8Array(32).fill(23));
            await expect(peerEncryption.decryptEncryptionKey(peerEnvelope.encryptedDataKey, { dataKeyPurpose: 'artifact' })).resolves.toEqual(ownerKey);
            await expect(peerEncryption.decryptEncryptionKey(peerEnvelope.encryptedProvenanceDataKey!, { dataKeyPurpose: 'artifact-provenance' })).resolves.toEqual(privateKey);
        } else {
            expect(openEncryptedDataKeyEnvelopeV1({ envelope: new Uint8Array(Buffer.from(peerEnvelope.encryptedDataKey, 'base64')),
                recipientSecretKeyOrSeed: contentSecret })).toEqual(ownerKey);
            expect(openEncryptedDataKeyEnvelopeV1({ envelope: new Uint8Array(Buffer.from(peerEnvelope.encryptedProvenanceDataKey!, 'base64')),
                recipientSecretKeyOrSeed: contentSecret })).toEqual(privateKey);
        }
        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'e2ee', toMode: 'plain',
            sourceEncryption: targetEncryption, targetEncryption: null, sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
            artifacts: [{ ...rows[0]!, header: item.header, body: item.body, dataEncryptionKey: item.dataEncryptionKey,
                provenance: item.provenance, provenanceDataEncryptionKey: item.provenanceDataEncryptionKey,
                headerVersion: 2, bodyVersion: 3,
                revisions: item.revisions.map(revision => ({
                    bodyVersion: revision.bodyVersion, body: revision.body, provenance: revision.provenance,
                })) }],
            readArtifactRecipients: async () => { throw new Error('Plain targets must not discover recipients'); },
        });
        expect(plain.artifacts).toMatchObject({ action: 'migrate', items: [{ dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }] });
        if (plain.artifacts.action !== 'migrate') throw new Error('Missing plain directive');
        expect(plain.artifacts.items[0]).toMatchObject({
            expectedDataEncryptionKey: item.dataEncryptionKey,
            expectedProvenance: item.provenance, expectedProvenanceDataEncryptionKey: item.provenanceDataEncryptionKey,
            provenanceDataEncryptionKey: null,
            recipientKeyEnvelopes: [],
            revisions: [{ bodyVersion: 1, expectedBody: item.revisions[0]!.body,
                expectedProvenance: item.revisions[0]!.provenance,
                body: encodePlainArtifactStoredContent({ body: 'Retained private content' }) }],
        });
        await expect(openArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId, bodyVersion: 3,
            provenance: plain.artifacts.items[0]!.provenance })).resolves.toEqual(headProvenance);
        await expect(openArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId, bodyVersion: 1,
            provenance: plain.artifacts.items[0]!.revisions[0]!.provenance })).resolves.toEqual(retainedProvenance);
        const plainStoredHeader = decodePlainArtifactStoredContent(plain.artifacts.items[0]!.header);
        const plainHeader = WorkflowDefinitionArtifactHeaderV1Schema.parse(plainStoredHeader);
        expect(plainStoredHeader).toEqual({ ...expectedWorkflowHeader, revision: { headerVersion: 3, bodyVersion: 3 } });
        expect(workflowDefinitionArtifactSharingAdapterV1.canShare({ artifactId, header: plainHeader,
            revision: { headerVersion: 3, bodyVersion: 3 } })).toBe(true);
    });

    it('starts the record of shared Artifacts with what the Plain Account shares, so a later member still gets a key', async () => {
        const homeId = 'srv_artifact_conversion_shares';
        const secret = new Uint8Array(32).fill(7);
        const encryption = await Encryption.create(secret);
        const owner = await makeSignedAccountResourceRecipient({ homeId, accountId: 'account-a', recoverySecret: secret });
        const peer = await makeSignedAccountResourceRecipient({ homeId, accountId: 'peer', recoverySecret: new Uint8Array(32).fill(23) });
        const serverId = await saveAccountResourceRecipientTestHome(homeId);
        const none = { accountIds: [], teamIds: [], groupIds: [] };
        const shares: ItemSharesV1 = { v: 1, kind: 'item_shares', itemKind: 'artifact',
            items: [{ id: 'placed', folderId: 'folder', audience: none }, { id: 'granted', audience: { ...none, teamIds: ['team'] } }],
            folders: [{ id: 'folder', audience: { ...none, accountIds: ['carol'] } }] };
        const key = buildItemSharesKvKeyV1('artifact');
        const inputs = { ...emptyTransitionInventories, machines: [], todos: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            fromMode: 'plain' as const, toMode: 'e2ee' as const, sourceEncryption: null, targetEncryption: encryption,
            scope: { ...emptyTransitionInventories.scope, scope: { ...emptyTransitionInventories.scope.scope, serverId } },
            targetAccountRecipient: owner.verified, artifactShares: shares,
            artifacts: ['placed', 'granted'].map(id => ({ id, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
                header: encodePlainArtifactStoredContent({ kind: 'example.note.v1', title: id }), headerVersion: 1,
                body: encodePlainArtifactStoredContent({ body: id }), bodyVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, revisions: [] })),
            // `peer` comes through a folder above this one that belongs to somebody else.
            readArtifactRecipients: async (artifactId: string) => ({ artifactId, ownerAccountId: 'account-a', access: 'owner' as const, encryptionMode: 'plain' as const,
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [{ recipientAccountId: 'peer',
                    contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const }, ...peer.projection,
                    contentPublicKeyFingerprint: peer.verified.bindingFingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] }) };
        const converted = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, workspace: [{ key, version: 2,
            value: await encodeAccountStoredJsonContent({ mode: 'plain', value: emptyItemSharesV1('artifact'), encryption: null }) }] });
        if (converted.workspace?.action !== 'migrate') throw new Error('Missing Workspace migration');
        const record = ItemSharesV1Schema.parse(await decodeAccountStoredJsonContent({ encoded: converted.workspace.items[0]!.value, expectedMode: 'e2ee', encryption }));
        expect(record).toEqual({ ...shares, items: [{ id: 'placed', folderId: 'folder', shown: ['peer'], audience: none }, shares.items[1]] });
        expect(['carol', 'peer', 'later'].filter(admitItemRecipientsV1(record, 'placed'))).toEqual(['carol', 'peer']);
        expect(admitItemRecipientsV1(record, 'granted')('later')).toBe(true);

        // Without a row to hold it, the record would be lost without a word.
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...inputs, workspace: [] })).rejects.toThrow('record of shared items');
    });

    it('starts the record of shared Tasks with the Team a Plain Account shares one with, so a later member still gets a key', async () => {
        const homeId = 'srv_task_conversion_shares';
        const secret = new Uint8Array(32).fill(7);
        const encryption = await Encryption.create(secret);
        const owner = await makeSignedAccountResourceRecipient({ homeId, accountId: 'account-a', recoverySecret: secret });
        const peer = await makeSignedAccountResourceRecipient({ homeId, accountId: 'peer', recoverySecret: new Uint8Array(32).fill(23) });
        const serverId = await saveAccountResourceRecipientTestHome(homeId);
        const key = buildItemSharesKvKeyV1('task');
        const row = (id: string) => ({ key: `todo.${id}`, version: 1, value: encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain',
            v: { id, title: id, done: false, createdAt: 1, updatedAt: 1 } })), 'base64') });
        const inputs = { ...emptyTransitionInventories, machines: [], artifacts: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            fromMode: 'plain' as const, toMode: 'e2ee' as const, sourceEncryption: null, targetEncryption: encryption,
            scope: { ...emptyTransitionInventories.scope, scope: { ...emptyTransitionInventories.scope.scope, serverId } },
            targetAccountRecipient: owner.verified,
            todos: [row('private'), { ...row('shared'), audience: { accountIds: [], teamIds: ['team'], groupIds: [] },
                resource: { ownerAccountId: 'account-a', access: 'owner' as const, encryptionMode: 'plain' as const, dataEncryptionKey: null, callerDataEncryptionKey: null,
                    recipients: [{ recipientAccountId: 'peer', contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const }, ...peer.projection,
                        contentPublicKeyFingerprint: peer.verified.bindingFingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] } }] };
        const reportPreparedShares = vi.fn();
        const converted = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, reportPreparedShares, workspace: [{ key, version: 2,
            value: await encodeAccountStoredJsonContent({ mode: 'plain', value: emptyItemSharesV1('task'), encryption: null }) }] });
        if (converted.workspace?.action !== 'migrate' || converted.todos.action !== 'migrate') throw new Error('Missing migration');
        const record = ItemSharesV1Schema.parse(await decodeAccountStoredJsonContent({ encoded: converted.workspace.items[0]!.value, expectedMode: 'e2ee', encryption }));
        const admits = (taskId: string) => admitItemRecipientsV1(record, buildTaskAddressKeyV1({ ownerAccountId: 'account-a', taskId }))('later');
        expect([admits('shared'), admits('private')]).toEqual([true, false]);
        expect(reportPreparedShares).toHaveBeenCalledExactlyOnceWith([record]);
        expect(converted.todos.items.find(item => item.key === 'todo.shared')?.recipientKeyEnvelopes?.map(envelope => envelope.recipientAccountId)).toEqual(['account-a', 'peer']);
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...inputs, workspace: [] })).rejects.toThrow('record of shared items');
    });

    it('starts the record of shared Discussions with whom a Plain Account shares each one', async () => {
        const secret = new Uint8Array(32).fill(7);
        const encryption = await Encryption.create(secret);
        const homeId = 'srv_discussion_conversion_shares';
        const owner = await makeSignedAccountResourceRecipient({ homeId, accountId: 'account-a', recoverySecret: secret });
        const serverId = await saveAccountResourceRecipientTestHome(homeId);
        const row = (discussionId: string) => ({ discussionId, titleContent: { t: 'plain' as const, v: { v: 1, title: discussionId } },
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, messages: [], recipients: { discussionId, ownerAccountId: 'account-a', encryptionMode: 'plain' as const,
                access: 'owner' as const, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } });
        const inputs = { ...emptyTransitionInventories, machines: [], artifacts: [], sessions: [], todos: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            fromMode: 'plain' as const, toMode: 'e2ee' as const, sourceEncryption: null, targetEncryption: encryption,
            scope: { ...emptyTransitionInventories.scope, scope: { ...emptyTransitionInventories.scope.scope, serverId } },
            targetAccountRecipient: owner.verified,
            discussionsInventory: { items: [row('private'), { ...row('shared'), audience: { accountIds: ['peer'], teamIds: ['team'], groupIds: [] } }] } };
        const converted = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, workspace: [{ key: buildItemSharesKvKeyV1('discussion'), version: 2,
            value: await encodeAccountStoredJsonContent({ mode: 'plain', value: emptyItemSharesV1('discussion'), encryption: null }) }] });
        if (converted.workspace?.action !== 'migrate') throw new Error('Missing migration');
        expect(ItemSharesV1Schema.parse(await decodeAccountStoredJsonContent({ encoded: converted.workspace.items[0]!.value, expectedMode: 'e2ee', encryption })))
            .toEqual({ ...emptyItemSharesV1('discussion'), items: [{ id: 'shared', audience: { accountIds: ['peer'], teamIds: ['team'], groupIds: [] } }] });
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...inputs, workspace: [] })).rejects.toThrow('record of shared items');
    });

    it('seals the key of a comment on an own item with the new key of that item', async () => {
        const secret = new Uint8Array(32).fill(7);
        const encryption = await Encryption.create(secret);
        const homeId = 'srv_comment_conversion';
        const owner = await makeSignedAccountResourceRecipient({ homeId, accountId: 'account-a', recoverySecret: secret });
        const serverId = await saveAccountResourceRecipientTestHome(homeId);
        const thread = (discussionId: string, commentedArtifactId?: string) => ({ discussionId, titleContent: { t: 'plain' as const, v: { v: 1, title: discussionId } },
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, messages: [], ...(commentedArtifactId ? { commentedArtifactId } : {}),
            recipients: { discussionId, ownerAccountId: 'account-a', encryptionMode: 'plain' as const,
                access: 'owner' as const, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] } });
        const converted = await buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories, machines: [], sessions: [], todos: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption, targetAccountRecipient: owner.verified,
            scope: { ...emptyTransitionInventories.scope, scope: { ...emptyTransitionInventories.scope.scope, serverId } },
            artifacts: ['plan', 'design'].map(id => ({ id, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
                header: encodePlainArtifactStoredContent({ kind: 'example.note.v1', title: id }), headerVersion: 1,
                body: encodePlainArtifactStoredContent({ body: id }), bodyVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, revisions: [] })),
            discussionsInventory: { items: [thread('on-plan', 'plan'), thread('on-somebody-elses', 'elsewhere'), thread('talk')] } });
        if (converted.artifacts.action !== 'migrate') throw new Error('Missing Artifact migration');
        const threads = new Map(converted.discussions!.items.map(item => [item.discussionId, item]));
        const planKey = await encryption.decryptEncryptionKey(converted.artifacts.items.find(item => item.artifactId === 'plan')!.dataEncryptionKey, { dataKeyPurpose: 'artifact' });
        const onPlan = threads.get('on-plan')!;
        const opened = await openDiscussionArtifactWrappedKeyV1('on-plan', onPlan.artifactWrappedKey!, planKey!, createUiTaskResourceCrypto(null).open);
        expect(opened).toEqual(await encryption.decryptEncryptionKey(onPlan.dataEncryptionKey, { dataKeyPurpose: 'discussion' }));
        expect(opened).toHaveLength(32);
        for (const id of ['on-somebody-elses', 'talk']) expect(threads.get(id)).not.toHaveProperty('artifactWrappedKey');
    });

    it('converts an existing personal Deployment Environment to an authenticated owner copy', async () => {
        const targetEncryption = await Encryption.create(new Uint8Array(32).fill(7));
        const { environment, content } = createDeploymentEnvironmentDetailV1();
        const artifactId = environment.contentArtifactId;
        const header = { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, environmentId: environment.id, title: content.name };
        const row = { id: artifactId, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
            header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body: JSON.stringify(content) }),
            headerVersion: environment.contentHeaderVersion, bodyVersion: environment.contentBodyVersion,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, revisions: [] };
        const inputs = { ...emptyTransitionInventories, machines: [], todos: [], sessions: [] };
        const migrated = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'plain', toMode: 'e2ee',
            sourceEncryption: null, targetEncryption, targetAccountRecipient: await targetRecipient(7), artifacts: [row],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            readArtifactRecipients: async () => ({ artifactId, ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain',
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] }),
        });
        if (migrated.artifacts.action !== 'migrate') throw new Error('Missing Environment directive');
        const item = migrated.artifacts.items[0]!;
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(item.dataEncryptionKey)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
        const key = await targetEncryption.decryptEncryptionKey(item.dataEncryptionKey, { dataKeyPurpose: 'artifact' });
        if (!key) throw new Error('Missing Environment content key');
        const encryption = new ArtifactEncryption(key);
        const openedHeader = await encryption.decryptHeaderRaw(item.header);
        expect(openedHeader).toMatchObject({ environmentId: environment.id });
        const openedBody = await encryption.decryptBody(item.body);
        if (!openedHeader || !openedBody) throw new Error('Missing opened Environment content');
        expect(readDeploymentEnvironmentArtifactV1({ ...environment, contentHeaderVersion: row.headerVersion + 1,
            contentBodyVersion: row.bodyVersion }, { artifactId, header: openedHeader,
            body: openedBody.body, revision: { headerVersion: row.headerVersion + 1, bodyVersion: row.bodyVersion } }))
            .toMatchObject({ ok: true, content });
    });

    it.each(['prompt_doc.v2', 'markdown'] as const)('converts an ID-bound prompt saved as %s in both directions', async kind => {
        const accountEncryption = await Encryption.create(new Uint8Array(32).fill(7));
        const id = '33333333-3333-4333-8333-333333333333';
        const dataKey = new Uint8Array(32).fill(13);
        const artifact = new ArtifactEncryption(dataKey);
        const header = { v: 1, kind, title: 'Saved prompt' };
        const body = JSON.stringify({ v: 1, markdown: 'Saved prompt', createdAtMs: 1, updatedAtMs: 1 });
        const row = { id, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const, dataKeyPurpose: 'artifact' as const,
            headerVersion: 1, bodyVersion: 1, revisions: [], header: await artifact.encryptHeader(header), body: await artifact.encryptBody({ body }),
            dataEncryptionKey: Buffer.from(await accountEncryption.sealOwnResourceDataKey(dataKey,
                { custody: 'content-root', purpose: 'library-item', artifactId: id })).toString('base64') };
        const inputs = { ...emptyTransitionInventories, machines: [], todos: [], sessions: [] };
        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'e2ee', toMode: 'plain',
            sourceEncryption: accountEncryption, targetEncryption: null, artifacts: [row],
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: tokenOnlyCredentials });
        if (plain.artifacts.action !== 'migrate') throw new Error('Missing plain Artifact');
        const opened = plain.artifacts.items[0]!;
        expect(decodePlainArtifactStoredContent(opened.body)).toEqual({ body });
        const encrypted = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, fromMode: 'plain', toMode: 'e2ee',
            sourceEncryption: null, targetEncryption: accountEncryption, targetAccountRecipient: await targetRecipient(7),
            artifacts: [{ ...row, header: opened.header, body: opened.body, dataEncryptionKey: opened.dataEncryptionKey }],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials });
        if (encrypted.artifacts.action !== 'migrate') throw new Error('Missing encrypted Artifact');
        const sealed = encrypted.artifacts.items[0]!;
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(sealed.dataEncryptionKey))
            .toBe(kind === 'prompt_doc.v2' ? ENCRYPTED_DATA_KEY_SELF_TAG : ENCRYPTED_DATA_KEY_OTHER_TAG);
        const key = await accountEncryption.decryptEncryptionKey(sealed.dataEncryptionKey, kind === 'prompt_doc.v2'
            ? { dataKeyPurpose: 'library-item', artifactId: id } : { dataKeyPurpose: 'artifact' });
        expect(await accountEncryption.decryptEncryptionKey(sealed.dataEncryptionKey,
            { dataKeyPurpose: 'library-item', artifactId: 'another-prompt' })).toBeNull();
        if (!key) throw new Error('Missing the saved prompt key');
        expect(await new ArtifactEncryption(key).decryptBody(sealed.body)).toMatchObject({ body });
    });

    it('keeps the owner as the author of a saved Domain when encryption is switched on', async () => {
        const targetEncryption = await Encryption.create(new Uint8Array(32).fill(7));
        const artifactId = '22222222-2222-4222-8222-222222222222';
        const migrated = await buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories, machines: [], todos: [], sessions: [],
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption, targetAccountRecipient: await targetRecipient(7),
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            artifacts: [{ id: artifactId, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
                header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, title: 'app.example.com' }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify({ hostname: 'app.example.com' }) }),
                headerVersion: 1, bodyVersion: 1, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, revisions: [] }],
            readArtifactRecipients: async () => ({ artifactId, ownerAccountId: 'account-a', access: 'owner', encryptionMode: 'plain',
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] }),
        });
        if (migrated.artifacts.action !== 'migrate') throw new Error('Missing Domain directive');
        expect(readEncryptedDataKeyEnvelopeV1Base64Tag(migrated.artifacts.items[0]!.dataEncryptionKey)).toBe(ENCRYPTED_DATA_KEY_SELF_TAG);
    });

    it('preserves unknown Artifact kinds and malformed required fields while canonicalizing readable Workflow headers across Account modes', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const inputs = { ...emptyTransitionInventories, targetAccountRecipient: await targetRecipient(7), machines: [], todos: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials };
        const headers = [
            { kind: 'future-document.v3', v: 2.9, title: null, sessions: 'future-format', customField: { private: true } },
            { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 8, bodyVersion: 9 },
                metadata: { title: 'Unusable workflow' }, extension: { preserve: true } },
            // Raw storage conversion must not repair an unsupported domain shape.
            { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 3 },
                metadata: { title: 'UI-produced workflow' }, title: null },
            { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 3 },
                metadata: { title: 'Development-intermediate workflow' }, savedBy: { kind: 'person', accountId: 'account-a' } },
        ];
        for (const [index, header] of headers.entries()) {
            const readable = index >= 2;
            expect(workflowDefinitionArtifactSharingAdapterV1.canShare({ artifactId, header,
                revision: { headerVersion: 1, bodyVersion: 3 } })).toBe(readable);
            const row = { id: artifactId, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const, header: encodePlainArtifactStoredContent(header), headerVersion: 1,
                body: encodePlainArtifactStoredContent({ body: 'Private content' }), bodyVersion: 3,
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, revisions: [] };
            const encrypted = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
                fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption, artifacts: [row],
                readArtifactRecipients: async () => ({ artifactId, ownerAccountId: 'account-a', access: 'owner',
                    encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] }),
            });
            if (encrypted.artifacts.action !== 'migrate') throw new Error('Missing encrypted Artifact directive');
            const item = encrypted.artifacts.items[0]!;
            const dataKey = await encryption.decryptEncryptionKey(item.dataEncryptionKey, header.kind === 'workflow-definition.v1'
                ? { dataKeyPurpose: 'library-item', artifactId } : { dataKeyPurpose: 'artifact' });
            if (!dataKey) throw new Error('Missing replacement key');
            const [sealedHeader] = await new AES256Encryption(dataKey).decrypt([new Uint8Array(Buffer.from(item.header, 'base64'))]);
            const { sealedFor, ...storedHeader } = sealedHeader as Record<string, unknown>;
            expect(sealedFor).toEqual({ artifactId, ownerAccountId: 'account-a' });
            const canonicalHeader = readable ? { kind: 'workflow-definition.v1', definitionId: artifactId,
                revision: { headerVersion: 2, bodyVersion: 3 }, metadata: header.metadata } : header;
            expect(storedHeader).toEqual(canonicalHeader);
            expect(WorkflowDefinitionArtifactHeaderV1Schema.safeParse(storedHeader).success).toBe(readable);
            const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
                fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, targetEncryption: null,
                sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
                artifacts: [{ ...row, header: item.header, body: item.body, dataEncryptionKey: item.dataEncryptionKey,
                    headerVersion: 2, bodyVersion: 3 }],
            });
            if (plain.artifacts.action !== 'migrate') throw new Error('Missing plain Artifact directive');
            expect(decodePlainArtifactStoredContent(plain.artifacts.items[0]!.header)).toEqual(readable
                ? { ...canonicalHeader, revision: { headerVersion: 3, bodyVersion: 3 } } : header);
            expect(WorkflowDefinitionArtifactHeaderV1Schema.safeParse(
                decodePlainArtifactStoredContent(plain.artifacts.items[0]!.header)).success).toBe(readable);
        }
    });

    it('preserves private history when the head has no attribution and refuses wrong revision identity', async () => {
        const targetEncryption = await Encryption.create(new Uint8Array(32).fill(7));
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const provenance = { savedBy: { kind: 'agent' as const, accountId: 'account-a', sessionId: 'history-only' } };
        const stored = await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId, bodyVersion: 1, provenance });
        const row = { id: artifactId, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const, header: encodePlainArtifactStoredContent({ title: 'History' }),
            body: encodePlainArtifactStoredContent({ body: 'Current' }), headerVersion: 1, bodyVersion: 3,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            revisions: [{ bodyVersion: 1, body: encodePlainArtifactStoredContent({ body: 'Historic' }), provenance: stored }] };
        const inputs = { ...emptyTransitionInventories, targetAccountRecipient: await targetRecipient(7), machines: [], todos: [], sessions: [],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            fromMode: 'plain' as const, toMode: 'e2ee' as const, sourceEncryption: null, targetEncryption };
        const result = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, artifacts: [row] });
        if (result.artifacts.action !== 'migrate') throw new Error('Missing directive');
        const item = result.artifacts.items[0]!;
        expect(item.provenance).toBeNull();
        const key = await targetEncryption.decryptEncryptionKey(item.provenanceDataEncryptionKey!, { dataKeyPurpose: 'artifact-provenance' });
        expect(key).not.toBeNull();
        await expect(openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId, bodyVersion: 1,
            provenance: item.revisions[0]!.provenance, dataKey: key, contentDataKey: await targetEncryption.decryptEncryptionKey(item.dataEncryptionKey, { dataKeyPurpose: 'artifact' }) })).resolves.toEqual(provenance);
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            artifacts: [{ ...row, revisions: [{ ...row.revisions[0]!, bodyVersion: 2 }] }] })).rejects.toMatchObject({ item: { kind: 'document' }, cause: expect.objectContaining({ message: expect.stringContaining('identity mismatch') }) });
    });

    it.each(['carried', 'empty'] as const)('keeps a %s managers part in both directions of the Account switch', async shape => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const details = await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId, bodyVersion: shape === 'carried' ? 1 : 2,
            writeManagers: true, provenance: shape === 'carried' ? { projectKey: '/private/kept', projectSourceId: 'private-source' } : {} });
        const original = readArtifactRevisionDetailsFrameV1({ mode: 'plain', provenance: details })?.managers;
        if (original?.t !== 'plain') throw new Error('Missing managers fixture');
        const managers = shape === 'carried' ? { ...original, from: 1 } : original;
        const provenance = encodeArtifactRevisionDetailsFrameV1('plain', { managers });
        const row = { id: artifactId, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
            header: encodePlainArtifactStoredContent({ title: 'Switch' }), body: encodePlainArtifactStoredContent({ body: 'Current' }),
            headerVersion: 1, bodyVersion: 2, provenance, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, revisions: [] };
        const inputs = { ...emptyTransitionInventories, targetAccountRecipient: await targetRecipient(7), machines: [], todos: [], sessions: [] };
        const encrypted = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs, artifacts: [row],
            fromMode: 'plain', toMode: 'e2ee', sourceEncryption: null, targetEncryption: encryption,
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials });
        if (encrypted.artifacts.action !== 'migrate') throw new Error('Missing encrypted directive');
        const head = encrypted.artifacts.items[0]!;
        const encryptedPart = readArtifactRevisionDetailsFrameV1({ mode: 'e2ee', provenance: head.provenance })?.managers;
        expect(encryptedPart).toMatchObject({ t: 'encrypted' });
        expect(encryptedPart?.from).toBe(managers.from);
        const plain = await buildAccountEncryptionMigrationStorageDirectives({ ...inputs,
            fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, targetEncryption: null,
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
            artifacts: [{ ...row, headerVersion: 2, header: head.header, body: head.body, dataEncryptionKey: head.dataEncryptionKey,
                provenance: head.provenance, provenanceDataEncryptionKey: head.provenanceDataEncryptionKey }] });
        if (plain.artifacts.action !== 'migrate') throw new Error('Missing plain directive');
        expect(readArtifactRevisionDetailsFrameV1({ mode: 'plain', provenance: plain.artifacts.items[0]?.provenance }))
            .toEqual({ managers });
    });

    it('rejects an Artifact key-marker disagreement with the persisted source Account mode before transforming retained history', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const row = { id: '11111111-1111-4111-8111-111111111111',
            ownership: { kind: 'ordinary' as const },
            publicAudience: 'none' as const,
            header: encodePlainArtifactStoredContent({ title: 'Plain head' }), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: 'Head' }), bodyVersion: 3,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            revisions: [{ bodyVersion: 1, body: encodePlainArtifactStoredContent({ body: 'Retained' }) }] };
        await expect(buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories,
            machines: [], todos: [], artifacts: [row], sessions: [], fromMode: 'e2ee', toMode: 'plain',
            sourceEncryption: encryption, targetEncryption: null,
            sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
        })).rejects.toMatchObject({ item: { kind: 'artifact' }, cause: expect.objectContaining({ message: expect.stringContaining('source Account mode') }) });
    });

    it.each(['machines', 'artifacts', 'todos'] as const)('yields during owned %s conversion with the same census reads', async kind => {
        const ids = Array.from({ length: 50 }, (_, index) => `item-${index}`);
        const targetEncryption = await Encryption.create(new Uint8Array(32).fill(7));
        const targetAccountRecipient = await targetRecipient(7);
        const readArtifactRecipients = vi.fn(emptyTransitionInventories.readArtifactRecipients);
        const machines = kind === 'machines' ? ids.map(id => ({
            id, metadata: encodePlainMachineStoredContent({ host: id, platform: 'linux', happyCliVersion: '0.2.10', happyHomeDir: '/tmp/happier', homeDir: '/tmp' }),
            metadataVersion: 1, daemonState: null, daemonStateVersion: 0, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
        })) : [];
        const artifacts = kind === 'artifacts' ? ids.map(id => ({
            id, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
            header: encodePlainArtifactStoredContent({ title: id }), headerVersion: 1,
            body: encodePlainArtifactStoredContent({ body: 'Plain body' }), bodyVersion: 1,
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, revisions: [],
        })) : [];
        const todos = kind === 'todos' ? ids.map(id => ({
            key: `todo.${id}`, version: 1,
            value: Buffer.from(JSON.stringify({ t: 'plain', v: { id, title: id, done: false, createdAt: 1, updatedAt: 1 } })).toString('base64'),
            resource: { ownerAccountId: 'account-a', access: 'owner' as const, encryptionMode: 'plain' as const,
                dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [] },
        })) : [];
        // The native AES test adapter normally uses Web Crypto, which can release the event loop by itself.
        // Keep the platform ciphertext format but complete AES inside the same turn to exercise the batching pause.
        const encrypt = vi.spyOn(nativeEncryption, 'encryptAsyncAES').mockImplementation(async (value, key) => {
            const nonce = randomBytes(12);
            const ciphertext = gcm(Buffer.from(String(key), 'base64'), nonce).encrypt(Buffer.from(String(value)));
            return Buffer.concat([nonce, ciphertext]).toString('base64');
        });
        let responsive = false;
        const timer = setTimeout(() => { responsive = true; }, 0);
        try {
            const result = await buildAccountEncryptionMigrationStorageDirectives({
                ...emptyTransitionInventories, fromMode: 'plain', toMode: 'e2ee',
                sourceEncryption: null, targetEncryption, targetAccountRecipient,
                machines, artifacts, todos, sessions: [], sessionSourceCredentials: tokenOnlyCredentials,
                sessionTargetCredentials: legacyCredentials, readArtifactRecipients,
            });
            expect(result[kind]).toMatchObject({ action: 'migrate' });
            const converted = result[kind];
            expect(converted.action === 'migrate' && converted.items).toHaveLength(ids.length);
            expect(readArtifactRecipients.mock.calls.map(([id]) => id)).toEqual(artifacts.map(row => row.id));
            expect(responsive).toBe(true);
        } finally {
            clearTimeout(timer);
            encrypt.mockRestore();
        }
    });

    it('rewrites complete plaintext Machine, Todo, Artifact, and Session inventories for e2ee', async () => {
        const targetEncryption =
            await Encryption.create(new Uint8Array(32).fill(7));
        const artifactId = '00000000-0000-4000-8000-000000000001';

        const recipient = await targetRecipient(7);
        const result =
            await buildAccountEncryptionMigrationStorageDirectives({
                toMode: 'e2ee',
                fromMode: 'plain',
                sourceEncryption: null,
                targetEncryption, targetAccountRecipient: recipient,
                machines: [{
                    id: 'machine-1',
                    metadata: encodePlainMachineStoredContent({
                        host: 'plain-host',
                        platform: 'darwin',
                        happyCliVersion: '0.2.10',
                        happyHomeDir: '/tmp/happier',
                        homeDir: '/tmp',
                    }),
                    metadataVersion: 2,
                    daemonState: encodePlainMachineStoredContent({
                        status: 'running',
                    }),
                    daemonStateVersion: 3,
                    dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                }],
                todos: [{
                    key: 'todo.index',
                    value: await encodeAccountStoredJsonContent({
                        mode: 'plain',
                        value: { undoneOrder: [], completedOrder: [] },
                        encryption: null,
                    }),
                    version: 4,
                }],
                artifacts: [{
                    id: artifactId,
                    ownership: { kind: 'ordinary' },
                    publicAudience: 'none',
                    header: encodePlainArtifactStoredContent({
                        title: 'Plain artifact',
                    }),
                    headerVersion: 5,
                    body: encodePlainArtifactStoredContent({
                        body: 'Plain body',
                    }),
                    bodyVersion: 6,
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    revisions: [],
                }],
                sessions: [{
                    id: 'session-active',
                    metadataLayoutVersion: 1,
                    metadataVersion: 7,
                    agentStateVersion: 8,
                    ownerMetadata: {
                        t: 'plain',
                        v: { v: 1, sessionId: 'session-active', workspace: { machineId: 'machine-1' } },
                    },
                }],
                ...emptyTransitionInventories,
                sessionSourceCredentials: tokenOnlyCredentials,
                sessionTargetCredentials: legacyCredentials,
            });

        expect(result.machines).toMatchObject({
            action: 'migrate',
            items: [{
                machineId: 'machine-1',
                expectedMetadataVersion: 2,
                expectedDaemonStateVersion: 3,
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(recipient.publicKey),
            }],
        });
        expect(result.todos).toMatchObject({
            action: 'migrate',
            items: [{
                key: 'todo.index',
                expectedVersion: 4,
            }],
        });
        expect(result.artifacts).toMatchObject({
            action: 'migrate',
            items: [{
                artifactId,
                expectedHeaderVersion: 5,
                expectedBodyVersion: 6,
            }],
        });
        expect(result.sessions).toMatchObject({
            action: 'migrate',
            items: [{
                sessionId: 'session-active',
                expectedMetadataLayoutVersion: 1,
                expectedOwnerMetadata: {
                    t: 'plain',
                    v: { v: 1, sessionId: 'session-active', workspace: { machineId: 'machine-1' } },
                },
                ownerMetadata: { t: 'encrypted' },
            }],
        });
        if (result.sessions.action !== 'migrate') {
            throw new Error('expected Session migration');
        }
        expect(openSessionOwnerMetadataEnvelopeV1({
            accountMode: 'e2ee',
            envelope: result.sessions.items[0]!.ownerMetadata,
            material: {
                type: 'legacy',
                secret: new Uint8Array(32).fill(7),
            },
        })).toEqual({ ok: true, ownerMetadata: { v: 1, workspace: { machineId: 'machine-1' } } });
        expect(result.machines.action === 'migrate'
            && result.machines.items[0]?.dataEncryptionKey)
            .not.toBe(MACHINE_PLAIN_DATA_KEY_MARKER);
        expect(result.artifacts.action === 'migrate'
            && result.artifacts.items[0]?.dataEncryptionKey)
            .not.toBe(ARTIFACT_PLAIN_DATA_KEY_MARKER);
    });

    it('preserves trusted Home Session owner metadata through either Account mode transition', async () => {
        const ownerMetadata = { t: 'plain', v: { v: 1, sessionId: 'home-session', workspace: { name: 'Cloud title' } } } as const;
        const session = { id: 'home-session', encryptionMode: 'plain', runtimePlacement: { kind: 'home' },
            metadataLayoutVersion: 1, metadataVersion: 3, agentStateVersion: 2, ownerMetadata } as const;
        const input = {
            ...emptyTransitionInventories,
            sourceEncryption: null, targetEncryption: null,
            machines: [], todos: [], artifacts: [], sessions: [session],
        };
        const encrypted = await buildAccountEncryptionMigrationStorageDirectives({ ...input,
            fromMode: 'plain', toMode: 'e2ee', sessionSourceCredentials: tokenOnlyCredentials,
            sessionTargetCredentials: legacyCredentials, targetAccountRecipient: await targetRecipient(7),
        });
        const decrypted = await buildAccountEncryptionMigrationStorageDirectives({ ...input,
            fromMode: 'e2ee', toMode: 'plain', sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
        });
        for (const result of [encrypted, decrypted]) {
            expect(result.sessions).toMatchObject({ action: 'migrate', items: [{ sessionId: session.id,
                expectedOwnerMetadata: ownerMetadata, ownerMetadata,
            }] });
        }
    });

    it('turns encryption off although a Workflow step on another person’s computer was never opened', async () => {
        const foreign = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 0 }),
            material: { type: 'contentRoot', contentRoot: new Uint8Array(32).fill(33) }, ownerMetadata: { v: 1 },
            randomBytes: length => new Uint8Array(length).fill(11) });
        const receivedCopy = encodeBase64(Uint8Array.from({ length: ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[ENCRYPTED_DATA_KEY_OTHER_TAG].bytes },
            (_, index) => index ? 7 : ENCRYPTED_DATA_KEY_OTHER_TAG));
        // The person opened this one before: its facts are sealed for the Account, its key is still the received one.
        const taken = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret: new Uint8Array(32).fill(7) }, randomBytes: length => new Uint8Array(length).fill(11),
            ownerMetadata: { v: 1, workspace: { machineId: 'friend-computer', path: '/work/site' } } });
        const step = (id: string) => ({ id, metadataLayoutVersion: 1 as const, metadataVersion: 1, agentStateVersion: 1, ownerMetadata: foreign,
            encryptionMode: 'e2ee' as const, origin: { kind: 'run_step' as const, runId: 'run-1' }, dataEncryptionKey: receivedCopy });
        const { origin: _origin, ...ordinary } = step('ordinary');
        const convert = (sessions: Parameters<typeof buildAccountEncryptionMigrationStorageDirectives>[0]['sessions']) =>
            buildAccountEncryptionMigrationStorageDirectives({ ...emptyTransitionInventories, fromMode: 'e2ee', toMode: 'plain',
                sourceEncryption: null, targetEncryption: null, machines: [], todos: [], artifacts: [], sessions,
                sessionSourceCredentials: legacyCredentials, sessionTargetCredentials: null,
                openStepSessionOwnerMetadata: async row => row.id === 'genuine'
                    ? { v: 1, sessionId: 'genuine', sessionKeyDigest: computeSessionKeyDigestV1('genuine', new Uint8Array(32).fill(7)), workspace: { machineId: 'friend-computer', path: '/work/site' } }
                    : row.id === 'run-gone' ? 'retain' : null });
        const converted = (await convert([step('genuine'), step('run-gone'), { ...step('opened-before'), ownerMetadata: taken }])).sessions;
        expect(converted).toMatchObject({ action: 'migrate', items: [
            { sessionId: 'genuine', expectedOwnerMetadata: foreign,
                ownerMetadata: { t: 'plain', v: { v: 1, workspace: { machineId: 'friend-computer', path: '/work/site' } } } },
            { sessionId: 'run-gone', expectedOwnerMetadata: foreign, ownerMetadata: foreign },
            { sessionId: 'opened-before', expectedOwnerMetadata: taken,
                ownerMetadata: { t: 'plain', v: { v: 1, workspace: { machineId: 'friend-computer', path: '/work/site' } } } },
        ] });
        // The name goes. Which key the Session has stays true, because the change keeps its key.
        expect(converted.action === 'migrate' && converted.items[0]?.ownerMetadata).toEqual({ t: 'plain', v: {
            v: 1, sessionKeyDigest: computeSessionKeyDigestV1('genuine', new Uint8Array(32).fill(7)),
            workspace: { machineId: 'friend-computer', path: '/work/site' },
        } });
        const reenabled = await buildAccountEncryptionMigrationStorageDirectives({
            ...emptyTransitionInventories, fromMode: 'plain', toMode: 'e2ee',
            sourceEncryption: null, targetEncryption: null, machines: [], todos: [], artifacts: [],
            sessions: [step('run-gone')],
            sessionSourceCredentials: tokenOnlyCredentials, sessionTargetCredentials: legacyCredentials,
            targetAccountRecipient: await targetRecipient(7),
        });
        expect(reenabled.sessions).toEqual({ action: 'migrate', items: [{ sessionId: 'run-gone',
            expectedMetadataLayoutVersion: 1,
            expectedOwnerMetadata: foreign, ownerMetadata: foreign,
        }] });
        await expect(convert([ordinary])).rejects.toMatchObject({ name: 'HappyError', canTryAgain: true });
        await expect(convert([step('unopened')])).rejects.toMatchObject({ name: 'HappyError', canTryAgain: true });
    });

    it('builds every Session replacement beyond the former 500-item ceiling', async () => {
        const material = {
            type: 'legacy' as const,
            secret: new Uint8Array(32).fill(7),
        };
        const sourceOwnerMetadata = sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material,
            ownerMetadata: { v: 1 },
            randomBytes: (length) => new Uint8Array(length).fill(11),
        });

        const result = await buildAccountEncryptionMigrationStorageDirectives({
            toMode: 'plain',
            fromMode: 'e2ee',
            sourceEncryption: null,
            targetEncryption: null,
            machines: [],
            todos: [],
            artifacts: [],
            sessions: Array.from({ length: 501 }, (_, index) => ({
                id: `session-${index}`,
                metadataLayoutVersion: 1 as const,
                metadataVersion: index,
                agentStateVersion: index,
                ownerMetadata: sourceOwnerMetadata,
            })),
            ...emptyTransitionInventories,
            sessionSourceCredentials: legacyCredentials,
            sessionTargetCredentials: null,
        });

        expect(result.sessions.action).toBe('migrate');
        if (result.sessions.action !== 'migrate') {
            throw new Error('expected Session migration');
        }
        expect(result.sessions.items).toHaveLength(501);
        expect(result.sessions.items.at(-1)).toMatchObject({
            sessionId: 'session-500',
            ownerMetadata: { t: 'plain', v: { v: 1 } },
        });
    });

    it('uses strict empty assertions rather than inventing migration work', async () => {
        await expect(
            buildAccountEncryptionMigrationStorageDirectives({
                toMode: 'plain',
                fromMode: 'e2ee',
                sourceEncryption: null,
                targetEncryption: null,
                machines: [],
                todos: [],
                artifacts: [],
                sessions: [],
                ...emptyTransitionInventories,
                sessionSourceCredentials: tokenOnlyCredentials,
                sessionTargetCredentials: null,
            }),
        ).resolves.toEqual({
            machines: { action: 'assert_empty' },
            todos: { action: 'assert_empty' },
            artifacts: { action: 'assert_empty' },
            sessions: { action: 'assert_empty' },
            reviewComments: { action: 'assert_empty' },
            sessionOrganization: { action: 'assert_empty' },
            pets: { action: 'assert_empty' },
        });
    });

    it('names a Task no key opens, and leaves the Task list and a lost connection their own error', async () => {
        const encryption = await Encryption.create(new Uint8Array(32).fill(7));
        const otherKey = await Encryption.create(new Uint8Array(32).fill(8));
        const closed = async (value: unknown) => await encodeAccountStoredJsonContent({ mode: 'e2ee', value, encryption: otherKey });
        const turnOff = (row: Parameters<typeof buildAccountEncryptionTodosDirective>[0]['rows'][number], decryptRaw = encryption.decryptRaw.bind(encryption)) =>
            buildAccountEncryptionTodosDirective({ fromMode: 'e2ee', toMode: 'plain', rows: [row], scope: emptyTransitionInventories.scope,
                sourceEncryption: encryption, targetEncryption: null, sourceRawEncryption: { decryptRaw }, targetRawEncryption: null });
        const task = { key: 'todo.private', version: 3, value: await closed({ id: 'private', title: 'Task', done: false, createdAt: 1, updatedAt: 1 }) };
        await expect(turnOff(task)).rejects.toMatchObject({ item: { kind: 'task' } });
        const wrappedForSomebodyElse = Buffer.from(await otherKey.encryptEncryptionKey(new Uint8Array(32).fill(42), { suite: 'legacy', purpose: 'session' })).toString('base64');
        const shared = { key: 'todo.shared', version: 3, value: Buffer.from(JSON.stringify({ t: 'encrypted', k: 'task', c: 'AAAA' })).toString('base64'),
            resource: { ownerAccountId: 'account-a', access: 'owner' as const, encryptionMode: 'e2ee' as const,
                dataEncryptionKey: wrappedForSomebodyElse, callerDataEncryptionKey: wrappedForSomebodyElse, recipients: [] } };
        await expect(turnOff(shared)).rejects.toMatchObject({ item: { kind: 'task' } });
        await expect(turnOff({ key: 'todo.index', version: 3, value: await closed({ undoneOrder: [], completedOrder: [] }) }))
            .rejects.toMatchObject({ code: 'todo_stored_content_unavailable', key: 'todo.index' });
        const lostConnection = new TypeError('Failed to fetch');
        await expect(turnOff(task, async () => { throw lostConnection; })).rejects.toMatchObject({ code: 'todo_stored_content_unavailable', cause: lostConnection });
    });

    it('rejects a malformed Todo inventory through the canonical Todo codec', async () => {
        await expect(
            buildAccountEncryptionMigrationStorageDirectives({
                toMode: 'plain',
                fromMode: 'e2ee',
                sourceEncryption: null,
                targetEncryption: null,
                machines: [],
                todos: [{
                    key: 'todo.index',
                    value: await encodeAccountStoredJsonContent({
                        mode: 'plain',
                        value: {
                            undoneOrder: 'invalid',
                            completedOrder: [],
                        },
                        encryption: null,
                    }),
                    version: 4,
                }],
                artifacts: [],
                sessions: [],
                ...emptyTransitionInventories,
                sessionSourceCredentials: tokenOnlyCredentials,
                sessionTargetCredentials: null,
            }),
        ).rejects.toMatchObject({
            code: 'todo_stored_content_unavailable',
            key: 'todo.index',
        });
    });

    it('rejects Todo transition inventory whose source envelope disagrees with the exact source Account mode', async () => {
        const encryption = await Encryption.create(
            new Uint8Array(32).fill(7),
        );
        const encryptedIndex = await encodeAccountStoredJsonContent({
            mode: 'e2ee',
            value: { undoneOrder: [], completedOrder: [] },
            encryption,
        });
        const plainIndex = await encodeAccountStoredJsonContent({
            mode: 'plain',
            value: { undoneOrder: [], completedOrder: [] },
            encryption: null,
        });

        for (const mismatch of [
            {
                fromMode: 'plain' as const,
                toMode: 'e2ee' as const,
                value: encryptedIndex,
                sourceEncryption: encryption,
                targetEncryption: encryption,
                sourceCredentials: tokenOnlyCredentials,
                targetCredentials: legacyCredentials,
            },
            {
                fromMode: 'e2ee' as const,
                toMode: 'plain' as const,
                value: plainIndex,
                sourceEncryption: encryption,
                targetEncryption: null,
                sourceCredentials: legacyCredentials,
                targetCredentials: null,
            },
        ]) {
            await expect(
                buildAccountEncryptionMigrationStorageDirectives({
                    fromMode: mismatch.fromMode,
                    toMode: mismatch.toMode,
                    sourceEncryption: mismatch.sourceEncryption,
                    targetEncryption: mismatch.targetEncryption,
                    machines: [],
                    todos: [{
                        key: 'todo.index',
                        value: mismatch.value,
                        version: 4,
                    }],
                    artifacts: [],
                    sessions: [],
                    ...emptyTransitionInventories,
                    sessionSourceCredentials:
                        mismatch.sourceCredentials,
                    sessionTargetCredentials:
                        mismatch.targetCredentials,
                }),
            ).rejects.toMatchObject({
                code: 'todo_stored_content_unavailable',
                key: 'todo.index',
                reason: 'account_mode_mismatch',
            });
        }
    });

    it('rejects an encrypted Session owner envelope when source material is unavailable', async () => {
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: {
                type: 'legacy',
                secret: new Uint8Array(32).fill(4),
            },
            ownerMetadata: { v: 1 },
            randomBytes: (length) => new Uint8Array(length).fill(2),
        });
        await expect(
            buildAccountEncryptionMigrationStorageDirectives({
                toMode: 'plain',
                fromMode: 'e2ee',
                sourceEncryption: null,
                targetEncryption: null,
                machines: [],
                todos: [],
                artifacts: [],
                sessions: [{
                    id: 'session-locked',
                    metadataLayoutVersion: 1,
                    metadataVersion: 3,
                    agentStateVersion: 4,
                    ownerMetadata,
                }],
                ...emptyTransitionInventories,
                sessionSourceCredentials: tokenOnlyCredentials,
                sessionTargetCredentials: null,
            }),
        ).rejects.toMatchObject({ name: 'HappyError', canTryAgain: true });
    });

    it('rejects a Session source envelope that disagrees with the source Account mode', async () => {
        const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: {
                type: 'legacy',
                secret: new Uint8Array(32).fill(7),
            },
            ownerMetadata: { v: 1 },
            randomBytes: (length) => new Uint8Array(length).fill(2),
        });
        await expect(
            buildAccountEncryptionMigrationStorageDirectives({
                toMode: 'e2ee',
                fromMode: 'plain',
                sourceEncryption: null,
                targetEncryption: null,
                machines: [],
                todos: [],
                artifacts: [],
                sessions: [{
                    id: 'session-wrong-source',
                    metadataLayoutVersion: 1,
                    metadataVersion: 3,
                    agentStateVersion: 4,
                    ownerMetadata,
                }],
                ...emptyTransitionInventories,
                sessionSourceCredentials: legacyCredentials,
                sessionTargetCredentials: legacyCredentials,
            }),
        ).rejects.toMatchObject({
            code: 'session_owner_metadata_account_mode_mismatch',
            name: 'HappyError',
        });
    });

});
