import { artifactFolderKindSqlPredicate } from './artifactFolderKindPolicy';
import { readArtifactRevisionDetailsFrameV1, readBoundPlainArtifactRevisionFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG,
    readEncryptedDataKeyEnvelopeV1Base64Tag, readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { readAccountResourceRecipientAdmissionsInTx, readCurrentAccountResourceRecipientsInTx, type CurrentAccountResourceRecipient } from '@/app/encryption/accountContentKeyAdmission';
import { readExplicitResourceRecipientAccountsInTx, readResourceRecipientEnvelopeRejectionV1 } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { projectResourceGrantRows } from '@/app/teams/resourceGrantAccess';
import { createHmac } from 'node:crypto';
import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret } from '@/modules/serverKeyring';
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import * as privacyKit from "privacy-kit";
import { isLegacyEncryptedDataKeyEnvelopeV1, parseEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { listOwedResourceRecipientsV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import type { ArtifactDesignBuildAudiencePrincipalV1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListPageV1';
import { type TeamArtifactCreateRecipientsResponseV1, type ArtifactAccessErrorCodeV1, type ArtifactAccessGrantsListInputV1, type ArtifactAccessGrantSetStorageInputV1, type ArtifactAccessGrantRemoveInputV1, type ArtifactAccessGrantsListResponseV1, type ArtifactAccessGrantMutationResponseV1, type ArtifactAccessRecipientCensusResponseV1, type ArtifactOwedRecipientCensusPageV1, type ArtifactCallerAccessV1, type ArtifactRecipientKeyEnvelopeCommitInputV1, type ArtifactRecipientKeyEnvelopeCommitResponseV1, type ArtifactRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { afterTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { notifyHumanPresenceAccessChanged } from '@/app/session/humanPresence/sessionHumanPresenceAccessChanges';
import { PROJECT_SETUP_ARTIFACT_STORED_KIND_V1, PROJECT_SETUP_REVIEW_UNAVAILABLE_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { sqlTimestampParam, storedDateTimestamp } from '@/storage/storageSql';
import { readHomeEffectiveEnv } from "@/app/features/catalog/serverFeatureGate";
import type { AccountAdmissionIntent } from '@/app/encryption/accountSessionOwnerMetadataFence';
import { captureReadSnapshot } from "@/storage/captureReadSnapshot";
import { approvalStoredKindPrefixes, approvalStoredKinds, artifactOrdinarySqlPredicate, artifactVisibleWhere } from "./artifactClassification";
import { homeMaySetArtifactAccountLimit, readArtifactStoredSizesInTx, storageSql } from "./artifactStorageService";
import { artifactRecipientEnvelopeSuite, readArtifactStoredContentBytes, artifactRevisionFrameBytes, artifactStoredProvenanceMatchesAccountMode } from "./artifactStoredContent";
import { deriveAccountRecipientEnvelopeReadinessFromRow, type AccountRecipientEnvelopeReadiness } from "@/app/encryption/accountRecipientEnvelopeReadiness";
import { RECIPIENT_READINESS_SELECT } from "@/app/session/encryption/sessionDataKeyRecipientProjection";
import { resolveResourceGrantAudienceFromFacts, resolveResourceGrantTeamIdsFromFacts,
    projectResourceRecipientEnvelope as projectRecipientEnvelope,
    projectCurrentResourceRecipientEnvelope, projectResourceCensusAccount, projectResourceRecipientCensus, projectResourceRecipientCensusRow, validateResourceRecipientEnvelopeCommit, applyResourceRecipientKeyEnvelopesInTx,
    applyAdmittedResourceRecipientKeyEnvelopesInTx,
    mayManageResourceGrants, isResourceAccessLevelIncrease, validateResourceGrantPrincipalInTx, validateResourceGrantPrincipalsInTx,
    resolveResourceGrantMissingAudienceInTx, readResourceGrantPrincipalAudienceInTx, readResourceGrantPrincipalsAudienceInTx,
    projectResourceGrantRecipientReadiness, readResourceGrantPrincipalContributionsInTx, resolveResourceGrantPrincipalAudiencesFromFacts,
    type ResourceStoredRecipientEnvelope, type ResourceRecipientEnvelopeStorageAdapter } from '@/app/teams/resourceGrantAccess';
import { acquireAccountChangePublicationLocksInTx, assertAccountChangePublicationAudienceInTx, beforeAccountChangePublication, markAccountsChanged } from "@/app/changes/markAccountChanged";
import { ACCOUNT_DISPLAY_PROFILE_SELECT, resolveAccountDisplayLabelV1 } from "@/app/account/profile/accountDisplayProfile";
import { isPublicSessionShareActive } from "@/app/share/publicSessionSharePublication";
import { ArtifactHeaderMetadataV1Schema, type ArtifactAcceptedVersionsV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactBodyEnvelopeV1StoredSchema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { ARTIFACT_BROWSER_NON_LISTED_KINDS_V1, artifactKindRequiresSharedAudienceV1, getArtifactGrantInspectionPolicyV1,
    artifactAnonymousPublicCopyKindV1, projectArtifactReadAudienceV1, type ArtifactSharingResourceV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { withdrawBoundApiTokenGrantsInTx } from '@/app/auth/apiTokenProfileBindings';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, artifactKindHasIndexedChildrenV1, ArtifactCoarseKindV1Schema, decodeArtifactKindV1, DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1,
    type ArtifactCoarseKindV1, type ArtifactKindCoverageV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { mergeResourceGrantArmPages, resourceGrantReceivedIdArmsSql } from '@/app/teams/resourceGrantAccess';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { artifactEnvelopeUsesAccountRecipient, resolveArtifactSignInTeamIdFromFacts, artifactAccessFactsSelect, artifactGrantFacts, artifactGrantStorageAdapter, artifactOwningTeamIdsSql, isUnsharedArtifactRow, readArtifactHintAccessFactsInTx, readArtifactHintSharedFactsInTx, withArtifactAccessFactsInTx, resolveArtifactInheritedAudienceAccessFromFacts, qualifyArtifactTeamOwnerRowsInTx,
    matchesCoveredArtifactAudienceInTx, readArtifactAudienceForPublicationInTx, readArtifactAudiencesForPublicationInTx, withArtifactFoldersInTx, resolveArtifactMemberTeamIdsFromFacts, resolveArtifactAccessFromFacts as resolveArtifactOwnerAccessFromFacts,
    resolveArtifactAudienceFromFacts as resolveArtifactOwnerAudienceFromFacts, resolveArtifactProvenanceRecipientAccountIdsFromFacts,
    artifactGrantContributionFacts, resolveArtifactOwnerFromFacts, admitArtifactTeamCreationInTx, readArtifactOwnerTeamRecipientsInTx, type ArtifactAccessFacts, type StoredArtifactAccessFacts, type ArtifactAccess as StoredArtifactAccess } from './artifactGrantStorageAdapter';
import { readCurrentTeamRosterMembershipsInTx } from '@/app/teams/memberships/memberAdministration';
import type { ArtifactHistoryWriterV1 } from '@happier-dev/protocol/artifacts/artifactSavedByV1';
import { teamOperationAuthenticationFromSessionAccess } from '@/app/session/access/sessionAccessAuthentication';
import { readArtifactSourcePublicationReadersInTx, readDirectSourceContentReadersInTx, type ArtifactSourceReader } from './artifactSourceReaders';
import { projectArtifactHttpAuthority } from './artifactHttpRead';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import type { ArtifactDesignBuildWidenedReaderV1 } from '@happier-dev/protocol/artifacts/artifactDesignBuildUploadV1';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from '@/app/teams/memberships/effectiveMembership';
import { projectTeamGroupNameForRecipient } from '@/app/teams/groups/privateLabels';
import { APPROVAL_ARTIFACT_KINDS_V1, isApprovalArtifactSubjectIndexedKindV1,
    type ApprovalArtifactStateV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import type { DeploymentArtifactContentReferenceV1 } from '@happier-dev/protocol';
import { DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import type { ArtifactTemplateAcceptedVersionInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { projectAdmittedTemplateAcceptedVersionsInTx, writeAdmittedTemplateAcceptedVersionInTx } from './artifactTemplateAcceptedVersionStorage';
import { admitArtifactListFolderInTx, readableArtifactFolderIdsSql, readReadableArtifactFolderIdsInTx,
    type ArtifactSharedFolderPath } from './artifactSharedFolderStorage';
import { readTeamArtifactPagePositionsInTx, resolveTeamArtifactScopeInTx } from './artifactTeamResourceQuery';
import { DEPLOYMENT_NOTICE_INDEXED_KIND_PREFIX_V1, deploymentNoticeEnvironmentIndexedKindV1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import type { ArtifactTeamResourceKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { ArtifactLockedAvailabilityV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { hasResourceAccessLevelV1, type ResourceTeamShareScopeV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
export { countTeamSharedArtifactsInTx } from './artifactTeamResourceQuery';
import { publishWorkflowActionIndexChangedInTx } from '@/app/automations/automationActionIndex';
import type { ProjectSourcePublicationPatchV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { isProjectSourceDirectContentKind, isProjectSourceContentStoredKind, projectSourceDeploymentContentStoredKinds, projectSourceDirectContentStoredKinds, matchesProjectSourceContentRevision, type ProjectSourceContentReference } from '@/app/projects/sources/projectSourceContentReferences';
import { mayAdmitReviewExternalGrantInTx } from '@/app/reviews/reviewCreationPolicy';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';

export type ArtifactAccess = StoredArtifactAccess;

/** Retained anonymous or authenticated links both expose replacement Artifact bytes. */
export function projectArtifactPublicAudience(publication: Parameters<typeof isPublicSessionShareActive>[0], signedInLinkPresent: boolean): 'retained' | 'none' {
    return signedInLinkPresent || isPublicSessionShareActive(publication) ? 'retained' : 'none';
}

export type ArtifactPublicLinkReadFacts = Readonly<{
    publicAudience: 'retained' | 'none';
    hasOpenDesignPreviewLink?: true;
    hasOpenLinkedPublication?: true;
}>;

type ArtifactReadAudienceProjection = Readonly<{ sharedWithOthers?: boolean }>;

async function readArtifactOwnerAudienceProjectionInTx(tx: Tx, actorAccountId: string,
    rows: readonly (Pick<ArtifactForCaller, 'id' | 'owner' | 'access'> & Pick<ArtifactPublicLinkReadFacts, 'publicAudience'>)[],
    knownAudiences?: ReadonlyMap<string, readonly string[]>,
) {
    const projected = new Map<string, boolean>();
    const unresolved: string[] = [];
    for (const row of rows) {
        if (row.owner.kind !== 'account' || row.owner.accountId !== actorAccountId || row.access !== 'owner') continue;
        if (row.publicAudience === 'retained') {
            projected.set(row.id, true);
            continue;
        }
        const audience = knownAudiences?.get(row.id);
        if (audience) {
            projected.set(row.id, audience.some(id => id !== actorAccountId));
        } else {
            unresolved.push(row.id);
        }
    }
    const audiences = await readArtifactAudiencesForPublicationInTx(tx, unresolved, { includeDirectSourceReaders: true });
    for (const [id, audience] of audiences) {
        if (audience.ownerAccountId === actorAccountId) projected.set(id, audience.accountIds.some(id => id !== actorAccountId));
    }
    return projected;
}

function withArtifactOwnerAudienceProjection<T extends Pick<ArtifactForCaller, 'id'>>(
    artifact: T, projected: ReadonlyMap<string, boolean>,
): T & ArtifactReadAudienceProjection {
    const sharedWithOthers = projected.get(artifact.id);
    return sharedWithOthers === undefined ? artifact : { ...artifact, sharedWithOthers };
}

type LinkedPublicationSource = 'design' | 'copy';

function projectArtifactPublicLinkReadFacts(publication: Parameters<typeof isPublicSessionShareActive>[0],
    signedInLinkPresent: boolean, linkedPublicationSource: LinkedPublicationSource | undefined): ArtifactPublicLinkReadFacts {
    return {
        publicAudience: projectArtifactPublicAudience(publication, signedInLinkPresent),
        ...(linkedPublicationSource === 'design' ? { hasOpenDesignPreviewLink: true } : {}),
        ...(linkedPublicationSource === 'copy' ? { hasOpenLinkedPublication: true } : {}),
    };
}

/** Request-private admission carried into the transaction that changes the Artifact. */
export type ArtifactMutationAdmission = Readonly<{
    publicationGrants: readonly (Pick<ArtifactAccessGrantSetStorageInputV1, 'principal' | 'accessLevel'> & { requiredByTeamPolicy?: boolean })[];
    requiredStoredKind?: string;
    sourceReaders?: readonly ArtifactSourceReader[];
    reviewRequiredReviewerAccountIds?: ReadonlySet<string>;
}>;
export interface ArtifactMutationTransactionGuard {
    admitInTx(tx: Tx, input: Readonly<{ actorAccountId: string; artifactId: string }>): Promise<ArtifactMutationAdmission | null>;
}

/** Lock every pending reader before the parent, then contain its existing audience. */
export async function admitArtifactMutationInTx(tx: Tx, input: Readonly<{ actorAccountId: string; artifactId: string }>,
    guard?: ArtifactMutationTransactionGuard,
    options: Readonly<{ intent?: AccountAdmissionIntent; additionalGrantPrincipal?: ArtifactAccessGrantSetStorageInputV1['principal'];
        additionalAccountIds?: readonly string[]; admittingKindWrite?: boolean }> = {},
): Promise<ArtifactMutationAdmission | null> {
    const admission = guard ? await guard.admitInTx(tx, input) : { publicationGrants: [] };
    if (!admission) return null;
    const candidateAccountIds = admission.sourceReaders?.map(reader => reader.accountId) ?? [];
    await acquireArtifactPublicationLocksInTx(tx, input.artifactId, [input.actorAccountId, ...(options.additionalAccountIds ?? []), ...candidateAccountIds], {
        ...options,
        publicationGrants: { ownerAccountId: input.actorAccountId, principals: admission.publicationGrants.map(grant => grant.principal) },
    });
    if (guard && !await isArtifactAudienceContainedInTx(tx, { ...input,
        principals: admission.publicationGrants.map(grant => grant.principal),
        ...(candidateAccountIds.length > 0 ? { additionalAccountIds: candidateAccountIds } : {}) })) return null;
    return admission;
}

const artifactAddress = (artifactId: string) => ({ id: artifactId, ...artifactVisibleWhere });

function resolveArtifactAccessFromFacts(row: ArtifactAccessFacts, actorAccountId: string): ArtifactAccess | null {
    return resolveArtifactOwnerAccessFromFacts(row, actorAccountId);
}

/** One inspection decision for grants, census, selected-detail reads and envelope commits. */
export function mayInspectArtifactAudience(kind: string | null, access: Pick<ArtifactAccess, 'owner' | 'level' | 'canManageGrants'>): boolean {
    if (access.owner.kind === 'team') return access.canManageGrants;
    return access.level === 'owner' || getArtifactGrantInspectionPolicyV1(decodeArtifactKindV1(kind).kindHint) === 'all';
}

function mayManageArtifactGrants(access: ArtifactAccess, nextLevel?: ArtifactAccessGrantSetStorageInputV1['accessLevel']): boolean {
    return access.owner.kind === 'team' ? access.canManageGrants : mayManageResourceGrants(access, nextLevel);
}

/** The sole document access decision: ownership or the highest live grant. */
export async function resolveArtifactAccessInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string;
}>): Promise<ArtifactAccess | null> {
    const row = await tx.artifact.findUnique({ where: artifactAddress(input.artifactId),
        select: artifactAccessFactsSelect(input.actorAccountId) });
    if (!row) return null;
    const [facts] = await withArtifactAccessFactsInTx(tx, [row], input.actorAccountId, undefined, undefined, input.authentication);
    return facts ? resolveArtifactAccessFromFacts(facts, input.actorAccountId) : null;
}

/** Presence admits only connected viewers through the ordinary Artifact grant owner. */
export async function readArtifactPresenceViewersInTx(tx: Tx, input: Readonly<{
    artifactId: string;
    credentials: ReadonlyMap<string, Readonly<{ accountId: string; authentication: SessionAccessAuthentication }>>;
}>): Promise<ReadonlySet<string>> {
    const credentialsByAccountId = new Map<string, Array<Readonly<{ key: string; authentication: SessionAccessAuthentication }>>>();
    for (const [key, { accountId, authentication }] of input.credentials) {
        const credentials = credentialsByAccountId.get(accountId) ?? [];
        credentials.push({ key, authentication });
        credentialsByAccountId.set(accountId, credentials);
    }
    const admitted = new Set<string>();
    for (const accountIds of portableQueryChunks({ values: [...credentialsByAccountId.keys()], bindingsPerValue: 4, fixedBindings: 1 })) {
        const row = await tx.artifact.findUnique({ where: artifactAddress(input.artifactId),
            select: { ...artifactAccessFactsSelect(accountIds), keyEnvelopes: {
                where: { recipientAccountId: { in: [...accountIds] } },
                select: { recipientAccountId: true, encryptedDataKey: true, recipientContentPublicKeyFingerprint: true,
                    recipient: { select: RECIPIENT_READINESS_SELECT } },
            } } });
        if (!row || decodeArtifactKindV1(row.kind).kindHint === DESIGN_PREVIEW_ARTIFACT_KIND_V1) continue;
        const [facts] = await withArtifactAccessFactsInTx(tx, [row], undefined, undefined, accountIds);
        if (!facts) continue;
        const recipientEnvelopes = new Map(row.keyEnvelopes.map(envelope => [envelope.recipientAccountId, envelope]));
        const currentRecipients = await readCurrentAccountResourceRecipientsInTx(tx,
            row.keyEnvelopes.filter(artifactEnvelopeUsesAccountRecipient).map(envelope => envelope.recipientAccountId));
        for (const accountId of accountIds) {
            const envelope = recipientEnvelopes.get(accountId);
            for (const { key, authentication } of credentialsByAccountId.get(accountId)!) {
                const [accessFacts] = await qualifyArtifactTeamOwnerRowsInTx(tx, [facts], accountId, authentication);
                const access = resolveArtifactAccessFromFacts(accessFacts!, accountId);
                if (!access?.encryptionMode) continue;
                if (access.encryptionMode !== 'plain' && accountId !== row.accountId
                    && (!envelope || !projectRecipientEnvelope(envelope.recipient, envelope,
                        deriveAccountRecipientEnvelopeReadinessFromRow(envelope.recipient), currentRecipients.get(accountId)))) continue;
                admitted.add(key);
            }
        }
    }
    return admitted;
}

/** Read details project timestamps, revision, and requested content from the row that admitted the caller. */
export async function resolveArtifactAccessWithTimestampsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string; includeContent?: boolean; includeHeader?: boolean;
}>): Promise<Readonly<{ access: ArtifactAccess; createdAt: Date; updatedAt: Date; bodyVersion: number;
    content?: ArtifactFullReadResult; header?: ArtifactListReadResult }> | null> {
    if (input.includeContent || input.includeHeader) {
        const row = await tx.artifact.findUnique({ where: artifactAddress(input.artifactId), select: {
            ...artifactReadAdmissionSelect(input.actorAccountId), body: input.includeContent === true, bodyVersion: true, provenance: true,
        } });
        if (!row) return null;
        const [admitted] = await withArtifactAccessFactsInTx(tx, [row], input.actorAccountId, undefined, undefined, input.authentication);
        const access = resolveArtifactAccessFromFacts(admitted!, input.actorAccountId);
        if (!access) return null;
        const detail = { access, createdAt: row.createdAt, updatedAt: row.updatedAt, bodyVersion: row.bodyVersion };
        if (input.includeContent) {
            return { ...detail, content: await readArtifactAdmittedRowForCallerInTx(tx, input, admitted!, access) };
        }
        return { ...detail, header: await readArtifactAdmittedRowForCallerInTx(tx, { ...input, projection: 'headers' }, admitted!, access) };
    }
    const row = await tx.artifact.findUnique({ where: artifactAddress(input.artifactId),
        select: { ...artifactAccessFactsSelect(input.actorAccountId), createdAt: true, updatedAt: true, bodyVersion: true } });
    if (!row) return null;
    const [facts] = await withArtifactAccessFactsInTx(tx, [row], input.actorAccountId, undefined, undefined, input.authentication);
    const access = resolveArtifactAccessFromFacts(facts!, input.actorAccountId);
    return access ? { access, createdAt: row.createdAt, updatedAt: row.updatedAt, bodyVersion: row.bodyVersion } : null;
}

/** Structural consumers need the grant decision without requiring a recipient key envelope. */
export async function resolveArtifactAccessBatchInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication; artifactIds: readonly string[];
    /** Filled with the caller's own Team per Artifact that only its sign-in keeps closed. */
    signInTeamIds?: Map<string, string>;
}>): Promise<ReadonlyMap<string, ArtifactAccess>> {
    const ids = [...new Set(input.artifactIds)];
    if (ids.length === 0) return new Map();
    const rows: StoredArtifactAccessFacts[] = [];
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 0 })) {
        rows.push(...await tx.artifact.findMany({ where: { id: { in: [...chunk] }, ...artifactVisibleWhere },
            select: artifactAccessFactsSelect(input.actorAccountId) }));
    }
    return new Map((await withArtifactAccessFactsInTx(tx, rows, input.actorAccountId, undefined, undefined, input.authentication)).flatMap(row => {
        const access = resolveArtifactAccessFromFacts(row, input.actorAccountId);
        const signInTeamId = access || !input.signInTeamIds ? undefined : resolveArtifactSignInTeamIdFromFacts(row, input.actorAccountId);
        if (signInTeamId) input.signInTeamIds!.set(row.id, signInTeamId);
        return access ? [[row.id, access] as const] : [];
    }));
}

/** Candidate discovery is a database predicate per access arm; only the access owner admits rows.
 * `owned` is the caller's owner index (absent for a selected-Team scope); `received` arms
 * exclude the caller's own Artifacts and may overlap each other. */
export type ArtifactCandidateAccess = Readonly<{
    owned: Prisma.ArtifactWhereInput | null;
    received: readonly Prisma.ArtifactWhereInput[];
    actorAccountId?: string;
    disjointReceivedBindings?: number;
    folderIds?: readonly string[];
    admittedFolder?: ArtifactSharedFolderPath;
}>;

function receivedArtifactOwnerWhere(actorAccountId: string): Prisma.ArtifactWhereInput {
    return { OR: [{ accountId: null }, { accountId: { not: actorAccountId } }] };
}

export function receivedArtifactOwnerSqlPredicate(actorAccountId: string) {
    const { sql, identifier } = storageSql();
    const accountId = sql.sql`a.${identifier('accountId')}`;
    return sql.sql`(${accountId} IS NULL OR ${accountId} <> ${actorAccountId})`;
}

/** Index-servable access for ordered inventory pages. Final admission follows the current credential. */
export function readArtifactCandidateAccess(actorAccountId: string): ArtifactCandidateAccess {
    return { owned: { accountId: actorAccountId }, received: [], actorAccountId };
}

export async function readArtifactCandidateAccessInTx(tx: Tx, actorAccountId: string): Promise<ArtifactCandidateAccess> {
    const folderIds = await readReadableArtifactFolderIdsInTx(tx, actorAccountId);
    return { ...readArtifactCandidateAccess(actorAccountId), ...(folderIds.length ? { folderIds } : {}) };
}

/** Keep folder chunks on the native selector, including its non-null Account comparison. */
function artifactReceivedCandidateArms(access: ArtifactCandidateAccess, actorAccountId: string, fixedBindings: number): readonly Prisma.ArtifactWhereInput[] {
    if (!access.folderIds?.length) return access.received;
    return [...access.received, ...portableQueryChunks({ values: access.folderIds, bindingsPerValue: 1,
        fixedBindings: fixedBindings + 1,
    }).map((ids): Prisma.ArtifactWhereInput => ({ accountId: { not: actorAccountId }, sharedFolderId: { in: [...ids] } }))];
}

type ArtifactCandidateSql = ReturnType<typeof prismaRuntime.sql>;

function artifactSqlColumns() {
    const { sql, identifier, dialect, mysql } = storageSql();
    const column = (key: string) => sql.sql`a.${identifier(key)}`;
    const table = sql.sql`${identifier('Artifact')} a`;
    const visible = sql.sql`${column('deletedAt')} IS NULL AND ${sql.raw(artifactOrdinarySqlPredicate(mysql))}`;
    return { sql, identifier, dialect, mysql, column, table, visible };
}

function artifactReceivedGrantArms(actorAccountId: string) {
    return resourceGrantReceivedIdArmsSql({ actorAccountId, resourceTablePrefix: 'Artifact', resourceIdColumn: 'artifactId' });
}

/** Root each query in a grant or in an indexed ownership relation. */
function artifactReceivedArtifactIdSources(actorAccountId: string, folders: ArtifactCandidateSql | undefined, folderKind: boolean) {
    const { sql, identifier: name, dialect, column, table } = artifactSqlColumns();
    const owningTeams = artifactOwningTeamIdsSql(actorAccountId);
    const ownerIndex = dialect === 'sqlite' ? sql.sql`INDEXED BY ${name('Artifact_ownerTeamId_kind_updatedAt_id_idx')}` : sql.empty;
    const ownerTeams = sql.sql`SELECT ${column('id')} AS ${name('artifactId')} FROM (${owningTeams}) teams
        CROSS JOIN ${table} ${ownerIndex} WHERE ${column('ownerTeamId')} = teams.${name('teamId')}`;
    const direct = artifactReceivedGrantArms(actorAccountId);
    const folder = folders && sql.sql`SELECT ${column('id')} FROM (${folders}) folders
        CROSS JOIN ${table} WHERE ${column('sharedFolderId')} = folders.${name('id')}
        ${folderKind ? sql.sql`AND ${artifactFolderKindSqlPredicate()}` : sql.empty}`;
    return [ownerTeams, ...direct, ...(folder ? [folder] : [])];
}

function distinctArtifactCandidateIdsSql(sources: readonly ArtifactCandidateSql[]) {
    const { sql, identifier: name } = artifactSqlColumns();
    return sql.sql`(SELECT DISTINCT ${name('artifactId')} FROM
        (${sql.join(sources, ' UNION ALL ')}) grants) candidates`;
}

function artifactCandidateFolderIdsSql(actorAccountId: string, admittedFolder?: ArtifactSharedFolderPath) {
    const { sql, identifier } = storageSql();
    return admittedFolder ? sql.sql`SELECT ${admittedFolder[0].id} AS ${identifier('id')}`
        : readableArtifactFolderIdsSql(actorAccountId);
}

/** Unpaged readers hydrate or admit only the ids selected by the same inventory roots. */
export async function readArtifactCandidateIdsInTx(tx: Tx, actorAccountId: string, selection: ArtifactCandidateSql) {
    const { sql, identifier: name, column, table, visible } = artifactSqlColumns();
    const access = await readArtifactCandidateAccessInTx(tx, actorAccountId);
    const sources = artifactReceivedArtifactIdSources(actorAccountId, undefined, false);
    const folderIds = access.folderIds ?? [];
    const select = (from: ArtifactCandidateSql, scope: ArtifactCandidateSql) => tx.$queryRaw<{ id: string }[]>(sql.sql`
        SELECT ${column('id')} FROM ${from} WHERE ${scope} AND ${selection} AND ${visible}`);
    const owned = await select(table, sql.sql`${column('accountId')} = ${actorAccountId}`);
    const received = await select(sql.sql`${distinctArtifactCandidateIdsSql(sources)} CROSS JOIN ${table}`, sql.sql`${column('id')} = candidates.${name('artifactId')} AND ${receivedArtifactOwnerSqlPredicate(actorAccountId)}`);
    const ids = new Set([...owned, ...received].map(row => row.id));
    for (const chunk of portableQueryChunks({ values: folderIds, bindingsPerValue: 1, fixedBindings: selection.values.length + 1 })) {
        const rows = await select(table, sql.sql`${column('sharedFolderId')} IN (${sql.join([...chunk])})
            AND ${column('accountId')} <> ${actorAccountId}`);
        for (const row of rows) ids.add(row.id);
    }
    return [...ids];
}

export function artifactCandidateKindsSql(kinds: readonly string[], includeNull = false) {
    const { sql, column } = artifactSqlColumns();
    const kind = column('kind');
    const exact = kinds.length ? sql.sql`${kind} IN (${sql.join([...kinds])})` : sql.sql`FALSE`;
    return includeNull ? sql.sql`(${kind} IS NULL OR ${exact})` : exact;
}

/** Fan-out and recipient preparation consume the same live access decision. */
export async function resolveArtifactAudienceInTx(tx: Tx, artifactId: string): Promise<string[]> {
    const row = await tx.artifact.findUnique({ where: artifactAddress(artifactId), select: artifactAccessFactsSelect() });
    if (!row) return [];
    const [facts] = await withArtifactAccessFactsInTx(tx, [row]);
    return facts ? resolveArtifactOwnerAudienceFromFacts(facts) : [];
}

/** Project recipient audiences as a set without repeating admission for each requested person. */
export async function resolveArtifactAudiencesInTx(
    tx: Tx, artifactIds: readonly string[], versionOwnerAccountId?: string,
): Promise<ReadonlyMap<string, readonly string[]>> {
    const ids = [...new Set(artifactIds)];
    const scope = versionOwnerAccountId === undefined ? artifactVisibleWhere : {
        ...artifactVisibleWhere, accountId: versionOwnerAccountId, ownerTeamId: null, kind: DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
    };
    const rows: StoredArtifactAccessFacts[] = [];
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: versionOwnerAccountId === undefined ? 0 : 2 })) {
        rows.push(...await tx.artifact.findMany({ where: { id: { in: [...chunk] }, ...scope }, select: artifactAccessFactsSelect() }));
    }
    return new Map((await withArtifactAccessFactsInTx(tx, rows)).map(row => [row.id,
        resolveArtifactOwnerAudienceFromFacts(row)] as const));
}

type ReplacementAudienceContainment = Readonly<{
    artifactId: string; actorAccountId: string;
    principals?: readonly ArtifactAccessGrantSetStorageInputV1['principal'][];
    additionalAccountIds?: readonly string[];
    prospectiveKind?: string | null;
    destination?: undefined;
}>;

type DesignBuildAudienceContainment = Readonly<{
    destination: 'designBuild';
    artifactId: string;
    actorAccountId: string;
    admittedSourceAudiences: readonly (readonly PrincipalRefV1[])[];
    access: Pick<ArtifactAccess, 'owner' | 'level' | 'canManageGrants'>;
    approvedAudience?: readonly ArtifactDesignBuildAudiencePrincipalV1[];
    retainCurrentApproval?: true;
}>;

type DesignBuildAudienceResult = Readonly<{ kind: 'contained'; retainedApproval?: readonly PrincipalRefV1[] }>
    | Readonly<{ kind: 'unavailable' }>
    | Readonly<{ kind: 'widened'; readers: readonly ArtifactDesignBuildWidenedReaderV1[] }>;

export function isArtifactAudienceContainedInTx(tx: Tx, input: ReplacementAudienceContainment): Promise<boolean>;
export function isArtifactAudienceContainedInTx(tx: Tx, input: DesignBuildAudienceContainment): Promise<DesignBuildAudienceResult>;
export async function isArtifactAudienceContainedInTx(tx: Tx, input: ReplacementAudienceContainment | DesignBuildAudienceContainment) {
    if (input.destination === 'designBuild') return await readDesignBuildAudienceContainmentInTx(tx, input);
    // Retained recipient keys and public links still expose replacement bytes.
    // Current reader overlap cannot attenuate a stored principal: a foreign
    // Team can add members later, and a direct grant survives Team departure.
    const row = await tx.artifact.findUnique({ where: { id: input.artifactId }, select: {
        ...artifactAccessFactsSelect(),
        signedInLink: { select: { artifactId: true } },
    } });
    if (row?.ownerTeamId) return false;
    const stored = row ? (await withArtifactAccessFactsInTx(tx, [{ ...row,
        kind: input.prospectiveKind === undefined ? row.kind : input.prospectiveKind }]))[0]! : null;
    const storedGrants = stored && artifactGrantFacts({ ...stored, sourceReaderAccounts: [] });
    if (stored && storedGrants && (stored.signedInLink !== null || stored.accountId !== input.actorAccountId
        || storedGrants.accountGrants.some(grant => grant.accountId !== input.actorAccountId
            && !input.principals?.some(principal => principal.kind === 'account' && principal.accountId === grant.accountId))
        || storedGrants.teamGrants.some(grant => !input.principals?.some(principal => principal.kind === 'team' && principal.teamId === grant.teamId))
        || storedGrants.groupGrants.some(grant => !input.principals?.some(principal => principal.kind === 'group' && principal.groupId === grant.teamGroupId)))) return false;
    const allowed = new Set([input.actorAccountId, ...(input.additionalAccountIds ?? []), ...(input.principals?.length
        ? await readResourceGrantPrincipalsAudienceInTx(tx, { ownerAccountId: input.actorAccountId, principals: input.principals })
        : [])]);
    const audience = stored ? resolveArtifactAudienceFromFacts(stored) : [];
    const recipients = await tx.artifactKeyEnvelope.findMany({ where: { artifactId: input.artifactId }, select: { recipientAccountId: true } });
    const publication = await tx.publicSessionShare.findUnique({ where: { artifactId: input.artifactId }, select: { expiresAt: true } });
    return !isPublicSessionShareActive(publication) && audience.every(id => allowed.has(id))
        && recipients.every(recipient => allowed.has(recipient.recipientAccountId));
}


function artifactAudiencePrincipalKey(principal: PrincipalRefV1): string {
    switch (principal.kind) {
        case 'account': return `account:${principal.accountId}`;
        case 'team': return `team:${principal.teamId}`;
        case 'group': return `group:${principal.groupId}`;
    }
}

const designBuildReaderKeyPurpose = 'happier.artifact-design-build.opaque-reader.v1';
const readDesignBuildReaderKeys = createServerAuthPurposeKeyReader(designBuildReaderKeyPurpose);

function opaqueDesignBuildReaderKey(artifactId: string, principalKey: string): string {
    const secret = readDesignBuildReaderKeys()?.active ?? readLegacyServerMasterSecret(process.env);
    if (!secret) throw new Error('Design Build opaque reader keys require a Home master secret or authentication keyring');
    return createHmac('sha256', secret)
        .update(designBuildReaderKeyPurpose)
        .update('\0')
        .update(JSON.stringify([artifactId, principalKey]))
        .digest('hex');
}

/** A build follows durable Design access. Snapshots and retained keys acquire no new content. */
async function readDesignBuildAudienceContainmentInTx(tx: Tx, input: DesignBuildAudienceContainment): Promise<DesignBuildAudienceResult> {
    const row = await tx.artifact.findUnique({ where: artifactAddress(input.artifactId), select: artifactAccessFactsSelect() });
    if (!row) return { kind: 'unavailable' };
    const owner = resolveArtifactOwnerFromFacts(row);
    if (!owner || input.admittedSourceAudiences.length === 0) return { kind: 'unavailable' };
    const [facts] = await withArtifactAccessFactsInTx(tx, [row]);
    const grants = artifactGrantContributionFacts(facts!);
    const readers: PrincipalRefV1[] = [owner];
    for (const grant of grants.accountGrants) readers.push({ kind: 'account', accountId: grant.accountId });
    for (const grant of grants.teamGrants) {
        if (!grant.teamId) return { kind: 'unavailable' };
        readers.push({ kind: 'team', teamId: grant.teamId });
    }
    for (const grant of grants.groupGrants) {
        if (!grant.teamGroupId || !grant.teamGroup.teamId) return { kind: 'unavailable' };
        readers.push({ kind: 'group', teamId: grant.teamGroup.teamId, groupId: grant.teamGroupId });
    }
    const sourceKeys = input.admittedSourceAudiences.map(audience => new Set(audience.map(artifactAudiencePrincipalKey)));
    const approvedKeys = new Set(input.approvedAudience?.map(principal =>
        principal.kind === 'opaque' ? `opaque:${principal.key}` : artifactAudiencePrincipalKey(principal)));
    const hasOpaqueApproval = input.approvedAudience?.some(principal => principal.kind === 'opaque');
    const outside = new Map<string, PrincipalRefV1>();
    const retainedApproval = input.retainCurrentApproval ? new Map<string, PrincipalRefV1>() : undefined;
    for (const reader of readers) {
        const key = artifactAudiencePrincipalKey(reader);
        if (sourceKeys.every(audience => audience.has(key))) continue;
        if (approvedKeys.has(key) || (hasOpaqueApproval && approvedKeys.has(`opaque:${opaqueDesignBuildReaderKey(input.artifactId, key)}`))) {
            retainedApproval?.set(key, reader);
        }
        else outside.set(key, reader);
    }
    if (!outside.size) return {
        kind: 'contained',
        ...(retainedApproval ? { retainedApproval: [...retainedApproval.values()] } : {}),
    };
    const teamIds = [...new Set(readers.flatMap(reader => reader.kind === 'account' ? [] : [reader.teamId]))];
    return { kind: 'widened', readers: await nameDesignBuildReadersInTx(tx, [...outside.values()], {
        actorAccountId: input.actorAccountId, teamIds, artifactId: input.artifactId,
        mayInspect: mayInspectArtifactAudience(row.kind, input.access),
    }) };
}

async function nameDesignBuildReadersInTx(tx: Tx, principals: readonly PrincipalRefV1[], context: Readonly<{
    actorAccountId: string; teamIds: readonly string[]; artifactId: string; mayInspect: boolean;
}>): Promise<ArtifactDesignBuildWidenedReaderV1[]> {
    const grouped = principals.filter(principal => principal.kind !== 'account');
    const contributions = await readResourceGrantPrincipalContributionsInTx(tx, { principals: grouped });
    const members = new Map(resolveResourceGrantPrincipalAudiencesFromFacts(contributions, grouped)
        .map((accounts, index) => [artifactAudiencePrincipalKey(grouped[index]!), accounts] as const));
    const visible = new Set(principals.filter(principal => context.mayInspect || (principal.kind === 'account'
        ? principal.accountId === context.actorAccountId
        : members.get(artifactAudiencePrincipalKey(principal))?.includes(context.actorAccountId))));
    const memberCount = (key: string) => members.get(key)?.length ?? 0;
    const named = new Map<string, Pick<ArtifactDesignBuildWidenedReaderV1, 'display' | 'groupName'>>();
    const chunks = (values: string[]) => portableQueryChunks({ values, bindingsPerValue: 1, fixedBindings: 0 });
    for (const ids of portableQueryChunks({ values: [...visible].flatMap(p => p.kind === 'account' ? [p.accountId] : []),
        bindingsPerValue: 2, fixedBindings: 2 })) {
        const guests = new Set<string>();
        for (const teamIds of portableQueryChunks({ values: [...context.teamIds], bindingsPerValue: 1, fixedBindings: ids.length + 2 })) {
            const rows = await tx.teamMembership.findMany({ where: {
                ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, role: 'guest', accountId: { in: [...ids] }, teamId: { in: [...teamIds] },
            }, select: { accountId: true } });
            for (const row of rows) guests.add(row.accountId);
        }
        for (const row of await tx.account.findMany({ where: { id: { in: [...ids] } }, select: ACCOUNT_DISPLAY_PROFILE_SELECT })) {
            named.set(artifactAudiencePrincipalKey({ kind: 'account', accountId: row.id }), {
                display: { kind: guests.has(row.id) ? 'guest' : 'person', name: resolveAccountDisplayLabelV1(row) },
            });
        }
    }
    for (const ids of chunks([...visible].flatMap(p => p.kind === 'team' ? [p.teamId] : []))) {
        for (const row of await tx.team.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } })) {
            const key = artifactAudiencePrincipalKey({ kind: 'team', teamId: row.id });
            named.set(key, { display: { kind: 'team', name: row.name, memberCount: memberCount(key) } });
        }
    }
    for (const ids of chunks([...visible].flatMap(p => p.kind === 'group' ? [p.groupId] : []))) {
        for (const row of await tx.teamGroup.findMany({ where: { id: { in: [...ids] } }, select: { id: true, teamId: true, name: true } })) {
            const key = artifactAudiencePrincipalKey({ kind: 'group', teamId: row.teamId, groupId: row.id });
            named.set(key, {
                display: { kind: 'group', name: null, memberCount: memberCount(key) },
                groupName: projectTeamGroupNameForRecipient({ serialized: row.name, recipientAccountId: context.actorAccountId }),
            });
        }
    }
    return principals.map(principal => {
        const key = artifactAudiencePrincipalKey(principal);
        const projection = named.get(key) ?? { display: principal.kind === 'account'
            ? { kind: 'person' as const, name: null, memberCount: 1 as const }
            : { kind: principal.kind, name: null, memberCount: memberCount(key) } };
        return {
            principal: visible.has(principal) ? principal : { kind: 'opaque', key: opaqueDesignBuildReaderKey(context.artifactId, key) },
            ...projection,
        };
    });
}

function resolveArtifactAudienceFromFacts(row: ArtifactAccessFacts): string[] {
    return resolveArtifactOwnerAudienceFromFacts(row);
}

/** Quota readers and all Artifact parent holders enter the same ordered cohort. */
export async function resolveArtifactPublicationAdmissionIntent(tx: Tx, intent: AccountAdmissionIntent = "content"): Promise<AccountAdmissionIntent> {
    return intent === "content" && homeMaySetArtifactAccountLimit(await readHomeEffectiveEnv({ tx }))
        ? "serializing" : intent;
}

/** Fence the complete publication audience before reading mode, head or storage budget. */
export async function acquireArtifactPublicationLocksInTx(tx: Tx, artifactId: string, additionalAccountIds: readonly string[] = [], options: Readonly<{
    intent?: AccountAdmissionIntent;
    additionalGrantPrincipal?: ArtifactAccessGrantSetStorageInputV1["principal"];
    admittingKindWrite?: boolean;
    relatedArtifactId?: string;
    publicationGrants?: Readonly<{ ownerAccountId: string; principals: readonly ArtifactAccessGrantSetStorageInputV1['principal'][] }>;
}> = {}): Promise<void> {
    // SQLite already admits one writer. PostgreSQL/MySQL use the same ordered
    // Account locks as publication, including the single-owner Artifact case.
    if (getDbProviderFromEnv(process.env, "postgres") === "sqlite") return;
    const readAudience = async () => {
        const stored = await readArtifactAudienceForPublicationInTx(tx, artifactId, options.admittingKindWrite);
        const related = options.relatedArtifactId && options.relatedArtifactId !== artifactId
            ? await readArtifactAudienceForPublicationInTx(tx, options.relatedArtifactId) : undefined;
        const audience = [...stored.accountIds, ...(related?.accountIds ?? [])];
        if (options.additionalGrantPrincipal) {
            const owner = stored.ownerAccountId ?? (await tx.artifact.findUnique({
                where: { id: artifactId }, select: { accountId: true },
            }))?.accountId;
            audience.push(...await readResourceGrantPrincipalAudienceInTx(tx, {
                ownerAccountId: owner ?? null, principal: options.additionalGrantPrincipal,
            }));
        }
        if (options.publicationGrants && options.publicationGrants.principals.length > 0) {
            audience.push(...await readResourceGrantPrincipalsAudienceInTx(tx, {
                ownerAccountId: options.publicationGrants.ownerAccountId,
                principals: options.publicationGrants.principals,
            }));
        }
        const accountIds = [...new Set([...audience, ...additionalAccountIds])];
        const coveredSet = new Set(accountIds);
        const prospectivePrincipalsCovered = (
            !options.additionalGrantPrincipal
            || (options.additionalGrantPrincipal.kind === 'account' && coveredSet.has(options.additionalGrantPrincipal.accountId))
        ) && (
            !options.publicationGrants
            || options.publicationGrants.principals.every(principal =>
                principal.kind === 'account' && coveredSet.has(principal.accountId))
        );
        return {
            accountIds,
            ordinaryAudience: prospectivePrincipalsCovered && !related ? stored.ordinaryAudience : undefined,
        };
    };
    const { accountIds, ordinaryAudience } = await readAudience();
    await acquireAccountChangePublicationLocksInTx(tx, accountIds, {
        includeSingleAccount: true,
        // Grant/envelope writers also hold the Artifact before terminal Account
        // publication. Under quota, admitting them as content would invert the
        // order against a quota writer holding Account and waiting for Artifact.
        intent: await resolveArtifactPublicationAdmissionIntent(tx, options.intent),
    });
    await lockArtifactWriteRowsInTx(tx, options.relatedArtifactId && options.relatedArtifactId !== artifactId
        ? [artifactId, options.relatedArtifactId] : [artifactId]);
    const captured = new Set(accountIds);
    const currentAudience = async () => ordinaryAudience && await matchesCoveredArtifactAudienceInTx(tx, artifactId, ordinaryAudience, accountIds)
        ? accountIds : (await readAudience()).accountIds;
    // A grant can race the parent lock. Membership and Project Source custody
    // can also change while it is held, and this transaction can change kind or
    // grants. Reuse the captured fence only while the narrow predicate covers every recipient.
    if ((await currentAudience()).some(accountId => !captured.has(accountId))) {
        throw new TransactionReplayRequiredError("transaction-account-audience-changed");
    }
    beforeAccountChangePublication(tx, accountIds, async () => {
        assertAccountChangePublicationAudienceInTx(tx, await currentAudience());
    });
}

/** Head, quota and grant mutations all lock the same parent rows after the Account fence. */
export async function lockArtifactWriteRowsInTx(tx: Tx, artifactIds: readonly string[]): Promise<void> {
    const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
    if (dialect === 'sqlite') return;
    const postgres = dialect === 'postgres';
    const ordered = [...artifactIds].sort();
    for (const ids of portableQueryChunks({ values: ordered, bindingsPerValue: 1 })) {
        const bindings = ids.map((_, index) => postgres ? `$${index + 1}` : '?').join(', ');
        await tx.$queryRawUnsafe(postgres
            ? `SELECT "id" FROM "Artifact" WHERE "id" IN (${bindings}) ORDER BY "id" FOR NO KEY UPDATE`
            : `SELECT \`id\` FROM \`Artifact\` WHERE \`id\` IN (${bindings}) ORDER BY \`id\` FOR UPDATE`, ...ids);
    }
}

type ArtifactHintAccessRow = Readonly<{
    id: string;
    accountId: string | null;
    ownerTeamId: string | null;
    kind: string | null;
    sharedFolderId: string | null;
    _count: { grants: number };
}>;

/** An unguarded hint batch admits the complete cohort before taking a parent lock. */
export async function admitArtifactHintBatchInTx<Row extends ArtifactHintAccessRow>(
    tx: Tx, actorAccountId: string, artifactIds: readonly string[], intent: AccountAdmissionIntent,
    readRevisions: () => Promise<readonly Row[]>, authentication?: SessionAccessAuthentication,
) {
    const sqlite = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';
    const captured = sqlite ? [] : [...new Set([actorAccountId,
        ...[...(await readArtifactHintAccessFactsInTx(tx, artifactIds, true)).values()].flat()])];
    if (!sqlite) {
        await acquireAccountChangePublicationLocksInTx(tx, captured, { includeSingleAccount: true, intent });
        await lockArtifactWriteRowsInTx(tx, artifactIds);
    }
    const rows = await readRevisions();
    const dynamicAudienceIds: string[] = [];
    const access = new Map<string, ArtifactAccess | null>();
    for (const row of rows) {
        if (!row.accountId || !isUnsharedArtifactRow({ sharedFolderId: row.sharedFolderId, kind: row.kind, grantCount: row._count.grants })) {
            dynamicAudienceIds.push(row.id);
        } else {
            access.set(row.id, row.accountId === actorAccountId ? { owner: { kind: 'account', accountId: row.accountId },
                ownerAccountId: row.accountId, level: 'owner', encryptionMode: null, canManageGrants: true, canDelete: true } : null);
        }
    }
    if (sqlite) {
        for (const [id, admitted] of await resolveArtifactAccessBatchInTx(tx, { actorAccountId, artifactIds: dynamicAudienceIds, authentication })) {
            access.set(id, admitted);
        }
    } else {
        const shared = await readArtifactHintSharedFactsInTx(tx, dynamicAudienceIds);
        const covered = new Set(captured);
        const audiences = new Map(shared.map(row => [row.id, resolveArtifactOwnerAudienceFromFacts(row, true)]));
        for (const row of rows) {
            if ((audiences.get(row.id) ?? (row.accountId === null ? [] : [row.accountId])).some(id => !covered.has(id))) {
                throw new TransactionReplayRequiredError('transaction-account-audience-changed');
            }
        }
        for (const fact of await qualifyArtifactTeamOwnerRowsInTx(tx, shared, actorAccountId, authentication)) {
            access.set(fact.id, resolveArtifactAccessFromFacts(fact, actorAccountId));
        }
    }
    return {
        rows, access,
        validatePublicationAudience(changedSourceIds: readonly string[]) {
            if (sqlite || (dynamicAudienceIds.length === 0 && changedSourceIds.length === 0)) return;
            const revalidate = [...new Set([...dynamicAudienceIds, ...changedSourceIds])];
            beforeAccountChangePublication(tx, captured, async () => {
                const facts = await readArtifactHintAccessFactsInTx(tx, revalidate, true);
                assertAccountChangePublicationAudienceInTx(tx, [...facts.values()].flat());
            });
        },
    };
}

export interface ArtifactForCaller {
    id: string;
    kind: ArtifactCoarseKindV1 | null;
    kindHint?: string | null;
    owner: ArtifactAccess["owner"];
    ownerAccountId: string | null;
    canManageGrants: boolean;
    canDelete: boolean;
    ownerDisplayName?: string | null;
    access: ArtifactCallerAccessV1;
    sharedTeamIds?: readonly string[];
    sharedWithTeamScope?: ResourceTeamShareScopeV1;
    encryptionMode: "plain" | "e2ee";
    ownerEncryptionMode?: "plain" | "e2ee";
    /** The caller, when they wrote this body; absent when somebody else did, or when the Home can't say. */
    bodyWrittenBy?: string;
    header: Uint8Array<ArrayBuffer>;
    body: Uint8Array<ArrayBuffer>;
    headerVersion: number;
    bodyVersion: number;
    dataEncryptionKey: Uint8Array<ArrayBuffer>;
    provenance: Uint8Array<ArrayBuffer> | null;
    provenanceDataEncryptionKey: Uint8Array<ArrayBuffer> | null;
    seq: number;
    createdAt: Date;
    updatedAt: Date;
}

type ArtifactReadFailure = Readonly<{
    ok: false; error: "artifact_not_found" | "artifact_content_unavailable"; ownerAccountId?: string | null;
    storageKeyUnavailable?: true;
    reason?: typeof PROJECT_SETUP_REVIEW_UNAVAILABLE_V1 | 'plain_account' | 'key_not_held';
    /** The caller's own Team that owns or shares the Artifact and only asks for its sign-in. */
    signInTeamId?: string;
}>;
function artifactWithheld(facts: Parameters<typeof resolveArtifactSignInTeamIdFromFacts>[0], actorAccountId: string): ArtifactReadFailure {
    const signInTeamId = resolveArtifactSignInTeamIdFromFacts(facts, actorAccountId);
    return { ok: false, error: 'artifact_not_found', ...(signInTeamId ? { signInTeamId } : {}) };
}
export type ArtifactReadResult = Readonly<{ ok: true; artifact: ArtifactForCaller }> | ArtifactReadFailure;
export type ArtifactFullReadResult = Readonly<{ ok: true; artifact: ArtifactForCaller & ArtifactPublicLinkReadFacts & ArtifactReadAudienceProjection }> | ArtifactReadFailure;
export type ArtifactHeaderForCaller = Omit<ArtifactForCaller, "body" | "bodyVersion" | "provenance">;
export type ArtifactListItemForCaller = ArtifactHeaderForCaller & Pick<ArtifactForCaller, "bodyVersion" | "provenance">
    & Partial<Pick<ArtifactForCaller, "body">> & ArtifactPublicLinkReadFacts & ArtifactReadAudienceProjection & Readonly<{ hasBinaryBody?: true; acceptedVersions?: ArtifactAcceptedVersionsV1 }>;
export type ArtifactLockedListItemForCaller = Pick<ArtifactListItemForCaller,
    'id' | 'kind' | 'kindHint' | 'owner' | 'ownerAccountId' | 'canManageGrants' | 'canDelete' | 'ownerDisplayName' | 'access' | 'sharedTeamIds' | 'sharedWithTeamScope'
    | 'headerVersion' | 'bodyVersion' | 'seq' | 'createdAt' | 'updatedAt'> & ArtifactPublicLinkReadFacts & ArtifactReadAudienceProjection
    & Readonly<{ availability: ArtifactLockedAvailabilityV1; encryptionMode?: 'plain' | 'e2ee' }>;
export type ArtifactInventoryItemForCaller = ArtifactListItemForCaller | ArtifactLockedListItemForCaller;
export type ArtifactHeaderReadResult = Readonly<{ ok: true; artifact: ArtifactHeaderForCaller }> | ArtifactReadFailure;
export type ArtifactListReadResult = Readonly<{ ok: true; artifact: ArtifactListItemForCaller }> | ArtifactReadFailure;

/** Request-private exact content custody produced by authenticated finite-job admission, never by HTTP input. */
export interface ArtifactContentReadAdmission {
    readonly requesterAccountId: string;
    readonly content: DeploymentArtifactContentReferenceV1;
}

/** Project already-authorized Plain bytes once; E2EE remains client-opened. */
export function projectPlainArtifactContent(artifact: ArtifactForCaller): Pick<ArtifactSharingResourceV1, 'header' | 'body'> | null {
    if (artifact.encryptionMode !== 'plain') return null;
    const header = ArtifactHeaderMetadataV1Schema.safeParse(decodePlainArtifactStoredContent(privacyKit.encodeBase64(artifact.header)));
    const body = ArtifactBodyEnvelopeV1StoredSchema.safeParse(decodePlainArtifactStoredContent(privacyKit.encodeBase64(artifact.body)));
    if (!header.success || !body.success) return null;
    return { header: header.data, body: body.data.body };
}

export function projectPlainArtifactSharingResourceV1(artifact: ArtifactForCaller): ArtifactSharingResourceV1 | null {
    const content = projectPlainArtifactContent(artifact);
    if (!content) return null;
    return { artifactId: artifact.id, ...content,
        ownerAccountId: artifact.ownerAccountId, access: artifact.access,
        revision: { headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion } };
}

type StoredRecipientEnvelope = ResourceStoredRecipientEnvelope;

const headerContentSelect = {
    id: true, kind: true, header: true, headerVersion: true, dataEncryptionKey: true, seq: true, createdAt: true, updatedAt: true,
    provenanceDataEncryptionKey: true,
} as const;
type StoredArtifactHeader = Readonly<{
    id: string; kind: string | null; header: Uint8Array; headerVersion: number; dataEncryptionKey: Uint8Array;
    provenanceDataEncryptionKey: Uint8Array | null;
    seq: number; createdAt: Date; updatedAt: Date;
}>;

function projectArtifactOwnerDisplayName(
    row: Readonly<{ account: Parameters<typeof resolveAccountDisplayLabelV1>[0] | null; ownerTeam?: { name: string } | null }>,
    access: ArtifactAccess,
): string | null {
    if (access.owner.kind === 'team') return row.ownerTeam?.name ?? null;
    return row.account ? resolveAccountDisplayLabelV1(row.account) : null;
}

function projectArtifactCallerAuthority(access: ArtifactAccess): Pick<ArtifactForCaller, 'owner' | 'ownerAccountId' | 'access' | 'canManageGrants' | 'canDelete'> {
    return { owner: access.owner, ownerAccountId: access.ownerAccountId, access: access.level,
        canManageGrants: access.canManageGrants, canDelete: access.canDelete };
}

function projectArtifactLockedHeaderForCaller(
    row: ArtifactAccessFacts & Parameters<typeof projectArtifactOwnerDisplayName>[0]
        & Pick<ArtifactForCaller, 'id' | 'headerVersion' | 'bodyVersion' | 'seq' | 'createdAt' | 'updatedAt'>,
    access: ArtifactAccess,
    actorAccountId: string,
    publicLinks: ArtifactPublicLinkReadFacts,
): ArtifactLockedListItemForCaller {
    const { kind, kindHint } = decodeArtifactKindV1(row.kind);
    const sharedTeamIds = resolveResourceGrantTeamIdsFromFacts(artifactGrantContributionFacts(row), actorAccountId);
    return { id: row.id, kind, kindHint, ...projectArtifactCallerAuthority(access),
        ...(access.encryptionMode === null ? {} : { encryptionMode: access.encryptionMode }),
        ownerDisplayName: projectArtifactOwnerDisplayName(row, access),
        ...(sharedTeamIds.length === 0 ? {} : { sharedTeamIds }),
        availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
        headerVersion: row.headerVersion, bodyVersion: row.bodyVersion, seq: row.seq,
        createdAt: row.createdAt, updatedAt: row.updatedAt, ...publicLinks };
}

function projectArtifactHeader(row: StoredArtifactHeader, access: ArtifactAccess, key: Uint8Array<ArrayBuffer> | null,
    provenanceKey: Uint8Array<ArrayBuffer> | null): ArtifactHeaderReadResult {
    if (!access.encryptionMode || !key) return { ok: false, error: "artifact_content_unavailable", ownerAccountId: access.ownerAccountId };
    if (!artifactStoredProvenanceMatchesAccountMode({ mode: access.encryptionMode, artifactId: row.id, bodyVersion: 0,
        provenance: null, provenanceDataEncryptionKey: row.provenanceDataEncryptionKey })) return { ok: false, error: 'artifact_content_unavailable', ownerAccountId: access.ownerAccountId };
    const header = readArtifactStoredContentBytes({ owner: access.owner, artifactId: row.id,
        mode: access.encryptionMode, dataEncryptionKey: row.dataEncryptionKey, content: row.header, field: "header" });
    if (!header || header === 'storage_key_unavailable') return { ok: false, error: "artifact_content_unavailable", ownerAccountId: access.ownerAccountId,
        ...(header === 'storage_key_unavailable' ? { storageKeyUnavailable: true } : {}) };
    const kind = decodeArtifactKindV1(row.kind);
    return { ok: true, artifact: { id: row.id, kind: kind.kind, ...(kind.classified ? { kindHint: kind.kindHint } : {}), ...projectArtifactCallerAuthority(access),
        encryptionMode: access.encryptionMode, header,
        headerVersion: row.headerVersion, dataEncryptionKey: key,
        provenanceDataEncryptionKey: provenanceKey,
        seq: row.seq, createdAt: row.createdAt, updatedAt: row.updatedAt } };
}

/** Project the stored parts through the same admission used for the document. */
export function projectArtifactRevisionMetadata(header: ArtifactHeaderForCaller,
    row: Readonly<{ bodyVersion: number; dataEncryptionKey: Uint8Array; provenance: Uint8Array | null }>):
    Readonly<{ ok: true; artifact: Omit<ArtifactListItemForCaller, "publicAudience"> }> | ArtifactReadFailure {
    const mode = header.encryptionMode;
    const opened = row.provenance && readArtifactStoredContentBytes({ owner: header.owner, artifactId: header.id,
        dataEncryptionKey: row.dataEncryptionKey, content: row.provenance, mode, field: 'provenance' });
    const stored = opened && opened !== 'storage_key_unavailable'
        ? readArtifactRevisionDetailsFrameV1({ mode, provenance: opened }) : undefined;
    const frame = stored && mode === 'plain'
        ? readBoundPlainArtifactRevisionFrameV1({ artifactId: header.id, bodyVersion: row.bodyVersion }, stored) : stored;
    const mayReadManagers = header.canManageGrants && (mode === 'plain' || header.provenanceDataEncryptionKey !== null);
    const provenance = frame ? artifactRevisionFrameBytes(mode, {
        ...(mayReadManagers && frame.managers && (mode === 'plain' || frame.managers.t === 'encrypted')
            ? { managers: frame.managers } : {}),
        ...(frame.readers && (mode === 'plain' || frame.readers.t === 'encrypted') ? { readers: frame.readers } : {}),
    }) : null;
    return { ok: true, artifact: { ...header, bodyVersion: row.bodyVersion, provenance } };
}

export function projectArtifactBody(header: ArtifactHeaderForCaller,
    row: Readonly<{ body: Uint8Array; bodyVersion: number; dataEncryptionKey: Uint8Array; provenance: Uint8Array | null }>): ArtifactReadResult {
    const metadata = projectArtifactRevisionMetadata(header, row);
    if (!metadata.ok) return metadata;
    return projectArtifactBodyFromMetadata(metadata.artifact, row);
}

function projectArtifactBodyFromMetadata<T extends Omit<ArtifactListItemForCaller, 'publicAudience'>>(
    metadata: T, row: Readonly<{ body: Uint8Array; dataEncryptionKey: Uint8Array }>,
): Readonly<{ ok: true; artifact: T & { body: Uint8Array<ArrayBuffer> } }> | ArtifactReadFailure {
    const body = readArtifactStoredContentBytes({ owner: metadata.owner, artifactId: metadata.id,
        mode: metadata.encryptionMode, dataEncryptionKey: row.dataEncryptionKey, content: row.body, field: "body" });
    return body && body !== 'storage_key_unavailable' ? { ok: true, artifact: { ...metadata, body } }
        : { ok: false, error: "artifact_content_unavailable", ownerAccountId: metadata.ownerAccountId,
            ...(body === 'storage_key_unavailable' ? { storageKeyUnavailable: true } : {}) };
}

/** Finish a finite page's openable header admission inside that same read snapshot. */
export async function readBodiesForAdmittedArtifactHeadersInTx(tx: Tx,
    headers: ReadonlyMap<string, ArtifactListItemForCaller>,
): Promise<Array<Extract<ArtifactFullReadResult, { ok: true }>['artifact']>> {
    const artifacts: Array<Extract<ArtifactFullReadResult, { ok: true }>['artifact']> = [];
    for (const ids of portableQueryChunks({ values: [...headers.keys()], bindingsPerValue: 1 })) {
        const bodies = await tx.artifact.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, body: true, dataEncryptionKey: true } });
        for (const row of bodies) {
            const read = projectArtifactBodyFromMetadata(headers.get(row.id)!, row);
            if (read.ok) artifacts.push(read.artifact);
        }
    }
    return artifacts;
}

