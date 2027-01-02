import { isReservedTeamHostedDeploymentArtifactId, teamHostedDeploymentArtifactId, teamHostedDeploymentReceiptWhere, type TeamHostedDeploymentReceiptScope } from './teamHostedDeploymentArtifact';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, projectApprovalProfileCredentialRulesV1, readApprovalProfileArtifactV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import type { ApprovalProfileRulesChangeV1 } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { withdrawBoundApiTokenGrantsInTx, type ProfileRulesUpdate } from '@/app/auth/apiTokenProfileBindings';
import { removeHostedDataViewsForArtifactInTx } from '@/app/dataViews/hostedDataViewRemovalService';
import { REVIEW_ARTIFACT_KIND_V1, type ReviewCreateMetadataV1, type ReviewMetadataWriteV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { InvalidReviewRoundStateError, linkReviewWorkflowRunInTx, writeReviewRoundState } from '@/app/reviews/reviewRecordService';
import { WorkflowRunAccessError } from '@/app/workflows/workflowRunAccess';
import { logUnexpectedRequestError } from '@/app/api/utils/logUnexpectedRequestError';
import { resolveReviewCreationPolicyInTx } from '@/app/reviews/reviewCreationPolicy';
import { isTransactionStorageError, readDatabaseErrorCode } from '@/storage/transactionErrors';
import { readArtifactReviewGraphsInTx, artifactReviewGraphMatches, artifactReviewGraphReplacementValid, writeArtifactReviewGraphInTx } from './artifactReviewGraphAccountEncryptionMigration';
import { readArtifactActionTriggerDefinitionsInTx, artifactActionTriggerDefinitionsMatch, artifactActionTriggerDefinitionsReplacementValid,
    writeArtifactActionTriggerDefinitionsInTx, type ArtifactActionTriggerDefinitionMigrationRow } from './artifactActionTriggerDefinitionsAccountEncryptionMigration';
import type { ArtifactReviewGraphAccountEncryptionMigrationV1 } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import type { ArtifactActionTriggerDefinitionsAccountEncryptionMigrationV1 } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import type { Prisma } from '@prisma/client';
import { artifactIdScopeMatchesAccountV1, type ArtifactIdScopeV1 } from '@happier-dev/protocol';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { afterTx, inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { eventRouter } from '@/app/events/connectionEventRouter';
import { buildUpdateArtifactUpdate } from '@/app/events/artifactEventPayloadBuilders';
import { buildAccountChangeWakeUpdate } from '@/app/events/eventPayloadBuilders';
import { randomKeyNaked } from '@/utils/keys/randomKeyNaked';
import * as privacyKit from 'privacy-kit';
import { artifactConversionBlobKey, artifactConversionBlobCustody, type PreparedArtifactAccountEncryptionConversionBlob, type PreparedArtifactAccountEncryptionConversionBlobs } from './artifactEncryptionConversionBlobService';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { readHomeEffectiveEnv } from '@/app/features/catalog/serverFeatureGate';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { prismaRuntime, isPrismaErrorCode } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readArtifactStorageEnv } from '@/app/features/catalog/readFeatureEnv';
import { deletePrivateFile, PrivateStorageUnavailableError } from '@/storage/blob/files';
import { dropArtifactDesignCoversInTx } from './artifactDesignCoverService';
import { discardAfterRefusal } from '@/storage/privateFiles/accountPrivateFileCustody';
import { decodeArtifactKindV1, deriveArtifactStoredKindV1, DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1, getArtifactContentDeliveryPolicyV1, isDesignArtifactKindV1, PUBLIC_PAGE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { deriveArtifactPublicPageIdentityV1 } from '@happier-dev/protocol/actions/executor/workflowPublicLinkCopy';
import type { ArtifactKindWriteBatchInputV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1, isDeploymentArtifactKindV1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { prepareArtifactBlobCandidate, storeArtifactBlobCandidate, prepareArtifactBlobWrite, admitArtifactBlobWriteInTx, completeArtifactBlobCandidateCustodyInTx, discardArtifactBlobCandidate, cleanupArtifactOrphanBlobs, captureArtifactOrphanBlobsInTx, cleanupArtifactOrphanBlobsAfterCommit, cleanupRejectedArtifactBlobUploads, artifactBlobRejectedUploadReuseKey, type PreparedArtifactBlobWrite, type ArtifactBlobWriteInput } from './artifactBlobService';
import { acquireAccountChangePublicationLocksInTx, afterAccountChangePublication, markAccountChanged, markAccountsChanged, markAccountProjectionChanges, type AccountChangePublication } from "@/app/changes/markAccountChanged";
import { readArtifactKindsV1 } from '@happier-dev/protocol/changes';
import {
    deriveAccountEncryptionCurrentnessFromRow,
    projectResourceBirthRecipientState,
    readAccountResourceRecipientAdmissionsInTx,
    readCurrentAccountResourceRecipientsInTx,
} from "@/app/encryption/accountContentKeyAdmission";
import type { AccountEncryptionMigrateArtifactsDirective, AccountReleasedContentConversionRequestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { ARTIFACT_VIEW_ONLY_V1, ArtifactRecipientKeyEnvelopesV1Schema, canWriteArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { readArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { ArtifactBlobReferenceV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { resolveResourceBirthEnvelopeV1, type VerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { isLegacyEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { checkArtifactAccountStorageMigrationBudgetInTx, checkArtifactBlobUploadBudgetInSnapshot, checkArtifactStorageBudgetInTx, homeMaySetArtifactAccountLimit, projectArtifactStorageWriteInTx, readProjectPinnedArtifactBodyVersionsInTx, retainArtifactBodyRevisionInTx, type ArtifactQuotaExceeded } from "./artifactStorageService";
import {
    openArtifactDesignBuildManifest,
    openArtifactDesignBuildDecisions,
    storeArtifactDesignBuildManifest,
    sealArtifactDesignBuildDecisions,
    artifactDataKeyMatchesAccountMode,
    artifactProvenanceMatchesAccountMode,
    artifactStoredProvenanceMatchesAccountMode,
    artifactStoredContentMatchesAccountMode, HOSTED_DEPLOYMENT_ARTIFACT_STORED_KINDS_V1, isHostedDeploymentArtifactStoredKind,
    artifactUpdateMatchesStoredMode,
    isPlainArtifactDataKeyBytes,
    openArtifactStoredContentBytes,
    openArtifactProvenanceBytes,
    openArtifactStoredContentPair,
    prepareArtifactRevisionDetailsWrite,
    stripPlainArtifactHeaderLocation,
    storePlainArtifactDbBytes,
} from "./artifactStoredContent";
import {
    artifactClassificationFromRelations,
    isApprovalStoredKind,
    artifactOrdinaryWhere,
    artifactOrdinarySqlPredicate,
    artifactVisibleWhere,
    artifactWriteKind,
} from "./artifactClassification";
import {
    readArtifactForCallerInTx,
    readArtifactRecipientCensusInTx,
    readVersionAccountEncryptionMigrationRecipientsInTx,
    readArtifactRecipientPublicationsInTx,
    readArtifactHintPublicationsInTx,
    resolveArtifactAudiencesInTx,
    admitArtifactHintBatchInTx,
    artifactRecipientEnvelopesSelect,
    readAdmittedArtifactEditorHeadersInTx,
    type ArtifactHeaderForCaller,
    type ArtifactAccess,
    resolveArtifactAccessInTx,
    resolveArtifactAudienceInTx,
    acquireArtifactPublicationLocksInTx,
    admitArtifactMutationInTx,
    mayManageDeploymentTargetLinkGrantsAsActorInTx,
    applyArtifactPublicationGrantsInTx,
    resolveArtifactPublicationAdmissionIntent,
    applyArtifactRecipientKeyEnvelopesInTx,
    applyInitialTeamArtifactRecipientEnvelopesInTx,
    projectArtifactPublicAudience,
    projectArtifactRevisionMetadata,
    isArtifactAudienceContainedInTx,
    type ArtifactMutationAdmission,
    type ArtifactMutationTransactionGuard,
    type ArtifactForCaller,
    projectArtifactBodyWriter,
} from "./artifactAccessService";
import { admitArtifactMemoryDecisionInTx, type ArtifactMemoryDecisionWriteContext, type MemoryDecisionAdmissionError } from './artifactMemoryDecisionAdmission';
import { publishWorkflowActionIndexChangedInTx } from '@/app/automations/automationActionIndex';
import { resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { isProjectSourceContentStoredKind } from '@/app/projects/sources/projectSourceContentReferences';
import { moveDeploymentContentHeadInTx, publishDeploymentContentHeadChangesInTx } from '@/app/deployments/moveDeploymentContentHead';
import { resolveResourceGrantTeamIdsFromFacts, validateResourceAccountEncryptionMigrationKeysInTx } from '@/app/teams/resourceGrantAccess';
import { admitArtifactTeamCreationInTx, artifactAccessFactsSelect, artifactGrantFacts, artifactGrantStorageAdapter, resolveArtifactAccessFromFacts, resolveArtifactOwnerFromFacts, withArtifactAccessFactsInTx } from './artifactGrantStorageAdapter';
import { acquireTeamMutationLockInTx } from '@/app/teams/actorContext';
import { readTeamResourcePublicationAudienceInTx } from '@/app/teams/resourcePublicationAudience';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { ArtifactRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { artifactKindAllowsFolderInheritance } from './artifactFolderKindPolicy';
import { mayRestoreArtifactFolderInheritanceInTx } from './artifactSharedFolderService';
import { artifactContextStorageAdapter, newArtifactContextStorageAdapter } from './artifactContextInjection';
import { type ApprovalArtifactQueryHintsV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { readApprovalTranscriptVisualPublicationV1 } from '@happier-dev/protocol/sessions/board/transcriptReference';
import type { ApprovalTranscriptVisualPublicationV1 } from '@happier-dev/protocol/sessions/messages/transcriptObservationV1';
import { InvalidApprovalTranscriptVisualPublicationError, settleSessionTranscriptApprovalVisualPublicationInTx } from '@/app/session/sessionTranscriptApprovalVisualPublication';
import { isDeepStrictEqual } from 'node:util';
import { addArtifactDesignBuildBlobIds, readArtifactDesignBuildManifestBlobReferences } from './artifactDesignBuildReferences';
import { admitSessionApprovalConsentWriteInTx, mayRemoveSessionApprovalConsents } from './sessionApprovalConsentWriteAdmission';
import { notifyHumanPresenceAccessChanged } from '@/app/session/humanPresence/sessionHumanPresenceAccessChanges';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';

async function invalidateHostedDataViewsForArtifactInTx(
    tx: Tx, artifactId: string, previousViewRevision: number, nextViewRevision: number,
): Promise<void> {
    await tx.dataView.updateMany({
        where: {
            viewArtifactId: artifactId,
            invalidatedAt: null,
            // A Broker publication holds no View body on the Home. Its approved revision still refers to the same body.
            ...(previousViewRevision === nextViewRevision ? { sourceKind: { not: 'broker_delivery' } } : {}),
        },
        data: { invalidatedAt: new Date(), invalidatedForViewRevision: nextViewRevision },
    });
}

type Cursor = AccountChangePublication;

/** Approval reads are Session-bound; Artifact-only Account wakes cannot refresh them. */
async function markApprovalSessionsChangedInTx(tx: Tx, accountId: string, sessionIds: readonly (string | null | undefined)[]): Promise<void> {
    const ids = [...new Set(sessionIds.filter((id): id is string => typeof id === 'string' && id.length > 0))];
    if (ids.length === 0) return;
    // Private/opaque indexes are relationship hints, not authority to wake another
    // Account's Session. The same Account owns this approval and its Session read.
    const sessions: Array<{ id: string }> = [];
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
        sessions.push(...await tx.session.findMany({ where: { accountId, id: { in: [...chunk] } }, select: { id: true } }));
    }
    for (const { id: sessionId } of sessions) {
        const cursor = await markAccountChanged(tx, { accountId, kind: 'session', entityId: sessionId });
        afterTx(tx, () => eventRouter.emitUpdate({
            userId: accountId,
            payload: buildAccountChangeWakeUpdate(cursor.resolveCursor(), randomKeyNaked(12), {
                changeKinds: ['session'], entityIds: [sessionId],
            }),
            recipientFilter: { type: 'all-interested-in-session', sessionId },
        }));
    }
}

/** Metadata CAS opens the header only; content writes retain their complete conflict projection. */
function openArtifactWriteRevision(input: Readonly<{ owner: ArtifactOwnerV1; artifactId: string; mode: 'plain' | 'e2ee';
    dataEncryptionKey: Uint8Array; header: Uint8Array; body?: Uint8Array }>): { header: Uint8Array; body?: Uint8Array } | null {
    if (input.body !== undefined) return openArtifactStoredContentPair({ ...input, body: input.body });
    const header = openArtifactStoredContentBytes({ ...input, content: input.header, field: 'header' });
    return header ? { header } : null;
}

/** What a profile save did to its rules, as far as the Home can read it. An encrypted save is told apart by its client. */
function readSavedProfileRules(mode: 'plain' | 'e2ee', header: Uint8Array, body: Uint8Array, change: ApprovalProfileRulesChangeV1 | undefined): ProfileRulesUpdate {
    const [savedHeader, savedBody] = mode === 'plain' ? [header, body].map(bytes =>
        decodePlainArtifactStoredContent(privacyKit.encodeBase64(new Uint8Array(bytes))) as Readonly<Record<string, unknown>> | null) : [];
    const profile = savedHeader && typeof savedBody?.body === 'string'
        ? readApprovalProfileArtifactV1({ header: savedHeader, body: savedBody.body })?.profile : undefined;
    return profile ? projectApprovalProfileCredentialRulesV1(profile) : change ? 'nothing_removed' : null;
}

export class ArtifactCreateIdConflictError extends Error {
    constructor() { super("Artifact id was created concurrently"); this.name = "ArtifactCreateIdConflictError"; }
}

export class ArtifactAccountEncryptionMigrationConflictError extends Error {
    constructor(readonly check: string) {
        super("Artifact account-encryption migration lost its version precondition");
        this.name = "ArtifactAccountEncryptionMigrationConflictError";
    }
}

export class ArtifactAccountEncryptionMigrationQuotaExceededError extends Error {
    constructor(readonly quota: ArtifactQuotaExceeded) {
        super("Artifact account-encryption migration exceeds its configured storage budget");
        this.name = "ArtifactAccountEncryptionMigrationQuotaExceededError";
    }
}

export type ArtifactAccountEncryptionMigrationResult =
    | Readonly<{ status: "applied" }>
    | Readonly<{ status: "not_empty" }>
    | Readonly<{ status: "migration_incomplete"; check: string }>
    | Readonly<{ status: "invalid_content" }>;

export type ArtifactAccountEncryptionMigrationPostStateResult =
    | Readonly<{ status: "matched" }>
    | Readonly<{ status: "mismatch" }>
    | Readonly<{ status: "migration_incomplete" }>;

type ArtifactDesignBuildMigrationRow = Readonly<{
    number: number; manifest: Uint8Array; decisions: Uint8Array | null; blobIds: unknown;
}>;

export type ArtifactAccountEncryptionMigrationRow = Readonly<{
    id: string;
    kind: string | null;
    reviewGraph?: ArtifactReviewGraphAccountEncryptionMigrationV1;
    actionTriggerDefinitions?: ArtifactActionTriggerDefinitionsAccountEncryptionMigrationV1;
    actionTriggerDefinitionRows?: readonly ArtifactActionTriggerDefinitionMigrationRow[];
    header: Uint8Array;
    headerVersion: number;
    body: Uint8Array;
    bodyVersion: number;
    dataEncryptionKey: Uint8Array;
    seq: number;
    currentBlobId: string | null;
    updatedAt: Date;
    provenance: Uint8Array | null;
    provenanceDataEncryptionKey: Uint8Array | null;
    publicShare: Readonly<{ expiresAt: Date | null; cloudDesignSourceHasContentKey: boolean | null }> | null;
    signedInLink: Readonly<{ artifactId: string }> | null;
    revisions: readonly Readonly<{ bodyVersion: number; body: Uint8Array; blobId: string | null; provenance: Uint8Array | null }>[];
    blobs: readonly Readonly<{ id: string; storageKey: string; encryptionMode: string; storedSizeBytes: bigint }>[];
    designBuilds: readonly ArtifactDesignBuildMigrationRow[];
    pluginUiArtifact: Readonly<{
        release: Readonly<{
            accountId: string;
            pluginId: string;
            version: string;
        }>;
    }> | null;
    packageAssetRelease: Readonly<{
        accountId: string;
        pluginId: string;
        version: string;
    }> | null;
}>;

export function projectArtifactAccountEncryptionMigrationAudience(
    row: Pick<ArtifactAccountEncryptionMigrationRow, 'publicShare' | 'signedInLink'>,
): 'retained' | 'none' {
    // The owner can renew an expired Cloud publication with its existing fragment.
    if (row.publicShare?.cloudDesignSourceHasContentKey != null) return 'retained';
    return projectArtifactPublicAudience(row.publicShare, row.signedInLink !== null);
}

const artifactAccountEncryptionMigrationScope = (accountId: string) => ({ accountId, deletedAt: null });

const artifactAccountEncryptionMigrationAudienceSelect = {
    publicShare: { select: { expiresAt: true, cloudDesignSourceHasContentKey: true } },
    signedInLink: { select: { artifactId: true } },
} as const;

export async function listLinkedArtifactAccountEncryptionBlockersInTx(tx: Tx, accountId: string): Promise<string[]> {
    const rows = await tx.artifact.findMany({
        where: {
            ...artifactAccountEncryptionMigrationScope(accountId),
            OR: [{ publicShare: { isNot: null } }, { signedInLink: { isNot: null } }],
        },
        orderBy: { id: 'asc' },
        select: { id: true, ...artifactAccountEncryptionMigrationAudienceSelect },
    });
    return rows.filter(row => projectArtifactAccountEncryptionMigrationAudience(row) === 'retained').map(row => row.id);
}

export async function readArtifactAccountEncryptionMigrationRowsInTx(
    tx: Tx,
    accountId: string,
    page?: Readonly<{ afterId?: string; take: number }>,
    selection: Prisma.ArtifactWhereInput = {},
    targetMode: 'plain' | 'e2ee' = 'e2ee',
): Promise<readonly ArtifactAccountEncryptionMigrationRow[]> {
    const hostedDeploymentPlainContent = {
        kind: { in: [...HOSTED_DEPLOYMENT_ARTIFACT_STORED_KINDS_V1] },
        dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        ...(targetMode === 'e2ee' ? {
            OR: [
                { deploymentEnvironments: { some: { controllerMachineId: null } } },
                { deploymentTargetLinks: { some: { environment: { controllerMachineId: null } } } },
                { deployments: { some: { environment: { controllerMachineId: null } } } },
            ],
        } : {}),
    } satisfies Prisma.ArtifactWhereInput;
    const rows = await tx.artifact.findMany({
        where: { ...selection, ...artifactAccountEncryptionMigrationScope(accountId),
            AND: [{ OR: [{ kind: null }, { NOT: hostedDeploymentPlainContent }] }],
            ...(page?.afterId ? { id: { gt: page.afterId } } : {}) },
        ...(page ? { orderBy: { id: 'asc' as const }, take: page.take } : {}),
        select: {
            id: true,
            kind: true,
            header: true,
            headerVersion: true,
            body: true,
            bodyVersion: true,
            dataEncryptionKey: true,
            seq: true,
            currentBlobId: true,
            updatedAt: true,
            provenance: true,
            provenanceDataEncryptionKey: true,
            ...artifactAccountEncryptionMigrationAudienceSelect,
            revisions: { select: { bodyVersion: true, body: true, blobId: true, provenance: true } },
            designBuilds: { where: { deletedAt: null }, orderBy: { number: 'asc' },
                select: { number: true, manifest: true, decisions: true, blobIds: true } },
            reviewComments: { select: { id: true } },
            reviewVerdicts: { orderBy: [{ roundOrdinal: 'asc' }, { accountId: 'asc' }],
                select: { reviewId: true, roundOrdinal: true, accountId: true, revision: true, content: true } },
            reviewMetadata: { select: { handoverRecipientAccountId: true, handover: true } },
            blobs: { select: { id: true, storageKey: true, encryptionMode: true, storedSizeBytes: true } },
            pluginUiArtifact: {
                select: {
                    release: {
                        select: {
                            accountId: true,
                            pluginId: true,
                            version: true,
                        },
                    },
                },
            },
            packageAssetRelease: {
                select: {
                    accountId: true,
                    pluginId: true,
                    version: true,
                },
            },
        },
    });
    const graphs = await readArtifactReviewGraphsInTx(tx, rows);
    const actions = await readArtifactActionTriggerDefinitionsInTx(tx, rows.map(row => row.id));
    return rows.map(row => ({ ...row, reviewGraph: graphs.get(row.id),
        actionTriggerDefinitions: actions.get(row.id)?.definitions, actionTriggerDefinitionRows: actions.get(row.id)?.rows }));
}

function artifactBytesEqual(
    left: Uint8Array,
    right: Uint8Array,
): boolean {
    return left.byteLength === right.byteLength
        && left.every((value, index) => value === right[index]);
}

function nullableArtifactBytesEqual(left: Uint8Array | null | undefined, right: Uint8Array | null | undefined): boolean {
    return left == null || right == null ? left == null && right == null : artifactBytesEqual(left, right);
}

async function admitArtifactOwnerRecipientInTx(tx: Tx, input: Readonly<{
    ownerAccountId: string;
    expectedOwnerContentPublicKeyFingerprint?: string;
    dataEncryptionKey?: Uint8Array;
    provenanceDataEncryptionKey?: Uint8Array | null;
}>): Promise<boolean> {
    const ownerTag = input.dataEncryptionKey && readEncryptedDataKeyEnvelopeV1Tag(input.dataEncryptionKey);
    if (!input.expectedOwnerContentPublicKeyFingerprint
        || (input.dataEncryptionKey && ownerTag !== ENCRYPTED_DATA_KEY_OTHER_TAG && ownerTag !== ENCRYPTED_DATA_KEY_SELF_TAG)
        || (input.provenanceDataEncryptionKey != null
            && readEncryptedDataKeyEnvelopeV1Tag(input.provenanceDataEncryptionKey) !== ENCRYPTED_DATA_KEY_OTHER_TAG)) {
        return false;
    }
    const current = (await readCurrentAccountResourceRecipientsInTx(tx, [input.ownerAccountId])).get(input.ownerAccountId);
    return current?.recipient.bindingFingerprint === input.expectedOwnerContentPublicKeyFingerprint;
}

/** The create a released 0.2 client sends, under the same birth-key rule as a new Session: only until the Account enrolls. */
async function admitPredecessorArtifactKeyInTx(tx: Tx, input: Readonly<{
    ownerAccountId: string;
    expectedOwnerContentPublicKeyFingerprint?: string;
    dataEncryptionKey: Uint8Array;
}>): Promise<boolean> {
    if (input.expectedOwnerContentPublicKeyFingerprint
        || readEncryptedDataKeyEnvelopeV1Tag(input.dataEncryptionKey) !== ENCRYPTED_DATA_KEY_LEGACY_TAG) return false;
    const owner = (await readAccountResourceRecipientAdmissionsInTx(tx, [input.ownerAccountId])).get(input.ownerAccountId);
    return resolveResourceBirthEnvelopeV1({ mode: 'e2ee', accountRecipient: projectResourceBirthRecipientState(owner),
        custody: 'local-root' }).kind === 'legacy';
}

function privateDirectiveBytes(value: string | null | undefined): Uint8Array<ArrayBuffer> | null {
    return value == null ? null : new Uint8Array(privacyKit.decodeBase64(value));
}

/**
 * Read-only exact Artifact post-state matcher for Account-transition replay.
 */
export async function matchArtifactAccountEncryptionMigrationPostStateInTx(
    params: Readonly<{
        tx: Tx;
        accountId: string;
        toMode: "plain" | "e2ee";
        directive: AccountEncryptionMigrateArtifactsDirective;
        preparedBlobs?: PreparedArtifactAccountEncryptionConversionBlobs;
    }>,
): Promise<ArtifactAccountEncryptionMigrationPostStateResult> {
    const rows =
        await readArtifactAccountEncryptionMigrationRowsInTx(
            params.tx,
            params.accountId,
            undefined,
            {},
            params.toMode,
        );
    if (rows.some((row) => artifactClassificationFromRelations({
        pluginUiArtifact: row.pluginUiArtifact,
        packageAssetRelease: row.packageAssetRelease,
    }, params.accountId).kind === "invalid")) {
        // Classification links must remain one Account-local plugin owner.
        // Do not reinterpret corruption as an ordinary Artifact.
        return { status: "migration_incomplete" };
    }
    if (params.directive.action === "assert_empty") {
        return {
            status: rows.length === 0
                ? "matched"
                : "mismatch",
        };
    }
    const itemsById = new Map(
        params.directive.items.map((item) => [
            item.artifactId,
            item,
        ] as const),
    );
    if (
        itemsById.size !== params.directive.items.length
        || itemsById.size !== rows.length
    ) {
        return { status: "mismatch" };
    }
    for (const row of rows) {
        const item = itemsById.get(row.id);
        if (!item) return { status: "mismatch" };
        if (!artifactReviewGraphMatches(row.reviewGraph, item.reviewGraph?.target)) return { status: 'mismatch' };
        if (!artifactActionTriggerDefinitionsMatch(row.actionTriggerDefinitions, item.actionTriggerDefinitions?.target)) return { status: 'mismatch' };
        const retainedIds = addArtifactDesignBuildBlobIds(new Set(
            [row.currentBlobId, ...row.revisions.map(revision => revision.blobId)].filter((id): id is string => Boolean(id))), row.designBuilds);
        const builds = new Map((item.designBuilds ?? []).map(build => [build.number, build]));
        if (builds.size !== row.designBuilds.length || builds.size !== (item.designBuilds?.length ?? 0)) return { status: 'mismatch' };
        for (const build of row.designBuilds) {
            const target = builds.get(build.number);
            if (!target) return { status: 'mismatch' };
            const scope = { accountId: params.accountId, artifactId: row.id, number: build.number, mode: params.toMode };
            const manifest = openArtifactDesignBuildManifest({ ...scope, content: build.manifest });
            const decisions = build.decisions ? openArtifactDesignBuildDecisions({ ...scope, content: build.decisions }) : undefined;
            if (!isDeepStrictEqual(target.manifest, manifest) || !isDeepStrictEqual(target.decisions?.replacement, decisions)) {
                return { status: 'mismatch' };
            }
        }
        if (retainedIds.size !== item.blobs.length || new Set(item.blobs.map(blob => blob.blobId)).size !== item.blobs.length) {
            return { status: 'mismatch' };
        }
        for (const blob of item.blobs) {
            const actual = row.blobs.find(value => value.id === blob.blobId);
            const verified = params.preparedBlobs?.get(`${row.id}/${blob.blobId}`);
            if (!retainedIds.has(blob.blobId) || !actual || actual.encryptionMode !== params.toMode
                || actual.storageKey !== artifactConversionBlobKey(row.id, blob.blobId, blob.content.uploadId)
                || !verified || verified.target.row.storageKey !== actual.storageKey
                || verified.target.contentSha256 !== blob.content.contentSha256) return { status: 'mismatch' };
        }
        const revisionsByVersion = new Map(item.revisions.map(revision => [revision.bodyVersion, revision]));
        if (revisionsByVersion.size !== item.revisions.length || revisionsByVersion.size !== row.revisions.length) {
            return { status: "mismatch" };
        }
        for (const revision of row.revisions) {
            const expected = revisionsByVersion.get(revision.bodyVersion);
            const openedBody = openArtifactStoredContentBytes({ accountId: params.accountId, artifactId: row.id,
                mode: params.toMode, field: "body", dataEncryptionKey: row.dataEncryptionKey, content: revision.body });
            if (!expected || !openedBody || !artifactBytesEqual(openedBody, Buffer.from(expected.body, "base64"))) {
                return { status: "mismatch" };
            }
            const openedProvenance = revision.provenance ? openArtifactProvenanceBytes({ accountId: params.accountId,
                artifactId: row.id, bodyVersion: revision.bodyVersion, mode: params.toMode, dataEncryptionKey: row.dataEncryptionKey,
                provenanceDataEncryptionKey: row.provenanceDataEncryptionKey, content: revision.provenance }) : null;
            if (!nullableArtifactBytesEqual(openedProvenance, privateDirectiveBytes(expected.provenance))) return { status: 'mismatch' };
        }
        const expectedHeader =
            new Uint8Array(Buffer.from(item.header, "base64"));
        const expectedBody =
            new Uint8Array(Buffer.from(item.body, "base64"));
        const expectedDataEncryptionKey =
            new Uint8Array(
                Buffer.from(item.dataEncryptionKey, "base64"),
            );
        const openedProvenance = row.provenance ? openArtifactProvenanceBytes({ accountId: params.accountId,
            artifactId: row.id, bodyVersion: row.bodyVersion, mode: params.toMode, dataEncryptionKey: row.dataEncryptionKey,
            provenanceDataEncryptionKey: row.provenanceDataEncryptionKey, content: row.provenance }) : null;
        if ((row.provenance && !openedProvenance)
            || !nullableArtifactBytesEqual(openedProvenance, privateDirectiveBytes(item.provenance))
            || !nullableArtifactBytesEqual(row.provenanceDataEncryptionKey, privateDirectiveBytes(item.provenanceDataEncryptionKey))) return { status: 'mismatch' };
        if (!artifactStoredProvenanceMatchesAccountMode({ mode: params.toMode, artifactId: row.id, bodyVersion: row.bodyVersion,
            provenance: openedProvenance, provenanceDataEncryptionKey: row.provenanceDataEncryptionKey })) return { status: 'mismatch' };
        const opened = openArtifactStoredContentPair({
            accountId: params.accountId,
            artifactId: row.id,
            mode: params.toMode,
            dataEncryptionKey: row.dataEncryptionKey,
            header: row.header,
            body: row.body,
        });
        if (
            !opened
            || row.headerVersion
                !== item.expectedHeaderVersion + 1
            || row.bodyVersion
                !== item.expectedBodyVersion
            || !artifactBytesEqual(
                opened.header,
                expectedHeader,
            )
            || !artifactBytesEqual(
                opened.body,
                expectedBody,
            )
            || !artifactBytesEqual(
                row.dataEncryptionKey,
                expectedDataEncryptionKey,
            )
            || !artifactStoredContentMatchesAccountMode({
                mode: params.toMode,
                header: opened.header,
                body: opened.body,
                dataEncryptionKey: row.dataEncryptionKey,
                accountRecipientAdmitted: true,
            })
        ) {
            return { status: "mismatch" };
        }
    }
    return { status: "matched" };
}

export async function migrateArtifactAccountEncryptionInTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    fromMode: "plain" | "e2ee";
    toMode: "plain" | "e2ee";
    directive: AccountEncryptionMigrateArtifactsDirective;
    preparedBlobs?: PreparedArtifactAccountEncryptionConversionBlobs;
    targetRecipient?: VerifiedOtherResourceRecipientV1;
    markChanged?: (artifactId: string) => Promise<unknown>;
}>): Promise<ArtifactAccountEncryptionMigrationResult> {
    const protectedE2ee = params.toMode === "e2ee";
    const targetRecipient = params.targetRecipient;
    const matchesReplacementEnvelope = (envelope: string) => protectedE2ee
        ? readEncryptedDataKeyEnvelopeV1Base64Tag(envelope) === ENCRYPTED_DATA_KEY_OTHER_TAG
        : isLegacyEncryptedDataKeyEnvelopeV1(privacyKit.decodeBase64(envelope));
    if (params.directive.action === 'migrate') {
        const parents = await params.tx.artifact.findMany({ where: artifactAccountEncryptionMigrationScope(params.accountId),
            select: { id: true }, orderBy: { id: 'asc' } });
        // The transition coordinator has admitted the complete ordered Account audience.
        // Acquire the existing Artifact parent locks before inventorying associated content.
        for (const parent of parents) await acquireArtifactPublicationLocksInTx(params.tx, parent.id, [params.accountId], { intent: 'content' });
    }
    const rows =
        await readArtifactAccountEncryptionMigrationRowsInTx(
            params.tx,
            params.accountId,
            undefined,
            {},
            params.toMode,
        );
    if (rows.some((row) => artifactClassificationFromRelations({
        pluginUiArtifact: row.pluginUiArtifact,
        packageAssetRelease: row.packageAssetRelease,
    }, params.accountId).kind === "invalid")) {
        return { status: "migration_incomplete", check: "artifacts.classification" };
    }
    if (params.directive.action === "assert_empty") {
        return rows.length === 0
            ? { status: "applied" }
            : { status: "not_empty" };
    }

    // Issued links retain their audience, but this transition has no local URL
    // fragment with which to wrap the replacement key. Leave both unchanged.
    if (rows.some(row => projectArtifactAccountEncryptionMigrationAudience(row) === 'retained')) {
        return { status: 'migration_incomplete', check: 'artifacts.retained-audience' };
    }

    const itemsById = new Map(
        params.directive.items.map((item) => [item.artifactId, item]),
    );
    if (
        itemsById.size !== params.directive.items.length
        || itemsById.size !== rows.length
    ) {
        return { status: "migration_incomplete", check: "artifacts.census" };
    }

    const versionRecipients = protectedE2ee
        ? await readVersionAccountEncryptionMigrationRecipientsInTx(params.tx, params.accountId,
            rows.filter(row => row.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1).map(row => row.id))
        : undefined;
    const prepared = new Map<string, Readonly<{
        header: Uint8Array;
        body: Uint8Array;
        dataEncryptionKey: Uint8Array;
        recipientKeyEnvelopes: readonly ArtifactRecipientKeyEnvelopeInputV1[];
        seq: number;
        provenance: Uint8Array | null;
        provenanceDataEncryptionKey: Uint8Array | null;
        currentProvenanceBytes: number;
        currentHeaderBytes: number;
        currentBodyBytes: number;
        currentBlobId: string | null;
        updatedAt: Date;
        blobs: readonly PreparedArtifactAccountEncryptionConversionBlob[];
        designBuilds: readonly Readonly<{
            number: number; manifest: Uint8Array; decisions: Uint8Array | null; sourceBytes: number; storedBytes: number;
        }>[];
        ordinary: boolean;
        kind: string | null;
        revisions: readonly Readonly<{ bodyVersion: number; expectedStoredBody: Uint8Array; body: Uint8Array;
            expectedStoredProvenance: Uint8Array | null; provenance: Uint8Array | null }>[];
    }>>();
    for (const row of rows) {
        const item = itemsById.get(row.id);
        if (!artifactReviewGraphMatches(row.reviewGraph, item?.reviewGraph?.expected)
            || !await artifactReviewGraphReplacementValid(row.id, row.reviewGraph, item?.reviewGraph?.target, params.toMode)) return { status: 'migration_incomplete', check: 'artifacts.review-graph' };
        if (!artifactActionTriggerDefinitionsMatch(row.actionTriggerDefinitions, item?.actionTriggerDefinitions?.expected)
            || !artifactActionTriggerDefinitionsReplacementValid(row.actionTriggerDefinitions, row.actionTriggerDefinitions,
                row.actionTriggerDefinitionRows, params.fromMode)
            || !artifactActionTriggerDefinitionsReplacementValid(row.actionTriggerDefinitions, item?.actionTriggerDefinitions?.target,
                row.actionTriggerDefinitionRows, params.toMode)) return { status: 'migration_incomplete', check: 'artifacts.trigger-definitions' };
        if (
            !item
            || item.expectedHeaderVersion !== row.headerVersion
            || item.expectedBodyVersion !== row.bodyVersion
            || !artifactBytesEqual(
                row.dataEncryptionKey, new Uint8Array(Buffer.from(item.expectedDataEncryptionKey, "base64")),
            )
        ) {
            return { status: "migration_incomplete", check: "artifacts.head-precondition" };
        }
        const sourceProvenance = row.provenance ? openArtifactProvenanceBytes({ accountId: params.accountId, artifactId: row.id,
            mode: params.fromMode, bodyVersion: row.bodyVersion, dataEncryptionKey: row.dataEncryptionKey,
            provenanceDataEncryptionKey: row.provenanceDataEncryptionKey, content: row.provenance }) : null;
        if (!nullableArtifactBytesEqual(sourceProvenance, privateDirectiveBytes(item.expectedProvenance))
            || !nullableArtifactBytesEqual(row.provenanceDataEncryptionKey, privateDirectiveBytes(item.expectedProvenanceDataEncryptionKey))) return { status: 'migration_incomplete', check: 'artifacts.provenance' };
        if (!artifactStoredProvenanceMatchesAccountMode({ mode: params.fromMode, artifactId: row.id, bodyVersion: row.bodyVersion,
            provenance: sourceProvenance, provenanceDataEncryptionKey: row.provenanceDataEncryptionKey })) return { status: 'invalid_content' };
        const provenanceDataEncryptionKey = privateDirectiveBytes(item.provenanceDataEncryptionKey);
        const convertProvenance = (source: Uint8Array | null, target: string | null | undefined, bodyVersion: number) => {
            const provenance = privateDirectiveBytes(target);
            const before = readArtifactRevisionDetailsFrameV1({ mode: params.fromMode, provenance: source });
            const after = readArtifactRevisionDetailsFrameV1({ mode: params.toMode, provenance });
            if (Boolean(before) !== Boolean(after)
                || Boolean(before?.managers) !== Boolean(after?.managers) || before?.managers?.from !== after?.managers?.from
                || Boolean(before?.readers) !== Boolean(after?.readers)) return undefined;
            if (after === undefined) return null;
            if (!artifactProvenanceMatchesAccountMode({ mode: params.toMode, artifactId: row.id,
                bodyVersion, provenance, provenanceDataEncryptionKey, accountRecipientAdmitted: protectedE2ee })) return undefined;
            if (provenance == null || params.toMode === 'e2ee') return provenance;
            return storePlainArtifactDbBytes({ accountId: params.accountId, artifactId: row.id,
                field: 'provenance', content: provenance }) ?? undefined;
        };
        const storedProvenance = convertProvenance(sourceProvenance, item.provenance, row.bodyVersion);
        if (storedProvenance === undefined) return { status: 'invalid_content' };
        const retainedIds = addArtifactDesignBuildBlobIds(new Set(
            [row.currentBlobId, ...row.revisions.map(revision => revision.blobId)].filter((id): id is string => Boolean(id))), row.designBuilds);
        if (retainedIds.size !== item.blobs.length || new Set(item.blobs.map(blob => blob.blobId)).size !== item.blobs.length) {
            return { status: 'migration_incomplete', check: 'artifacts.blob-census' };
        }
        const blobs: PreparedArtifactAccountEncryptionConversionBlob[] = [];
        for (const blob of item.blobs) {
            const source = row.blobs.find(value => value.id === blob.blobId);
            const candidate = params.preparedBlobs?.get(`${row.id}/${blob.blobId}`);
            if (!retainedIds.has(blob.blobId) || !source || !candidate || source.encryptionMode !== params.fromMode
                || candidate.source.storageKey !== source.storageKey || candidate.source.encryptionMode !== source.encryptionMode
                || candidate.source.storedSizeBytes !== source.storedSizeBytes || candidate.expectedContentSha256 !== blob.expectedContentSha256
                || candidate.target.accountId !== params.accountId || candidate.target.row.id !== blob.blobId
                || !candidate.target.candidate || blob.content.t !== (params.toMode === 'plain' ? 'plain' : 'encrypted')
                || candidate.target.row.artifactId !== row.id || candidate.target.row.encryptionMode !== params.toMode
                || candidate.target.row.storageKey !== artifactConversionBlobKey(row.id, blob.blobId, blob.content.uploadId)
                || candidate.target.contentSha256 !== blob.content.contentSha256
                || !await params.tx.uploadedFile.findFirst({ where: { accountId: params.accountId, path: candidate.target.row.storageKey,
                    reuseKey: artifactConversionBlobCustody(candidate.target.row) } })) return { status: 'migration_incomplete', check: 'artifacts.blob-precondition' };
            blobs.push(candidate);
        }
        const buildTargets = new Map((item.designBuilds ?? []).map(build => [build.number, build]));
        if (buildTargets.size !== row.designBuilds.length || buildTargets.size !== (item.designBuilds?.length ?? 0)) {
            return { status: 'migration_incomplete', check: 'artifacts.design-build-census' };
        }
        const designBuilds = [];
        const blobsById = new Map(blobs.map(blob => [blob.source.id, blob.target]));
        for (const build of row.designBuilds) {
            const target = buildTargets.get(build.number);
            const scope = { accountId: params.accountId, artifactId: row.id, number: build.number };
            const sourceScope = { ...scope, mode: params.fromMode };
            const source = openArtifactDesignBuildManifest({ ...sourceScope, content: build.manifest });
            const sourceDecisions = build.decisions ? openArtifactDesignBuildDecisions({ ...sourceScope, content: build.decisions }) : undefined;
            if (!target || !source || !isDeepStrictEqual(source, target.expectedManifest)
                || !isDeepStrictEqual(sourceDecisions, target.decisions?.expected)) return { status: 'migration_incomplete', check: 'artifacts.design-build-precondition' };
            if (target.manifest.t === 'plain') {
                const pictureRefs = readArtifactDesignBuildManifestBlobReferences(target.manifest, addArtifactDesignBuildBlobIds(new Set(), [build]));
                if (!pictureRefs || pictureRefs.some(ref => {
                    const blob = blobsById.get(ref.blobId);
                    return blob?.sizeBytes !== ref.sizeBytes || blob?.contentSha256 !== ref.sha256;
                })) return { status: 'invalid_content' };
            }
            const targetScope = { ...scope, mode: params.toMode };
            const manifest = storeArtifactDesignBuildManifest({ ...targetScope, manifest: target.manifest });
            const decisions = target.decisions ? sealArtifactDesignBuildDecisions({ ...targetScope, decisions: target.decisions.replacement }) : null;
            if (!manifest || (target.decisions && !decisions)) return { status: 'invalid_content' };
            designBuilds.push({ number: build.number, manifest, decisions,
                sourceBytes: build.manifest.byteLength + (build.decisions?.byteLength ?? 0),
                storedBytes: manifest.byteLength + (decisions?.byteLength ?? 0),
            });
        }
        if (!artifactDataKeyMatchesAccountMode({ mode: params.fromMode, dataEncryptionKey: row.dataEncryptionKey })) {
            return { status: "invalid_content" };
        }
        if (!ArtifactRecipientKeyEnvelopesV1Schema.safeParse(item.recipientKeyEnvelopes).success
            || item.recipientKeyEnvelopes.some(envelope => !matchesReplacementEnvelope(envelope.encryptedDataKey))
            || item.recipientKeyEnvelopes.some(envelope => envelope.encryptedProvenanceDataKey !== undefined
                && (!provenanceDataEncryptionKey || !matchesReplacementEnvelope(envelope.encryptedProvenanceDataKey)))
            || (item.recipientKeyEnvelopes.length > 0 && params.toMode === "plain")) {
            return { status: "invalid_content" };
        }
        const header = new Uint8Array(Buffer.from(item.header, "base64"));
        const body = new Uint8Array(Buffer.from(item.body, "base64"));
        const dataEncryptionKey = new Uint8Array(
            Buffer.from(item.dataEncryptionKey, "base64"),
        );
        let recipientKeyEnvelopes = item.recipientKeyEnvelopes;
        if (protectedE2ee) {
            const ownerTag = readEncryptedDataKeyEnvelopeV1Tag(dataEncryptionKey);
            if (!targetRecipient || targetRecipient.recipientAccountId !== params.accountId
                || (ownerTag !== ENCRYPTED_DATA_KEY_OTHER_TAG && ownerTag !== ENCRYPTED_DATA_KEY_SELF_TAG)
                || (provenanceDataEncryptionKey !== null
                    && readEncryptedDataKeyEnvelopeV1Tag(provenanceDataEncryptionKey) !== ENCRYPTED_DATA_KEY_OTHER_TAG)) {
                return { status: "invalid_content" };
            }
            const classification = artifactClassificationFromRelations({ pluginUiArtifact: row.pluginUiArtifact,
                packageAssetRelease: row.packageAssetRelease }, params.accountId);
            let recipients: Parameters<typeof validateResourceAccountEncryptionMigrationKeysInTx>[1]['recipients'] = [];
            let managingRecipients: ReadonlySet<string> = new Set();
            if (classification.kind === 'ordinary') {
                if (row.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1) {
                    const versionAudience = versionRecipients?.get(row.id);
                    if (!versionAudience) return { status: 'migration_incomplete', check: 'artifacts.version-audience' };
                    recipients = versionAudience;
                } else {
                    const census = await readArtifactRecipientCensusInTx(params.tx, { actorAccountId: params.accountId, artifactId: row.id });
                    if (!census.ok) return { status: 'migration_incomplete', check: 'artifacts.recipient-census' };
                    recipients = census.value.recipients;
                    managingRecipients = new Set(census.value.recipients.filter(recipient => recipient.canReadProvenance)
                        .map(recipient => recipient.recipientAccountId));
                }
            }
            if (!await validateResourceAccountEncryptionMigrationKeysInTx(params.tx, {
                ownerAccountId: params.accountId, toMode: params.toMode, targetRecipient, recipients,
                recipientKeyEnvelopes: [{ recipientAccountId: params.accountId, encryptedDataKey: item.dataEncryptionKey,
                    recipientContentPublicKeyFingerprint: targetRecipient.bindingFingerprint }, ...item.recipientKeyEnvelopes],
            })) {
                return { status: "migration_incomplete", check: "artifacts.recipient-envelopes" };
            }
            if (provenanceDataEncryptionKey && recipientKeyEnvelopes.some(envelope =>
                managingRecipients.has(envelope.recipientAccountId) && !envelope.encryptedProvenanceDataKey)) {
                return { status: "migration_incomplete", check: "artifacts.recipient-provenance" };
            }
            recipientKeyEnvelopes = recipientKeyEnvelopes.map(envelope => {
                if (managingRecipients.has(envelope.recipientAccountId)) return envelope;
                const { encryptedProvenanceDataKey: _private, ...content } = envelope;
                return content;
            });
        }
        if (!artifactStoredContentMatchesAccountMode({
            mode: params.toMode,
            header,
            body,
            dataEncryptionKey,
            accountRecipientAdmitted: protectedE2ee,
        })) {
            return { status: "invalid_content" };
        }
        const storedHeader =
            params.toMode === "plain"
                ? storePlainArtifactDbBytes({
                    accountId: params.accountId,
                    artifactId: row.id,
                    field: "header",
                    content: header,
                })
                : header;
        const storedBody =
            params.toMode === "plain"
                ? storePlainArtifactDbBytes({
                    accountId: params.accountId,
                    artifactId: row.id,
                    field: "body",
                    content: body,
                })
                : body;
        if (!storedHeader || !storedBody) {
            return { status: "invalid_content" };
        }
        const plainBodyMatchesBlob = (body: Uint8Array, blobId: string | null | undefined) => {
            if (params.toMode !== 'plain') return true;
            const decoded = decodePlainArtifactStoredContent(Buffer.from(body).toString('base64'));
            const reference = ArtifactBlobReferenceV1Schema.safeParse(decoded && typeof decoded === 'object' && 'body' in decoded ? decoded.body : null);
            if (!blobId) return !reference.success;
            const blob = blobs.find(value => value.target.row.id === blobId);
            return reference.success && reference.data.blobId === blobId && Boolean(blob)
                && reference.data.sizeBytes === blob!.target.sizeBytes
                && reference.data.sha256 === blob!.target.contentSha256;
        };
        if (!plainBodyMatchesBlob(body, row.currentBlobId)) return { status: 'invalid_content' };
        const revisionsByVersion = new Map(item.revisions.map(revision => [revision.bodyVersion, revision]));
        if (revisionsByVersion.size !== item.revisions.length || revisionsByVersion.size !== row.revisions.length) {
            return { status: "migration_incomplete", check: "artifacts.revision-census" };
        }
        const revisions = [];
        for (const revision of row.revisions) {
            const target = revisionsByVersion.get(revision.bodyVersion);
            const sourceBody = openArtifactStoredContentBytes({ accountId: params.accountId, artifactId: row.id,
                mode: params.fromMode,
                field: "body", dataEncryptionKey: row.dataEncryptionKey, content: revision.body });
            if (!target || !sourceBody || !artifactBytesEqual(sourceBody, Buffer.from(target.expectedBody, "base64"))) {
                return { status: "migration_incomplete", check: "artifacts.revision-body" };
            }
            const body = Buffer.from(target.body, "base64");
            const sourceProvenance = revision.provenance ? openArtifactProvenanceBytes({ accountId: params.accountId,
                artifactId: row.id, bodyVersion: revision.bodyVersion, mode: params.fromMode, dataEncryptionKey: row.dataEncryptionKey,
                provenanceDataEncryptionKey: row.provenanceDataEncryptionKey, content: revision.provenance }) : null;
            if (!nullableArtifactBytesEqual(sourceProvenance, privateDirectiveBytes(target.expectedProvenance))) return { status: 'migration_incomplete', check: 'artifacts.revision-provenance' };
            const storedProvenance = convertProvenance(sourceProvenance, target.provenance, revision.bodyVersion);
            if (storedProvenance === undefined) return { status: 'invalid_content' };
            if (!plainBodyMatchesBlob(body, revision.blobId)) return { status: 'invalid_content' };
            if (!artifactUpdateMatchesStoredMode({ dataEncryptionKey, body })) return { status: "invalid_content" };
            const stored = params.toMode === "plain" ? storePlainArtifactDbBytes({
                accountId: params.accountId, artifactId: row.id, field: "body", content: body,
            }) : body;
            if (!stored) return { status: "invalid_content" };
            revisions.push({ bodyVersion: revision.bodyVersion, expectedStoredBody: revision.body, body: stored,
                expectedStoredProvenance: revision.provenance, provenance: storedProvenance });
        }
        prepared.set(row.id, {
            header: storedHeader,
            body: storedBody,
            dataEncryptionKey,
            seq: row.seq,
            recipientKeyEnvelopes,
            provenance: storedProvenance, provenanceDataEncryptionKey,
            currentProvenanceBytes: row.provenance?.byteLength ?? 0,
            currentHeaderBytes: row.header.byteLength,
            currentBodyBytes: row.body.byteLength,
            currentBlobId: row.currentBlobId,
            updatedAt: row.updatedAt,
            blobs,
            designBuilds,
            kind: row.kind,
            ordinary: artifactClassificationFromRelations({ pluginUiArtifact: row.pluginUiArtifact,
                packageAssetRelease: row.packageAssetRelease }, params.accountId).kind === "ordinary",
            revisions,
        });
    }

    const pluginIdByArtifactId = new Map(
        rows.flatMap((row) => {
            const classification = artifactClassificationFromRelations({
                pluginUiArtifact: row.pluginUiArtifact,
                packageAssetRelease: row.packageAssetRelease,
            }, params.accountId);
            return classification.kind === "plugin"
                ? [[row.id, classification.pluginId] as const]
                : [];
        }),
    );
    const actionRowsByArtifactId = new Map(rows.map(row => [row.id, row.actionTriggerDefinitionRows ?? []]));
    const markChanged =
        params.markChanged
        ?? (async (artifactId: string) => {
            const pluginId = pluginIdByArtifactId.get(artifactId);
            if (pluginId) {
                const hint = {
                    pluginDomain: "availability" as const,
                    pluginId,
                };
                return await markAccountChanged(params.tx, {
                    accountId: params.accountId,
                    kind: "pluginDomain",
                    entityId: buildPluginDomainAccountChangeEntityId(hint),
                    hint,
                });
            }
            return await markAccountChanged(params.tx, {
                accountId: params.accountId,
                kind: "artifact",
                entityId: artifactId,
            });
        });
    let accountBilledBytesDelta = 0;
    // These files have no entry in the conversion inventory. Transfer deletion
    // custody in the same commit, before projecting the converted storage use.
    for (const [artifactId, replacement] of prepared) {
        if (decodeArtifactKindV1(replacement.kind).kindHint !== DESIGN_WORK_ARTIFACT_KIND_V1) continue;
        accountBilledBytesDelta -= await dropArtifactDesignCoversInTx(params.tx, params.accountId, artifactId);
    }
    for (const item of params.directive.items) {
        const replacement = prepared.get(item.artifactId)!;
        if (!replacement.ordinary || isApprovalStoredKind(replacement.kind)) continue;
        const revisionBytesDelta = replacement.revisions.reduce((sum, revision) => sum + revision.body.byteLength - revision.expectedStoredBody.byteLength
            + (revision.provenance?.byteLength ?? 0) - (revision.expectedStoredProvenance?.byteLength ?? 0), 0);
        const designBuildBytesDelta = replacement.designBuilds.reduce((sum, build) => sum + build.storedBytes - build.sourceBytes, 0);
        const blobBytesDelta = replacement.blobs.reduce((sum, blob) => sum + Number(blob.target.row.storedSizeBytes - blob.source.storedSizeBytes), 0);
        const quota = await checkArtifactStorageBudgetInTx(params.tx, {
            accountId: params.accountId, artifactId: item.artifactId, currentKind: replacement.kind, nextKind: replacement.kind,
            nextHeaderBytes: replacement.header.byteLength, nextBodyBytes: replacement.body.byteLength,
            currentHeaderBytes: replacement.currentHeaderBytes, currentBodyBytes: replacement.currentBodyBytes,
            currentProvenanceBytes: replacement.currentProvenanceBytes, nextProvenanceBytes: replacement.provenance?.byteLength ?? 0,
            revisionBytesDelta,
            currentBlobId: replacement.currentBlobId,
            designBuildBytesDelta, blobBytesDelta,
        }, undefined, { enforceAccountLimit: false });
        if (quota) throw new ArtifactAccountEncryptionMigrationQuotaExceededError(quota);
        accountBilledBytesDelta += replacement.header.byteLength + replacement.body.byteLength + (replacement.provenance?.byteLength ?? 0)
            - replacement.currentHeaderBytes - replacement.currentBodyBytes - replacement.currentProvenanceBytes
            + revisionBytesDelta + designBuildBytesDelta + blobBytesDelta;
    }
    const accountQuota = await checkArtifactAccountStorageMigrationBudgetInTx(params.tx, {
        accountId: params.accountId, billedBytesDelta: accountBilledBytesDelta,
    });
    if (accountQuota) throw new ArtifactAccountEncryptionMigrationQuotaExceededError(accountQuota);
    const deploymentReadersToNotify = new Set<string>();
    for (const item of params.directive.items) {
        const replacement = prepared.get(item.artifactId)!;
        const nextHead = { headerVersion: item.expectedHeaderVersion + 1, bodyVersion: item.expectedBodyVersion };
        const updated = await params.tx.artifact.updateMany({
            where: {
                accountId: params.accountId,
                id: item.artifactId,
                headerVersion: item.expectedHeaderVersion,
                bodyVersion: item.expectedBodyVersion,
                dataEncryptionKey: Buffer.from(item.expectedDataEncryptionKey, "base64"),
                provenanceDataEncryptionKey: privateDirectiveBytes(item.expectedProvenanceDataEncryptionKey),
            },
            data: {
                header: Buffer.from(replacement.header),
                lastUpdateOperation: null,
                ...nextHead,
                body: Buffer.from(replacement.body),
                provenance: replacement.provenance ? Buffer.from(replacement.provenance) : null,
                provenanceDataEncryptionKey: replacement.provenanceDataEncryptionKey ? Buffer.from(replacement.provenanceDataEncryptionKey) : null,
                dataEncryptionKey: Buffer.from(
                    replacement.dataEncryptionKey,
                ),
                seq: replacement.seq + 1,
                updatedAt: replacement.updatedAt,
            },
        });
        if (updated.count !== 1) {
            throw new ArtifactAccountEncryptionMigrationConflictError("artifacts.head-write");
        }
        const deploymentHeadMoved = await moveDeploymentContentHeadInTx(params.tx, { id: item.artifactId, kind: replacement.kind },
            { headerVersion: item.expectedHeaderVersion, bodyVersion: item.expectedBodyVersion }, nextHead);
        await invalidateHostedDataViewsForArtifactInTx(params.tx, item.artifactId, item.expectedBodyVersion, nextHead.bodyVersion);
        if (item.reviewGraph) await writeArtifactReviewGraphInTx(params.tx, item.artifactId, item.reviewGraph.expected, item.reviewGraph.target);
        if (item.actionTriggerDefinitions && !await writeArtifactActionTriggerDefinitionsInTx(params.tx, item.artifactId,
            actionRowsByArtifactId.get(item.artifactId) ?? [], item.actionTriggerDefinitions.target,
            nextHead)) {
            throw new ArtifactAccountEncryptionMigrationConflictError("artifacts.trigger-definitions-write");
        }
        // Ordinary body writers acquire this same parent CAS before retaining
        // or pruning history. Recheck the whole set after acquiring that fence.
        if (await params.tx.artifactRevision.count({ where: { artifactId: item.artifactId } }) !== replacement.revisions.length) {
            throw new ArtifactAccountEncryptionMigrationConflictError("artifacts.revision-census");
        }
        for (const revision of replacement.revisions) {
            const migrated = await params.tx.artifactRevision.updateMany({
                where: { artifactId: item.artifactId, bodyVersion: revision.bodyVersion, body: Buffer.from(revision.expectedStoredBody),
                    provenance: revision.expectedStoredProvenance ? Buffer.from(revision.expectedStoredProvenance) : null },
                data: { body: Buffer.from(revision.body), provenance: revision.provenance ? Buffer.from(revision.provenance) : null },
            });
            if (migrated.count !== 1) throw new ArtifactAccountEncryptionMigrationConflictError("artifacts.revision-write");
        }
        for (const build of replacement.designBuilds) {
            await params.tx.artifactDesignBuild.update({
                where: { artifactId_number: { artifactId: item.artifactId, number: build.number } },
                data: { manifest: Buffer.from(build.manifest), decisions: build.decisions ? Buffer.from(build.decisions) : null,
                    storedSizeBytes: BigInt(build.storedBytes) },
            });
        }
        for (const blob of replacement.blobs) {
            // The displaced physical file keeps durable retry custody in this same atomic commit.
            await params.tx.uploadedFile.upsert({ where: { accountId_path: { accountId: params.accountId, path: blob.source.storageKey } },
                create: { accountId: params.accountId, path: blob.source.storageKey, reuseKey: artifactBlobRejectedUploadReuseKey(item.artifactId) },
                update: { reuseKey: artifactBlobRejectedUploadReuseKey(item.artifactId) } });
            const migrated = await params.tx.artifactBlob.updateMany({ where: { id: blob.source.id, artifactId: item.artifactId,
                storageKey: blob.source.storageKey, encryptionMode: params.fromMode, storedSizeBytes: blob.source.storedSizeBytes },
                data: { storageKey: blob.target.row.storageKey, encryptionMode: params.toMode, storedSizeBytes: blob.target.row.storedSizeBytes } });
            if (migrated.count !== 1) throw new ArtifactAccountEncryptionMigrationConflictError("artifacts.blob-write");
            const consumed = await params.tx.uploadedFile.deleteMany({ where: { accountId: params.accountId, path: blob.target.row.storageKey,
                reuseKey: artifactConversionBlobCustody(blob.target.row) } });
            if (consumed.count !== 1) throw new ArtifactAccountEncryptionMigrationConflictError("artifacts.blob-custody");
        }
        // A replacement resource key invalidates every previously wrapped key.
        await params.tx.artifactKeyEnvelope.deleteMany({ where: { artifactId: item.artifactId } });
        await clearCommentKeysOfConvertedArtifactsInTx(params.tx, [item.artifactId]);
        const notifiedRecipients = new Set<string>();
        if (params.toMode === "e2ee") {
            const versionAudience = versionRecipients?.get(item.artifactId);
            const facts = !versionAudience && protectedE2ee && item.recipientKeyEnvelopes.length > 0
                ? await artifactGrantStorageAdapter.readAccessFactsInTx(params.tx, item.artifactId)
                : undefined;
            if (facts === null || (facts && facts.ownerAccountId !== params.accountId)) {
                throw new ArtifactAccountEncryptionMigrationConflictError("artifacts.recipient-authority");
            }
            const committed = await applyArtifactRecipientKeyEnvelopesInTx(params.tx, {
                artifactId: item.artifactId, recipientKeyEnvelopes: replacement.recipientKeyEnvelopes,
            }, facts ? { ...facts, encryptionMode: 'e2ee' } : undefined,
            versionAudience && new Set(versionAudience.map(recipient => recipient.recipientAccountId)));
            if (protectedE2ee && committed.appliedRecipientAccountIds.length !== item.recipientKeyEnvelopes.length) {
                throw new ArtifactAccountEncryptionMigrationConflictError("artifacts.recipient-envelopes");
            }
            for (const accountId of committed.appliedRecipientAccountIds) notifiedRecipients.add(accountId);
        }
        // Removed wraps are also a content change: live, unprepared recipients
        // must refresh into the truthful locked state (plain targets refresh too).
        const audience = await resolveArtifactAudienceInTx(params.tx, item.artifactId);
        if (deploymentHeadMoved) {
            // The converting Account receives its own currentness wake at commit.
            for (const reader of audience) if (reader !== params.accountId) deploymentReadersToNotify.add(reader);
        }
        if (item.actionTriggerDefinitions?.target.length) {
            const recipients = await markAccountsChanged(params.tx, { accountIds: audience, kind: 'artifact', entityId: item.artifactId });
            await publishWorkflowActionIndexChangedInTx(params.tx, { workflowId: item.artifactId,
                recipients, admittedAccountIds: audience, workflowRevision: nextHead.bodyVersion });
        } else {
            await markAccountsChanged(params.tx, {
                accountIds: audience.filter(accountId => accountId !== params.accountId && !notifiedRecipients.has(accountId)),
                kind: "artifact",
                entityId: item.artifactId,
            });
        }
        await markChanged(item.artifactId);
    }
    await publishDeploymentContentHeadChangesInTx(params.tx, deploymentReadersToNotify);
    return { status: "applied" };
}

export type CreateArtifactResult =
    | ({ ok: false } & ArtifactQuotaExceeded)
    | { ok: true; didWrite: true; legacySocketPublication: boolean; cursor: Cursor; artifact: ArtifactRow }
    | { ok: true; didWrite: false; legacySocketPublication: boolean; artifact: ArtifactRow }
    | {
        ok: false;
        error:
            | "invalid-params"
            | "conflict"
            | "artifact_access_forbidden"
            | "artifact_content_unavailable"
            | "team_authentication_required"
            | "team_authentication_unavailable"
            | MemoryDecisionAdmissionError
            | "run_not_found"
            | "internal";
      };

type ArtifactRow = {
    id: string;
    seq: number;
    header: Uint8Array;
    headerVersion: number;
    body: Uint8Array;
    bodyVersion: number;
    dataEncryptionKey: Uint8Array;
    provenance: Uint8Array | null;
    provenanceDataEncryptionKey: Uint8Array | null;
    createdAt: Date;
    updatedAt: Date;
    publicAudience: 'retained' | 'none';
} & Pick<ArtifactForCaller, 'kind' | 'kindHint' | 'owner' | 'ownerAccountId' | 'ownerDisplayName' | 'access'
    | 'canManageGrants' | 'canDelete' | 'sharedTeamIds' | 'encryptionMode' | 'bodyWrittenBy'>;

function artifactOwnerScope(owner: ArtifactOwnerV1): Prisma.ArtifactWhereInput {
    return owner.kind === 'account' ? { accountId: owner.accountId } : { ownerTeamId: owner.teamId };
}

export async function createArtifact(params: {
    actorUserId: string;
    artifactId: string;
    owner?: ArtifactOwnerV1;
    recipientKeyEnvelopes?: readonly ArtifactRecipientKeyEnvelopeInputV1[];
    idScope?: ArtifactIdScopeV1;
    mutationGuard?: ArtifactMutationTransactionGuard;
    kind?: string;
    reviewMetadata?: ReviewCreateMetadataV1;
    header: Uint8Array;
    body: Uint8Array;
    dataEncryptionKey: Uint8Array;
    provenance?: Uint8Array;
    provenanceDataEncryptionKey?: Uint8Array;
    expectedOwnerContentPublicKeyFingerprint?: string;
    blob?: ArtifactBlobWriteInput;
    /** Verified credential kind of this write; Session consent records admit only a person (F-7). */
    writerAuthTokenKind?: unknown;
} & Partial<ApprovalArtifactQueryHintsV1> & ArtifactMemoryDecisionWriteContext): Promise<CreateArtifactResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const artifactId = typeof params.artifactId === "string" ? params.artifactId : "";
    const header = params.header instanceof Uint8Array ? params.header : null;
    const body = params.body instanceof Uint8Array ? params.body : null;
    const dataEncryptionKey = params.dataEncryptionKey instanceof Uint8Array ? params.dataEncryptionKey : null;

    if (!actorUserId || !artifactId || !header || !body || !dataEncryptionKey) {
        return { ok: false, error: "invalid-params" };
    }

    let preparedBlob: PreparedArtifactBlobWrite | undefined;
    let admitted = false;
    try {
        if (params.blob) {
            if (!params.blob.content) return { ok: false, error: 'invalid-params' };
            const { blobId, content } = params.blob;
            const candidate = prepareArtifactBlobCandidate({ accountId: actorUserId, owner: params.owner, artifactId, blobId, content });
            if (!params.mutationGuard && (!params.owner || params.owner.kind === 'account' && params.owner.accountId === actorUserId)) {
                const quota = await checkArtifactBlobUploadBudgetInSnapshot({ accountId: actorUserId, artifactId, header, body,
                    provenance: params.provenance, plain: content.t === 'plain', candidateBlobBytes: candidate.stored.byteLength,
                    nextKind: artifactWriteKind(header, content.t === 'plain', params.kind, params)?.kind });
                if (quota) return { ok: false, ...quota };
            }
            await cleanupRejectedArtifactBlobUploads(actorUserId);
            preparedBlob = await storeArtifactBlobCandidate(candidate);
        }
        const result = await inTx(async (tx) => await createArtifactTx(tx, {
            actorUserId,
            artifactId,
            owner: params.owner,
            recipientKeyEnvelopes: params.recipientKeyEnvelopes,
            ...(params.idScope === undefined ? {} : { idScope: params.idScope }),
            mutationGuard: params.mutationGuard,
            kind: params.kind,
            reviewMetadata: params.reviewMetadata,
            approvalState: params.approvalState, approvalSessionId: params.approvalSessionId,
            header,
            body,
            dataEncryptionKey,
            provenance: params.provenance,
            provenanceDataEncryptionKey: params.provenanceDataEncryptionKey,
            expectedOwnerContentPublicKeyFingerprint: params.expectedOwnerContentPublicKeyFingerprint,
            memoryDecisionSource: params.memoryDecisionSource, authentication: params.authentication,
            blob: params.blob, preparedBlob, writerAuthTokenKind: params.writerAuthTokenKind,
        }), { transactionClass: "artifact-create" });
        admitted = result.ok && result.didWrite;
        return result;
    } catch (error) {
        if (error instanceof ArtifactCreateIdConflictError) {
            // A failed PostgreSQL insert has aborted its transaction. Project
            // the incumbent through the same replay owner only after rollback.
            try {
                return await inTx(async tx => {
                    await acquireArtifactCreatePublicationLocksInTx(tx, { ...params, actorUserId, artifactId, header, body, dataEncryptionKey });
                    const state = await readArtifactCreateStateInTx(tx, { ...params, actorUserId, artifactId, header, body, dataEncryptionKey });
                    return "ok" in state ? state : { ok: false as const, error: "internal" as const };
                }, { transactionClass: "artifact-create-replay" });
            } catch (replayError) {
                if (isTransactionStorageError(replayError)) throw replayError;
                return { ok: false, error: "internal" };
            }
        }
        if (error instanceof InvalidReviewRoundStateError) return { ok: false, error: 'invalid-params' };
        if (error instanceof WorkflowRunAccessError && error.code === 'run_not_found') return { ok: false, error: error.code };
        // inTx already owns conflict/acquisition recovery. Preserve its terminal
        // typed refusal for HTTP callers rather than starting another budget.
        if (isTransactionStorageError(error) || error instanceof PrivateStorageUnavailableError) throw error;
        logUnexpectedRequestError(error, { module: 'artifact-write', event: 'create' });
        return { ok: false, error: "internal" };
    } finally {
        if (!admitted) await discardAfterRefusal(() => discardArtifactBlobCandidate(preparedBlob));
    }
}

type CreateArtifactTxParams = {
    /** Issued only by the Home Account notice writer under the Account content fence. */
    homeSealedArtifact?: true;
    /** A Home-issued sign-in notice may exceed the Account limit, but still counts toward usage. */
    allowAccountBudgetOverflow?: true;
    /** The hosted deployment service admits these explicitly readable kinds. */
    hostedDeploymentContent?: true;
    teamHostedDeploymentReceipt?: TeamHostedDeploymentReceiptScope;
    /** A composing writer may publish its own changes to these Accounts in the same transaction. */
    additionalPublicationAccountIds?: readonly string[];
    actorUserId: string;
    artifactId: string;
    owner?: ArtifactOwnerV1;
    recipientKeyEnvelopes?: readonly ArtifactRecipientKeyEnvelopeInputV1[];
    idScope?: ArtifactIdScopeV1;
    mutationGuard?: ArtifactMutationTransactionGuard;
    /** The Home Workflow report owner checks Session access only when creating a returned result. */
    authorizeWorkflowReportPublicationInTx?: (tx: Tx) => Promise<boolean>;
    kind?: string;
    reviewMetadata?: ReviewCreateMetadataV1;
    header: Uint8Array;
    body: Uint8Array;
    dataEncryptionKey: Uint8Array;
    provenance?: Uint8Array;
    provenanceDataEncryptionKey?: Uint8Array;
    expectedOwnerContentPublicKeyFingerprint?: string;
    blob?: ArtifactBlobWriteInput;
    preparedBlob?: PreparedArtifactBlobWrite;
    /**
     * A qualified owner may replace the generic Artifact invalidation only
     * while composing its classification in this same transaction.
     */
    markChanged?: (artifactId: string) => Promise<Cursor>;
    writerAuthTokenKind?: unknown;
} & Partial<ApprovalArtifactQueryHintsV1> & ArtifactMemoryDecisionWriteContext;

/** Creation and a rolled-back concurrent insert use one idempotent projection. */
async function readArtifactCreateStateInTx(tx: Tx, params: CreateArtifactTxParams, knownAbsent = false): Promise<CreateArtifactResult | {
    mode: 'plain' | 'e2ee'; owner: ArtifactOwnerV1; ownerDisplayName: string | null;
}> {
    const owner = params.owner ?? { kind: 'account', accountId: params.actorUserId };
    if (owner.kind === 'account' && owner.accountId !== params.actorUserId) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    const teamReceipt = params.teamHostedDeploymentReceipt;
    const teamAdmission = owner.kind === 'team' && !teamReceipt ? await admitArtifactTeamCreationInTx(tx, {
        teamId: owner.teamId, actorAccountId: params.actorUserId, authentication: params.authentication,
    }) : null;
    if (teamAdmission && !teamAdmission.ok) return teamAdmission;
    const account = await tx.account.findUnique({
        where: { id: params.actorUserId },
        select: {
            encryptionMode: true,
            publicKey: true,
            contentPublicKey: true,
            contentPublicKeySig: true,
            name: true,
            username: true,
        },
    });
    const currentness = account
        ? deriveAccountEncryptionCurrentnessFromRow(account)
        : null;
    if (!account || currentness?.status !== "ready") {
        return { ok: false, error: "invalid-params" };
    }
    const mode = currentness.currentness.encryptionMode;
    const ownerDisplayName = teamAdmission?.team.team.name ?? resolveAccountDisplayLabelV1(account);
    const stored = knownAbsent ? null : await tx.artifact.findUnique({
        where: { id: params.artifactId },
        select: {
            ...artifactAccessFactsSelect(params.actorUserId),
            signedInLink: { select: { artifactId: true } },
            publicShare: { select: { expiresAt: true } },
            header: true,
            headerVersion: true,
            body: true,
            bodyVersion: true,
            dataEncryptionKey: true,
            seq: true,
            createdAt: true,
            updatedAt: true,
            deletedAt: true,
            provenance: true,
            provenanceDataEncryptionKey: true,
            bodyWrittenBy: true,
            pluginUiArtifact: {
                select: {
                    release: {
                        select: {
                            accountId: true,
                            pluginId: true,
                        },
                    },
                },
            },
            packageAssetRelease: {
                select: {
                    accountId: true,
                    pluginId: true,
                },
            },
        },
    });

    if (stored && owner.kind === 'team') {
        const incumbent = resolveArtifactOwnerFromFacts(stored);
        if (incumbent?.kind !== 'team' || incumbent.teamId !== owner.teamId || stored.deletedAt
            || artifactClassificationFromRelations(stored).kind !== 'ordinary') return { ok: false, error: 'conflict' };
        const result = await readArtifactForCallerInTx(tx, { actorAccountId: params.actorUserId, artifactId: params.artifactId,
            authentication: params.authentication });
        return result.ok ? { ok: true, didWrite: false, legacySocketPublication: false, artifact: result.artifact }
            : { ok: false, error: 'artifact_content_unavailable' };
    }
    const existing = stored ? (await withArtifactAccessFactsInTx(tx, [stored], params.actorUserId))[0]! : null;
    if (existing) {
        if (
            existing.accountId !== params.actorUserId
            || existing.deletedAt
            || artifactClassificationFromRelations({
                pluginUiArtifact: existing.pluginUiArtifact,
                packageAssetRelease: existing.packageAssetRelease,
            }, params.actorUserId).kind !== "ordinary"
        ) {
            return { ok: false, error: "conflict" };
        }

        const decisionFailure = await admitArtifactMemoryDecisionInTx(tx, { ...params, actorAccountId: params.actorUserId,
            destinationAdapter: artifactContextStorageAdapter });
        if (decisionFailure) return { ok: false, error: decisionFailure };

        const opened = openArtifactStoredContentPair({
            owner,
            artifactId: existing.id,
            mode: currentness.currentness.encryptionMode,
            dataEncryptionKey: existing.dataEncryptionKey,
            header: existing.header,
            body: existing.body,
        });
        if (!opened) {
            return { ok: false, error: "internal" };
        }
        if (!artifactStoredProvenanceMatchesAccountMode({ mode, artifactId: existing.id, bodyVersion: existing.bodyVersion,
            provenance: null, provenanceDataEncryptionKey: existing.provenanceDataEncryptionKey })) {
            return { ok: false, error: 'internal' };
        }
        const kind = decodeArtifactKindV1(existing.kind);
        const metadata = projectArtifactRevisionMetadata({
            id: existing.id,
            kind: kind.kind,
            ...(kind.classified ? { kindHint: kind.kindHint } : {}),
            ownerAccountId: params.actorUserId,
            owner,
            ownerDisplayName,
            access: 'owner',
            canManageGrants: true,
            canDelete: true,
            encryptionMode: mode,
            sharedTeamIds: resolveResourceGrantTeamIdsFromFacts(artifactGrantFacts(existing), params.actorUserId),
            header: opened.header,
            headerVersion: existing.headerVersion,
            dataEncryptionKey: existing.dataEncryptionKey,
            provenanceDataEncryptionKey: existing.provenanceDataEncryptionKey,
            ...projectArtifactBodyWriter(existing, params.actorUserId),
            seq: existing.seq,
            createdAt: existing.createdAt,
            updatedAt: existing.updatedAt,
        }, existing);
        if (!metadata.ok) return { ok: false, error: 'internal' };
        return {
            ok: true,
            didWrite: false,
            legacySocketPublication: false,
            artifact: {
                ...metadata.artifact,
                publicAudience: projectArtifactPublicAudience(existing.publicShare, existing.signedInLink !== null),
                body: opened.body,
            },
        };
    }

    return { mode, owner, ownerDisplayName };
}

async function acquireArtifactCreatePublicationLocksInTx(tx: Tx, params: CreateArtifactTxParams) {
    const teamId = params.owner?.kind === 'team' ? params.owner.teamId : null;
    const teamAudience = teamId ? await readTeamResourcePublicationAudienceInTx(tx, teamId) : [];
    await acquireAccountChangePublicationLocksInTx(tx,
        [...teamAudience, params.actorUserId, ...(params.additionalPublicationAccountIds ?? [])], {
            includeSingleAccount: true,
            intent: params.markChanged ? "content" : await resolveArtifactPublicationAdmissionIntent(tx),
        });
    if (teamId) await acquireTeamMutationLockInTx(tx, teamId);
}

export async function createArtifactTx(tx: Tx, params: CreateArtifactTxParams): Promise<CreateArtifactResult> {
    const teamReceipt = params.teamHostedDeploymentReceipt;
    if (teamReceipt && (!params.hostedDeploymentContent || params.owner?.kind !== 'team'
        || params.owner.teamId !== teamReceipt.teamId || params.artifactId !== teamHostedDeploymentArtifactId(teamReceipt)
        || params.kind !== DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1)) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    if (!params.hostedDeploymentContent && isReservedTeamHostedDeploymentArtifactId(params.artifactId)) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    let mutationGuard = params.mutationGuard;
    const reviewMetadata = params.reviewMetadata;
    // Existing ids retain their admitted audience; only a new Review chooses Team defaults.
    const knownAbsent = reviewMetadata !== undefined && 'startedAt' in reviewMetadata && !await tx.artifact.findUnique({
        where: { id: params.artifactId }, select: { id: true },
    });
    if (knownAbsent) {
        mutationGuard = { admitInTx: async (tx, input) => {
            const inherited = params.mutationGuard ? await params.mutationGuard.admitInTx(tx, input) : { publicationGrants: [] };
            if (!inherited) return null;
            const policy = await resolveReviewCreationPolicyInTx(tx, { actorAccountId: input.actorAccountId,
                projectSourceId: reviewMetadata.projectSourceId, authentication: params.authentication });
            if (!policy.ok) return null;
            return { ...inherited, reviewRequiredReviewerAccountIds: policy.requiredReviewerAccountIds,
                publicationGrants: [...inherited.publicationGrants,
                ...policy.teams.map(({ teamId, accessLevel, requiredByTeamPolicy }) => ({
                    principal: { kind: 'team' as const, teamId }, accessLevel, requiredByTeamPolicy,
                }))] };
        } };
    }
    const publication = mutationGuard ? await admitArtifactMutationInTx(tx, {
        actorAccountId: params.actorUserId, artifactId: params.artifactId,
    }, mutationGuard) : undefined;
    if (publication === null) return { ok: false, error: 'artifact_access_forbidden' };
    await acquireArtifactCreatePublicationLocksInTx(tx, params);
    const state = await readArtifactCreateStateInTx(tx, params, knownAbsent);
    if ("ok" in state) return state;
    if (params.authorizeWorkflowReportPublicationInTx && !await params.authorizeWorkflowReportPublicationInTx(tx)) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    const mode = params.hostedDeploymentContent ? "plain" : state.mode;
    const { owner, ownerDisplayName } = state;
    const teamOwned = owner.kind === 'team';
    if (params.recipientKeyEnvelopes && (!teamOwned || mode !== 'e2ee')) return { ok: false, error: 'invalid-params' };
    if (teamOwned && (params.idScope || params.homeSealedArtifact
        || params.markChanged || params.memoryDecisionSource)) return { ok: false, error: 'artifact_access_forbidden' };
    // Existing owner rows above retain exact-id retry semantics. Only new
    // creates enter the reserved namespace, including opaque/ordinary kinds.
    if (!artifactIdScopeMatchesAccountV1({ artifactId: params.artifactId,
        accountId: params.actorUserId, idScope: params.idScope })) return { ok: false, error: 'invalid-params' };

    const decisionFailure = await admitArtifactMemoryDecisionInTx(tx, { ...params, actorAccountId: params.actorUserId,
        destinationAdapter: newArtifactContextStorageAdapter({ artifactId: params.artifactId, ownerAccountId: params.actorUserId,
            encryptionMode: mode }) });
    if (decisionFailure) return { ok: false, error: decisionFailure };

    const requiresRecipient = mode === 'e2ee' && !params.homeSealedArtifact;
    const creatorFingerprint = params.expectedOwnerContentPublicKeyFingerprint;
    const creatorProvenanceKey = params.provenanceDataEncryptionKey;
    if (teamOwned && requiresRecipient && (!creatorFingerprint
        || readEncryptedDataKeyEnvelopeV1Tag(params.dataEncryptionKey) !== ENCRYPTED_DATA_KEY_OTHER_TAG)) {
        return { ok: false, error: 'invalid-params' };
    }
    const accountRecipientAdmitted = requiresRecipient
        && await admitArtifactOwnerRecipientInTx(tx, { ...params, ownerAccountId: params.actorUserId });
    if (requiresRecipient && !accountRecipientAdmitted
        && !await admitPredecessorArtifactKeyInTx(tx, { ...params, ownerAccountId: params.actorUserId })) {
        return { ok: false, error: 'invalid-params' };
    }

    if (
        !artifactStoredContentMatchesAccountMode({
        mode,
        header: params.header,
        body: params.body,
        dataEncryptionKey: params.dataEncryptionKey,
        kind: params.kind,
        homeSealedArtifact: params.homeSealedArtifact,
        accountRecipientAdmitted,
    })
    ) {
        return { ok: false, error: "invalid-params" };
    }

    const plain = isPlainArtifactDataKeyBytes(params.dataEncryptionKey);
    const kind = artifactWriteKind(params.header, plain, publication?.requiredStoredKind ?? params.kind, params);
    if (!kind || publication?.requiredStoredKind !== undefined && kind.kind !== publication.requiredStoredKind) {
        return { ok: false, error: 'invalid-params' };
    }
    if (teamOwned && kind.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1) return { ok: false, error: 'artifact_access_forbidden' };
    if (params.hostedDeploymentContent && !isHostedDeploymentArtifactStoredKind(kind.kind)) return { ok: false, error: 'invalid-params' };
    if (teamOwned && params.hostedDeploymentContent
        && (teamReceipt ? kind.kind !== DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1
            : params.authentication?.authority !== 'present_user'
                || kind.kind !== DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 && kind.kind !== DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1)) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    if (!await admitSessionApprovalConsentWriteInTx(tx, { actorAccountId: params.actorUserId, ownerAccountId: teamOwned ? null : params.actorUserId,
        writerAuthTokenKind: params.writerAuthTokenKind, current: null, next: kind })) return { ok: false, error: 'artifact_access_forbidden' };
    const decodedKind = decodeArtifactKindV1(kind.kind);
    const isReview = decodedKind.kindHint === REVIEW_ARTIFACT_KIND_V1;
    if (isReview !== (params.reviewMetadata !== undefined) || (params.reviewMetadata && !('startedAt' in params.reviewMetadata))) return { ok: false, error: 'invalid-params' };
    const preparedDetails = params.provenance ? prepareArtifactRevisionDetailsWrite({
        owner, mode, artifactId: params.artifactId, bodyVersion: 1, dataEncryptionKey: params.dataEncryptionKey,
        actorAccountId: params.actorUserId, sameVersion: false, mayWriteManagers: true,
        submitted: params.provenance, stored: null,
    }) : { ok: true as const, provenance: null };
    if (!preparedDetails.ok) return preparedDetails;
    const provenance = preparedDetails.provenance;
    if ((creatorProvenanceKey && !provenance) || !artifactProvenanceMatchesAccountMode({ mode,
        artifactId: params.artifactId, bodyVersion: 1, provenance,
        provenanceDataEncryptionKey: creatorProvenanceKey, accountRecipientAdmitted })) return { ok: false, error: "invalid-params" };
    const storedProvenance = provenance === null ? null : plain
        ? storePlainArtifactDbBytes({ owner, artifactId: params.artifactId, field: "provenance", content: provenance })
        : provenance;
    if (provenance && !storedProvenance) return { ok: false, error: "invalid-params" };
    const header = plain ? stripPlainArtifactHeaderLocation(params.header) : params.header;
    const storedHeader = plain
        ? storePlainArtifactDbBytes({
            owner,
            artifactId: params.artifactId,
            field: "header",
            content: header,
        })
        : header;
    const storedBody = plain
        ? storePlainArtifactDbBytes({
            owner,
            artifactId: params.artifactId,
            field: "body",
            content: params.body,
        })
        : params.body;
    if (!storedHeader || !storedBody) {
        return { ok: false, error: "internal" };
    }

    if (params.markChanged && params.blob) return { ok: false, error: 'invalid-params' };
    if (!params.markChanged && !await admitArtifactBlobWriteInTx(tx, { artifactId: params.artifactId,
        mode, body: params.body, blob: params.blob, prepared: params.preparedBlob })) {
        return { ok: false, error: 'invalid-params' };
    }

    // Qualified plugin publication is governed by its own availability budgets.
    if (!params.markChanged) {
        const quota = await checkArtifactStorageBudgetInTx(tx, { owner, freshCreate: true,
            ...(params.allowAccountBudgetOverflow ? { allowAccountBudgetOverflow: true } : {}),
            nextKind: kind.kind, nextHeaderBytes: storedHeader.byteLength, nextBodyBytes: storedBody.byteLength,
            nextProvenanceBytes: storedProvenance?.byteLength ?? 0,
            candidateBlobBytes: Number(params.preparedBlob?.row.storedSizeBytes ?? 0) });
        if (quota) return { ok: false, ...quota };
    }

    const created = await tx.artifact.create({
        data: {
            id: params.artifactId,
            accountId: owner.kind === 'account' ? owner.accountId : null,
            ...(owner.kind === 'team' ? { ownerTeamId: owner.teamId, teamEncryptionMode: mode } : {}),
            header: Buffer.from(storedHeader),
            kind: kind.kind,
            approvalState: kind.approvalState, approvalSessionId: kind.approvalSessionId,
            headerVersion: 1,
            body: Buffer.from(storedBody),
            bodyVersion: 1,
            bodyWrittenBy: params.authorizeWorkflowReportPublicationInTx ? null : params.actorUserId,
            currentBlobId: params.blob?.blobId ?? null,
            provenance: storedProvenance ? Buffer.from(storedProvenance) : null,
            provenanceDataEncryptionKey: params.provenanceDataEncryptionKey ? Buffer.from(params.provenanceDataEncryptionKey) : null,
            dataEncryptionKey: Buffer.from(params.dataEncryptionKey),
            seq: 0,
        },
        select: {
            id: true,
            headerVersion: true,
            bodyVersion: true,
            bodyWrittenBy: true,
            seq: true,
            createdAt: true,
            updatedAt: true,
        },
    }).catch((error: unknown) => {
        if (isPrismaErrorCode(error, "P2002")) throw new ArtifactCreateIdConflictError();
        throw error;
    });

    if (teamOwned && mode === 'e2ee' && creatorFingerprint) {
        await tx.artifactKeyEnvelope.create({ data: {
            artifactId: created.id, recipientAccountId: params.actorUserId,
            encryptedDataKey: Buffer.from(params.dataEncryptionKey),
            ...(creatorProvenanceKey ? { encryptedProvenanceDataKey: Buffer.from(creatorProvenanceKey) } : {}),
            recipientContentPublicKeyFingerprint: creatorFingerprint,
        } });
    }

    if (owner.kind === 'team' && params.recipientKeyEnvelopes?.length) {
        await applyInitialTeamArtifactRecipientEnvelopesInTx(tx, { artifactId: created.id, teamId: owner.teamId,
            actorAccountId: params.actorUserId, hasManagerKey: !!creatorProvenanceKey, recipientKeyEnvelopes: params.recipientKeyEnvelopes });
    }

    if (params.reviewMetadata) await writeReviewRoundState(tx, { isCreate: true, reviewId: params.artifactId, metadata: params.reviewMetadata,
        actorAccountId: params.actorUserId, authentication: params.authentication,
        requiredReviewerAccountIds: publication?.reviewRequiredReviewerAccountIds });

    if (params.preparedBlob?.candidate) {
        await tx.artifactBlob.create({ data: params.preparedBlob.row });
        await completeArtifactBlobCandidateCustodyInTx(tx, params.preparedBlob);
    }

    if (publication) await applyArtifactPublicationGrantsInTx(tx, {
        artifactId: params.artifactId, actorAccountId: params.actorUserId, publicationGrants: publication.publicationGrants,
    });

    const cursor = await (
        params.markChanged
        ?? (async (artifactId: string) =>
            await markAccountChanged(tx, {
                accountId: params.actorUserId,
                kind: "artifact",
                entityId: artifactId,
            }))
    )(params.artifactId);
    if (publication || teamOwned) await markAccountsChanged(tx, {
        accountIds: (await resolveArtifactAudienceInTx(tx, params.artifactId)).filter(id => id !== params.actorUserId),
        kind: 'artifact', entityId: params.artifactId,
    });
    if (!teamOwned) await markApprovalSessionsChangedInTx(tx, params.actorUserId, [kind.approvalSessionId]);
    const teamFacts = !teamOwned && publication?.publicationGrants.some(grant => grant.principal.kind === 'team')
        ? await tx.artifact.findUniqueOrThrow({ where: { id: created.id }, select: artifactAccessFactsSelect(params.actorUserId) })
        : undefined;
    return {
        ok: true,
        didWrite: true,
        legacySocketPublication: !teamOwned && getArtifactContentDeliveryPolicyV1(decodedKind.kindHint).legacySocketPublication,
        cursor,
        artifact: {
            ...created,
            kind: decodedKind.kind,
            ...(decodedKind.classified ? { kindHint: decodedKind.kindHint } : {}),
            owner,
            ownerAccountId: teamOwned ? null : params.actorUserId,
            ownerDisplayName,
            access: teamOwned ? 'admin' : 'owner',
            canManageGrants: true,
            canDelete: true,
            encryptionMode: mode,
            sharedTeamIds: teamFacts ? resolveResourceGrantTeamIdsFromFacts(
                artifactGrantFacts({ ...teamFacts, sourceReaderAccounts: [] }), params.actorUserId) : [],
            publicAudience: 'none',
            header,
            body: params.body,
            dataEncryptionKey: params.dataEncryptionKey,
            provenance,
            provenanceDataEncryptionKey: params.provenanceDataEncryptionKey ?? null,
            bodyWrittenBy: projectArtifactBodyWriter(created, params.actorUserId).bodyWrittenBy,
        },
    };
}

export type UpdateArtifactResult =
    | ({ ok: false } & ArtifactQuotaExceeded)
    | {
        ok: true;
        didWrite: boolean;
        legacySocketPublication: boolean;
        cursor?: Cursor;
        persisted?: Readonly<{ seq: number; updatedAt: number }>;
        approvalProfileConnectionsNeedUpdate?: boolean;
        recipientUpdates: readonly Readonly<{
            accountId: string;
            cursor: Cursor;
            provenance: Uint8Array | null;
            provenanceDataEncryptionKey: Uint8Array | null;
        }>[];
        header?: { bytes: Uint8Array; version: number };
        body?: { bytes: Uint8Array; version: number };
      }
    | {
        ok: false;
        error:
            | "invalid-params"
            | "not-found"
            | "version-mismatch"
            | "artifact_binary_content_requires_explicit_update"
            | "artifact_access_forbidden"
            | typeof ARTIFACT_VIEW_ONLY_V1
            | "artifact_content_unavailable"
            | MemoryDecisionAdmissionError
            | "internal";
        current?: {
            headerVersion: number;
            header: Uint8Array;
            bodyVersion: number;
            body?: Uint8Array;
        };
      };

type ArtifactReviewWorkflowLink = Omit<Parameters<typeof linkReviewWorkflowRunInTx>[1], 'reviewId' | 'actorAccountId'> & Readonly<{
    revision: Readonly<{ headerVersion: number; bodyVersion: number }>;
}>;

/** Private details come with a new body, or with a header saved for one exact version: then they are that version's. */
function admitsProvenanceWrite(params: Readonly<{ body?: unknown; header?: unknown; expectedRevision?: unknown;
    provenance?: Uint8Array; provenanceDataEncryptionKey?: Uint8Array }>): boolean {
    if (params.body || (params.provenance === undefined && params.provenanceDataEncryptionKey === undefined)) return true;
    return Boolean(params.header && params.expectedRevision);
}

export async function updateArtifact(params: {
    reviewWorkflowLink?: ArtifactReviewWorkflowLink;
    expectedRevision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
    updateOperationKey?: string;
    approvalProfileRulesChange?: ApprovalProfileRulesChangeV1;
    transcriptVisualPublication?: ApprovalTranscriptVisualPublicationV1;
    actorUserId: string;
    artifactId: string;
    mutationGuard?: ArtifactMutationTransactionGuard;
    kind?: string;
    reviewMetadata?: ReviewMetadataWriteV1;
    expectedHeaderVersion?: number;
    header?: { bytes: Uint8Array; expectedVersion: number };
    body?: { bytes: Uint8Array; expectedVersion: number };
    provenance?: Uint8Array;
    provenanceDataEncryptionKey?: Uint8Array;
    expectedOwnerContentPublicKeyFingerprint?: string;
    blob?: ArtifactBlobWriteInput | null;
    /** Verified credential kind of this write; Session consent records admit only a person (F-7). */
    writerAuthTokenKind?: unknown;
} & Partial<ApprovalArtifactQueryHintsV1> & ArtifactMemoryDecisionWriteContext): Promise<UpdateArtifactResult> {
    const actorUserId = typeof params.actorUserId === "string" ? params.actorUserId : "";
    const artifactId = typeof params.artifactId === "string" ? params.artifactId : "";
    const header = params.header;
    const body = params.body;

    if (!actorUserId || !artifactId) {
        return { ok: false, error: "invalid-params" };
    }
    if (!params.reviewWorkflowLink && !header && !body && ((params.kind === undefined && params.approvalState === undefined && params.approvalSessionId === undefined) || params.expectedHeaderVersion === undefined)) {
        return { ok: false, error: "invalid-params" };
    }
    if (params.blob !== undefined && !body) return { ok: false, error: "invalid-params" };
    if (!admitsProvenanceWrite(params)) return { ok: false, error: "invalid-params" };
    if (header && (!(header.bytes instanceof Uint8Array) || typeof header.expectedVersion !== "number")) {
        return { ok: false, error: "invalid-params" };
    }
    if (body && (!(body.bytes instanceof Uint8Array) || typeof body.expectedVersion !== "number")) {
        return { ok: false, error: "invalid-params" };
    }

    let preparedBlob: PreparedArtifactBlobWrite | undefined;
    let admitted = false;
    try {
        if (params.blob) {
            const access = await inReadSnapshot(tx => resolveArtifactAccessInTx(tx, { actorAccountId: actorUserId, artifactId,
                authentication: params.authentication }), {
                transactionClass: "artifact-update-admission",
            });
            if (!access) return { ok: false, error: 'not-found' };
            if (!hasResourceAccessLevelV1(access.level, 'edit')) return { ok: false, error: ARTIFACT_VIEW_ONLY_V1 };
            const accountId = access.ownerAccountId ?? actorUserId;
            const content = params.blob.content;
            const candidate = content
                ? prepareArtifactBlobCandidate({ accountId, owner: access.owner, artifactId, blobId: params.blob.blobId, content })
                : undefined;
            const expectedHeaderVersion = header?.expectedVersion ?? params.expectedHeaderVersion ?? params.expectedRevision?.headerVersion;
            // Leave header-free Account requests to the commit-time owner, which admits the stored key.
            if (candidate && content && body && access.level === 'owner' && !params.mutationGuard
                && (access.owner.kind !== 'account' || expectedHeaderVersion !== undefined)) {
                const quota = await checkArtifactBlobUploadBudgetInSnapshot({ accountId, artifactId, header: header?.bytes, body: body.bytes,
                    provenance: params.provenance, plain: content.t === 'plain', candidateBlobBytes: candidate.stored.byteLength,
                    nextKind: header ? artifactWriteKind(header.bytes, content.t === 'plain', params.kind, params)?.kind
                        : content.t === 'plain' ? undefined : params.kind,
                    update: { expectedHeaderVersion, expectedBodyVersion: body.expectedVersion } });
                if (quota) return { ok: false, ...quota };
            }
            if (candidate) await cleanupArtifactOrphanBlobs(artifactId);
            await cleanupRejectedArtifactBlobUploads(accountId);
            preparedBlob = candidate ? await storeArtifactBlobCandidate(candidate)
                : await prepareArtifactBlobWrite({ accountId, owner: access.owner, artifactId, blob: params.blob }) ?? undefined;
        }
        const { result, obsolete } = await inTx(async tx => {
            const result = await updateArtifactTx(tx, {
                updateOperationKey: params.updateOperationKey,
                transcriptVisualPublication: params.transcriptVisualPublication,
                actorUserId,
                artifactId,
                mutationGuard: params.mutationGuard,
                kind: params.kind,
                reviewMetadata: params.reviewMetadata,
                reviewWorkflowLink: params.reviewWorkflowLink,
                approvalState: params.approvalState, approvalSessionId: params.approvalSessionId,
                expectedRevision: params.reviewWorkflowLink?.revision ?? params.expectedRevision,
                expectedHeaderVersion: params.expectedHeaderVersion,
                header,
                body,
                approvalProfileRulesChange: params.approvalProfileRulesChange,
                provenance: params.provenance,
                provenanceDataEncryptionKey: params.provenanceDataEncryptionKey,
                expectedOwnerContentPublicKeyFingerprint: params.expectedOwnerContentPublicKeyFingerprint,
                memoryDecisionSource: params.memoryDecisionSource, authentication: params.authentication,
                blob: params.blob, preparedBlob, writerAuthTokenKind: params.writerAuthTokenKind,
            });
            const obsolete = result.ok && (header || body) ? await captureArtifactOrphanBlobsInTx(tx, artifactId) : [];
            return { result, obsolete };
        }, { transactionClass: "artifact-update" });
        admitted = result.ok && result.didWrite;
        await cleanupArtifactOrphanBlobsAfterCommit(artifactId, obsolete);
        return result;
    } catch (error) {
        if (error instanceof InvalidApprovalTranscriptVisualPublicationError || error instanceof InvalidReviewRoundStateError) return { ok: false, error: 'invalid-params' };
        if (isTransactionStorageError(error) || error instanceof PrivateStorageUnavailableError) throw error;
        logUnexpectedRequestError(error, { module: 'artifact-write', event: 'update' });
        return { ok: false, error: "internal" };
    } finally {
        if (!admitted) await discardAfterRefusal(() => discardArtifactBlobCandidate(preparedBlob));
    }
}

const artifactUpdateEncryptionSelect = {
    id: true, encryptionMode: true, publicKey: true, contentPublicKey: true, contentPublicKeySig: true,
} as const;

const artifactUpdateRevisionSelect = (includeBody: boolean) => ({
    id: true,
    seq: true,
    updatedAt: true,
    kind: true,
    sharedFolderId: true,
    approvalState: true, approvalSessionId: true,
    header: true,
    headerVersion: true,
    lastUpdateOperation: true,
    body: includeBody,
    bodyVersion: true,
    bodyWrittenBy: true,
    dataEncryptionKey: true,
    currentBlobId: true,
    provenance: true,
    provenanceDataEncryptionKey: true,
} as const);

type ArtifactUpdateParams = {
    reviewWorkflowLink?: ArtifactReviewWorkflowLink;
    hostedDeploymentContent?: true;
    teamHostedDeploymentReceipt?: TeamHostedDeploymentReceiptScope;
    approvalProfileRulesChange?: ApprovalProfileRulesChangeV1;
    updateOperationKey?: string;
    transcriptVisualPublication?: ApprovalTranscriptVisualPublicationV1;
    actorUserId: string;
    artifactId: string;
    mutationGuard?: ArtifactMutationTransactionGuard;
    additionalPublicationAccountIds?: readonly string[];
    kind?: string;
    reviewMetadata?: ReviewMetadataWriteV1;
    expectedHeaderVersion?: number;
    header?: { bytes: Uint8Array; expectedVersion: number };
    body?: { bytes: Uint8Array; expectedVersion: number };
    provenance?: Uint8Array;
    provenanceDataEncryptionKey?: Uint8Array;
    expectedOwnerContentPublicKeyFingerprint?: string;
    expectedRevision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
    blob?: ArtifactBlobWriteInput | null;
    preparedBlob?: PreparedArtifactBlobWrite;
    restoredBlobId?: string | null;
    writerAuthTokenKind?: unknown;
} & Partial<ApprovalArtifactQueryHintsV1> & ArtifactMemoryDecisionWriteContext;
type ArtifactUpdateRevision = Prisma.ArtifactGetPayload<{ select: ReturnType<typeof artifactUpdateRevisionSelect> }>;
type ArtifactEncryptionCurrentness = ReturnType<typeof deriveAccountEncryptionCurrentnessFromRow>;
type AdmittedArtifactHint = Readonly<{
    artifactId: string;
    owner: ArtifactOwnerV1;
    headerVersion: number;
    currentKind: string | null;
    next: Readonly<{ kind: string | null } & ApprovalArtifactQueryHintsV1>;
    approvalSessionId: string | null;
    legacySocketPublication: boolean;
    contentChanged?: true;
}>;
type ArtifactHintBatchCapture = Readonly<{
    access: ReadonlyMap<string, ArtifactAccess | null>;
    revisions: ReadonlyMap<string, ArtifactUpdateRevision>;
    currentness: ReadonlyMap<string, ArtifactEncryptionCurrentness>;
    editorHeaders: Awaited<ReturnType<typeof readAdmittedArtifactEditorHeadersInTx>>;
    env: NodeJS.ProcessEnv;
    writeOneAtATime: boolean;
    admitted: AdmittedArtifactHint[];
}>;

export async function updateArtifactHintsBatch(params: Readonly<{
    actorUserId: string;
    items: ArtifactKindWriteBatchInputV1['items'];
    authentication?: ArtifactUpdateParams['authentication'];
    writerAuthTokenKind?: unknown;
}>): Promise<UpdateArtifactResult[]> {
    if (params.items.length === 0) return [];
    return inTx(async tx => {
        const ids = params.items.map(item => item.artifactId).filter(Boolean);
        const env = await readHomeEffectiveEnv({ tx });
        // Charge prospective rows against the running Account total in request order.
        const writeOneAtATime = homeMaySetArtifactAccountLimit(env);
        const readChunk = (chunk: readonly string[]) => tx.artifact.findMany({
            where: { id: { in: [...chunk] }, ...artifactVisibleWhere },
            select: { ...artifactUpdateRevisionSelect(false), accountId: true, ownerTeamId: true, createdAt: true,
                keyEnvelopes: artifactRecipientEnvelopesSelect(params.actorUserId),
                account: { select: artifactUpdateEncryptionSelect }, _count: { select: { grants: true } } },
        });
        const admission = await admitArtifactHintBatchInTx(tx, params.actorUserId, ids, writeOneAtATime ? 'serializing' : 'content', async () => {
            const rows: Awaited<ReturnType<typeof readChunk>> = [];
            for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) {
                rows.push(...await readChunk(chunk));
            }
            return rows;
        }, params.authentication);
        const revisions = new Map(admission.rows.map(row => [row.id, row]));
        const currentness = new Map<string, ArtifactEncryptionCurrentness>();
        for (const { account } of admission.rows) {
            if (account && !currentness.has(account.id)) currentness.set(account.id, deriveAccountEncryptionCurrentnessFromRow(account));
        }
        const editorHeaders = await readAdmittedArtifactEditorHeadersInTx(tx, params.actorUserId, admission.rows, admission.access);
        const batch: ArtifactHintBatchCapture = { access: admission.access, revisions, currentness, editorHeaders, env, writeOneAtATime, admitted: [] };
        const results: UpdateArtifactResult[] = [];
        for (const item of params.items) {
            results.push(item.artifactId ? await updateArtifactInTx(tx, {
                ...item, actorUserId: params.actorUserId,
                authentication: params.authentication, writerAuthTokenKind: params.writerAuthTokenKind,
            }, batch) : { ok: false, error: 'invalid-params' });
        }
        if (!writeOneAtATime) await persistArtifactHintsInTx(tx, batch.admitted);
        admission.validatePublicationAudience(batch.admitted.filter(write => isProjectSourceContentStoredKind(write.next.kind))
            .map(write => write.artifactId));
        await publishArtifactHintBatchInTx(tx, params.actorUserId, batch.admitted);
        return results;
    }, { transactionClass: 'artifact-update' });
}

async function persistArtifactHintsInTx(tx: Tx, writes: readonly AdmittedArtifactHint[]): Promise<void> {
    const { sql, raw, join } = prismaRuntime;
    const mysql = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'mysql';
    const column = (name: string) => raw(mysql ? '`' + name + '`' : '"' + name + '"');
    const id = column('id');
    for (const ownerKind of ['account', 'team'] as const) {
        const ownerColumn = column(ownerKind === 'account' ? 'accountId' : 'ownerTeamId');
        const matchingWrites = writes.filter(write => write.owner.kind === ownerKind);
        for (const chunk of portableQueryChunks({ values: matchingWrites, bindingsPerValue: 9 })) {
            const setHintColumn = (key: keyof AdmittedArtifactHint['next']) => {
                const target = column(key);
                const cases = chunk.map(write => sql`WHEN ${write.artifactId} THEN ${write.next[key] ?? null}`);
                return sql`${target} = CASE ${id} ${join(cases, ' ')} ELSE ${target} END`;
            };
            const rowKeys = chunk.map(({ artifactId, owner, headerVersion }) => sql`(${artifactId},
                ${owner.kind === 'account' ? owner.accountId : owner.teamId}, ${headerVersion})`);
            // Index-only point writes preserve the head, body, recency and Artifact seq.
            const count = await tx.$executeRaw(sql`UPDATE ${column('Artifact')} AS a SET
                ${setHintColumn('kind')}, ${setHintColumn('approvalState')}, ${setHintColumn('approvalSessionId')},
                ${column('lastUpdateOperation')} = NULL
                WHERE (${id}, ${ownerColumn}, ${column('headerVersion')}) IN (${join(rowKeys)})
                    AND a.${column('deletedAt')} IS NULL AND ${raw(artifactOrdinarySqlPredicate(mysql))}`);
            if (count !== chunk.length) throw new TransactionReplayRequiredError('artifact-hint-revision-changed');
        }
    }
}

type ReleasedArtifactReplacement = AdmittedArtifactHint & Readonly<{
    bodyVersion: number; header: Uint8Array<ArrayBuffer>; body: Uint8Array<ArrayBuffer>;
}>;

/**
 * Store the owner's opened copies of released encrypted Artifacts in the form a Plain Account reads.
 * A row that has moved on since the owner read it, or whose copy isn't Plain, stays as it is; dates, grants and identity never change.
 */
export async function convertReleasedArtifactsToPlainInTx(tx: Tx, accountId: string,
    items: AccountReleasedContentConversionRequestV1['artifacts']): Promise<'applied' | 'account_not_plain'> {
    const readRows = async () => {
        const rows = [];
        for (const chunk of portableQueryChunks({ values: items.map(item => item.artifactId), bindingsPerValue: 1, fixedBindings: 1 })) {
            rows.push(...await tx.artifact.findMany({ where: { id: { in: [...chunk] }, ...artifactVisibleWhere }, select: {
                id: true, accountId: true, ownerTeamId: true, sharedFolderId: true, kind: true, approvalSessionId: true,
                headerVersion: true, bodyVersion: true, dataEncryptionKey: true, currentBlobId: true, provenance: true,
                _count: { select: { grants: true, revisions: true } },
            } }));
        }
        return rows;
    };
    const admission = await admitArtifactHintBatchInTx(tx, accountId, items.map(item => item.artifactId), 'content', readRows);
    const account = await tx.account.findUnique({ where: { id: accountId }, select: artifactUpdateEncryptionSelect });
    const currentness = account && deriveAccountEncryptionCurrentnessFromRow(account);
    if (currentness?.status !== 'ready' || currentness.currentness.encryptionMode !== 'plain') return 'account_not_plain';
    const rows = new Map(admission.rows.map(row => [row.id, row]));
    const plainKey = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
    const writes: ReleasedArtifactReplacement[] = [];
    for (const item of items) {
        const row = rows.get(item.artifactId);
        if (row?.accountId !== accountId || row.headerVersion !== item.expectedHeaderVersion || row.bodyVersion !== item.expectedBodyVersion
            || row.currentBlobId !== null || row.provenance !== null || row._count.revisions > 0 || isPlainArtifactDataKeyBytes(row.dataEncryptionKey)
            || !artifactBytesEqual(row.dataEncryptionKey, privacyKit.decodeBase64(item.expectedDataEncryptionKey))) continue;
        const header = privacyKit.decodeBase64(item.header);
        const body = privacyKit.decodeBase64(item.body);
        const storedHeader = storePlainArtifactDbBytes({ accountId, artifactId: item.artifactId, field: 'header', content: header });
        const storedBody = storePlainArtifactDbBytes({ accountId, artifactId: item.artifactId, field: 'body', content: body });
        const next = artifactWriteKind(header, true);
        if (!storedHeader || !storedBody || !next) continue;
        writes.push({ artifactId: row.id, owner: { kind: 'account', accountId }, headerVersion: row.headerVersion, bodyVersion: row.bodyVersion,
            currentKind: row.kind, next, approvalSessionId: row.approvalSessionId, legacySocketPublication: false, contentChanged: true,
            header: storedHeader, body: storedBody });
    }
    const { sql, raw, join } = prismaRuntime;
    const mysql = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) === 'mysql';
    const column = (name: string) => raw(mysql ? '`' + name + '`' : '"' + name + '"');
    for (const chunk of portableQueryChunks({ values: writes, bindingsPerValue: 14, fixedBindings: 1 })) {
        const setColumn = (name: string, read: (write: ReleasedArtifactReplacement) => Uint8Array<ArrayBuffer> | string | null) =>
            sql`${column(name)} = CASE ${column('id')} ${join(chunk.map(write => sql`WHEN ${write.artifactId} THEN ${read(write)}`), ' ')}
                ELSE ${column(name)} END`;
        const increment = (name: string) => sql`${column(name)} = ${column(name)} + 1`;
        const rowKeys = chunk.map(write => sql`(${write.artifactId}, ${accountId}, ${write.headerVersion}, ${write.bodyVersion})`);
        const count = await tx.$executeRaw(sql`UPDATE ${column('Artifact')} SET
            ${setColumn('header', write => write.header)}, ${setColumn('body', write => write.body)},
            ${column('dataEncryptionKey')} = ${plainKey}, ${column('lastUpdateOperation')} = NULL,
            ${setColumn('kind', write => write.next.kind)}, ${setColumn('approvalState', write => write.next.approvalState)},
            ${setColumn('approvalSessionId', write => write.next.approvalSessionId)},
            ${increment('headerVersion')}, ${increment('bodyVersion')}, ${increment('seq')}
            WHERE (${column('id')}, ${column('accountId')}, ${column('headerVersion')}, ${column('bodyVersion')}) IN (${join(rowKeys)})`);
        if (count !== chunk.length) throw new TransactionReplayRequiredError('artifact-hint-revision-changed');
        await clearCommentKeysOfConvertedArtifactsInTx(tx, chunk.map(write => write.artifactId));
    }
    await publishArtifactHintBatchInTx(tx, accountId, writes);
    return 'applied';
}

/** The keys of an Artifact's comments that were sealed with its earlier key open nothing any more. */
async function clearCommentKeysOfConvertedArtifactsInTx(tx: Tx, artifactIds: readonly string[]): Promise<void> {
    await tx.discussion.updateMany({ where: { anchorArtifactId: { in: [...artifactIds] }, artifactWrappedKey: { not: null } }, data: { artifactWrappedKey: null } });
}

async function publishArtifactHintBatchInTx(tx: Tx, actorAccountId: string, writes: readonly AdmittedArtifactHint[]): Promise<void> {
    const classified = writes.filter(write => write.contentChanged || decodeArtifactKindV1(write.currentKind).classified);
    const legacy = await readArtifactHintPublicationsInTx(tx,
        classified.filter(write => write.legacySocketPublication).map(write => write.artifactId));
    const audiences = await resolveArtifactAudiencesInTx(tx,
        classified.filter(write => !write.legacySocketPublication).map(write => write.artifactId));
    const groups = new Map<string, {
        hint: ReturnType<typeof artifactKindChangeHint>;
        recipients: Map<string, readonly string[]>;
    }>();
    for (const write of classified) {
        const publication = legacy.get(write.artifactId);
        const accountIds = publication?.accountIds ?? audiences.get(write.artifactId) ?? [];
        const ownerAccountId = write.owner.kind === 'account' ? write.owner.accountId : null;
        if (publication && ownerAccountId && !publication.publications.has(ownerAccountId)) {
            throw new Error('Artifact owner cannot read its committed update');
        }
        if (!accountIds.includes(actorAccountId) || (ownerAccountId && !accountIds.includes(ownerAccountId))) {
            throw new Error('Artifact writer or owner is missing from its authorized audience');
        }
        const hint = artifactKindChangeHint(write.currentKind, write.next.kind);
        const key = hint === undefined ? '' : JSON.stringify([write.currentKind, write.next.kind]);
        let group = groups.get(key);
        if (!group) {
            group = { hint, recipients: new Map() };
            groups.set(key, group);
        }
        group.recipients.set(write.artifactId, accountIds);
    }
    for (const { hint, recipients } of groups.values()) {
        await markAccountProjectionChanges(tx, 'artifact', recipients, hint);
    }
    const approvalSessionIdsByOwner = new Map<string, Set<string>>();
    for (const write of writes) {
        if (write.owner.kind !== 'account') continue;
        const sessionIds = [write.approvalSessionId, write.next.approvalSessionId]
            .filter((id): id is string => typeof id === 'string' && id.length > 0);
        if (sessionIds.length === 0) continue;
        let ownerSessionIds = approvalSessionIdsByOwner.get(write.owner.accountId);
        if (!ownerSessionIds) {
            ownerSessionIds = new Set();
            approvalSessionIdsByOwner.set(write.owner.accountId, ownerSessionIds);
        }
        for (const sessionId of sessionIds) ownerSessionIds.add(sessionId);
    }
    for (const [ownerAccountId, sessionIds] of approvalSessionIdsByOwner) {
        await markApprovalSessionsChangedInTx(tx, ownerAccountId, [...sessionIds]);
    }
    if (legacy.size === 0) return;
    afterAccountChangePublication(tx, async projectedTx => {
        // The wire response carries no cursors. Legacy socket events use the
        // actual durable cursor of each recipient and Artifact.
        for (const ids of portableQueryChunks({ values: [...legacy.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
            const rows = await projectedTx.accountChange.findMany({
                where: { kind: 'artifact', entityId: { in: [...ids] } },
                select: { accountId: true, entityId: true, cursor: true },
            });
            for (const { accountId, entityId, cursor } of rows) {
                const recipient = legacy.get(entityId)?.publications.get(accountId);
                if (recipient) afterTx(projectedTx, () => eventRouter.emitUpdate({
                    userId: accountId,
                    payload: buildUpdateArtifactUpdate(entityId, cursor, randomKeyNaked(12), undefined, undefined, recipient),
                    recipientFilter: { type: 'user-scoped-only' },
                }));
            }
        }
    });
}

function artifactKindChangeHint(previous: string | null, next: string | null) {
    // A changed type leaves one inventory and enters another.
    return previous === next ? undefined : { artifactKinds: readArtifactKindsV1([previous, next]) };
}

export function updateArtifactTx(tx: Tx, params: ArtifactUpdateParams,
    expectedLinkedRevision?: ArtifactUpdateParams['expectedRevision'],
): Promise<UpdateArtifactResult> {
    return updateArtifactInTx(tx, params, undefined, expectedLinkedRevision);
}

async function updateArtifactInTx(tx: Tx, params: ArtifactUpdateParams, batch?: ArtifactHintBatchCapture,
    expectedLinkedRevision?: ArtifactUpdateParams['expectedRevision'],
): Promise<UpdateArtifactResult> {
    const teamReceipt = params.teamHostedDeploymentReceipt;
    if (teamReceipt && (batch || !params.hostedDeploymentContent || !params.body || params.header
        || params.artifactId !== teamHostedDeploymentArtifactId(teamReceipt)
        || params.kind !== DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1 || params.provenance
        || params.provenanceDataEncryptionKey || params.approvalState || params.approvalSessionId)) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    const hasQueryHints = params.kind !== undefined || params.approvalState !== undefined || params.approvalSessionId !== undefined;
    const kindOnly = hasQueryHints && !params.header && !params.body;
    const contentless = kindOnly || params.reviewWorkflowLink !== undefined;
    const hasHeaderBasis = params.header !== undefined || params.expectedHeaderVersion !== undefined || params.expectedRevision !== undefined;
    const hasHintBasis = hasHeaderBasis || expectedLinkedRevision !== undefined;
    if (kindOnly && !hasHintBasis) {
        return { ok: false, error: "invalid-params" };
    }
    const publication: ArtifactMutationAdmission | null = batch ? { publicationGrants: [] } : await admitArtifactMutationInTx(tx, {
        actorAccountId: params.actorUserId, artifactId: params.artifactId,
    }, params.mutationGuard, { additionalAccountIds: params.additionalPublicationAccountIds, admittingKindWrite: hasQueryHints || !!params.header });
    if (!publication) return { ok: false, error: 'artifact_access_forbidden' };
    const access: ArtifactAccess | null | undefined = teamReceipt ? {
        owner: { kind: 'team', teamId: teamReceipt.teamId }, ownerAccountId: null,
        level: 'edit', encryptionMode: 'plain', canManageGrants: false, canDelete: false,
    } : batch ? batch.access.get(params.artifactId) : await resolveArtifactAccessInTx(tx, {
        actorAccountId: params.actorUserId,
        artifactId: params.artifactId,
        authentication: params.authentication,
    });
    if (!access) return { ok: false, error: 'not-found' };
    const { owner, ownerAccountId } = access;
    if (!hasResourceAccessLevelV1(access.level, 'edit')) return { ok: false, error: ARTIFACT_VIEW_ONLY_V1 };
    const isEditor = ownerAccountId !== params.actorUserId;
    const account = batch || owner.kind !== 'account' ? null : await tx.account.findUnique({
        where: { id: owner.accountId }, select: artifactUpdateEncryptionSelect,
    });
    const stored = batch ? null : await tx.artifact.findFirst({
        where: { id: params.artifactId, ...artifactOwnerScope(owner), ...artifactVisibleWhere,
            ...(teamReceipt ? teamHostedDeploymentReceiptWhere(teamReceipt) : {}) },
        select: { ...artifactUpdateRevisionSelect(!contentless), accountId: true, createdAt: true,
            keyEnvelopes: artifactRecipientEnvelopesSelect(params.actorUserId) },
    });
    const current = batch ? batch.revisions.get(params.artifactId) : stored;
    if (!current) return { ok: false, error: 'not-found' };
    if (!teamReceipt && isReservedTeamHostedDeploymentArtifactId(current.id) && current.kind === DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    // A Version Save accepts this exact head. Different wording is a new draft and a new Save.
    if (current.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1) return { ok: false, error: 'artifact_access_forbidden' };
    if (isEditor && current.kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1 && !await mayManageDeploymentTargetLinkGrantsAsActorInTx(tx, {
        actorAccountId: params.actorUserId, artifactId: params.artifactId, authentication: params.authentication })) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }

    let mode = access.encryptionMode;
    if (owner.kind === 'account') {
        const currentness = batch ? batch.currentness.get(owner.accountId)
            : account ? deriveAccountEncryptionCurrentnessFromRow(account) : null;
        if (currentness?.status !== 'ready') return { ok: false, error: 'invalid-params' };
        mode = params.hostedDeploymentContent ? 'plain' : currentness.currentness.encryptionMode;
    }
    if (mode === null) return { ok: false, error: 'artifact_content_unavailable' };

    let admittedHeader: ArtifactHeaderForCaller | undefined;
    let admittedBody: Uint8Array | undefined;
    if (isEditor && (owner.kind === 'account' || mode === 'e2ee')) {
        const error = owner.kind === 'team' ? 'artifact_content_unavailable' : 'not-found';
        const headers = batch?.editorHeaders ?? await readAdmittedArtifactEditorHeadersInTx(tx, params.actorUserId,
            stored ? [stored] : [], new Map([[current.id, access]]));
        admittedHeader = headers.get(current.id);
        if (!admittedHeader) return { ok: false, error };
        if (!contentless) {
            admittedBody = openArtifactStoredContentBytes({ owner, artifactId: current.id,
                mode, dataEncryptionKey: current.dataEncryptionKey, content: current.body, field: 'body' }) ?? undefined;
            if (!admittedBody) return { ok: false, error };
        }
    }
    if (params.hostedDeploymentContent && (mode !== 'plain'
        || (owner.kind === 'account' ? access.level !== 'owner' : !teamReceipt && !access.canManageGrants)
        || !isHostedDeploymentArtifactStoredKind(current.kind)
        || !isPlainArtifactDataKeyBytes(current.dataEncryptionKey))) {
        return { ok: false, error: 'invalid-params' };
    }
    if (params.memoryDecisionSource !== undefined && !params.body) return { ok: false, error: 'invalid-params' };
    const decisionFailure = await admitArtifactMemoryDecisionInTx(tx, { ...params, actorAccountId: params.actorUserId,
        destinationAdapter: artifactContextStorageAdapter });
    if (decisionFailure) return { ok: false, error: decisionFailure };
    if (!admitsProvenanceWrite(params)) return { ok: false, error: "invalid-params" };

    const openedCurrent = admittedHeader ? { header: admittedHeader.header, body: admittedBody } : openArtifactWriteRevision({
        owner,
        artifactId: current.id,
        mode,
        dataEncryptionKey: current.dataEncryptionKey,
        header: current.header,
        ...(contentless ? {} : { body: current.body }),
    });
    if (!openedCurrent) {
        return { ok: false, error: "internal" };
    }

    const currentKind = decodeArtifactKindV1(current.kind).kindHint;
    if (currentKind === DESIGN_PREVIEW_ARTIFACT_KIND_V1 && (access.level !== 'owner' || params.restoredBlobId !== undefined)) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    const isExactReplay = Boolean(params.updateOperationKey && current.lastUpdateOperation === params.updateOperationKey);
    const currentKeyTag = owner.kind === 'account' && params.body && !hasHeaderBasis
        ? readEncryptedDataKeyEnvelopeV1Tag(current.dataEncryptionKey) : undefined;
    // A PQ Account head requires the revision that identifies the key used to seal the write.
    const missingHeaderBasis = currentKeyTag === ENCRYPTED_DATA_KEY_OTHER_TAG || currentKeyTag === ENCRYPTED_DATA_KEY_SELF_TAG;
    const headerMismatch = (params.header && current.headerVersion !== params.header.expectedVersion)
        || (params.expectedHeaderVersion !== undefined && current.headerVersion !== params.expectedHeaderVersion)
        || (params.expectedRevision && current.headerVersion !== params.expectedRevision.headerVersion);
    const bodyMismatch = (params.body && current.bodyVersion !== params.body.expectedVersion)
        || (params.expectedRevision && current.bodyVersion !== params.expectedRevision.bodyVersion);
    // A linked record needs its admitted Artifact reference to remain exact during the write.
    const linkedRevisionMismatch = expectedLinkedRevision !== undefined
        && (current.headerVersion !== expectedLinkedRevision.headerVersion || current.bodyVersion !== expectedLinkedRevision.bodyVersion);
    if (missingHeaderBasis || linkedRevisionMismatch || (!isExactReplay && (headerMismatch || bodyMismatch))) {
        return {
            ok: false,
            error: "version-mismatch",
            current: {
                headerVersion: current.headerVersion,
                header: openedCurrent.header,
                bodyVersion: current.bodyVersion,
                ...(openedCurrent.body === undefined ? {} : { body: openedCurrent.body }),
            },
        };
    }

    // A hint without replacement header bytes must describe this exact header revision.
    if (hasQueryHints && !hasHintBasis) return { ok: false, error: 'invalid-params' };
    if (!artifactUpdateMatchesStoredMode({
        dataEncryptionKey: current.dataEncryptionKey,
        ...(params.header ? { header: params.header.bytes } : {}),
        ...(params.body ? { body: params.body.bytes } : {}),
    })) {
        return { ok: false, error: "invalid-params" };
    }
    if (isExactReplay) {
        return { ok: true, didWrite: false, legacySocketPublication: false, recipientUpdates: [],
            ...(params.header ? { header: { bytes: openedCurrent.header, version: current.headerVersion } } : {}),
            ...(params.body ? { body: { bytes: openedCurrent.body!, version: current.bodyVersion } } : {}),
        };
    }

    const nextKind = params.header
        ? artifactWriteKind(params.header.bytes, isPlainArtifactDataKeyBytes(current.dataEncryptionKey), publication.requiredStoredKind ?? params.kind, params)
        : hasQueryHints ? artifactWriteKind(openedCurrent.header, isPlainArtifactDataKeyBytes(current.dataEncryptionKey), params.kind ?? current.kind ?? undefined, {
            approvalState: params.approvalState === undefined ? current.approvalState : params.approvalState,
            approvalSessionId: params.approvalSessionId === undefined ? current.approvalSessionId : params.approvalSessionId,
        }) : undefined;
    if (nextKind === null || nextKind && publication.requiredStoredKind !== undefined && nextKind.kind !== publication.requiredStoredKind) {
        return { ok: false, error: 'invalid-params' };
    }
    if (nextKind && nextKind.kind !== current.kind &&
        (isDesignArtifactKindV1(currentKind) ||
            isDesignArtifactKindV1(decodeArtifactKindV1(nextKind.kind).kindHint) || nextKind.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1 ||
            (currentKind !== null && isDeploymentArtifactKindV1(currentKind)))) {
        return { ok: false, error: 'invalid-params' };
    }
    const inheritanceChanged = nextKind !== undefined && current.sharedFolderId !== null
        && artifactKindAllowsFolderInheritance(current.kind) !== artifactKindAllowsFolderInheritance(nextKind.kind);
    if (inheritanceChanged && artifactKindAllowsFolderInheritance(nextKind.kind)) {
        if (owner.kind !== 'account' || !access.canManageGrants || !await mayRestoreArtifactFolderInheritanceInTx(tx, {
            actorAccountId: params.actorUserId, artifactId: current.id, ownerAccountId: owner.accountId,
            authentication: params.authentication, folderId: current.sharedFolderId!, kind: nextKind.kind,
        })) return { ok: false, error: 'artifact_access_forbidden' };
        if (params.mutationGuard && !await isArtifactAudienceContainedInTx(tx, { actorAccountId: params.actorUserId,
            artifactId: current.id, prospectiveKind: nextKind.kind,
            principals: publication.publicationGrants.map(grant => grant.principal),
            additionalAccountIds: publication.sourceReaders?.map(reader => reader.accountId),
        })) return { ok: false, error: 'artifact_access_forbidden' };
    }
    if (!await admitSessionApprovalConsentWriteInTx(tx, { actorAccountId: params.actorUserId, ownerAccountId,
        writerAuthTokenKind: params.writerAuthTokenKind, current, next: nextKind ?? current })) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    if (params.reviewMetadata && (!params.header || !params.body || decodeArtifactKindV1(nextKind?.kind ?? current.kind).kindHint !== REVIEW_ARTIFACT_KIND_V1)) return { ok: false, error: 'invalid-params' };
    const legacySocketPublication = owner.kind === 'account' && getArtifactContentDeliveryPolicyV1(
        decodeArtifactKindV1(nextKind?.kind ?? current.kind).kindHint).legacySocketPublication;
    if (params.transcriptVisualPublication) {
        if (!params.header || !params.body
            || nextKind?.approvalState !== 'executed'
            || nextKind.approvalSessionId !== params.transcriptVisualPublication.sessionId) return { ok: false, error: 'invalid-params' };
        if (isPlainArtifactDataKeyBytes(current.dataEncryptionKey)) {
            const header: unknown = decodePlainArtifactStoredContent(privacyKit.encodeBase64(new Uint8Array(params.header.bytes)));
            const content: unknown = decodePlainArtifactStoredContent(privacyKit.encodeBase64(new Uint8Array(params.body.bytes)));
            const publication = header && typeof header === 'object' && !Array.isArray(header)
                && content && typeof content === 'object' && 'body' in content && typeof content.body === 'string'
                ? readApprovalTranscriptVisualPublicationV1({ artifactId: params.artifactId,
                    approval: approvalArtifactBodyMatchesHeaderV1(header as Readonly<Record<string, unknown>>, content.body) }) : null;
            if (!isDeepStrictEqual(publication, params.transcriptVisualPublication)) return { ok: false, error: 'invalid-params' };
        }
    }
    if (!params.header && !params.body && nextKind?.kind === current.kind
        && nextKind?.approvalState === current.approvalState && nextKind?.approvalSessionId === current.approvalSessionId) {
        return { ok: true, didWrite: false, legacySocketPublication, recipientUpdates: [] };
    }

    // Opaque older-client body writes cannot prove whether the file is retained
    // or intentionally replaced. Binary-aware writers declare the replacement.
    if (params.body && current.currentBlobId && params.blob === undefined && params.restoredBlobId === undefined) {
        return { ok: false, error: "artifact_binary_content_requires_explicit_update" };
    }
    const mayWriteManagers = canWriteArtifactRevisionProvenanceV1({ owner, canManageGrants: access.canManageGrants });
    // A promoted editor can write the reader facts before a manager prepares their details key.
    const hasCurrentManagerKey = mode === 'plain' || (owner.kind === 'account' && access.level === 'owner')
        || Boolean(admittedHeader?.provenanceDataEncryptionKey);
    const writeManagers = mayWriteManagers && (hasCurrentManagerKey || current.provenanceDataEncryptionKey === null);
    const submittedManagerKey = writeManagers ? params.provenanceDataEncryptionKey : undefined;
    const provenanceDataEncryptionKey = submittedManagerKey ?? current.provenanceDataEncryptionKey;
    if (submittedManagerKey && (!params.provenance || (current.provenanceDataEncryptionKey
        && !artifactBytesEqual(submittedManagerKey, current.provenanceDataEncryptionKey)))) {
        return { ok: false, error: 'invalid-params' };
    }
    const initializesProtectedProvenance = mode === 'e2ee' && !current.provenanceDataEncryptionKey && submittedManagerKey !== undefined;
    if (initializesProtectedProvenance) {
        const firstRecipient = owner.kind === 'team' && admittedHeader ? params.actorUserId : ownerAccountId;
        if (!firstRecipient || !await admitArtifactOwnerRecipientInTx(tx, {
            ownerAccountId: firstRecipient,
            expectedOwnerContentPublicKeyFingerprint: params.expectedOwnerContentPublicKeyFingerprint,
            provenanceDataEncryptionKey: submittedManagerKey,
        })) return { ok: false, error: 'invalid-params' };
    }
    const detailVersion = params.body ? params.body.expectedVersion + 1 : current.bodyVersion;
    const preparedDetails = params.provenance || params.body ? prepareArtifactRevisionDetailsWrite({
        owner, mode, artifactId: current.id, bodyVersion: detailVersion, dataEncryptionKey: current.dataEncryptionKey,
        actorAccountId: params.actorUserId, sameVersion: params.body === undefined, mayWriteManagers: writeManagers,
        submitted: params.provenance, stored: current.provenance,
    }) : { ok: true as const, provenance: null };
    if (!preparedDetails.ok) return preparedDetails;
    const provenance = preparedDetails.provenance;
    if (!artifactProvenanceMatchesAccountMode({ mode, artifactId: current.id, bodyVersion: detailVersion,
        provenance, provenanceDataEncryptionKey,
        accountRecipientAdmitted: initializesProtectedProvenance || current.provenanceDataEncryptionKey !== null,
    })) return { ok: false, error: 'invalid-params' };

    if (params.reviewWorkflowLink) {
        if (currentKind !== REVIEW_ARTIFACT_KIND_V1 || (publication.requiredStoredKind !== undefined
            && publication.requiredStoredKind !== current.kind)) return { ok: false, error: 'invalid-params' };
        const { runId, roundOrdinal, composedWorkflowRunId } = params.reviewWorkflowLink;
        if (!await linkReviewWorkflowRunInTx(tx, { reviewId: current.id, roundOrdinal, runId, composedWorkflowRunId, actorAccountId: params.actorUserId })) {
            return { ok: true, didWrite: false, legacySocketPublication: false, recipientUpdates: [] };
        }
    }

    const updateData: {
        lastUpdateOperation: string | null;
        updatedAt: Date;
        seq: number;
        header?: Uint8Array<ArrayBuffer>;
        headerVersion?: number;
        body?: Uint8Array<ArrayBuffer>;
        bodyVersion?: number;
        bodyWrittenBy?: string;
        currentBlobId?: string | null;
        provenance?: Uint8Array<ArrayBuffer> | null;
        provenanceDataEncryptionKey?: Uint8Array<ArrayBuffer>;
        kind?: string | null;
        approvalState?: string | null;
        approvalSessionId?: string | null;
        writtenByOthers?: true;
    } = {
        lastUpdateOperation: params.reviewWorkflowLink ? current.lastUpdateOperation : params.updateOperationKey ?? null,
        // Prisma's @updatedAt must be set explicitly for an index-only label.
        updatedAt: kindOnly ? current.updatedAt : new Date(),
        seq: kindOnly ? current.seq : current.seq + 1,
        ...(nextKind !== undefined ? nextKind : {}),
    };

    let headerUpdate: { bytes: Uint8Array; version: number } | undefined;
    let bodyUpdate: { bytes: Uint8Array; version: number } | undefined;

    if (params.header) {
        const header = mode === 'plain' ? stripPlainArtifactHeaderLocation(params.header.bytes) : params.header.bytes;
        const storedHeader = mode === 'plain'
            ? storePlainArtifactDbBytes({
                owner,
                artifactId: current.id,
                field: "header",
                content: header,
            })
            : header;
        if (!storedHeader) return { ok: false, error: "internal" };
        updateData.header = Buffer.from(storedHeader);
        updateData.headerVersion = params.header.expectedVersion + 1;
        headerUpdate = { bytes: header, version: params.header.expectedVersion + 1 };
    }
    if (params.body || params.provenance) {
        const storedProvenance = provenance == null ? null : mode === "plain"
            ? storePlainArtifactDbBytes({ owner, artifactId: current.id, field: "provenance", content: provenance })
            : provenance;
        if (provenance && !storedProvenance) return { ok: false, error: "invalid-params" };
        updateData.provenance = storedProvenance ? Buffer.from(storedProvenance) : null;
    }
    if (submittedManagerKey) updateData.provenanceDataEncryptionKey = Buffer.from(submittedManagerKey);
    if (params.body) {
        if (params.restoredBlobId === undefined && !await admitArtifactBlobWriteInTx(tx, {
            artifactId: current.id, mode, body: params.body.bytes,
            blob: params.blob ?? undefined, prepared: params.preparedBlob, currentBlobId: current.currentBlobId,
        })) return { ok: false, error: 'invalid-params' };
        if (params.restoredBlobId && !await tx.artifactBlob.findFirst({ where: { id: params.restoredBlobId,
            artifactId: current.id, encryptionMode: mode } })) return { ok: false, error: 'invalid-params' };
        const storedBody = isPlainArtifactDataKeyBytes(current.dataEncryptionKey)
            ? storePlainArtifactDbBytes({
                owner,
                artifactId: current.id,
                field: "body",
                content: params.body.bytes,
            })
            : params.body.bytes;
        if (!storedBody) return { ok: false, error: "internal" };
        updateData.body = Buffer.from(storedBody);
        updateData.bodyVersion = params.body.expectedVersion + 1;
        updateData.bodyWrittenBy = params.actorUserId;
        updateData.currentBlobId = params.restoredBlobId ?? params.blob?.blobId ?? null;
        bodyUpdate = { bytes: params.body.bytes, version: params.body.expectedVersion + 1 };
    }

    // A kind-only write can change billing without changing any stored content bytes.
    // The approval state this write stores decides retention (a settled approval keeps no earlier version).
    // Only the owner's own write may shorten the owner's history; another person's write never does.
    // Someone besides the owner changing the content marks it for good: a later grant change must not
    // turn their HTML into the owner's own (hosted HTML audience, S5 F1).
    if (ownerAccountId && params.actorUserId !== ownerAccountId && (updateData.header || updateData.body)) updateData.writtenByOthers = true;
    const nextApprovalState = params.actorUserId !== ownerAccountId ? null
        : nextKind ? nextKind.approvalState : current.approvalState;
    const pinnedBodyVersions = params.body ? await readProjectPinnedArtifactBodyVersionsInTx(tx, current.id, currentKind) : [];
    // The budget and the clearing of earlier versions follow the same Home setting.
    const env = batch?.env ?? await readHomeEffectiveEnv({ tx });
    // Linking the Workflow preserves stored content, history and billing.
    const projection = params.reviewWorkflowLink ? undefined : await projectArtifactStorageWriteInTx(tx, { owner, artifactId: current.id,
        currentKind: current.kind, nextKind: nextKind === undefined ? current.kind : nextKind.kind, approvalState: nextApprovalState,
        ...(kindOnly ? { kindOnly: true } : {
            nextHeaderBytes: (updateData.header ?? current.header).byteLength,
            nextBodyBytes: (updateData.body ?? current.body).byteLength,
            currentHeaderBytes: current.header.byteLength, currentBodyBytes: current.body.byteLength, pinnedBodyVersions,
            displacedRevision: params.body ? { bodyVersion: current.bodyVersion, savedAtMs: current.updatedAt.getTime() } : undefined,
            currentProvenanceBytes: current.provenance?.byteLength ?? 0,
            nextProvenanceBytes: (updateData.provenance === undefined ? current.provenance : updateData.provenance)?.byteLength ?? 0,
            currentCoverBodyVersion: !params.body
                && decodeArtifactKindV1(nextKind === undefined ? current.kind : nextKind.kind).kindHint === DESIGN_WORK_ARTIFACT_KIND_V1
                ? current.bodyVersion : undefined,
            currentBlobId: current.currentBlobId, nextBlobId: params.body ? updateData.currentBlobId : current.currentBlobId,
            candidateBlobBytes: params.preparedBlob?.candidate ? Number(params.preparedBlob.row.storedSizeBytes) : 0 }) }, env);
    if (projection?.quota) return { ok: false, ...projection.quota };

    const previousFolderAudience = inheritanceChanged ? await resolveArtifactAudienceInTx(tx, params.artifactId) : undefined;

    const admittedHint = batch && nextKind ? {
        artifactId: current.id, owner, headerVersion: current.headerVersion, currentKind: current.kind, next: nextKind,
        approvalSessionId: current.approvalSessionId, legacySocketPublication,
    } : undefined;
    // A relabelled Artifact is no longer a profile, so nothing could ever update the keys bound to it.
    const leavingProfileKind = currentKind === APPROVAL_PROFILE_ARTIFACT_KIND_V1 && nextKind !== undefined
        && decodeArtifactKindV1(nextKind.kind).kindHint !== currentKind;
    if (batch && admittedHint && !batch.writeOneAtATime) {
        if (ownerAccountId !== null && leavingProfileKind) {
            await withdrawBoundApiTokenGrantsInTx(tx, { accountId: ownerAccountId, profileId: current.id, cause: 'deleted', now: new Date() });
        }
        batch.admitted.push(admittedHint);
        return { ok: true, didWrite: true, legacySocketPublication, recipientUpdates: [] };
    }

    const expectedRevision = params.expectedRevision ?? expectedLinkedRevision;
    const { count } = await tx.artifact.updateMany({
        where: {
            id: params.artifactId,
            ...artifactOwnerScope(owner),
            ...(params.header && { headerVersion: params.header.expectedVersion }),
            ...(params.expectedHeaderVersion !== undefined ? { headerVersion: params.expectedHeaderVersion } : {}),
            ...(params.body && { bodyVersion: params.body.expectedVersion }),
            ...(expectedRevision && { headerVersion: expectedRevision.headerVersion, bodyVersion: expectedRevision.bodyVersion }),
            ...(params.provenanceDataEncryptionKey && { provenanceDataEncryptionKey: current.provenanceDataEncryptionKey }),
            ...artifactVisibleWhere,
        },
        data: updateData,
    });

    if (count === 0) {
        if (batch) throw new TransactionReplayRequiredError('artifact-hint-revision-changed');
        // A projected link already wrote its relation in this transaction.
        if (params.reviewWorkflowLink) throw new TransactionReplayRequiredError('artifact-review-link-revision-changed');
        const fresh = await tx.artifact.findFirst({
            where: {
                id: params.artifactId,
                ...artifactOwnerScope(owner),
                ...artifactOrdinaryWhere,
            },
            select: {
                id: true,
                header: true,
                headerVersion: true,
                body: !kindOnly,
                bodyVersion: true,
                dataEncryptionKey: true,
            },
        });
        if (!fresh) {
            return { ok: false, error: "not-found" };
        }

        const openedFresh = openArtifactWriteRevision({
            owner,
            artifactId: fresh.id,
            mode,
            dataEncryptionKey: fresh.dataEncryptionKey,
            header: fresh.header,
            ...(kindOnly ? {} : { body: fresh.body }),
        });
        if (!openedFresh) {
            return { ok: false, error: "internal" };
        }
        return {
            ok: false,
            error: "version-mismatch",
            current: {
                headerVersion: fresh.headerVersion,
                header: openedFresh.header,
                bodyVersion: fresh.bodyVersion,
                ...(openedFresh.body === undefined ? {} : { body: openedFresh.body }),
            },
        };
    }

    if (initializesProtectedProvenance && owner.kind === 'team') {
        // A Team has no Account owner. The first wrap also belongs to this admitted recipient.
        await tx.artifactKeyEnvelope.update({
            where: { artifactId_recipientAccountId: { artifactId: current.id, recipientAccountId: params.actorUserId } },
            data: { encryptedProvenanceDataKey: Buffer.from(submittedManagerKey) },
        });
    }

    let approvalProfileConnectionsNeedUpdate: boolean | undefined;
    if (ownerAccountId !== null && leavingProfileKind) {
        await withdrawBoundApiTokenGrantsInTx(tx, { accountId: ownerAccountId, profileId: current.id, cause: 'deleted', now: new Date() });
    } else if (ownerAccountId !== null && currentKind === APPROVAL_PROFILE_ARTIFACT_KIND_V1) {
        // A signed-in owner can classify only the exact header and body write it compared.
        const rulesUnchanged = params.approvalProfileRulesChange === 'none' && access.level === 'owner'
            && params.authentication?.verifiedPresentAccountCredential && params.header && params.body;
        if (params.body && !rulesUnchanged) {
            approvalProfileConnectionsNeedUpdate = await withdrawBoundApiTokenGrantsInTx(tx, { accountId: ownerAccountId, profileId: current.id, now: new Date(),
                cause: { updating: readSavedProfileRules(mode, params.header?.bytes ?? openedCurrent.header, params.body.bytes, params.approvalProfileRulesChange) } });
        }
    }
    if (params.body) await invalidateHostedDataViewsForArtifactInTx(tx, current.id, params.body.expectedVersion, params.body.expectedVersion + 1);
    if (batch && admittedHint) {
        batch.admitted.push(admittedHint);
        return { ok: true, didWrite: true, legacySocketPublication, recipientUpdates: [] };
    }

    if (params.reviewMetadata) await writeReviewRoundState(tx, { reviewId: params.artifactId, metadata: params.reviewMetadata,
        actorAccountId: params.actorUserId, authentication: params.authentication });

    if (params.preparedBlob?.candidate) {
        await tx.artifactBlob.create({ data: params.preparedBlob.row });
        await completeArtifactBlobCandidateCustodyInTx(tx, params.preparedBlob);
    }
    if (params.body) await retainArtifactBodyRevisionInTx(tx, {
        approvalState: nextApprovalState, pinnedBodyVersions, revisionEvictions: projection?.revisionEvictions,
        artifactId: current.id, bodyVersion: current.bodyVersion, body: current.body, blobId: current.currentBlobId,
        provenance: current.provenance, bodyWrittenBy: current.bodyWrittenBy,
        // History dates the displaced version by its own last save, not by the write replacing it.
        createdAt: current.updatedAt,
    }, env);

    const previousActionAudience = publication.publicationGrants.length > 0
        ? await resolveArtifactAudienceInTx(tx, params.artifactId) : undefined;
    await applyArtifactPublicationGrantsInTx(tx, { artifactId: params.artifactId,
        actorAccountId: params.actorUserId, publicationGrants: publication.publicationGrants });
    // Labelling an unclassified row changes no header, body or recency, and every kind-selected
    // reader already reaches unclassified rows through its partial-coverage walk, so no reader's
    // result changes: there is nothing to publish to the Artifact's audience. Only the approval
    // hint's own Session facts move.
    if (kindOnly && !inheritanceChanged && !decodeArtifactKindV1(current.kind).classified) {
        if (ownerAccountId) await markApprovalSessionsChangedInTx(tx, ownerAccountId, [current.approvalSessionId, nextKind?.approvalSessionId ?? null]);
        return { ok: true, didWrite: true, legacySocketPublication, recipientUpdates: [] };
    }
    // After applying grants, the legacy socket audience and its envelopes can
    // come from the same current row without selecting its body.
    const recipientPublication = legacySocketPublication
        ? await readArtifactRecipientPublicationsInTx(tx, { artifactId: params.artifactId })
        : undefined;
    const recipients = recipientPublication?.accountIds ?? await resolveArtifactAudienceInTx(tx, params.artifactId);
    // A header-only owner edit keeps the sealed Link body and its live references together.
    if (mode === 'e2ee' && access.level === 'owner' && current.kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_STORED_KIND_V1
        && params.expectedRevision && headerUpdate && !bodyUpdate && (nextKind === undefined || nextKind.kind === current.kind)
        && await moveDeploymentContentHeadInTx(tx, current, params.expectedRevision,
            { headerVersion: headerUpdate.version, bodyVersion: current.bodyVersion })) {
        await publishDeploymentContentHeadChangesInTx(tx, new Set(recipients));
    }
    const changeRecipients = previousFolderAudience ? [...new Set([...recipients, ...previousFolderAudience])] : recipients;
    if (previousFolderAudience?.some(accountId => !recipients.includes(accountId))) {
        afterTx(tx, () => notifyHumanPresenceAccessChanged({ artifactId: params.artifactId }));
    }
    const kindChangeHint = artifactKindChangeHint(current.kind, nextKind === undefined ? current.kind : nextKind.kind);
    // Only a same-kind content write certifies which revision an addressed reader may already hold.
    const hint = currentKind !== null && kindChangeHint === undefined && (headerUpdate || bodyUpdate) && !previousActionAudience
        ? { artifactContentRevision: { headerVersion: headerUpdate?.version ?? current.headerVersion,
            bodyVersion: bodyUpdate?.version ?? current.bodyVersion } }
        : kindChangeHint;
    const recipientCursors = await markAccountsChanged(tx, { accountIds: changeRecipients, kind: "artifact", entityId: params.artifactId,
        hint,
    });
    if (bodyUpdate || previousActionAudience || previousFolderAudience) await publishWorkflowActionIndexChangedInTx(tx, {
        workflowId: params.artifactId, recipients: recipientCursors, admittedAccountIds: recipients,
        workflowRevision: bodyUpdate?.version ?? current.bodyVersion,
        ...(bodyUpdate ? {} : { previousAccountIds: previousFolderAudience ?? previousActionAudience }),
    });
    if (ownerAccountId) await markApprovalSessionsChangedInTx(tx, ownerAccountId, [current.approvalSessionId,
        nextKind === undefined ? current.approvalSessionId : nextKind.approvalSessionId]);
    // Preserve the incumbent private-approval wake, then let the same-row transcript
    // change retain its typed row hint in the existing coalesced Session changefeed.
    // An admitted Artifact editor may persist the outcome, but cannot publish
    // its owner's Session visual association through that document edit grant.
    if (params.transcriptVisualPublication && ownerAccountId === params.actorUserId) await settleSessionTranscriptApprovalVisualPublicationInTx(tx, {
        accountId: ownerAccountId, artifactId: params.artifactId, publication: params.transcriptVisualPublication,
    });
    const publications = recipientPublication?.publications;
    if (publications && ownerAccountId && !publications.has(ownerAccountId)) throw new Error("Artifact owner cannot read its committed update");
    const recipientUpdates = publications ? recipientCursors.flatMap(cursor => {
        const publication = publications.get(cursor.accountId);
        return publication ? [{ accountId: cursor.accountId, cursor, ...publication }] : [];
    }) : [];
    const cursor = recipientCursors.find((recipient) => recipient.accountId === params.actorUserId);
    if (cursor === undefined && !teamReceipt) throw new Error("Artifact writer is missing from its authorized audience");
    if (ownerAccountId && !recipientCursors.some(recipient => recipient.accountId === ownerAccountId)) {
        throw new Error("Artifact owner is missing from its authorized audience");
    }
    return { ok: true, didWrite: true, legacySocketPublication, cursor, recipientUpdates,
        persisted: { seq: updateData.seq, updatedAt: updateData.updatedAt.getTime() },
        ...(approvalProfileConnectionsNeedUpdate === undefined ? {} : { approvalProfileConnectionsNeedUpdate }),
        ...(headerUpdate ? { header: headerUpdate } : {}), ...(bodyUpdate ? { body: bodyUpdate } : {}) };
}

class ArtifactDeleteVersionConflictError extends Error {}

export type DeleteArtifactResult =
    | { ok: true; cursor: Cursor }
    | {
        ok: false;
        error:
            | "invalid-params"
            | "not-found"
            | "version-mismatch"
            | "artifact_access_forbidden";
      }
    | {
        ok: false;
        error: "internal";
        retired?: true;
        databaseError?: Readonly<{ code: NonNullable<ReturnType<typeof readDatabaseErrorCode>>; cause: unknown }>;
      };

export async function deleteArtifact(params: {
    actorUserId: string;
    artifactId: string;
    authentication?: SessionAccessAuthentication;
    writerAuthTokenKind?: unknown;
    expectedRevision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
    /** The calling lifecycle owner's condition, enforced atomically when the Artifact retires. */
    artifactWhereGuard?: Prisma.ArtifactWhereInput;
}): Promise<DeleteArtifactResult> {
    if (typeof params.actorUserId !== "string" || !params.actorUserId) {
        return { ok: false, error: "invalid-params" };
    }
    const result = await retireArtifact(params);
    if (!result.ok) return result;
    return result.cursor ? { ok: true, cursor: result.cursor } : { ok: false, error: "internal" };
}

export function reviewRetentionFinishedBefore(cutoff: Date) {
    return { finishedAt: { lt: cutoff } } satisfies Prisma.ReviewMetadataWhereInput;
}

/** Internal entry for the operator's scheduled Review retention rule. */
export async function deleteExpiredReviewArtifact(params: { artifactId: string; cutoff: Date }) {
    return retireArtifact({
        artifactId: params.artifactId,
        artifactWhereGuard: { reviewMetadata: reviewRetentionFinishedBefore(params.cutoff) },
    });
}

/** Publish an admitted Artifact retirement to the people and views that could see it. */
export async function publishArtifactRetirementInTx(tx: Tx, input: Readonly<{
    artifactId: string; bodyVersion: number; recipients: Awaited<ReturnType<typeof markAccountsChanged>>;
    workflowShareCreatorId?: string;
}>): Promise<void> {
    await tx.publicSessionShare.deleteMany({ where: {
        workflowSourceArtifactId: input.artifactId,
        ...(input.workflowShareCreatorId ? { createdByUserId: input.workflowShareCreatorId } : {}),
    } });
    afterTx(tx, () => notifyHumanPresenceAccessChanged({ artifactId: input.artifactId }));
    await publishWorkflowActionIndexChangedInTx(tx, { workflowId: input.artifactId,
        recipients: input.recipients, admittedAccountIds: [], workflowRevision: input.bodyVersion, removed: true });
}

type RetireArtifactParams = {
    actorUserId?: string;
    artifactId: string;
    authentication?: SessionAccessAuthentication;
    writerAuthTokenKind?: unknown;
    expectedRevision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
    artifactWhereGuard?: Prisma.ArtifactWhereInput;
};

async function retireArtifactInTx(tx: Tx, params: RetireArtifactParams) {
    const { actorUserId, artifactId } = params;
    await acquireArtifactPublicationLocksInTx(tx, artifactId, actorUserId ? [actorUserId] : []);
    const artifact = await tx.artifact.findFirst({
        where: {
            id: artifactId,
            ...artifactOrdinaryWhere,
            ...(params.artifactWhereGuard ? { AND: [params.artifactWhereGuard] } : {}),
        },
        select: {
            ...artifactAccessFactsSelect(actorUserId ?? []),
            dataEncryptionKey: true,
            deletedAt: true,
            kind: true,
            approvalSessionId: true,
            headerVersion: true,
            bodyVersion: true,
            blobs: { select: { id: true, storageKey: true }, orderBy: { id: 'asc' } },
        },
    });
    if (!artifact) {
        return { ok: false, error: "not-found" } as const;
    }
    let owner: ArtifactOwnerV1;
    if (actorUserId) {
        const [facts] = await withArtifactAccessFactsInTx(tx, [artifact], actorUserId, undefined, undefined, params.authentication);
        const access = facts && resolveArtifactAccessFromFacts(facts, actorUserId);
        if (!access || (access.owner.kind === 'account' && !access.canDelete)) {
            return { ok: false, error: 'not-found' } as const;
        }
        if (!access.canDelete || !mayRemoveSessionApprovalConsents(artifact.kind, params.writerAuthTokenKind)) {
            return { ok: false, error: 'artifact_access_forbidden' } as const;
        }
        owner = access.owner;
    } else {
        const retainedOwner = resolveArtifactOwnerFromFacts(artifact);
        if (!retainedOwner) return { ok: false, error: 'not-found' } as const;
        owner = retainedOwner;
    }
    if (owner.kind === 'account' && !artifact.deletedAt) {
        const account = await tx.account.findUnique({
            where: { id: owner.accountId },
            select: artifactUpdateEncryptionSelect,
        });
        const currentness = account ? deriveAccountEncryptionCurrentnessFromRow(account) : null;
        if (currentness?.status !== 'ready' || !artifactDataKeyMatchesAccountMode({
            mode: currentness.currentness.encryptionMode, dataEncryptionKey: artifact.dataEncryptionKey,
        })) return { ok: false, error: 'internal' } as const;
    }

    if (params.expectedRevision && (artifact.headerVersion !== params.expectedRevision.headerVersion
        || artifact.bodyVersion !== params.expectedRevision.bodyVersion)) {
        return { ok: false as const, error: 'version-mismatch' as const };
    }
    const audience = artifact.deletedAt
        ? (actorUserId ? [actorUserId] : [])
        : await resolveArtifactAudienceInTx(tx, artifactId);
    // Write changes while the FK target still exists; deletion nulls the
    // projection link, retaining the entity id for a removal refresh.
    const recipientCursors = await markAccountsChanged(tx, { accountIds: audience, kind: "artifact", entityId: artifactId });
    const cursor = actorUserId ? recipientCursors.find(recipient => recipient.accountId === actorUserId) : undefined;
    if (actorUserId && !cursor) throw new Error("Artifact owner is missing from its authorized audience");
    const deletedAt = artifact.deletedAt ?? new Date();
    if (!artifact.deletedAt) {
        const retired = await tx.artifact.updateMany({ where: {
            id: artifactId, ...artifactOwnerScope(owner), deletedAt: null, ...artifactOrdinaryWhere,
            headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion,
            ...(params.artifactWhereGuard ? { AND: [params.artifactWhereGuard] } : {}),
        }, data: { deletedAt } });
        if (retired.count !== 1) throw new ArtifactDeleteVersionConflictError();
        await tx.artifactRevisionAcceptance.deleteMany({ where: { artifactId } });
        await tx.artifactDesignBuild.deleteMany({ where: { artifactId } });
        if (owner.kind === 'account') {
            if (decodeArtifactKindV1(artifact.kind).kindHint === APPROVAL_PROFILE_ARTIFACT_KIND_V1) {
                await withdrawBoundApiTokenGrantsInTx(tx, { accountId: owner.accountId, profileId: artifactId, cause: 'deleted', now: deletedAt });
            }
            await removeHostedDataViewsForArtifactInTx(tx, { viewArtifactId: artifactId, accountId: owner.accountId,
                retireAutomations: true });
        }
        await publishArtifactRetirementInTx(tx, { artifactId, bodyVersion: artifact.bodyVersion,
            recipients: recipientCursors, workflowShareCreatorId: actorUserId });
        if (owner.kind === 'account') await markApprovalSessionsChangedInTx(tx, owner.accountId, [artifact.approvalSessionId]);
    }
    return { ok: true as const, cursor, deletedAt, artifact, owner };
}

/** Consume an unused Environment candidate by its admitted writer and exact revision. */
export async function retirePreparedDeploymentEnvironmentArtifactInTx(tx: Tx, input: Readonly<{
    actorUserId: string;
    teamId: string;
    artifactId: string;
    expectedRevision: NonNullable<RetireArtifactParams['expectedRevision']>;
    authentication: SessionAccessAuthentication;
}>) {
    const { teamId, ...params } = input;
    const retired = await retireArtifactInTx(tx, { ...params, artifactWhereGuard: {
        kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
        deletedAt: null, bodyWrittenBy: params.actorUserId, blobs: { none: {} },
        sharedFolderId: null, publicShare: null, signedInLink: null,
        deploymentEnvironments: { none: {} }, deploymentTargetLinks: { none: {} },
        deployments: { none: {} }, deploymentVersionContents: { none: {} },
        deploymentDomains: { none: {} }, projectDeploymentDefaults: { none: {} },
        OR: [
            { accountId: null, ownerTeamId: teamId, teamEncryptionMode: 'plain', grants: { none: {} } },
            { accountId: params.actorUserId, ownerTeamId: null, grants: { every: { principalKind: 'team', teamId } } },
        ],
    } });
    if (!retired.ok) return retired;
    await tx.artifact.delete({ where: { id: params.artifactId, deletedAt: retired.deletedAt } });
    return { ok: true as const };
}

/** Retire a private, blobless Account notice by its exact id as part of another write. */
export async function retireAccountNoticeInTx(tx: Tx, accountId: string, artifactId: string, noticeKind: string): Promise<void> {
    const artifactWhereGuard = {
        accountId, kind: noticeKind, blobs: { none: {} },
    };
    const retired = await retireArtifactInTx(tx, { artifactId, artifactWhereGuard });
    if (!retired.ok) {
        if (retired.error === 'not-found') return;
        throw new Error(`Could not retire Account notice: ${retired.error}`);
    }
    await tx.artifact.delete({ where: { id: artifactId, deletedAt: retired.deletedAt } });
}

async function removeArtifactPublicCopy(accountId: string, sourceArtifactId: string): Promise<void> {
    try {
        // The identity survives revocation and changes to the source kind.
        const { artifactId } = deriveArtifactPublicPageIdentityV1(accountId, sourceArtifactId);
        const artifactWhereGuard = { accountId, kind: deriveArtifactStoredKindV1({ kind: PUBLIC_PAGE_ARTIFACT_KIND_V1 }) };
        const copy = await db.artifact.findUnique({ where: { id: artifactId, ...artifactWhereGuard }, select: { id: true } });
        if (!copy) return;
        const removal = await retireArtifact({ artifactId, artifactWhereGuard });
        if (!removal.ok && removal.error !== 'not-found') {
            const cause = removal.error === 'internal' ? removal.databaseError?.cause : undefined;
            throw cause ?? new Error(removal.error);
        }
    } catch (error) {
        logUnexpectedRequestError(error, { module: 'artifact-write', event: 'remove-public-copy' });
    }
}

async function retireArtifact(params: RetireArtifactParams): Promise<Exclude<DeleteArtifactResult, { ok: true }> | { ok: true; cursor?: Cursor }> {
    const { artifactId } = params;
    if (typeof artifactId !== "string" || !artifactId) {
        return { ok: false, error: "invalid-params" };
    }

    let retired: true | undefined;
    try {
        const retirement = await inTx(tx => retireArtifactInTx(tx, params), { transactionClass: "artifact-delete" });
        if (!retirement.ok) return retirement;
        retired = true;
        if (params.actorUserId && retirement.owner.kind === 'account') {
            await removeArtifactPublicCopy(retirement.owner.accountId, artifactId);
        }
        // Retired rows keep exact custody until every idempotent physical delete succeeds.
        // Run storage deletes in one bounded-parallel wave, then remove all succeeded blob
        // rows and (when every blob succeeded) the retired Artifact row in a single transaction.
        const blobs = retirement.artifact.blobs;
        const deletedBlobs: Array<Readonly<{ id: string; storageKey: string }>> = [];
        let hasDeleteFailure = false;
        if (blobs.length > 0) {
            const ARTIFACT_BLOB_DELETE_CONCURRENCY = 8;
            let nextIndex = 0;
            const workerCount = Math.min(ARTIFACT_BLOB_DELETE_CONCURRENCY, blobs.length);
            await Promise.all(Array.from({ length: workerCount }, async () => {
                for (;;) {
                    const index = nextIndex;
                    nextIndex += 1;
                    if (index >= blobs.length) return;
                    const blob = blobs[index]!;
                    try {
                        await deletePrivateFile(blob.storageKey);
                        deletedBlobs.push(blob);
                    } catch {
                        hasDeleteFailure = true;
                    }
                }
            }));
        }
        return await inTx(async tx => {
            const current = await tx.artifact.findFirst({ where: {
                id: artifactId, ...artifactOwnerScope(retirement.owner), deletedAt: retirement.deletedAt, ...artifactOrdinaryWhere,
                headerVersion: retirement.artifact.headerVersion, bodyVersion: retirement.artifact.bodyVersion,
            }, select: { blobs: { select: { id: true, storageKey: true }, orderBy: { id: 'asc' } } } });
            if (!current) {
                return { ok: false as const, error: 'internal' as const, retired: true as const };
            }
            const deletedById = new Map(deletedBlobs.map(blob => [blob.id, blob.storageKey]));
            const removableIds = current.blobs
                .filter(blob => deletedById.get(blob.id) === blob.storageKey)
                .map(blob => blob.id);
            if (removableIds.length > 0) {
                for (const ids of portableQueryChunks({ values: removableIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                    await tx.artifactBlob.deleteMany({ where: { artifactId, id: { in: [...ids] } } });
                }
            }
            if (hasDeleteFailure || removableIds.length !== current.blobs.length) {
                return { ok: false as const, error: 'internal' as const, retired: true as const };
            }
            const removed = await tx.artifact.deleteMany({ where: {
                id: artifactId, ...artifactOwnerScope(retirement.owner), deletedAt: retirement.deletedAt,
                headerVersion: retirement.artifact.headerVersion, bodyVersion: retirement.artifact.bodyVersion,
            } });
            return removed.count === 1 ? { ok: true as const, cursor: retirement.cursor }
                : { ok: false as const, error: 'internal' as const, retired: true as const };
        });
    } catch (error) {
        if (error instanceof ArtifactDeleteVersionConflictError) return { ok: false, error: "version-mismatch" };
        const code = readDatabaseErrorCode(error);
        return { ok: false, error: "internal", ...(retired ? { retired } : {}),
            ...(code ? { databaseError: { code, cause: error } } : {}) };
    }
}
