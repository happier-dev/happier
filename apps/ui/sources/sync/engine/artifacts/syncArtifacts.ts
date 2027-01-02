import { readBoundDesignCoverV1, type DesignCoverAddressV1, type DesignCoverPictureV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { SAVED_CONTENT_AUTHORSHIP_REQUIRED, createActionExecuteFailureError, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { deriveAccountPrivateArtifactCreateIdentityV1, derivePrivateArtifactSourceIdV1, makeOwnedLibraryArtifactIdV1, recognizesOwnedLibraryArtifactIdV1, selectOriginalArtifactContentRootV1 } from '@happier-dev/protocol/artifacts/idScope';
import { clearRecoverySelectedResealHistory, type RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { mayRecognizeOwnedResourceIdV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PairingContentRelinkRequiredError } from '@happier-dev/protocol/crypto/pairingProvisioning';
import type { ArtifactRevisionAcceptanceV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ApprovalProfileRulesChangeV1 } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { AccountRecipientKeyUnavailableError, resolveResourceBirthEnvelopeV1, sealAccountRecipientDataKey, sealResourceRecipientKeyEnvelopesV1, type OwnAccountSealActorV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { lendHttpConditionalTransportScope } from '@/sync/api/httpConditionalCache';
import { readAccountResourceSealRecipient } from '@/sync/api/account/readAccountResourceSealRecipient';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { whenLaunchUsable } from '@/boot/launchCurtain';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { readKeylessArtifactReason, type KeylessArtifactReader } from './readKeylessArtifactReason';
import { readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client/account/accountModeAdmission';
import type { ArtifactIdScopeV1 } from '@happier-dev/protocol';
import type { AccountEncryptionModeResponse } from '@happier-dev/protocol/account/encryptionMode';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { doesApprovalInventoryKindMatchHeader, isArtifactRowClassified, type ArtifactInventoryPublication } from '@/sync/domains/artifacts/artifactInventory';
import { resolveArtifactReadOnlyViewer } from '@/components/artifacts/artifactReadOnlyViewer';
import { resolveFileViewerKind } from '@/scm/utils/filePresentation';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { deriveArtifactKindV1, deriveArtifactKindWriteItemV1, resolveArtifactDataKeyPurposeV1, resolveArtifactLibraryItemOwnKeyPurposeV1, shouldSealArtifactOwnDataKeyCopyV1, tryDeriveArtifactStoredKindV1, writeArtifactKindBatchesV1,
    type ArtifactKindWriteBatchInputV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { deriveApprovalArtifactQueryHintsV1, isApprovalArtifactKindV1, type ApprovalArtifactStateV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { readApprovalTranscriptVisualPublicationV1 } from '@happier-dev/protocol/sessions/board/transcriptReference';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { areServerAccountScopesEqual, createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { digest } from '@/platform/digest';
import { fetchChanges, fetchCurrentChangesCursor } from '@/sync/api/session/apiChanges';
import { loadSyncTuning } from '@/sync/runtime/syncTuning';
import { loadArtifactInventoryWarmCache, saveArtifactInventoryWarmCache, type ArtifactInventoryWarmCache } from '@/sync/domains/state/warmCachePersistence';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import type { CoordinationMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { log } from '@/log';
import { randomUUID } from '@/platform/randomUUID';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { createServerFetchForActiveServer, type ServerFetch } from '@/sync/http/client';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import {
    admitAppArtifactPlainMode,
    type ArtifactApiOptions,
    createArtifact as createArtifactApi,
    createArtifactAccessApi,
    fetchArtifact as fetchArtifactApi,
    fetchArtifactListPage,
    fetchTeamArtifactCreateRecipients,
    artifactTeamSignInError,
    fetchArtifactReadBatch,
    encodeArtifactListCursor,
    postArtifactKindWriteBatch,
    updateArtifact as updateArtifactApi,
    fetchArtifactRevisions,
    fetchArtifactBodyRevision,
    fetchArtifactBlob,
    fetchDesignCover,
    uploadArtifactContent,
    restoreArtifactRevision,
} from '@/sync/api/artifacts/apiArtifacts';
import type { Encryption } from '@/sync/encryption/encryption';
import type { CryptoWorkerWorkClass } from '@/sync/encryption/nativeCryptoWorker/types';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { projectArtifactHeaderForDisplay } from '@/sync/domains/artifacts/projectArtifactHeaderForDisplay';
import {
    artifactAccessProjection, artifactStorageIdentity, decodePlainArtifactBody, decodePlainArtifactHeader,
    decodePlainArtifactHeaderRaw, normalizePlainArtifactRow, requireArtifactBodyKind,
} from '@/sync/domains/artifacts/normalizePlainArtifactRow';
import { HappyError } from '@/utils/errors/errors';
import { parseToken, readTokenAccountId } from '@/utils/auth/parseToken';
import type {
    Artifact,
    ArtifactBodyInput,
    ArtifactCreateRequest,
    ArtifactListItem,
    ArtifactLockedReason,
    ArtifactReadableListItem,
    ArtifactHtmlPreview,
    ArtifactUpdateRequest,
    ArtifactUpdateResponse,
    DecryptedArtifact,
} from '@/sync/domains/artifacts/artifactTypes';
import { projectArtifactOwnerFacts, readArtifactOwnerKey } from '@/sync/domains/artifacts/artifactOwnerAccess';
import type { ArtifactHeader } from '@/sync/domains/artifacts/artifactTypes';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent, isPlainArtifactDataKeyMarker } from '@happier-dev/protocol/storage/artifactStoredContent';
import { ArtifactBodyV1Schema, ArtifactBodyEnvelopeV1StoredSchema, createArtifactBodyEnvelopeV1, ArtifactSavedByV1Schema, type ArtifactBodyEnvelopeV1, type ArtifactSavedByV1, type ArtifactWorkspaceSourceV1, ArtifactBlobReferenceV1Schema, type ArtifactBlobReferenceV1, type ArtifactBodyV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { artifactKindRequiresSharedAudienceV1, artifactKindRequiresTextBodyV1, getArtifactUseTargetV1, isAddressedArtifactReadAllowedV1, readArtifactSharedAudienceV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { openArtifactForSealing, openSealedArtifactHeader, sealArtifactHeader } from '@/sync/domains/artifacts/artifactSealedHeader';
import { admitArtifactRecipientsV1, runArtifactRecipientKeyPreparationV1, sealArtifactRecipientKeyEnvelopesV1, prepareOwedArtifactRecipientKeysV1 } from '@happier-dev/protocol/artifacts/artifactRecipientKeyPreparationV1';
import { withArtifactExcerptV1 } from '@happier-dev/protocol/artifacts/artifactExcerptV1';
import { canShareArtifactWriteContentV1, prepareArtifactHeaderForRevisionV1, prepareArtifactHeaderForBodyV1 } from '@happier-dev/protocol/artifacts/artifactHeaderRestorationV1';
import { preserveSkillCreatorV1 } from '@happier-dev/protocol/prompts/library/skills/skillCreatorV1';
import { ArtifactPublicAudienceV1ReadSchema, readArtifactUpdateRestoreSourceV1, type ArtifactRevisionV1, type ArtifactStoredBodyRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { isArtifactReadHeaderVersionAvailableV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';
import { PROJECT_SETUP_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/projects/projectSetupV1';
import { isArtifactHtmlHeaderV1, artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { listArtifactHeadersV1, selectArtifactHeaderPageV1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { hashArtifactBinaryContent, openArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { openArtifactPrivateRevisionMetadata, openArtifactReadDetails, sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope';
import { hasArtifactManagerRevisionFactsV1, projectArtifactReaderRevisionFactsV1, writeArtifactVersionLocationV1, type ArtifactVersionLocationWriteV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { writeArtifactVersionPictureFactV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { readArtifactBodyEditionFactsV1, type ArtifactBodyEditionFactsV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { recordArtifactVersionChecksV1, type ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import type { ReturnedCheckV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { ArtifactHttpReadV1Schema, canWriteArtifactRevisionProvenanceV1, type ArtifactAccessRecipientCensusResponseV1, type ArtifactHttpReadV1, type ArtifactReadAudienceV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { REVIEW_ARTIFACT_KIND_V1, artifactDataKeyOpeningPurposesV1, type ArtifactDataKeyOpeningPurposeV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { hasResourceAccessLevelV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import { computeReviewContentArtifactTagV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

/** What the stored header says it was sealed for, so a save keeps it. An owner's own save also says whose item it is. */
async function readStoredSealedFor(codec: ArtifactEncryption, current: DecryptedArtifact, storedHeader: string | undefined, credentials: AuthCredentials) {
    const sealedFor = storedHeader ? (await openSealedArtifactHeader(codec, current.id, storedHeader))?.sealedFor : null;
    if (sealedFor?.ownerAccountId && current.ownerAccountId && current.owner?.kind !== 'team'
        && sealedFor.ownerAccountId !== current.ownerAccountId) {
        throw Object.assign(new Error('Artifact owner key is unavailable'), { code: 'artifact_content_unavailable' });
    }
    return current.access === 'owner' && !sealedFor?.teamId ? { ownerAccountId: readTokenAccountId(credentials), ...sealedFor } : sealedFor;
}

/** An encrypted item whose header was made before items named themselves. It gets its name with the next save. */
export async function lacksArtifactName(artifact: DecryptedArtifact, artifactDataKeys: ArtifactDataKeyCache): Promise<boolean> {
    const dataKey = artifactDataKeys.get(artifact.id)?.dataKey;
    const header = artifact.storageIdentity?.header;
    if (!artifact.isDecrypted || artifact.storageMode !== 'e2ee' || !dataKey || !header) return false;
    return (await openSealedArtifactHeader(new ArtifactEncryption(dataKey), artifact.id, header))?.sealedFor === null;
}

function prepareArtifactBody(input: ArtifactBodyInput): ArtifactBodyV1 | null {
    if (input !== null && typeof input === 'object' && 'bytes' in input) return ArtifactBlobReferenceV1Schema.parse({
        blobId: randomUUID(), mime: input.mime, sizeBytes: input.bytes.length, sha256: hashArtifactBinaryContent(input.bytes),
    });
    return input === null ? null : ArtifactBodyV1Schema.parse(input);
}

async function requireArtifactHtmlWriteContent(params: Readonly<{
    header: Readonly<Record<string, unknown>>;
    body: ArtifactBodyInput;
    signal?: AbortSignal;
    readReference?: (reference: ArtifactBlobReferenceV1) => Promise<Uint8Array>;
}>): Promise<void> {
    if (!isArtifactHtmlHeaderV1(params.header)) return;
    try {
        if (typeof params.body === 'string') artifactHtmlBundleFromBodyV1(params.body);
        else if (params.body !== null && 'bytes' in params.body) artifactHtmlBundleFromBodyV1(params.body.bytes, params.body.mime);
        else if (params.body !== null && params.readReference) {
            artifactHtmlBundleFromBodyV1(await params.readReference(params.body), params.body.mime);
        } else throw new Error('HTML content is unavailable');
    } catch {
        throwIfAborted(params.signal);
        throw new HappyError('HTML Artifact content is invalid', false, { code: 'artifact_html_content_invalid' });
    }
}

async function sharedArtifactWriteContext(params: Readonly<{
    credentials: AuthCredentials; request?: ArtifactApiOptions['request']; signal?: AbortSignal;
    serverId?: string; readTransport?: ArtifactApiOptions['readTransport'];
    artifactId: string; current: DecryptedArtifact; header: Readonly<Record<string, unknown>>; candidateBody?: ArtifactBodyV1 | null;
}>) {
    const currentHeader = params.current.rawHeader;
    if (!artifactKindRequiresSharedAudienceV1(currentHeader?.kind) && !artifactKindRequiresSharedAudienceV1(params.header.kind)) return undefined;
    if (!currentHeader) throw Object.assign(new Error('artifact_content_unavailable'), { code: 'content_unavailable' });
    const candidate = { artifactId: params.artifactId, header: currentHeader,
        ...projectArtifactOwnerFacts(params.current), access: params.current.access };
    if (params.candidateBody !== undefined && canShareArtifactWriteContentV1(candidate, params.header, params.candidateBody)) return undefined;
    // A cached private row can precede publication. Re-read exposure at the same
    // authenticated boundary as CLI writes instead of trusting cached none.
    const artifact = await fetchArtifactApi(params.credentials, params.artifactId, { ...params, fresh: true });
    const current = { artifactId: params.artifactId, header: currentHeader, ...projectArtifactOwnerFacts(artifact), access: artifact.access,
        publicAudience: artifact.publicAudience };
    const shared = await readArtifactSharedAudienceV1({ current, signal: params.signal,
        readGrants: () => createArtifactAccessApi(params.credentials, params).list({ artifactId: params.artifactId }, params.signal) });
    throwIfAborted(params.signal);
    return { current, shared };
}

type ArtifactContentProjection = Omit<Artifact, 'ownerAccountId' | 'access' | 'encryptionMode'>
    & Partial<Pick<Artifact, 'ownerAccountId' | 'access'>>;

/**
 * An unwrapped artifact data key together with the exact wrapped envelope it came
 * from. Unwrapping is a pure function of (envelope, account content key) and the
 * account content key is fixed for the lifetime of an `Encryption` instance, so a
 * byte-identical envelope never has to be opened twice. Keeping the envelope beside
 * the key is what makes "unchanged" checkable — a bare key cannot tell a rotated
 * envelope from an unchanged one, which is why the previous cache was written on
 * every refresh and read by no refresh.
 */
export type ArtifactDataKeyCacheEntry = Readonly<{
    envelope: string;
    dataKey: Uint8Array;
    /** What the envelope was sealed for: the purpose it opened with. */
    purpose?: ArtifactDataKeyOpeningPurposeV1;
    /**
     * The opened list header beside the exact ciphertext it came from. Opening is a pure
     * function of (data key, ciphertext), so a refresh whose header is byte-identical
     * reuses it instead of opening every row of an unchanged inventory again.
     */
    header?: Readonly<{ ciphertext: string; raw: Readonly<Record<string, unknown>> }>;
    provenanceEnvelope?: string | null;
    provenanceDataKey?: Uint8Array;
}>;

export type ArtifactDataKeyCache = Map<string, ArtifactDataKeyCacheEntry>;

/** Answers a key that could not be read; `false` still fails the whole read. */
type ArtifactKeyUnavailable = (error: unknown, artifactId: string) => void | boolean;

/** An App linked without the current Account key refuses only the items that need it; any other failure fails the read. */
export function collectArtifactRelinkRefusals() {
    const refused = new Map<string, unknown>();
    return {
        onUnavailable: (error: unknown, artifactId: string): boolean => {
            const code = readActionErrorCodeV1(error);
            if (!(error instanceof PairingContentRelinkRequiredError) && code !== SAVED_CONTENT_AUTHORSHIP_REQUIRED
                && !isAccountModeDowngradeUnverifiedError(error)) return false;
            refused.set(artifactId, error);
            return true;
        },
        has: (artifactId: string): boolean => refused.has(artifactId),
        throwIfRefused: (artifactId: string): void => {
            const error = refused.get(artifactId);
            if (error) throw error;
        },
    };
}

/**
 * Single owner of "which artifact data keys must actually be unwrapped".
 *
 * Reuses every entry whose server-reported envelope is byte-identical, opens the
 * remainder in a batch per purpose (`decryptEncryptionKeys` owns the native-worker routing
 * decision and can only make it for a batch it is given whole), and drops the
 * cached entry for any artifact whose envelope failed to open so a rotated key is
 * never served from a stale unwrap. Plaintext-mode artifacts carry a marker rather
 * than an envelope and never reach the batch.
 */
async function resolveArtifactDataKeys(params: {
    artifacts: readonly Pick<Artifact, 'id' | 'dataEncryptionKey' | 'provenanceDataEncryptionKey' | 'kindHint'>[];
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    provenanceKeys?: Map<string, Uint8Array | null>;
    credentials?: AuthCredentials;
    workClass?: CryptoWorkerWorkClass;
    onUnavailable?: ArtifactKeyUnavailable;
}): Promise<Map<string, Uint8Array | null>> {
    const { artifacts, encryption, artifactDataKeys, provenanceKeys } = params;
    const resolved = new Map<string, Uint8Array | null>();
    type KeyOpening = {
        artifactId: string;
        envelope: string;
        purposes: readonly (ArtifactDataKeyOpeningPurposeV1 | 'artifact-provenance')[];
        publish: (key: Uint8Array | null, purpose: ArtifactDataKeyOpeningPurposeV1) => void;
    };
    let pending: KeyOpening[] = [];
    const publishProvenance: Array<() => void> = [];
    const recoveryRead = encryption?.beginSessionRecoveryHistoryRead();
    let currentRoot: ReturnType<Encryption['copyCurrentAccountContentRoot']> | undefined;
    let history: Promise<RecoverySelectedResealHistory> | undefined;
    let historyUnavailable = false;
    const recognizesOwnId = async (id: string, selfCopy: boolean) => {
        if (!encryption || !mayRecognizeOwnedResourceIdV1(id)) return false;
        const root = await (currentRoot ??= encryption.copyCurrentAccountContentRoot().catch(() => undefined));
        if (!root) return false;
        const recognizes = (candidate: Uint8Array) => recognizesOwnedLibraryArtifactIdV1(candidate, id);
        if (recognizes(root)) return true;
        if (selfCopy) return false;
        try {
            const previous = await (history ??= encryption.createAccountContentHistoryReader(undefined, recoveryRead)?.());
            return previous?.predecessorContentRoots.some(recognizes) ?? false;
        } catch (error) {
            historyUnavailable = true;
            throw error;
        }
    };
    const refuse = (id: string, error: unknown) => {
        if (!params.onUnavailable || params.onUnavailable(error, id) === false) throw error;
        return false;
    };
    const admitUnproven = async (id: string, selfCopy: boolean) => {
        try {
            if (!await recognizesOwnId(id, selfCopy)) return true;
        } catch (error) {
            return refuse(id, error);
        }
        return refuse(id, createActionExecuteFailureError({
            ok: false, errorCode: SAVED_CONTENT_AUTHORSHIP_REQUIRED, error: SAVED_CONTENT_AUTHORSHIP_REQUIRED, effectAttempted: false,
        }));
    };
    const custody = params.credentials ? readAccountE2eeCustody(params.credentials) : encryption ? 'active' : 'absent';

    try {
    for (const artifact of artifacts) {
        const { id, dataEncryptionKey: envelope, provenanceDataEncryptionKey: provenanceEnvelope } = artifact;
        if (typeof envelope !== 'string' || envelope.length === 0 || isPlainArtifactDataKeyMarker(envelope)) {
            artifactDataKeys.delete(id);
            if (custody === 'active' && isPlainArtifactDataKeyMarker(envelope)) {
                try { admitAppArtifactPlainMode({ own: await recognizesOwnId(id, false), custody }); }
                catch (error) { refuse(id, error); continue; }
            }
            resolved.set(id, null);
            continue;
        }
        const cached = artifactDataKeys.get(id);
        const sameContentKey = cached?.envelope === envelope;
        if (sameContentKey) {
            resolved.set(id, cached.dataKey);
        } else {
            if (readEncryptedDataKeyEnvelopeV1Base64Tag(envelope) !== ENCRYPTED_DATA_KEY_SELF_TAG && !await admitUnproven(id, false)) {
                artifactDataKeys.delete(id);
                resolved.set(id, null);
                continue;
            }
            pending.push({ artifactId: id, envelope, purposes: artifactDataKeyOpeningPurposesV1(artifact.kindHint), publish: (dataKey, purpose) => {
                if (dataKey) artifactDataKeys.set(id, { envelope, dataKey, purpose });
                else artifactDataKeys.delete(id);
                resolved.set(id, dataKey);
            } });
        }
        if (!provenanceKeys || !provenanceEnvelope) continue;
        if (sameContentKey && cached.provenanceEnvelope === provenanceEnvelope && cached.provenanceDataKey) {
            provenanceKeys.set(id, cached.provenanceDataKey);
        } else {
            pending.push({ artifactId: id, envelope: provenanceEnvelope, purposes: ['artifact-provenance'], publish: dataKey => {
                publishProvenance.push(() => {
                    const entry = artifactDataKeys.get(id);
                    if (entry?.envelope === envelope && entry.dataKey === resolved.get(id)) {
                        artifactDataKeys.set(id, { ...entry, provenanceEnvelope, provenanceDataKey: dataKey ?? undefined });
                    }
                    provenanceKeys.set(id, dataKey);
                });
            } });
        }
    }

    // Nearly every row opens in the first pass; the next one holds only those with another purpose to try.
    for (let attempt = 0; pending.length > 0; attempt += 1) {
        const openings = pending;
        pending = [];
        for (const purpose of new Set(openings.flatMap(entry => entry.purposes[attempt] ?? []))) {
            const batch = openings.filter(entry => entry.purposes[attempt] === purpose);
            if (batch.length === 0) continue;
            const keys = encryption ? await encryption.decryptEncryptionKeys(batch.map(entry => entry.envelope), {
                ...(purpose === 'library-item'
                    ? { dataKeyPurpose: purpose, artifactIds: batch.map(entry => entry.artifactId) }
                    : { dataKeyPurpose: purpose }),
                workClass: purpose === 'account-notice' ? 'interactive' : params.workClass,
                currentDataKeyOnly: historyUnavailable, recoveryHistory: recoveryRead,
                onUnavailable: params.onUnavailable && ((index, error) => {
                    if (params.onUnavailable?.(error, batch[index]!.artifactId) === false) return false;
                    // An App to link again lacks its current key; that says nothing about the earlier ones.
                    if (!(error instanceof PairingContentRelinkRequiredError)) historyUnavailable = true;
                    return true;
                }),
            }) : [];
            for (const [index, entry] of batch.entries()) {
                const key = keys[index] ?? null;
                if (!key && attempt + 1 < entry.purposes.length) pending.push(entry);
                else {
                    const admitted = purpose === 'artifact-provenance' || purpose === 'library-item' && key
                        || readEncryptedDataKeyEnvelopeV1Base64Tag(entry.envelope) !== ENCRYPTED_DATA_KEY_SELF_TAG
                        || await admitUnproven(entry.artifactId, true);
                    entry.publish(admitted ? key : null, purpose === 'artifact-provenance' ? 'artifact' : purpose);
                }
            }
        }
    }
    publishProvenance.forEach(publish => publish());
    return resolved;
    } finally {
        (await currentRoot?.catch(() => undefined))?.fill(0);
        clearRecoverySelectedResealHistory(await history?.catch(() => undefined));
        recoveryRead?.dispose();
    }
}

export async function resolveArtifactDataKey(params: {
    artifact: Pick<Artifact, 'id' | 'dataEncryptionKey' | 'kindHint'>;
    credentials?: AuthCredentials;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    workClass?: CryptoWorkerWorkClass;
}): Promise<Uint8Array | null> {
    const resolved = await resolveArtifactDataKeys({
        artifacts: [params.artifact],
        encryption: params.encryption,
        credentials: params.credentials,
        artifactDataKeys: params.artifactDataKeys,
        workClass: params.workClass,
    });
    return resolved.get(params.artifact.id) ?? null;
}

function requireArtifactEncryption(encryption: Encryption | null): Encryption {
    if (!encryption) {
        throw new Error('Account encryption material is unavailable for an encrypted artifact');
    }
    return encryption;
}

function artifactRevisionProvenance(credentials: AuthCredentials, savedBy?: ArtifactSavedByV1 | null,
    restoredFromBodyVersion?: number, source?: ArtifactWorkspaceSourceV1, checks?: readonly ReturnedCheckV1[]): ArtifactRevisionProvenanceV1 | undefined {
    if (savedBy === null) return undefined;
    // No attributable Account without an authenticated token subject.
    const accountId = readTokenAccountId(credentials);
    const actor = savedBy ?? (accountId ? ArtifactSavedByV1Schema.parse({ kind: 'person', accountId }) : undefined);
    return actor ? recordArtifactVersionChecksV1({ savedBy: actor, ...(source ? { source } : {}),
        ...(restoredFromBodyVersion === undefined ? {} : { restoredFromBodyVersion }) }, checks, actor, Date.now()) : undefined;
}

export async function resolveArtifactProvenanceDataKey(params: Readonly<{
    artifact: Pick<Artifact, 'id' | 'provenanceDataEncryptionKey'>;
    encryption: Encryption | null; artifactDataKeys: ArtifactDataKeyCache;
    workClass?: CryptoWorkerWorkClass;
}>): Promise<Uint8Array | null> {
    const envelope = params.artifact.provenanceDataEncryptionKey;
    const cached = params.artifactDataKeys.get(params.artifact.id);
    if (!envelope) return null;
    if (cached?.provenanceEnvelope === envelope && cached.provenanceDataKey) return cached.provenanceDataKey;
    const dataKey = params.encryption ? await params.encryption.decryptEncryptionKey(envelope, {
        dataKeyPurpose: 'artifact-provenance', workClass: params.workClass,
    }) : null;
    if (cached) params.artifactDataKeys.set(params.artifact.id, { ...cached, provenanceEnvelope: envelope,
        provenanceDataKey: dataKey ?? undefined });
    return dataKey;
}

async function openArtifactProvenance(params: Readonly<{
    artifact: Pick<Artifact, 'id' | 'provenance' | 'provenanceDataEncryptionKey' | 'bodyVersion'> & Partial<Pick<Artifact, 'access' | 'owner'>>;
    mode: 'plain' | 'e2ee'; encryption: Encryption | null; artifactDataKeys: ArtifactDataKeyCache;
    resolvedProvenanceDataKey?: Uint8Array | null;
    contentDataKey?: Uint8Array | null;
    workClass?: CryptoWorkerWorkClass;
}>) {
    if (params.artifact.bodyVersion === undefined) return { provenance: undefined, detailsOpened: undefined };
    const dataKey = params.mode === 'e2ee' && params.artifact.provenance != null ? params.resolvedProvenanceDataKey !== undefined
        ? params.resolvedProvenanceDataKey : await resolveArtifactProvenanceDataKey(params) : null;
    return openArtifactReadDetails({ mode: params.mode, artifactId: params.artifact.id, reader: params.artifact,
        bodyVersion: params.artifact.bodyVersion, provenance: params.artifact.provenance, dataKey, contentDataKey: params.contentDataKey });
}

async function readArtifactOwnerSealRecipient(params: Readonly<{
    credentials: AuthCredentials; encryption: Encryption | null; request?: ArtifactApiOptions['request']; signal?: AbortSignal; serverId?: string;
    accountId?: string; homeId?: string; isCurrent?: () => boolean;
}>) {
    const snapshot = params.serverId ? undefined : getActiveServerSnapshot();
    const serverId = params.serverId ?? snapshot?.serverId;
    const lifetime = serverId ? readCurrentServerCredentialAccountScopeLifetime(serverId) : null;
    const transport = params.request ?? createServerFetchForActiveServer(snapshot);
    const accountId = params.accountId ?? lifetime?.scope.accountId;
    const homeId = params.homeId ?? (serverId ? resolvePortableServerIdentityForRoutingId(serverId) : null);
    const isCurrent = params.isCurrent ?? lifetime?.isCurrent;
    if (!accountId || !homeId || !isCurrent) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
    return await readAccountResourceSealRecipient({
        request: lendHttpConditionalTransportScope((path: string, init?: RequestInit) => {
            const headers = new Headers(init?.headers);
            headers.set('Authorization', `Bearer ${params.credentials.token}`);
            return transport(path, { ...init, headers }, { includeAuth: false });
        }, transport),
        homeId, accountId, signal: params.signal,
        readLocalXWingPublicKey: async () => await params.encryption?.readOwnAccountXWingPublicKey(),
        assertCurrent: () => { if (!isCurrent()) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent'); },
    });
}

/** This Account's own copies are sealed to the key this device derives. */
function readArtifactSealActor(params: Readonly<{ credentials: AuthCredentials; encryption: Encryption | null }>): OwnAccountSealActorV1 | null {
    const accountId = readTokenAccountId(params.credentials);
    return accountId ? { accountId, readXWingPublicKey: async () => await params.encryption?.readOwnAccountXWingPublicKey() } : null;
}

/** Whom the person chose for an item, from the share being made now or from their own record. */
export type ReadArtifactShareAdmissions = Parameters<typeof admitArtifactRecipientsV1>[1]['readRecorded'];

/** The person's own record of the Artifacts they shared, read once for a whole pass and only when somebody waits for a key. */
function readRecordedArtifactShares(params: Readonly<{ credentials: AuthCredentials; serverId?: string; signal?: AbortSignal }>): ReadArtifactShareAdmissions {
    let recorded: ReturnType<ReadArtifactShareAdmissions> | undefined;
    return () => recorded ??= (async () => {
        // The Account whose content this is, whether or not a screen has read its sign-in yet.
        const scope = createServerAccountScope(
            resolveServerProfileScopeIdForIdentifier(params.serverId ?? getActiveServerSnapshot().serverId), readTokenAccountId(params.credentials));
        const { readItemShareAdmissionsIfReadable } = await import('@/sync/ops/teams/shareRecordTransport');
        const admissions = scope ? await readItemShareAdmissionsIfReadable(scope, 'artifact', params.signal) : null;
        return admissions && (census => admissions(census.artifactId));
    })();
}

type ArtifactProvenanceWrite = Readonly<{
    write: Pick<ArtifactUpdateRequest, 'provenance' | 'provenanceDataEncryptionKey' | 'expectedOwnerContentPublicKeyFingerprint'>;
    opened?: ArtifactRevisionProvenanceV1;
    candidate?: Readonly<{ provenanceEnvelope?: string; provenanceDataKey: Uint8Array }>;
    initializedOwnerEnvelope?: string;
    /** This Account's own copies of the item's keys, made before the save. */
    ownEnvelopes?: Awaited<ReturnType<typeof sealArtifactRecipientKeyEnvelopesV1>>;
}>;

async function prepareArtifactProvenanceWrite(params: Readonly<{
    body?: ArtifactBodyInput;
    restoredEdition?: ArtifactBodyEditionFactsV1;
    artifactId: string; bodyVersion: number; mode: 'plain' | 'e2ee'; provenance?: ArtifactRevisionProvenanceV1;
    encryption: Encryption | null; artifactDataKeys: ArtifactDataKeyCache;
    credentials: AuthCredentials; request?: ArtifactApiOptions['request']; signal?: AbortSignal; serverId?: string;
    accountRecipient?: Awaited<ReturnType<typeof readArtifactOwnerSealRecipient>>;
    existingArtifact?: Pick<DecryptedArtifact, 'access' | 'owner' | 'canManageGrants'>;
    /** The person moved the document or took it out of its Project with this save. */
    refiled?: boolean;
    /** The encrypted header the item keeps with this write. */
    storedHeader?: string;
}>): Promise<ArtifactProvenanceWrite> {
    const newEdition = params.restoredEdition ?? (!params.existingArtifact && params.body && typeof params.body === 'object' && 'bytes' in params.body
        ? params.body : undefined);
    if (newEdition) params = { ...params, provenance: writeArtifactVersionPictureFactV1(params.provenance, newEdition) };
    const provenance = params.provenance;
    if (!provenance) return { write: {} };
    const writeManagers = !params.existingArtifact || canWriteArtifactRevisionProvenanceV1({ owner: params.existingArtifact.owner, access: params.existingArtifact.access, canManageGrants: params.existingArtifact.canManageGrants });
    const cached = params.mode === 'e2ee' ? params.artifactDataKeys.get(params.artifactId) : undefined;
    if (params.mode === 'e2ee' && !cached) throw new Error('Artifact content key is unavailable');
    const seal = async (dataKey?: Uint8Array, manages = writeManagers) => {
        const value = await sealArtifactPrivateRevisionMetadata({ ...params, provenance, dataKey,
            contentDataKey: cached?.dataKey, writeManagers: manages });
        if (value === null) return { write: {} };
        return { write: { provenance: value }, opened: manages ? provenance : projectArtifactReaderRevisionFactsV1(provenance) };
    };
    if (!cached) return seal();
    const readersOnly = () => seal(undefined, false);
    // The Home keeps the current managers' part for a save without one. An empty part takes the document out of its Project.
    if (!writeManagers || (!hasArtifactManagerRevisionFactsV1(provenance) && !(params.refiled && cached.provenanceDataKey))) return readersOnly();
    // The Home retains the current manager part in a metadata-only save while key preparation is owed.
    if (cached.provenanceEnvelope && !cached.provenanceDataKey) return readersOnly();
    const initializeKey = !cached.provenanceEnvelope;
    const dataKey = cached.provenanceDataKey ?? ArtifactEncryption.generateDataEncryptionKey();
    const grantInitialization = initializeKey && params.existingArtifact !== undefined && params.existingArtifact.access !== 'owner';
    const ownerSeal = initializeKey && !grantInitialization
        ? await sealAccountRecipientDataKey({ dataKey, purpose: 'artifact-provenance', randomBytes: getRandomBytes,
            recipient: params.accountRecipient ?? await readArtifactOwnerSealRecipient(params) }) : undefined;
    const envelope = cached.provenanceEnvelope ?? ownerSeal?.encryptedDataKey;
    let ownerEnvelope = envelope;
    let ownerFingerprint = ownerSeal?.recipientContentPublicKeyFingerprint;
    let ownEnvelopes: ArtifactProvenanceWrite['ownEnvelopes'];
    if (grantInitialization) {
        const census = await createArtifactAccessApi(params.credentials, params).readRecipients(params.artifactId, params.signal);
        // A newly promoted manager can save the body while the owner's existing repair prepares their private copy.
        if (census.provenanceDataEncryptionKey) return readersOnly();
        const homeId = resolvePortableServerIdentityForRoutingId(params.serverId ?? getActiveServerSnapshot().serverId) ?? undefined;
        const actor = readArtifactSealActor(params);
        if (!actor) throw new AccountRecipientKeyUnavailableError('encryption_inconsistent');
        // This Account's own copy comes first, so a wrong key for it refuses the save before anything is stored. A sign-in
        // that can't get one makes no private details: its next save couldn't open them.
        const opened = params.storedHeader ? await openSealedArtifactHeader(new ArtifactEncryption(cached.dataKey), params.artifactId, params.storedHeader) : null;
        ownEnvelopes = await sealArtifactRecipientKeyEnvelopesV1({ dataKey: cached.dataKey, provenanceDataKey: dataKey, actor, homeId,
            contentPurpose: resolveArtifactDataKeyPurposeV1(opened?.header.kind),
            admits: accountId => accountId === actor.accountId, recipients: census.recipients, randomBytes: getRandomBytes });
        if (!ownEnvelopes[0]?.encryptedProvenanceDataKey) return readersOnly();
        if (census.artifactId !== params.artifactId || census.callerDataEncryptionKey !== cached.envelope
            || census.provenanceDataEncryptionKey)
            throw Object.assign(new Error('Artifact data key changed'), { code: 'artifact_data_key_changed' });
        const owner = params.existingArtifact?.owner;
        if (owner?.kind === 'team') {
            if (opened?.sealedFor?.teamId !== owner.teamId || census.owner?.kind !== 'team' || census.owner.teamId !== owner.teamId)
                throw Object.assign(new Error('Artifact Team key is unavailable'), { code: 'artifact_content_unavailable' });
            ownerEnvelope = ownEnvelopes[0].encryptedProvenanceDataKey;
            ownerFingerprint = ownEnvelopes[0].recipientContentPublicKeyFingerprint;
            // The Home saves the Team manager's own wrap together with the version.
            ownEnvelopes = undefined;
        } else {
            // The sealed header names which Account can receive the owner's key.
            const namedOwner = opened?.sealedFor?.ownerAccountId;
            if (namedOwner && namedOwner !== census.ownerAccountId)
                throw Object.assign(new Error('Artifact owner key is unavailable'), { code: 'artifact_content_unavailable' });
            const recipients = census.recipients.filter(recipient => recipient.recipientAccountId === census.ownerAccountId);
            const protectedOwner = (await sealResourceRecipientKeyEnvelopesV1({ dataKey, recipients, admits: accountId => accountId === census.ownerAccountId, purpose: 'artifact-provenance',
                    randomBytes: getRandomBytes, replaceExisting: true, homeId, actor }))[0];
            const prepared = protectedOwner?.encryptedDataKey;
            if (!prepared)
                throw Object.assign(new Error('Artifact owner key is unavailable'), { code: 'artifact_content_unavailable' });
            ownerEnvelope = prepared;
            ownerFingerprint = protectedOwner?.recipientContentPublicKeyFingerprint;
        }
    }
    const sealed = await seal(dataKey);
    return { ...sealed, write: { ...sealed.write,
        ...(initializeKey ? { provenanceDataEncryptionKey: ownerEnvelope } : {}),
        ...(ownerFingerprint ? { expectedOwnerContentPublicKeyFingerprint: ownerFingerprint } : {}) },
        candidate: { provenanceEnvelope: envelope, provenanceDataKey: dataKey },
        ...(initializeKey && params.existingArtifact !== undefined ? { initializedOwnerEnvelope: ownerEnvelope } : {}),
        ...(ownEnvelopes ? { ownEnvelopes } : {}) };
}

async function acknowledgeArtifactProvenanceWrite(params: Readonly<{
    artifactId: string; credentials: AuthCredentials; request?: ArtifactApiOptions['request']; signal?: AbortSignal;
    serverId?: string; readTransport?: ArtifactApiOptions['readTransport'];
    encryption: Encryption | null; artifactDataKeys: ArtifactDataKeyCache;
    /** The encrypted header this write stored. */
    storedHeader: string;
}>, prepared: Awaited<ReturnType<typeof prepareArtifactProvenanceWrite>>) {
    if (!prepared.candidate) return;
    const cached = params.artifactDataKeys.get(params.artifactId);
    if (!cached) throw new Error('Artifact content key is unavailable');
    let envelope = prepared.candidate.provenanceEnvelope;
    if (prepared.initializedOwnerEnvelope) {
        const api = createArtifactAccessApi(params.credentials, params);
        const census = await api.readRecipients(params.artifactId, params.signal);
        if (census.artifactId !== params.artifactId || census.callerDataEncryptionKey !== cached.envelope
            || census.provenanceDataEncryptionKey !== prepared.initializedOwnerEnvelope || !census.dataEncryptionKey)
            throw Object.assign(new Error('Artifact data key changed'), { code: 'artifact_data_key_changed' });
        const callerId = parseToken(params.credentials.token);
        // This device just made the private key for this item, so only the item's own key needs its name.
        const { admits, contentPurpose } = await admitArtifactRecipientsV1(census, { accountId: callerId, readRecorded: readRecordedArtifactShares(params),
            readOpenedItem: () => openArtifactForSealing(cached.dataKey, null, { id: params.artifactId, header: params.storedHeader }) });
        const recipients = [...prepared.ownEnvelopes ?? [], ...await sealArtifactRecipientKeyEnvelopesV1({ dataKey: cached.dataKey, actor: readArtifactSealActor(params), admits, contentPurpose,
            homeId: resolvePortableServerIdentityForRoutingId(params.serverId ?? getActiveServerSnapshot().serverId) ?? undefined,
            provenanceDataKey: prepared.candidate.provenanceDataKey,
            recipients: census.recipients.filter(({ recipientAccountId: id }) => id !== census.ownerAccountId && id !== callerId), randomBytes: getRandomBytes })];
        if (recipients.length) await api.commitKeyEnvelopes({ artifactId: params.artifactId,
            expectedDataEncryptionKey: census.dataEncryptionKey, expectedProvenanceDataEncryptionKey: prepared.initializedOwnerEnvelope,
            recipientKeyEnvelopes: recipients }, params.signal);
        const caller = recipients.find(recipient => recipient.recipientAccountId === callerId);
        envelope = caller?.encryptedProvenanceDataKey ?? census.callerProvenanceDataEncryptionKey ?? envelope;
    }
    if (envelope) params.artifactDataKeys.set(params.artifactId, { ...cached, ...prepared.candidate, provenanceEnvelope: envelope });
}

function createLockedArtifactView(params: Readonly<{
    artifact: ArtifactContentProjection | Extract<ArtifactListItem, { availability: unknown }> | DecryptedArtifact;
    reason: ArtifactLockedReason;
    storageMode?: 'plain' | 'e2ee';
}>): DecryptedArtifact {
    const { artifact, reason } = params;
    return {
        ...(!('sourceServerId' in artifact) || artifact.sourceServerId === undefined ? {} : { sourceServerId: artifact.sourceServerId }),
        kind: artifact.kind,
        ...(Object.hasOwn(artifact, 'kindHint') ? { kindHint: artifact.kindHint } : {}),
        ...projectArtifactOwnerFacts(artifact),
        ...(artifact.ownerDisplayName === undefined ? {} : { ownerDisplayName: artifact.ownerDisplayName }),
        ...(artifact.access === undefined ? {} : { access: artifact.access }),
        ...(artifact.sharedTeamIds === undefined ? {} : { sharedTeamIds: artifact.sharedTeamIds }),
        sharedWithOthers: artifact.sharedWithOthers,
        hasOpenDesignPreviewLink: artifact.hasOpenDesignPreviewLink,
        hasOpenLinkedPublication: artifact.hasOpenLinkedPublication,
        ...(artifact.publicAudience === undefined ? {} : {
            publicAudience: ArtifactPublicAudienceV1ReadSchema.parse(artifact.publicAudience),
        }),
        id: artifact.id,
        header: null,
        title: null,
        body: undefined,
        headerVersion: artifact.headerVersion,
        bodyVersion: artifact.bodyVersion,
        ...(artifact.storedSizeBytes === undefined ? {} : { storedSizeBytes: artifact.storedSizeBytes }),
        seq: artifact.seq,
        createdAt: artifact.createdAt,
        updatedAt: artifact.updatedAt,
        isDecrypted: false,
        storageMode: params.storageMode ?? 'e2ee',
        availability: {
            kind: 'locked',
            reason,
        },
    };
}

export async function decryptArtifactListItem(params: {
    artifact: ArtifactListItem;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
} & KeylessArtifactReader): Promise<DecryptedArtifact | null> {
    const opened = await decryptArtifactListItems({ ...params, artifacts: [params.artifact], workClass: 'interactive' });
    return opened[0] ?? null;
}

export async function decryptArtifactListItems(params: {
    artifacts: readonly ArtifactListItem[];
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    includeBody?: boolean;
    workClass?: CryptoWorkerWorkClass;
    /** Background indexes do not consume private attribution. Exact readers keep it by default. */
    includeProvenance?: boolean;
    /** These keys could not be read: the caller shows those rows locked and reads them again. Without it the read fails. */
    onUnavailable?: ArtifactKeyUnavailable;
    /** Captured by the scoped producer before its read; never a second inventory. */
    previousArtifacts?: Readonly<Record<string, DecryptedArtifact>>;
} & KeylessArtifactReader): Promise<DecryptedArtifact[]> {
    // Only an encrypted Account has material open here, so the mode is a question for a reader without it.
    const keylessReason = await readKeylessArtifactReason(params.artifacts.filter(artifact => 'availability' in artifact),
        params.encryption ? { accountMode: 'e2ee' } : params);
    const provenanceKeys = params.includeProvenance === false && !params.includeBody
        ? undefined : new Map<string, Uint8Array | null>();
    const keys = await resolveArtifactDataKeys({ ...params, provenanceKeys,
        onUnavailable: (error, id) => params.onUnavailable
            ? params.onUnavailable(error, id) : readActionErrorCodeV1(error) === SAVED_CONTENT_AUTHORSHIP_REQUIRED,
        artifacts: params.artifacts.filter((artifact): artifact is Artifact => !('availability' in artifact)) });
    return await Promise.all(params.artifacts.map(async (artifact) => {
        // Home holds no key for this Account, so there is nothing to open.
        if ('availability' in artifact) return createLockedArtifactView({ artifact, reason: keylessReason(artifact), storageMode: artifact.encryptionMode });
        if (isPlainArtifactDataKeyMarker(artifact.dataEncryptionKey) && !keys.has(artifact.id)) {
            return createLockedArtifactView({ artifact, reason: 'invalid_stored_content', storageMode: 'plain' });
        }
        const dataKey = keys.get(artifact.id) ?? null;
        const resolvedProvenanceDataKey = provenanceKeys?.get(artifact.id) ?? null;
        if (params.includeBody) {
            const opened = await decryptArtifactWithBody({
                artifact, encryption: params.encryption, artifactDataKeys: params.artifactDataKeys, resolvedDataKey: dataKey,
                previousArtifacts: params.previousArtifacts,
                resolvedProvenanceDataKey,
                workClass: params.workClass ?? 'bulk',
            });
            if (opened?.isDecrypted) return opened;
        }
        // A bad body must not erase its readable identity or the other list rows.
        return await buildDecryptedArtifactListItem({ artifact, encryption: params.encryption, artifactDataKeys: params.artifactDataKeys,
            dataKey, resolvedProvenanceDataKey, includeProvenance: params.includeProvenance, previousArtifacts: params.previousArtifacts });
    }));
}

async function openArtifactListHeader(params: Readonly<{
    artifact: Pick<Artifact, 'id' | 'header'>;
    dataKey: Uint8Array;
    artifactDataKeys: ArtifactDataKeyCache;
}>): Promise<Readonly<Record<string, unknown>> | null> {
    const { artifact, dataKey, artifactDataKeys } = params;
    const entry = artifactDataKeys.get(artifact.id);
    const retained = entry?.dataKey === dataKey ? entry.header : undefined;
    if (retained?.ciphertext === artifact.header) return retained.raw;
    const raw = (await openSealedArtifactHeader(new ArtifactEncryption(dataKey), artifact.id, artifact.header))?.header ?? null;
    // The entry's key identity proves it still belongs to this envelope; a rotated envelope replaced it.
    if (raw && entry?.dataKey === dataKey) artifactDataKeys.set(artifact.id, { ...entry, header: { ciphertext: artifact.header, raw } });
    return raw;
}

function readReusableArtifactHeader(params: Readonly<{
    artifact: Artifact;
    previous: DecryptedArtifact | undefined;
    storageMode: 'plain' | 'e2ee';
    encryption: Encryption | null;
    dataKey: Uint8Array | null;
    artifactDataKeys: ArtifactDataKeyCache;
}>): Readonly<{ rawHeader: Readonly<Record<string, unknown>>; header: ArtifactHeader }> | null {
    const { artifact, previous, storageMode } = params;
    if (!previous?.isDecrypted || !previous.rawHeader || !previous.header
        || previous.storageMode !== storageMode || previous.access !== artifact.access
        || readArtifactOwnerKey(previous) !== readArtifactOwnerKey(artifact)
        || previous.storageIdentity?.contentKeyEnvelope !== artifact.dataEncryptionKey
        || previous.storageIdentity.header !== artifact.header) return null;
    if (storageMode === 'e2ee') {
        const key = params.artifactDataKeys.get(artifact.id);
        // Fresh invocation-local keys may reopen the same envelope. The current
        // unwrap plus the row's exact header/envelope evidence proves reuse;
        // another reader's key map or retained decrypt result is not required.
        if (!params.encryption || !params.dataKey || key?.dataKey !== params.dataKey
            || key.envelope !== artifact.dataEncryptionKey) return null;
    }
    return { rawHeader: previous.rawHeader, header: previous.header };
}

/** Retain the producer's immutable row after reusing its admitted content slices. */
function retainArtifactListProjection(previous: DecryptedArtifact | undefined, next: DecryptedArtifact): DecryptedArtifact {
    if (!previous) return next;
    const keys = Object.keys(next);
    return keys.length === Object.keys(previous).length
        && keys.every(key => Reflect.get(previous, key) === Reflect.get(next, key)) ? previous : next;
}

async function buildDecryptedArtifactListItem(params: {
    artifact: ArtifactReadableListItem;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    dataKey: Uint8Array | null;
    includeProvenance?: boolean;
    resolvedProvenanceDataKey: Uint8Array | null;
    previousArtifacts?: Readonly<Record<string, DecryptedArtifact>>;
}): Promise<DecryptedArtifact> {
    const { artifact, encryption, dataKey, resolvedProvenanceDataKey } = params;
    const previous = params.previousArtifacts?.[artifact.id];
    const acceptedVersions = artifact.acceptedVersions === undefined ? undefined
        : retainDeep(previous?.isDecrypted ? previous.acceptedVersions : undefined, artifact.acceptedVersions);

    if (isPlainArtifactDataKeyMarker(artifact.dataEncryptionKey)) {
        try {
            const retainedHeader = readReusableArtifactHeader({ ...params, previous, storageMode: 'plain' });
            const opened = normalizePlainArtifactRow(artifact, {
                previous, retainedHeader, includeBody: false, includeProvenance: params.includeProvenance,
            });
            return retainArtifactListProjection(previous,
                acceptedVersions === undefined || !opened.isDecrypted ? opened : { ...opened, acceptedVersions });
        } catch {
            return createLockedArtifactView({
                artifact,
                reason: 'invalid_stored_content',
                storageMode: 'plain',
            });
        }
    }

    if (!encryption) {
        return createLockedArtifactView({
            artifact,
            reason: 'encryption_material_unavailable',
        });
    }

    try {
        if (!dataKey) {
            return createLockedArtifactView({
                artifact,
                reason: 'decryption_failed',
            });
        }

        const retained = readReusableArtifactHeader({ ...params, previous, storageMode: 'e2ee' });
        const rawHeader = retained?.rawHeader ?? await openArtifactListHeader({ artifact, dataKey, artifactDataKeys: params.artifactDataKeys });
        const header = retained?.header ?? (rawHeader ? projectArtifactHeaderForDisplay(rawHeader) : null);

        if (!header) {
            return createLockedArtifactView({
                artifact,
                reason: 'decryption_failed',
            });
        }
        if (!await encryption.confirmsWorkflowQuestion({ artifactId: artifact.id, header: rawHeader!, dataKey })) {
            return createLockedArtifactView({ artifact, reason: 'question_not_confirmed' });
        }

        return retainArtifactListProjection(previous, {
            id: artifact.id,
            header,
            rawHeader,
            title: header.title || null,
            sessions: previous?.header === header ? previous.sessions : header.sessions,
            draft: header.draft,
            body: undefined, // Body not loaded in list
            ...(acceptedVersions === undefined ? {} : { acceptedVersions }),
            ...(params.includeProvenance === false ? {} : await openArtifactProvenance({ ...params,
                resolvedProvenanceDataKey, contentDataKey: dataKey, mode: 'e2ee' })),
            headerVersion: artifact.headerVersion,
            bodyVersion: artifact.bodyVersion,
            seq: artifact.seq,
            createdAt: artifact.createdAt,
            updatedAt: artifact.updatedAt,
            isDecrypted: true,
            storageMode: 'e2ee',
            ...artifactAccessProjection(artifact, previous),
        });
    } catch (err) {
        log.log(`Failed to decrypt artifact ${artifact.id}: ${err}`);
        return createLockedArtifactView({
            artifact,
            reason: 'decryption_failed',
        });
    }
}

export async function decryptArtifactWithBody(params: {
    artifact: Artifact;
    credentials?: AuthCredentials;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    workClass?: CryptoWorkerWorkClass;
    /** The list's batch result, including a failed unwrap; never retry it per record. */
    resolvedDataKey?: Uint8Array | null;
    resolvedProvenanceDataKey?: Uint8Array | null;
    previousArtifacts?: Readonly<Record<string, DecryptedArtifact>>;
}): Promise<DecryptedArtifact | null> {
    const { artifact, encryption, artifactDataKeys } = params;
    const previous = params.previousArtifacts?.[artifact.id];

    if (isPlainArtifactDataKeyMarker(artifact.dataEncryptionKey)) {
        if (params.resolvedDataKey === undefined) await resolveArtifactDataKey(params);
        try {
            const retainedHeader = readReusableArtifactHeader({ ...params, previous, dataKey: null, storageMode: 'plain' });
            return normalizePlainArtifactRow(artifact, { previous, retainedHeader, includeBody: true });
        } catch {
            return createLockedArtifactView({
                artifact,
                reason: 'invalid_stored_content',
                storageMode: 'plain',
            });
        }
    }

    if (!encryption) {
        return createLockedArtifactView({
            artifact,
            reason: 'encryption_material_unavailable',
        });
    }

    // Opening custody can fail transiently. Do not turn an interrupted worker
    // operation into an authenticated refusal or publish a locked replacement.
    const workClass = params.workClass ?? 'interactive';
    const decryptedKey = params.resolvedDataKey !== undefined ? params.resolvedDataKey
        : await resolveArtifactDataKey({ artifact, encryption, artifactDataKeys, workClass });
    const resolvedProvenanceDataKey = params.resolvedProvenanceDataKey !== undefined
        ? params.resolvedProvenanceDataKey
        : decryptedKey ? await resolveArtifactProvenanceDataKey({ ...params, workClass }) : null;
    try {
        if (!decryptedKey) {
            return createLockedArtifactView({
                artifact,
                reason: 'decryption_failed',
            });
        }

        // Create artifact encryption instance
        const artifactEncryption = new ArtifactEncryption(decryptedKey);

        // Reuse only admitted header bytes; body and private attribution still
        // pass through their current selected-read admission below.
        const retained = readReusableArtifactHeader({ ...params, previous, dataKey: decryptedKey, storageMode: 'e2ee' });
        const rawHeader = retained?.rawHeader ?? (await openSealedArtifactHeader(artifactEncryption, artifact.id, artifact.header))?.header ?? null;
        const header = retained?.header ?? (rawHeader ? projectArtifactHeaderForDisplay(rawHeader) : null);
        const body = artifact.body ? await artifactEncryption.decryptBody(artifact.body) : null;

        if (!header || (artifact.body && !body)) {
            return createLockedArtifactView({
                artifact,
                reason: 'decryption_failed',
            });
        }

        requireArtifactBodyKind(rawHeader!, body?.body ?? null);
        if (!await encryption.confirmsWorkflowQuestion({ artifactId: artifact.id, header: rawHeader!, body: body?.body, dataKey: decryptedKey })) {
            return createLockedArtifactView({ artifact, reason: 'question_not_confirmed' });
        }
        return {
            id: artifact.id,
            header,
            title: header.title || null,
            sessions: previous?.header === header ? previous.sessions : header.sessions,
            draft: header.draft,
            body: body?.body ?? null,
            ...await openArtifactProvenance({ ...params, resolvedProvenanceDataKey, contentDataKey: decryptedKey, mode: 'e2ee' }),
            rawHeader,
            headerVersion: artifact.headerVersion,
            bodyVersion: artifact.bodyVersion,
            seq: artifact.seq,
            createdAt: artifact.createdAt,
            updatedAt: artifact.updatedAt,
            isDecrypted: true,
            storageMode: 'e2ee',
            ...artifactAccessProjection(artifact, previous),
        };
    } catch (error) {
        log.log(`Failed to decrypt artifact ${artifact.id}: ${error}`);
        return createLockedArtifactView({
            artifact,
            reason: 'decryption_failed',
        });
    }
}

// Only the ambient inventory producer supplies a scope. Keep its current
// attempt's completion, never its result or crypto, for qualified readers.
let pendingArtifactInventory: Readonly<{
    scope: ServerAccountScope;
    credentialScopeKey: string;
    completion: Promise<void>;
}> | null = null;

export function awaitPendingArtifactInventory(params: Readonly<{
    scope: ServerAccountScope;
    credentials: AuthCredentials;
    signal?: AbortSignal;
}>): Promise<void> | null {
    throwIfAborted(params.signal);
    const pending = pendingArtifactInventory;
    if (!pending || !areServerAccountScopesEqual(pending.scope, params.scope)
        || pending.credentialScopeKey !== resolveAuthCredentialsScopeKey(params.credentials)) return null;
    const signal = params.signal;
    if (!signal) return pending.completion;
    return new Promise<void>((resolve, reject) => {
        const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); };
        signal.addEventListener('abort', abort, { once: true });
        void pending.completion.then(() => { signal.removeEventListener('abort', abort); resolve(); });
    });
}

/** The read authority supplies this Home; private notice routing cannot invent it. */
function artifactsFromRead(artifacts: DecryptedArtifact[], serverId: string | undefined): DecryptedArtifact[] {
    return serverId ? artifacts.map(artifact => artifact.sourceServerId === serverId ? artifact : { ...artifact, sourceServerId: serverId }) : artifacts;
}

type ArtifactKindBackfill = (transport: Pick<ArtifactApiOptions, 'request' | 'signal'>) => Promise<void>;
export type RunArtifactKindBackfill = (write: ArtifactKindBackfill) => Promise<void>;

export async function fetchAndApplyArtifactsList(params: {
    credentials: AuthCredentials | null | undefined;
    request?: ArtifactApiOptions['request'];
    readTransport?: ArtifactApiOptions['readTransport'];
    serverId?: string;
    signal?: AbortSignal;
    /** Background writes reopen the captured Account after the finite read releases its transport. */
    runKindBackfill?: RunArtifactKindBackfill;
    /** Exact header demand shares decoding/publication with the full inventory, without its checkpoint. */
    kinds?: readonly string[];
    approvalStates?: readonly ApprovalArtifactStateV1[];
    approvalSessionIds?: readonly string[];
    browserListed?: true;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    applyArtifacts: (artifacts: DecryptedArtifact[], source?: ArtifactInventoryPublication) => void;
    shouldContinue?: () => boolean;
    /** Supplied only by the scoped ambient inventory writer. */
    inventoryScope?: ServerAccountScope | null;
    /** Publish last-known headers without granting complete/current coverage. */
    hydrateArtifacts?: (artifacts: DecryptedArtifact[]) => void;
    /** Same scoped snapshot used by the store's inventory reconciliation. */
    inventoryReadStartedWith?: Readonly<Record<string, DecryptedArtifact>>;
    /** The query owner's matching members at read start, separate from the full revision/race baseline. */
    inventorySelectionReadStartedWith?: Readonly<Record<string, DecryptedArtifact>>;
    getCurrentArtifacts?: () => Readonly<Record<string, DecryptedArtifact>>;
    changesPageLimit?: number;
    /** The open Artifact browser consumes attribution; background indexes do not. */
    includeProvenance?: boolean;
    /**
     * A selected read whose consumers need only a leading window (a capped count). After each full page
     * it is asked with every readable row read so far; once it answers true the walk ends without
     * certifying membership or retiring absent rows, and the read resolves `'windowed'`.
     */
    readFirstPageLimit?: () => number | undefined;
}): Promise<'windowed' | void> {
    const { credentials, encryption, artifactDataKeys } = params;
    const applyArtifacts: typeof params.applyArtifacts = (artifacts, source) =>
        params.applyArtifacts(artifactsFromRead(artifacts, params.serverId), source);
    const shouldContinue = () => !params.signal?.aborted && (params.shouldContinue?.() ?? true);

    log.log('📦 fetchArtifactsList: Starting artifact sync');
    if (!credentials) {
        log.log('📦 fetchArtifactsList: No credentials, skipping');
        return;
    }
    if (!shouldContinue()) return;

    let finishInventory = () => {};
    const kindLabels: ArtifactKindWriteBatchInputV1['items'] = [];
    const backfillPublishedKinds = () => {
        if (kindLabels.length === 0) return;
        const write: ArtifactKindBackfill = async transport => {
            const written = await writeArtifactKindBatchesV1(kindLabels,
                input => postArtifactKindWriteBatch(credentials, input, transport), transport.signal);
            if (written !== 'written' && written !== 'retired') {
                log.log(`📦 fetchArtifactsList: Legacy kind labels not written (${written})`);
            }
        };
        fireAndForget(whenLaunchUsable().then(async () => {
            if (params.runKindBackfill) await params.runKindBackfill(write);
            else if (shouldContinue()) await write(params);
        }), { tag: 'Artifacts.backfillPublishedKinds' });
    };
    const selected = params.kinds !== undefined || params.browserListed === true
        || params.approvalStates !== undefined || params.approvalSessionIds !== undefined;
    const scope = selected ? null : params.inventoryScope;
    const credentialScopeKey = scope ? resolveAuthCredentialsScopeKey(credentials) : null;
    if (scope && credentialScopeKey) {
        let complete!: () => void;
        const completion = new Promise<void>(resolve => { complete = resolve; });
        const pending = { scope, credentialScopeKey, completion };
        pendingArtifactInventory = pending;
        finishInventory = () => {
            if (pendingArtifactInventory === pending) pendingArtifactInventory = null;
            complete();
        };
    }

    try {
        // Persist a digest of the sign-in and key scope so a renewed bearer can reuse opened headers.
        const binding = credentialScopeKey
            ? encodeBase64(await digest('SHA-256', new TextEncoder().encode(credentialScopeKey)))
            : null;
        if (!shouldContinue()) return;
        let cursor: string | null = null;
        let decryptedArtifacts: DecryptedArtifact[] | null = null;
        let retained: ArtifactInventoryWarmCache | null = null;
        let coverageLoss: 'cursor_rewound' | 'cursor_gone' | undefined;
        let persistedHeaders: ArtifactInventoryWarmCache['artifacts'] | null = null;
        let skippedRows = false;
        let historyError: unknown;
        // Rows that may open later stay out of the checkpoint, and a passing failure runs the owner's retry.
        const onUnavailable = (error: unknown) => {
            if (readActionErrorCodeV1(error) === SAVED_CONTENT_AUTHORSHIP_REQUIRED) return;
            skippedRows = true;
            if (!(error instanceof PairingContentRelinkRequiredError)) historyError = error;
        };
        try { retained = scope && binding ? loadArtifactInventoryWarmCache(scope.serverId, scope.accountId, binding) : null; }
        catch { /* Unreadable device storage means an unknown cursor and a cold listing. */ }
        if (retained) {
            const baselineHeaders = retained.artifacts;
            let currentHeaders = baselineHeaders;
            // A warm refresh retains already-opened bodies/custody. The device
            // projection is only a fallback for rows absent from this process.
            const rows = baselineHeaders.map((previous, index) => {
                const current = params.inventoryReadStartedWith?.[previous.id];
                if (!current) return restoreInventoryHeader(previous);
                // Exact reads can update display/access facts without advancing this
                // checkpoint's cursor. Preserve them, but allocate only changed projections.
                const header = projectInventoryHeader(current, previous);
                if (header !== previous) {
                    if (currentHeaders === baselineHeaders) currentHeaders = [...baselineHeaders];
                    currentHeaders[index] = header;
                }
                return current;
            });
            params.hydrateArtifacts?.(artifactsFromRead(rows, params.serverId ?? params.inventoryScope?.serverId));
            cursor = retained.cursor;
            // Account writes may continue throughout catch-up. The incumbent
            // cursor endpoint supplies this read's frontier; an empty moving
            // tail is neither necessary nor guaranteed to arrive.
            const frontier = await fetchCurrentChangesCursor({ credentials, request: params.request });
            if (!shouldContinue()) return;
            if (frontier.status !== 'ok') throw new Error('Artifact inventory changes are unavailable');
            if (Number(frontier.cursor) < Number(cursor)) {
                coverageLoss = 'cursor_rewound';
                cursor = null;
            }
            const changedIds = new Set<string>();
            // Private attribution is demanded only by the open Artifact browser;
            // it is deliberately absent from the device header projection.
            if (params.includeProvenance) {
                for (const row of rows) if (!params.inventoryReadStartedWith?.[row.id]) changedIds.add(row.id);
            }
            while (cursor !== null && Number(cursor) < Number(frontier.cursor)) {
                const page = await fetchChanges({ credentials, request: params.request, serverId: params.serverId ?? scope?.serverId, afterCursor: cursor,
                    limit: params.changesPageLimit ?? loadSyncTuning().changesPageLimit, kinds: ['artifact'] });
                if (!shouldContinue()) return;
                if (page.status === 'cursor-gone') {
                    coverageLoss = 'cursor_gone';
                    cursor = null;
                    break;
                }
                if (page.status !== 'ok') throw new Error('Artifact inventory changes are unavailable');
                for (const change of page.changes) if (change.kind === 'artifact') changedIds.add(change.entityId);
                if (Number(page.nextCursor) <= Number(cursor)) throw new Error('Artifact inventory cursor did not reach its frontier');
                cursor = page.nextCursor;
            }
            if (cursor !== null && changedIds.size === 0) decryptedArtifacts = rows;
            if (cursor !== null && changedIds.size > 0) {
                // A change identity demands only its current header. Body readers
                // keep their own selected demand; missing identities remove rows.
                const reads = await fetchArtifactReadBatch(credentials, [...changedIds], {
                    request: params.request, readTransport: params.readTransport, signal: params.signal, projection: 'headers',
                });
                if (!shouldContinue()) return;
                for (const item of reads) if (!item.ok && item.error !== 'artifact_not_found') {
                    if (!isUnreadableArtifactRow(item)) throw new HappyError(item.error, item.retryable, { code: item.error, status: item.status });
                    skippedRows = true;
                }
                const opened = await decryptArtifactListItems({ artifacts: reads.flatMap(item => item.ok ? [item.artifact] : []),
                    encryption, artifactDataKeys, credentials, request: params.request, readTransport: params.readTransport, signal: params.signal, previousArtifacts: params.inventoryReadStartedWith,
                    includeProvenance: params.includeProvenance === true, onUnavailable });
                if (!shouldContinue()) return;
                const byId = new Map(rows.map(row => [row.id, row]));
                const changedHeaders = new Map<string, ArtifactInventoryWarmCache['artifacts'][number]>();
                for (const item of reads) if (!item.ok && item.error === 'artifact_not_found') byId.delete(item.artifactId);
                for (const row of opened) if (row) {
                    byId.set(row.id, row);
                    changedHeaders.set(row.id, projectInventoryHeader(row));
                }
                decryptedArtifacts = [...byId.values()];
                // The cursor owner identified changed headers. Retain every other admitted
                // projection instead of rebuilding the full persistence graph from live bodies.
                let headersChanged = false;
                const mergedHeaders = currentHeaders.flatMap(previous => {
                    const replacement = changedHeaders.get(previous.id);
                    changedHeaders.delete(previous.id);
                    if (!byId.has(previous.id)) { headersChanged = true; return []; }
                    const header = replacement && !sameStrictJsonValue(previous, replacement) ? replacement : previous;
                    if (header !== previous) headersChanged = true;
                    return [header];
                });
                for (const header of changedHeaders.values()) { mergedHeaders.push(header); headersChanged = true; }
                if (headersChanged) currentHeaders = mergedHeaders;
            }
            persistedHeaders = currentHeaders;
        }
        if (decryptedArtifacts === null) {
            persistedHeaders = null;
            // Capture BEFORE listing: changes racing pagination remain replayable on
            // the next read, rather than disappearing behind a post-list cursor.
            if (scope) {
                const current = await fetchCurrentChangesCursor({ credentials, request: params.request });
                if (!shouldContinue()) return;
                cursor = current.status === 'ok' ? current.cursor : null;
            }
            if (coverageLoss) {
                console.warn('[sync] Coverage miss → full read.', { owner: 'artifact-inventory', reason: coverageLoss });
            }
            log.log('📦 fetchArtifactsList: Fetching artifacts from server');
            const unreadable: DecryptedArtifact[] = [], keyless: DecryptedArtifact[] = [];
            let windowed = false;
            const selectionOptions = { signal: params.signal, ...(params.kinds ? { kinds: params.kinds } : {}),
                ...(params.approvalStates ? { approvalStates: params.approvalStates } : {}),
                ...(params.approvalSessionIds !== undefined ? { approvalSessionIds: params.approvalSessionIds } : {}),
                ...(params.browserListed ? { browserListed: true as const } : {}) };
            const complete = await listArtifactHeadersV1({
                options: selectionOptions,
                encodeCursor: encodeArtifactListCursor,
                readPage: async (options) => {
                    // A satisfied window also skips the legacy-membership walk.
                    if (!shouldContinue() || windowed) return { items: [] };
                    const firstPageLimit = options?.cursor || options?.unclassified ? undefined : params.readFirstPageLimit?.();
                    const limit = firstPageLimit ?? options?.limit;
                    const page = await fetchArtifactListPage(credentials, { ...options, limit, request: params.request,
                        includeStoredSize: params.browserListed,
                        includeAcceptedVersions: params.browserListed,
                        readTransport: params.readTransport, signal: params.signal, retry: 'none' });
                    if (!shouldContinue()) return { items: [] };
                    if (page.skippedRows) skippedRows = true;
                    // The decoder batches changed envelopes, retaining locked structural rows.
                    const opened = await decryptArtifactListItems({ artifacts: page.items, encryption, artifactDataKeys,
                        credentials, request: params.request, readTransport: params.readTransport, signal: params.signal,
                        previousArtifacts: params.inventoryReadStartedWith,
                        includeProvenance: params.includeProvenance === true, onUnavailable });
                    if (!shouldContinue()) return { items: [] };
                    // Preserve the same locked structural observations as the full read.
                    // The selector still owns which readable rows match and whether legacy discovery is required.
                    if (selected) for (const artifact of opened)
                        if (artifact && !artifact.isDecrypted) (isArtifactRowClassified(artifact) ? keyless : unreadable).push(artifact);
                    const items = opened.filter((artifact): artifact is DecryptedArtifact => artifact !== null && (!selected || artifact.isDecrypted))
                        .map(artifact => ({ artifactId: artifact.id, header: artifact.rawHeader ?? {},
                            createdAt: artifact.createdAt, updatedAt: artifact.updatedAt, artifact,
                            fromLegacyWalk: options?.unclassified !== undefined }));
                    // A readable positive does not depend on exhausting historical pages.
                    // Keep filtering at the canonical selector and publish without certifying
                    // completeness, retiring absent rows or advancing the warm checkpoint.
                    const hasFullPage = page.nextCursor !== undefined;
                    const needsContinuation = hasFullPage || page.kindCoverage?.status === 'partial' || page.hasUnclassified === true;
                    const stopsAtWindow = selected && needsContinuation && params.readFirstPageLimit?.() !== undefined;
                    if (hasFullPage || stopsAtWindow) {
                        const admitted = selectArtifactHeaderPageV1({ items, options: selectionOptions,
                            encodeCursor: encodeArtifactListCursor }).items;
                        if (admitted.length > 0) applyArtifacts(admitted.map(item => item.artifact), 'partial');
                    }
                    if (stopsAtWindow) {
                        windowed = true;
                        // This window is a physical read budget. Pending, locked or filtered
                        // rows still use that budget, and no absence is inferred past its end.
                        return { items, ...(page.kindCoverage ? { kindCoverage: page.kindCoverage } : {}) };
                    }
                    return { items, ...(page.kindCoverage ? { kindCoverage: page.kindCoverage } : {}),
                        ...(page.hasUnclassified !== undefined ? { hasUnclassified: page.hasUnclassified } : {}),
                        ...(opened.some(artifact => !artifact || !isArtifactRowClassified(artifact)) ? { coverage: 'partial' as const } : {}),
                        ...(hasFullPage ? { nextCursor: page.nextCursor } : {}) };
                },
            });
            if (!shouldContinue()) return;
            // Only the selection's own legacy members need repair. The keyholder
            // also opened unrelated candidates to decide whether they belonged.
            for (const { artifact, fromLegacyWalk } of complete.items) {
                if (!fromLegacyWalk || artifact.access !== 'owner' || !artifact.rawHeader) continue;
                const label = deriveArtifactKindWriteItemV1({ artifactId: artifact.id, header: artifact.rawHeader,
                    headerVersion: artifact.headerVersion, storedKindClassified: Object.hasOwn(artifact, 'kindHint') });
                if (label) kindLabels.push(label);
            }
            if (windowed) {
                backfillPublishedKinds();
                return 'windowed';
            }
            // Home matched its keyless rows to this selection; they carry no header to match again here.
            decryptedArtifacts = [...complete.items.map(item => item.artifact), ...keyless];
            // Exhausted typed selection can render like a full read with locked rows,
            // reconciling structural absence without certifying readable classification.
            if (selected && complete.coverage !== 'complete') {
                if (complete.kindCoverage && unreadable.length > 0) {
                    applyArtifacts([...decryptedArtifacts, ...unreadable], 'unreadable');
                    backfillPublishedKinds();
                    if (historyError) throw historyError;
                    if (params.browserListed) throw new HappyError('Artifact header membership is unavailable', false,
                        { code: 'artifact_content_unavailable' });
                    return;
                }
                applyArtifacts(decryptedArtifacts, 'partial');
                backfillPublishedKinds();
                throw new HappyError('Artifact header membership is unavailable', false, { code: 'artifact_content_unavailable' });
            }
        }
        if (!shouldContinue()) return;
        if (params.approvalStates !== undefined && params.inventoryReadStartedWith) {
            // A state-filtered absence can mean settlement, not deletion. Refresh
            // only formerly matching approvals through the existing exact header
            // batch; never acquire settled bodies or revive an intervening delete.
            const members = new Set(decryptedArtifacts.map(row => row.id));
            const current = params.getCurrentArtifacts?.();
            const approvalStates = params.approvalStates;
            if (!params.inventorySelectionReadStartedWith) throw new TypeError('A state-selected Artifact read requires its query membership');
            const missing = Object.values(params.inventorySelectionReadStartedWith).filter(row => {
                if (members.has(row.id) || (current && current[row.id] !== row)) return false;
                const header = row.rawHeader ?? row.header;
                if (!header || typeof header.kind !== 'string' || !isApprovalArtifactKindV1(header.kind)
                    || (params.kinds && !doesApprovalInventoryKindMatchHeader(params.kinds, header))) return false;
                const state = deriveApprovalArtifactQueryHintsV1(header).approvalState;
                return state !== null && approvalStates.includes(state);
            });
            if (missing.length > 0) {
                const reads = await fetchArtifactReadBatch(credentials, missing.map(row => row.id), {
                    request: params.request, readTransport: params.readTransport, signal: params.signal, projection: 'headers',
                });
                if (!shouldContinue()) return;
                for (const item of reads) if (!item.ok && item.error !== 'artifact_not_found' && !isUnreadableArtifactRow(item)) {
                    throw new HappyError(item.error, item.retryable, { code: item.error, status: item.status });
                }
                const opened = await decryptArtifactListItems({ artifacts: reads.flatMap(item => item.ok ? [item.artifact] : []),
                    encryption, artifactDataKeys, credentials, request: params.request, readTransport: params.readTransport, signal: params.signal, previousArtifacts: params.getCurrentArtifacts?.() ?? params.inventoryReadStartedWith,
                    includeProvenance: params.includeProvenance === true, onUnavailable });
                if (!shouldContinue()) return;
                decryptedArtifacts.push(...opened.filter((row): row is DecryptedArtifact => row !== null));
            }
        }
        // A checkpoint that omits a skipped row would hide it from a newer App that can read it.
        if (scope && binding && cursor !== null && !skippedRows) {
            try {
                const artifacts = persistedHeaders ?? decryptedArtifacts.map(row => projectInventoryHeader(row));
                const checkpoint = retained && cursor === retained.cursor && artifacts === retained.artifacts
                    ? retained : { binding, cursor, artifacts };
                saveArtifactInventoryWarmCache(scope.serverId, scope.accountId, checkpoint);
            }
            catch { /* Device quota/storage failure leaves the live inventory usable. */ }
        }
        applyArtifacts(decryptedArtifacts, 'inventory');
        // Membership is usable before independent actionable-body hydration.
        finishInventory();
        backfillPublishedKinds();
        log.log(`📦 fetchArtifactsList: Applied ${decryptedArtifacts.length} artifact headers`);
        if (historyError) throw historyError;

        // Inbox and transcript consumers demand actionable bodies through the existing Sync
        // hydration owner. Inventory membership never starts a second body acquisition.
    } catch (error) {
        // A background sync failure is recorded here and settled by the sync owner (retry, the one
        // Home-unreachable state). It is never a console error, which dev builds surface as a toast.
        log.log(`📦 fetchArtifactsList: Error fetching artifacts: ${error}`);
        throw error;
    } finally {
        // Failed or retired attempts wake readers too; they must recheck coverage.
        finishInventory();
    }
}

/** A row only this read could not use; its neighbours still settle. */
function isUnreadableArtifactRow(item: Readonly<{ error: string; retryable: boolean }>): boolean {
    return item.error === 'artifact_content_unavailable' && !item.retryable;
}

function projectInventoryHeader(row: DecryptedArtifact,
    previous?: ArtifactInventoryWarmCache['artifacts'][number]): ArtifactInventoryWarmCache['artifacts'][number] {
    const rawHeader = row.rawHeader ?? null;
    const lockedReason = row.isDecrypted ? undefined : row.availability.reason;
    const storageMode = row.storageMode ?? 'e2ee';
    if (previous && previous.id === row.id && previous.kind === row.kind
        && Object.hasOwn(previous, 'kindHint') === Object.hasOwn(row, 'kindHint') && previous.kindHint === row.kindHint
        && previous.isDecrypted === row.isDecrypted && previous.lockedReason === lockedReason
        && previous.storageMode === storageMode && previous.access === row.access
        && readArtifactOwnerKey(previous) === readArtifactOwnerKey(row)
        && previous.canManageGrants === row.canManageGrants && previous.canDelete === row.canDelete && previous.headerVersion === row.headerVersion
        && previous.bodyVersion === row.bodyVersion && previous.seq === row.seq
        && previous.createdAt === row.createdAt && previous.updatedAt === row.updatedAt
        && sameStrictJsonValue(previous.rawHeader, rawHeader)) return previous;
    return { id: row.id, kind: row.kind, ...(Object.hasOwn(row, 'kindHint') ? { kindHint: row.kindHint } : {}),
        rawHeader, isDecrypted: row.isDecrypted,
        ...(row.isDecrypted ? {} : { lockedReason }),
        storageMode, access: row.access, ...projectArtifactOwnerFacts(row),
        headerVersion: row.headerVersion, bodyVersion: row.bodyVersion, seq: row.seq,
        createdAt: row.createdAt, updatedAt: row.updatedAt };
}

function restoreInventoryHeader(row: ArtifactInventoryWarmCache['artifacts'][number]): DecryptedArtifact {
    const { lockedReason, ...base } = row;
    if (!row.isDecrypted || !row.rawHeader) return { ...base, isDecrypted: false, rawHeader: null, header: null,
        title: null, availability: { kind: 'locked', reason: lockedReason ?? 'decryption_failed' } };
    const header = projectArtifactHeaderForDisplay(row.rawHeader);
    return { ...base, isDecrypted: true, rawHeader: row.rawHeader, header, title: header.title,
        sessions: header.sessions, draft: header.draft };
}

/** The shared batched body read for background indexes and demanded content. */
export async function fetchAndApplyArtifactBodies(params: Readonly<{
    credentials: AuthCredentials;
    serverId?: string;
    artifactIds: readonly string[];
    request?: ArtifactApiOptions['request'];
    readTransport?: ArtifactApiOptions['readTransport'];
    signal?: AbortSignal;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    applyArtifacts: (artifacts: DecryptedArtifact[]) => void;
    shouldContinue?: () => boolean;
}>): Promise<PromiseSettledResult<void>[]> {
    const shouldContinue = params.shouldContinue ?? (() => !params.signal?.aborted);
    if (params.artifactIds.length === 0 || !shouldContinue()) return [];
    const details = await fetchArtifactsWithBodiesFromApi(params);
    if (!shouldContinue()) return [];
    const hydrated: DecryptedArtifact[] = [];
    for (const detail of details) {
        if (detail.status === 'fulfilled' && detail.value) hydrated.push(detail.value);
    }
    if (hydrated.length > 0 && !params.signal?.aborted && shouldContinue()) params.applyArtifacts(hydrated);
    return details.map(detail => detail.status === 'rejected' ? detail : { status: 'fulfilled', value: undefined });
}

/** Read exact headers and materialize approval receipts when the change consumer needs them. */
export async function fetchAndApplyArtifactChanges(params: Readonly<{
    credentials: AuthCredentials;
    serverId?: string;
    artifactIds: readonly string[];
    includeAcceptedVersions?: true;
    hasApprovalBodyDemand?: (artifactId: string) => boolean;
    request?: ArtifactApiOptions['request'];
    readTransport?: ArtifactApiOptions['readTransport'];
    signal?: AbortSignal;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    getCurrentArtifacts: () => Readonly<Record<string, DecryptedArtifact>>;
    applyArtifacts: (artifacts: DecryptedArtifact[]) => void;
    deleteArtifact: import('@/sync/store/domains/artifacts').ArtifactsDomain['deleteArtifact'];
    /** The reader shows these rows locked. Without it the read fails. */
    onUnavailable?: ArtifactKeyUnavailable;
    shouldContinue?: () => boolean;
}>): Promise<void> {
    const shouldContinue = params.shouldContinue ?? (() => !params.signal?.aborted);
    if (params.artifactIds.length === 0 || !shouldContinue()) return;
    const reads = await fetchArtifactReadBatch(params.credentials, params.artifactIds, {
        request: params.request,
        readTransport: params.readTransport,
        signal: params.signal,
        projection: 'headers',
        ...(params.includeAcceptedVersions ? { includeAcceptedVersions: true as const } : {}),
    });
    if (!shouldContinue()) return;
    const retryable = reads.find(item => !item.ok && item.retryable);
    if (retryable && !retryable.ok) {
        throw new HappyError(retryable.error, true, { code: retryable.error, status: retryable.status });
    }
    const current = params.getCurrentArtifacts();
    const opened = await decryptArtifactListItems({
        artifacts: reads.flatMap(item => item.ok ? [item.artifact] : []),
        credentials: params.credentials, request: params.request, readTransport: params.readTransport, signal: params.signal,
        encryption: params.encryption,
        artifactDataKeys: params.artifactDataKeys,
        previousArtifacts: current,
        workClass: 'bulk',
        onUnavailable: params.onUnavailable,
    });
    if (!shouldContinue()) return;
    const openedById = new Map(opened.flatMap(artifact => artifact ? [[artifact.id, artifact] as const] : []));
    const approvalIds = opened.flatMap(artifact => {
        if (!artifact?.isDecrypted || !params.hasApprovalBodyDemand?.(artifact.id)) return [];
        const kind = artifact.rawHeader?.kind ?? artifact.header?.kind;
        return typeof kind === 'string' && isApprovalArtifactKindV1(kind) ? [artifact.id] : [];
    });
    const missingAfterHeader = new Set<string>();
    if (approvalIds.length > 0) {
        try {
            // Approval bodies are the lifecycle authority. The header batch isolates
            // unreadable rows first; this one bounded body batch then preserves terminal
            // receipts without making another Artifact's refusal block the publication.
            const details = await fetchArtifactsWithBodiesFromApi({ ...params, artifactIds: approvalIds,
                previousArtifacts: current, prepareRecipientKeys: false, workClass: 'bulk' });
            if (!shouldContinue()) return;
            for (const [index, detail] of details.entries()) {
                const artifactId = approvalIds[index]!;
                if (detail.status !== 'fulfilled') continue;
                if (!detail.value) {
                    openedById.delete(artifactId);
                    missingAfterHeader.add(artifactId);
                } else if (params.hasApprovalBodyDemand?.(artifactId)) openedById.set(artifactId, detail.value);
            }
        } catch (error) {
            // A readable current header still settles membership. Open requests keep
            // their normal explicit body demand; terminal headers fail closed until a
            // detail/transcript reader can acquire the receipt.
            log.log(`Approval change body read unavailable: ${error instanceof Error ? error.name : 'unknown'}`);
        }
    }
    const artifacts: DecryptedArtifact[] = [];
    const missingIds: string[] = [...missingAfterHeader];
    for (const read of reads) {
        if (missingAfterHeader.has(read.artifactId)) continue;
        if (read.ok) {
            const artifact = openedById.get(read.artifactId);
            if (artifact) artifacts.push(artifact);
            continue;
        }
        if (read.error === 'artifact_not_found') {
            missingIds.push(read.artifactId);
            continue;
        }
        const previous = current[read.artifactId];
        if (!previous) continue;
        params.artifactDataKeys.delete(read.artifactId);
        artifacts.push(createLockedArtifactView({
            artifact: { ...previous, sharedWithOthers: undefined },
            reason: 'invalid_stored_content',
            storageMode: previous.storageMode ?? 'e2ee',
        }));
    }
    if (!shouldContinue()) return;
    if (artifacts.length > 0) params.applyArtifacts(artifactsFromRead(artifacts, params.serverId));
    for (const artifactId of missingIds) {
        params.artifactDataKeys.delete(artifactId);
        params.deleteArtifact(artifactId, 'unavailable');
    }
}

type ArtifactBodyBatchReadParams = Readonly<{
    ownerOnly?: boolean;
    serverId?: string;
    credentials: AuthCredentials;
    artifactIds: readonly string[];
    request?: ArtifactApiOptions['request'];
    readTransport?: ArtifactApiOptions['readTransport'];
    fresh?: boolean;
    signal?: AbortSignal;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    previousArtifacts?: Readonly<Record<string, DecryptedArtifact>>;
    prepareRecipientKeys?: boolean;
    shouldContinue?: () => boolean;
    workClass?: CryptoWorkerWorkClass;
    readShareAdmissions?: ReadArtifactShareAdmissions;
}>;

/** Audience facts belong to this opening and are kept outside the published Artifact row. */
export type OpenedArtifactDetail = Readonly<{ artifact: DecryptedArtifact; audience?: ArtifactReadAudienceV1 }>;

/** Exact reads share transport; each borrower opens with its own keys and keeps per-id refusals. */
export async function fetchArtifactDetailsFromApi(params: ArtifactBodyBatchReadParams): Promise<PromiseSettledResult<OpenedArtifactDetail | null>[]> {
    throwIfAborted(params.signal);
    const shouldContinue = params.shouldContinue ?? (() => !params.signal?.aborted);
    if (params.artifactIds.length === 0 || !shouldContinue()) return [];
    const detailReads = await fetchArtifactReadBatch(params.credentials, params.artifactIds, params);
    return openArtifactReadBatchFromApi({ ...params, detailReads });
}

export async function fetchArtifactsWithBodiesFromApi(params: ArtifactBodyBatchReadParams): Promise<PromiseSettledResult<DecryptedArtifact | null>[]> {
    return (await fetchArtifactDetailsFromApi(params)).map(result => result.status === 'rejected' ? result
        : { status: 'fulfilled', value: result.value?.artifact ?? null });
}

/** Read-only opening of HTTP rows already admitted by a composing endpoint; no key-audience repair. */
export function openArtifactsWithBodiesFromApi(params: Omit<ArtifactBodyBatchReadParams,
    'artifactIds' | 'prepareRecipientKeys'> & Readonly<{ artifacts: readonly ArtifactHttpReadV1[] }>) {
    return openArtifactReadBatchFromApi({ ...params, prepareRecipientKeys: false,
        detailReads: params.artifacts.map(artifact => ({ artifactId: artifact.id, ok: true as const,
            artifact, recipientCensus: null })) });
}

/** Opens an admitted HTTP batch with the same key and content owner as selected reads. */
async function openArtifactReadBatchFromApi(params: Omit<ArtifactBodyBatchReadParams, 'artifactIds'> & Readonly<{
    detailReads: Awaited<ReturnType<typeof fetchArtifactReadBatch>>;
}>): Promise<PromiseSettledResult<OpenedArtifactDetail | null>[]> {
    const shouldContinue = params.shouldContinue ?? (() => !params.signal?.aborted);
    const { encryption, artifactDataKeys, detailReads } = params;
    if (!shouldContinue()) return [];
    const artifacts = detailReads.flatMap(item => item.ok && (!params.ownerOnly || item.artifact.access === 'owner') ? [item.artifact] : []);
    const workClass = params.workClass ?? 'interactive';
    const provenanceKeys = new Map<string, Uint8Array | null>();
    const relink = collectArtifactRelinkRefusals();
    const contentKeys = await resolveArtifactDataKeys({ artifacts, encryption, credentials: params.credentials, artifactDataKeys, provenanceKeys, workClass,
        onUnavailable: relink.onUnavailable });
    throwIfAborted(params.signal);
    if (!shouldContinue()) return [];
    const readShareAdmissions = params.readShareAdmissions ?? readRecordedArtifactShares(params);
    return Promise.allSettled(detailReads.map(async item => {
        if (!shouldContinue()) return null;
        if (!item.ok) {
            if (item.signInTeamId !== undefined) throw artifactTeamSignInError(item.signInTeamId);
            if (item.error === 'artifact_not_found') return null;
            throw new HappyError(item.error, item.retryable, { code: item.error, status: item.status });
        }
        if (!contentKeys.get(item.artifactId)) relink.throwIfRefused(item.artifactId);
        const artifact = await openArtifactWithRecipientKeyPreparation({ ...params, readShareAdmissions, workClass, artifact: item.artifact,
            recipientCensus: item.recipientCensus, resolvedDataKey: contentKeys.get(item.artifactId) ?? null,
            resolvedProvenanceDataKey: provenanceKeys.get(item.artifactId) ?? null });
        if (artifact?.isDecrypted === false) relink.throwIfRefused(item.artifactId);
        return artifact ? { artifact, audience: item.audience } : null;
    }));
}

type ArtifactBodyReadParams = {
    projectSourceId?: string;
    versionEnvironmentId?: string;
    /** The person attaches this Artifact to that Project now. */
    attaching?: true;
    projectSourcePatch?: ArtifactApiOptions['projectSourcePatch'];
    ownerOnly?: boolean;
    serverId?: string;
    credentials: AuthCredentials;
    request?: ArtifactApiOptions['request'];
    readTransport?: ArtifactApiOptions['readTransport'];
    fresh?: boolean;
    artifactId: string;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    previousArtifacts?: Readonly<Record<string, DecryptedArtifact>>;
    signal?: AbortSignal;
    /** Signed decision preparation may read current content, never repair its audience. */
    prepareRecipientKeys?: boolean;
    /** A guest with edit access can carry this one Review key from their App to the receiving computer. */
    allowSharedReview?: true;
    /** Whom the share being made now names. Omitted: the person's own record. */
    readShareAdmissions?: ReadArtifactShareAdmissions;
};

export async function fetchArtifactWithBodyFromApi(params: ArtifactBodyReadParams): Promise<DecryptedArtifact | null> {
    return (await fetchArtifactDetailFromApi(params))?.artifact ?? null;
}

export async function fetchArtifactDetailFromApi(params: ArtifactBodyReadParams): Promise<OpenedArtifactDetail | null> {
    // Keyless/inspection reads retain locked rows without demanding a census.
    // Source publication reads this exact row, then acquires its scoped census.
    if (!params.encryption || params.prepareRecipientKeys === false || params.projectSourceId || params.versionEnvironmentId) {
        try {
            throwIfAborted(params.signal);
            const artifact = await fetchArtifactApi(params.credentials, params.artifactId, params);
            const opened = await openArtifactWithRecipientKeyPreparation({ ...params, artifact, workClass: 'interactive' });
            return opened ? { artifact: opened } : null;
        } catch (error) {
            if (error instanceof HappyError && error.status === 404) return null;
            const keyless = await readKeylessArtifact(params, error);
            if (keyless) return { artifact: keyless };
            throw error;
        }
    }
    // A selected single-Artifact opening is a user/control demand, not Home
    // inventory hydration. Preserve that class through batched key opening.
    // The authenticated batch owner returns the exact row and its matching
    // recipient census together, including for a one-row content demand.
    const [result] = await fetchArtifactDetailsFromApi({ ...params, artifactIds: [params.artifactId], workClass: 'interactive' });
    throwIfAborted(params.signal);
    if (!result) return null;
    if (result.status === 'fulfilled') return result.value;
    const keyless = await readKeylessArtifact(params, result.reason);
    if (keyless) return { artifact: keyless };
    throw result.reason;
}

/**
 * Home refuses content it holds no key for with the same code as other unreadable content; only its header row tells them
 * apart. To an Account with Home-managed storage it names the missing key itself.
 */
async function readKeylessArtifact(params: ArtifactBodyReadParams, refusal: unknown): Promise<DecryptedArtifact | null> {
    if (!(refusal instanceof HappyError) || refusal.canTryAgain || params.projectSourceId
        || refusal.code !== 'artifact_content_unavailable' && refusal.code !== 'recipient_key_unavailable') return null;
    const [read] = await fetchArtifactReadBatch(params.credentials, [params.artifactId], { request: params.request,
        readTransport: params.readTransport, signal: params.signal, projection: 'headers' }).catch(() => []);
    throwIfAborted(params.signal);
    if (!read?.ok || !('availability' in read.artifact)) return null;
    return await decryptArtifactListItem({ ...params, artifact: read.artifact });
}

/**
 * The requester's own App opens its Ask once more, exactly as Home serves it, so it can carry that one Ask's
 * content key to another person's Machine. It returns the stored ciphertext the key and revision belong to.
 */
export async function openArtifactForCarriedAskFromApi(params: ArtifactBodyReadParams): Promise<Readonly<{
    artifact: DecryptedArtifact; dataKey: Uint8Array; dataEncryptionKey: string;
    headerVersion: number; bodyVersion: number; storedBody: string;
}> | null> {
    throwIfAborted(params.signal);
    let artifact: Artifact;
    try { artifact = await fetchArtifactApi(params.credentials, params.artifactId, { ...params, fresh: true }); }
    catch (error) {
        if (error instanceof HappyError && error.status === 404) return null;
        throw error;
    }
    const sharedReview = params.allowSharedReview === true && artifact.access !== 'owner'
        && hasResourceAccessLevelV1(artifact.access, 'edit');
    if ((artifact.access !== 'owner' && !sharedReview) || artifact.encryptionMode !== 'e2ee' || typeof artifact.body !== 'string'
        || artifact.bodyVersion === undefined) return null;
    const dataKey = params.allowSharedReview
        ? await params.encryption?.decryptEncryptionKey(artifact.dataEncryptionKey, {
            dataKeyPurpose: 'review', workClass: 'interactive', signal: params.signal,
        })
        : await resolveArtifactDataKey({ artifact, encryption: params.encryption,
            artifactDataKeys: params.artifactDataKeys, workClass: 'interactive' });
    throwIfAborted(params.signal);
    // This Account's own encrypted Ask exists but its key cannot be opened: refuse here, before anything is sent.
    const keyUnavailable = () => Object.assign(new Error('approval_context_unavailable'), { code: 'approval_context_unavailable' });
    if (!dataKey) throw keyUnavailable();
    const opened = await openArtifactWithRecipientKeyPreparation({ ...params, artifact, prepareRecipientKeys: false,
        resolvedDataKey: dataKey, workClass: 'interactive' });
    if (!opened?.isDecrypted) throw keyUnavailable();
    return { artifact: opened, dataKey, dataEncryptionKey: artifact.dataEncryptionKey,
        headerVersion: artifact.headerVersion, bodyVersion: artifact.bodyVersion, storedBody: artifact.body };
}

/** Both authenticated read forms open content and prepare keys through the same owner. */
async function openArtifactWithRecipientKeyPreparation(params: Readonly<{
    projectSourceId?: string;
    versionEnvironmentId?: string;
    attaching?: true;
    projectSourcePatch?: ArtifactApiOptions['projectSourcePatch'];
    ownerOnly?: boolean;
    credentials: AuthCredentials; request?: ArtifactApiOptions['request']; signal?: AbortSignal;
    serverId?: string; readTransport?: ArtifactApiOptions['readTransport'];
    artifact: Artifact; encryption: Encryption | null; artifactDataKeys: ArtifactDataKeyCache;
    previousArtifacts?: Readonly<Record<string, DecryptedArtifact>>;
    recipientCensus?: ArtifactAccessRecipientCensusResponseV1 | null;
    prepareRecipientKeys?: boolean;
    readShareAdmissions?: ReadArtifactShareAdmissions;
    workClass?: CryptoWorkerWorkClass;
    resolvedDataKey?: Uint8Array | null;
    resolvedProvenanceDataKey?: Uint8Array | null;
}>): Promise<DecryptedArtifact | null> {
    const { artifact, artifactDataKeys } = params;
    throwIfAborted(params.signal);
    if (params.ownerOnly && artifact.access !== 'owner') return null;
    const opened = await decryptArtifactWithBody(params);
    throwIfAborted(params.signal);
    const census = params.recipientCensus;
    const versionPublication = opened?.rawHeader?.kind === DEPLOYMENT_VERSION_ARTIFACT_KIND_V1
        && (params.versionEnvironmentId === opened.rawHeader.environmentId && params.versionEnvironmentId !== undefined
            || params.projectSourcePatch !== undefined);
    const preparesSourceKeys = params.projectSourceId
        && (params.attaching || params.projectSourcePatch || artifact.access === 'owner')
        && (artifact.owner?.kind !== 'team' || artifact.canManageGrants === true);
    if (opened?.isDecrypted && opened.storageMode === 'e2ee' && params.prepareRecipientKeys !== false
        && (census || preparesSourceKeys || versionPublication)) {
        const key = artifactDataKeys.get(artifact.id);
        // A Project Source can locate many kinds of content. Only Project Setup
        // publication prepares keys against the selected Source's audience.
        if (!key || key.envelope !== artifact.dataEncryptionKey) {
            throw Object.assign(new Error('artifact_content_unavailable'), { code: 'artifact_content_unavailable' });
        }
        const sourcePublication = versionPublication || params.projectSourcePatch !== undefined || artifact.kindHint === PROJECT_SETUP_ARTIFACT_KIND_V1;
        const accessApi = createArtifactAccessApi(params.credentials, sourcePublication ? params
            : { ...params, projectSourceId: undefined, projectSourcePatch: undefined });
        await runArtifactRecipientKeyPreparationV1({
            homeId: resolvePortableServerIdentityForRoutingId(params.serverId ?? getActiveServerSnapshot().serverId) ?? undefined,
            artifactId: artifact.id, dataKey: key.dataKey,
            provenanceDataKey: key.provenanceDataKey, openedProvenanceDataEncryptionKey: key.provenanceEnvelope,
            openedDataEncryptionKey: key.envelope, randomBytes: getRandomBytes, signal: params.signal, actor: readArtifactSealActor(params),
            readAdmission: current => admitArtifactRecipientsV1(current, {
                accountId: readTokenAccountId(params.credentials) ?? undefined,
                ...(params.attaching && params.projectSourceId ? { publishedTo: params.projectSourceId } : {}),
                readRecorded: params.readShareAdmissions ?? readRecordedArtifactShares(params),
                readOpenedItem: () => openArtifactForSealing(key.dataKey, key.provenanceDataKey, artifact) }),
            readCensus: () => params.projectSourceId || versionPublication ? accessApi.readRecipients(artifact.id, params.signal) : Promise.resolve(census!),
            commit: input => accessApi.commitKeyEnvelopes(input, params.signal),
        });
    }
    if (!opened) return null;
    if (opened.rawHeader?.kind === REVIEW_ARTIFACT_KIND_V1 && typeof opened.body === 'string') {
        // Artifact GET also supplies size metadata which the Review validator does not cover.
        const { storedSizeBytes: _storedSizeBytes, ...wire } = artifact;
        const exact = ArtifactHttpReadV1Schema.safeParse(wire);
        if (exact.success) {
            opened.reviewContentValidator = { tag: computeReviewContentArtifactTagV1(exact.data),
                headerVersion: exact.data.headerVersion, bodyVersion: exact.data.bodyVersion };
        }
    }
    return artifactsFromRead([opened], params.serverId)[0]!;
}

/**
 * On the Team-change wake the owner's app follows the owed census cursor, including across empty pages.
 * `prepareOwedArtifactRecipientKeysV1` seals and fence-commits the returned keys. The app opens the keys
 * through the ordinary Artifact key cache without opening Artifact content.
 */
export async function prepareOwedArtifactRecipientKeys(params: Readonly<{
    credentials: AuthCredentials; request?: ArtifactApiOptions['request'];
    encryption: Encryption; artifactDataKeys: ArtifactDataKeyCache; signal?: AbortSignal; serverId?: string;
}>): Promise<void> {
    const { encryption, artifactDataKeys, signal } = params;
    const accessApi = createArtifactAccessApi(params.credentials, { request: params.request });
    const readRecorded = readRecordedArtifactShares(params);
    type StoredHeaders = ReadonlyMap<string, Parameters<typeof openArtifactForSealing>[2]>;
    let readPageHeaders = async (): Promise<StoredHeaders> => new Map();
    await prepareOwedArtifactRecipientKeysV1({
        homeId: resolvePortableServerIdentityForRoutingId(params.serverId ?? getActiveServerSnapshot().serverId) ?? undefined,
        randomBytes: getRandomBytes, signal, actor: readArtifactSealActor(params),
        readOwedPage: async cursor => {
            const page = await accessApi.readOwedRecipients(cursor, signal);
            let headers: Promise<StoredHeaders> | undefined;
            readPageHeaders = () => headers ??= fetchArtifactReadBatch(params.credentials, page.items.map(item => item.artifactId),
                { request: params.request, signal, projection: 'headers' }).then(reads => new Map(reads.flatMap(read =>
                read.ok && !('availability' in read.artifact) ? [[read.artifactId, { ...read.artifact, id: read.artifactId }] as const] : [])));
            return page;
        },
        readAdmission: census => admitArtifactRecipientsV1(census, { accountId: readTokenAccountId(params.credentials) ?? undefined, readRecorded, readOpenedItem: async () => {
            const stored = (await readPageHeaders()).get(census.artifactId);
            const key = artifactDataKeys.get(census.artifactId);
            return stored && key ? await openArtifactForSealing(key.dataKey, key.provenanceDataKey, stored) : null;
        } }),
        openKeys: async census => {
            // A deployment somebody else made in this person's Project is wrapped for them, not for its owner row.
            const dataEncryptionKey = census.callerDataEncryptionKey ?? census.dataEncryptionKey;
            if (!dataEncryptionKey) return null;
            const artifact = { id: census.artifactId, dataEncryptionKey,
                provenanceDataEncryptionKey: census.callerProvenanceDataEncryptionKey ?? census.provenanceDataEncryptionKey ?? null };
            // An own item under somebody else's key has no key to hand on; asking again wouldn't change that.
            const dataKey = await resolveArtifactDataKey({ artifact, encryption, artifactDataKeys, workClass: 'bulk' }).catch(error => {
                if (readActionErrorCodeV1(error) === SAVED_CONTENT_AUTHORSHIP_REQUIRED) return null;
                throw error;
            });
            if (!dataKey) return null;
            return { dataKey, provenanceDataKey: await resolveArtifactProvenanceDataKey({ artifact, encryption, artifactDataKeys, workClass: 'bulk' }) };
        },
        commit: input => accessApi.commitKeyEnvelopes(input, signal),
    });
}

export async function fetchArtifactBinaryFromApi(params: Readonly<{
    credentials: AuthCredentials; request?: ArtifactApiOptions['request']; artifactId: string;
    readTransport?: ArtifactApiOptions['readTransport'];
    reference: ArtifactBlobReferenceV1; encryption: Encryption | null; artifactDataKeys: ArtifactDataKeyCache; signal?: AbortSignal;
    /** A row already opened by the same captured keyholding operation, never a stored view row. */
    artifact?: DecryptedArtifact;
}>): Promise<Uint8Array> {
    const artifact = params.artifact ?? await fetchArtifactWithBodyFromApi(params);
    if (!artifact?.isDecrypted || !artifact.storageMode) {
        throw new HappyError('Artifact file changed or is unavailable', false, { code: 'artifact_content_unavailable' });
    }
    return openFetchedArtifactBinary(params, artifact.storageMode);
}

type ArtifactBinaryReadTransport = Readonly<{
    credentials: AuthCredentials; request?: ArtifactApiOptions['request']; signal?: AbortSignal;
}>;

export type ArtifactBinaryReadContinuation = (transport: ArtifactBinaryReadTransport) => Promise<Uint8Array>;
export type DesignCoverWriteContinuation = (transport: ArtifactBinaryReadTransport, picture: DesignCoverPictureV1) => Promise<void>;

export async function readDesignCoverFromApi(params: ArtifactBinaryReadTransport & Readonly<{
    encryption: Encryption | null; artifactDataKeys: ArtifactDataKeyCache;
}>, address: DesignCoverAddressV1): Promise<DesignCoverPictureV1 | null> {
    const stored = await fetchDesignCover(params.credentials, address, params);
    if (!stored) return null;
    const { content, dataEncryptionKey } = stored;
    try {
        const keys = await resolveArtifactDataKeys({ ...params, artifacts: [{
            id: address.artifactId, kindHint: DESIGN_WORK_ARTIFACT_KIND_V1, dataEncryptionKey,
        }] });
        if ((content.t === 'plain') !== isPlainArtifactDataKeyMarker(dataEncryptionKey)) return null;
        let bytes: Uint8Array;
        if (content.t === 'plain') {
            bytes = decodeBase64(content.v, 'base64');
        } else {
            const key = keys.get(address.artifactId);
            if (!key) return null;
            bytes = await new ArtifactEncryption(key).decryptBytes(content.c);
        }
        throwIfAborted(params.signal);
        return readBoundDesignCoverV1(JSON.parse(new TextDecoder().decode(bytes)), address);
    } catch {
        throwIfAborted(params.signal);
        return null;
    }
}

export function retainOpenedDesignCoverWrite(artifact: DecryptedArtifact, keys: ArtifactDataKeyCache): DesignCoverWriteContinuation | undefined {
    const { id, storageMode, access, bodyVersion } = artifact;
    if (!artifact.isDecrypted || !storageMode || !access || access === 'view' || bodyVersion === undefined
        || artifact.kindHint !== DESIGN_WORK_ARTIFACT_KIND_V1) return;
    const entry = keys.get(id);
    const key = entry && entry.envelope === artifact.storageIdentity?.contentKeyEnvelope ? entry.dataKey : undefined;
    if (storageMode === 'e2ee' && !key) return;
    return async (transport, picture) => {
        if (picture.artifactId !== id || picture.bodyVersion < bodyVersion) return;
        throwIfAborted(transport.signal);
        const bytes = new TextEncoder().encode(JSON.stringify(picture));
        const content = key ? { t: 'encrypted' as const, c: await new ArtifactEncryption(key).encryptBytes(bytes) }
            : { t: 'plain' as const, v: encodeBase64(bytes, 'base64') };
        const response = await uploadArtifactContent(transport.credentials,
            { kind: 'design-cover', artifactId: id, bodyVersion: picture.bodyVersion, blobId: randomUUID() }, content, transport);
        if (!response.ok) throw new HappyError('Artifact picture is unavailable', false, { code: 'artifact_content_unavailable' });
    };
}

/** Use the reference and key opened during authenticated link admission. */
export function retainSignedInArtifactBinaryRead(artifactId: string, reference: ArtifactBlobReferenceV1,
    mode: 'plain' | 'e2ee', dataKey: Uint8Array | null): ArtifactBinaryReadContinuation {
    return transport => readOpenedArtifactBlob(transport, artifactId, reference, mode, dataKey ?? undefined);
}

async function readOpenedArtifactBlob(params: ArtifactBinaryReadTransport, artifactId: string,
    reference: ArtifactBlobReferenceV1, mode: 'plain' | 'e2ee', dataKey?: Uint8Array): Promise<Uint8Array> {
    const stored = await fetchArtifactBlob(params.credentials, artifactId, reference.blobId, mode,
        { request: params.request, signal: params.signal });
    const bytes = await openArtifactBinaryContent({ reference, content: stored.content, mode,
        encryption: dataKey ? new ArtifactEncryption(dataKey) : null });
    throwIfAborted(params.signal);
    return bytes;
}

/** Carry only the exact opened reference and its codec to the mounted consumer. Each fetch borrows fresh transport. */
export function retainOpenedArtifactBinaryRead(artifact: DecryptedArtifact, artifactDataKeys: ArtifactDataKeyCache):
    ArtifactBinaryReadContinuation | undefined {
    const { id, body, storageMode } = artifact;
    if (!artifact.isDecrypted || !storageMode || !body || typeof body === 'string') return;
    if (storageMode === 'plain') return transport => readOpenedArtifactBlob(transport, id, body, storageMode);
    const key = artifactDataKeys.get(id);
    if (!key || key.envelope !== artifact.storageIdentity?.contentKeyEnvelope) return;
    const { dataKey } = key;
    return transport => readOpenedArtifactBlob(transport, id, body, storageMode, dataKey);
}

async function openFetchedArtifactBinary(params: ArtifactBinaryReadTransport & Readonly<{
    artifactId: string; reference: ArtifactBlobReferenceV1; artifactDataKeys: ArtifactDataKeyCache;
}>, mode: 'plain' | 'e2ee'): Promise<Uint8Array> {
    const key = params.artifactDataKeys.get(params.artifactId);
    const bytes = await readOpenedArtifactBlob(params, params.artifactId, params.reference, mode, key?.dataKey);
    const currentKey = params.artifactDataKeys.get(params.artifactId);
    if (mode === 'e2ee' && (!key || !currentKey || currentKey.envelope !== key.envelope || currentKey.dataKey !== key.dataKey)) {
        throw new HappyError('Artifact file changed or is unavailable', false, { code: 'artifact_content_unavailable' });
    }
    return bytes;
}

export async function fetchArtifactHtmlPreviewFromApi(params: Readonly<{
    credentials: AuthCredentials; request?: ArtifactApiOptions['request']; artifactId: string;
    readTransport?: ArtifactApiOptions['readTransport'];
    encryption: Encryption | null; artifactDataKeys: ArtifactDataKeyCache; signal?: AbortSignal;
    /** A row already opened by the same captured keyholding operation. */
    artifact?: DecryptedArtifact;
}>): Promise<ArtifactHtmlPreview> {
    const artifact = params.artifact ?? await fetchArtifactWithBodyFromApi(params);
    if (!artifact?.isDecrypted || !artifact.storageMode || !isArtifactHtmlHeaderV1(artifact.rawHeader ?? artifact.header)
        || artifact.body === null || artifact.body === undefined)
        throw new HappyError('HTML preview is unavailable', false, { code: 'artifact_html_preview_unavailable' });
    const body = typeof artifact.body === 'string' ? artifact.body
        : await openFetchedArtifactBinary({ ...params, reference: artifact.body }, artifact.storageMode);
    const mime = typeof artifact.body === 'string'
        ? typeof artifact.rawHeader?.mime === 'string' ? artifact.rawHeader.mime : undefined
        : artifact.body.mime;
    const bundle = artifactHtmlBundleFromBodyV1(body, mime, 'stored');
    return Object.freeze({ bundle });
}

export type OpenedArtifactViewContent = Readonly<{
    scope: import('@/sync/domains/scope/serverAccountScope').ServerAccountScope;
    artifactId: string;
    read: (signal?: AbortSignal) => Promise<import('@/sync/ops/actions/actionAccountContext').ArtifactContentRead | null>;
}>;

export type ArtifactViewRead = Readonly<{
    artifact: DecryptedArtifact;
    openedReviewContent?: OpenedArtifactViewContent;
    binaryBytes?: Uint8Array;
    htmlPreview?: ArtifactHtmlPreview;
    /** Absent on a Home that does not report acceptance. A null value means this version is unaccepted. */
    acceptance?: ArtifactRevisionAcceptanceV1 | null;
}>;
export type ArtifactViewRevision = Readonly<{ latest: DecryptedArtifact; savedAt: number }> & Pick<ArtifactViewRead, 'acceptance'>;

function assertArtifactDocumentReadAllowed(artifact: DecryptedArtifact | null): void {
    if (artifact?.isDecrypted && getArtifactUseTargetV1({ artifactId: artifact.id,
        header: artifact.rawHeader ?? artifact.header ?? {}, body: null }).kind === 'approval') {
        throw Object.assign(new Error('artifact_kind_internal'), { code: 'artifact_kind_internal' });
    }
}

/** Open the head and its preview within one finite captured Account operation. */
export async function fetchArtifactForViewFromApi(params: Readonly<{
    credentials: AuthCredentials; request?: ArtifactApiOptions['request']; artifactId: string;
    readTransport?: ArtifactApiOptions['readTransport'];
    encryption: Encryption | null; artifactDataKeys: ArtifactDataKeyCache; signal?: AbortSignal;
}>): Promise<ArtifactViewRead | null> {
    const artifact = await fetchArtifactWithBodyFromApi(params);
    if (!artifact) return null;
    assertArtifactDocumentReadAllowed(artifact);
    return prepareOpenedArtifactViewFromApi({ ...params, artifact });
}

/** Prepare a preview from an already-open row and the same keyholding Account. */
export async function prepareOpenedArtifactViewFromApi(
    params: Parameters<typeof fetchArtifactForViewFromApi>[0] & Readonly<{ artifact: DecryptedArtifact }>,
): Promise<ArtifactViewRead> {
    const { artifact } = params;
    if (!artifact.isDecrypted) return { artifact };
    const header = artifact.rawHeader ?? artifact.header;
    if (isArtifactHtmlHeaderV1(header)) {
        return { artifact, htmlPreview: await fetchArtifactHtmlPreviewFromApi({ ...params, artifact }) };
    }
    const reference = artifact.body;
    if (reference !== null && reference !== undefined && typeof reference === 'object'
        && (resolveArtifactReadOnlyViewer(header?.kind) !== undefined
            || resolveFileViewerKind({ path: artifact.title ?? '', mimeType: reference.mime }).previewable)) {
        return { artifact, binaryBytes: await fetchArtifactBinaryFromApi({ ...params, artifact, reference }) };
    }
    // Other files retain their explicit, later authenticated Download operation.
    return { artifact };
}

type ArtifactRevisionReadParams = Readonly<{
    credentials: AuthCredentials;
    request?: ArtifactApiOptions['request'];
    readTransport?: ArtifactApiOptions['readTransport'];
    artifactId: string;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    signal?: AbortSignal;
    retained?: NonNullable<ActionExecutorContext['artifactBinaryTransfer']>['retained'];
    deliverHead?: ActionExecutorContext['deliverArtifactRevisionHead'];
}>;

async function openRetainedArtifactBody(params: Readonly<{
    artifactId: string;
    mode: Artifact['encryptionMode'];
    codec: ArtifactEncryption | null;
    provenanceDataKey: Uint8Array | null;
    contentDataKey?: Uint8Array | null;
}>, revision: ReturnType<typeof ArtifactStoredBodyRevisionV1Schema.parse>) {
    try {
        const opened = params.mode === 'plain'
            ? decodePlainArtifactBody(revision.body) : await params.codec?.decryptBody(revision.body);
        if (!opened) throw new Error('Invalid retained body');
        return { ...revision, body: opened.body, provenance: await openArtifactPrivateRevisionMetadata({
            mode: params.mode, artifactId: params.artifactId, bodyVersion: revision.bodyVersion,
            provenance: revision.provenance, dataKey: params.provenanceDataKey, contentDataKey: params.contentDataKey }) };
    } catch {
        throw Object.assign(new Error('Artifact revision content is unavailable'), { code: 'content_unavailable' });
    }
}

/** Select a retained body using the header, access and key envelope of the same captured Artifact read. */
export async function selectOpenedArtifactBodyRevision(params: ArtifactRevisionReadParams, current: DecryptedArtifact,
    revision: Readonly<{ bodyVersion: number; headerVersion?: number }>, readAcceptance?: true):
    Promise<Pick<ArtifactViewRead, 'artifact' | 'acceptance'> & Pick<ArtifactViewRevision, 'savedAt'>> {
    const unavailable = () => Object.assign(new Error('The exact Artifact revision is unavailable.'), { code: 'artifact_revision_unavailable' });
    if (!isArtifactReadHeaderVersionAvailableV1(current.headerVersion, revision.headerVersion)) throw unavailable();
    const isCurrent = current.bodyVersion === revision.bodyVersion;
    const openedHead = { artifact: current, savedAt: current.updatedAt };
    if (isCurrent && (!readAcceptance || !current.isDecrypted)) return openedHead;
    if (!isCurrent) assertArtifactDocumentReadAllowed(current);
    const mode = current.storageMode;
    if (!current.isDecrypted || !mode) throw Object.assign(new Error('Artifact content is unavailable'), { code: 'content_unavailable' });
    const key = params.artifactDataKeys.get(current.id);
    if (mode === 'e2ee' && (!key || key.envelope !== current.storageIdentity?.contentKeyEnvelope
        || (key.provenanceEnvelope ?? null) !== current.storageIdentity?.provenanceKeyEnvelope)) {
        throw Object.assign(new Error('Artifact content is unavailable'), { code: 'content_unavailable' });
    }
    const retained = await fetchArtifactBodyRevision(params.credentials, current.id, revision.bodyVersion, {
        ...params, acceptance: readAcceptance ? (isCurrent ? 'current' : 'retained') : undefined,
    });
    if (retained === undefined && isCurrent) return openedHead;
    if (!retained) throw unavailable();
    const selected = await openRetainedArtifactBody({ artifactId: current.id, mode,
        codec: mode === 'e2ee' && key ? new ArtifactEncryption(key.dataKey) : null,
        provenanceDataKey: key?.provenanceDataKey ?? null, contentDataKey: key?.dataKey }, retained);
    throwIfAborted(params.signal);
    return { artifact: { ...current, body: selected.body, bodyVersion: selected.bodyVersion,
        provenance: selected.provenance, detailsOpened: undefined }, savedAt: selected.createdAt,
        ...(retained.acceptance === undefined ? {} : { acceptance: retained.acceptance }) };
}

async function openRetainedArtifactBodies(params: ArtifactRevisionReadParams, artifact: Artifact) {
    const opened = await decryptArtifactListItem({ ...params, artifact });
    assertArtifactDocumentReadAllowed(opened);
    const inventory = await fetchArtifactRevisions(params.credentials, artifact.id, params);
    const mode = artifact.encryptionMode;
    const key = mode === 'e2ee' ? await resolveArtifactDataKey({ ...params, artifact }) : null;
    if (mode === 'e2ee' && !key)
        throw Object.assign(new Error('Artifact content is unavailable'), { code: 'content_unavailable' });
    const codec = key ? new ArtifactEncryption(key) : null;
    const provenanceDataKey = mode === 'e2ee' ? await resolveArtifactProvenanceDataKey({ ...params, artifact }) : null;
    const revisions = await Promise.all(inventory.revisions.map(revision => openRetainedArtifactBody({
        artifactId: artifact.id, mode, codec, provenanceDataKey, contentDataKey: key,
    }, revision)));
    throwIfAborted(params.signal);
    if (params.retained && opened?.rawHeader) {
        const { bodyVersion, opened: transfer } = params.retained;
        const selected = revisions.find(revision => revision.bodyVersion === bodyVersion);
        const reference = ArtifactBlobReferenceV1Schema.safeParse(selected?.body);
        if (reference.success && isAddressedArtifactReadAllowedV1({ header: opened.rawHeader, body: reference.data, access: opened.access })) {
            transfer(artifact.id, await openFetchedArtifactBinary({ ...params, reference: reference.data }, mode));
        }
    }
    if (params.deliverHead && opened?.rawHeader && opened.bodyVersion !== undefined) {
        const current = revisions.find(revision => revision.bodyVersion === opened.bodyVersion);
        const body = current ? current.body
            : (await decryptArtifactWithBody({ ...params, artifact, resolvedDataKey: key, resolvedProvenanceDataKey: provenanceDataKey }))?.body;
        throwIfAborted(params.signal);
        if (typeof body === 'string' && isAddressedArtifactReadAllowedV1({ header: opened.rawHeader, body, access: opened.access })) {
            params.deliverHead(artifact.id, { bodyVersion: opened.bodyVersion, body });
        }
    }
    return { artifactId: artifact.id, revisions, retentionCount: inventory.retentionCount,
        ...(inventory.historyWriters ? { historyWriters: inventory.historyWriters } : {}) };
}

export async function fetchArtifactBodyRevisionsFromApi(params: ArtifactRevisionReadParams) {
    const artifact = await fetchArtifactApi(params.credentials, params.artifactId, params);
    return openRetainedArtifactBodies(params, artifact);
}

export async function restoreArtifactBodyRevisionViaApi(params: ArtifactRevisionReadParams & Readonly<{
    bodyVersion: number;
    expectedRevision: ArtifactRevisionV1;
    savedBy?: ArtifactSavedByV1;
    updateArtifact: (artifact: DecryptedArtifact) => void;
}>) {
    const current = await fetchArtifactWithBodyFromApi({ ...params, fresh: true });
    if (!current) throw new HappyError('Artifact not found', false, { status: 404, code: 'not_found' });
    if (current.headerVersion !== params.expectedRevision.headerVersion || current.bodyVersion !== params.expectedRevision.bodyVersion)
        throw Object.assign(new Error('Artifact was modified by another client'), { code: 'version_mismatch' });
    assertArtifactDocumentReadAllowed(current);
    const mode = current.storageMode;
    if (!current.isDecrypted || !current.rawHeader || !mode)
        throw Object.assign(new Error('Artifact content is unavailable'), { code: 'content_unavailable' });
    const retained = await fetchArtifactBodyRevision(params.credentials, current.id, params.bodyVersion, params);
    if (!retained) throw new HappyError('Artifact revision not found', false, { status: 404, code: 'not_found' });
    const key = params.artifactDataKeys.get(current.id);
    const codec = mode === 'e2ee' && key ? new ArtifactEncryption(key.dataKey) : null;
    if (mode === 'e2ee' && (!codec || key?.envelope !== current.storageIdentity?.contentKeyEnvelope
        || (key?.provenanceEnvelope ?? null) !== current.storageIdentity?.provenanceKeyEnvelope))
        throw Object.assign(new Error('Artifact content is unavailable'), { code: 'content_unavailable' });
    const selected = await openRetainedArtifactBody({ artifactId: current.id, mode, codec,
        provenanceDataKey: key?.provenanceDataKey ?? null, contentDataKey: key?.dataKey }, retained);
    const rawHeader = withArtifactExcerptV1(prepareArtifactHeaderForRevisionV1({
        artifactId: current.id, header: current.rawHeader, body: selected.body, expectedRevision: params.expectedRevision,
        nextRevision: { headerVersion: params.expectedRevision.headerVersion + 1, bodyVersion: params.expectedRevision.bodyVersion + 1 },
        shared: (await sharedArtifactWriteContext({ ...params, current, header: current.rawHeader, candidateBody: selected.body }))?.shared,
    }), selected.body);
    requireArtifactBodyKind(rawHeader, selected.body);
    const header = codec ? await sealArtifactHeader(codec, current.id, rawHeader,
        await readStoredSealedFor(codec, current, current.storageIdentity?.header, params.credentials)) : encodePlainArtifactStoredContent(rawHeader);
    const provenance = writeArtifactVersionLocationV1(preserveSkillCreatorV1({
        header: rawHeader, isCreate: false, currentProvenance: current.provenance,
        provenance: artifactRevisionProvenance(params.credentials, params.savedBy, params.bodyVersion, selected.provenance?.source),
    }), current.provenance, {});
    const privateMetadata = await prepareArtifactProvenanceWrite({ ...params, mode, existingArtifact: current, storedHeader: header,
        restoredEdition: readArtifactBodyEditionFactsV1(selected.provenance),
        bodyVersion: params.expectedRevision.bodyVersion + 1, provenance });
    const kind = tryDeriveArtifactStoredKindV1(rawHeader);
    const { revision, persisted } = await restoreArtifactRevision(params.credentials, { artifactId: current.id,
        ...(kind === undefined ? {} : { kind }),
        bodyVersion: params.bodyVersion, expectedRevision: params.expectedRevision, header, ...privateMetadata.write }, params);
    await acknowledgeArtifactProvenanceWrite({ ...params, storedHeader: header }, privateMetadata);
    throwIfAborted(params.signal);
    if (persisted) {
        const displayed = projectArtifactHeaderForDisplay(rawHeader);
        params.updateArtifact({
            ...current,
            ...(kind === undefined ? {} : deriveArtifactKindV1(rawHeader)),
            ...revision,
            ...persisted,
            rawHeader,
            header: displayed,
            title: mode === 'e2ee' ? displayed.title || null : displayed.title,
            sessions: displayed.sessions,
            draft: displayed.draft,
            body: selected.body,
            provenance: privateMetadata.opened,
            ...(current.storageIdentity ? { storageIdentity: {
                ...current.storageIdentity,
                header,
                provenanceKeyEnvelope: params.artifactDataKeys.get(current.id)?.provenanceEnvelope ?? null,
            } } : {}),
        });
    } else {
        // Older Homes acknowledge only the versions, so the existing exact read supplies their persisted facts.
        const restored = await fetchArtifactWithBodyFromApi({ ...params, fresh: true });
        throwIfAborted(params.signal);
        if (!restored?.isDecrypted) throw Object.assign(new Error('Artifact content is unavailable'), { code: 'content_unavailable' });
        params.updateArtifact(restored);
    }
    return { artifactId: current.id, revision };
}

export async function createArtifactViaApi(params: {
    credentials: AuthCredentials;
    request?: ArtifactApiOptions['request'];
    readTransport?: ArtifactApiOptions['readTransport'];
    serverId?: string;
    title: string | null;
    body: ArtifactBodyInput;
    sessions?: string[];
    draft?: boolean;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    addArtifact: (artifact: DecryptedArtifact) => void;
}): Promise<string> {
    const { credentials, title, body, sessions, draft, encryption, artifactDataKeys, addArtifact } = params;

    return await createArtifactWithHeaderViaApi({
        credentials,
        request: params.request,
        readTransport: params.readTransport,
        serverId: params.serverId,
        header: {
            title,
            ...(sessions ? { sessions } : {}),
            ...(typeof draft === 'boolean' ? { draft } : {}),
        },
        body,
        encryption,
        artifactDataKeys,
        addArtifact,
    });
}

export type CreateArtifactWithHeaderParams = ArtifactVersionLocationWriteV1 & {
    creationSource?: string;
    reviewMetadata?: import('@happier-dev/protocol/reviews/reviewArtifactV1').ReviewMetadataWriteV1;
    idScope?: ArtifactIdScopeV1;
    memoryDecisionSource?: CoordinationMessageRefV1;
    credentials: AuthCredentials;
    request?: ArtifactApiOptions['request'];
    readTransport?: ArtifactApiOptions['readTransport'];
    serverId?: string;
    accountId?: string;
    homeId?: string;
    isCurrent?: () => boolean;
    artifactId?: string;
    /** Omitted creates a personal item. */
    owner?: ArtifactCreateRequest['owner'];
    signal?: AbortSignal;
    header: Readonly<Record<string, unknown>>;
    body: ArtifactBodyInput;
    savedBy?: ArtifactSavedByV1 | null;
    source?: ArtifactWorkspaceSourceV1;
    /** What the writer checked on the version this makes. */
    checks?: readonly ReturnedCheckV1[];
    /** Mode already resolved by the caller for this preparation. The physical send still checks currentness. */
    accountMode?: AccountEncryptionModeResponse['mode'];
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    addArtifact: (artifact: DecryptedArtifact) => void;
};
export type ArtifactCreationResult = Readonly<{ artifact: DecryptedArtifact; created: boolean | undefined }>;

async function withArtifactCreationHistory<T>(encryption: Encryption | undefined, signal: AbortSignal | undefined,
    use: (history: RecoverySelectedResealHistory | undefined) => T,
): Promise<T> {
    const readHistory = encryption?.createAccountContentHistoryReader(signal);
    const history = await readHistory?.();
    try {
        throwIfAborted(signal);
        return use(history);
    } finally { clearRecoverySelectedResealHistory(history); }
}

export async function allocateLibraryArtifactId(params: Readonly<{
    accountMode: 'plain' | 'e2ee'; accountId: string; encryption?: Encryption | null; source?: string; signal?: AbortSignal;
}>): Promise<string> {
    const { accountMode, accountId, encryption, source, signal } = params;
    throwIfAborted(signal);
    const root = accountMode === 'e2ee' ? await encryption?.copyCurrentAccountContentRoot() : undefined;
    if (!root) return source === undefined ? randomUUID() : derivePrivateArtifactSourceIdV1(source, null);
    try {
        if (source === undefined) return makeOwnedLibraryArtifactIdV1(root, getRandomBytes);
        return await withArtifactCreationHistory(encryption ?? undefined, signal,
            history => makeOwnedLibraryArtifactIdV1(selectOriginalArtifactContentRootV1(root, history), [accountId, source]));
    } finally { root.fill(0); }
}

export async function createArtifactWithHeaderViaApi(params: CreateArtifactWithHeaderParams): Promise<string> {
    return (await createArtifactWithHeaderResultViaApi(params)).artifact.id;
}

/** The server's create acknowledgement decides whether this operation created the record. */
export async function createArtifactWithHeaderResultViaApi(params: CreateArtifactWithHeaderParams): Promise<ArtifactCreationResult> {
    const { credentials, header, encryption, artifactDataKeys, addArtifact } = params;
    // A retained reference belongs to an existing Artifact; only update/restore can reuse it.
    if (params.body !== null && typeof params.body === 'object' && !('bytes' in params.body)) {
        throw new HappyError('A new Artifact file requires its bytes', false, { code: 'artifact_invalid_body' });
    }
    const body = prepareArtifactBody(params.body);
    // A new Artifact has no retained blob to reference; creation must supply its bytes.
    if (params.body !== null && typeof params.body === 'object' && !('bytes' in params.body)) {
        throw new HappyError('Creating a binary Artifact requires file bytes', false, { code: 'artifact_invalid_body' });
    }
    requireArtifactBodyKind(header, body);
    await requireArtifactHtmlWriteContent(params);
    const rawHeader = withArtifactExcerptV1(prepareArtifactHeaderForBodyV1(header, body), body);
    const provenance = writeArtifactVersionLocationV1(preserveSkillCreatorV1({
        header: rawHeader, isCreate: true,
        provenance: artifactRevisionProvenance(credentials, params.savedBy, undefined, params.source, params.checks),
    }), undefined, params);
    const envelope = createArtifactBodyEnvelopeV1(body);

    const active = params.request ? undefined : getActiveServerSnapshot();
    const sourceServerId = params.serverId ?? active?.serverId;
    const capturedTransport = params.request ?? createServerFetchForActiveServer(active);
    const capturedRequest: ServerFetch = params.request ?? ((path, init, options) =>
        capturedTransport(path, init, { includeAuth: false, ...options }));
    const mode = params.accountMode
        ?? (await fetchAccountEncryptionMode(credentials, { request: params.request, usage: 'identity' })).mode;

    const accountId = params.accountId ?? readTokenAccountId(credentials);
    const libraryPurpose = resolveArtifactLibraryItemOwnKeyPurposeV1(rawHeader);
    const personal = !params.owner || params.owner.kind === 'account' && params.owner.accountId === accountId;
    const { accountMode, accountRecipient } = mode === 'e2ee'
        ? { accountMode: mode, accountRecipient: await readArtifactOwnerSealRecipient({ ...params, request: capturedRequest, serverId: sourceServerId }) } as const
        : { accountMode: mode, accountRecipient: undefined } as const;
    const root = params.artifactId === undefined && accountRecipient?.kind === 'other' && personal && libraryPurpose
        ? await encryption?.copyCurrentAccountContentRoot() : undefined;
    const needsOwnCopy = !!root && params.artifactId === undefined && (params.creationSource !== undefined || !params.idScope && rawHeader.migratedFromV0_2 !== true);
    let idScope = params.idScope;
    let artifactId: string;
    try {
        if (params.artifactId !== undefined) {
            artifactId = params.artifactId;
        } else if (params.creationSource !== undefined) {
            if (!accountId) throw new HappyError('Artifact content is unavailable', false, { code: 'content_unavailable' });
            const { creationSource } = params;
            ({ artifactId, idScope } = await withArtifactCreationHistory(accountMode === 'e2ee' ? encryption ?? undefined : undefined,
                params.signal, history => {
                    const key = accountMode === 'plain' ? null : history?.legacyContentKey ?? encryption?.getContentPrivateKey() ?? null;
                    return root
                        ? { artifactId: makeOwnedLibraryArtifactIdV1(selectOriginalArtifactContentRootV1(root, history), [accountId, creationSource]), idScope: undefined }
                        : deriveAccountPrivateArtifactCreateIdentityV1(accountId, creationSource, key);
                }));
        } else if (root && !idScope && rawHeader.migratedFromV0_2 !== true) {
            artifactId = makeOwnedLibraryArtifactIdV1(root, getRandomBytes);
        } else artifactId = randomUUID();
    } finally { root?.fill(0); }

    let storedDataEncryptionKey: string;
    let storedHeader: string;
    let storedBody: string;
    let artifactEncryption: ArtifactEncryption | null = null;
    let ownerFingerprint: string | undefined;

    if (accountMode === 'plain') {
        storedDataEncryptionKey = ARTIFACT_PLAIN_DATA_KEY_MARKER;
        storedHeader = encodePlainArtifactStoredContent(rawHeader);
        storedBody = encodePlainArtifactStoredContent(envelope);
    } else {
        const dataEncryptionKey = ArtifactEncryption.generateDataEncryptionKey();
        const purpose = resolveArtifactDataKeyPurposeV1(rawHeader.kind);
        let ownerEnvelope: string | undefined;
        const useOwnerCustody = needsOwnCopy || (accountRecipient?.kind === 'other' && shouldSealArtifactOwnDataKeyCopyV1(rawHeader)
            && (!params.owner || (params.owner.kind === 'account' && params.owner.accountId === accountRecipient.recipient.recipientAccountId)));
        const format = resolveResourceBirthEnvelopeV1({
            mode: accountMode,
            accountRecipient: 'current',
            custody: useOwnerCustody ? 'local-root' : 'public-recipient',
        });
        if (format.kind === 'self') {
            try {
                ownerEnvelope = encodeBase64(await requireArtifactEncryption(encryption).sealOwnResourceDataKey(
                    dataEncryptionKey, { custody: 'content-root', ...(libraryPurpose ? { purpose: libraryPurpose, artifactId } : { purpose }) },
                ), 'base64');
                if (accountRecipient?.kind === 'other') ownerFingerprint = accountRecipient.recipient.bindingFingerprint;
            } catch (error) {
                if (needsOwnCopy || !(error instanceof PairingContentRelinkRequiredError)) throw error;
            }
        }
        let encryptedKey = ownerEnvelope;
        if (encryptedKey === undefined) {
            const seal = await sealAccountRecipientDataKey({
                dataKey: dataEncryptionKey, purpose, randomBytes: getRandomBytes, recipient: accountRecipient,
            });
            encryptedKey = seal.encryptedDataKey;
            ownerFingerprint = seal.recipientContentPublicKeyFingerprint;
        }

        // Remember the key against the envelope the server will report back, so the
        // next list refresh recognises it as unchanged instead of re-opening it.
        artifactDataKeys.set(artifactId, {
            envelope: encryptedKey,
            dataKey: dataEncryptionKey,
            purpose: ownerEnvelope ? libraryPurpose ?? purpose : purpose,
        });

        // Create artifact encryption instance
        artifactEncryption = new ArtifactEncryption(dataEncryptionKey);

        // Encrypt header and body
        storedHeader = await sealArtifactHeader(artifactEncryption, artifactId, rawHeader,
            params.owner?.kind === 'team' ? { teamId: params.owner.teamId }
                : { ownerAccountId: params.owner?.accountId ?? readTokenAccountId(credentials) });
        storedBody = await artifactEncryption.encryptBody(envelope);
        storedDataEncryptionKey = encryptedKey;
    }

    // Create the request
    const sealedTeamKey = params.owner?.kind === 'team' ? artifactDataKeys.get(artifactId) : undefined;
    const privateMetadata = await prepareArtifactProvenanceWrite({ ...params, artifactId, bodyVersion: 1, mode: accountMode, provenance, accountRecipient });
    // The Team's current members get their keys with the item, so none of them starts with a locked one.
    const recipientKeyEnvelopes = params.owner?.kind === 'team' && sealedTeamKey ? await sealArtifactRecipientKeyEnvelopesV1({
        // The person creates the item for this Team; the Home owns who is in it.
        admits: () => true, actor: readArtifactSealActor({ credentials, encryption }), dataKey: sealedTeamKey.dataKey, provenanceDataKey: privateMetadata.candidate?.provenanceDataKey,
        recipients: await fetchTeamArtifactCreateRecipients(credentials, params.owner.teamId, { request: capturedRequest, signal: params.signal }),
        homeId: params.homeId ?? resolvePortableServerIdentityForRoutingId(sourceServerId ?? getActiveServerSnapshot().serverId) ?? undefined,
        contentPurpose: resolveArtifactDataKeyPurposeV1(rawHeader.kind), randomBytes: getRandomBytes,
    }) : undefined;
    const kind = tryDeriveArtifactStoredKindV1(rawHeader);
    const request: ArtifactCreateRequest = {
        ...(params.owner ? { owner: params.owner } : {}),
        ...(recipientKeyEnvelopes ? { recipientKeyEnvelopes } : {}),
        ...(params.reviewMetadata === undefined ? {} : { reviewMetadata: params.reviewMetadata }),
        ...(kind === undefined ? {} : { kind }),
        ...deriveApprovalArtifactQueryHintsV1(rawHeader),
        id: artifactId,
        ...(idScope === undefined ? {} : { idScope }),
        header: storedHeader,
        body: storedBody,
        dataEncryptionKey: storedDataEncryptionKey,
        ...privateMetadata.write,
        ...(ownerFingerprint ? { expectedOwnerContentPublicKeyFingerprint: ownerFingerprint } : {}),
        ...(params.memoryDecisionSource ? { memoryDecisionSource: params.memoryDecisionSource } : {}),
    };
    if (params.body !== null && typeof params.body === 'object' && 'bytes' in params.body && typeof body === 'object' && body !== null) {
        request.blob = { blobId: body.blobId, content: await sealArtifactBinaryContent(params.body.bytes, accountMode, artifactEncryption) };
    }

    // Send to server
    throwIfAborted(params.signal);
    // The create API owns retries and binary framing. Admit the prepared
    // encoding at its physical send port on every attempt, not before crypto.
    const createRequest: ServerFetch = async (path, init, options) => {
        const currentMode = (await fetchAccountEncryptionMode(credentials, {
            request: capturedRequest, usage: 'fresh-authority',
        })).mode;
        if (currentMode !== accountMode) {
            throw new HappyError('Artifact content does not match its Account mode', false, {
                code: 'artifact_account_mode_mismatch',
            });
        }
        throwIfAborted(params.signal);
        return capturedRequest(path, init, options);
    };
    const artifact = await createArtifactApi(credentials, request, { request: createRequest, readTransport: params.readTransport,
        signal: params.signal, serverId: sourceServerId });
    // A Home that ignored the Team would have stored a personal item. Say so instead of showing it as the Team's.
    if (params.owner?.kind === 'team' && readArtifactOwnerKey(artifact) !== `team:${params.owner.teamId}`)
        throw new HappyError('Artifact owner does not match', false, { code: 'artifact_owner_mismatch' });
    if (artifact.dataEncryptionKey === request.dataEncryptionKey
        && artifact.provenanceDataEncryptionKey === request.provenanceDataEncryptionKey)
        await acknowledgeArtifactProvenanceWrite({ ...params, artifactId, storedHeader }, privateMetadata);

    // Exact-id create can return a pre-existing row after a same-id race. Its
    // content and key are authoritative, not the plaintext we attempted to save.
    if (params.artifactId !== undefined || params.creationSource !== undefined || artifact.created === false) {
        const returnedArtifact = await decryptArtifactWithBody({ artifact, credentials, encryption, artifactDataKeys });
        if (!returnedArtifact?.isDecrypted) {
            throw Object.assign(new Error('Artifact content is unavailable'), { code: 'content_unavailable' });
        }
        addArtifact(returnedArtifact);
        return { artifact: returnedArtifact, created: artifact.created };
    }

    // Add to local storage
    const normalizedHeader = projectArtifactHeaderForDisplay(rawHeader);
    const decryptedArtifact: DecryptedArtifact = {
        id: artifact.id,
        header: normalizedHeader,
        rawHeader,
        title: normalizedHeader.title,
        sessions: normalizedHeader.sessions,
        draft: normalizedHeader.draft,
        body,
        provenance: privateMetadata.opened,
        headerVersion: artifact.headerVersion,
        bodyVersion: artifact.bodyVersion,
        seq: artifact.seq,
        createdAt: artifact.createdAt,
        updatedAt: artifact.updatedAt,
        isDecrypted: true,
        storageMode: accountMode,
        ...artifactAccessProjection(artifact),
    };

    addArtifact(decryptedArtifact);

    return { artifact: decryptedArtifact, created: artifact.created };
}

function stableStringifyJsonValue(value: unknown): string {
    if (value === null) return 'null';
    const t = typeof value;
    if (t === 'string') return JSON.stringify(value);
    if (t === 'number') return Number.isFinite(value as number) ? String(value) : '"__non_finite__"';
    if (t === 'boolean') return value ? 'true' : 'false';
    if (Array.isArray(value)) return `[${value.map(stableStringifyJsonValue).join(',')}]`;
    if (t !== 'object') return JSON.stringify(null);

    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringifyJsonValue(obj[k])}`).join(',')}}`;
}

function artifactUpdateVersionMismatch(writeUncommitted: boolean) {
    return Object.assign(new Error('Artifact was modified by another client. Please refresh and try again.'), {
        code: 'version_mismatch', ...(writeUncommitted ? { writeCommitted: false as const } : {}),
    });
}

export async function updateArtifactWithHeaderViaApi(params: ArtifactVersionLocationWriteV1 & {
    approvalProfileRulesChange?: ApprovalProfileRulesChangeV1;
    authorityCeiling?: 'account_automation';
    reviewMetadata?: import('@happier-dev/protocol/reviews/reviewArtifactV1').ReviewMetadataWriteV1;
    memoryDecisionSource?: CoordinationMessageRefV1;
    credentials: AuthCredentials;
    request?: ArtifactApiOptions['request'];
    readTransport?: ArtifactApiOptions['readTransport'];
    serverId?: string;
    artifactId: string;
    expectedRevision?: Readonly<{ headerVersion: number; bodyVersion: number }>;
    signal?: AbortSignal;
    header: Readonly<Record<string, unknown>>;
    body?: ArtifactBodyInput;
    savedBy?: ArtifactSavedByV1 | null;
    /** What the writer checked on the version this makes, or on the current one when only the header is saved. */
    checks?: readonly ReturnedCheckV1[];
    restoredFromBodyVersion?: number;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    getArtifact: (artifactId: string) => DecryptedArtifact | undefined;
    basis?: DecryptedArtifact | null;
    submitUpdate?: (update: ArtifactUpdateRequest) => Promise<ArtifactUpdateResponse & Readonly<{ writeCommitted?: false }>>;
    retry?: ArtifactApiOptions['retry'];
    updateArtifact: (artifact: DecryptedArtifact, acknowledgement: Extract<ArtifactUpdateResponse, { success: true }>) => void;
}): Promise<void> {
    const { credentials, artifactId, header, encryption, artifactDataKeys, getArtifact, updateArtifact } = params;
    const headerOnly = params.body === undefined;

    const currentArtifact = params.basis === undefined ? getArtifact(artifactId) : params.basis;
    if (!currentArtifact) {
        throw new Error(`Artifact ${artifactId} not found`);
    }
    if (currentArtifact.isDecrypted === false) {
        throw new Error(`Artifact ${artifactId} is locked`);
    }
    const body = params.body === undefined ? currentArtifact.body : prepareArtifactBody(params.body);
    if (body === undefined || (headerOnly && !params.expectedRevision)) {
        throw new HappyError('Artifact content is unavailable', false, { code: 'content_unavailable' });
    }
    requireArtifactBodyKind(header, body);
    const context = await sharedArtifactWriteContext({ ...params, current: currentArtifact, candidateBody: body });
    const rawHeader = withArtifactExcerptV1(prepareArtifactHeaderForBodyV1(header, body, context), body);
    let currentProvenance = currentArtifact.provenance;
    // Background headers intentionally omit private metadata; absence there is
    // not the legacy absence established by an opened revision.
    const needsPrivateMetadata = currentArtifact.body === undefined && !Object.hasOwn(currentArtifact, 'provenance');
    let recoveredArtifact: Artifact | undefined;

    const cachedDataKey = artifactDataKeys.get(artifactId);
    let dataEncryptionKey = cachedDataKey?.envelope === currentArtifact.storageIdentity?.contentKeyEnvelope
        ? cachedDataKey?.dataKey : undefined;
    let storageMode = currentArtifact.storageMode ?? (dataEncryptionKey ? 'e2ee' : undefined);
    // A manager whose key wasn't there when the document was opened reads the filing now, so this save can keep or change it.
    const needsManagerDetails = storageMode !== 'plain' && !cachedDataKey?.provenanceDataKey
        && (Boolean(currentArtifact.storageIdentity?.provenanceKeyEnvelope) || params.filing !== undefined)
        && canWriteArtifactRevisionProvenanceV1({ owner: currentArtifact.owner, access: currentArtifact.access, canManageGrants: currentArtifact.canManageGrants });
    let headerVersion = currentArtifact.headerVersion;
    let bodyVersion = currentArtifact.bodyVersion;
    const matchesExpectedRevision = () => !params.expectedRevision
        || (headerVersion === params.expectedRevision.headerVersion && bodyVersion === params.expectedRevision.bodyVersion);

    if (
        headerVersion === undefined
        || bodyVersion === undefined
        || !matchesExpectedRevision()
        || storageMode === undefined
        || (storageMode === 'e2ee' && !dataEncryptionKey)
        || needsPrivateMetadata || needsManagerDetails
    ) {
        const fullArtifact = await fetchArtifactApi(credentials, artifactId, { request: params.request,
            readTransport: params.readTransport, signal: params.signal, fresh: true });
        recoveredArtifact = fullArtifact;
        headerVersion = fullArtifact.headerVersion;
        bodyVersion = fullArtifact.bodyVersion;
        if (!matchesExpectedRevision()) {
            throw artifactUpdateVersionMismatch(true);
        }
        storageMode = isPlainArtifactDataKeyMarker(fullArtifact.dataEncryptionKey) ? 'plain' : 'e2ee';
        dataEncryptionKey = await resolveArtifactDataKey({
            artifact: fullArtifact, credentials,
            encryption: storageMode === 'e2ee' ? requireArtifactEncryption(encryption) : encryption,
            artifactDataKeys, workClass: 'interactive',
        }) ?? undefined;
        if (storageMode === 'e2ee' && !dataEncryptionKey) {
            throw new Error('Failed to decrypt encryption key');
        }
        currentProvenance = (await openArtifactProvenance({ ...params,
            artifact: fullArtifact, mode: storageMode, contentDataKey: dataEncryptionKey })).provenance;
    }

    if (!storageMode) {
        throw new Error('Artifact storage mode is unavailable');
    }
    // A caller-supplied replacement is authoritative even when an old cache lacks raw metadata.
    const writesHeader = params.expectedRevision !== undefined || !currentArtifact.rawHeader
        || stableStringifyJsonValue(rawHeader) !== stableStringifyJsonValue(currentArtifact.rawHeader);
    const retainedHeader = recoveredArtifact && !writesHeader
        ? dataEncryptionKey
            ? await openArtifactListHeader({ artifact: recoveredArtifact, dataKey: dataEncryptionKey, artifactDataKeys })
            : decodePlainArtifactHeaderRaw(recoveredArtifact.header)
        : rawHeader;
    if (!retainedHeader) throw new HappyError('Artifact header is unavailable', false, { code: 'content_unavailable' });
    const normalizedHeader = projectArtifactHeaderForDisplay(retainedHeader);
    const restoredFromBodyVersion = readArtifactUpdateRestoreSourceV1(currentArtifact.rawHeader?.kind, retainedHeader.kind, params.restoredFromBodyVersion);
    const written = artifactRevisionProvenance(credentials, params.savedBy, restoredFromBodyVersion, currentProvenance?.source, params.checks);
    const provenance = writeArtifactVersionLocationV1(
        preserveSkillCreatorV1({ header: retainedHeader, isCreate: false, currentProvenance, provenance: written }),
        currentProvenance, params);
    const checkedProvenance = headerOnly && ((params.checks && written?.savedBy) || params.filing !== undefined || params.returned !== undefined)
        ? writeArtifactVersionLocationV1(recordArtifactVersionChecksV1(currentProvenance ?? {}, params.checks, written?.savedBy, Date.now()),
            currentProvenance, params) : undefined;
    const envelope = createArtifactBodyEnvelopeV1(body);
    const currentStorageMode = storageMode;
    if (currentStorageMode === 'plain' && !recoveredArtifact) {
        admitAppArtifactPlainMode({ own: currentArtifact.ownerAccountId !== undefined
            && currentArtifact.ownerAccountId === readTokenAccountId(credentials), custody: readAccountE2eeCustody(credentials) },
            () => currentArtifact.rawHeader?.kind ?? currentArtifact.header?.kind);
    }
    await requireArtifactHtmlWriteContent({ ...params, body: params.body === undefined ? body : params.body,
        readReference: reference => openFetchedArtifactBinary({ ...params, reference }, currentStorageMode),
    });
    const artifactEncryption = storageMode === 'e2ee'
        ? new ArtifactEncryption(dataEncryptionKey!)
        : null;

    // Prepare update request
    const updateRequest: ArtifactUpdateRequest = {};
    let privateMetadata: Awaited<ReturnType<typeof prepareArtifactProvenanceWrite>> | undefined;

    // Strict refs are schema-cloned on input; equal file metadata is not a body edit.
    const bodyChanged = body !== null && typeof body === 'object'
        ? stableStringifyJsonValue(body) !== stableStringifyJsonValue(currentArtifact.body)
        : body !== currentArtifact.body;
    const bodyWrite = !headerOnly && (params.expectedRevision !== undefined || bodyChanged);
    const sealedFor = artifactEncryption && (writesHeader || (bodyWrite && currentArtifact.access === 'edit'))
        ? await readStoredSealedFor(artifactEncryption, currentArtifact,
            recoveredArtifact?.header ?? currentArtifact.storageIdentity?.header, credentials)
        : undefined;
    if (writesHeader) {
        updateRequest.header = storageMode === 'plain'
            ? encodePlainArtifactStoredContent(rawHeader)
            : await sealArtifactHeader(artifactEncryption!, artifactId, rawHeader, sealedFor);
        if (headerOnly) updateRequest.expectedMetadataRevision = params.expectedRevision;
        else updateRequest.expectedHeaderVersion = headerVersion;
        Object.assign(updateRequest, deriveApprovalArtifactQueryHintsV1(rawHeader));
    }

    const edition = params.body && typeof params.body === 'object' && 'bytes' in params.body
        ? params.body : !bodyChanged ? currentProvenance : undefined;
    const storedProvenance = bodyWrite ? writeArtifactVersionPictureFactV1(provenance, readArtifactBodyEditionFactsV1(edition)) : checkedProvenance;
    const writeAuthority = recoveredArtifact ?? currentArtifact;
    if (storedProvenance) {
        // Recover the private custody before a write; legacy rows initialize it in this same CAS.
        if (storageMode === 'e2ee' && hasArtifactManagerRevisionFactsV1(storedProvenance) && !artifactDataKeys.get(artifactId)?.provenanceDataKey
            && canWriteArtifactRevisionProvenanceV1({ owner: writeAuthority.owner,
                access: writeAuthority.access, canManageGrants: writeAuthority.canManageGrants })) {
            const stored = recoveredArtifact ?? await fetchArtifactApi(credentials, artifactId, { request: params.request,
                readTransport: params.readTransport, signal: params.signal, fresh: true });
            await resolveArtifactProvenanceDataKey({ ...params, artifact: stored });
        }
        const storedHeader = updateRequest.header ?? recoveredArtifact?.header ?? currentArtifact.storageIdentity?.header;
        privateMetadata = await prepareArtifactProvenanceWrite({ ...params, mode: storageMode,
            existingArtifact: writeAuthority, refiled: params.filing !== undefined, storedHeader, bodyVersion: bodyWrite ? bodyVersion! + 1 : bodyVersion!, provenance: storedProvenance });
        Object.assign(updateRequest, privateMetadata.write);
    }
    if (bodyWrite) {
        updateRequest.body = storageMode === 'plain'
            ? encodePlainArtifactStoredContent(envelope)
            : await artifactEncryption!.encryptBody(envelope);
        updateRequest.expectedHeaderVersion = headerVersion;
        updateRequest.expectedBodyVersion = bodyVersion;
        if (body !== null && typeof body === 'object') {
            updateRequest.blob = { blobId: body.blobId,
                ...(params.body !== null && typeof params.body === 'object' && 'bytes' in params.body
                    ? { content: await sealArtifactBinaryContent(params.body.bytes, storageMode, artifactEncryption) } : {}),
            };
        } else if (currentArtifact.body !== null && typeof currentArtifact.body === 'object') {
            updateRequest.blob = null;
        }
    }

    if (params.reviewMetadata !== undefined) updateRequest.reviewMetadata = params.reviewMetadata;

    // Skip if no changes
    if (Object.keys(updateRequest).length === 0) {
        return;
    }

    // Send update to server
    if (updateRequest.header && updateRequest.body) {
        const approval = approvalArtifactBodyMatchesHeaderV1(rawHeader, typeof body === 'string' ? body : null);
        const publication = readApprovalTranscriptVisualPublicationV1({ artifactId, approval });
        if (publication) updateRequest.transcriptVisualPublication = publication;
    }
    const kind = tryDeriveArtifactStoredKindV1(retainedHeader);
    if (kind !== undefined) updateRequest.kind = kind;
    if (params.memoryDecisionSource) updateRequest.memoryDecisionSource = params.memoryDecisionSource;
    throwIfAborted(params.signal);
    const response = params.submitUpdate ? await params.submitUpdate(updateRequest)
        : await updateArtifactApi(credentials, artifactId, updateRequest, { request: params.request, readTransport: params.readTransport,
            signal: params.signal, serverId: params.serverId, authorityCeiling: params.authorityCeiling,
            approvalProfileRulesChange: params.approvalProfileRulesChange, retry: params.retry });

    if (!response.success) {
        // Handle version mismatch
        if (response.error === 'version-mismatch') {
            throw artifactUpdateVersionMismatch(response.writeCommitted === false);
        }
        throw new Error('Failed to update artifact');
    }
    if (privateMetadata) await acknowledgeArtifactProvenanceWrite({ ...params,
        storedHeader: updateRequest.header ?? recoveredArtifact?.header ?? currentArtifact.storageIdentity?.header ?? '' }, privateMetadata);

    // A write acknowledgement carries content revisions. The last published
    // grant projection can change while the write is in flight.
    const published = getArtifact(artifactId);
    const grantProjection = published?.access === undefined ? currentArtifact : published;
    const storageIdentity = recoveredArtifact ? artifactStorageIdentity(recoveredArtifact) : currentArtifact.storageIdentity;
    const updatedArtifact: DecryptedArtifact = {
        ...currentArtifact,
        access: grantProjection.access,
        owner: grantProjection.owner,
        ownerAccountId: grantProjection.ownerAccountId,
        canManageGrants: grantProjection.canManageGrants,
        canDelete: grantProjection.canDelete,
        ownerDisplayName: grantProjection.ownerDisplayName,
        sharedTeamIds: grantProjection.sharedTeamIds,
        publicAudience: grantProjection.publicAudience,
        sharedWithOthers: (published ?? currentArtifact).sharedWithOthers,
        hasOpenDesignPreviewLink: grantProjection.hasOpenDesignPreviewLink,
        hasOpenLinkedPublication: grantProjection.hasOpenLinkedPublication,
        ...deriveArtifactKindV1(retainedHeader),
        header: normalizedHeader,
        rawHeader: retainedHeader,
        title: normalizedHeader.title,
        sessions: normalizedHeader.sessions,
        draft: normalizedHeader.draft,
        body,
        provenance: updateRequest.body !== undefined || updateRequest.provenance !== undefined
            ? privateMetadata?.opened : currentArtifact.provenance,
        headerVersion: response.headerVersion !== undefined ? response.headerVersion : headerVersion,
        bodyVersion: response.bodyVersion !== undefined ? response.bodyVersion : bodyVersion,
        updatedAt: Date.now(),
        isDecrypted: true,
        availability: { kind: 'available' },
        storageMode,
        ...(storageIdentity && { storageIdentity: { ...storageIdentity, header: updateRequest.header ?? storageIdentity.header } }),
    };

    updateArtifact(updatedArtifact, response);
}

export async function decryptSocketNewArtifactUpdate(params: {
    artifactId: string;
    dataEncryptionKey: string;
    provenance?: string | null;
    provenanceDataEncryptionKey?: string | null;
    header: string;
    headerVersion: number;
    body?: string | null;
    bodyVersion?: number;
    seq: number;
    createdAt: number;
    updatedAt: number;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
}): Promise<DecryptedArtifact | null> {
    const {
        artifactId,
        dataEncryptionKey,
        header,
        headerVersion,
        body,
        bodyVersion,
        seq,
        createdAt,
        updatedAt,
        encryption,
        artifactDataKeys,
    } = params;

    if (isPlainArtifactDataKeyMarker(dataEncryptionKey)) {
        try {
            return normalizePlainArtifactRow({
                ...params, id: artifactId, body: bodyVersion === undefined ? undefined : body ?? undefined,
            });
        } catch {
            return createLockedArtifactView({
                artifact: {
                    id: artifactId,
                    dataEncryptionKey,
                    header,
                    headerVersion,
                    body: body ?? undefined,
                    bodyVersion,
                    seq,
                    createdAt,
                    updatedAt,
                },
                reason: 'invalid_stored_content',
                storageMode: 'plain',
            });
        }
    }

    const artifact: ArtifactContentProjection = {
        id: artifactId,
        dataEncryptionKey,
        header,
        headerVersion,
        body: body ?? undefined,
        bodyVersion,
        seq,
        createdAt,
        updatedAt,
    };
    if (!encryption) {
        return createLockedArtifactView({
            artifact,
            reason: 'encryption_material_unavailable',
        });
    }

    // A failed worker dispatch is repaired by the socket handler's normal
    // artifact invalidation, rather than becoming a permanent locked fact.
    const decryptedKey = await resolveArtifactDataKey({ artifact: { id: artifactId, dataEncryptionKey }, encryption, artifactDataKeys });
    const provenanceArtifact = { id: artifactId, bodyVersion, provenance: params.provenance,
        provenanceDataEncryptionKey: params.provenanceDataEncryptionKey };
    const resolvedProvenanceDataKey = decryptedKey
        ? await resolveArtifactProvenanceDataKey({ ...params, artifact: provenanceArtifact }) : null;
    try {
        if (!decryptedKey) {
            return createLockedArtifactView({
                artifact,
                reason: 'decryption_failed',
            });
        }

        // Create artifact encryption instance
        const artifactEncryption = new ArtifactEncryption(decryptedKey);

        // Decrypt header
        const rawHeader = (await openSealedArtifactHeader(artifactEncryption, artifactId, header))?.header ?? null;
        const decryptedHeader = rawHeader ? projectArtifactHeaderForDisplay(rawHeader) : null;
        if (!decryptedHeader) {
            return createLockedArtifactView({
                artifact,
                reason: 'decryption_failed',
            });
        }

        // Decrypt body if provided
        let decryptedBody: ArtifactBodyV1 | null | undefined = undefined;
        if (body && bodyVersion !== undefined) {
            const decrypted = await artifactEncryption.decryptBody(body);
            if (!decrypted) {
                return createLockedArtifactView({
                    artifact,
                    reason: 'decryption_failed',
                });
            }
            decryptedBody = decrypted.body;
            requireArtifactBodyKind(rawHeader!, decryptedBody);
        }
        if (!await encryption.confirmsWorkflowQuestion({ artifactId, header: rawHeader!, body: decryptedBody, dataKey: decryptedKey })) {
            return createLockedArtifactView({ artifact, reason: 'question_not_confirmed' });
        }

        return {
            id: artifactId,
            header: decryptedHeader,
            title: decryptedHeader.title || null,
            rawHeader,
            sessions: decryptedHeader.sessions,
            draft: decryptedHeader.draft,
            body: decryptedBody,
            ...await openArtifactProvenance({ ...params, mode: 'e2ee', artifact: provenanceArtifact, resolvedProvenanceDataKey, contentDataKey: decryptedKey }),
            headerVersion,
            bodyVersion,
            seq,
            createdAt,
            updatedAt,
            isDecrypted: true,
            storageMode: 'e2ee',
            storageIdentity: artifactStorageIdentity(params),
        };
    } catch (error) {
        log.log(`Failed to decrypt new artifact ${artifactId}: ${error}`);
        return createLockedArtifactView({
            artifact,
            reason: 'decryption_failed',
        });
    }
}

export async function applySocketArtifactUpdate(params: {
    existingArtifact: DecryptedArtifact;
    encryption?: Encryption | null;
    createdAt: number;
    dataEncryptionKey: Uint8Array | null;
    provenanceDataKey?: Uint8Array | null;
    provenance?: string | null;
    header?: { version: number; value: string } | null;
    body?: { version: number; value: string } | null;
}): Promise<DecryptedArtifact> {
    const { existingArtifact, createdAt, dataEncryptionKey, header, body } = params;

    const artifactEncryption = existingArtifact.storageMode === 'plain'
        ? null
        : new ArtifactEncryption(dataEncryptionKey ?? (() => {
            throw new Error('Artifact encryption key is unavailable');
        })());

    const existingHeaderVersion = existingArtifact.headerVersion ?? 0;
    const existingBodyVersion = existingArtifact.bodyVersion ?? 0;

    const shouldApplyHeader = !!header && header.version > existingHeaderVersion;
    const shouldApplyBody = !!body && body.version > existingBodyVersion;

    if (!shouldApplyHeader && !shouldApplyBody) {
        return existingArtifact;
    }

    if (existingArtifact.storageMode === 'plain') {
        try {
            if (shouldApplyHeader && header) decodePlainArtifactHeader(header.value);
            if (shouldApplyBody && body) decodePlainArtifactBody(body.value);
        } catch {
            return {
                id: existingArtifact.id,
                header: null,
                title: null,
                body: undefined,
                headerVersion: shouldApplyHeader && header
                    ? header.version
                    : existingArtifact.headerVersion,
                bodyVersion: shouldApplyBody && body
                    ? body.version
                    : existingArtifact.bodyVersion,
                seq: existingArtifact.seq,
                createdAt: existingArtifact.createdAt,
                updatedAt: createdAt,
                isDecrypted: false,
                storageMode: 'plain',
                availability: {
                    kind: 'locked',
                    reason: 'invalid_stored_content',
                },
            };
        }
    }

    // Update artifact with new data
    const updatedArtifact: DecryptedArtifact = {
        ...existingArtifact,
        updatedAt: createdAt,
    };
    const lockedUpdate = (reason: ArtifactLockedReason): DecryptedArtifact => ({
        ...updatedArtifact, isDecrypted: false, storageMode: existingArtifact.storageMode ?? 'e2ee',
        header: null, rawHeader: null, title: null, sessions: undefined, draft: undefined, body: undefined, provenance: undefined, detailsOpened: undefined,
        availability: { kind: 'locked', reason },
    });

    // Decrypt and update header if provided
    if (shouldApplyHeader && header) {
        const rawHeader = existingArtifact.storageMode === 'plain'
            ? decodePlainArtifactHeaderRaw(header.value)
            : (await openSealedArtifactHeader(artifactEncryption!, existingArtifact.id, header.value))?.header ?? null;
        const decryptedHeader = rawHeader ? projectArtifactHeaderForDisplay(rawHeader) : null;
        if (!decryptedHeader) return lockedUpdate('decryption_failed');
        updatedArtifact.header = decryptedHeader;
        updatedArtifact.rawHeader = rawHeader;
        updatedArtifact.title = decryptedHeader?.title || null;
        updatedArtifact.sessions = decryptedHeader?.sessions;
        updatedArtifact.draft = decryptedHeader?.draft;
        updatedArtifact.headerVersion = header.version;
        if (updatedArtifact.storageIdentity) updatedArtifact.storageIdentity = { ...updatedArtifact.storageIdentity, header: header.value };
    }

    // Decrypt and update body if provided
    if (shouldApplyBody && body) {
        const decryptedBody = existingArtifact.storageMode === 'plain'
            ? decodePlainArtifactBody(body.value)
            : await artifactEncryption!.decryptBody(body.value);
        if (!decryptedBody) return lockedUpdate('decryption_failed');
        updatedArtifact.body = decryptedBody.body;
        updatedArtifact.provenance = undefined;
        updatedArtifact.detailsOpened = undefined;
        if (params.provenance != null) {
            try {
                updatedArtifact.provenance = await openArtifactPrivateRevisionMetadata({ mode: existingArtifact.storageMode ?? 'e2ee',
                    artifactId: existingArtifact.id, bodyVersion: body.version, provenance: params.provenance, dataKey: params.provenanceDataKey, contentDataKey: dataEncryptionKey });
            } catch { return lockedUpdate('decryption_failed'); }
        }
        updatedArtifact.bodyVersion = body.version;
    } else if (shouldApplyHeader && params.provenance === null) {
        updatedArtifact.provenance = undefined;
        updatedArtifact.detailsOpened = undefined;
    } else if (shouldApplyHeader && params.provenance != null && existingArtifact.bodyVersion !== undefined) {
        // A header save can add what was checked on the current version. Details of a version this device hasn't got yet stay out.
        const details = await openArtifactPrivateRevisionMetadata({ mode: existingArtifact.storageMode ?? 'e2ee',
            artifactId: existingArtifact.id, bodyVersion: existingArtifact.bodyVersion, provenance: params.provenance, dataKey: params.provenanceDataKey, contentDataKey: dataEncryptionKey,
        });
        if (details) updatedArtifact.provenance = details;
        updatedArtifact.detailsOpened = undefined;
    }

    try {
        requireArtifactBodyKind(updatedArtifact.rawHeader ?? {}, updatedArtifact.body ?? null);
    } catch {
        return lockedUpdate('invalid_stored_content');
    }
    const { rawHeader } = updatedArtifact;
    if (dataEncryptionKey && rawHeader?.workflowQuestion !== undefined && !await params.encryption?.confirmsWorkflowQuestion({
        artifactId: existingArtifact.id, header: rawHeader, body: updatedArtifact.body, dataKey: dataEncryptionKey })) {
        return lockedUpdate('question_not_confirmed');
    }

    return updatedArtifact;
}

export async function handleNewArtifactSocketUpdate(params: {
    artifactId: string;
    dataEncryptionKey: string;
    provenance?: string | null;
    provenanceDataEncryptionKey?: string | null;
    header: string;
    headerVersion: number;
    body?: string | null;
    bodyVersion?: number;
    seq: number;
    createdAt: number;
    updatedAt: number;
    encryption: Encryption | null;
    artifactDataKeys: ArtifactDataKeyCache;
    addArtifact: (artifact: DecryptedArtifact) => void;
    invalidateArtifactsSync: (artifactIds: readonly string[]) => void;
    log: { log: (message: string) => void };
}): Promise<void> {
    const {
        artifactId,
        dataEncryptionKey,
        header,
        headerVersion,
        body,
        bodyVersion,
        seq,
        createdAt,
        updatedAt,
        encryption,
        artifactDataKeys,
        addArtifact,
        log,
    } = params;

    try {
        const decrypted = await decryptSocketNewArtifactUpdate({
            provenance: params.provenance, provenanceDataEncryptionKey: params.provenanceDataEncryptionKey,
            artifactId,
            dataEncryptionKey,
            header,
            headerVersion,
            body,
            bodyVersion,
            seq,
            createdAt,
            updatedAt,
            encryption,
            artifactDataKeys,
        });
        if (!decrypted) {
            return;
        }

        addArtifact(decrypted);
        log.log(`📦 Added new artifact ${artifactId} to storage`);
    } catch (error) {
        log.log(`Failed to process new artifact ${artifactId}: ${error}`);
        params.invalidateArtifactsSync([artifactId]);
    }
}

export async function handleUpdateArtifactSocketUpdate(params: {
    artifactId: string;
    createdAt: number;
    provenance?: string | null;
    provenanceDataEncryptionKey?: string | null;
    encryption?: Encryption | null;
    header?: { version: number; value: string } | null;
    body?: { version: number; value: string } | null;
    artifactDataKeys: ArtifactDataKeyCache;
    getExistingArtifact: (artifactId: string) => DecryptedArtifact | undefined;
    updateArtifact: (artifact: DecryptedArtifact) => void;
    invalidateArtifactsSync: (artifactIds: readonly string[]) => void;
    log: { log: (message: string) => void };
}): Promise<void> {
    const {
        artifactId,
        createdAt,
        header,
        body,
        artifactDataKeys,
        getExistingArtifact,
        updateArtifact,
        invalidateArtifactsSync,
        log,
    } = params;

    const existingArtifact = getExistingArtifact(artifactId);
    if (!existingArtifact) {
        // Expected while the list has not caught up (a new Artifact's first update): the resync below repairs it,
        // so it is a diagnostic, not an error (a dev error overlay showed the raw id to the person).
        log.log(`Artifact ${artifactId} not in storage yet; resyncing`);
        invalidateArtifactsSync([artifactId]);
        return;
    }

    try {
        // Get the data encryption key from memory
        const dataEncryptionKey = existingArtifact.storageMode === 'plain'
            ? null
            : artifactDataKeys.get(artifactId)?.dataKey ?? null;
        if (existingArtifact.storageMode !== 'plain' && !dataEncryptionKey) {
            log.log(`Encryption key not found for artifact ${artifactId}, refreshing its current row`);
            invalidateArtifactsSync([artifactId]);
            return;
        }

        const updatedArtifact = await applySocketArtifactUpdate({
            provenance: params.provenance,
            provenanceDataKey: params.provenance == null ? null : await resolveArtifactProvenanceDataKey({
                artifact: { id: artifactId, provenanceDataEncryptionKey: params.provenanceDataEncryptionKey
                    ?? artifactDataKeys.get(artifactId)?.provenanceEnvelope },
                encryption: params.encryption ?? null, artifactDataKeys }),
            existingArtifact,
            encryption: params.encryption,
            createdAt,
            dataEncryptionKey,
            header,
            body,
        });

        // Content events can finish opening after a newer audience projection has arrived.
        const sharedWithOthers = getExistingArtifact(artifactId)?.sharedWithOthers;
        updateArtifact(updatedArtifact.sharedWithOthers === sharedWithOthers
            ? updatedArtifact : { ...updatedArtifact, sharedWithOthers });
        log.log(`📦 Updated artifact ${artifactId} in storage`);
    } catch (error) {
        log.log(`Failed to process artifact update ${artifactId}: ${error}`);
        invalidateArtifactsSync([artifactId]);
    }
}

export function handleDeleteArtifactSocketUpdate(params: {
    artifactId: string;
    deleteArtifact: import('@/sync/store/domains/artifacts').ArtifactsDomain['deleteArtifact'];
    artifactDataKeys: ArtifactDataKeyCache;
}): void {
    const { artifactId, deleteArtifact, artifactDataKeys } = params;

    // Remove from storage
    deleteArtifact(artifactId);

    // Remove encryption key from memory
    artifactDataKeys.delete(artifactId);
}