type ArtifactHistoryWriterRow = Readonly<{ bodyVersion: number; bodyWrittenBy: string | null }>;
export type ArtifactHistoryWriterBasis = Readonly<{
    head: ArtifactHistoryWriterRow; teamIds: readonly string[]; directGrantArtifactId?: string;
    owner?: Readonly<{ accountId: string; name: string }>;
}>;
type ArtifactHistoryWriterCapture = (basis: ArtifactHistoryWriterBasis) => void;

function captureArtifactHistoryWriterBasis(
    row: ArtifactHistoryWriterRow & Parameters<typeof artifactGrantContributionFacts>[0] & Pick<StoredArtifactAccessFacts, 'ownerTeamId'>,
    artifact: ArtifactHeaderForCaller,
    capture?: ArtifactHistoryWriterCapture,
    purpose?: 'acceptance',
) {
    if (!capture) return;
    const { teamGrants, groupGrants } = artifactGrantContributionFacts(row);
    const teamIds = new Set([
        row.ownerTeamId,
        ...teamGrants.filter(grant => grant.team.archivedAt === null).map(grant => grant.teamId),
        ...groupGrants.filter(grant => grant.teamGroup.archivedAt === null && grant.teamGroup.team.archivedAt === null)
            .map(grant => grant.teamGroup.teamId),
    ]);
    const design = artifact.kindHint === DESIGN_WORK_ARTIFACT_KIND_V1;
    const directAudience = purpose === 'acceptance' ? artifact.access !== 'view' : design;
    const mayReadDirectGrants = directAudience && mayInspectArtifactAudience(row.kind, {
        owner: artifact.owner, level: artifact.access, canManageGrants: artifact.canManageGrants,
    });
    const owner = directAudience && artifact.owner.kind === 'account' && artifact.ownerAccountId && artifact.ownerDisplayName
        ? { accountId: artifact.ownerAccountId, name: artifact.ownerDisplayName } : undefined;
    capture({ head: { bodyVersion: row.bodyVersion, bodyWrittenBy: row.bodyWrittenBy },
        ...(owner ? { owner } : {}),
        teamIds: [...teamIds].filter((id): id is string => typeof id === 'string'),
        ...(mayReadDirectGrants ? { directGrantArtifactId: artifact.id } : {}) });
}

type ArtifactHistoryReader = Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication }>;
type ArtifactHistoryWriterSubject = Readonly<{
    artifactId: string; basis: ArtifactHistoryWriterBasis; rows: readonly ArtifactHistoryWriterRow[];
}>;

/** Resolve audience witnesses per Artifact, then read the permitted display names together. */
export async function projectArtifactHistoryWritersInTx(tx: Tx, input: ArtifactHistoryReader,
    subjects: readonly ArtifactHistoryWriterSubject[],
): Promise<ReadonlyMap<string, ArtifactHistoryWriterV1[]>> {
    const otherWriters = new Set<string>();
    const teamIds = new Set<string>();
    const directArtifactIds = new Set<string>();
    for (const { basis, rows } of subjects) {
        for (const { bodyWrittenBy } of rows) {
            if (!bodyWrittenBy || bodyWrittenBy === input.actorAccountId || bodyWrittenBy === basis.owner?.accountId) continue;
            otherWriters.add(bodyWrittenBy);
            for (const teamId of basis.teamIds) teamIds.add(teamId);
            if (basis.directGrantArtifactId) directArtifactIds.add(basis.directGrantArtifactId);
        }
    }
    const namesNeeded = [...otherWriters];
    const currentMembers = await readCurrentTeamRosterMembershipsInTx(tx, {
        teamIds: [...teamIds], accountIds: namesNeeded, actorAccountId: input.actorAccountId,
        authentication: teamOperationAuthenticationFromSessionAccess(input.authentication),
    });
    const directGrants = new Map<string, Set<string>>();
    for (const artifactIds of portableQueryChunks({ values: [...directArtifactIds], bindingsPerValue: 2, fixedBindings: 1 })) {
        for (const accountIds of portableQueryChunks({ values: namesNeeded, bindingsPerValue: 1, fixedBindings: artifactIds.length + 1 })) {
            const grants = await tx.artifactGrant.findMany({
                where: { artifactId: { in: [...artifactIds] }, principalKind: 'account', accountId: { in: [...accountIds] } },
                select: { artifactId: true, accountId: true },
            });
            for (const { artifactId, accountId } of grants) {
                if (!accountId) continue;
                const accounts = directGrants.get(artifactId) ?? new Set<string>();
                accounts.add(accountId);
                directGrants.set(artifactId, accounts);
            }
        }
    }
    const eligible = new Set<string>();
    const witnessed = subjects.map(({ artifactId, basis, rows }) => ({
        artifactId,
        rows: rows.flatMap<ArtifactHistoryWriterV1 | { bodyVersion: number; accountId: string }>(({ bodyVersion, bodyWrittenBy }) => {
            if (!bodyWrittenBy) return [];
            if (bodyWrittenBy === input.actorAccountId) return [{ bodyVersion, displayName: null }];
            if (bodyWrittenBy === basis.owner?.accountId) return [{ bodyVersion, displayName: basis.owner.name }];
            if (!(basis.teamIds.some(teamId => currentMembers.get(teamId)?.has(bodyWrittenBy))
                || (basis.directGrantArtifactId && directGrants.get(basis.directGrantArtifactId)?.has(bodyWrittenBy)))) return [];
            eligible.add(bodyWrittenBy);
            return [{ bodyVersion, accountId: bodyWrittenBy }];
        }),
    }));
    const names = new Map<string, string>();
    for (const ids of portableQueryChunks({ values: [...eligible], bindingsPerValue: 1 })) {
        for (const account of await tx.account.findMany({ where: { id: { in: [...ids] } }, select: ACCOUNT_DISPLAY_PROFILE_SELECT })) {
            const name = resolveAccountDisplayLabelV1(account);
            if (name) names.set(account.id, name);
        }
    }
    return new Map(witnessed.map(({ artifactId, rows }) => [artifactId, rows.flatMap<ArtifactHistoryWriterV1>(row => {
        if ('displayName' in row) return [{ bodyVersion: row.bodyVersion, displayName: row.displayName }];
        const name = names.get(row.accountId);
        return name ? [{ bodyVersion: row.bodyVersion, displayName: name }] : [];
    })]));
}

export const revisionAcceptanceSelect = {
    bodyVersion: true, acceptedBy: true, acceptedAt: true, actorKind: true, actorId: true,
} as const satisfies Prisma.ArtifactRevisionAcceptanceSelect;
type ArtifactAcceptedRevisionRow = Prisma.ArtifactRevisionAcceptanceGetPayload<{ select: typeof revisionAcceptanceSelect }>;

function projectArtifactAcceptanceActor(row: ArtifactAcceptedRevisionRow, accountId: string) {
    const actorId = row.acceptedBy === accountId ? row.actorId : null;
    switch (row.actorKind) {
        case 'person': return { kind: 'person' as const };
        case 'session': return { kind: 'session' as const, ...(actorId ? { sessionId: actorId } : {}) };
        case 'workflowRun': return { kind: 'workflowRun' as const, ...(actorId ? { runId: actorId } : {}) };
        default: return undefined;
    }
}
type ArtifactAcceptanceSubject = Readonly<{
    artifactId: string; basis: ArtifactHistoryWriterBasis; rows: readonly ArtifactAcceptedRevisionRow[];
}>;

export async function projectArtifactRevisionAcceptancesInTx(tx: Tx, input: ArtifactHistoryReader,
    subjects: readonly ArtifactAcceptanceSubject[],
): Promise<ReadonlyMap<string, ArtifactAcceptedVersionsV1>> {
    const writers = await projectArtifactHistoryWritersInTx(tx, input, subjects.map(({ artifactId, basis, rows }) => ({
        artifactId, basis, rows: rows.map(row => ({ bodyVersion: row.bodyVersion, bodyWrittenBy: row.acceptedBy })),
    })));
    return new Map(subjects.map(({ artifactId, rows }) => {
        const byVersion = new Map(writers.get(artifactId)?.map(writer => [writer.bodyVersion, writer]));
        return [artifactId, rows.map(row => {
            const acceptedBy = byVersion.get(row.bodyVersion);
            const actor = acceptedBy ? projectArtifactAcceptanceActor(row, input.actorAccountId) : undefined;
            return {
                bodyVersion: row.bodyVersion, acceptedAt: row.acceptedAt.getTime(),
                ...(acceptedBy ? { acceptedBy } : {}), ...(actor ? { actor } : {}),
            };
        })];
    }));
}

async function listArtifactRevisionAcceptancesInTx(tx: Tx, input: ArtifactHistoryReader,
    bases: ReadonlyMap<string, ArtifactHistoryWriterBasis>,
): Promise<ReadonlyMap<string, ArtifactAcceptedVersionsV1>> {
    if (!bases.size) return new Map();
    const rowsByArtifact = new Map<string, ArtifactAcceptedRevisionRow[]>();
    for (const chunk of portableQueryChunks({ values: [...bases.keys()], bindingsPerValue: 1 })) {
        const rows = await tx.artifactRevisionAcceptance.findMany({
            where: { artifactId: { in: [...chunk] } },
            orderBy: [{ artifactId: 'asc' }, { bodyVersion: 'desc' }],
            select: { artifactId: true, ...revisionAcceptanceSelect },
        });
        for (const row of rows) {
            const selected = rowsByArtifact.get(row.artifactId) ?? [];
            selected.push(row);
            rowsByArtifact.set(row.artifactId, selected);
        }
    }
    return projectArtifactRevisionAcceptancesInTx(tx, input, [...bases].map(([artifactId, basis]) => ({
        artifactId, basis, rows: rowsByArtifact.get(artifactId) ?? [],
    })));
}

/** Header lists and exact reads share access, mode and the caller's envelope projection. */
export async function readArtifactHeaderForCallerInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string; projectSourceId?: string; bodyVersion?: number;
    captureHistoryWriterBasis?: ArtifactHistoryWriterCapture; historyWriterPurpose?: 'acceptance';
}>): Promise<ArtifactHeaderReadResult> {
    const row = await tx.artifact.findFirst({ where: artifactAddress(input.artifactId),
        select: { ...artifactReadAdmissionSelect(input.actorAccountId), bodyVersion: true } });
    if (!row) return { ok: false, error: "artifact_not_found" };
    const admitted = (await withArtifactAccessFactsInTx(tx, [row], input.actorAccountId, input.projectSourceId, undefined, input.authentication))[0]!;
    const header = projectArtifactAdmittedHeader(admitted, input.actorAccountId);
    if (header.ok) captureArtifactHistoryWriterBasis(admitted, header.artifact, input.captureHistoryWriterBasis, input.historyWriterPurpose);
    if (!header.ok || input.bodyVersion === undefined || row.bodyVersion === input.bodyVersion) return header;
    const revision = await tx.artifactRevision.findUnique({
        where: { artifactId_bodyVersion: { artifactId: row.id, bodyVersion: input.bodyVersion } },
        select: { bodyVersion: true },
    });
    return revision ? header : { ok: false, error: "artifact_content_unavailable", ownerAccountId: row.accountId };
}

/** Open only server at-rest Plain content; E2EE stays opaque with the caller's envelope. */
async function readPinnedArtifactBodyInTx<Row extends Readonly<{
    id: string; body: Uint8Array; bodyVersion: number; dataEncryptionKey: Uint8Array;
}>>(tx: Tx, row: Row, bodyVersion: number) {
    if (row.bodyVersion === bodyVersion) return row;
    const revision = await tx.artifactRevision.findUnique({
        where: { artifactId_bodyVersion: { artifactId: row.id, bodyVersion } },
    });
    return revision && { ...revision, dataEncryptionKey: row.dataEncryptionKey };
}

export function readArtifactForCallerInTx(tx: Tx, input: Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string; projection?: never;
    admittedContent?: ArtifactContentReadAdmission; projectSourceId?: string; requireProjectSourceReference?: boolean;
    pinnedContent?: DeploymentArtifactContentReferenceV1 }>):
    Promise<ArtifactFullReadResult>;
export function readArtifactForCallerInTx(tx: Tx, input: Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string; projection?: 'headers';
    admittedContent?: ArtifactContentReadAdmission; projectSourceId?: string; captureHistoryWriterBasis?: ArtifactHistoryWriterCapture; historyWriterPurpose?: 'acceptance';
    pinnedContent?: DeploymentArtifactContentReferenceV1 }>):
    Promise<Readonly<{ ok: true; artifact: ArtifactListItemForCaller }> | ArtifactReadFailure>;
export async function readArtifactForCallerInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string; projection?: 'headers'; admittedContent?: ArtifactContentReadAdmission; projectSourceId?: string;
    requireProjectSourceReference?: boolean;
    captureHistoryWriterBasis?: ArtifactHistoryWriterCapture; historyWriterPurpose?: 'acceptance';
    pinnedContent?: DeploymentArtifactContentReferenceV1;
}>): Promise<Readonly<{ ok: true; artifact: ArtifactListItemForCaller }> | ArtifactReadFailure> {
    if (input.admittedContent && !input.pinnedContent) {
        const { content, requesterAccountId } = input.admittedContent;
        if (requesterAccountId !== input.actorAccountId || content.contentArtifactId !== input.artifactId) {
            return { ok: false, error: 'artifact_not_found' };
        }
        const row = await tx.artifact.findFirst({ where: artifactAddress(input.artifactId), select: {
            ...artifactRecipientReadSelect(input.actorAccountId), body: input.projection !== 'headers', bodyVersion: true, provenance: true,
        } });
        if (!row || row.accountId === null || !row.account) return { ok: false, error: 'artifact_not_found' };
        if (row.headerVersion !== content.contentHeaderVersion) return { ok: false, error: 'artifact_content_unavailable', ownerAccountId: row.accountId };
        const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(row.account);
        const currentRecipient = row.accountId !== input.actorAccountId && row.keyEnvelopes.some(artifactEnvelopeUsesAccountRecipient)
            ? (await readCurrentAccountResourceRecipientsInTx(tx, [input.actorAccountId])).get(input.actorAccountId) : undefined;
        const owner = row.accountId === input.actorAccountId;
        const header = projectArtifactHeaderForRecipient(row, input.actorAccountId, {
            owner: { kind: 'account', accountId: row.accountId }, ownerAccountId: row.accountId,
            canManageGrants: owner, canDelete: owner, level: row.accountId === input.actorAccountId ? 'owner' : 'view', encryptionMode: mode.status === 'ready' ? mode.mode : null },
        undefined, currentRecipient);
        if (!header.ok) return header;
        const body = await readPinnedArtifactBodyInTx(tx, row, content.contentBodyVersion);
        if (!body) return { ok: false, error: 'artifact_content_unavailable', ownerAccountId: row.accountId };
        const read = input.projection === 'headers' ? projectArtifactRevisionMetadata(header.artifact, body) : projectArtifactBody(header.artifact, body);
        if (!read.ok) return read;
        const publication = await tx.publicSessionShare.findUnique({ where: { artifactId: row.id }, select: { expiresAt: true } });
        return { ok: true, artifact: { ...read.artifact, publicAudience: projectArtifactPublicAudience(publication, row.signedInLink !== null) } };
    }
    const row = await tx.artifact.findFirst({ where: artifactAddress(input.artifactId), select: {
        ...artifactReadAdmissionSelect(input.actorAccountId), body: input.projection !== 'headers', bodyVersion: true, provenance: true,
    } });
    if (!row) return { ok: false, error: "artifact_not_found" };
    const admitted = (await withArtifactAccessFactsInTx(tx, [row], input.actorAccountId, input.projectSourceId, undefined, input.authentication))[0]!;
    if (input.requireProjectSourceReference && !admitted.projectSourceContentReference) {
        return { ok: false, error: 'artifact_not_found' };
    }
    const read = await readArtifactAdmittedRowForCallerInTx(tx, input, admitted);
    if (read.ok) captureArtifactHistoryWriterBasis(admitted, read.artifact, input.captureHistoryWriterBasis, input.historyWriterPurpose);
    return read;
}

function readArtifactAdmittedRowForCallerInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string; projection?: never; pinnedContent?: DeploymentArtifactContentReferenceV1;
}>, row: ArtifactPageReadRow & Readonly<{ projectSourceContentReference?: ProjectSourceContentReference }>, access?: ArtifactAccess): Promise<ArtifactFullReadResult>;
function readArtifactAdmittedRowForCallerInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string; projection?: 'headers'; pinnedContent?: DeploymentArtifactContentReferenceV1;
}>, row: ArtifactPageReadRow & Readonly<{ projectSourceContentReference?: ProjectSourceContentReference }>, access?: ArtifactAccess): Promise<Readonly<{ ok: true; artifact: ArtifactListItemForCaller }> | ArtifactReadFailure>;
async function readArtifactAdmittedRowForCallerInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string; projection?: 'headers'; pinnedContent?: DeploymentArtifactContentReferenceV1;
}>, row: ArtifactPageReadRow & Readonly<{ projectSourceContentReference?: ProjectSourceContentReference }>, access?: ArtifactAccess): Promise<Readonly<{ ok: true; artifact: ArtifactListItemForCaller }> | ArtifactReadFailure> {
    const admittedAccess = access ?? resolveArtifactAccessFromFacts(row, input.actorAccountId);
    if (!admittedAccess) return artifactWithheld(row, input.actorAccountId);
    const header = projectArtifactAdmittedHeader(row, input.actorAccountId, undefined, admittedAccess);
    if (!header.ok) {
        if (header.reason === undefined && admittedAccess.level !== 'owner' && admittedAccess.encryptionMode === 'e2ee') {
            // Existing recipient-ready reads already have a usable envelope. A refused exact read
            // may lack the envelope row entirely, so classify it using the recipient's persisted mode.
            const recipient = await tx.account.findUnique({ where: { id: input.actorAccountId }, select: { encryptionMode: true } });
            const mode = recipient && resolveEffectiveAccountEncryptionModeFromAccountRow(recipient);
            if (mode?.status === 'ready' && mode.mode === 'plain') return { ...header, reason: 'plain_account' };
            if (!projectArtifactCallerKey(row, input.actorAccountId, admittedAccess, undefined, row.currentRecipient)) {
                return { ...header, reason: 'key_not_held' };
            }
        }
        return header;
    }
    if (row.projectSourceContentReference && !matchesProjectSourceContentRevision(row.projectSourceContentReference, 'body', row.bodyVersion)) {
        return { ok: false, error: 'artifact_content_unavailable', ownerAccountId: row.accountId,
            ...(row.kind === PROJECT_SETUP_ARTIFACT_STORED_KIND_V1 ? { reason: PROJECT_SETUP_REVIEW_UNAVAILABLE_V1 } : {}) };
    }
    // A retained content pin selects the version after ordinary Artifact access grants the read.
    const pin = input.pinnedContent;
    if (pin && (pin.contentArtifactId !== row.id || pin.contentHeaderVersion !== row.headerVersion)) {
        return { ok: false, error: 'artifact_content_unavailable', ownerAccountId: row.accountId };
    }
    const body = pin ? await readPinnedArtifactBodyInTx(tx, row, pin.contentBodyVersion) : row;
    if (!body) return { ok: false, error: 'artifact_content_unavailable', ownerAccountId: row.accountId };
    // The row names the writer of its current body only.
    const facts = body.bodyVersion === row.bodyVersion ? header.artifact : { ...header.artifact, bodyWrittenBy: undefined };
    const read = input.projection === 'headers' ? projectArtifactRevisionMetadata(facts, body) : projectArtifactBody(facts, body);
    if (!read.ok) return read;
    const publication = await tx.publicSessionShare.findUnique({ where: { artifactId: input.artifactId }, select: { expiresAt: true } });
    const openLinkedSources = await readOpenLinkedPublicationSourcesInTx(tx, input.actorAccountId, [row]);
    return { ok: true, artifact: { ...read.artifact,
        ...projectArtifactPublicLinkReadFacts(publication, row.signedInLink !== null, openLinkedSources.get(row.id)) } };
}

/**
 * Recipient custody of a committed update's publication: one bodyless read of the row
 * with its whole audience's grants and envelopes, admitted per recipient by the same
 * access, header and revision-metadata projections as a read. A member of the
 * audience without readable content gets a change hint but no socket payload.
 */
export async function readArtifactRecipientPublicationsInTx(tx: Tx, input: Readonly<{
    artifactId: string;
}>): Promise<Readonly<{
    accountIds: readonly string[];
    publications: ReadonlyMap<string, Pick<ArtifactListItemForCaller, 'provenance' | 'provenanceDataEncryptionKey'>>;
}>> {
    const rows = await readArtifactHintPublicationsInTx(tx, [input.artifactId]);
    return rows.get(input.artifactId) ?? { accountIds: [], publications: new Map() };
}

/** Resolve post-write recipient admission from one header-only capture for the requested set. */
export async function readArtifactHintPublicationsInTx(tx: Tx, artifactIds: readonly string[]) {
    const rows = await readArtifactBatchRowsInTx(tx, undefined, artifactIds, false, true);
    const covered = rows.map(row => ({ row, accountIds: resolveArtifactOwnerAudienceFromFacts(row) }));
    const current = await readCurrentAccountResourceRecipientsInTx(tx, covered.flatMap(({ row, accountIds }) => {
        const audience = new Set(accountIds);
        return row.keyEnvelopes.filter(key => artifactEnvelopeUsesAccountRecipient(key) && audience.has(key.recipientAccountId))
            .map(key => key.recipientAccountId);
    }));
    return new Map(covered.map(({ row, accountIds }) => {
        const publications = new Map<string, Pick<ArtifactListItemForCaller, 'provenance' | 'provenanceDataEncryptionKey'>>();
        for (const accountId of accountIds) {
            const header = projectArtifactAdmittedHeader({ ...row, currentRecipient: current.get(accountId) }, accountId);
            const read = header.ok ? projectArtifactRevisionMetadata(header.artifact, row) : header;
            if (read.ok) publications.set(accountId, { provenance: read.artifact.provenance,
                provenanceDataEncryptionKey: read.artifact.provenanceDataEncryptionKey });
        }
        return [row.id, { accountIds, publications }] as const;
    }));
}

/** Batched quote admission uses exact ids and the same body, mode and recipient-key projections as an opened Artifact. */
export async function readArtifactContentAvailabilityForCallerInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication; artifactIds: readonly string[];
}>): Promise<ReadonlySet<string>> {
    const readable = new Set<string>();
    const readRows = (ids: readonly string[]) => tx.artifact.findMany({ where: { id: { in: [...ids] }, ...artifactVisibleWhere }, select: {
        ...artifactReadAdmissionSelect(input.actorAccountId), body: true, bodyVersion: true, provenance: true,
    } });
    const rows: Awaited<ReturnType<typeof readRows>> = [];
    for (const ids of portableQueryChunks({ values: [...new Set(input.artifactIds)], bindingsPerValue: 1, fixedBindings: 2 })) {
        rows.push(...await readRows(ids));
    }
    for (const row of await withArtifactAccessFactsInTx(tx, rows, input.actorAccountId, undefined, undefined, input.authentication)) {
        const header = projectArtifactAdmittedHeader(row, input.actorAccountId);
        if (header.ok && projectArtifactBody(header.artifact, row).ok) readable.add(row.id);
    }
    return readable;
}

export async function readArtifactForCaller(input: Readonly<{ actorAccountId: string; authentication?: SessionAccessAuthentication; artifactId: string;
    admittedContent?: ArtifactContentReadAdmission; projectSourceId?: string; requireProjectSourceReference?: boolean;
    includeSharedWithOthers?: boolean }>): Promise<ArtifactFullReadResult> {
    return await captureReadSnapshot<ArtifactFullReadResult>(async tx => {
        const read = await readArtifactForCallerInTx(tx, input);
        if (!read.ok || !input.includeSharedWithOthers) return read;
        const projected = await readArtifactOwnerAudienceProjectionInTx(tx, input.actorAccountId, [read.artifact]);
        return { ok: true, artifact: withArtifactOwnerAudienceProjection(read.artifact, projected) };
    }, { transactionClass: "artifact-read" });
}

export function artifactRecipientEnvelopesSelect(actorAccountId?: string) {
    return { ...(actorAccountId === undefined ? {} : { where: { recipientAccountId: actorAccountId } }), select: {
        recipientAccountId: true,
        encryptedDataKey: true, recipientContentPublicKeyFingerprint: true, recipient: { select: RECIPIENT_READINESS_SELECT },
        encryptedProvenanceDataKey: true,
    } } as const;
}

function artifactRecipientReadSelect(actorAccountId?: string) {
    return { accountId: true, account: { select: { encryptionMode: true, ...ACCOUNT_DISPLAY_PROFILE_SELECT } }, ...headerContentSelect,
        signedInLink: { select: { artifactId: true } }, keyEnvelopes: artifactRecipientEnvelopesSelect(actorAccountId) } as const;
}

function artifactReadAdmissionSelect(actorAccountId?: string) {
    const facts = artifactAccessFactsSelect(actorAccountId);
    return { ...facts, ...artifactRecipientReadSelect(actorAccountId), bodyWrittenBy: true, writtenByOthers: true } as const;
}

type ArtifactRecipientKeys = Prisma.ArtifactGetPayload<{
    select: { accountId: true; keyEnvelopes: ReturnType<typeof artifactRecipientEnvelopesSelect> };
}>;
type ArtifactRecipientHeader = StoredArtifactHeader & ArtifactRecipientKeys;

/** The caller's own copy of the Artifact's key, for an access its owner already decided. */
function projectArtifactCallerKey(row: ArtifactRecipientKeys & Pick<StoredArtifactHeader, 'dataEncryptionKey'>, actorAccountId: string, access: ArtifactAccess,
    recipientReadiness?: AccountRecipientEnvelopeReadiness,
    currentRecipient?: CurrentAccountResourceRecipient): Uint8Array<ArrayBuffer> | null {
    if (access.encryptionMode === 'plain' || (access.owner.kind === 'account' && access.level === 'owner')) return new Uint8Array(row.dataEncryptionKey);
    const envelope = row.keyEnvelopes.find(envelope => envelope.recipientAccountId === actorAccountId);
    return envelope ? projectRecipientEnvelope(envelope.recipient, envelope,
        recipientReadiness ?? deriveAccountRecipientEnvelopeReadinessFromRow(envelope.recipient), currentRecipient,
        artifactRecipientEnvelopeSuite(access.owner.kind === 'team', row.dataEncryptionKey)) : null;
}

/** The caller's own key copies of encrypted Artifacts they were just admitted to. Content that is sealed with an Artifact's key travels with it. */
export async function readArtifactCallerKeysInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; access: ReadonlyMap<string, ArtifactAccess>;
}>): Promise<ReadonlyMap<string, Uint8Array>> {
    const ids = [...input.access].flatMap(([id, access]) => access.encryptionMode === 'e2ee' ? [id] : []);
    const keys = new Map<string, Uint8Array>();
    const readRows = (chunk: readonly string[]) => tx.artifact.findMany({ where: { id: { in: [...chunk] } }, select: {
        id: true, accountId: true, dataEncryptionKey: true, keyEnvelopes: artifactRecipientEnvelopesSelect(input.actorAccountId) } });
    const rows: Awaited<ReturnType<typeof readRows>> = [];
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 1 })) rows.push(...await readRows(chunk));
    const recipient = rows.some(row => row.keyEnvelopes.some(artifactEnvelopeUsesAccountRecipient))
        ? (await readCurrentAccountResourceRecipientsInTx(tx, [input.actorAccountId])).get(input.actorAccountId) : undefined;
    for (const row of rows) {
        const key = projectArtifactCallerKey(row, input.actorAccountId, input.access.get(row.id)!, undefined, recipient);
        if (key) keys.set(row.id, key);
    }
    return keys;
}

function projectArtifactRecipientHeader(row: ArtifactRecipientHeader, actorAccountId: string, access: ArtifactAccess,
    recipientReadiness?: AccountRecipientEnvelopeReadiness,
    currentRecipient?: CurrentAccountResourceRecipient): ArtifactHeaderReadResult {
    const envelope = row.keyEnvelopes.find(envelope => envelope.recipientAccountId === actorAccountId);
    const readiness = envelope ? recipientReadiness ?? deriveAccountRecipientEnvelopeReadinessFromRow(envelope.recipient) : undefined;
    const teamOwned = access.owner.kind === 'team';
    const key = projectArtifactCallerKey(row, actorAccountId, access, readiness, currentRecipient);
    const privateKey = access.encryptionMode === 'plain' || !access.canManageGrants ? null
        : !teamOwned && access.level === 'owner' ? row.provenanceDataEncryptionKey ? new Uint8Array(row.provenanceDataEncryptionKey) : null
        : envelope?.encryptedProvenanceDataKey ? projectRecipientEnvelope(envelope.recipient,
            { ...envelope, encryptedDataKey: envelope.encryptedProvenanceDataKey }, readiness, currentRecipient,
            artifactRecipientEnvelopeSuite(access.owner.kind === 'team', row.dataEncryptionKey)) : null;
    return projectArtifactHeader(row, access, key, privateKey);
}

function projectArtifactHeaderForRecipient(row: Prisma.ArtifactGetPayload<{ select: ReturnType<typeof artifactRecipientReadSelect> }>
    & Readonly<{ ownerTeam?: { name: string } | null }>,
    actorAccountId: string, access: ArtifactAccess, recipientReadiness?: AccountRecipientEnvelopeReadiness,
    currentRecipient?: CurrentAccountResourceRecipient): ArtifactHeaderReadResult {
    const projected = projectArtifactRecipientHeader(row, actorAccountId, access, recipientReadiness, currentRecipient);
    if (!projected.ok) return projected;
    const ownerMode = access.owner.kind === 'account' && row.account
        ? resolveEffectiveAccountEncryptionModeFromAccountRow(row.account)
        : null;
    return { ok: true, artifact: {
        ...projected.artifact,
        ownerDisplayName: projectArtifactOwnerDisplayName(row, access),
        ...(ownerMode?.status === 'ready' ? { ownerEncryptionMode: ownerMode.mode } : {}),
    } };
}

/** A fenced write consumes the editor grant and validates the caller's key against the captured header. */
export async function readAdmittedArtifactEditorHeadersInTx(tx: Tx, actorAccountId: string,
    rows: readonly (ArtifactRecipientHeader & Readonly<{ bodyVersion: number; provenance: Uint8Array | null }>)[],
    access: ReadonlyMap<string, ArtifactAccess | null>,
): Promise<ReadonlyMap<string, ArtifactHeaderForCaller>> {
    const editors = rows.flatMap(row => {
        const grant = access.get(row.id);
        return grant && row.accountId !== actorAccountId && hasResourceAccessLevelV1(grant.level, 'edit') ? [{ row, grant }] : [];
    });
    const recipient = editors.some(({ row }) => row.keyEnvelopes.some(artifactEnvelopeUsesAccountRecipient))
        ? (await readCurrentAccountResourceRecipientsInTx(tx, [actorAccountId])).get(actorAccountId) : undefined;
    const readable = new Map<string, ArtifactHeaderForCaller>();
    for (const { row, grant } of editors) {
        const header = projectArtifactRecipientHeader(row, actorAccountId, grant, undefined, recipient);
        if (header.ok && projectArtifactRevisionMetadata(header.artifact, row).ok) readable.set(row.id, header.artifact);
    }
    return readable;
}

/** Answers a caller only whether the current body is their own; who else wrote it stays unsaid. */
export function projectArtifactBodyWriter(row: Readonly<{ bodyWrittenBy: string | null }>, callerAccountId: string): Pick<ArtifactForCaller, 'bodyWrittenBy'> {
    return row.bodyWrittenBy === callerAccountId ? { bodyWrittenBy: callerAccountId } : {};
}

function projectArtifactAdmittedHeader(row: Prisma.ArtifactGetPayload<{ select: ReturnType<typeof artifactReadAdmissionSelect> }>
    & Pick<ArtifactAccessFacts, 'sourceReaderAccounts' | 'hostedDeploymentContent'> & Readonly<{ projectSourceContentReference?: ProjectSourceContentReference; currentRecipient?: CurrentAccountResourceRecipient }>, actorAccountId: string,
    recipientReadiness?: AccountRecipientEnvelopeReadiness, admittedAccess?: ArtifactAccess): ArtifactHeaderReadResult {
    const access = admittedAccess ?? resolveArtifactAccessFromFacts(row, actorAccountId);
    if (!access) return { ok: false, error: 'artifact_not_found' };
    if (row.projectSourceContentReference && !matchesProjectSourceContentRevision(row.projectSourceContentReference, 'header', row.headerVersion)) {
        return { ok: false, error: 'artifact_content_unavailable', ownerAccountId: row.accountId,
            ...(row.kind === PROJECT_SETUP_ARTIFACT_STORED_KIND_V1 ? { reason: PROJECT_SETUP_REVIEW_UNAVAILABLE_V1 } : {}) };
    }
    const read = projectArtifactHeaderForRecipient(row, actorAccountId, access, recipientReadiness, row.currentRecipient);
    return read.ok ? { ok: true, artifact: { ...read.artifact, ...projectArtifactBodyWriter(row, actorAccountId),
        sharedTeamIds: resolveResourceGrantTeamIdsFromFacts(artifactGrantContributionFacts(row), actorAccountId) } } : read;
}

type ArtifactPageReadRow = Prisma.ArtifactGetPayload<{ select: ReturnType<typeof artifactReadAdmissionSelect> }>
    & Pick<ArtifactAccessFacts, 'sourceReaderAccounts' | 'hostedDeploymentContent'>
    & Readonly<{ body: Uint8Array; bodyVersion: number; provenance: Uint8Array | null; currentRecipient?: CurrentAccountResourceRecipient }>;

/** A page row consumes the ordinary Artifact admission and content projection. */
function projectArtifactPageReadRow(row: ArtifactPageReadRow, actorAccountId: string,
    publication: Parameters<typeof projectArtifactPublicAudience>[0], linkedPublicationSource: LinkedPublicationSource | undefined): ArtifactFullReadResult {
    const header = projectArtifactAdmittedHeader(row, actorAccountId);
    if (!header.ok) return header;
    const read = projectArtifactBody(header.artifact, row);
    return read.ok ? { ok: true, artifact: { ...read.artifact,
        ...projectArtifactPublicLinkReadFacts(publication, row.signedInLink !== null, linkedPublicationSource) } } : read;
}

const browserNonListedStoredKinds = ARTIFACT_BROWSER_NON_LISTED_KINDS_V1.flatMap(kind =>
    ArtifactCoarseKindV1Schema.options.map(coarse => `v1:${coarse}:${kind}`));

const browserNonListedNoticePrefixes = ArtifactCoarseKindV1Schema.options.map(coarse =>
    `v1:${coarse}:${DEPLOYMENT_NOTICE_INDEXED_KIND_PREFIX_V1}`);
const approvalKindWhere: Prisma.ArtifactWhereInput = { OR: [
    { kind: { in: approvalStoredKinds } },
    ...approvalStoredKindPrefixes.map(prefix => ({ kind: { startsWith: prefix } })),
] };

function artifactApprovalSelectionWhere(input: Readonly<{ approvalStates?: readonly ApprovalArtifactStateV1[]; approvalSessionIds?: readonly string[] }>): Prisma.ArtifactWhereInput[] {
    return [
        ...(input.approvalSessionIds === undefined ? [] : [{ approvalSessionId: { in: [...input.approvalSessionIds] } }]),
        ...(input.approvalStates === undefined ? [] : [{ OR: [
            { NOT: approvalKindWhere }, { approvalState: { in: [...new Set(input.approvalStates)] } },
        ] }]),
    ];
}

function artifactListFixedBindings(input: Parameters<typeof listArtifactHeadersForCallerInTx>[1]): number {
    // Access/lifecycle/recipient/keyset/LIMIT operands, at most one page of
    // merged received positions, then the optional selectors.
    return 4 + 5 + 4 + 4 + 2 + input.limit + (input.ownerAccountId === undefined ? 0 : 1) + (input.audience === 'received' ? 1 : 0)
        + Number(input.sharedFolderId !== undefined) + (input.kind === undefined || input.kind === null ? 0 : 2)
        + (input.browserListed ? browserNonListedStoredKinds.length + browserNonListedNoticePrefixes.length : 0)
        + (input.approvalStates === undefined ? 0
            : approvalStoredKinds.length + ArtifactCoarseKindV1Schema.options.length + new Set(input.approvalStates).size)
        + (input.kinds?.includes(APPROVAL_ARTIFACT_KINDS_V1.builtIn) ? ArtifactCoarseKindV1Schema.options.length : 0);
}

async function resolveArtifactListCandidateAccessInTx(tx: Tx, input: ArtifactListInput) {
    if (input.sharedWithTeamId === undefined) {
        const admittedFolder = await admitArtifactListFolderInTx(tx, input.actorAccountId, input.sharedFolderId);
        const access = admittedFolder
            ? { ...readArtifactCandidateAccess(input.actorAccountId), folderIds: [admittedFolder[0].id], admittedFolder }
            : await readArtifactCandidateAccessInTx(tx, input.actorAccountId);
        return { kind: 'ordinary' as const, access };
    }
    const scope = await resolveTeamArtifactScopeInTx(tx, { ...input, sharedWithTeamId: input.sharedWithTeamId });
    if (!scope.ok) throw Object.assign(new Error(scope.error), { code: scope.error });
    return { kind: 'team' as const, scope };
}

type ArtifactListCandidateAccess = Awaited<ReturnType<typeof resolveArtifactListCandidateAccessInTx>>;

const compareArtifactPagePositions = (left: Readonly<{ id: string; updatedAt: Date }>, right: Readonly<{ id: string; updatedAt: Date }>) =>
    right.updatedAt.getTime() - left.updatedAt.getTime() || (left.id < right.id ? 1 : left.id > right.id ? -1 : 0);

function mergeArtifactHeaderPages(rows: readonly ArtifactInventoryItemForCaller[], limit: number): ArtifactInventoryItemForCaller[] {
    return mergeResourceGrantArmPages([rows], compareArtifactPagePositions, limit);
}

/** The access arms a selection can match: owner filters and the received audience exclude whole arms. */
function selectArtifactCandidateArms(access: ArtifactCandidateAccess, input: Readonly<{
    actorAccountId: string; ownerAccountId?: string; audience?: 'received';
}>): ArtifactCandidateAccess {
    const ownedOnly = input.ownerAccountId === input.actorAccountId;
    return { owned: input.audience === 'received' || (input.ownerAccountId !== undefined && !ownedOnly) ? null : access.owned,
        received: ownedOnly ? [] : access.received,
        ...(ownedOnly ? {} : { actorAccountId: access.actorAccountId, folderIds: access.folderIds }) };
}

/**
 * The candidate scope of one ordered page. One arm pages directly. Otherwise each
 * received arm contributes its own page-sized keyset positions under the same
 * selection, and the page reads the owner index plus at most `limit` merged ids:
 * the first `limit` rows of the union lie within that set.
 */
async function readArtifactCandidatePageScopeInTx(tx: Tx, access: ArtifactCandidateAccess,
    where: Prisma.ArtifactWhereInput, conditions: readonly Prisma.ArtifactWhereInput[], limit: number,
    positionSelection?: ArtifactCandidateSql): Promise<Prisma.ArtifactWhereInput | null> {
    if (access.actorAccountId === undefined && access.received.length === 0) return access.owned;
    if (access.actorAccountId === undefined && access.owned === null && access.received.length === 1) return access.received[0]!;
    const armPages: Array<Array<{ id: string; updatedAt: Date }>> = [];
    if (access.actorAccountId !== undefined && positionSelection !== undefined) {
        const { sql, identifier: name, column, table, visible } = artifactSqlColumns();
        // Keep each arm's native order and LIMIT before the existing cross-arm merge.
        for (const source of artifactReceivedArtifactIdSources(access.actorAccountId, undefined, false)) {
            const rows = await tx.$queryRaw<{ id: string; updatedAt: Date | bigint | number | string }[]>(sql.sql`
                SELECT DISTINCT ${column('id')}, ${column('updatedAt')}
                FROM (${source}) candidates CROSS JOIN ${table}
                WHERE ${column('id')} = candidates.${name('artifactId')}
                    AND ${receivedArtifactOwnerSqlPredicate(access.actorAccountId)} AND ${positionSelection} AND ${visible}
                ORDER BY ${column('updatedAt')} DESC, ${column('id')} DESC LIMIT ${limit}`);
            armPages.push(rows.map(row => ({ id: row.id, updatedAt: new Date(storedDateTimestamp(row.updatedAt)) })));
        }
    }
    for (const arm of access.received) {
        armPages.push(await tx.artifact.findMany({
            where: { ...where, AND: [...conditions, arm] }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: limit,
            select: { id: true, updatedAt: true },
        }));
    }
    const positions = mergeResourceGrantArmPages(armPages, compareArtifactPagePositions, limit);
    const received: Prisma.ArtifactWhereInput | null = positions.length === 0 ? null : { id: { in: positions.map(row => row.id) } };
    return access.owned === null ? received : received === null ? access.owned : { OR: [access.owned, received] };
}

type ArtifactListInput = Readonly<{
    actorAccountId: string; limit: number; cursor: Readonly<{ updatedAt: Date; id: string }> | null;
    sharedWithTeamId?: string;
    sharedFolderId?: string;
    teamResourceKind?: ArtifactTeamResourceKindV1;
    authentication?: Partial<TeamOperationAuthenticationContext>;
    credential?: SessionAccessAuthentication;
    includeBody?: boolean;
    includeBinaryBodyPresence?: boolean;
    captureAcceptanceBasis?: (id: string, basis: ArtifactHistoryWriterBasis) => void;
    audience?: 'received';
    ownerAccountId?: string;
    kind?: ArtifactCoarseKindV1 | null;
    kinds?: readonly string[];
    approvalStates?: readonly ApprovalArtifactStateV1[];
    approvalSessionIds?: readonly string[];
    browserListed?: true;
    unclassified?: boolean | 'coarse' | 'approval';
}>;

/** Batch list projection preserves the endpoint's existing keyset and page size without per-row queries. */
export async function listArtifactHeadersForCallerInTx(tx: Tx, input: ArtifactListInput,
    candidateAccess?: ArtifactListCandidateAccess): Promise<ArtifactInventoryItemForCaller[]> {
    if (input.approvalSessionIds?.length === 0 && input.sharedFolderId === undefined) return [];
    const candidate = candidateAccess ?? await resolveArtifactListCandidateAccessInTx(tx, input);
    if (input.approvalSessionIds?.length === 0) return [];
    if (candidate.kind === 'ordinary') return listArtifactHeaderWithAccessInTx(tx, input, candidate.access);

    const items: ArtifactInventoryItemForCaller[] = [];
    let cursor = input.cursor;
    while (items.length < input.limit) {
        const window = { ...input, cursor, limit: input.limit - items.length };
        const positions = await readTeamArtifactPagePositionsInTx(tx, candidate.scope, window);
        if (positions.length === 0) break;
        const ids = positions.map(position => position.id);
        const access: ArtifactCandidateAccess = {
            owned: null, received: [{ id: { in: ids } }], disjointReceivedBindings: ids.length,
            admittedFolder: candidate.scope.admittedFolder,
        };
        const scopes = new Map(positions.map(position => [position.id, position.sharingScope]));
        const rows = await listArtifactHeaderWithAccessInTx(tx, window, access, ids);
        items.push(...rows.map(item => ({ ...item, sharedWithTeamScope: scopes.get(item.id) })));
        if (positions.length < window.limit) break;
        cursor = positions.at(-1)!;
    }
    return items;
}

async function listArtifactHeaderWithAccessInTx(tx: Tx, input: ArtifactListInput, access: ArtifactCandidateAccess,
    teamPageIds?: readonly string[]): Promise<ArtifactInventoryItemForCaller[]> {
    if (input.approvalSessionIds !== undefined && !input.unclassified) {
        const selected: ArtifactInventoryItemForCaller[] = [];
        // Both sets can be unbounded. Reserve an equal bind share for kinds when
        // present; each physical query still uses the canonical portable ceiling.
        for (const sessionIds of portableQueryChunks({ values: [...new Set(input.approvalSessionIds)],
            bindingsPerValue: 1 + Number(input.kinds !== undefined) + Number(!!access.folderIds?.length),
            fixedBindings: artifactListFixedBindings(input) + (access.disjointReceivedBindings ?? 0) })) {
            selected.push(...await listArtifactHeaderQueryInTx(tx, { ...input, approvalSessionIds: sessionIds }, access, teamPageIds));
        }
        return mergeArtifactHeaderPages(selected, input.limit);
    }
    return listArtifactHeaderQueryInTx(tx, input, access, teamPageIds);
}

function artifactKindPatternsSql(exact: readonly string[], prefixes: readonly string[]) {
    const { sql, column } = artifactSqlColumns();
    const matches = [artifactCandidateKindsSql(exact),
        ...prefixes.map(prefix => sql.sql`${column('kind')} LIKE ${`${prefix}%`}`)];
    return sql.sql`(${sql.join(matches, ' OR ')})`;
}

function artifactUnclassifiedSql(coarseOnly: boolean, includeApprovalState = true) {
    const { sql, column } = artifactSqlColumns();
    const kind = column('kind');
    if (coarseOnly) return sql.sql`${kind} IS NULL`;
    const approval = includeApprovalState ? sql.sql`
        OR (${column('approvalState')} IS NULL AND ${artifactKindPatternsSql(approvalStoredKinds, approvalStoredKindPrefixes)})` : sql.empty;
    return sql.sql`(${artifactCandidateKindsSql(ArtifactCoarseKindV1Schema.options, true)} ${approval})`;
}

function artifactPositionSelectionSql(input: ArtifactListInput, cursor: ArtifactListInput['cursor'], selection: ArtifactCandidateSql) {
    const { sql, dialect, column } = artifactSqlColumns();
    const updatedAt = column('updatedAt');
    const states = input.approvalStates === undefined ? undefined : [...new Set(input.approvalStates)];
    const approvalState = states?.length ? sql.sql`${column('approvalState')} IN (${sql.join(states)})` : sql.sql`FALSE`;
    return sql.sql`(${selection})
        ${input.ownerAccountId === undefined ? sql.empty : sql.sql`AND ${column('accountId')} = ${input.ownerAccountId}`}
        ${input.sharedFolderId === undefined ? sql.empty : sql.sql`AND ${column('sharedFolderId')} = ${input.sharedFolderId}`}
        ${input.unclassified || input.approvalSessionIds === undefined ? sql.empty
            : sql.sql`AND ${column('approvalSessionId')} IN (${sql.join([...input.approvalSessionIds])})`}
        ${input.unclassified || states === undefined ? sql.empty
            : sql.sql`AND (NOT ${artifactKindPatternsSql(approvalStoredKinds, approvalStoredKindPrefixes)} OR ${approvalState})`}
        ${cursor ? sql.sql`AND (${updatedAt} < ${sqlTimestampParam(sql, dialect, cursor.updatedAt)}
            OR (${updatedAt} = ${sqlTimestampParam(sql, dialect, cursor.updatedAt)} AND ${column('id')} < ${cursor.id}))` : sql.empty}`;
}

async function listArtifactHeaderQueryInTx(tx: Tx, input: Parameters<typeof listArtifactHeadersForCallerInTx>[1],
    candidateAccess: ArtifactCandidateAccess, teamPageIds?: readonly string[]): Promise<ArtifactInventoryItemForCaller[]> {
    if (input.browserListed) {
        // MySQL's retained text collation folds unknown case/accent/space variants.
        // Byte-exact candidate paging preserves the kind policy's ordinary documents.
        if (getDbProviderFromEnv(process.env, 'postgres') === 'mysql') return listBrowserArtifactHeadersMysqlInTx(tx, input, candidateAccess, teamPageIds);
        const { sql, column } = artifactSqlColumns();
        return listArtifactHeaderSelectionInTx(tx, input, candidateAccess, { OR: [
            { kind: null }, { AND: [{ kind: { notIn: browserNonListedStoredKinds } },
                { NOT: { OR: browserNonListedNoticePrefixes.map(prefix => ({ kind: { startsWith: prefix } })) } }] },
        ] }, sql.sql`${column('kind')} IS NULL OR NOT ${artifactKindPatternsSql(browserNonListedStoredKinds, browserNonListedNoticePrefixes)}`);
    }
    if (input.kinds !== undefined) {
        // Exact strings use indexed equality over every existing family. Chunk at
        // the DB transport boundary, merging only selected page-sized projections.
        const exactKinds = new Set(input.kinds);
        const values = [...exactKinds].flatMap(kind => ArtifactCoarseKindV1Schema.options.map(coarse => `v1:${coarse}:${kind}`));
        const selected: ArtifactInventoryItemForCaller[] = [];
        const annotatedParents = new Set([...exactKinds].filter(artifactKindHasIndexedChildrenV1)
            .flatMap(kind => ArtifactCoarseKindV1Schema.options.map(coarse => `v1:${coarse}:${kind}`)));
        for (const kinds of portableQueryChunks({ values, bindingsPerValue: (annotatedParents.size === 0 ? 1 : 2) * (candidateAccess.folderIds?.length ? 2 : 1),
            fixedBindings: artifactListFixedBindings(input) + (candidateAccess.disjointReceivedBindings ?? 0)
                + (input.approvalSessionIds?.length ?? 0) })) {
            const annotations = kinds.filter(kind => annotatedParents.has(kind));
            selected.push(...await listArtifactHeaderSelectionInTx(tx, input, candidateAccess, { OR: [
                { kind: { in: [...kinds] } }, ...annotations.map(kind => ({ kind: { startsWith: `${kind}#` } })),
            ] }, artifactKindPatternsSql(kinds, annotations.map(kind => `${kind}#`)), new Set(kinds), annotations, kinds.length + annotations.length));
        }
        return mergeArtifactHeaderPages(selected, input.limit);
    }
    const selection: Prisma.ArtifactWhereInput = input.unclassified
        ? artifactUnclassifiedWhere(input.unclassified === 'coarse')
        : input.kind === null ? { kind: null }
            : input.kind === undefined ? {} : { OR: [{ kind: input.kind }, { kind: { startsWith: `v1:${input.kind}:` } }] };
    const { sql, column } = artifactSqlColumns();
    const positionSelection = input.unclassified ? artifactUnclassifiedSql(input.unclassified === 'coarse')
        : input.kind === null ? sql.sql`${column('kind')} IS NULL` : input.kind === undefined ? sql.sql`TRUE`
            : artifactKindPatternsSql([input.kind], [`v1:${input.kind}:`]);
    return listArtifactHeaderSelectionInTx(tx, input, candidateAccess, selection, positionSelection);
}

/** Only page-sized identities cross the MySQL bytewise-query/Prisma-content boundary. */
async function listBrowserArtifactHeadersMysqlInTx(tx: Tx, input: Parameters<typeof listArtifactHeadersForCallerInTx>[1],
    candidateAccess: ArtifactCandidateAccess, teamPageIds?: readonly string[]): Promise<ArtifactInventoryItemForCaller[]> {
    const sql = prismaRuntime.sql;
    const { identifier: name, column, table } = artifactSqlColumns();
    const candidate = selectArtifactCandidateArms(candidateAccess, input);
    const receivedSources = candidate.actorAccountId === undefined ? []
        : artifactReceivedArtifactIdSources(input.actorAccountId,
            artifactCandidateFolderIdsSql(input.actorAccountId, candidateAccess.admittedFolder), true);
    const owned = candidate.owned === null ? []
        : [sql`SELECT ${column('id')} FROM ${table} WHERE ${column('accountId')} = ${input.actorAccountId}`];
    const sources = [...owned, ...receivedSources];
    if (!teamPageIds && sources.length === 0) return [];
    const access = teamPageIds ? sql`a.${name('id')} IN (${prismaRuntime.join([...teamPageIds])})`
        : sql`a.${name('id')} IN (${prismaRuntime.join(sources, ' UNION ALL ')})`;
    const listed = browserNonListedStoredKinds.length === 0 ? sql`TRUE`
        : sql`(a.\`kind\` IS NULL OR CAST(a.\`kind\` AS BINARY) NOT IN
            (${prismaRuntime.join(browserNonListedStoredKinds.map(kind => sql`CAST(${kind} AS BINARY)`))}))`;
    const noticePrefixes = prismaRuntime.join(browserNonListedNoticePrefixes.map(prefix =>
        sql`LEFT(CAST(a.\`kind\` AS BINARY), ${prefix.length}) = CAST(${prefix} AS BINARY)`), ' OR ');
    const result: ArtifactInventoryItemForCaller[] = [];
    let cursor = input.cursor;
    while (result.length < input.limit) {
        const positions = await tx.$queryRaw<Array<{ id: string; updatedAt: Date }>>(sql`
            SELECT a.\`id\`, a.\`updatedAt\` FROM \`Artifact\` a
            WHERE a.\`deletedAt\` IS NULL AND ${prismaRuntime.raw(artifactOrdinarySqlPredicate(true))}
                AND ${access} AND ${listed} AND (a.\`kind\` IS NULL OR NOT (${noticePrefixes}))
                ${input.audience === 'received' ? sql`AND ${receivedArtifactOwnerSqlPredicate(input.actorAccountId)}` : prismaRuntime.empty}
                ${input.ownerAccountId === undefined ? prismaRuntime.empty : sql`AND a.\`accountId\` = ${input.ownerAccountId}`}
                ${input.sharedFolderId === undefined ? prismaRuntime.empty : sql`AND a.\`sharedFolderId\` = ${input.sharedFolderId}`}
                ${cursor ? sql`AND (a.\`updatedAt\` < ${cursor.updatedAt}
                    OR (a.\`updatedAt\` = ${cursor.updatedAt} AND a.\`id\` < ${cursor.id}))` : prismaRuntime.empty}
            ORDER BY a.\`updatedAt\` DESC, a.\`id\` DESC LIMIT ${input.limit}`);
        if (positions.length === 0) break;
        const ids = positions.map(row => row.id);
        result.push(...await listArtifactHeaderSelectionInTx(tx, { ...input, cursor, limit: input.limit - result.length },
            candidateAccess, { id: { in: ids } }, sql`${column('id')} IN (${prismaRuntime.join(ids)})`));
        if (positions.length < input.limit) break;
        cursor = positions[positions.length - 1];
    }
    return result;
}

function artifactUnclassifiedWhere(coarseOnly = false, includeApprovalState = true): Prisma.ArtifactWhereInput {
    if (coarseOnly) return { kind: null };
    return { OR: [{ kind: null }, { kind: { in: [...ArtifactCoarseKindV1Schema.options] } },
        ...(includeApprovalState ? [{ AND: [approvalKindWhere, { approvalState: null }] }] : [])] };
}

async function listArtifactHeaderSelectionInTx(tx: Tx, input: Parameters<typeof listArtifactHeadersForCallerInTx>[1],
    candidateAccess: ArtifactCandidateAccess, selection: Prisma.ArtifactWhereInput, positionSelection?: ArtifactCandidateSql, storedKinds?: ReadonlySet<string>,
    annotations: readonly string[] = [], extraBindings = 0): Promise<ArtifactInventoryItemForCaller[]> {
    const result: ArtifactInventoryItemForCaller[] = [];
    const candidate = selectArtifactCandidateArms(candidateAccess, input);
    const access = { ...candidate, received: artifactReceivedCandidateArms(candidate, input.actorAccountId,
        artifactListFixedBindings(input) + (input.approvalSessionIds?.length ?? 0) + extraBindings) };
    let cursor = input.cursor;
    while (result.length < input.limit) {
        const where: Prisma.ArtifactWhereInput = { ...artifactVisibleWhere, ...selection,
            ...(input.sharedFolderId === undefined ? {} : { sharedFolderId: input.sharedFolderId }),
            ...(input.ownerAccountId === undefined ? {} : { accountId: input.ownerAccountId }) };
        const conditions: Prisma.ArtifactWhereInput[] = [
            ...(input.audience === 'received' ? [receivedArtifactOwnerWhere(input.actorAccountId)] : []),
            ...(input.unclassified ? [] : artifactApprovalSelectionWhere(input)),
            ...(cursor ? [{
                // Give an ordered index scan a starting position. The disjunction
                // still decides which IDs at the cursor timestamp are eligible.
                updatedAt: { lte: cursor.updatedAt },
                OR: [
                    { updatedAt: { lt: cursor.updatedAt } },
                    { updatedAt: cursor.updatedAt, id: { lt: cursor.id } },
                ],
            }] : []),
        ];
        const scope = await readArtifactCandidatePageScopeInTx(tx, access, where, conditions, input.limit,
            positionSelection === undefined ? undefined : artifactPositionSelectionSql(input, cursor, positionSelection));
        if (scope === null) break;
        // MySQL's browser selection supplies a page of IDs. A merged Team scope
        // is already a subset of those IDs, so hydration needs only the merged list.
        const { id: _browserPositions, ...whereWithoutPositions } = where;
        const repeatsBrowserPositions = input.browserListed && selection.id !== undefined
            && candidateAccess.disjointReceivedBindings !== undefined && access.received.length > 1;
        const rows = await tx.artifact.findMany({
            // Populated PostgreSQL inventories spend most page time JIT-compiling
            // the joined access projection before LIMIT.
            // Prisma batches these relations inside the same read snapshot.
            ...(getDbProviderFromEnv(process.env, "postgres") === "postgres" ? { relationLoadStrategy: "query" as const } : {}),
            where: { ...(repeatsBrowserPositions ? whereWithoutPositions : where), AND: [scope, ...conditions] },
            orderBy: [{ updatedAt: "desc" }, { id: "desc" }], take: input.limit, select: {
                ...artifactReadAdmissionSelect(input.actorAccountId),
                body: !input.unclassified && input.includeBody === true, bodyVersion: true, provenance: true,
                currentBlobId: input.includeBinaryBodyPresence === true,
                publicShare: { select: { expiresAt: true } },
            } });
        const openLinkedSources = await readOpenLinkedPublicationSourcesInTx(tx, input.actorAccountId, rows);
        for (const row of await withArtifactAccessFactsInTx(tx, rows, input.actorAccountId, undefined, undefined, input.credential, candidateAccess.admittedFolder)) {
            // MySQL's retained column collation is case-insensitive. Indexed SQL
            // narrows candidates; exact literal membership precedes private opening.
            if (storedKinds && (row.kind === null || (!storedKinds.has(row.kind)
                && !annotations.some(kind => row.kind?.startsWith(`${kind}#`))))) continue;
            if (input.kind !== undefined && input.kind !== null && row.kind !== input.kind
                && !row.kind?.startsWith(`v1:${input.kind}:`)) continue;
            const access = resolveArtifactAccessFromFacts(row, input.actorAccountId);
            if (!access) continue;
            const publicLinks = projectArtifactPublicLinkReadFacts(row.publicShare, row.signedInLink !== null, openLinkedSources.get(row.id));
            const read = projectArtifactAdmittedHeader(row, input.actorAccountId, undefined, access);
            const content = !read.ok ? read : input.includeBody && !input.unclassified
                ? projectArtifactBody(read.artifact, row) : projectArtifactRevisionMetadata(read.artifact, row);
            if (content.ok) {
                if (input.captureAcceptanceBasis) {
                    const capture = input.captureAcceptanceBasis;
                    captureArtifactHistoryWriterBasis(row, content.artifact, basis => capture(row.id, basis), 'acceptance');
                }
                result.push({ ...content.artifact,
                    ...(input.includeBinaryBodyPresence && row.currentBlobId != null ? { hasBinaryBody: true as const } : {}),
                    ...publicLinks });
            } else if (access.level === 'owner' || access.owner.kind === 'team'
                || input.sharedWithTeamId !== undefined || input.sharedFolderId !== undefined) {
                result.push(projectArtifactLockedHeaderForCaller(row, access, input.actorAccountId, publicLinks));
            }
            if (result.length === input.limit) return result;
        }
        if (rows.length < input.limit) break;
        const last = rows[rows.length - 1];
        cursor = { updatedAt: last.updatedAt, id: last.id };
    }
    return result;
}

/** Completeness is an access fact, never a reason to open unrelated private content.
 * Owned rows are disjoint from received arms; overlapping received arms count distinct
 * identities, which are legacy unclassified rows only. */
async function countUnclassifiedArtifactsInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; ownerAccountId?: string; audience?: 'received'; sharedFolderId?: string; coarseOnly: boolean; includeApprovalState?: boolean;
    candidateAccess: ArtifactListCandidateAccess;
}>): Promise<number> {
    const team = input.candidateAccess.kind === 'team' ? input.candidateAccess.scope : null;
    const access = input.candidateAccess.kind === 'ordinary' ? selectArtifactCandidateArms(input.candidateAccess.access, input) : null;
    if (team && input.ownerAccountId === input.actorAccountId) return 0;
    if (access && access.actorAccountId === undefined) {
        const arms = access.owned ? [access.owned] : access.received;
        let total = 0;
        for (const arm of arms) {
            total += await tx.artifact.count({ where: { ...artifactVisibleWhere,
                ...artifactUnclassifiedWhere(input.coarseOnly, input.includeApprovalState),
                ...(input.sharedFolderId === undefined ? {} : { sharedFolderId: input.sharedFolderId }),
                ...(input.ownerAccountId === undefined ? {} : { accountId: input.ownerAccountId }),
                AND: [arm, ...(input.audience === 'received' ? [receivedArtifactOwnerWhere(input.actorAccountId)] : [])],
            } });
        }
        return total;
    }

    // The ordinary three-arm scope is a semi-join: a resource with several live
    // grants counts once. Keep the owner count separate so it can use its index.
    const { sql, identifier: name, mysql } = storageSql();
    const unclassified = artifactUnclassifiedSql(input.coarseOnly, input.includeApprovalState);
    const owner = input.ownerAccountId === undefined ? sql.empty : sql.sql`AND a.${name('accountId')} = ${input.ownerAccountId}`;
    const folder = input.sharedFolderId === undefined ? sql.empty : sql.sql`AND a.${name('sharedFolderId')} = ${input.sharedFolderId}`;
    const artifact = sql.sql`${name('Artifact')} a`;
    const count = (scope: ArtifactCandidateSql, from = artifact) => sql.sql`
        SELECT COUNT(*) AS n FROM ${from}
        WHERE ${scope} ${owner} ${folder} AND a.${name('deletedAt')} IS NULL AND ${unclassified}
            AND ${sql.raw(artifactOrdinarySqlPredicate(mysql))}`;
    if (team) {
        const received = input.audience === 'received' ? sql.sql`AND ${receivedArtifactOwnerSqlPredicate(input.actorAccountId)}` : sql.empty;
        const bucket = team.bucket === undefined ? sql.empty : sql.sql`AND ${team.bucket}`;
        const [result] = await tx.$queryRaw<Array<{ n: bigint | number | string }>>(count(sql.sql`
            a.${name('id')} IN (SELECT ${name('artifactId')} FROM (${team.candidates}) candidates) ${received} ${bucket}`));
        return Number(result!.n);
    }
    const folderIds = artifactCandidateFolderIdsSql(input.actorAccountId,
        input.candidateAccess.kind === 'ordinary' ? input.candidateAccess.access.admittedFolder : undefined);
    const sources = artifactReceivedArtifactIdSources(input.actorAccountId, folderIds, true);
    const received = count(sql.sql`a.${name('id')} = candidates.${name('artifactId')}
        AND ${receivedArtifactOwnerSqlPredicate(input.actorAccountId)}`,
        sql.sql`${distinctArtifactCandidateIdsSql(sources)} CROSS JOIN ${artifact}`);
    const statement = access?.owned == null ? received : sql.sql`SELECT SUM(n) AS n FROM (
        ${count(sql.sql`a.${name('accountId')} = ${input.actorAccountId}`)} UNION ALL ${received}) coverage`;
    const [result] = await tx.$queryRaw<Array<{ n: bigint | number | string }>>(statement);
    return Number(result!.n);
}

/** The filtered page and its completeness witness share the canonical stable read snapshot. */
export async function listArtifactHeaderPageForCaller(input: Parameters<typeof listArtifactHeadersForCallerInTx>[1] & {
    includeStoredSize?: boolean;
    includeSharedWithOthers?: boolean;
    includeAcceptedVersions?: boolean;
}): Promise<{
    items: (ArtifactInventoryItemForCaller & { storedSizeBytes?: number })[]; hasUnclassified: boolean; coverage: ArtifactKindCoverageV1;
}> {
    if (input.approvalSessionIds?.length === 0 && input.sharedFolderId === undefined) {
        return { items: [], hasUnclassified: false, coverage: { status: 'complete', unclassifiedCount: 0 } };
    }
    // A named approval subject is published together with its indexed state. Unclassified
    // inventory cannot answer a named subject selector and must not trigger a legacy discovery walk.
    // An empty kind list names no subject, so its coverage is still counted.
    const indexedSubjects = Boolean(input.kinds?.length) && input.kinds?.every(kind => deploymentNoticeEnvironmentIndexedKindV1(kind) !== null
        || input.approvalStates !== undefined && isApprovalArtifactSubjectIndexedKindV1(kind));
    const readCount = async (tx: Tx, candidateAccess: ArtifactListCandidateAccess) => !indexedSubjects && input.approvalSessionIds?.length !== 0
        && (input.kind !== undefined || input.kinds !== undefined || input.sharedFolderId !== undefined || input.browserListed || input.unclassified
        || input.approvalStates !== undefined || input.approvalSessionIds !== undefined || input.audience !== undefined)
        ? await countUnclassifiedArtifactsInTx(tx, { ...input, coarseOnly: input.kind !== undefined || input.unclassified === 'coarse',
            includeApprovalState: !input.browserListed, candidateAccess }) : 0;
    const capture = async (tx: Tx) => {
        // The page and its completeness witness share one candidate access resolution in this snapshot.
        const candidateAccess = await resolveArtifactListCandidateAccessInTx(tx, input);
        const bases = new Map<string, ArtifactHistoryWriterBasis>();
        let items = await listArtifactHeadersForCallerInTx(tx, input.includeAcceptedVersions
            ? { ...input, captureAcceptanceBasis: (id, basis) => { bases.set(id, basis); } } : input, candidateAccess);
        if (input.includeSharedWithOthers) {
            const projected = await readArtifactOwnerAudienceProjectionInTx(tx, input.actorAccountId, items);
            items = items.map(item => withArtifactOwnerAudienceProjection(item, projected));
        }
        const unclassifiedCount = await readCount(tx, candidateAccess);
        const coverage: ArtifactKindCoverageV1 = unclassifiedCount === 0
            ? { status: 'complete', unclassifiedCount: 0 }
            : { status: 'partial', unclassifiedCount, reason: 'unclassified_legacy_rows' };
        const sizes = input.includeStoredSize ? await readArtifactStoredSizesInTx(tx, items.map(item => item.id), false) : null;
        const selectedBases = items.flatMap(item => {
            const basis = bases.get(item.id);
            return !('availability' in item) && basis ? [[item.id, basis] as const] : [];
        });
        const acceptances = input.includeAcceptedVersions ? await listArtifactRevisionAcceptancesInTx(tx, {
            actorAccountId: input.actorAccountId, authentication: input.credential,
        }, new Map(selectedBases)) : undefined;
        return { items: sizes || acceptances ? items.map(item => {
            const acceptedVersions = acceptances?.get(item.id);
            return { ...item, ...(sizes ? { storedSizeBytes: sizes.get(item.id) } : {}),
                ...(!('availability' in item) && acceptedVersions ? { acceptedVersions } : {}) };
        }) : items,
            coverage, hasUnclassified: unclassifiedCount > 0 };
    };
    return await captureReadSnapshot(capture);
}

export async function listArtifactAccessGrants(input: Parameters<typeof listArtifactAccessGrantsInTx>[1]): Promise<Awaited<ReturnType<typeof listArtifactAccessGrantsInTx>>> {
    return await captureReadSnapshot<Awaited<ReturnType<typeof listArtifactAccessGrantsInTx>>>(
        tx => listArtifactAccessGrantsInTx(tx, input));
}

export async function readTeamArtifactCreateRecipients(input: Readonly<{
    teamId: string; actorAccountId: string; authentication?: SessionAccessAuthentication;
}>): Promise<AccessResult<TeamArtifactCreateRecipientsResponseV1>> {
    return captureReadSnapshot<AccessResult<TeamArtifactCreateRecipientsResponseV1>>(async tx => {
        const admission = await admitArtifactTeamCreationInTx(tx, input);
        if (!admission.ok) return admission;
        const audience = new Map((await readArtifactOwnerTeamRecipientsInTx(tx, input.teamId))
            .filter(recipient => recipient.accountId !== input.actorAccountId)
            .map(recipient => [recipient.accountId, recipient.canReadProvenance]));
        const accounts = await readArtifactCensusAccountsInTx(tx, [...audience.keys()]);
        const recipients = accounts.flatMap(({ account, currentRecipient }) => currentRecipient ? [{
            ...projectResourceRecipientCensusRow({ access: { ownerAccountId: null, level: 'admin', encryptionMode: 'e2ee' },
                ownerDataEncryptionKey: null, account, readiness: deriveAccountRecipientEnvelopeReadinessFromRow(account), currentRecipient }),
            canReadProvenance: audience.get(account.id) === true,
        }] : []);
        return { ok: true, value: { teamId: input.teamId, recipients } };
    });
}

function isArtifactProvenanceEnvelopeValid(envelope: ArtifactRecipientKeyEnvelopeInputV1, hasProvenanceKey: boolean): boolean {
    return envelope.encryptedProvenanceDataKey === undefined || (hasProvenanceKey
        && readEncryptedDataKeyEnvelopeV1Base64Tag(envelope.encryptedProvenanceDataKey) === ENCRYPTED_DATA_KEY_OTHER_TAG);
}

export async function applyInitialTeamArtifactRecipientEnvelopesInTx(tx: Tx, input: Readonly<{
    artifactId: string; teamId: string; actorAccountId: string; hasManagerKey: boolean;
    recipientKeyEnvelopes: readonly ArtifactRecipientKeyEnvelopeInputV1[];
}>) {
    const audience = new Map((await readArtifactOwnerTeamRecipientsInTx(tx, input.teamId))
        .filter(recipient => recipient.accountId !== input.actorAccountId)
        .map(recipient => [recipient.accountId, recipient.canReadProvenance]));
    const envelopes = input.recipientKeyEnvelopes.filter(envelope => envelope.encryptedProvenanceDataKey === undefined
        || (audience.get(envelope.recipientAccountId) === true && isArtifactProvenanceEnvelopeValid(envelope, input.hasManagerKey)));
    // The enclosing create publishes the Artifact after the initial key rows are in place.
    await applyAdmittedResourceRecipientKeyEnvelopesInTx(tx, {
        writeRecipientEnvelopeInTx: artifactRecipientEnvelopeStorageAdapter.writeRecipientEnvelopeInTx,
    }, {
        resourceId: input.artifactId, recipientKeyEnvelopes: envelopes, admittedRecipientAccountIds: new Set(audience.keys()),
    });
}

export async function readArtifactRecipientCensus(
    input: Parameters<typeof readArtifactRecipientCensusInTx>[1],
    mutationGuard?: ArtifactMutationTransactionGuard,
): Promise<Awaited<ReturnType<typeof readArtifactRecipientCensusInTx>>> {
    return await captureReadSnapshot<Awaited<ReturnType<typeof readArtifactRecipientCensusInTx>>>(
        tx => readArtifactRecipientCensusInTx(tx, input, mutationGuard));
}

type ArtifactBatchReadItem<T extends ArtifactInventoryItemForCaller = ArtifactListItemForCaller> = Readonly<{
    artifactId: string;
    read: Readonly<{ ok: true; artifact: T }> | ArtifactReadFailure;
    census: Awaited<ReturnType<typeof readArtifactRecipientCensusInTx>> | null;
    audience?: ReturnType<typeof projectArtifactReadAudienceV1>;
}>;

type ArtifactOwnerAudienceFacts = NonNullable<Parameters<typeof projectArtifactReadAudienceV1>[1]>;

function artifactOwnerAudienceFacts(row: Pick<ArtifactAccessFacts, 'accountId' | 'kind' | 'folderPath'>
    & Pick<ArtifactOwnerAudienceFacts, 'writtenByOthers' | 'grants'>): ArtifactOwnerAudienceFacts {
    return { access: 'owner', writtenByOthers: row.writtenByOthers, grants: row.grants,
        inheritedAudienceAccess: resolveArtifactInheritedAudienceAccessFromFacts(row) };
}

/** Plain reads need grant levels and folder facts without expanding a key census or returning a roster. */
async function readPlainArtifactOwnerAudiencesInTx(tx: Tx, rows: readonly (Pick<ArtifactAccessFacts, 'id' | 'accountId' | 'kind' | 'sharedFolderId'>
    & Pick<ArtifactOwnerAudienceFacts, 'writtenByOthers'>)[]) {
    const grants = new Map<string, ArtifactOwnerAudienceFacts['grants'][number][]>();
    for (const ids of portableQueryChunks({ values: rows.map(row => row.id), bindingsPerValue: 1, fixedBindings: 0 })) {
        const selected = await tx.artifactGrant.findMany({ where: { artifactId: { in: [...ids] } },
            select: { artifactId: true, accessLevel: true } });
        for (const { artifactId, accessLevel } of selected) {
            const existing = grants.get(artifactId);
            if (existing) existing.push({ accessLevel });
            else grants.set(artifactId, [{ accessLevel }]);
        }
    }
    return (await withArtifactFoldersInTx(tx, rows)).map(row =>
        [row.id, artifactOwnerAudienceFacts({ ...row, grants: grants.get(row.id) ?? [] })] as const);
}

/** Full audience facts and every stored envelope, batched so reads do not multiply with the Artifact count. */
async function readArtifactAudienceRowsInTx(tx: Tx, artifactIds: readonly string[]) {
    const readAudienceRows = (ids: readonly string[]) => tx.artifact.findMany({ where: { id: { in: [...ids] }, ...artifactVisibleWhere },
        select: { ...artifactAccessFactsSelect(), dataEncryptionKey: true, provenanceDataEncryptionKey: true,
            headerVersion: true, bodyVersion: true, keyEnvelopes: artifactRecipientReadSelect().keyEnvelopes } });
    const audienceRows: Awaited<ReturnType<typeof readAudienceRows>> = [];
    for (const ids of portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        audienceRows.push(...await readAudienceRows(ids));
    }
    return withArtifactAccessFactsInTx(tx, audienceRows);
}

/** Each shared recipient's readiness row, read once per capture rather than once per Artifact. */
async function readArtifactCensusAccountsInTx(tx: Tx, accountIds: readonly string[]) {
    const readAccounts = (ids: readonly string[]) => tx.account.findMany({ where: { id: { in: [...ids] } },
        select: RECIPIENT_READINESS_SELECT, orderBy: { id: 'asc' } });
    const accounts: Awaited<ReturnType<typeof readAccounts>> = [];
    // Prisma's ordered SQLite lookup binds both its implicit LIMIT and OFFSET.
    for (const ids of portableQueryChunks({ values: [...new Set(accountIds)].sort(), bindingsPerValue: 1, fixedBindings: 2 })) {
        accounts.push(...await readAccounts(ids));
    }
    const admissions = await readAccountResourceRecipientAdmissionsInTx(tx, accounts.map(account => account.id));
    return accounts.map(account => projectResourceCensusAccount(account, admissions.get(account.id)));
}

async function readArtifactBatchRowsInTx(tx: Tx, actorAccountId: string | undefined, artifactIds: readonly string[],
    includeBody: boolean, includeProvenance: boolean, authentication?: SessionAccessAuthentication,
) {
    const readRows = (ids: readonly string[]) => tx.artifact.findMany({ where: { id: { in: [...ids] }, ...artifactVisibleWhere }, select: {
        ...artifactReadAdmissionSelect(actorAccountId),
        body: includeBody, bodyVersion: true, provenance: includeProvenance,
    } });
    const rows: Awaited<ReturnType<typeof readRows>> = [];
    // Admission carries only the caller's grants, memberships and key envelope.
    for (const ids of portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        rows.push(...await readRows(ids));
    }
    return withArtifactAccessFactsInTx(tx, rows, actorAccountId, undefined, undefined, authentication);
}

/** Owners learn about active linked copies through the ordinary Artifact read. */
async function readOpenLinkedPublicationSourcesInTx(tx: Tx, actorAccountId: string,
    rows: readonly Readonly<{ id: string; accountId: string | null; kind: string | null }>[],
): Promise<ReadonlyMap<string, LinkedPublicationSource>> {
    const sources = new Map<string, LinkedPublicationSource>();
    for (const row of rows) {
        if (row.accountId !== actorAccountId) continue;
        const { kindHint } = decodeArtifactKindV1(row.kind);
        if (kindHint === DESIGN_WORK_ARTIFACT_KIND_V1) sources.set(row.id, 'design');
        // Admission also accepts older encrypted sources without a stored kind.
        if (artifactAnonymousPublicCopyKindV1(kindHint) !== undefined || kindHint == null) sources.set(row.id, 'copy');
    }
    const open = new Map<string, LinkedPublicationSource>();
    const now = new Date();
    for (const ids of portableQueryChunks({ values: [...sources.keys()], bindingsPerValue: 1, fixedBindings: 2 })) {
        const links = await tx.publicSessionShare.findMany({
            where: { workflowSourceArtifactId: { in: [...ids] }, createdByUserId: actorAccountId,
                artifact: { is: artifactVisibleWhere } },
            select: { workflowSourceArtifactId: true, expiresAt: true },
        });
        for (const link of links) {
            const sourceId = link.workflowSourceArtifactId;
            if (sourceId === null || !isPublicSessionShareActive(link, now)) continue;
            const source = sources.get(sourceId);
            if (source) open.set(sourceId, source);
        }
    }
    return open;
}

async function readArtifactBatchPublicationsInTx(tx: Tx, artifactIds: readonly string[]) {
    const publications = new Map<string, { expiresAt: Date | null }>();
    for (const ids of portableQueryChunks({ values: artifactIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.publicSessionShare.findMany({ where: { artifactId: { in: [...ids] } },
            select: { artifactId: true, expiresAt: true } });
        for (const row of rows) {
            if (row.artifactId !== null) publications.set(row.artifactId, row);
        }
    }
    return publications;
}

/** A finite parent page opens its exact Artifact bodies without loading recipient censuses. */
export async function readArtifactsForCallerInTx(tx: Tx, actorAccountId: string, artifactIds: readonly string[], authentication?: SessionAccessAuthentication) {
    const rows = await readArtifactBatchRowsInTx(tx, actorAccountId, [...new Set(artifactIds)], true, true, authentication);
    const publications = await readArtifactBatchPublicationsInTx(tx, rows.map(row => row.id));
    const openLinkedSources = await readOpenLinkedPublicationSourcesInTx(tx, actorAccountId, rows);
    const reads = new Map<string, ArtifactFullReadResult>();
    for (const row of rows) {
        reads.set(row.id, projectArtifactPageReadRow(row, actorAccountId, publications.get(row.id) ?? null, openLinkedSources.get(row.id)));
    }
    return reads;
}

/** Capture the same admission and census facts for the whole request in one snapshot. */
async function captureArtifactBatchInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; artifactIds: readonly string[]; projection?: 'headers'; authentication?: SessionAccessAuthentication;
    includeSharedWithOthers?: boolean; includeAcceptedVersions?: boolean;
}>, includeContent: boolean) {
    const admittedRows = await readArtifactBatchRowsInTx(tx, input.actorAccountId, input.artifactIds,
        includeContent && input.projection !== 'headers', includeContent, input.authentication);
    const accessByArtifact = new Map<string, ArtifactAccess>();
    const audienceByArtifact = new Map<string, string[]>();
    const audienceProjectionIds = new Set<string>();
    const ownerAudienceByArtifact = new Map<string, ArtifactOwnerAudienceFacts>();
    const acceptanceBases = new Map<string, ArtifactHistoryWriterBasis>();
    const plainOwnerRows: typeof admittedRows = [];
    const provenanceRecipientsByArtifact = new Map<string, ReadonlySet<string>>();
    const fullAudienceIds: string[] = [];
    for (const row of admittedRows) {
        const access = resolveArtifactAccessFromFacts(row, input.actorAccountId);
        if (!access) continue;
        accessByArtifact.set(row.id, access);
        if (input.projection === 'headers') {
            if (input.includeAcceptedVersions) {
                const header = projectArtifactAdmittedHeader(row, input.actorAccountId, undefined, access);
                if (header.ok) {
                    captureArtifactHistoryWriterBasis(row, header.artifact, basis => acceptanceBases.set(row.id, basis), 'acceptance');
                }
            }
            continue;
        }
        const needsAudienceProjection = artifactKindRequiresSharedAudienceV1(decodeArtifactKindV1(row.kind).kindHint);
        if (needsAudienceProjection) audienceProjectionIds.add(row.id);
        if (access.encryptionMode !== 'e2ee') {
            if (access.level === 'owner' && needsAudienceProjection) plainOwnerRows.push(row);
            continue;
        }
        if (mayInspectArtifactAudience(row.kind, access)) fullAudienceIds.push(row.id);
        else audienceByArtifact.set(row.id, [input.actorAccountId]);
    }
    const byId = new Map(admittedRows.map(row => [row.id, row]));
    // Only admitted full-inspection resources collect their complete audience.
    for (const row of await readArtifactAudienceRowsInTx(tx, fullAudienceIds)) {
        audienceByArtifact.set(row.id, resolveArtifactAudienceFromFacts(row));
        provenanceRecipientsByArtifact.set(row.id, resolveArtifactProvenanceRecipientAccountIdsFromFacts(row));
        const admitted = byId.get(row.id)!;
        admitted.keyEnvelopes = row.keyEnvelopes;
        if (accessByArtifact.get(row.id)?.level === 'owner' && audienceProjectionIds.has(row.id)) {
            ownerAudienceByArtifact.set(row.id, artifactOwnerAudienceFacts({ ...row, writtenByOthers: admitted.writtenByOthers }));
        }
    }
    for (const [id, facts] of await readPlainArtifactOwnerAudiencesInTx(tx, plainOwnerRows)) {
        ownerAudienceByArtifact.set(id, facts);
    }
    const accounts = await readArtifactCensusAccountsInTx(tx, [...audienceByArtifact.values()].flat());
    const publications = includeContent ? await readArtifactBatchPublicationsInTx(tx, admittedRows.map(row => row.id)) : new Map();
    const openLinkedSources = includeContent
        ? await readOpenLinkedPublicationSourcesInTx(tx, input.actorAccountId, admittedRows) : new Map<string, LinkedPublicationSource>();
    const publicLinks = new Map(admittedRows.map(row => [row.id, projectArtifactPublicLinkReadFacts(publications.get(row.id) ?? null,
        row.signedInLink !== null, openLinkedSources.get(row.id))]));
    const acceptedVersions = input.projection === 'headers' && input.includeAcceptedVersions
        ? await listArtifactRevisionAcceptancesInTx(tx, { actorAccountId: input.actorAccountId, authentication: input.authentication }, acceptanceBases)
        : new Map<string, ArtifactAcceptedVersionsV1>();
    const sharedWithOthers = input.includeSharedWithOthers
        ? await readArtifactOwnerAudienceProjectionInTx(tx, input.actorAccountId, admittedRows.flatMap(row => {
            const access = accessByArtifact.get(row.id);
            return access ? [{ id: row.id, owner: access.owner, access: access.level, publicAudience: publicLinks.get(row.id)!.publicAudience }] : [];
        }), new Map(fullAudienceIds.flatMap(id => {
            const audience = audienceByArtifact.get(id);
            return audience && !isProjectSourceDirectContentKind(byId.get(id)!.kind) ? [[id, audience] as const] : [];
        }))) : new Map<string, boolean>();
    return { rows: admittedRows, publicLinks, sharedWithOthers, accessByArtifact, audienceByArtifact, audienceProjectionIds, ownerAudienceByArtifact, provenanceRecipientsByArtifact, accounts, acceptedVersions };
}

type ArtifactBatchCapture = Awaited<ReturnType<typeof captureArtifactBatchInTx>>;
type ArtifactCensusAccount = ReturnType<typeof projectResourceCensusAccount>;

type OrderedArtifactCensusAccount = ArtifactCensusAccount & Readonly<{ captureIndex: number }>;

function projectArtifactBatchAccounts(captured: ArtifactBatchCapture): Map<string, OrderedArtifactCensusAccount> {
    // Shared recipients are verified once for this snapshot, not once per document.
    return new Map(captured.accounts.map((recipient, captureIndex) => [recipient.account.id, { ...recipient, captureIndex }]));
}

function projectArtifactBatchCensus(captured: ArtifactBatchCapture, row: ArtifactBatchCapture['rows'][number],
    accounts: ReadonlyMap<string, OrderedArtifactCensusAccount>, access: ArtifactAccess, input: ArtifactBatchSelection): AccessResult<ArtifactAccessRecipientCensusResponseV1> | null {
    const callerEnvelopes = access.level !== 'owner'
        ? projectArtifactCensusCallerEnvelopes(access, accounts.get(input.actorAccountId), row.keyEnvelopes, row.dataEncryptionKey) : null;
    // Readers can open from history even if their census has no preparation key.
    if (input.allowHistoricalContentWithoutCensus && access.level !== 'owner' && !callerEnvelopes?.content) return null;
    const recipients = (captured.audienceByArtifact.get(row.id) ?? [])
        .flatMap(accountId => accounts.get(accountId) ?? []);
    // Each audience is unique. Preserve the database's captured ordering even when its collation differs.
    recipients.sort((left, right) => left.captureIndex - right.captureIndex);
    return projectArtifactRecipientCensus(row.id, access, row, recipients, row.keyEnvelopes, callerEnvelopes,
        captured.provenanceRecipientsByArtifact.get(row.id));
}

type ArtifactBatchSelection = Readonly<{
    actorAccountId: string; artifactIds: readonly string[]; projection?: 'headers';
    includeAcceptedVersions?: boolean;
    allowHistoricalContentWithoutCensus?: boolean;
}>;

function materializeArtifactBatch(captured: ArtifactBatchCapture, input: ArtifactBatchSelection): ArtifactBatchReadItem[];
function materializeArtifactBatch(captured: ArtifactBatchCapture, input: ArtifactBatchSelection, includeLocked: true): ArtifactBatchReadItem<ArtifactInventoryItemForCaller>[];
function materializeArtifactBatch(captured: ArtifactBatchCapture, input: ArtifactBatchSelection, includeLocked?: true): ArtifactBatchReadItem<ArtifactInventoryItemForCaller>[] {
    const byId = new Map(captured.rows.map(row => [row.id, row]));
    const accounts = projectArtifactBatchAccounts(captured);
    return input.artifactIds.map((artifactId): ArtifactBatchReadItem<ArtifactInventoryItemForCaller> => {
        const row = byId.get(artifactId);
        if (!row) return { artifactId, read: { ok: false, error: 'artifact_not_found' }, census: null };
        const access = captured.accessByArtifact.get(artifactId);
        if (!access) return { artifactId, read: artifactWithheld(row, input.actorAccountId), census: null };
        const header = projectArtifactAdmittedHeader(row, input.actorAccountId, accounts.get(input.actorAccountId)?.readiness, access);
        const publicLinks = captured.publicLinks.get(artifactId)!;
        const unavailable = (failure: ArtifactReadFailure): ArtifactBatchReadItem<ArtifactInventoryItemForCaller> => {
            // A recipient whose key hasn't arrived learns that, instead of a failed read. An owner's failure is their own recovery.
            if (includeLocked && input.projection === 'headers' && (access.owner.kind === 'team' || access.level !== 'owner')
                && failure.error === 'artifact_content_unavailable') {
                return { artifactId, read: { ok: true, artifact: projectArtifactLockedHeaderForCaller(row, access, input.actorAccountId, publicLinks) }, census: null };
            }
            return { artifactId, read: failure, census: null };
        };
        if (!header.ok) return unavailable(header);
        const content = input.projection === 'headers' ? projectArtifactRevisionMetadata(header.artifact, row)
            : projectArtifactBody(header.artifact, row);
        if (!content.ok) return unavailable(content);
        const audience = captured.audienceProjectionIds.has(row.id)
            ? projectArtifactReadAudienceV1(access.level, captured.ownerAudienceByArtifact.get(artifactId), publicLinks.publicAudience)
            : undefined;
        const acceptedVersions = captured.acceptedVersions.get(artifactId);
        const artifact = withArtifactOwnerAudienceProjection({ ...content.artifact, ...publicLinks,
            ...(acceptedVersions ? { acceptedVersions } : {}),
        }, captured.sharedWithOthers);
        return { artifactId, read: { ok: true, artifact },
            audience,
            census: input.projection !== 'headers' && header.artifact.encryptionMode === 'e2ee'
                && (access.owner.kind === 'account' || access.canManageGrants)
                ? projectArtifactBatchCensus(captured, row, accounts, access, input) : null };
    });
}

/** Parent readers share their transaction's exact admitted headers, without nested snapshots or private bodies. */
export async function readArtifactHeadersForCallerInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; artifactIds: readonly string[]; authentication?: SessionAccessAuthentication;
}>): Promise<ArtifactBatchReadItem[]> {
    const selection = { ...input, artifactIds: [...new Set(input.artifactIds)], projection: 'headers' as const };
    return materializeArtifactBatch(await captureArtifactBatchInTx(tx, selection, true), selection);
}

export async function readArtifactBatchForCaller(input: ArtifactBatchSelection & Readonly<{
    authentication?: SessionAccessAuthentication;
    includeSharedWithOthers?: boolean;
}>): Promise<ArtifactBatchReadItem<ArtifactInventoryItemForCaller>[]> {
    return await captureReadSnapshot<ArtifactBatchReadItem<ArtifactInventoryItemForCaller>[], ArtifactBatchCapture>({
        capture: tx => captureArtifactBatchInTx(tx, input, true),
        materialize: async captured => materializeArtifactBatch(captured, input, true),
    }, { transactionClass: "artifact-details-read" });
}

type AccessResult<T> = Readonly<{ ok: true; value: T }> | Readonly<{ ok: false; error: ArtifactAccessErrorCodeV1 }>;

const owedArtifactGrantFilter: Prisma.ArtifactWhereInput = { OR: [{ grants: { some: {} } }, { sharedFolderId: { not: null } }] };
const owedArtifactSourceFilter = { kind: { in: [...projectSourceDeploymentContentStoredKinds, ...projectSourceDirectContentStoredKinds] } };

function teamArtifactRepairCandidates(accountId: string): Prisma.ArtifactWhereInput {
    return { teamEncryptionMode: 'e2ee', keyEnvelopes: { some: { recipientAccountId: accountId } } };
}

/** Somebody else deployed this person's Project. Only the Project's owner knows whom else they let in. */
function deploymentReceiptRepairCandidates(accountId: string): Prisma.ArtifactWhereInput {
    return { kind: DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1, accountId: { not: accountId },
        grants: { some: { principalKind: 'account', accountId, accessLevel: 'admin' } } };
}

export async function hasArtifactEnvelopeRepairCandidatesInTx(tx: Tx, accountId: string): Promise<boolean> {
    return (await tx.artifact.findFirst({ select: { id: true }, where: {
        ...artifactVisibleWhere,
        OR: [{ accountId, account: { encryptionMode: { not: 'plain' } },
            OR: [owedArtifactGrantFilter, owedArtifactSourceFilter] }, teamArtifactRepairCandidates(accountId), deploymentReceiptRepairCandidates(accountId)],
    } })) !== null;
}

/**
 * An Artifact can have readers through direct grants, shared folders, or a Project Source content reference. The ordinary
 * owner census verifies the actual reference and custody, live membership, envelope rows and recipient readiness.
 */
async function readOwedArtifactRecipientCensusPageInTx(tx: Tx, actorAccountId: string, cursor: string | null, authentication?: SessionAccessAuthentication) {
    const page = { orderBy: { id: 'asc' }, take: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, select: { id: true } } as const;
    const where = { ...artifactVisibleWhere,
        ...(cursor === null ? {} : { id: { gt: cursor } }) };
    const granted = await tx.artifact.findMany({ ...page, where: { ...where, accountId: actorAccountId, ...owedArtifactGrantFilter } });
    // Merge only one bounded grant page, using the database's id ordering for the shared cursor.
    const candidates = await tx.artifact.findMany({ ...page, where: {
        ...where, OR: [{ accountId: actorAccountId, ...owedArtifactSourceFilter },
            ...(granted.length ? [{ id: { in: granted.map(row => row.id) } }] : []),
            teamArtifactRepairCandidates(actorAccountId), deploymentReceiptRepairCandidates(actorAccountId)],
    } });
    const rows = await qualifyArtifactTeamOwnerRowsInTx(tx, await readArtifactAudienceRowsInTx(tx, candidates.map(candidate => candidate.id)), actorAccountId, authentication);
    const directReaders = await readDirectSourceContentReadersInTx(tx, { actorAccountId, artifacts: rows, authentication });
    const audiences = new Map(rows.map(row => [row.id, resolveArtifactAudienceFromFacts({ ...row,
        sourceReaderAccounts: [...row.sourceReaderAccounts, ...(directReaders.get(row.id) ?? [])] })]));
    // Shared recipients are verified once for this page, not once per Artifact.
    const accounts = new Map((await readArtifactCensusAccountsInTx(tx, [...audiences.values()].flat()))
        .map(recipient => [recipient.account.id, recipient]));
    const items: ArtifactAccessRecipientCensusResponseV1[] = [];
    for (const row of rows) {
        const access = resolveArtifactAccessFromFacts(row, actorAccountId);
        if (!access || access.encryptionMode !== 'e2ee'
            || (access.owner.kind === 'team' ? !access.canManageGrants : access.level !== 'owner' && access.level !== 'admin')) continue;
        const recipients = [...new Set(audiences.get(row.id))].sort().flatMap(accountId => accounts.get(accountId) ?? []);
        const actorEnvelopes = access.level !== 'owner'
            ? projectArtifactCensusCallerEnvelopes(access, accounts.get(actorAccountId), row.keyEnvelopes, row.dataEncryptionKey) : null;
        const census = projectArtifactRecipientCensus(row.id, access, row, recipients, row.keyEnvelopes, actorEnvelopes,
            resolveArtifactProvenanceRecipientAccountIdsFromFacts(row));
        if (!census.ok) continue;
        const owed = listOwedResourceRecipientsV1(census.value, { provenance: census.value.provenanceDataEncryptionKey != null });
        if (owed.length) items.push({ ...census.value, recipients: owed });
    }
    items.sort((left, right) => left.artifactId < right.artifactId ? -1 : left.artifactId > right.artifactId ? 1 : 0);
    return { items, lastCandidateId: candidates.at(-1)?.id ?? null, exhausted: candidates.length < ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 };
}

/**
 * The owner's owed census reads one page of candidate Artifacts per Team-change request.
 * An empty page can still have a continuation cursor. The census resolves live grants
 * and current recipient envelopes inside the page snapshot.
 */
export async function listOwedArtifactRecipientCensusesForCaller(input: Readonly<{
    actorAccountId: string; cursor?: string; authentication?: SessionAccessAuthentication;
}>): Promise<ArtifactOwedRecipientCensusPageV1> {
    const page = await captureReadSnapshot(tx =>
        readOwedArtifactRecipientCensusPageInTx(tx, input.actorAccountId, input.cursor ?? null, input.authentication));
    return { items: page.items, nextCursor: page.exhausted ? null : page.lastCandidateId };
}

/** Retain the grant admission facts for both read responses and mutation projection. */
async function readArtifactGrantAdmissionInTx(tx: Tx, input: Readonly<{ artifactId: string; actorAccountId: string; authentication?: SessionAccessAuthentication }>,
    membershipAccountId: string | undefined, includeInheritedAudience = false) {
    const row = await tx.artifact.findFirst({ where: artifactAddress(input.artifactId),
        select: { ...artifactAccessFactsSelect(membershipAccountId), kind: true, writtenByOthers: true } });
    if (!row) return null;
    const ownerWithFolder = row.accountId === input.actorAccountId && row.sharedFolderId !== null;
    // Only the list's inherited-audience projection needs every folder member;
    // mutation admission retains the caller-scoped membership read.
    const factsAccountId = ownerWithFolder && includeInheritedAudience ? undefined : membershipAccountId;
    const [facts] = await withArtifactAccessFactsInTx(tx, [row], factsAccountId, undefined, undefined, input.authentication);
    const admittedRow = factsAccountId === undefined
        ? (await qualifyArtifactTeamOwnerRowsInTx(tx, [facts!], input.actorAccountId, input.authentication))[0]!
        : facts!;
    const access = resolveArtifactAccessFromFacts(admittedRow, input.actorAccountId);
    return access ? { row, ownerWithFolder, admittedRow, access } : null;
}

/** Kind-owned inspection scope is selected before loading any grant display profile. */
export async function listArtifactAccessGrantsInTx(tx: Tx, input: ArtifactAccessGrantsListInputV1 & Readonly<{
    actorAccountId: string; authentication?: SessionAccessAuthentication;
}>): Promise<AccessResult<ArtifactAccessGrantsListResponseV1>> {
    const admission = await readArtifactGrantAdmissionInTx(tx, input,
        input.requestedAudience === undefined ? input.actorAccountId : undefined, true);
    if (!admission) return { ok: false, error: "artifact_not_found" };
    const { row, ownerWithFolder, admittedRow, access } = admission;
    const mayInspect = mayInspectArtifactAudience(row.kind, access);
    if (input.requestedAudience !== undefined && !(mayInspect && mayManageArtifactGrants(access))) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    const selfAccountId = mayInspect ? undefined : input.actorAccountId;
    const grants = await readArtifactGrantRosterInTx(tx, { ...input, kind: row.kind, selfAccountId, access });
    if (input.requestedAudience !== undefined) {
        const requested = input.requestedAudience.filter(principal => principal.kind !== 'account' || principal.accountId !== access.ownerAccountId);
        const stored = requested.filter(principal => grants.some(grant => isDeepStrictEqual(grant.principal, principal)));
        const prospective = requested.filter(principal => !grants.some(grant => isDeepStrictEqual(grant.principal, principal)));
        for (const [principals, hasExistingGrant] of [[stored, true], [prospective, false]] as const) {
            const error = await validateResourceGrantPrincipalsInTx(tx, { actorAccountId: input.actorAccountId,
                ownerAccountId: access.ownerAccountId, principals, hasExistingGrant });
            if (error) return { ok: false, error: `artifact_${error}` };
        }
    }
    const missingAudience = input.requestedAudience === undefined ? undefined
        : await resolveResourceGrantMissingAudienceInTx(tx, {
            coveredAccountIds: resolveArtifactOwnerAudienceFromFacts(admittedRow), ownerTeamId: admittedRow.ownerTeamId,
            held: artifactGrantContributionFacts(admittedRow), requestedAudience: input.requestedAudience,
        });
    const inheritedAudienceAccess = ownerWithFolder ? resolveArtifactInheritedAudienceAccessFromFacts(admittedRow) : undefined;
    const memberTeamIds = resolveArtifactMemberTeamIdsFromFacts(admittedRow, input.actorAccountId);
    return { ok: true, value: { artifactId: input.artifactId, ...projectArtifactHttpAuthority(projectArtifactCallerAuthority(access)),
        ...(memberTeamIds.length ? { memberTeamIds } : {}),
        writtenByOthers: row.writtenByOthers,
        ...(inheritedAudienceAccess === undefined ? {} : { inheritedAudienceAccess }),
        ...(missingAudience === undefined ? {} : { missingAudience }),
        grants } };
}

async function readArtifactGrantRosterInTx(tx: Tx, input: Readonly<{
    artifactId: string; actorAccountId: string; kind: string | null; selfAccountId?: string; access: ArtifactAccess;
}>) {
    const grants = await readArtifactAccessGrantsForAdmittedCustodyInTx(tx, input.artifactId, input.selfAccountId, input.actorAccountId);
    const roster = input.selfAccountId === undefined && decodeArtifactKindV1(input.kind).kindHint === 'bot_template.v1'
        ? await projectAdmittedTemplateAcceptedVersionsInTx(tx, input.artifactId, grants) : grants;
    if (input.access.encryptionMode !== 'e2ee' || !mayManageArtifactGrants(input.access) || roster.length === 0) return roster;
    const facts = await readResourceGrantPrincipalContributionsInTx(tx, { principals: roster.map(row => row.principal) });
    return projectResourceGrantRecipientReadiness(input.access, facts, roster, async audience => {
        const projectedAccounts = await readArtifactCensusAccountsInTx(tx, audience);
        const envelopes = await tx.artifactKeyEnvelope.findMany({ where: { artifactId: input.artifactId }, select: {
            recipientAccountId: true, encryptedDataKey: true, recipientContentPublicKeyFingerprint: true,
        } });
        return { projectedAccounts, envelopes };
    });
}

/** Apply only this transaction's grant delta to admitted facts; no response re-admission. */
async function readArtifactGrantMutationSnapshotInTx(tx: Tx,
    admission: NonNullable<Awaited<ReturnType<typeof readArtifactGrantAdmissionInTx>>>,
    input: ArtifactAccessGrantRemoveInputV1 & Readonly<{ actorAccountId: string }>,
    accessLevel: ArtifactAccessGrantSetStorageInputV1['accessLevel'] | null,
): Promise<Omit<ArtifactAccessGrantMutationResponseV1, 'changed'>> {
    const principal = input.principal;
    const grants = admission.admittedRow.grants.flatMap(grant => {
        const matches = principal.kind === 'account' ? grant.principalKind === 'account' && grant.accountId === principal.accountId
            : principal.kind === 'team' ? grant.principalKind === 'team' && grant.teamId === principal.teamId
                : grant.principalKind === 'group' && grant.teamGroupId === principal.groupId;
        return matches ? accessLevel === null ? [] : [{ ...grant, accessLevel }] : [grant];
    });
    // A new grant cannot raise the admitted manager's admin access; only an
    // owner can assign admin. Existing grants can lower it, including via Team.
    const access = resolveArtifactAccessFromFacts({ ...admission.admittedRow, grants }, input.actorAccountId);
    if (!access) return { artifactId: input.artifactId, ...projectArtifactHttpAuthority(projectArtifactCallerAuthority(admission.access)), access: null, grants: [] };
    return { artifactId: input.artifactId, ...projectArtifactHttpAuthority(projectArtifactCallerAuthority(access)),
        grants: await readArtifactGrantRosterInTx(tx, { ...input, kind: admission.row.kind, access,
            selfAccountId: mayInspectArtifactAudience(admission.row.kind, access) ? undefined : input.actorAccountId }) };
}

/** A report attributes only the authenticated Account with current effective Artifact access. */
export async function reportArtifactTemplateAcceptedVersionInTx(tx: Tx,
    input: ArtifactTemplateAcceptedVersionInputV1 & { actorAccountId: string; authentication?: SessionAccessAuthentication },
): Promise<AccessResult<{ changed: boolean }>> {
    const row = await tx.artifact.findFirst({ where: artifactAddress(input.artifactId),
        select: { ...artifactAccessFactsSelect(input.actorAccountId), kind: true } });
    if (!row) return { ok: false, error: 'artifact_not_found' };
    const access = resolveArtifactAccessFromFacts((await withArtifactAccessFactsInTx(tx, [row], input.actorAccountId, undefined, undefined, input.authentication))[0]!, input.actorAccountId);
    if (!access) return { ok: false, error: 'artifact_not_found' };
    if (decodeArtifactKindV1(row.kind).kindHint !== 'bot_template.v1') return { ok: false, error: 'artifact_kind_not_shareable' };
    const report = await writeAdmittedTemplateAcceptedVersionInTx(tx, input);
    if (report.changed) {
        if (access.owner.kind === 'account') {
            await markAccountsChanged(tx, { accountIds: [access.owner.accountId], kind: 'artifact', entityId: input.artifactId });
        } else {
            const managerAudience = await tx.artifact.findUnique({ where: artifactAddress(input.artifactId),
                select: artifactAccessFactsSelect() });
            if (managerAudience) await markAccountsChanged(tx, {
                accountIds: [...resolveArtifactProvenanceRecipientAccountIdsFromFacts({ ...managerAudience, sourceReaderAccounts: [] })],
                kind: 'artifact', entityId: input.artifactId,
            });
        }
    }
    return { ok: true, value: report };
}

async function readArtifactGrantRowsForAdmittedCustodyInTx(tx: Tx, artifactId: string, accountId?: string | { in: string[] }) {
    return projectResourceGrantRows(await tx.artifactGrant.findMany({ where: { artifactId, ...(accountId === undefined ? {}
        : { principalKind: 'account', accountId }) }, include: {
        account: { select: ACCOUNT_DISPLAY_PROFILE_SELECT }, team: { select: { name: true } },
        teamGroup: { select: { name: true, teamId: true } },
    } }));
}

/** Internal grant facts for an already admitted resource relationship; never admits a caller. */
export async function readArtifactAccessGrantsForAdmittedCustodyInTx(tx: Tx,
    artifactId: string, selfAccountId?: string, recipientAccountId?: string): Promise<ArtifactAccessGrantsListResponseV1['grants']> {
    const { accountGrants: accounts, teamGrants: teams, groupGrants: groups } =
        await readArtifactGrantRowsForAdmittedCustodyInTx(tx, artifactId, selfAccountId);
    return [
            ...accounts.map(row => ({ principal: { kind: "account" as const, accountId: row.accountId }, accessLevel: row.accessLevel,
                createdByAccountId: row.createdByAccountId, createdAt: row.createdAt.getTime(), requiredByTeamPolicy: row.requiredByTeamPolicy, display: { name: resolveAccountDisplayLabelV1(row.account), username: row.account.username } })),
            ...teams.map(row => ({ principal: { kind: "team" as const, teamId: row.teamId }, accessLevel: row.accessLevel,
                createdByAccountId: row.createdByAccountId, createdAt: row.createdAt.getTime(), requiredByTeamPolicy: row.requiredByTeamPolicy, display: { name: row.team.name } })),
            ...groups.map(row => ({ principal: { kind: "group" as const, teamId: row.teamGroup.teamId, groupId: row.teamGroupId }, accessLevel: row.accessLevel,
                createdByAccountId: row.createdByAccountId, createdAt: row.createdAt.getTime(), requiredByTeamPolicy: row.requiredByTeamPolicy, display: { name: null },
                groupName: recipientAccountId === undefined ? { kind: 'unavailable' as const }
                    : projectTeamGroupNameForRecipient({ serialized: row.teamGroup.name, recipientAccountId }) })),
        ];
}

/** Owner/admin idempotent grant writes; only the owner may assign admin. */
export async function setArtifactAccessGrantInTx(tx: Tx, input: ArtifactAccessGrantSetStorageInputV1 & { actorAccountId: string; authentication?: SessionAccessAuthentication },
    mutationGuard?: ArtifactMutationTransactionGuard,
): Promise<AccessResult<ArtifactAccessGrantMutationResponseV1>> {
    if (!await admitArtifactMutationInTx(tx, input, mutationGuard, {
        intent: "content", additionalGrantPrincipal: input.principal,
    })) return { ok: false, error: 'artifact_access_forbidden' };
    const admission = await readArtifactGrantAdmissionInTx(tx, input, input.actorAccountId);
    if (!admission) return { ok: false, error: "artifact_not_found" };
    const { access } = admission;
    if (!mayManageArtifactGrants(access, input.accessLevel)) return { ok: false, error: "artifact_access_forbidden" };
    if (!await mayManageDeploymentTargetLinkGrantsAsActorInTx(tx, input)) return { ok: false, error: "artifact_access_forbidden" };
    const admitted = await admitArtifactGrantWriteInTx(tx, input, access.ownerAccountId);
    if (!admitted.ok) return admitted;
    const mutation = admitted.value;
    const changed = mutation.previous?.accessLevel !== input.accessLevel;
    if (changed) {
        const previousAudience = await resolveArtifactAudienceInTx(tx, input.artifactId);
        await mutation.upsert();
        // Only an edit grant can open a profile to someone else's writes. Any earlier one already stopped its keys.
        if (access.ownerAccountId !== null && decodeArtifactKindV1(admission.row.kind).kindHint === APPROVAL_PROFILE_ARTIFACT_KIND_V1
            && hasResourceAccessLevelV1(input.accessLevel, 'edit')) {
            await withdrawBoundApiTokenGrantsInTx(tx, { accountId: access.ownerAccountId, profileId: input.artifactId, cause: 'shared', now: new Date() });
        }
        await publishArtifactGrantChangeInTx(tx, input.artifactId, previousAudience);
    }
    const snapshot = await readArtifactGrantMutationSnapshotInTx(tx, admission, input, input.accessLevel);
    return { ok: true, value: { ...snapshot, changed } };
}

async function admitArtifactGrantWriteInTx(tx: Tx, input: Parameters<typeof setArtifactAccessGrantInTx>[1],
    ownerAccountId: string | null, keepExisting?: true): Promise<AccessResult<Awaited<ReturnType<typeof readArtifactGrantMutationInTx>>>> {
    const mutation = await readArtifactGrantMutationInTx(tx, input);
    if (keepExisting && mutation.previous) return { ok: true, value: mutation };
    if (mutation.previous?.requiredByTeamPolicy && isResourceAccessLevelIncrease(input.accessLevel, 'edit')) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    const principalError = await validateResourceGrantPrincipalInTx(tx, { actorAccountId: input.actorAccountId,
        ownerAccountId, principal: input.principal, hasExistingGrant: mutation.previous !== null });
    if (principalError) return { ok: false, error: `artifact_${principalError}` };
    const increasesAccess = isResourceAccessLevelIncrease(mutation.previous?.accessLevel ?? null, input.accessLevel);
    if (increasesAccess && !await mayAdmitReviewExternalGrantInTx(tx, input)) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    return { ok: true, value: mutation };
}

async function publishArtifactGrantChangeInTx(tx: Tx, artifactId: string, previousAudience: string[]) {
    const audience = await resolveArtifactAudienceInTx(tx, artifactId);
    const recipients = await markAccountsChanged(tx, { accountIds: audience, kind: 'artifact', entityId: artifactId });
    await publishWorkflowActionIndexChangedInTx(tx, { workflowId: artifactId, recipients,
        admittedAccountIds: audience, previousAccountIds: previousAudience });
}

/** With the Artifact and its prospective audience fenced by the publishing transaction. */
export async function grantArtifactViewForPublicationInTx(tx: Tx, input: Readonly<{
    artifactId: string; actorAccountId: string; authentication: SessionAccessAuthentication; recipients: readonly PrincipalRefV1[];
}>): Promise<AccessResult<undefined>> {
    const admission = await readArtifactGrantAdmissionInTx(tx, input, input.actorAccountId);
    if (admission?.access.owner.kind !== 'account' || admission.access.level !== 'owner'
        || !await mayManageDeploymentTargetLinkGrantsAsActorInTx(tx, input)) return { ok: false, error: 'artifact_access_forbidden' };
    const byKey = new Map(input.recipients.map(principal => [artifactAudiencePrincipalKey(principal), principal]));
    const writes: Array<() => Promise<unknown>> = [];
    for (const principal of byKey.values()) {
        const result = await admitArtifactGrantWriteInTx(tx, { ...input, principal, accessLevel: 'view' }, input.actorAccountId, true);
        if (!result.ok) return result;
        if (!result.value.previous) writes.push(result.value.upsert);
    }
    if (writes.length > 0) {
        const previousAudience = await resolveArtifactAudienceInTx(tx, input.artifactId);
        for (const write of writes) await write();
        await publishArtifactGrantChangeInTx(tx, input.artifactId, previousAudience);
    }
    return { ok: true, value: undefined };
}

/**
 * A deployment Link's grants and editor writes are decided by its Environment owner, so a Link guest only reads it
 * whatever level a grant names (loaded lazily: deployments import this module).
 */
export async function mayManageDeploymentTargetLinkGrantsAsActorInTx(tx: Tx, input: Readonly<{
    actorAccountId: string; artifactId: string; authentication?: SessionAccessAuthentication;
}>) {
    const { mayManageDeploymentTargetLinkGrantsInTx } = await import('@/app/deployments/deploymentEnvironmentService');
    return mayManageDeploymentTargetLinkGrantsInTx(tx, {
        actorAccountId: input.actorAccountId,
        artifactId: input.artifactId,
        authentication: teamOperationAuthenticationFromSessionAccess(input.authentication),
    });
}

/** The caller has admitted and locked these exact principals before any write. */
export async function applyArtifactPublicationGrantsInTx(tx: Tx, input: Readonly<{
    artifactId: string; actorAccountId: string; publicationGrants: ArtifactMutationAdmission['publicationGrants'];
}>): Promise<void> {
    const foldedByKey = new Map<string, {
        principal: ArtifactAccessGrantSetStorageInputV1['principal'];
        accessLevel: ArtifactAccessGrantSetStorageInputV1['accessLevel'];
        requiredByTeamPolicy: boolean;
    }>();
    for (const grant of input.publicationGrants) {
        const principal = grant.principal;
        if (principal.kind === 'account' && principal.accountId === input.actorAccountId) continue;
        const key = principal.kind === 'account' ? `account:${principal.accountId}`
            : principal.kind === 'team' ? `team:${principal.teamId}`
                : `group:${principal.groupId}`;
        const previous = foldedByKey.get(key);
        if (previous) {
            previous.accessLevel = grant.accessLevel;
            if (grant.requiredByTeamPolicy === true) previous.requiredByTeamPolicy = true;
        } else {
            foldedByKey.set(key, {
                principal,
                accessLevel: grant.accessLevel,
                requiredByTeamPolicy: grant.requiredByTeamPolicy === true,
            });
        }
    }
    if (foldedByKey.size === 0) return;

    const existing = await tx.artifactGrant.findMany({
        where: { artifactId: input.artifactId },
        select: { principalKind: true, accountId: true, teamId: true, teamGroupId: true, accessLevel: true, requiredByTeamPolicy: true },
    });
    const existingByKey = new Map<string, { accessLevel: ArtifactAccessGrantSetStorageInputV1['accessLevel']; requiredByTeamPolicy: boolean }>();
    for (const row of existing) {
        const key = row.principalKind === 'account' ? `account:${row.accountId}`
            : row.principalKind === 'team' ? `team:${row.teamId}`
                : `group:${row.teamGroupId}`;
        existingByKey.set(key, { accessLevel: row.accessLevel, requiredByTeamPolicy: row.requiredByTeamPolicy });
    }

    const inserts: {
        artifactId: string;
        principalKind: 'account' | 'team' | 'group';
        accountId: string | null;
        teamId: string | null;
        teamGroupId: string | null;
        accessLevel: ArtifactAccessGrantSetStorageInputV1['accessLevel'];
        createdByAccountId: string;
        requiredByTeamPolicy: boolean;
    }[] = [];
    const updateBuckets = new Map<string, {
        kind: 'account' | 'team' | 'group';
        ids: string[];
        data: {
            accessLevel?: ArtifactAccessGrantSetStorageInputV1['accessLevel'];
            requiredByTeamPolicy?: true;
            createdByAccountId: string;
        };
    }>();

    for (const [key, grant] of foldedByKey) {
        const previous = existingByKey.get(key) ?? null;
        const principal = grant.principal;
        if (!previous) {
            inserts.push({
                artifactId: input.artifactId,
                principalKind: principal.kind,
                accountId: principal.kind === 'account' ? principal.accountId : null,
                teamId: principal.kind === 'team' ? principal.teamId : null,
                teamGroupId: principal.kind === 'group' ? principal.groupId : null,
                accessLevel: grant.accessLevel,
                createdByAccountId: input.actorAccountId,
                requiredByTeamPolicy: grant.requiredByTeamPolicy,
            });
            continue;
        }
        const accessLevelChanged = previous.accessLevel !== grant.accessLevel;
        const requiredChanged = grant.requiredByTeamPolicy && !previous.requiredByTeamPolicy;
        if (!accessLevelChanged && !requiredChanged) continue;
        const principalId = principal.kind === 'account' ? principal.accountId
            : principal.kind === 'team' ? principal.teamId : principal.groupId;
        const bucketKey = `${principal.kind}:${accessLevelChanged ? grant.accessLevel : ''}:${requiredChanged ? '1' : '0'}`;
        const existingBucket = updateBuckets.get(bucketKey);
        if (existingBucket) {
            existingBucket.ids.push(principalId);
        } else {
            updateBuckets.set(bucketKey, {
                kind: principal.kind,
                ids: [principalId],
                data: {
                    ...(accessLevelChanged ? { accessLevel: grant.accessLevel } : {}),
                    ...(requiredChanged ? { requiredByTeamPolicy: true } : {}),
                    createdByAccountId: input.actorAccountId,
                },
            });
        }
    }

    if (inserts.length > 0) {
        for (const chunk of portableQueryChunks({ values: inserts, bindingsPerValue: 10 })) {
            await tx.artifactGrant.createMany({ data: [...chunk] });
        }
    }

    for (const bucket of updateBuckets.values()) {
        for (const chunk of portableQueryChunks({ values: bucket.ids, bindingsPerValue: 1, fixedBindings: 5 })) {
            if (bucket.kind === 'account') {
                await tx.artifactGrant.updateMany({
                    where: { artifactId: input.artifactId, principalKind: 'account', accountId: { in: [...chunk] } },
                    data: bucket.data,
                });
            } else if (bucket.kind === 'team') {
                await tx.artifactGrant.updateMany({
                    where: { artifactId: input.artifactId, principalKind: 'team', teamId: { in: [...chunk] } },
                    data: bucket.data,
                });
            } else {
                await tx.artifactGrant.updateMany({
                    where: { artifactId: input.artifactId, principalKind: 'group', teamGroupId: { in: [...chunk] } },
                    data: bucket.data,
                });
            }
        }
    }
}

/** A live authenticated link admits only its caller's ordinary Can-copy grant. */
export async function joinArtifactSignedInLinkAccessInTx(tx: Tx, input: Readonly<{
    artifactId: string; authorAccountId: string; actorAccountId: string; encryptionMode: 'plain' | 'e2ee';
    keyEnvelope?: ArtifactRecipientKeyEnvelopeInputV1;
}>) {
    if (input.keyEnvelope && input.keyEnvelope.recipientAccountId !== input.actorAccountId) {
        return { ok: false, error: 'artifact_access_forbidden' } as const;
    }
    const current = await resolveArtifactAccessInTx(tx, input);
    if (input.actorAccountId === input.authorAccountId) {
        return { ok: true, value: { artifactId: input.artifactId, ownerAccountId: input.authorAccountId, access: 'owner' } } as const;
    }
    if (input.encryptionMode === 'plain') {
        if (input.keyEnvelope) return { ok: false, error: 'data_key_not_required' } as const;
    } else {
        const [recipient] = await readExplicitResourceRecipientAccountsInTx(tx, [input.actorAccountId]);
        if (!recipient) return { ok: false, error: 'artifact_access_forbidden' } as const;
        if (recipient.encryptionMode !== 'e2ee' || !recipient.currentRecipient) {
            return { ok: false, error: 'recipient_key_unavailable',
                reason: recipient.encryptionMode === 'plain' ? 'plain_account' : 'encryption_setup_required' } as const;
        }
        if (!input.keyEnvelope || input.keyEnvelope.encryptedProvenanceDataKey) {
            return { ok: false, error: 'invalid_recipient_envelope' } as const;
        }
        const invalid = readResourceRecipientEnvelopeRejectionV1({ recipientsById: new Map([[recipient.id, recipient]]),
            envelopes: [{ accountId: recipient.id, encryptedDataKey: privacyKit.decodeBase64(input.keyEnvelope.encryptedDataKey),
                recipientContentPublicKeyFingerprint: input.keyEnvelope.recipientContentPublicKeyFingerprint }] });
        if (invalid) return { ok: false, error: invalid === 'fingerprint_mismatch' ? 'recipient_key_changed' : 'invalid_recipient_envelope' } as const;
    }
    const mutation = await readArtifactGrantMutationInTx(tx, { artifactId: input.artifactId, actorAccountId: input.authorAccountId,
        principal: { kind: 'account', accountId: input.actorAccountId }, accessLevel: 'view' });
    if (!mutation.previous) await mutation.upsert();
    const becameReadable = input.keyEnvelope
        ? await writeArtifactRecipientEnvelopeInTx(tx, input.artifactId, input.keyEnvelope, { preserveReadable: true }) : false;
    const value = { artifactId: input.artifactId, ownerAccountId: input.authorAccountId, access: current?.level ?? 'view' } as const;
    if (mutation.previous && !becameReadable) return { ok: true, value } as const;
    const admittedAccountIds = [input.authorAccountId, input.actorAccountId];
    const recipients = await markAccountsChanged(tx, { accountIds: admittedAccountIds, kind: 'artifact', entityId: input.artifactId });
    await publishWorkflowActionIndexChangedInTx(tx, { workflowId: input.artifactId, recipients, admittedAccountIds,
        previousAccountIds: current && !becameReadable ? admittedAccountIds : [input.authorAccountId] });
    return { ok: true, value } as const;
}

async function readArtifactGrantMutationInTx(tx: Tx, input: ArtifactAccessGrantSetStorageInputV1 & { actorAccountId: string; authentication?: SessionAccessAuthentication; requiredByTeamPolicy?: boolean }) {
    const principal = input.principal;
    const data = { accessLevel: input.accessLevel, createdByAccountId: input.actorAccountId,
        ...(input.requiredByTeamPolicy === true ? { requiredByTeamPolicy: true } : {}) };
    let previous: Readonly<{ accessLevel: ArtifactAccessGrantSetStorageInputV1['accessLevel']; requiredByTeamPolicy: boolean }> | null;
    let upsert: () => Promise<unknown>;
    if (principal.kind === "account") {
        const where = { artifactId_accountId: { artifactId: input.artifactId, accountId: principal.accountId } };
        previous = await tx.artifactGrant.findUnique({ where: { ...where, principalKind: 'account' } });
        upsert = () => tx.artifactGrant.upsert({ where: { ...where, principalKind: 'account' }, create: { principalKind: 'account', artifactId: input.artifactId, accountId: principal.accountId, ...data }, update: data });
    } else if (principal.kind === "team") {
        const where = { artifactId_teamId: { artifactId: input.artifactId, teamId: principal.teamId } };
        previous = await tx.artifactGrant.findUnique({ where: { ...where, principalKind: 'team' } });
        upsert = () => tx.artifactGrant.upsert({ where: { ...where, principalKind: 'team' }, create: { principalKind: 'team', artifactId: input.artifactId, teamId: principal.teamId, ...data }, update: data });
    } else {
        const where = { artifactId_teamGroupId: { artifactId: input.artifactId, teamGroupId: principal.groupId } };
        previous = await tx.artifactGrant.findUnique({ where: { ...where, principalKind: 'group' } });
        upsert = () => tx.artifactGrant.upsert({ where: { ...where, principalKind: 'group' }, create: { principalKind: 'group', artifactId: input.artifactId, teamGroupId: principal.groupId, ...data }, update: data });
    }
    return { previous, upsert };
}

/** Revocation removes unreachable envelopes and reports success without a roster when the caller loses access. */
export async function removeArtifactAccessGrantInTx(tx: Tx, input: ArtifactAccessGrantRemoveInputV1 & { actorAccountId: string; authentication?: SessionAccessAuthentication }): Promise<AccessResult<ArtifactAccessGrantMutationResponseV1>> {
    await acquireArtifactPublicationLocksInTx(tx, input.artifactId, [input.actorAccountId], { intent: "content" });
    const admission = await readArtifactGrantAdmissionInTx(tx, input, input.actorAccountId);
    if (!admission) return { ok: false, error: "artifact_not_found" };
    const { access } = admission;
    if (!mayManageArtifactGrants(access)) return { ok: false, error: "artifact_access_forbidden" };
    if (!await mayManageDeploymentTargetLinkGrantsAsActorInTx(tx, input)) return { ok: false, error: "artifact_access_forbidden" };
    const principal = input.principal;
    if (principal.kind === "group") {
        const group = await tx.teamGroup.findUnique({ where: { id: principal.groupId }, select: { teamId: true } });
        if (!group || group.teamId !== principal.teamId) return { ok: false, error: "artifact_subject_not_found" };
    }
    const where: Prisma.ArtifactGrantWhereInput = { artifactId: input.artifactId,
        ...(principal.kind === 'account' ? { principalKind: 'account', accountId: principal.accountId }
            : principal.kind === 'team' ? { principalKind: 'team', teamId: principal.teamId }
                : { principalKind: 'group', teamGroupId: principal.groupId }) };
    const grant = await tx.artifactGrant.findFirst({ where, select: { requiredByTeamPolicy: true } });
    if (grant?.requiredByTeamPolicy) return { ok: false, error: 'artifact_access_forbidden' };
    const previousAudience = await resolveArtifactAudienceInTx(tx, input.artifactId);
    const deleted = await tx.artifactGrant.deleteMany({ where });
    const audience = await resolveArtifactAudienceInTx(tx, input.artifactId);
    // Only this change's own losses: someone who left the Team earlier may hold the item's last key.
    await tx.artifactKeyEnvelope.deleteMany({ where: { artifactId: input.artifactId,
        recipientAccountId: { in: previousAudience.filter(accountId => !audience.includes(accountId)) } } });
    if (deleted.count > 0) {
        afterTx(tx, () => notifyHumanPresenceAccessChanged({ artifactId: input.artifactId }));
        const recipients = await markAccountsChanged(tx, { accountIds: previousAudience, kind: "artifact", entityId: input.artifactId });
        await publishWorkflowActionIndexChangedInTx(tx, { workflowId: input.artifactId, recipients,
            admittedAccountIds: audience, previousAccountIds: previousAudience });
    }
    const snapshot = await readArtifactGrantMutationSnapshotInTx(tx, admission, input, null);
    return { ok: true, value: { ...snapshot, changed: deleted.count > 0 } };
}

/** Plain-to-E2EE conversion of Versions stored under this Account. Use the same Project audience that prepares keys for the Version. */
export async function readVersionAccountEncryptionMigrationRecipientsInTx(tx: Tx, accountId: string, versionArtifactIds: readonly string[]) {
    const audiences = await resolveArtifactAudiencesInTx(tx, versionArtifactIds, accountId);
    if (audiences.size === 0) return new Map<string, ReturnType<typeof projectResourceRecipientCensusRow>[]>();
    const accounts = await readArtifactCensusAccountsInTx(tx, [...audiences.values()].flat());
    const recipients = new Map(accounts.map(account => [account.account.id, projectResourceRecipientCensusRow({
        ...account, access: { ownerAccountId: accountId, level: 'owner', encryptionMode: 'plain' }, ownerDataEncryptionKey: null,
    })] as const));
    return new Map([...audiences].map(([artifactId, audience]) => [artifactId,
        [...new Set(audience)].sort().flatMap(recipientId => recipients.get(recipientId) ?? [])] as const));
}

/** Current audience plus verified binding and envelope state for a key-holding host. */
export async function readArtifactRecipientCensusInTx(tx: Tx, input: Readonly<{ actorAccountId: string; artifactId: string;
    projectSourceId?: string; projectSourcePatch?: ProjectSourcePublicationPatchV1; versionEnvironmentId?: string; authentication?: SessionAccessAuthentication }>,
    mutationGuard?: ArtifactMutationTransactionGuard,
): Promise<AccessResult<ArtifactAccessRecipientCensusResponseV1>> {
    if (input.projectSourcePatch && !input.projectSourceId) return { ok: false, error: 'artifact_access_forbidden' };
    const row = await tx.artifact.findFirst({ where: artifactAddress(input.artifactId), select: {
        ...artifactAccessFactsSelect(input.actorAccountId), kind: true, dataEncryptionKey: true, provenanceDataEncryptionKey: true,
    } });
    if (!row) return { ok: false, error: "artifact_not_found" };
    const publicationReaders = input.projectSourceId || input.versionEnvironmentId
        ? await readArtifactSourcePublicationReadersInTx(tx, { ...input, artifact: row }) : [];
    if (!publicationReaders) {
        // A caller with no access to this artifact cannot tell it from a missing one.
        const visible = resolveArtifactAccessFromFacts((await withArtifactAccessFactsInTx(tx, [row], input.actorAccountId,
            input.projectSourceId, undefined, input.authentication))[0]!, input.actorAccountId);
        return { ok: false, error: visible ? 'artifact_access_forbidden' : 'artifact_not_found' };
    }
    const candidateAdmission = mutationGuard
        ? await mutationGuard.admitInTx(tx, { actorAccountId: input.actorAccountId, artifactId: input.artifactId })
        : null;
    // The permission of a deploy ends once the deployment has taken its receipt, for reading as for writing.
    if (mutationGuard && !candidateAdmission) return { ok: false, error: 'artifact_access_forbidden' };
    const sourceReaders = [...publicationReaders, ...(candidateAdmission?.sourceReaders ?? [])];
    const admitted = (await withArtifactAccessFactsInTx(tx, [row], input.actorAccountId, undefined, undefined, input.authentication))[0]!;
    const versionPublication = row.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1
        && (input.versionEnvironmentId !== undefined || input.projectSourcePatch !== undefined);
    const access = resolveArtifactAccessFromFacts(versionPublication ? admitted : { ...admitted, sourceReaderAccounts: [...admitted.sourceReaderAccounts, ...sourceReaders] }, input.actorAccountId);
    if (!access) return { ok: false, error: "artifact_not_found" };
    if (!access.encryptionMode) return { ok: false, error: "artifact_content_unavailable" };
    const inspectAudience = versionPublication || mayInspectArtifactAudience(row.kind, access);
    const audienceFacts = inspectAudience ? (await readArtifactAudienceRowsInTx(tx, [input.artifactId]))[0] : undefined;
    const audience = audienceFacts ? [...new Set([...resolveArtifactAudienceFromFacts(audienceFacts),
        ...sourceReaders.map(reader => reader.accountId)])] : [input.actorAccountId];
    const provenanceRecipients = audienceFacts ? resolveArtifactProvenanceRecipientAccountIdsFromFacts(audienceFacts) : undefined;
    const accounts = await readArtifactCensusAccountsInTx(tx, audience);
    const envelopes = audienceFacts?.keyEnvelopes ?? await tx.artifactKeyEnvelope.findMany({ where: { artifactId: input.artifactId,
        recipientAccountId: input.actorAccountId } });
    const callerEnvelopes = access.encryptionMode === 'e2ee' && access.level !== 'owner'
        ? projectArtifactCensusCallerEnvelopes(access, accounts.find(row => row.account.id === input.actorAccountId), envelopes, row.dataEncryptionKey)
        : null;
    return projectArtifactRecipientCensus(input.artifactId, access, row,
        accounts, envelopes, callerEnvelopes, provenanceRecipients);
}

type ArtifactCensusEnvelope = StoredRecipientEnvelope & Readonly<{ recipientAccountId: string; encryptedProvenanceDataKey: Uint8Array | null }>;

type ArtifactCensusCallerEnvelopes = Readonly<{ content: Uint8Array | null; provenance: Uint8Array | null }>;

function projectArtifactCensusCallerEnvelopes(access: Pick<ArtifactAccess, 'owner' | 'canManageGrants'>,
    actor: ArtifactCensusAccount | undefined, envelopes: readonly ArtifactCensusEnvelope[], ownerKeySlot: Uint8Array): ArtifactCensusCallerEnvelopes | null {
    if (!actor) return null;
    const envelope = envelopes.find(row => row.recipientAccountId === actor.account.id);
    if (!envelope) return null;
    const { account, readiness, currentRecipient } = actor;
    const suite = artifactRecipientEnvelopeSuite(access.owner.kind === 'team', ownerKeySlot);
    return {
        content: projectRecipientEnvelope(account, envelope, readiness, currentRecipient, suite),
        provenance: access.canManageGrants && envelope.encryptedProvenanceDataKey ? projectRecipientEnvelope(account,
            { ...envelope, encryptedDataKey: envelope.encryptedProvenanceDataKey }, readiness, currentRecipient, suite) : null,
    };
}

function projectArtifactRecipientCensus(artifactId: string, access: ArtifactAccess,
    row: Pick<StoredArtifactHeader, 'dataEncryptionKey' | 'provenanceDataEncryptionKey'>,
    accounts: readonly ArtifactCensusAccount[],
    envelopes: readonly ArtifactCensusEnvelope[],
    callerEnvelopes: ArtifactCensusCallerEnvelopes | null,
    provenanceRecipients?: ReadonlySet<string>,
): AccessResult<ArtifactAccessRecipientCensusResponseV1> {
    if (!access.encryptionMode || !artifactStoredProvenanceMatchesAccountMode({ mode: access.encryptionMode, artifactId, bodyVersion: 0,
        provenance: null, provenanceDataEncryptionKey: row.provenanceDataEncryptionKey })) return { ok: false, error: 'artifact_content_unavailable' };
    const byAccount = new Map(envelopes.map(envelope => [envelope.recipientAccountId, envelope]));
    const accountById = new Map(accounts.map(account => [account.account.id, account]));
    const plain = access.encryptionMode === 'plain';
    const contentCensus = projectResourceRecipientCensus({ access, ownerDataEncryptionKey: row.dataEncryptionKey,
        callerDataEncryptionKey: callerEnvelopes?.content ?? null, accounts, envelopes });
    if (!contentCensus.ok) return { ok: false, error: 'artifact_content_unavailable' };
    const teamOwned = access.owner.kind === 'team';
    const mayReadPrivate = access.canManageGrants;
    const callerPrivateKey = plain || !mayReadPrivate ? null : !teamOwned && access.level === 'owner'
        ? row.provenanceDataEncryptionKey ? new Uint8Array(row.provenanceDataEncryptionKey) : null : callerEnvelopes?.provenance ?? null;
    const provenanceBasis = !mayReadPrivate ? null : teamOwned ? callerPrivateKey : row.provenanceDataEncryptionKey;
    return { ok: true, value: { ...contentCensus.value, artifactId,
        ...(teamOwned ? { owner: access.owner, canManageGrants: access.canManageGrants, canDelete: access.canDelete } : {}),
        provenanceDataEncryptionKey: !plain && provenanceBasis ? privacyKit.encodeBase64(new Uint8Array(provenanceBasis)) : null,
        callerProvenanceDataEncryptionKey: callerPrivateKey ? privacyKit.encodeBase64(callerPrivateKey) : null,
        recipients: contentCensus.value.recipients.map(content => {
            const canReadProvenance = mayReadPrivate && (provenanceRecipients?.has(content.recipientAccountId) ?? true);
            const envelope = byAccount.get(content.recipientAccountId);
            const ownerEnvelope = content.encryptedDataKey !== null && content.recipientAccountId === access.ownerAccountId
                && parseEncryptedDataKeyEnvelopeV1(row.dataEncryptionKey) !== null;
            const account = accountById.get(content.recipientAccountId);
            const current = canReadProvenance && content.encryptedDataKey !== null && !ownerEnvelope && account && envelope?.encryptedProvenanceDataKey
                ? projectCurrentResourceRecipientEnvelope(account.account, { ...envelope, encryptedDataKey: envelope.encryptedProvenanceDataKey },
                    account.readiness, account.currentRecipient) : null;
            return { ...content,
                canReadProvenance,
                encryptedProvenanceDataKey: canReadProvenance && ownerEnvelope && row.provenanceDataEncryptionKey ? privacyKit.encodeBase64(new Uint8Array(row.provenanceDataEncryptionKey))
                    : current ? privacyKit.encodeBase64(current) : null,
            };
        }) } };
}

/** Commit opaque client-prepared tuples only while owner key, caller and recipient remain current. */
export async function commitArtifactRecipientKeyEnvelopesInTx(tx: Tx, input: ArtifactRecipientKeyEnvelopeCommitInputV1 & { actorAccountId: string; authentication?: SessionAccessAuthentication },
    mutationGuard?: ArtifactMutationTransactionGuard,
): Promise<AccessResult<ArtifactRecipientKeyEnvelopeCommitResponseV1>> {
    if (input.projectSourcePatch && !input.projectSourceId) return { ok: false, error: 'artifact_access_forbidden' };
    // The owed list names no Source, so readers of a setup or of telemetry pins come from the Sources that carry it.
    const scoped = input.projectSourceId !== undefined || input.versionEnvironmentId !== undefined;
    const sourceRow = await tx.artifact.findFirst({ where: { ...artifactAddress(input.artifactId),
        ...(scoped ? {} : { kind: { in: [...projectSourceDirectContentStoredKinds] }, accountId: input.actorAccountId }) },
        select: { ...artifactAccessFactsSelect(), headerVersion: true, bodyVersion: true } });
    const publicationReaders = !sourceRow ? [] : scoped
        ? await readArtifactSourcePublicationReadersInTx(tx, { ...input, artifact: sourceRow })
        : (await readDirectSourceContentReadersInTx(tx, { actorAccountId: input.actorAccountId, artifacts: [sourceRow],
            authentication: input.authentication })).get(input.artifactId) ?? [];
    if (scoped && (!sourceRow || !publicationReaders)) return { ok: false, error: 'artifact_access_forbidden' };
    const admission = await admitArtifactMutationInTx(tx, input, mutationGuard, { intent: 'content',
        additionalAccountIds: publicationReaders?.map(reader => reader.accountId) });
    if (!admission) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    // The parent fence covers the sealed head and the current recipient grants.
    const row = await tx.artifact.findFirst({ where: artifactAddress(input.artifactId), select: {
        ...artifactReadAdmissionSelect(), ...artifactRecipientReadSelect(input.actorAccountId),
        bodyVersion: true, provenance: true,
    } });
    if (!row) return { ok: false, error: 'artifact_not_found' };
    const [currentFacts] = await withArtifactAccessFactsInTx(tx, [row], input.actorAccountId,
        undefined, undefined, input.authentication);
    if (!currentFacts) return { ok: false, error: 'artifact_not_found' };
    const candidateReaders = [...(publicationReaders ?? []), ...(admission.sourceReaders ?? [])];
    const recipientFacts = candidateReaders.length === 0 ? currentFacts : {
        ...currentFacts, sourceReaderAccounts: [...currentFacts.sourceReaderAccounts, ...candidateReaders],
    };
    const versionContent = row.kind === DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1;
    const access = resolveArtifactAccessFromFacts(versionContent ? currentFacts : recipientFacts, input.actorAccountId);
    if (!access) return { ok: false, error: 'artifact_not_found' };
    if (access.encryptionMode === 'plain') return { ok: false, error: 'data_key_not_required' };
    if (access.encryptionMode !== 'e2ee') return { ok: false, error: 'artifact_content_unavailable' };

    const caller = input.projectSourceId !== undefined || isProjectSourceContentStoredKind(row.kind)
        ? await readArtifactForCallerInTx(tx, { ...input, projection: 'headers' })
        : readAdmittedHeader();
    if (!caller.ok) return caller;

    function readAdmittedHeader() {
        const currentAccess = candidateReaders.length === 0 ? access : resolveArtifactAccessFromFacts(currentFacts, input.actorAccountId);
        if (!currentAccess) return { ok: false, error: 'artifact_not_found' } as const;
        const header = projectArtifactHeaderForRecipient(row!, input.actorAccountId, currentAccess,
            undefined, currentFacts.currentRecipient);
        return header.ok ? projectArtifactRevisionMetadata(header.artifact, row!) : header;
    }
    const teamOwned = access.owner.kind === 'team';
    const mayRepairAudience = (versionContent && scoped)
        || (teamOwned ? access.canManageGrants : mayInspectArtifactAudience(row.kind, access));
    if (!mayRepairAudience && input.recipientKeyEnvelopes.some(envelope => envelope.recipientAccountId !== input.actorAccountId)) {
        return { ok: false, error: 'artifact_access_forbidden' };
    }
    const contentBasis = teamOwned ? caller.artifact.dataEncryptionKey : row.dataEncryptionKey;
    const provenanceBasis = teamOwned ? caller.artifact.provenanceDataEncryptionKey : row.provenanceDataEncryptionKey;
    if (!contentBasis || (teamOwned && access.canManageGrants && row.provenanceDataEncryptionKey && !provenanceBasis)) {
        return { ok: false, error: 'artifact_content_unavailable' };
    }
    // Only the personal owner can refresh an existing Account-authored copy.
    const ownerSelfRefreshAccountId = !teamOwned && access.ownerAccountId === input.actorAccountId
        && readEncryptedDataKeyEnvelopeV1Tag(contentBasis) === ENCRYPTED_DATA_KEY_SELF_TAG ? input.actorAccountId : undefined;
    const envelopeCommitError = validateResourceRecipientEnvelopeCommit({
        ...input, ownerDataEncryptionKey: contentBasis, ownerSelfRefreshAccountId,
    });
    if (envelopeCommitError === 'data_key_changed') {
        return { ok: false, error: "artifact_data_key_changed" };
    }
    // The caller's facts name no other Source or folder reader. Use the same audience as the census.
    const [audience] = await withArtifactAccessFactsInTx(tx, [row]);
    const audienceFacts = { ...audience!, sourceReaderAccounts: [...audience!.sourceReaderAccounts, ...candidateReaders] };
    const provenanceRecipients = resolveArtifactProvenanceRecipientAccountIdsFromFacts(audienceFacts);
    const canSealPrivate = (accountId: string) => access.canManageGrants && provenanceRecipients.has(accountId);
    // Older personal clients supplied both wraps. Keep the content write and ignore a wrap outside its managing audience.
    const preparedEnvelopes = teamOwned ? input.recipientKeyEnvelopes : input.recipientKeyEnvelopes.map((envelope): typeof input.recipientKeyEnvelopes[number] => {
        if (envelope.encryptedProvenanceDataKey === undefined || canSealPrivate(envelope.recipientAccountId)) return envelope;
        const { encryptedProvenanceDataKey: _private, ...content } = envelope;
        return content;
    });
    const expectedPrivate = input.expectedProvenanceDataEncryptionKey == null ? null : privacyKit.decodeBase64(input.expectedProvenanceDataEncryptionKey);
    if ((access.canManageGrants && input.expectedProvenanceDataEncryptionKey !== undefined
        || preparedEnvelopes.some(envelope => envelope.encryptedProvenanceDataKey !== undefined)
        || (teamOwned && input.expectedProvenanceDataEncryptionKey !== undefined))
        && !isDeepStrictEqual(provenanceBasis ? new Uint8Array(provenanceBasis) : null, expectedPrivate)) {
        return { ok: false, error: 'artifact_data_key_changed' };
    }
    if (envelopeCommitError === 'invalid_recipient_envelope') return { ok: false, error: 'artifact_invalid_recipient_envelope' };
    // An owner's two copies move together, or the author's metadata would stay sealed to the earlier key.
    if (!preparedEnvelopes.every(envelope => isArtifactProvenanceEnvelopeValid(envelope, !!row.provenanceDataEncryptionKey)
        && (envelope.recipientAccountId !== access.ownerAccountId
            || (envelope.encryptedProvenanceDataKey !== undefined) === !!row.provenanceDataEncryptionKey))) {
        return { ok: false, error: 'artifact_invalid_recipient_envelope' };
    }
    if (teamOwned) {
        if (preparedEnvelopes.some(envelope => envelope.encryptedProvenanceDataKey !== undefined
            && !canSealPrivate(envelope.recipientAccountId))) {
            return { ok: false, error: 'artifact_invalid_recipient_envelope' };
        }
        return { ok: true, value: await applyArtifactRecipientKeyEnvelopesInTx(tx, input, undefined,
            new Set(resolveArtifactAudienceFromFacts(audienceFacts))) };
    }
    let recipientKeyEnvelopes = preparedEnvelopes;
    if (access.level !== 'owner' && recipientKeyEnvelopes.some(envelope => envelope.recipientAccountId !== input.actorAccountId)) {
        // A reader may prepare another person's owed copy, never replace a current one.
        const census = await readArtifactRecipientCensusInTx(tx, input, mutationGuard);
        if (!census.ok) return census;
        const owed = new Set(listOwedResourceRecipientsV1(census.value, { provenance: census.value.provenanceDataEncryptionKey != null })
            .map(recipient => recipient.recipientAccountId));
        recipientKeyEnvelopes = recipientKeyEnvelopes.filter(({ recipientAccountId }) =>
            recipientAccountId === input.actorAccountId || owed.has(recipientAccountId));
    }
    const admittedRecipients = versionContent ? new Set([
        ...resolveArtifactAudienceFromFacts(audience!), ...candidateReaders.map(reader => reader.accountId),
    ]) : undefined;
    const committed = await applyArtifactRecipientKeyEnvelopesInTx(tx,
        { ...input, recipientKeyEnvelopes, ownerSelfRefreshAccountId }, artifactGrantFacts(audienceFacts), admittedRecipients);
    return { ok: true, value: { ...committed, skippedRecipientAccountIds: [...committed.skippedRecipientAccountIds,
        ...preparedEnvelopes.filter(envelope => !recipientKeyEnvelopes.includes(envelope)).map(envelope => envelope.recipientAccountId)] } };
}

/** Both fenced commits and Account transitions revalidate recipients through this owner. */
export async function applyArtifactRecipientKeyEnvelopesInTx(tx: Tx, input: Readonly<{
    artifactId: string;
    recipientKeyEnvelopes: readonly ArtifactRecipientKeyEnvelopeInputV1[];
    /** Only the owner may replace their own copy; every other caller leaves it out. */
    actorAccountId?: string;
    ownerSelfRefreshAccountId?: string;
}>, admittedFacts?: ReturnType<typeof artifactGrantFacts>,
    admittedRecipients?: ReadonlySet<string>): Promise<ArtifactRecipientKeyEnvelopeCommitResponseV1> {
    const newlyReadable = new Set<string>();
    const adapter: typeof artifactRecipientEnvelopeStorageAdapter = { ...artifactRecipientEnvelopeStorageAdapter,
        ...(admittedFacts ? { readAccessFactsInTx: async () => admittedFacts } : {}),
        async writeRecipientEnvelopeInTx(tx, artifactId, envelope) {
            if (admittedFacts?.ownerAccountId === envelope.recipientAccountId) return replaceArtifactOwnerKeyCopyInTx(tx, artifactId, envelope);
            if (await writeArtifactRecipientEnvelopeInTx(tx, artifactId, envelope)) newlyReadable.add(envelope.recipientAccountId);
        },
        async publishRecipientsChangedInTx(tx, artifactId, accountIds) {
            const recipients = await markAccountsChanged(tx, { accountIds: [...accountIds], kind: 'artifact', entityId: artifactId });
            await publishWorkflowActionIndexChangedInTx(tx, { workflowId: artifactId,
                recipients: recipients.filter(recipient => newlyReadable.has(recipient.accountId)),
                admittedAccountIds: accountIds });
        },
    };
    if (admittedRecipients) return applyAdmittedResourceRecipientKeyEnvelopesInTx(tx, adapter, {
        resourceId: input.artifactId, recipientKeyEnvelopes: input.recipientKeyEnvelopes, admittedRecipientAccountIds: admittedRecipients,
        ownerSelfRefreshAccountId: input.ownerSelfRefreshAccountId,
    });
    return applyResourceRecipientKeyEnvelopesInTx(tx, adapter, { ...input, resourceId: input.artifactId });
}

/** The owner's copy lives on the Artifact itself. Resealing it changes no content, so the item keeps its last-changed time. */
async function replaceArtifactOwnerKeyCopyInTx(tx: Tx, artifactId: string, envelope: ArtifactRecipientKeyEnvelopeInputV1): Promise<void> {
    const { updatedAt } = await tx.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: { updatedAt: true } });
    await tx.artifact.update({ where: { id: artifactId }, data: { updatedAt,
        dataEncryptionKey: privacyKit.decodeBase64(envelope.encryptedDataKey),
        ...(envelope.encryptedProvenanceDataKey === undefined ? {}
            : { provenanceDataEncryptionKey: privacyKit.decodeBase64(envelope.encryptedProvenanceDataKey) }) } });
}

async function writeArtifactRecipientEnvelopeInTx(tx: Tx, artifactId: string,
    envelope: ArtifactRecipientKeyEnvelopeInputV1, options?: { preserveReadable: true }): Promise<boolean> {
    const bytes = privacyKit.decodeBase64(envelope.encryptedDataKey);
    const previous = await tx.artifactKeyEnvelope.findUnique({ where: { artifactId_recipientAccountId: {
        artifactId, recipientAccountId: envelope.recipientAccountId } },
        select: { recipientContentPublicKeyFingerprint: true, encryptedDataKey: true } });
    const alreadyReadable = previous?.recipientContentPublicKeyFingerprint === envelope.recipientContentPublicKeyFingerprint
        && parseEncryptedDataKeyEnvelopeV1(previous.encryptedDataKey) !== null;
    if (options?.preserveReadable && alreadyReadable) return false;
    const data = { encryptedDataKey: bytes, recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
        ...(envelope.encryptedProvenanceDataKey === undefined
            ? previous && previous.recipientContentPublicKeyFingerprint !== envelope.recipientContentPublicKeyFingerprint
                ? { encryptedProvenanceDataKey: null } : {}
            : { encryptedProvenanceDataKey: privacyKit.decodeBase64(envelope.encryptedProvenanceDataKey) }) };
    await tx.artifactKeyEnvelope.upsert({ where: { artifactId_recipientAccountId: {
        artifactId, recipientAccountId: envelope.recipientAccountId } },
        create: { artifactId, recipientAccountId: envelope.recipientAccountId, ...data }, update: data });
    return !alreadyReadable;
}

/** Only Artifact persistence/provenance semantics remain in this adapter. */
const artifactRecipientEnvelopeStorageAdapter: ResourceRecipientEnvelopeStorageAdapter<ArtifactRecipientKeyEnvelopeInputV1> = {
    // Delegate at call time: the grant adapter sits in a runtime import cycle (teams ↔ discussions ↔ artifacts).
    readAccessFactsBatchInTx: (tx, resourceIds, actorAccountId) => artifactGrantStorageAdapter.readAccessFactsBatchInTx(tx, resourceIds, actorAccountId),
    readAccessFactsInTx: (tx, resourceId, actorAccountId) => artifactGrantStorageAdapter.readAccessFactsInTx(tx, resourceId, actorAccountId),
    async writeRecipientEnvelopeInTx(tx, artifactId, envelope) {
        await writeArtifactRecipientEnvelopeInTx(tx, artifactId, envelope);
    },
    async publishRecipientsChangedInTx(tx, artifactId, accountIds) {
        await markAccountsChanged(tx, { accountIds: [...accountIds], kind: 'artifact', entityId: artifactId });
    },
};
