import * as migrationLogging from "@/utils/logging/log";
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createHash, randomUUID } from "node:crypto";
import Fastify from "fastify";
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from "vitest";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { enableSchemaValidation } from "@/app/api/utils/enableSchemaValidation";
import {
    signAccountContentKeyBindingV1,
    attachAccountEncryptionMigrateProofSignatureV1,
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    createPlainSessionOwnerMetadataEnvelopeV1,
    createAccountEncryptionMigrateProofSigningInputV1,
    createAccountEncryptionMigrateRequestBindingDigestV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    encodeSessionOwnerMetadataEnvelopeV1,
    sealSessionOwnerMetadataEnvelopeV1,
    sealAccountScopedBlobCiphertext,
    buildProjectLastOpenedMemoryKeyV1,
    type AccountEncryptionMigrateRequest,
    type AccountEncryptionMigrateUnsignedRequest,
    type SessionOwnerMetadataEnvelopeV1,
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainMachineStoredContent,
    encodePlainArtifactStoredContent,
    openSessionDataKeyBundleV0,
    sealSessionDataKeyBundleV0,
    StoredContentPublicShareCreateResponseV1Schema,
} from "@happier-dev/protocol";
import { createFirstAccountPqEnrollmentFromRecoverySecretV1, enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { signInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createKeyChallengeProofSigningInputV3 } from '@happier-dev/protocol/auth/keyChallenge';
import { projectVerifiedOtherResourceRecipientV1, sealAccountRecipientDataKey, sealResourceRecipientKeyEnvelopesV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { issueKeyChallengeV2 } from '@/app/auth/keyChallengeV2';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { buildProjectAccountRowPhysicalKeyV1, type ProjectAccountRowPayloadV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { computeWorkspaceSyncPolicyDigest } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { buildWorkspaceExecutionConfigRowIdV1, buildWorkspaceExecutionConfigPhysicalKeyV1, type WorkspaceExecutionConfigContentV1 } from '@happier-dev/protocol/workspaces/workspaceExecutionConfigRowV1';
import { openProfileRecordContentV1, sealProfileRecordContentV1, type ProfileRecordV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import { openProfileTransferContentV1, sealProfileTransferContentV1, type ProfileTransferControlV1 } from '@happier-dev/protocol/profiles/profileTransferV1';
import { PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
    ProviderConnectionsCatalogV1Schema, openProviderConnectionsContentV1, sealProviderConnectionsContentV1,
    type ProviderConnectionsMigrationContentV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentSchemaV1';
import { computeBrokerEntryDigestV1 } from '@happier-dev/protocol/broker/brokerEntryV1';
import { NotificationChannelCatalogRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { buildProfilePhysicalKey, PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, PROFILE_TRANSFER_ACCOUNT_KV_KEY } from '@/app/kv/accountScopedKv';

import { enableErrorHandlers } from "@/app/api/utils/enableErrorHandlers";
import {
    captureAccountStoredContentCompatibilityForHttpRequest,
} from "@/app/clientCompatibility/accountStoredContentCompatibility";
import {
    deriveAccountEncryptionMigrationKeyFingerprints,
} from "@/app/encryption/accountEncryptionTransition";
import { db } from "@/storage/db";
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { mutateConnectedServiceCredential } from '@/app/api/routes/connect/credentials/mutation';
import { mutateQualifiedConnectedServiceCredential } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { resolveOAuthRuntimeById } from "@/app/auth/providers/identityProviderCatalog";
import { inTx } from "@/storage/inTx";
import {
    createSessionMessage,
    updateSessionMetadataEnvelopeTupleInTx,
} from "@/app/session/sessionWriteService";
import { eventRouter } from "@/app/events/eventRouter";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { openArtifactStoredContentBytes, storePlainArtifactDbBytes } from "@/app/artifacts/artifactStoredContent";
import { prepareArtifactBlobWrite, completeArtifactBlobCandidateCustodyInTx, openArtifactBlobBytes } from '@/app/artifacts/artifactBlobService';
import { stageArtifactBlobAccountEncryptionConversion } from '@/app/artifacts/artifactEncryptionConversionBlobService';
import { registerSessionCreateOrLoadRoute } from '@/app/api/routes/session/registerSessionCreateOrLoadRoute';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { registerSessionPatchRoute } from '@/app/api/routes/session/registerSessionPatchRoute';
import { prepareSessionMetadataTuplePatchV1, type SessionMetadataOwnerTupleMutationSnapshotV1 } from '@happier-dev/cli-common/sessionMetadata';
import { AgentStateSchema, listPendingRequests, type AgentState } from '@happier-dev/session-core';
import { V2SessionByIdResponseSchema } from '@happier-dev/protocol/sessions/control/contract';
import { registerSessionReadBatchRoute } from '@/app/api/routes/session/registerSessionReadBatchRoute';
import { registerAccountEncryptionMigrateRoutes } from "./registerAccountEncryptionMigrateRoutes";
import { buildSessionFollowRulePhysicalKeyV1, SessionFollowRuleDefinitionV1Schema, SessionFollowRuleStoredRowV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { sealSessionFollowRuleContentV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleContentCodecV1';
import { SESSION_FOLLOW_ZERO_FRONTIER_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowFrontierV1';
import { setAccountFollowRule } from '@/app/session/follow/accountFollowRuleService';
import { DiscussionAccountEncryptionInventoryV1Schema } from '@happier-dev/protocol/discussions/accountEncryptionMigration';
import { AccountEncryptionMigrateSuccessResponseSchema, createAccountEncryptionMigrationContinuationV1, type AccountEncryptionMigrateAutomationsDirectiveInput } from '@happier-dev/protocol/account/encryptionMigrate';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { getDiscussion, readDiscussionMessages } from '@/app/discussions/queries';
import { setSessionMessageReaction } from '@/app/session/messages/setSessionMessageReaction';
import { publishSessionRecipientReadinessWake } from '@/app/session/encryption/sessionDataKeyEnvelopeService';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createDiscussion } from '@/app/discussions/mutations';
import { prepareDocDiscussionMutationV1 } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { uploadDesignCoverFixture } from '@/testkit/designCoverHttp';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { ArtifactAccountEncryptionMigrationInventoryV1Schema } from '@happier-dev/protocol/artifacts/artifactAccountEncryptionMigrationV1';
import { openPrivateBinaryContent, preparePrivateBinaryContent } from '@/storage/privateFiles/privateBinaryContent';
import { BinaryBlobAccountEncryptionStageV1Schema } from '@happier-dev/protocol/storage/binaryBlobV1';
import { WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH, WORKFLOW_RUN_FILM_CONTENT_TYPE_V1,
    bindWorkflowRunFileHttpPathV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { encodeBinaryUploadMetadataV1 } from '@happier-dev/transfers';
import { workflowRunFileContentPath } from '@/app/workflows/workflowRunFileService';
import { openAesGcmPayloadWebCrypto, sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { frameSessionDataKeyBundle } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import * as privateFiles from '@/storage/blob/files';
import { publicShareRoutes } from '@/app/api/routes/share/publicShareRoutes';
import { encodeArtifactKindV1, tryDeriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { commitDiscussionRecipientKeyEnvelopes, readDiscussionRecipientCensus } from '@/app/discussions/accessService';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealSessionOwnerDisplayEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionDisplayEnvelopesV1';

import { openWorkflowInvocationFilmStoredEnvelopeV1, sealWorkflowInvocationFilmStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import type { WorkflowInvocationFilmV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { AccountEncryptionMigrateAutomationsInventoryResponseSchema } from '@happier-dev/protocol/account/encryptionMigrate';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { convertWorkflowRunAccountEncryptionV1 } from '@happier-dev/protocol/workflows/workflowRunAccountEncryptionV1';
import type { AutomationAccountCurrentnessWitnessV1, AvailableAutomationAccountEncryptionV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { resolveWorkflowRunDataKeyV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import {
    openWorkflowProgressSnapshotV1, parseWorkflowStoredContentEnvelopeV1, prepareWorkflowDestinationPublicationV1,
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { getWorkflowRun } from '@/app/workflows/workflowRunService';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { AutomationObservationOnlyDefinitionV1Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { HostedDataViewDeliveryBindingV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { publishHostedDataView } from '@/app/dataViews/hostedDataViewPublication';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { hostedAlertObservationEvent, hostedAlertReadingEvent } from '@/app/dataViews/hostedDataViewAlertRunEvents';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { WorkflowRunReadingsResultV1Schema } from '@happier-dev/protocol/workflows/workflowRunReadingsV1';

const SESSION_OWNER_MATERIAL = {
    type: "legacy",
    secret: new Uint8Array(32).fill(41),
} as const;

const EMPTY_AMENDMENT9_DIRECTIVES = {
    reviewComments: { action: "assert_empty" as const },
    sessionOrganization: { action: "assert_empty" as const },
    pets: { action: "assert_empty" as const },
};

function encryptedAuthoringMemoryContent() {
    return { t: "encrypted" as const, c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        kind: "authoring_memory",
        material: SESSION_OWNER_MATERIAL,
        payload: { key: "lastUsedProfile", value: "profile-a" },
        randomBytes: (length) => new Uint8Array(length).fill(29),
    }) };
}

function createSignedContentKeyBinding(
    signingSecretKey: Uint8Array,
): Readonly<{
    contentPublicKey: string;
    contentPublicKeySig: string;
}> {
    const contentKey = tweetnacl.box.keyPair();
    const signature = signAccountContentKeyBindingV1({
        accountSigningSecretKey: signingSecretKey,
        contentPublicKey: contentKey.publicKey,
    });
    return {
        contentPublicKey: privacyKit.encodeBase64(
            new Uint8Array(contentKey.publicKey),
        ),
        contentPublicKeySig: privacyKit.encodeBase64(
            new Uint8Array(signature),
        ),
    };
}

function signPlainToE2eeRequest(params: Readonly<{
    accountId: string;
    request: AccountEncryptionMigrateUnsignedRequest;
    signingSecretKey: Uint8Array;
}>): AccountEncryptionMigrateRequest {
    const signingInput =
        createAccountEncryptionMigrateProofSigningInputV1({
            request: params.request,
            accountId: params.accountId,
            sourceMode: "plain",
        });
    return attachAccountEncryptionMigrateProofSignatureV1({
        request: params.request,
        signature: privacyKit.encodeBase64(
            new Uint8Array(
                tweetnacl.sign.detached(
                    signingInput,
                    params.signingSecretKey,
                ),
            ),
        ),
    });
}

function createEncryptedOwnerEnvelope(
    marker: number,
): SessionOwnerMetadataEnvelopeV1 {
    return sealSessionOwnerMetadataEnvelopeV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material: SESSION_OWNER_MATERIAL,
        ownerMetadata: { v: 1 },
        randomBytes: (length) =>
            new Uint8Array(length).fill(marker),
    });
}

function createTestApp() {
    const app = Fastify({
        logger: false,
        bodyLimit: 1024 * 1024 * 100,
    });
    // The production request and response admission (api.ts). The library
    // serializer encodes responses, which one-way content transforms refuse.
    enableSchemaValidation(app);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;
    typed.decorate("authenticate", async (request: any, reply: any) => {
        const userId = request.headers["x-test-user-id"];
        if (typeof userId !== "string" || userId.length === 0) {
            return reply.code(401).send({ error: "Unauthorized" });
        }
        request.userId = userId;
        // Authentication is the genuine boundary replaced by this route
        // harness; these migration cases exercise an admitted Account owner.
        request.authAuthority = "present_user";
        request.authTokenKind = "account";
        request.authTokenLegacy = false;
        request.authMachineId = null;
        captureAccountStoredContentCompatibilityForHttpRequest(request);
    });
    enableErrorHandlers(typed);
    registerAccountEncryptionMigrateRoutes(typed);
    return typed;
}

function currentCompatibilityHeaders() {
    return buildAccountStoredContentCompatibilityHttpHeadersV1(
        CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    );
}

function deferred(): Readonly<{
    promise: Promise<void>;
    resolve: () => void;
}> {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

async function readSessionMigrationState(accountId: string) {
    const [account, sessions, changes, snapshots] = await Promise.all([
        db.account.findUniqueOrThrow({
            where: { id: accountId },
            select: {
                seq: true,
                encryptionMode: true,
                encryptionModeUpdatedAt: true,
                updatedAt: true,
                publicKey: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
                settings: true,
                settingsVersion: true,
            },
        }),
        db.session.findMany({
            where: { accountId },
            orderBy: { tag: "asc" },
            select: {
                id: true,
                tag: true,
                metadata: true,
                metadataVersion: true,
                metadataLayoutVersion: true,
                ownerMetadata: true,
                agentState: true,
                agentStateVersion: true,
                archivedAt: true,
                seq: true,
            },
        }),
        db.accountChange.findMany({
            where: { accountId },
            orderBy: { cursor: "asc" },
            select: {
                cursor: true,
                kind: true,
                entityId: true,
                hint: true,
                changedAt: true,
            },
        }),
        db.accountSettingsSnapshot.findMany({
            where: { accountId },
            orderBy: { version: "asc" },
            select: {
                version: true,
                settingsDbValue: true,
                encryptionMode: true,
                contentKind: true,
            },
        }),
    ]);
    return { account, sessions, changes, snapshots };
}

async function expectLoggedInventoryRefusal(inject: () => PromiseLike<{ statusCode: number; body: string; json(): unknown }>, check: string) {
    const diagnostic = vi.spyOn(migrationLogging, 'log');
    try {
        const refused = await inject();
        expect(refused.statusCode, refused.body).toBe(400);
        expect(refused.json()).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
        expect(diagnostic).toHaveBeenCalledWith({
            module: 'account-encryption', level: 'error', route: 'POST /v1/account/encryption/migrate', check,
        }, 'Account encryption change refused');
    } finally {
        diagnostic.mockRestore();
    }
}

async function createE2eeSessionInventoryFixture() {
    const account = await db.account.create({
        data: {
            ...createSignedAccountContentBinding(),
            encryptionMode: "e2ee",
            settings: "ciphertext",
            settingsVersion: 0,
        },
        select: {
            id: true,
            seq: true,
            publicKey: true,
            contentPublicKey: true,
        },
    });
    const sourceOwnerMetadata = createEncryptedOwnerEnvelope(23);
    const targetOwnerMetadata =
        createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 });
    const sessions = await Promise.all([
        db.session.create({
            data: {
                accountId: account.id,
                tag: "active-layout-1",
                metadata: "active-source-metadata",
                metadataVersion: 3,
                metadataLayoutVersion: 1,
                ownerMetadata:
                    encodeSessionOwnerMetadataEnvelopeV1(
                        sourceOwnerMetadata,
                    ),
                agentState: "active-source-agent",
                agentStateVersion: 4,
                archivedAt: null,
            },
        }),
        db.session.create({
            data: {
                accountId: account.id,
                tag: "archived-layout-1",
                metadata: "archived-source-metadata",
                metadataVersion: 5,
                metadataLayoutVersion: 1,
                ownerMetadata:
                    encodeSessionOwnerMetadataEnvelopeV1(
                        sourceOwnerMetadata,
                    ),
                agentState: "archived-source-agent",
                agentStateVersion: 6,
                archivedAt: new Date(1_700_000_000_000),
            },
        }),
    ]);
    const fingerprints =
        deriveAccountEncryptionMigrationKeyFingerprints(account);
    const request = {
        toMode: "plain" as const,
        expectedAccountVersion: account.seq,
        expectedSigningKeyFingerprint:
            fingerprints.signingKeyFingerprint,
        expectedContentKeyFingerprint:
            fingerprints.contentKeyFingerprint,
        expectedSettingsVersion: 0,
        settingsContent: {
            t: "plain" as const,
            v: { schemaVersion: 2 },
        },
        connectedServices: { action: "assert_empty" as const },
        automations: { action: "assert_empty" as const },
        machines: { action: "assert_empty" as const },
        todos: { action: "assert_empty" as const },
        artifacts: { action: "assert_empty" as const },
        sessions: {
            action: "migrate" as const,
            items: sessions.map((session) => ({
                sessionId: session.id,
                expectedMetadataLayoutVersion: 1 as const,
                expectedOwnerMetadata: sourceOwnerMetadata,
                ownerMetadata: targetOwnerMetadata,
            })),
        },
        ...EMPTY_AMENDMENT9_DIRECTIVES,
    };
    return {
        account,
        sessions,
        sourceOwnerMetadata,
        targetOwnerMetadata,
        request,
    };
}

function sqliteString(value: string): string {
    return `'${value.split("'").join("''")}'`;
}

async function installSessionBeforeAccountModeTrigger(params: Readonly<{
    accountId: string;
    targetOwnerMetadata: SessionOwnerMetadataEnvelopeV1;
}>): Promise<() => Promise<void>> {
    const triggerName =
        `account_session_before_mode_${randomUUID().split("-").join("")}`;
    const targetOwnerMetadata = sqliteString(
        encodeSessionOwnerMetadataEnvelopeV1(
            params.targetOwnerMetadata,
        ),
    );
    await db.$executeRawUnsafe(`
        CREATE TRIGGER "${triggerName}"
        BEFORE UPDATE OF "encryptionMode" ON "Account"
        FOR EACH ROW
        WHEN OLD."id" = ${sqliteString(params.accountId)}
            AND OLD."encryptionMode" = 'e2ee'
            AND NEW."encryptionMode" = 'plain'
            AND (
                SELECT COUNT(*)
                FROM "Session"
                WHERE "accountId" = ${sqliteString(params.accountId)}
                    AND "metadataLayoutVersion" = 1
                    AND "ownerMetadata" = ${targetOwnerMetadata}
            ) = 2
        BEGIN
            SELECT RAISE(
                ABORT,
                'intentional final Account mode failure'
            );
        END
    `);
    return async () => {
        await db.$executeRawUnsafe(
            `DROP TRIGGER IF EXISTS "${triggerName}"`,
        );
    };
}

describe("account encryption migration .7 SQLite matrix", () => {
    let harness: LightSqliteHarness;
    let discussionRecipientReadinessQueries = 0;
    let transitionDiscussionInventoryQueries = 0;
    let ioTo: ReturnType<typeof vi.fn>;
    let socketEmit: ReturnType<typeof vi.fn>;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-encryption-migrate-v7-",
            onSqliteStatementAttempt: (sql) => {
                const discussionInventory = /^SELECT [^,]*\.id FROM (?:main\.)?Discussion WHERE (?:main\.)?Discussion\.ownerAccountId = \?(?: LIMIT| OFFSET|$)/i;
                if (discussionInventory.test(sql.replace(/["`]/g, ""))) {
                    transitionDiscussionInventoryQueries += 1;
                }
                const columns = /^SELECT (.*?) FROM .*?\bAccount\b.*? WHERE .*?\bid\b[^a-z]*IN\s*\(/is.exec(sql)?.[1]?.split(',');
                if (columns?.length === 5 && columns.some(column => /\bcontentPublicKeySig\b/.test(column))) {
                    discussionRecipientReadinessQueries += 1;
                }
            },
            initEncrypt: true,
            initFiles: true,
            env: { HAPPIER_SQLITE_CONNECTION_LIMIT: "2", HAPPIER_PUBLIC_SERVER_URL: 'https://migration.example.test' },
        });
    }, 120_000);

    beforeEach(() => {
        ioTo = vi.fn();
        socketEmit = vi.fn();
        ioTo.mockReturnValue({ emit: socketEmit });
        // Socket.IO is the genuine process boundary for the real event router.
        eventRouter.setIo(
            { to: ioTo } as unknown as Parameters<
                typeof eventRouter.setIo
            >[0],
        );
    });

    afterEach(async () => {
        eventRouter.clearIo();
        harness.resetEnv();
        await db.accountIdentity.deleteMany().catch(() => {});
        await db.repeatKey.deleteMany().catch(() => {});
        await db.session.deleteMany().catch(() => {});
        await db.account.deleteMany().catch(() => {});
    });

    afterAll(async () => {
        await harness.close();
    });

    // A retained-key Plain Account turns E2EE on only for its current signed PQ
    // recipient, proven with ML-DSA: the app enrolls it first
    // (convertAccountEncryptionMode, prepare_pq_enrollment) and the route has
    // refused classical-only requests since the PQ writer switch was removed.
    type RetainedAccountKeys = { recoverySecret: Uint8Array; randomBytes: (length: number) => Uint8Array;
        signing: ReturnType<typeof deriveEd25519KeyPair>; id?: string; enrollment?: AccountPqEnrollmentV1 };

    function createRetainedAccountKeys(): RetainedAccountKeys {
        // A fresh secret per Account: an identity never collides with an Account an earlier case left behind.
        const recoverySecret = globalThis.crypto.getRandomValues(new Uint8Array(32));
        return { recoverySecret, randomBytes: length => globalThis.crypto.getRandomValues(new Uint8Array(length)),
            signing: deriveEd25519KeyPair(recoverySecret) };
    }

    async function enrollRetainedAccount(row: Readonly<{ id: string }>, keys: RetainedAccountKeys) {
        const homeId = await getOrCreateServerIdentityId();
        const enrollment = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId: row.id, homeId,
            recoverySecret: keys.recoverySecret, randomBytes: keys.randomBytes });
        keys.id = row.id;
        keys.enrollment = enrollment;
        return db.account.update({ where: { id: row.id }, data: {
            pqSigningPublicKey: privacyKit.decodeBase64(enrollment.binding.mlDsa65Pk, 'base64url'),
            xWingContentPublicKey: privacyKit.decodeBase64(enrollment.binding.xWingDraft11Pk, 'base64url'),
            pqEnrollmentIncumbentSignature: privacyKit.decodeBase64(enrollment.incumbentSignature, 'base64url'),
            pqEnrollmentPossessionSignature: privacyKit.decodeBase64(enrollment.possessionSignature, 'base64url'),
            pqEnrollmentPredecessorInstallations: enrollment.binding.predecessorInstallations,
        } });
    }

    async function createRecipient(encryptionMode: 'plain' | 'e2ee', marker: number, settingsVersion = 0) {
        const keys = { ...createRetainedAccountKeys(), randomBytes: (length: number) => new Uint8Array(length).fill(marker + 1) };
        const { recoverySecret, randomBytes, signing } = keys;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const identity = { publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: privacyKit.decodeBase64(binding.contentPublicKey),
            contentPublicKeySig: privacyKit.decodeBase64(binding.contentPublicKeySig) };
        const { id, seq } = await db.account.create({ data: { encryptionMode, settingsVersion, ...identity }, select: { id: true, seq: true } });
        await enrollRetainedAccount({ id }, keys);
        return { id, seq, signing, binding, identity, enrollment: keys.enrollment!, recoverySecret, randomBytes };
    }

    async function signRetainedPlainToE2eeRequest(
        owner: RetainedAccountKeys,
        params: Readonly<{ request: AccountEncryptionMigrateUnsignedRequest }>,
    ): Promise<AccountEncryptionMigrateRequest> {
        if (!owner.id || !owner.enrollment) throw new Error('Enroll the retained Account first');
        return signRecipientConversion({ ...params.request, targetAccountRecipient: owner.enrollment }, { ...owner, id: owner.id });
    }

    async function signRecipientConversion(
        request: AccountEncryptionMigrateUnsignedRequest,
        owner: Readonly<{ id: string; signing: RetainedAccountKeys['signing']; recoverySecret: Uint8Array; randomBytes: (length: number) => Uint8Array }>,
    ): Promise<AccountEncryptionMigrateRequest> {
        const continuation = createAccountEncryptionMigrationContinuationV1(createAccountEncryptionMigrateRequestBindingDigestV1({
            request, accountId: owner.id, sourceMode: 'plain',
        }));
        const challenge = await issueKeyChallengeV2({ purpose: 'account', expectedAccountId: owner.id, continuation, env: process.env });
        if (!challenge || !request.keyProof) throw new Error('Missing retained Account challenge or content binding');
        const input = createKeyChallengeProofSigningInputV3({
            proofSuite: 'ml-dsa-65', purpose: continuation.kind, credentialKind: 'account', locator: owner.signing.publicKey,
            challenge: { ...challenge, expectedAccountId: owner.id }, continuation: continuation.digest,
        });
        return { ...request, keyProof: { ...request.keyProof, proofSuite: 'ml-dsa-65', challengeId: challenge.challengeId,
            signature: privacyKit.encodeBase64(await signInitialAccountMlDsa65Proof(input, owner.recoverySecret, owner.randomBytes)) } };
    }

    it.each(['Saved Secret', 'legacy Connected Account', 'qualified Connected Account', 'Connected Account configuration'] as const)(
        'preserves the Cloud Broker refusal and rolls back a Plain migration with a %s', async (resource) => {
            const migrationEnv = { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1' };
            harness.resetEnv({ ...migrationEnv, HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' });
            const { id: accountId } = await db.account.create({ data: {
                ...createSignedAccountContentBinding(), encryptionMode: 'e2ee', settings: 'sealed-settings', settingsVersion: 1,
            } });
            let connectedServices: AccountEncryptionMigrateUnsignedRequest['connectedServices'] = { action: 'assert_empty' };
            let savedSecretResources: AccountEncryptionMigrateUnsignedRequest['savedSecretResources'];
            if (resource === 'Saved Secret') {
                const resourceId = randomUUID();
                const content = { v: 1, name: 'Migration secret', kind: 'token', value: 'fixture-secret' } as const;
                const sealed = sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', content,
                    resourceDataKey: new Uint8Array(32).fill(1), randomBytes: (length) => new Uint8Array(length).fill(2) });
                await db.savedSecretResource.create({ data: {
                    id: resourceId, ownerAccountId: accountId, encryptionMode: 'e2ee', kind: content.kind, displayName: '',
                    storedContent: encodeSensitiveContentForAtRestStorage({ contentMode: 'e2ee',
                        keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'], content: sealed,
                        contentSchema: SavedSecretResourceStoredContentV1Schema }),
                } });
                savedSecretResources = { items: [{ resourceId, expectedRevision: 1, storedContent: { t: 'plain', v: content } }] };
            } else if (resource === 'legacy Connected Account') {
                const serviceId = 'anthropic';
                const profileId = 'migration';
                const providerAccountId = 'provider-account';
                const credential = await mutateConnectedServiceCredential({ accountId, serviceId, profileId,
                    token: new TextEncoder().encode('fixture-ciphertext'), metadata: { v: 2, format: 'account_scoped_v1', kind: 'token', providerAccountId },
                    expiresAt: null, storageMode: 'sealed', allowProviderIdentityChange: false, expectedCredentialRevision: null });
                if (credential.status !== 'written') throw new Error(`Could not seed legacy credential: ${credential.status}`);
                connectedServices = { action: 'migrate', qualifiedCredentials: [], credentials: [{ serviceId, profileId,
                    expectedCredentialRevision: credential.credentialRevision, kind: 'plain', record: {
                        v: 1, serviceId, profileId, createdAt: 1, updatedAt: 2, expiresAt: null, kind: 'token', oauth: null,
                        token: { token: 'fixture-secret', providerAccountId, providerEmail: null, raw: null },
                    },
                }] };
            } else {
                const ref = { service: { pluginId: 'example.connected-accounts', localId: 'migration' }, accountId: 'provider-account' };
                const authenticationModeId = 'api-key';
                const hasConfiguration = resource === 'Connected Account configuration';
                const credential = await mutateQualifiedConnectedServiceCredential({ accountId, ref, authenticationModeId,
                    content: { t: 'encrypted', c: 'fixture-ciphertext' }, metadata: { scopes: [] }, expectedCredentialRevision: null,
                    ...(hasConfiguration ? { initialConfiguration: { expectedConfigurationRevision: null,
                        replacementContentEnvelope: { t: 'encrypted', c: 'fixture-configuration-ciphertext' } } } : {}),
                });
                if (credential.status !== 'written') throw new Error(`Could not seed qualified credential: ${credential.status}`);
                const digest = encodeBase64(new Uint8Array(32), 'base64url');
                const entry = { v: 1, brokerId: 'broker-migration', homeId: 'home-migration', accountId, entryId: randomUUID(),
                    entryVersion: 1, ref, authenticationModeId, destination: null, settings: {}, ownerSigningPublicKey: digest,
                    sealedSecretDigest: digest, completion: { stateDigest: digest, callbackUrl: 'https://api.happier.dev/callback' } } as const;
                connectedServices = { action: 'migrate', credentials: [], qualifiedCredentials: [{ ref, authenticationModeId,
                    expectedCredentialRevision: credential.credentialRevision, expectedConfigurationRevision: credential.configurationRevision,
                    metadata: { scopes: [], ...(hasConfiguration ? { secretLocation: 'broker' } : {}) },
                    replacementCredentialContentEnvelope: { t: 'plain', v: hasConfiguration ? {
                        v: 1, signedEntry: { entry, signature: digest }, entryDigest: computeBrokerEntryDigestV1(entry),
                        completion: { accountId: ref.accountId, displayName: null },
                    } : { token: 'fixture-secret' } },
                    ...(hasConfiguration ? { replacementConfigurationContentEnvelope: { t: 'plain',
                        v: { values: {}, secretRefs: {}, secretValues: { apiKey: 'fixture-secret' } } } } : {}),
                }] };
            }

            const readState = () => Promise.all([
                db.account.findUniqueOrThrow({ where: { id: accountId } }),
                db.savedSecretResource.findMany({ where: { ownerAccountId: accountId } }),
                db.serviceAccountToken.findMany({ where: { accountId } }),
            ]);
            const before = await readState();
            const [account] = before;
            const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
            const request = { toMode: 'plain', expectedAccountVersion: account.seq, expectedSettingsVersion: account.settingsVersion,
                expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
                expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                settingsContent: { t: 'plain', v: { schemaVersion: 2 } }, connectedServices, savedSecretResources,
                automations: { action: 'assert_empty' }, machines: { action: 'assert_empty' }, todos: { action: 'assert_empty' },
                artifacts: { action: 'assert_empty' }, sessions: { action: 'assert_empty' }, ...EMPTY_AMENDMENT9_DIRECTIVES,
            } satisfies AccountEncryptionMigrateUnsignedRequest;
            const app = createTestApp();
            const migrate = (payload: AccountEncryptionMigrateUnsignedRequest) => app.inject({
                method: 'POST', url: '/v1/account/encryption/migrate',
                headers: { ...currentCompatibilityHeaders(), 'x-test-user-id': accountId }, payload,
            });
            try {
                const response = await migrate(request);
                expect.soft(response.statusCode, response.body).toBe(400);
                expect.soft(response.json()).toEqual({ error: 'invalid-params', reason: 'broker_operation_unavailable' });
                expect(await readState()).toEqual(before);

                // Prove the same source revisions can still convert after the refusal.
                let allowedRequest: AccountEncryptionMigrateUnsignedRequest = request;
                if (resource === 'Connected Account configuration' && connectedServices.action === 'migrate') {
                    allowedRequest = { ...request, connectedServices: { ...connectedServices,
                        qualifiedCredentials: connectedServices.qualifiedCredentials.map(credential => ({ ...credential,
                            replacementConfigurationContentEnvelope: { t: 'plain', v: { values: {}, secretRefs: {} } },
                        })),
                    } };
                } else {
                    harness.resetEnv({ ...migrationEnv, HAPPIER_CANONICAL_SERVER_URL: 'https://migration.example.test' });
                }
                if (resource === 'Saved Secret') {
                    const [saved] = before[1];
                    if (!saved) throw new Error('Expected the Saved Secret fixture');
                    const addedId = randomUUID();
                    const storeSecret = (resourceId: string, value: string) => encodeSensitiveContentForAtRestStorage({
                        contentMode: 'e2ee', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                        content: sealSavedSecretResourceStoredContentV1({
                            resourceId, mode: 'e2ee', resourceDataKey: new Uint8Array(32).fill(1),
                            content: { v: 1, name: 'Migration secret', kind: 'token', value },
                            randomBytes: tweetnacl.randomBytes,
                        }),
                        contentSchema: SavedSecretResourceStoredContentV1Schema,
                    });
                    const changes = () => db.accountChange.findMany({ where: { accountId }, orderBy: { cursor: 'asc' } });
                    for (const drift of ['changed', 'added', 'removed'] as const) {
                        if (drift === 'changed') await db.savedSecretResource.update({ where: { id: saved.id }, data: {
                            revision: { increment: 1 }, storedContent: storeSecret(saved.id, 'changed-value'),
                        } });
                        if (drift === 'added') await db.savedSecretResource.create({ data: {
                            ...saved, id: addedId, storedContent: storeSecret(addedId, 'added-value'),
                        } });
                        if (drift === 'removed') await db.savedSecretResource.delete({ where: { id: saved.id } });
                        const afterDrift = await readState();
                        const beforeChanges = await changes();
                        const refused = await migrate(allowedRequest);
                        expect(refused.statusCode, refused.body).toBe(400);
                        expect(refused.json(), drift).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
                        expect(await readState()).toEqual(afterDrift);
                        expect(await changes()).toEqual(beforeChanges);
                        if (drift === 'changed') await db.savedSecretResource.update({ where: { id: saved.id },
                            data: { revision: saved.revision, storedContent: saved.storedContent, updatedAt: saved.updatedAt } });
                        if (drift === 'added') await db.savedSecretResource.delete({ where: { id: addedId } });
                        if (drift === 'removed') await db.savedSecretResource.create({ data: saved });
                    }
                }
                const allowed = await migrate(allowedRequest);
                expect(allowed.statusCode, allowed.body).toBe(200);
                expect((await readState())[0].encryptionMode).toBe('plain');
            } finally {
                await app.close();
            }
        },
    );

    it.each(['apply', 'replay'] as const)('converts retained Discussions in both directions with concurrent activity during %s', async (activityPhase) => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
            HAPPIER_PUBLIC_SERVER_URL: 'https://migration.example.test' });
        const [owner, recipient, pending, outsider] = await Promise.all([
            createRecipient('plain', 9), createRecipient('e2ee', 8),
            db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } }),
            db.account.create({ data: { encryptionMode: 'plain', publicKey: randomUUID() } }),
        ]);
        const title = { t: 'plain' as const, v: { v: 1, title: 'Retained Discussion' } };
        const attachmentId = randomUUID();
        const attachmentBytes = Uint8Array.of(0, 255, 19);
        const attachmentReference = { blobId: attachmentId, mime: 'application/octet-stream', sizeBytes: attachmentBytes.length,
            sha256: createHash('sha256').update(attachmentBytes).digest('hex') };
        const content = { t: 'plain' as const, v: { v: 1, parts: [{ t: 'text', text: 'Retained answer' },
            { t: 'attachment', attachment: { kind: 'folder', id: randomUUID(), name: 'Tree',
                entries: [{ relativePath: 'nested/file.bin', file: attachmentReference }], directories: ['empty', 'nested'] } }] } };
        const row = await db.discussion.create({ data: { ownerAccountId: owner.id, createdByAccountId: owner.id,
            creationLocalId: randomUUID(), creationEqualityEvidenceV1: { kind: 'plainDigest', digest: 'A'.repeat(43) },
            encryptionMode: 'plain', dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER), titleContent: title,
            archivedAt: new Date(), lastMessageAt: new Date(), messageSeq: 1,
            messages: { create: { localId: randomUUID(), seq: 1, authorAccountId: owner.id, content,
                requestEqualityEvidenceV1: { kind: 'plainDigest', digest: 'B'.repeat(43) } } },
            grants: { create: [recipient.id, pending.id].map(accountId => ({
                principalKind: 'account', accountId, accessLevel: 'view', createdByAccountId: owner.id,
            })) } },
            include: { messages: true } });
        const reactionIdentity = { targetKind: 'discussion_message' as const, targetId: row.messages[0]!.id, actorId: recipient.id };
        const reaction = { kind: 'unicode' as const, emoji: '👍' };
        const contentKey = new Uint8Array(32).fill(7);
        const plainReaction = { ...reactionIdentity, equalityToken: deriveMessageReactionEqualityTokenV1(reactionIdentity, reaction, null),
            encryptedPayload: { t: 'plain' as const, v: reaction } };
        const encryptedReaction = { ...reactionIdentity, equalityToken: deriveMessageReactionEqualityTokenV1(reactionIdentity, reaction, contentKey),
            encryptedPayload: { t: 'encrypted' as const, c: 'sealed-reaction' } };
        const reactionRow = await db.messageReaction.create({ data: plainReaction });
        // A legacy Session outside this Account conversion inventory.
        const activitySession = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain',
                metadataLayoutVersion: 0, metadata: JSON.stringify({}) },
        });
        await makeShareEligibleForTest(owner.id, recipient.id);
        await db.sessionGrant.create({ data: {
            principalKind: 'account', sessionId: activitySession.id, createdByAccountId: owner.id,
            accountId: recipient.id, accessLevel: 'view',
        } });
        const readCursor = async () => (await db.account.findUniqueOrThrow({
            where: { id: owner.id }, select: { seq: true },
        })).seq;
        const publishActivity = async () => {
            const beforeMessage = await readCursor();
            const localId = randomUUID();
            expect(await createSessionMessage({ actorUserId: owner.id, sessionId: activitySession.id,
                localId, inputAdmission: 'transcriptOnly',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Result' } } },
            })).toMatchObject({ ok: true, didWrite: true });
            const message = await db.sessionMessage.findFirstOrThrow({ where: { sessionId: activitySession.id, localId } });
            const afterMessage = await readCursor();
            expect(afterMessage).toBeGreaterThan(beforeMessage);
            const identity = { targetKind: 'session_message' as const, targetId: message.id, actorId: recipient.id };
            expect(await setSessionMessageReaction({
                sessionId: activitySession.id, messageId: message.id, actorAccountId: recipient.id,
                authentication: createPresentUserSessionAccessAuthentication(),
                request: { operation: 'add', equalityToken: deriveMessageReactionEqualityTokenV1(identity, reaction, null),
                    encryptedPayload: { t: 'plain', v: reaction } },
            })).toMatchObject({ ok: true, changed: true });
            const afterReaction = await readCursor();
            expect(afterReaction).toBeGreaterThan(afterMessage);
            await publishSessionRecipientReadinessWake(recipient.id);
            const wake = await db.accountChange.findUniqueOrThrow({ where: { accountId_kind_entityId: {
                accountId: owner.id, kind: 'account', entityId: 'teams',
            } } });
            expect(wake.cursor).toBeGreaterThan(afterReaction);
            return identity;
        };
        const { prepareDiscussionAttachmentWrite, completeDiscussionAttachmentCandidateCustodyInTx } = await import('@/app/discussions/attachmentService');
        const preparedAttachment = await prepareDiscussionAttachmentWrite({ accountId: owner.id, blobId: attachmentId,
            content: { t: 'plain', v: privacyKit.encodeBase64(attachmentBytes) } });
        await inTx(async tx => {
            await tx.discussionAttachment.create({ data: { ...preparedAttachment.row, messageId: row.messages[0]!.id } });
            await completeDiscussionAttachmentCandidateCustodyInTx(tx, preparedAttachment);
        });
        const app = createTestApp();
        const headers = { 'x-test-user-id': owner.id, ...currentCompatibilityHeaders() };
        const ownerEnvelope = await sealAccountRecipientDataKey({
            purpose: 'discussion', dataKey: contentKey, randomBytes: owner.randomBytes,
            recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(owner.enrollment.binding) },
        });
        try {
            for (const toMode of ['e2ee', 'plain'] as const) {
                const inventoryResponse = await app.inject({ method: 'GET', url: '/v1/account/encryption/migrate/discussions/inventory', headers });
                expect(inventoryResponse.statusCode, inventoryResponse.body).toBe(200);
                const inventory = DiscussionAccountEncryptionInventoryV1Schema.parse(inventoryResponse.json());
                expect(inventory.items.map(item => item.discussionId)).toEqual([row.id]);
                const source = inventory.items[0]!;
                if (!('recipients' in source)) throw new Error('Expected the independent Discussion recipient census');
                // The record that starts now needs whom the person shared with; an encrypted Account already has one.
                expect(source.audience && { ...source.audience, accountIds: source.audience.accountIds.toSorted() }).toEqual(toMode === 'e2ee'
                    ? { accountIds: [recipient.id, pending.id].sort(), teamIds: [], groupIds: [] } : undefined);
                const readers = source.recipients.recipients.filter(row => row.recipientAccountId !== owner.id);
                const recipientKeyEnvelopes = toMode === 'e2ee' ? await sealResourceRecipientKeyEnvelopesV1({
                    purpose: 'discussion', homeId: owner.enrollment.binding.homeId, dataKey: contentKey,
                    recipients: readers, randomBytes: owner.randomBytes, replaceExisting: true, actor: { accountId: owner.id }, admits: () => true,
                }) : [];
                if (toMode === 'e2ee') {
                    expect(recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId)).toEqual([recipient.id]);
                    expect(readers.find(reader => reader.recipientAccountId === pending.id)?.contentKey).toEqual({
                        status: 'unavailable', reason: 'encryption_setup_required',
                    });
                }
                const expectedReaction = toMode === 'e2ee' ? plainReaction : encryptedReaction;
                const replacementReaction = toMode === 'e2ee' ? encryptedReaction : plainReaction;
                expect(source.messages[0]!.reactions).toEqual([expectedReaction]);
                expect(source.messages[0]!.attachments).toEqual([expect.objectContaining({ blobId: attachmentId,
                    encryptionMode: toMode === 'e2ee' ? 'plain' : 'e2ee' })]);
                const { openDiscussionAttachmentBytes } = await import('@/app/discussions/attachmentService');
                const { stageDiscussionAttachmentAccountEncryptionConversion } = await import('@/app/discussions/attachmentEncryptionConversion');
                const sourceAttachment = await db.discussionAttachment.findUniqueOrThrow({ where: { blobId: attachmentId } });
                const sourceBytes = await openDiscussionAttachmentBytes(sourceAttachment);
                const targetBytes = toMode === 'plain' ? attachmentBytes : new Uint8Array(32 + attachmentBytes.length).fill(17);
                const targetAttachmentContent = toMode === 'plain'
                    ? { t: 'plain' as const, v: privacyKit.encodeBase64(targetBytes) }
                    : { t: 'encrypted' as const, c: privacyKit.encodeBase64(targetBytes) };
                const attachment = { blobId: attachmentId, expectedContentSha256: createHash('sha256').update(sourceBytes).digest('hex'),
                    content: await stageDiscussionAttachmentAccountEncryptionConversion({ accountId: owner.id,
                        discussionId: row.id, messageId: row.messages[0]!.id, blobId: attachmentId, content: targetAttachmentContent }) };
                const current = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
                const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
                const request = { toMode, expectedAccountVersion: current.seq,
                    expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                    expectedSettingsVersion: current.settingsVersion, settingsContent: null,
                    connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const },
                    machines: { action: 'assert_empty' as const }, todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const },
                    sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
                    discussions: { items: [{ discussionId: row.id, expectedDataEncryptionKey: source.dataEncryptionKey,
                        expectedTitleContent: source.titleContent, titleContent: toMode === 'plain' ? title : { t: 'encrypted' as const, c: 'sealed-title' },
                        dataEncryptionKey: toMode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : ownerEnvelope.encryptedDataKey,
                        messages: source.messages.map(message => ({ id: message.id, expectedContent: message.content,
                            content: toMode === 'plain' ? content : { t: 'encrypted' as const, c: 'sealed-message' }, attachments: [attachment],
                            reactions: [{ expected: expectedReaction, replacement: replacementReaction }] })),
                        recipientKeyEnvelopes }] } };
                const proof = { targetAccountRecipient: owner.enrollment,
                    keyProof: { v: 1 as const, publicKey: privacyKit.encodeBase64(owner.signing.publicKey), ...owner.binding } };
                const payload = toMode === 'e2ee' ? await signRecipientConversion({ ...request, ...proof }, owner) : request;
                const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers, payload };
                if (toMode === 'e2ee') {
                    const item = request.discussions.items[0]!;
                    for (const discussions of [undefined, { items: [{ ...item, messages: [] }] },
                        { items: [{ ...item, messages: item.messages.map(message => ({ ...message, reactions: [] })) }] },
                        { items: [{ ...item, messages: item.messages.map(message => ({ ...message, reactions: [{ expected: expectedReaction,
                            replacement: { ...replacementReaction, actorId: owner.id } }] })) }] },
                        { items: [{ ...item, messages: item.messages.map(message => ({ ...message, attachments: [] })) }] },
                        { items: [{ ...item, messages: item.messages.map(message => ({ ...message, attachments: [{ ...attachment,
                            expectedContentSha256: '0'.repeat(64) }] })) }] },
                        { items: [{ ...item, recipientKeyEnvelopes: [] }] },
                        { items: [{ ...item, expectedTitleContent: { t: 'plain' as const, v: { v: 1, title: 'Stale source' } } }] }]) {
                        const { discussions: _completeCensus, ...withoutDiscussions } = request;
                        const invalid = await signRecipientConversion({ ...withoutDiscussions, ...(discussions ? { discussions } : {}), ...proof }, owner);
                        const refused = await app.inject({ ...options, payload: invalid });
                        expect(refused.statusCode, refused.body).toBe(400);
                        expect(await db.account.findUniqueOrThrow({ where: { id: owner.id } })).toMatchObject({ encryptionMode: 'plain' });
                        expect(await db.discussion.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ encryptionMode: 'plain', titleContent: title });
                        expect(await db.messageReaction.findFirstOrThrow({ where: reactionIdentity })).toEqual(reactionRow);
                    }
                    await db.account.update({ where: { id: recipient.id }, data: createSignedAccountContentBinding() });
                    try {
                        const staleRecipient = await app.inject(options);
                        expect(staleRecipient.statusCode, staleRecipient.body).toBe(400);
                        expect((await db.discussionAttachment.findUniqueOrThrow({ where: { blobId: attachmentId } })).storageKey).toBe(sourceAttachment.storageKey);
                        expect((await db.account.findUniqueOrThrow({ where: { id: owner.id } })).encryptionMode).toBe('plain');
                    } finally { await db.account.update({ where: { id: recipient.id }, data: recipient.identity }); }
                }
                let activityReaction: Awaited<ReturnType<typeof publishActivity>> | undefined;
                if (toMode === 'e2ee' && activityPhase === 'apply') {
                    activityReaction = await publishActivity();
                    expect(await readCursor()).toBeGreaterThan(request.expectedAccountVersion);
                }
                if (toMode === 'plain') {
                    const enrolled = await createRotatedE2eeAccount({ existingAccountId: pending.id });
                    const authentication = createPresentUserSessionAccessAuthentication();
                    const actor = { actorAccountId: owner.id, discussionId: row.id, authentication };
                    const refreshed = await readDiscussionRecipientCensus(actor);
                    if (!refreshed.ok || !refreshed.value.dataEncryptionKey) throw new Error('Expected the refreshed Discussion census');
                    const envelopes = await sealResourceRecipientKeyEnvelopesV1({
                        purpose: 'discussion', homeId: owner.enrollment.binding.homeId, dataKey: contentKey,
                        recipients: refreshed.value.recipients.filter(reader => reader.recipientAccountId === pending.id),
                        randomBytes: owner.randomBytes, actor: { accountId: owner.id }, admits: () => true,
                    });
                    expect(await commitDiscussionRecipientKeyEnvelopes({ ...actor, request: {
                        expectedDataEncryptionKey: refreshed.value.dataEncryptionKey, recipientKeyEnvelopes: envelopes,
                    } })).toMatchObject({ ok: true, value: { appliedRecipientAccountIds: [pending.id] } });
                    const reopened = await getDiscussion({ ...actor, actorAccountId: pending.id });
                    if (!reopened.ok || !reopened.value.discussion.dataEncryptionKey) throw new Error('Expected the newly enrolled reader wrap');
                    expect(openEncryptedDataKeyEnvelopeV1({ envelope: privacyKit.decodeBase64(reopened.value.discussion.dataEncryptionKey),
                        recipient: enrolled.currentRecipient, purpose: 'discussion', kem: await loadXWingDraft11() })).toEqual(contentKey);
                }
                discussionRecipientReadinessQueries = 0;
                transitionDiscussionInventoryQueries = 0;
                const response = await app.inject(options);
                expect(response.statusCode, response.body).toBe(200);
                expect(transitionDiscussionInventoryQueries).toBe(3);
                if (toMode === 'plain') expect(discussionRecipientReadinessQueries).toBe(0);
                const acknowledged = AccountEncryptionMigrateSuccessResponseSchema.parse(response.json());
                expect(acknowledged.mode).toBe(toMode);
                const committedReaction = await db.messageReaction.findFirstOrThrow({ where: reactionIdentity });
                expect(committedReaction).toEqual({ ...reactionRow, ...replacementReaction });
                const committed = await db.discussion.findUniqueOrThrow({ where: { id: row.id }, include: { messages: true, grants: true, keyEnvelopes: true } });
                expect(committed).toMatchObject({ encryptionMode: toMode, messageSeq: row.messageSeq, archivedAt: row.archivedAt,
                    creationEqualityEvidenceV1: row.creationEqualityEvidenceV1, messages: [expect.objectContaining({ id: row.messages[0]!.id,
                        seq: 1, localId: row.messages[0]!.localId, requestEqualityEvidenceV1: row.messages[0]!.requestEqualityEvidenceV1 })],
                    grants: expect.arrayContaining([recipient.id, pending.id].map(accountId =>
                        expect.objectContaining({ accountId, accessLevel: 'view' }))) });
                expect(committed.grants).toHaveLength(2);
                expect(committed.keyEnvelopes).toHaveLength(toMode === 'e2ee' ? 1 : 0);
                const committedAttachment = await db.discussionAttachment.findUniqueOrThrow({ where: { blobId: attachmentId } });
                expect(committedAttachment).toMatchObject({ messageId: row.messages[0]!.id, encryptionMode: toMode });
                expect(committedAttachment.storageKey).not.toBe(sourceAttachment.storageKey);
                expect(await openDiscussionAttachmentBytes(committedAttachment)).toEqual(targetBytes);
                const accessed = await getDiscussion({ discussionId: row.id, actorAccountId: recipient.id,
                    authentication: createPresentUserSessionAccessAuthentication() });
                expect(accessed).toMatchObject({ ok: true, value: { discussion: { encryptionMode: toMode, keyReadiness: true } } });
                if (toMode === 'e2ee') {
                    expect(accessed).toMatchObject({ ok: true, value: { discussion: {
                        dataEncryptionKey: recipientKeyEnvelopes[0]?.encryptedDataKey,
                    } } });
                    expect(await getDiscussion({ discussionId: row.id, actorAccountId: pending.id,
                        authentication: createPresentUserSessionAccessAuthentication() }))
                        .toMatchObject({ ok: true, value: { discussion: { keyReadiness: false } } });
                }
                expect(await getDiscussion({ discussionId: row.id, actorAccountId: outsider.id,
                    authentication: createPresentUserSessionAccessAuthentication() }))
                    .toEqual({ ok: false, error: 'discussion_not_found' });
                const changes = await db.accountChange.count();
                const replay = await app.inject(options);
                expect(replay.statusCode, replay.body).toBe(200);
                expect(AccountEncryptionMigrateSuccessResponseSchema.parse(replay.json())).toEqual({
                    ...acknowledged, accountVersion: await readCursor(),
                });
                expect(await db.accountChange.count()).toBe(changes);
                if (toMode === 'e2ee') {
                    await db.messageReaction.updateMany({ where: reactionIdentity, data: { encryptedPayload: { t: 'encrypted', c: 'different-reaction' } } });
                    const staleReplay = await app.inject(options);
                    expect(staleReplay.statusCode, staleReplay.body).toBe(400);
                    expect(staleReplay.json()).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
                    expect(await db.accountChange.count()).toBe(changes);
                    await db.messageReaction.updateMany({ where: reactionIdentity, data: { encryptedPayload: plainReaction.encryptedPayload } });
                    const inconsistentInventory = await app.inject({ method: 'GET', url: '/v1/account/encryption/migrate/discussions/inventory', headers });
                    expect(inconsistentInventory.statusCode, inconsistentInventory.body).toBe(500);
                    expect(inconsistentInventory.body).not.toContain(reaction.emoji);
                    await db.messageReaction.updateMany({ where: reactionIdentity, data: { encryptedPayload: encryptedReaction.encryptedPayload } });
                    if (activityPhase === 'replay') {
                        activityReaction = await publishActivity();
                        const accountVersion = await readCursor();
                        expect(accountVersion).toBeGreaterThan(acknowledged.accountVersion);
                        const changesAfterActivity = await db.accountChange.count();
                        const replayAfterActivity = await app.inject(options);
                        expect(replayAfterActivity.statusCode, replayAfterActivity.body).toBe(200);
                        expect(AccountEncryptionMigrateSuccessResponseSchema.parse(replayAfterActivity.json())).toEqual({
                            ...acknowledged, accountVersion,
                        });
                        expect(await db.accountChange.count()).toBe(changesAfterActivity);
                    }
                    if (!activityReaction) throw new Error('Expected the activity reaction');
                    expect(await db.messageReaction.findFirstOrThrow({ where: activityReaction }))
                        .toMatchObject({ encryptedPayload: { t: 'plain', v: reaction } });
                } else {
                    expect(await getDiscussion({ discussionId: row.id, actorAccountId: pending.id,
                        authentication: createPresentUserSessionAccessAuthentication() }))
                        .toMatchObject({ ok: true, value: { discussion: { encryptionMode: 'plain', keyReadiness: true } } });
                    expect(await readDiscussionMessages({ discussionId: row.id, actorAccountId: pending.id,
                        authentication: createPresentUserSessionAccessAuthentication() }))
                        .toMatchObject({ ok: true, value: { messages: [expect.objectContaining({ content })] } });
                }
            }
        } finally {
            const activityMessages = await db.sessionMessage.findMany({ where: { sessionId: activitySession.id }, select: { id: true } });
            await db.messageReaction.deleteMany({ where: { targetKind: 'session_message', targetId: { in: activityMessages.map(message => message.id) } } });
            await db.messageReaction.deleteMany({ where: reactionIdentity });
            await app.close();
        }
    });

    it('enables encryption after the author loses access to a Doc with their retained Discussion', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_PUBLIC_SERVER_URL: 'https://migration.example.test' });
        const author = await createRecipient('plain', 19);
        const docOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const doc = await createArtifact({ actorUserId: docOwner.id, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'markdown', title: 'Plan' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Plan' })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!doc.ok) throw new Error(doc.error);
        const { id: artifactId, headerVersion, bodyVersion } = doc.artifact;
        const grant = await db.artifactGrant.create({ data: { principalKind: 'account', artifactId,
            accountId: author.id, accessLevel: 'view', createdByAccountId: docOwner.id } });
        const serverId = await getOrCreateServerIdentityId();
        const comment = prepareDocDiscussionMutationV1('doc.comment.reply', {
            target: { ref: { kind: 'doc', artifactId, serverId }, revision: { headerVersion, bodyVersion },
                range: { start: 0, end: 4 }, quote: 'Plan' },
            localId: randomUUID(), content: { v: 1, parts: [{ t: 'text', text: 'Item-wide comment' }] },
        }, serverId);
        if (comment.actionId !== 'discussion.create') throw new Error('Expected to start a Doc Discussion');
        const { creationLocalId, anchor, title, firstMessage } = comment.input;
        if (!creationLocalId || !title || !firstMessage.localId) {
            throw new Error('Expected a named Doc Discussion with creation and first message identities');
        }
        const retained = await createDiscussion({ authentication, actorAccountId: author.id, request: {
            creationLocalId, anchor, titleContent: { t: 'plain', v: { v: 1, title } },
            firstMessage: { localId: firstMessage.localId, content: { t: 'plain', v: firstMessage.content },
                mentionedAccountIds: [], replyTarget: firstMessage.replyTarget },
        } });
        if (!retained.ok) throw new Error(retained.error);
        const discussionId = retained.value.discussion.id;
        const privateThread = await createDiscussion({ authentication, actorAccountId: author.id, request: {
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Private thread' } },
            firstMessage: { localId: randomUUID(), mentionedAccountIds: [],
                content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Private answer' }] } } },
        } });
        if (!privateThread.ok) throw new Error(privateThread.error);
        const authorRead = { authentication, actorAccountId: author.id, discussionId };
        const readerRead = { ...authorRead, actorAccountId: docOwner.id };
        expect(await readDiscussionMessages(authorRead)).toMatchObject({ ok: true, value: { messages: [{ seq: 1 }] } });
        await db.artifactGrant.delete({ where: { id: grant.id } });
        expect(await readDiscussionMessages(authorRead)).toEqual({ ok: false, error: 'discussion_not_found' });
        const readerBefore = await readDiscussionMessages(readerRead);
        expect(readerBefore).toMatchObject({ ok: true, value: { messages: [{ seq: 1, content: { t: 'plain' } }] } });
        const readRetainedRow = () => db.discussion.findUniqueOrThrow({ where: { id: discussionId }, include: { messages: true } });
        const retainedBefore = await readRetainedRow();
        expect(retainedBefore).toMatchObject({ ownerAccountId: author.id, anchorArtifactId: artifactId, encryptionMode: 'plain' });

        const app = createTestApp();
        const headers = { 'x-test-user-id': author.id, ...currentCompatibilityHeaders() };
        try {
            const response = await app.inject({ method: 'GET', url: '/v1/account/encryption/migrate/discussions/inventory', headers });
            expect(response.statusCode, response.body).toBe(200);
            const inventory = DiscussionAccountEncryptionInventoryV1Schema.parse(response.json());
            const privateDiscussionId = privateThread.value.discussion.id;
            expect(inventory.items.map(item => item.discussionId)).toEqual([privateDiscussionId]);
            const source = inventory.items[0]!;
            const envelope = await sealAccountRecipientDataKey({
                purpose: 'discussion', dataKey: new Uint8Array(32).fill(23), randomBytes: author.randomBytes,
                recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(author.enrollment.binding) },
            });
            const current = await db.account.findUniqueOrThrow({ where: { id: author.id } });
            const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
            const titleContent = { t: 'encrypted' as const, c: 'sealed-private-title' };
            const messageContent = { t: 'encrypted' as const, c: 'sealed-private-message' };
            const payload = await signRecipientConversion({
                toMode: 'e2ee', expectedAccountVersion: current.seq,
                expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
                expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                expectedSettingsVersion: current.settingsVersion, settingsContent: null,
                connectedServices: { action: 'assert_empty' }, automations: { action: 'assert_empty' },
                machines: { action: 'assert_empty' }, todos: { action: 'assert_empty' }, artifacts: { action: 'assert_empty' },
                sessions: { action: 'assert_empty' }, ...EMPTY_AMENDMENT9_DIRECTIVES,
                discussions: { items: [{ discussionId: privateDiscussionId, expectedDataEncryptionKey: source.dataEncryptionKey,
                    expectedTitleContent: source.titleContent, dataEncryptionKey: envelope.encryptedDataKey, titleContent,
                    messages: source.messages.map(message => ({ id: message.id, expectedContent: message.content, content: messageContent })),
                    recipientKeyEnvelopes: [] }] },
                targetAccountRecipient: author.enrollment,
                keyProof: { v: 1, publicKey: privacyKit.encodeBase64(author.signing.publicKey), ...author.binding },
            }, author);
            const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers, payload };
            const committed = await app.inject(options);
            expect(committed.statusCode, committed.body).toBe(200);
            const acknowledged = AccountEncryptionMigrateSuccessResponseSchema.parse(committed.json());
            expect(acknowledged.mode).toBe('e2ee');
            expect(await db.discussion.findUniqueOrThrow({ where: { id: privateDiscussionId }, include: { messages: true } }))
                .toMatchObject({ encryptionMode: 'e2ee', titleContent, messages: [{ content: messageContent }] });

            const replay = await app.inject(options);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(AccountEncryptionMigrateSuccessResponseSchema.parse(replay.json())).toEqual(acknowledged);
            expect(await readRetainedRow()).toEqual(retainedBefore);
            expect(await readDiscussionMessages(readerRead)).toEqual(readerBefore);
            expect(await readDiscussionMessages(authorRead)).toEqual({ ok: false, error: 'discussion_not_found' });
        } finally {
            await app.close();
        }
    });

    it('converts retained public-share guest reactions on expired Artifact links and rejoins exact replay', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_PUBLIC_SERVER_URL: 'https://migration.example.test',
            HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1' });
        const owner = await createRecipient('plain', 14);
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const app = createTestApp();
        publicShareRoutes(app);
        const artifactHeader = { kind: 'design_preview.v1', title: 'Review' };
        const artifactBody = { body: 'Review' };
        const reaction = { kind: 'unicode' as const, emoji: '👍' };
        async function createReview(accountId: string, guestSecret: string) {
            const artifactId = randomUUID();
            const lookupId = randomUUID();
            const headers = { 'x-test-user-id': accountId, ...currentCompatibilityHeaders() };
            const created = await createArtifact({ artifactId, actorUserId: accountId, kind: tryDeriveArtifactStoredKindV1(artifactHeader),
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(artifactHeader)),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent(artifactBody)),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            expect(created).toMatchObject({ ok: true });
            const response = await app.inject({ method: 'POST', url: '/v1/public-shares', headers, payload: {
                subject: { kind: 'artifact', id: artifactId }, lookupId, keyDerivation: 'fragment_v1',
                commentMode: 'open', commentVisibility: 'everyone',
            } });
            expect(response.statusCode, response.body).toBe(200);
            const { publicShare, viewerOrigin } = StoredContentPublicShareCreateResponseV1Schema.parse(response.json());
            const url = `/v1/public-shares/${lookupId}`;
            const guest = { host: new URL(viewerOrigin).host, 'x-public-share-guest-secret': guestSecret };
            expect((await app.inject({ method: 'GET', url: `${url}/content`, headers: guest })).statusCode).toBe(200);
            const page = await app.inject({ method: 'GET', url: `${url}/comments`, headers: guest });
            expect(page.statusCode, page.body).toBe(200);
            const actorId: string = page.json().guestActorId;
            return { artifactId, shareId: publicShare.id, url, headers, guest, actorId };
        }

        async function postAndReact({ url, guest, actorId }: Awaited<ReturnType<typeof createReview>>) {
            const comment = await app.inject({ method: 'POST', url: `${url}/comments`, headers: guest, payload: {
                localId: randomUUID(), content: { t: 'plain', v: { v: 1, parts: [{ t: 'text', text: 'Ready to ship' }],
                    publicReview: { name: 'Guest' } } },
            } });
            expect(comment.statusCode, comment.body).toBe(200);
            const targetId: string = comment.json().comment.id;
            const identity = { targetKind: 'discussion_message' as const, targetId, actorId };
            const fact = { ...identity, equalityToken: deriveMessageReactionEqualityTokenV1(identity, reaction, null),
                encryptedPayload: { t: 'plain' as const, v: reaction } };
            const reacted = await app.inject({ method: 'PUT', url: `${url}/comments/${targetId}/reactions`, headers: guest,
                payload: { operation: 'add', equalityToken: fact.equalityToken, encryptedPayload: fact.encryptedPayload } });
            expect(reacted.statusCode, reacted.body).toBe(200);
            return fact;
        }

        try {
            const ownerReview = await createReview(owner.id, 'A'.repeat(43));
            const foreignReview = await createReview(other.id, 'B'.repeat(43));
            const review = { ...ownerReview, fact: await postAndReact(ownerReview) };
            const foreign = await postAndReact(foreignReview);
            const deleted = await postAndReact(review);
            const guestRows = (targetId: string) => db.publicShareGuestReaction.findMany({ where: { targetId } });
            expect(await guestRows(deleted.targetId)).toHaveLength(1);
            const removed = await app.inject({ method: 'DELETE', url: `${review.url}/comments/${deleted.targetId}`, headers: review.guest });
            expect(removed.statusCode, removed.body).toBe(200);
            expect(await guestRows(deleted.targetId)).toEqual([]);
            await db.publicSessionShare.updateMany({ where: { id: { in: [review.shareId, foreignReview.shareId] } },
                data: { expiresAt: new Date(0) } });
            const foreignBefore = await guestRows(foreign.targetId);
            expect(foreignBefore).toHaveLength(1);
            const inventoryResponse = await app.inject({ method: 'GET', url: '/v1/account/encryption/migrate/discussions/inventory',
                headers: review.headers });
            expect(inventoryResponse.statusCode, inventoryResponse.body).toBe(200);
            const inventory = DiscussionAccountEncryptionInventoryV1Schema.parse(inventoryResponse.json());
            expect(inventory.items).toHaveLength(1);
            const discussion = inventory.items[0]!;
            expect(discussion.messages).toEqual([expect.objectContaining({ id: review.fact.targetId, guestReactions: [review.fact] })]);
            const message = discussion.messages[0]!;

            const contentKey = new Uint8Array(32).fill(17);
            const seal = async (value: unknown) => privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, contentKey));
            const replacement = { ...review.fact, equalityToken: deriveMessageReactionEqualityTokenV1(review.fact, reaction, contentKey),
                encryptedPayload: { t: 'encrypted' as const, c: await seal(reaction) } };
            const recipient = { kind: 'other' as const, recipient: projectVerifiedOtherResourceRecipientV1(owner.enrollment.binding) };
            const sealKey = (purpose: 'discussion' | 'artifact') => sealAccountRecipientDataKey({
                purpose, dataKey: contentKey, randomBytes: owner.randomBytes, recipient,
            });
            const artifact = await db.artifact.findUniqueOrThrow({ where: { id: review.artifactId } });
            const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(owner.identity);
            const request = { toMode: 'e2ee' as const, expectedAccountVersion: (await db.account.findUniqueOrThrow({ where: { id: owner.id } })).seq,
                expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                expectedSettingsVersion: 0, settingsContent: null,
                connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const },
                machines: { action: 'assert_empty' as const }, todos: { action: 'assert_empty' as const },
                sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
                artifacts: { action: 'migrate' as const, items: [{ artifactId: artifact.id,
                    expectedHeaderVersion: artifact.headerVersion, expectedBodyVersion: artifact.bodyVersion,
                    expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, dataEncryptionKey: (await sealKey('artifact')).encryptedDataKey,
                    header: await seal(artifactHeader), body: await seal(artifactBody), blobs: [], revisions: [], recipientKeyEnvelopes: [] }] },
                targetAccountRecipient: owner.enrollment,
                keyProof: { v: 1 as const, publicKey: privacyKit.encodeBase64(owner.signing.publicKey), ...owner.binding },
            };
            if (message.content.t !== 'plain' || discussion.titleContent.t !== 'plain') throw new Error('Review fixtures must start Plain');
            const item = { discussionId: discussion.discussionId, expectedDataEncryptionKey: discussion.dataEncryptionKey,
                dataEncryptionKey: (await sealKey('discussion')).encryptedDataKey, expectedTitleContent: discussion.titleContent,
                titleContent: { t: 'encrypted' as const, c: await seal(discussion.titleContent.v) }, recipientKeyEnvelopes: [],
            };
            const messageChange = { id: message.id, expectedContent: message.content,
                content: { t: 'encrypted' as const, c: await seal(message.content.v) } };
            const migrate = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: review.headers };
            const incomplete = await signRecipientConversion({ ...request, discussions: { items: [{ ...item, messages: [messageChange] }] } }, owner);
            const refused = await app.inject({ ...migrate, payload: incomplete });
            expect(refused.statusCode, refused.body).toBe(400);
            expect(await guestRows(review.fact.targetId)).toEqual([{ targetId: review.fact.targetId,
                guestGrantId: review.fact.actorId, equalityToken: review.fact.equalityToken, encryptedPayload: review.fact.encryptedPayload }]);

            const replacementMessage = { ...messageChange, guestReactions: [{ expected: review.fact, replacement }] };
            const payload = await signRecipientConversion({ ...request,
                discussions: { items: [{ ...item, messages: [replacementMessage] }] } }, owner);
            const response = await app.inject({ ...migrate, payload });
            expect(response.statusCode, response.body).toBe(200);
            const readback = await app.inject({ method: 'GET', url: `/v1/public-shares/${review.shareId}/review-comments?artifactId=${artifact.id}`,
                headers: review.headers });
            expect(readback.statusCode, readback.body).toBe(200);
            const facts = readback.json().comments[0].reactions;
            expect(facts).toEqual([expect.objectContaining({ ...replacement, mine: false })]);
            expect(await openSessionDataKeyBundleV0(privacyKit.decodeBase64(facts[0].encryptedPayload.c), contentKey))
                .toEqual({ status: 'authenticated', value: reaction });
            const replay = await app.inject({ ...migrate, payload });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(response.json());
            expect(await guestRows(review.fact.targetId)).toEqual([{ targetId: review.fact.targetId, guestGrantId: review.fact.actorId,
                equalityToken: replacement.equalityToken, encryptedPayload: replacement.encryptedPayload }]);
            expect(await guestRows(foreign.targetId)).toEqual(foreignBefore);
            expect(await guestRows(deleted.targetId)).toEqual([]);
        } finally {
            await app.close();
            await db.publicSessionShare.deleteMany({ where: { createdByUserId: { in: [owner.id, other.id] } } });
        }
    });

    it.each(['text', 'binary'] as const)("preserves retained Artifact %s bodies through repeated Account mode changes and exact replay", async kind => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "server_sealed",
        });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: {
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: Buffer.from(binding.contentPublicKey, "base64"),
            contentPublicKeySig: Buffer.from(binding.contentPublicKeySig, "base64"), encryptionMode: "plain",
        } }), retained);
        const artifactId = randomUUID();
        const privateBlobs = [Uint8Array.of(0, 255, 12), Uint8Array.of(255, 0, 128)].map(bytes => ({ blobId: randomUUID(), bytes }));
        const binaryBody = (index: number) => ({ blobId: privateBlobs[index]!.blobId, mime: 'application/octet-stream',
            sizeBytes: privateBlobs[index]!.bytes.length, sha256: createHash('sha256').update(privateBlobs[index]!.bytes).digest('hex') });
        const plainHeader = encodePlainArtifactStoredContent({ title: "History" });
        const plainBody = encodePlainArtifactStoredContent({ body: kind === 'binary' ? binaryBody(0) : 'Current' });
        const plainRevision = encodePlainArtifactStoredContent({ body: kind === 'binary' ? binaryBody(1) : 'Retained private body' });
        const sealPlain = (field: "header" | "body", value: string) => storePlainArtifactDbBytes({
            accountId: account.id, artifactId, field, content: Buffer.from(value, "base64"),
        })!;
        const writtenAt = new Date(2345);
        const storedPlainHeader = sealPlain("header", plainHeader);
        const storedPlainBody = sealPlain("body", plainBody);
        const storedPlainRevision = sealPlain("body", plainRevision);
        const textBytes = storedPlainHeader.byteLength + storedPlainBody.byteLength + storedPlainRevision.byteLength;
        if (kind === 'text') {
            const textLimit = textBytes + Math.floor(storedPlainBody.byteLength / 2);
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = String(textLimit);
            process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES = String(textLimit);
        }
        await db.artifact.create({ data: { id: artifactId, accountId: account.id,
            header: storedPlainHeader, body: storedPlainBody, bodyWrittenBy: account.id, updatedAt: writtenAt,
            headerVersion: 1, bodyVersion: 3, dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, "base64"),
            currentBlobId: kind === 'binary' ? privateBlobs[0]!.blobId : null,
            revisions: { create: [{ bodyVersion: 1, body: storedPlainRevision, createdAt: new Date(1234),
                blobId: kind === 'binary' ? privateBlobs[1]!.blobId : null }] },
        } });
        if (kind === 'binary') for (const blob of privateBlobs) {
            const prepared = await prepareArtifactBlobWrite({ accountId: account.id, artifactId,
                blob: { blobId: blob.blobId, content: { t: 'plain', v: Buffer.from(blob.bytes).toString('base64') } } });
            await inTx(async tx => { await tx.artifactBlob.create({ data: prepared!.row }); await completeArtifactBlobCandidateCustodyInTx(tx, prepared!); });
        }
        // The server's E2EE boundary is deliberately opaque. Client codec
        // round-trip tests separately prove these replacement bodies are opened.
        // Plain -> E2EE admits the Account's current PQ recipient, so the owner key is sealed OTHER to it.
        if (!retained.enrollment) throw new Error('Enroll the retained Account first');
        const encryptedKey = (await sealAccountRecipientDataKey({
            purpose: 'artifact', dataKey: new Uint8Array(32).fill(27), randomBytes: retained.randomBytes,
            recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(retained.enrollment.binding) },
        })).encryptedDataKey;
        // In either encoding the text Artifact uses more than half its budget
        // with enough space for only half a copy of the current body.
        const opaqueVersion = (marker: number, storedPlainSize: number) => {
            const bytes = new Uint8Array(kind === 'text' ? storedPlainSize : 3).fill(marker);
            bytes[0] = 2;
            return privacyKit.encodeBase64(bytes);
        };
        const encryptedHeader = opaqueVersion(11, storedPlainHeader.byteLength);
        const encryptedBody = opaqueVersion(21, storedPlainBody.byteLength);
        const encryptedRevision = opaqueVersion(31, storedPlainRevision.byteLength);
        const app = createTestApp();
        try {
            for (const toMode of ["e2ee", "plain", "e2ee"] as const) {
                const sourceAccount = await db.account.findUniqueOrThrow({ where: { id: account.id } });
                const source = await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, include: { revisions: true } });
                const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(sourceAccount);
                const convertedBlobs = kind === 'binary' ? await Promise.all(privateBlobs.map(async blob => {
                    const row = await db.artifactBlob.findUniqueOrThrow({ where: { id: blob.blobId } });
                    const sourceBytes = await openArtifactBlobBytes(account.id, row);
                    const content = toMode === 'plain' ? { t: 'plain' as const, v: Buffer.from(blob.bytes).toString('base64') }
                        : { t: 'encrypted' as const, c: Buffer.from(Uint8Array.of(2, ...blob.bytes)).toString('base64') };
                    return { blobId: blob.blobId, expectedContentSha256: createHash('sha256').update(sourceBytes).digest('hex'),
                        content: await stageArtifactBlobAccountEncryptionConversion({ accountId: account.id, artifactId, blobId: blob.blobId, content }) };
                })) : [];
                const unsigned = {
                    toMode, expectedAccountVersion: sourceAccount.seq,
                    expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
                    expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                    expectedSettingsVersion: sourceAccount.settingsVersion, settingsContent: null,
                    connectedServices: { action: "assert_empty" as const }, automations: { action: "assert_empty" as const },
                    machines: { action: "assert_empty" as const }, todos: { action: "assert_empty" as const },
                    sessions: { action: "assert_empty" as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
                    artifacts: { action: "migrate" as const, items: [{ artifactId,
                        expectedHeaderVersion: source.headerVersion, expectedBodyVersion: source.bodyVersion,
                        expectedDataEncryptionKey: privacyKit.encodeBase64(new Uint8Array(source.dataEncryptionKey)), recipientKeyEnvelopes: [],
                        header: toMode === "plain" ? plainHeader : encryptedHeader,
                        body: toMode === "plain" ? plainBody : encryptedBody,
                        dataEncryptionKey: toMode === "plain" ? ARTIFACT_PLAIN_DATA_KEY_MARKER : encryptedKey,
                        blobs: convertedBlobs,
                        revisions: [{ bodyVersion: 1, expectedBody: toMode === "plain" ? encryptedRevision : plainRevision,
                            body: toMode === "plain" ? plainRevision : encryptedRevision }],
                    }] },
                };
                const payload = toMode === "e2ee" ? await signRetainedPlainToE2eeRequest(retained, { request: { ...unsigned, keyProof: {
                        v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding,
                    } } }) : unsigned;
                const options = { method: "POST" as const, url: "/v1/account/encryption/migrate",
                    headers: { "x-test-user-id": account.id, ...currentCompatibilityHeaders() }, payload };
                const response = await app.inject(options);
                expect(response.statusCode, response.body).toBe(200);
                const committed = await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, include: { revisions: true } });
                expect(committed.revisions).toHaveLength(1);
                expect(committed).toMatchObject({
                    headerVersion: source.headerVersion + 1, bodyVersion: 3, updatedAt: writtenAt, bodyWrittenBy: account.id,
                });
                expect(privacyKit.encodeBase64(openArtifactStoredContentBytes({ accountId: account.id, artifactId,
                    mode: toMode, field: "body", dataEncryptionKey: committed.dataEncryptionKey, content: committed.body })!))
                    .toBe(toMode === "plain" ? plainBody : encryptedBody);
                const revision = committed.revisions[0]!;
                if (kind === 'text') {
                    expect(committed.header.byteLength + committed.body.byteLength + revision.body.byteLength).toBe(textBytes);
                }
                expect(revision.bodyVersion).toBe(1);
                expect(revision.createdAt).toEqual(new Date(1234));
                expect(privacyKit.encodeBase64(openArtifactStoredContentBytes({ accountId: account.id, artifactId,
                    mode: toMode, field: "body", dataEncryptionKey: committed.dataEncryptionKey, content: revision.body })!))
                    .toBe(toMode === "plain" ? plainRevision : encryptedRevision);
                if (toMode === "plain") expect(Buffer.from(revision.body).toString("utf8")).toContain('"sealed_v1"');
                const replay = await app.inject(options);
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toEqual(response.json());
                expect(await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, include: { revisions: true } }))
                    .toEqual(committed);
            }
        } finally { await app.close(); }
    });

    it('serves a current Broker schedule without its device-only review', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const owner = await createRecipient('plain', 38);
        const accountId = owner.id;
        const view = await db.dataView.create({ data: {
            id: randomUUID(), accountId, viewArtifactId: randomUUID(), revision: 1,
            sourceKind: 'broker_delivery', sourceRef: {}, hostedSourceCiphertext: new Uint8Array(),
            rowLimit: 1, outputBytesLimit: 1024,
        } });
        const brokerDelivery = {
            brokerId: 'schedule-broker',
            permission: { permissionId: randomUUID(), permissionDigest: privacyKit.encodeBase64(new Uint8Array(32).fill(22), 'base64url').replace(/=+$/u, '') },
            input: { sealedOperand: { keyId: 'broker-key', ciphertext: 'YQ' } },
        };
        const definition = AutomationObservationOnlyDefinitionV1Schema.parse({ kind: 'observationOnly', templateVersion: 1, brokerDelivery });
        const automation = await db.automation.create({ data: {
            accountId, name: 'Scheduled report', cloudJobKind: 'data_view_run',
            cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            templateVersion: definition.templateVersion, templateCiphertext: JSON.stringify(definition),
        } });
        const app = createTestApp();
        try {
            registerAutomationV3Routes(app);
            const review = await app.inject({ method: 'GET', url: `/v3/automations/${automation.id}?dataViewReview=1`,
                headers: { 'x-test-user-id': accountId } });
            expect(review.statusCode, review.body).toBe(200);
            expect(review.json()).toMatchObject({ observationOnly: { brokerDelivery } });
            expect(review.json()).not.toHaveProperty('hostedDataViewDeliveryReview');
        } finally { await app.close(); }
    });

    it.each([
        { invalidatedForViewRevision: 1, artifactVersion: 1, needsNewView: false },
        { invalidatedForViewRevision: 2, artifactVersion: 2, needsNewView: true },
        { invalidatedForViewRevision: 1, artifactVersion: 2, needsNewView: true },
    ])('distinguishes a stopped Broker schedule after conversion from an edited View (publication marker $invalidatedForViewRevision, body version $artifactVersion)', async ({
        invalidatedForViewRevision, artifactVersion, needsNewView,
    }) => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const owner = await createRecipient('e2ee', 39);
        const accountId = owner.id;
        const artifact = await db.artifact.create({ data: {
            id: randomUUID(), accountId, bodyVersion: artifactVersion,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array(),
        } });
        const view = await db.dataView.create({ data: {
            id: randomUUID(), accountId, viewArtifactId: artifact.id, revision: 1,
            sourceKind: 'broker_delivery', sourceRef: {}, hostedSourceCiphertext: new Uint8Array(),
            rowLimit: 1, outputBytesLimit: 1024, consentedAt: new Date(),
            invalidatedAt: new Date(), invalidatedForViewRevision,
        } });
        const brokerDelivery = {
            brokerId: 'schedule-broker',
            permission: { permissionId: randomUUID(), permissionDigest: privacyKit.encodeBase64(new Uint8Array(32).fill(22), 'base64url').replace(/=+$/u, '') },
        };
        const definition = AutomationObservationOnlyDefinitionV1Schema.parse({ kind: 'observationOnly', templateVersion: 1, brokerDelivery });
        const automation = await db.automation.create({ data: {
            accountId, name: 'Stopped Pageviews check', enabled: false, cloudJobKind: 'data_view_run',
            cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            templateVersion: definition.templateVersion, templateCiphertext: JSON.stringify(definition),
        } });
        const app = createTestApp();
        try {
            registerAutomationV3Routes(app);
            const review = await app.inject({ method: 'GET', url: `/v3/automations/${automation.id}?dataViewReview=1`,
                headers: { 'x-test-user-id': accountId } });
            expect(review.statusCode, review.body).toBe(200);
            expect(review.json()).toMatchObject({ enabled: false, observationOnly: { brokerDelivery } });
            expect(review.json().observationOnly.brokerDelivery).not.toHaveProperty('input');
            if (needsNewView) {
                expect(review.json()).toMatchObject({ hostedDataViewDeliveryReview: { kind: 'view_changed' } });
            } else {
                expect(review.json()).not.toHaveProperty('hostedDataViewDeliveryReview');
            }
        } finally { await app.close(); }
    });

    it('requires renewed consent for a scheduled hosted Data View alert after switching to encrypted', async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_DEPLOYMENT_CREDENTIAL_CUSTODY: 'home',
        });
        const owner = await createRecipient('plain', 38);
        const accountId = owner.id;
        const artifactHeader = { kind: 'data-view.v1', title: 'Checkout trend' };
        const analyticsDefinition = { operation: 'trend', input: { metric: 'checkout' } } as const;
        const artifactBody = { body: analyticsDefinition };
        const created = await createArtifact({
            actorUserId: accountId, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent(artifactHeader)),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent(artifactBody)),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        });
        if (!created.ok) throw new Error(created.error);
        const artifact = created.artifact;
        const connectionId = randomUUID();
        const deliveryBinding = HostedDataViewDeliveryBindingV1Schema.parse({
            connectionId, connectionRevision: 1, destinationDigest: 'a'.repeat(64),
            credentialResourceId: randomUUID(), credentialRevision: 1,
        });
        const view = await publishHostedDataView({
            actorAccountId: accountId, id: randomUUID(), viewArtifactId: artifact.id, viewRevision: artifact.bodyVersion,
            source: { kind: 'analytics_view', definition: analyticsDefinition },
            deliveryIntent: 'alert', consent: { cloudMayReadSource: true, deliveryBinding },
        });
        if (!view.ok) throw new Error(view.code);
        const observation = AutomationObservationOnlyDefinitionV1Schema.parse({
            kind: 'observationOnly', templateVersion: 1,
            hostedDataViewAlert: {
                condition: {
                    kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 15, cooldownMs: 0,
                    series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] },
                },
                destination: { connectionId, endpoint: { kind: 'direct', audience: 'direct', id: '12345' } },
            },
        });
        const scheduledAt = new Date(Date.now() + 15 * 60_000);
        const automation = await db.automation.create({ data: {
            accountId, name: 'Scheduled Data View alert',
            cloudJobKind: 'data_view_run', cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
            templateVersion: observation.templateVersion, templateCiphertext: JSON.stringify(observation),
            triggers: { create: { kind: 'schedule', enabled: true, scheduleKind: 'interval',
                everyMs: 15 * 60_000, nextRunAt: scheduledAt } },
        } });
        const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const dataKey = owner.randomBytes(32);
        const encryptedKey = await sealAccountRecipientDataKey({
            purpose: 'artifact', dataKey, randomBytes: owner.randomBytes,
            recipient: { kind: 'other', recipient: projectVerifiedOtherResourceRecipientV1(owner.enrollment.binding) },
        });
        const convertedObservation = {
            kind: 'observationOnly', templateVersion: automation.templateVersion + 1,
        };
        const payload = await signRetainedPlainToE2eeRequest(owner, { request: {
            toMode: 'e2ee', expectedAccountVersion: account.seq, expectedSettingsVersion: account.settingsVersion,
            expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
            settingsContent: null, connectedServices: { action: 'assert_empty' }, machines: { action: 'assert_empty' },
            todos: { action: 'assert_empty' }, sessions: { action: 'assert_empty' },
            ...EMPTY_AMENDMENT9_DIRECTIVES,
            artifacts: { action: 'migrate', items: [{
                artifactId: artifact.id, expectedHeaderVersion: artifact.headerVersion, expectedBodyVersion: artifact.bodyVersion,
                expectedDataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, dataEncryptionKey: encryptedKey.encryptedDataKey,
                header: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(artifactHeader, dataKey)),
                body: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(artifactBody, dataKey)),
                recipientKeyEnvelopes: [], revisions: [], blobs: [],
            }] },
            automations: { action: 'migrate', runs: [], templates: [{
                automationId: automation.id, expectedTemplateVersion: automation.templateVersion,
                templateCiphertext: JSON.stringify(convertedObservation), triggerDefinitionEnvelopes: [],
            }] },
            keyProof: { v: 1, publicKey: privacyKit.encodeBase64(owner.signing.publicKey), ...owner.binding },
        } });

        const app = createTestApp();
        const headers = { 'x-test-user-id': accountId, ...currentCompatibilityHeaders() };
        try {
            registerAutomationV3Routes(app);
            const switched = await app.inject({ method: 'POST', url: '/v1/account/encryption/migrate', headers, payload });
            expect(switched.statusCode, switched.body).toBe(200);
            expect(switched.json()).toMatchObject({ mode: 'e2ee' });
            const stored = await db.automation.findUniqueOrThrow({ where: { id: automation.id } });
            expect(JSON.parse(stored.templateCiphertext)).toEqual(convertedObservation);
            expect(stored.armedWorkflowGrant).toBeNull();

            const review = await app.inject({ method: 'GET', url: `/v3/automations/${automation.id}?dataViewReview=1`, headers });
            expect(review.statusCode, review.body).toBe(200);
            expect(review.json()).toMatchObject({ hostedDataViewDeliveryReview: { kind: 'view_changed' } });

            await runAutomationScheduleWorkerPass({ now: scheduledAt });
            expect(await db.automationRun.findFirst({ where: { automationId: automation.id, scheduledAt } })).toMatchObject({
                state: 'failed', errorCode: 'data_view_revision_invalidated', cloudDataViewRevision: view.revision,
                claimedAt: null, startedAt: null, hostedDataViewDeliveryOutcome: null, dataViewResultCiphertext: null,
            });
        } finally { await app.close(); }
    });

    it("turns off encryption after an idempotent Run now while preserving its occurrence identity", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_WORKFLOWS__ENABLED: "1",
        });
        const owner = await createRecipient("e2ee", 42);
        const accountId = owner.id;
        const machineKey = owner.randomBytes(32);
        const { encryptedDataKey } = await sealAccountRecipientDataKey({
            purpose: "machine", dataKey: machineKey, randomBytes: owner.randomBytes,
            recipient: { kind: "other", recipient: projectVerifiedOtherResourceRecipientV1(owner.enrollment.binding) },
        });
        const metadata = { host: "test-machine" };
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId, active: true, lastActiveAt: new Date(),
            metadata: privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(metadata, machineKey)),
            dataEncryptionKey: privacyKit.decodeBase64(encryptedDataKey),
        } });
        const recipe = createAutomationWorkflowRecipeFixture({ templateVersion: 1, directory: "/repo", prompt: "Check" });
        if (recipe.workflow.t !== "plain") throw new Error("Expected plain Workflow fixture");
        const encryptedWorkflow = { t: "encrypted", c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: "e2ee", accountScopedWriteV2At: null }),
            kind: "automation_template_payload",
            material: { type: "legacy", secret: owner.recoverySecret, contentRoot: deriveAccountContentRootV2(owner.recoverySecret) },
            payload: recipe.workflow.v, randomBytes: owner.randomBytes,
        }) };
        const automation = await db.automation.create({ data: {
            accountId, name: "Run now", enabled: true, targetType: null,
            templateVersion: recipe.templateVersion, templateCiphertext: JSON.stringify({ ...recipe, workflow: encryptedWorkflow }),
            assignments: { create: { machineId: machine.id, enabled: true } },
        } });

        const app = createTestApp();
        const headers = { "x-test-user-id": accountId, ...currentCompatibilityHeaders() };
        try {
            registerAutomationV3Routes(app);
            const started = await app.inject({ method: "POST", url: `/v3/automations/${automation.id}/run-now`,
                headers: { ...headers, "idempotency-key": randomUUID() } });
            expect(started.statusCode, started.body).toBe(200);
            const run = await db.automationRun.findFirstOrThrow({ where: { accountId, automationId: automation.id } });
            expect(run).toMatchObject({ causeKind: "manual", occurrenceKey: expect.any(String) });
            const read = await app.inject({ method: "GET", headers,
                url: "/v1/account/encryption/migrate/automations/inventory?toMode=plain" });
            expect(read.statusCode, read.body).toBe(200);
            const { templates, runs } = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(read.json());
            expect(templates.map(item => item.automationId)).toEqual([automation.id]);
            expect(runs.map(item => [item.runId, item.expectedRunRevision])).toEqual([[run.id, run.revision]]);

            const account = await db.account.findUniqueOrThrow({ where: { id: accountId } });
            const { signingKeyFingerprint, contentKeyFingerprint } = deriveAccountEncryptionMigrationKeyFingerprints(account);
            const payload = {
                toMode: "plain", expectedAccountVersion: account.seq, expectedSettingsVersion: account.settingsVersion,
                expectedSigningKeyFingerprint: signingKeyFingerprint, expectedContentKeyFingerprint: contentKeyFingerprint,
                settingsContent: null, connectedServices: { action: "assert_empty" }, todos: { action: "assert_empty" },
                sessions: { action: "assert_empty" }, artifacts: { action: "assert_empty" }, ...EMPTY_AMENDMENT9_DIRECTIVES,
                machines: { action: "migrate", items: [{
                    machineId: machine.id, expectedMetadataVersion: machine.metadataVersion,
                    expectedDaemonStateVersion: machine.daemonStateVersion, expectedDataEncryptionKey: encryptedDataKey,
                    metadata: encodePlainMachineStoredContent(metadata), daemonState: null, dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
                    contentPublicKeyFingerprint: null,
                }] },
                automations: { action: "migrate",
                    templates: templates.map(item => ({
                        automationId: item.automationId, expectedTemplateVersion: item.expectedTemplateVersion,
                        templateCiphertext: JSON.stringify({ ...recipe, templateVersion: item.expectedTemplateVersion + 1 }),
                        triggerDefinitionEnvelopes: [],
                    })),
                    runs: runs.map(item => ({
                        runId: item.runId, expectedRunRevision: item.expectedRunRevision,
                        executionInputEnvelope: JSON.stringify(recipe.workflow), triggerEvidenceEnvelope: null,
                        occurrenceEvidenceEqualityTag: null, resultEnvelope: null, replyContextEnvelope: null, failureDetailEnvelope: null,
                    })),
                },
            } satisfies AccountEncryptionMigrateRequest;
            const converted = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate", headers, payload });
            expect(converted.statusCode, converted.body).toBe(200);
            expect(converted.json()).toMatchObject({ mode: "plain" });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
                occurrenceKey: run.occurrenceKey, revision: run.revision + 1,
                executionInputEnvelope: JSON.stringify(recipe.workflow),
            });
        } finally { await app.close(); }
    });

    it.each(["complete", "retained", "film", "kept film"] as const)("preserves Workflow Run steps through both conversions and replay with %s history", async (history) => {
        const retainFinished = history === "retained";
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        const owner = await createRecipient("plain", 37);
        const accountId = owner.id;
        const homeId = await getOrCreateServerIdentityId();
        const contentRoot = deriveAccountContentRootV2(owner.recoverySecret);
        const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee",
            material: { type: "legacy", secret: owner.recoverySecret, contentRoot } });
        const targetAccountRecipient = projectVerifiedOtherResourceRecipientV1(owner.enrollment.binding);
        const machineId = randomUUID();
        const runId = randomUUID();
        const rootId = randomUUID();
        const binding = { v: 1 as const, purpose: "invocation_progress" as const, accountId, runId,
            recordId: rootId, sequence: "0", parentRecordId: null, memberOrdinal: "0", attempt: "0" };
        const destinations = ["first", "second"].map(blockId => ({ sourceKey: "$root", blockId, sessionIds: [] }));
        const { progress, destinationWrites } = prepareWorkflowDestinationPublicationV1({ mode: "plain", accountId, runId,
            progress: { kind: "happier.workflow-progress.v1", invocationPath: { blockId: "$root", scope: [] },
                blockKind: "root", logicalInvocationRecordId: rootId, attempt: "0",
                stepProgress: { completed: 2, total: 2, destinations } },
        });
        const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
            definition: { version: 1, defaults: { agentTarget: { kind: "agent",
                identity: { pluginId: "happier.agent.test", localId: "test" } } },
                blocks: destinations.map(({ blockId }) => ({ kind: "step", id: blockId,
                    document: { text: blockId, references: [], attachments: [] }, input: [], result: { kind: "text" } })) },
            context: { source: { kind: "inline" }, inputs: {}, machineId, executionTarget: { kind: "session" },
                workspaceTarget: { project: { machineId, directory: "/repo", checkoutRootPath: "/repo" } },
                origin: { kind: "direct" }, authorization: { principal: { kind: "host" } } },
        });
        const now = new Date();
        await db.automationRun.create({ data: {
            id: runId, accountId, originKind: "direct", causeKind: null, state: "succeeded", workflowCustodyState: "settled",
            scheduledAt: now, dueAt: now, finishedAt: now,
            ...(retainFinished ? { revision: 1, originDeliveryAckRevision: 0 } : {}),
            workflowAcceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId, runId }, acceptedSnapshot: snapshot,
            })),
        } });
        const filmBinding = { v: 1 as const, purpose: "invocation_film" as const, accountId, runId, recordId: rootId };
        const hasFilm = history === "film" || history === "kept film";
        const kept = history === "kept film";
        const movie = Buffer.from("The private film of a failed test");
        const reference = { blobId: randomUUID(), mime: "video/mp4", sizeBytes: movie.length,
            sha256: createHash("sha256").update(movie).digest("hex") };
        const path = workflowRunFileContentPath(accountId, runId, reference.blobId);
        const firstStorageKey = `workflow-runs/${reference.blobId}/${randomUUID()}`;
        const film: WorkflowInvocationFilmV1 = kept
            ? { status: "kept", chapters: [], download: reference }
            : { status: "dropped", reason: "passed" };
        if (kept) {
            const stored = preparePrivateBinaryContent(path, { t: "plain", v: movie.toString("base64") }).stored;
            await privateFiles.writePrivateFile(firstStorageKey, stored);
            await db.workflowRunFile.create({ data: { id: reference.blobId, runId, storageKey: firstStorageKey,
                encryptionMode: "plain", storedSizeBytes: BigInt(stored.byteLength) } });
        }
        await db.workflowRunInvocation.create({ data: {
            id: rootId, runId, sequence: 0n, memberOrdinal: 0n, attempt: 0n, lifecycle: "completed",
            ...(hasFilm ? { filmEnvelope: serializeWorkflowStoredContentEnvelopeV1(
                sealWorkflowInvocationFilmStoredEnvelopeV1({ mode: "plain", binding: filmBinding, film })) } : {}),
            contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: "plain", binding, progress })),
        } });
        await db.workflowRunDestination.createMany({ data: [...destinationWrites].reverse().map(row => ({ rootRecordId: rootId, ...row })) });

        const oldestId = randomUUID();
        const newestId = randomUUID();
        const oldestCheckId = randomUUID();
        const newestCheckId = randomUUID();
        const triggerId = randomUUID();
        const machineTriggerId = randomUUID();
        const brokerRef = { brokerId: randomUUID(), permission: {
            permissionId: randomUUID(), permissionDigest: createHash("sha256").update("saved check approval").digest("base64url"),
        } };
        // Home only parses the permission reference and leaves the private operand and review to their owners.
        const brokerPin = { ...brokerRef, input: { sealedOperand: { keyId: "broker-key", ciphertext: "YQ" } } };
        const observationTemplate = (templateVersion: number, active: boolean, brokerDeliveryReview: string) => JSON.stringify({
            kind: "observationOnly", templateVersion, brokerDelivery: active ? brokerPin : brokerRef, brokerDeliveryReview,
        });
        const check = retainFinished ? await db.automation.create({ data: {
            accountId, name: "Hosted check", targetType: null, enabled: true, cloudJobKind: "data_view_run",
            templateVersion: 1, templateCiphertext: observationTemplate(1, true, "source-review"),
        } }) : null;
        const period = { from: 1000, to: 2000 };
        const failed = { at: 2000, period, outcome: "failed", reason: "private failure detail" };
        const crossed = { at: 3000, period, outcome: "crossed", value: 19, limits: [5, 10] };
        const measuredPayload = { sealed: "retained-observation-state", reading: crossed };
        const scriptReadings = [
            { at: 1000, outcome: "good" as const, value: 29, limits: [24] },
            { at: 2000, outcome: "crossed" as const, value: 19, limits: [24] },
        ];
        const scriptReadingHistory = [
            { runId: newestId, reading: scriptReadings[1]! },
            { runId: oldestId, reading: scriptReadings[0]! },
        ];
        const createTeamReader = async () => {
            const reader = await createRecipient("e2ee", 39);
            const sourceOwner = await db.account.create({ data: { encryptionMode: "plain" } });
            const team = await db.team.create({ data: { name: "Number Check readers" } });
            const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId: sourceOwner.id,
                header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: "workflow-definition.v1" })),
                body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({})),
                dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            } });
            await db.artifactGrant.create({ data: { principalKind: "team", artifactId: artifact.id,
                teamId: team.id, accessLevel: "view", createdByAccountId: sourceOwner.id } });
            await db.teamMembership.createMany({ data: [accountId, reader.id].map(memberId => ({
                teamId: team.id, accountId: memberId, role: "member",
            })) });
            const readerAccount = await db.account.findUniqueOrThrow({ where: { id: reader.id } });
            const { contentKeyFingerprint } = deriveAccountEncryptionMigrationKeyFingerprints(readerAccount);
            if (!contentKeyFingerprint) throw new Error("Missing the Team reader's content key fingerprint");
            const encryption: AvailableAutomationAccountEncryptionV1 = { kind: "available",
                witness: { mode: "e2ee", version: reader.seq, contentKeyFingerprint },
                material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: "e2ee",
                    material: { type: "legacy", secret: reader.recoverySecret, contentRoot: deriveAccountContentRootV2(reader.recoverySecret) } }),
            };
            return { accountId: reader.id, encryption, sourceArtifactId: artifact.id, visibleTeamId: team.id };
        };
        const teamReader = check ? await createTeamReader() : null;
        if (check && teamReader) {
            for (const [id, checkId, createdAt] of [
                [oldestId, oldestCheckId, new Date(1000)], [newestId, newestCheckId, new Date(2000)],
            ] as const) {
                await db.automationRun.create({ data: {
                    id, accountId, linkedAccountId: accountId, automationId: check.id, originKind: "automation",
                    sourceArtifactId: teamReader.sourceArtifactId, visibleTeamId: teamReader.visibleTeamId,
                    triggerId: machineTriggerId, causeKind: "trigger", causeTriggerKind: "schedule", causeTriggerRevision: 1,
                    causeOccurredAt: createdAt, causeScheduledFor: createdAt,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId: machineTriggerId, evidence: { v: 1, kind: "schedule", scheduledFor: createdAt.getTime() },
                    }),
                    state: "succeeded", workflowCustodyState: "settled", startedAt: createdAt,
                    createdAt, finishedAt: createdAt, scheduledAt: createdAt, dueAt: createdAt, revision: 3, originDeliveryAckRevision: 3,
                    workflowAcceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                        mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId, runId: id }, acceptedSnapshot: snapshot,
                    })),
                } });
                const recordId = randomUUID();
                await db.workflowRunInvocation.create({ data: {
                    id: recordId, runId: id, sequence: 0n, memberOrdinal: 0n, attempt: 0n, lifecycle: "completed",
                    contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                        mode: "plain", binding: { ...binding, runId: id, recordId },
                        progress: { kind: "happier.workflow-progress.v1", blockKind: "root", attempt: "0",
                            invocationPath: { blockId: "$root", scope: [] }, logicalInvocationRecordId: recordId,
                            checkReading: scriptReadings[id === oldestId ? 0 : 1] },
                    })),
                } });
                await db.automationRun.create({ data: {
                    id: checkId, accountId, linkedAccountId: accountId, automationId: check.id, originKind: "automation",
                    cloudJobKind: "data_view_run",
                    triggerId, causeKind: "trigger", causeTriggerKind: "schedule", causeTriggerRevision: 1,
                    causeOccurredAt: createdAt, causeScheduledFor: createdAt,
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId, evidence: { v: 1, kind: "schedule", scheduledFor: createdAt.getTime() },
                    }),
                    state: "succeeded", startedAt: createdAt,
                    createdAt, finishedAt: createdAt, scheduledAt: createdAt, dueAt: createdAt,
                } });
            }
            await db.automationRunEvent.createMany({ data: [
                { runId: oldestCheckId, ts: new Date(1000), type: hostedAlertObservationEvent, payload: measuredPayload },
                { runId: newestCheckId, ts: new Date(2000), type: hostedAlertReadingEvent, payload: { reading: failed } },
                { runId: newestCheckId, ts: new Date(3000), type: hostedAlertObservationEvent, payload: measuredPayload },
            ] });
        }
        const readRun = (id: string) => db.automationRun.findUniqueOrThrow({ where: { id } });
        const comparisonRunId = randomUUID();
        const createComparisonRun = (id: string) => db.automationRun.create({ data: {
            id, accountId, originKind: "direct", causeKind: null, state: "succeeded", workflowCustodyState: "settled",
            scheduledAt: now, dueAt: now, finishedAt: now,
            workflowAcceptedSnapshotEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                mode: "plain", binding: { v: 1, purpose: "accepted_snapshot", accountId, runId: id }, acceptedSnapshot: snapshot,
            })),
        } });
        if (!retainFinished) await createComparisonRun(comparisonRunId);

        const readStoredRows = () => db.workflowRunDestination.findMany({ where: { rootRecordId: rootId }, orderBy: { ordinal: "asc" } });
        const encryptionFor = (witness: AutomationAccountCurrentnessWitnessV1): AvailableAutomationAccountEncryptionV1 => {
            if (witness.mode === "plain" && witness.contentKeyFingerprint === null) {
                return { kind: "available", witness: { ...witness, mode: witness.mode, contentKeyFingerprint: null } };
            }
            if (witness.mode === "e2ee" && witness.contentKeyFingerprint !== null) {
                return { kind: "available", witness: { ...witness, mode: witness.mode, contentKeyFingerprint: witness.contentKeyFingerprint }, material };
            }
            throw new Error("Expected the Workflow Run's Account mode and fingerprint to agree");
        };
        const expectReadableProgress = async (mode: "e2ee" | "plain") => {
            const visible = await getWorkflowRun({ accountId, runId });
            const witness = visible.keyCensus.ownerAccountCurrentness;
            const encryption = encryptionFor(witness);
            const resolved = await resolveWorkflowRunDataKeyV1({ encryption, census: visible.keyCensus });
            if (resolved.kind !== "available") throw new Error(resolved.kind);
            expect(resolved.encryption.runCrypto.mode).toBe(mode);
            if (hasFilm) {
                const invocation = await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: rootId } });
                expect(openWorkflowInvocationFilmStoredEnvelopeV1({ ...resolved.encryption.runCrypto, binding: filmBinding,
                    envelope: parseWorkflowStoredContentEnvelopeV1(invocation.filmEnvelope) })).toEqual({ kind: "available", content: film });
                if (kept) {
                    const row = await db.workflowRunFile.findUniqueOrThrow({ where: { id: reference.blobId } });
                    expect(row.encryptionMode).toBe(mode);
                    const bytes = await openPrivateBinaryContent(path, row);
                    if (resolved.encryption.runCrypto.mode === "e2ee") {
                        expect(Buffer.from(bytes)).not.toEqual(movie);
                        expect(Buffer.from(await openAesGcmPayloadWebCrypto(bytes.subarray(1), resolved.encryption.runCrypto.runDataKey))).toEqual(movie);
                    } else expect(Buffer.from(bytes)).toEqual(movie);
                }
            }
            expect(openWorkflowProgressSnapshotV1({ ...resolved.encryption.runCrypto, binding,
                envelope: parseWorkflowStoredContentEnvelopeV1(visible.rootProgress?.contentEnvelope),
                destinationEnvelopes: visible.rootProgress?.destinationEnvelopes,
            })).toEqual({ kind: "available", content: { ...progress, stepProgress: { completed: 2, total: 2, destinations } } });
        };
        await expectReadableProgress("plain");
        const app = createTestApp();
        const headers = { "x-test-user-id": accountId, ...currentCompatibilityHeaders() };
        try {
            registerWorkflowRunStorageRoutes(app);
            const readCheckHistory = async (id = triggerId, readerAccountId = accountId) => {
                const result = await app.inject({ method: "POST", url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                    headers: { ...headers, "x-test-user-id": readerAccountId },
                    payload: { operation: "readings", triggerIds: [id] } });
                expect(result.statusCode, result.body).toBe(200);
                return WorkflowRunReadingsResultV1Schema.parse(result.json()).readingsByTriggerId[id];
            };
            if (check && teamReader) {
                expect(await readCheckHistory(machineTriggerId)).toEqual(scriptReadingHistory);
                expect(await readCheckHistory(machineTriggerId, teamReader.accountId)).toEqual(scriptReadingHistory);
                expect(await readCheckHistory()).toEqual([{ runId: newestCheckId, reading: crossed }, { runId: oldestCheckId, reading: crossed }]);
            }
            for (const toMode of ["e2ee", "plain"] as const) {
                const templates: Array<{ automationId: string; expectedTemplateVersion: number; templateCiphertext: string; triggerDefinitionEnvelopes: [] }> = [];
                if (check) {
                    const { templateVersion } = await db.automation.findUniqueOrThrow({ where: { id: check.id } });
                    templates.push({ automationId: check.id, expectedTemplateVersion: templateVersion,
                        templateCiphertext: observationTemplate(templateVersion + 1, toMode === "e2ee", `review-for-${toMode}`),
                        triggerDefinitionEnvelopes: [] });
                }
                if (retainFinished && toMode === "plain") {
                    const automation = await db.automation.create({ data: {
                        accountId, name: "Workflow lifecycle watcher", targetType: "new_session",
                        templateCiphertext: JSON.stringify({
                            kind: "happier_automation_template_encrypted_v1", payloadCiphertext: "workflow-lifecycle-watcher",
                        }),
                    } });
                    templates.push({
                        automationId: automation.id, expectedTemplateVersion: automation.templateVersion,
                        templateCiphertext: JSON.stringify({
                            kind: "happier_automation_template_plain_v1", payload: { prompt: "Follow up on the Workflow" },
                        }),
                        triggerDefinitionEnvelopes: [],
                    });
                    // This already-admitted Run keeps its finished, already-plain cause.
                    const triggerId = randomUUID();
                    const occurredAt = now.getTime();
                    const evidence = { source: { kind: "workflow_run", runId: oldestId }, condition: "terminal", sourceRevision: 3 } as const;
                    const cause = AutomationRunCauseSchema.parse({
                        kind: "trigger", triggerKind: "runLifecycle", triggerId, triggerRevision: 1, occurredAt, evidence,
                        occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { ...evidence, v: 1, kind: "runLifecycle", occurredAt } }),
                    });
                    await db.automationRun.create({ data: {
                        accountId, linkedAccountId: accountId, automationId: automation.id, originKind: "automation", state: "queued",
                        scheduledAt: now, dueAt: now, ...encodeAutomationRunCause(cause),
                    } });
                }
                const sourceAccount = await db.account.findUniqueOrThrow({ where: { id: accountId } });
                const inventoryUrl = "/v1/account/encryption/migrate/automations/inventory";
                if (retainFinished && toMode === "e2ee") {
                    const legacy = await app.inject({ method: "GET", headers, url: inventoryUrl });
                    expect(legacy.statusCode, legacy.body).toBe(200);
                    const all = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(legacy.json());
                    expect(all.runs.map(run => run.runId).sort()).toEqual([runId, oldestId, newestId].sort());
                    expect(all).not.toHaveProperty("finishedRuns");
                }
                const inventory = await app.inject({ method: "GET", headers,
                    url: hasFilm ? `${inventoryUrl}?runFilms=1`
                        : retainFinished ? `${inventoryUrl}?toMode=${toMode}` : inventoryUrl });
                if (hasFilm) {
                    expect(inventory.json().runs.find((run: { runId: string }) => run.runId === runId)?.workflow.invocations[0])
                        .toHaveProperty("filmEnvelope", (await db.workflowRunInvocation.findUniqueOrThrow({ where: { id: rootId } })).filmEnvelope);
                }
                expect(inventory.statusCode, inventory.body).toBe(200);
                const { runs, finishedRuns } = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(inventory.json());
                expect(runs.map(run => run.runId).sort()).toEqual((retainFinished ? [runId] : [runId, comparisonRunId]).sort());
                const firstSwitch = toMode === "e2ee";
                if (retainFinished) {
                    expect(finishedRuns?.total).toBe(firstSwitch ? 2 : 1);
                    expect(finishedRuns?.items.map(run => run.runId)).toEqual(firstSwitch ? [newestId, oldestId] : [newestId]);
                }
                const selectedFinished = retainFinished && firstSwitch ? finishedRuns!.items.slice(0, 1) : [];
                const retainedFinishedRuns = retainFinished ? { afterRunId: selectedFinished[0]?.runId ?? null,
                    count: finishedRuns!.total - selectedFinished.length } : undefined;
                const replacedFile = kept ? await db.workflowRunFile.findUniqueOrThrow({ where: { id: reference.blobId } }) : null;
                const targets = await Promise.all([...runs, ...selectedFinished].map(async (run) => {
                    const witness = run.workflow!.keyCensus.ownerAccountCurrentness;
                    const converted = await convertWorkflowRunAccountEncryptionV1({ accountId, homeId, run,
                        sourceEncryption: encryptionFor(witness),
                        ...(toMode === "e2ee" ? { targetAccountRecipient, targetContentRoot: contentRoot }
                            : { targetEncryption: { kind: "available" as const,
                                witness: { mode: "plain" as const, version: witness.version + 1, contentKeyFingerprint: null } } }),
                        randomBytes: owner.randomBytes,
                        stageFilm: async ({ source, target }) => {
                            const oldBytes = await openPrivateBinaryContent(path, replacedFile!);
                            const raw = source.mode === "plain" ? oldBytes : await openAesGcmPayloadWebCrypto(oldBytes.subarray(1), source.runDataKey);
                            expect(Buffer.from(raw)).toEqual(movie);
                            const bytes = target.mode === "plain" ? raw : frameSessionDataKeyBundle(await sealAesGcmPayloadWebCrypto(raw, target.runDataKey), 0);
                            const t = target.mode === "plain" ? "plain" : "encrypted";
                            const response = await app.inject({
                                method: "POST",
                                url: bindWorkflowRunFileHttpPathV1(WORKFLOW_RUN_FILE_CONVERSION_HTTP_PATH, runId, reference.blobId),
                                headers: { ...headers, "content-type": WORKFLOW_RUN_FILM_CONTENT_TYPE_V1 },
                                payload: Buffer.concat([encodeBinaryUploadMetadataV1({ t, storedSizeBytes: bytes.length }), bytes]),
                            });
                            expect(response.statusCode, response.body).toBe(200);
                            return { expectedContentSha256: createHash("sha256").update(oldBytes).digest("hex"),
                                content: BinaryBlobAccountEncryptionStageV1Schema.parse(response.json()) };
                        },
                    });
                    return {
                        runId: run.runId, expectedRunRevision: run.expectedRunRevision, resultEnvelope: converted.resultEnvelope,
                        triggerEvidenceEnvelope: null, occurrenceEvidenceEqualityTag: null, executionInputEnvelope: null,
                        replyContextEnvelope: null, failureDetailEnvelope: null, workflow: converted.workflow,
                    };
                }));
                const { signingKeyFingerprint, contentKeyFingerprint } = deriveAccountEncryptionMigrationKeyFingerprints(sourceAccount);
                const unsigned = {
                    toMode, expectedAccountVersion: sourceAccount.seq, expectedSettingsVersion: sourceAccount.settingsVersion,
                    expectedSigningKeyFingerprint: signingKeyFingerprint, expectedContentKeyFingerprint: contentKeyFingerprint,
                    settingsContent: null, artifacts: { action: "assert_empty" as const }, sessions: { action: "assert_empty" as const },
                    connectedServices: { action: "assert_empty" as const }, machines: { action: "assert_empty" as const },
                    todos: { action: "assert_empty" as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
                    automations: { action: "migrate" as const, templates, runs: targets,
                        ...(retainedFinishedRuns ? { retainedFinishedRuns } : {}) },
                };
                const payload = toMode === "e2ee" ? await signRetainedPlainToE2eeRequest(owner, { request: { ...unsigned, keyProof: {
                    v: 1, publicKey: privacyKit.encodeBase64(owner.signing.publicKey), ...owner.binding,
                } } }) : unsigned;
                const request = { method: "POST" as const, url: "/v1/account/encryption/migrate", headers, payload };
                if (kept && toMode === "e2ee") {
                    const legacy = await app.inject({ method: "GET", headers, url: inventoryUrl });
                    expect(legacy.statusCode, legacy.body).toBe(200);
                    const legacyInventory = AccountEncryptionMigrateAutomationsInventoryResponseSchema.parse(legacy.json());
                    const legacyInvocation = legacyInventory.runs.find(run => run.runId === runId)?.workflow?.invocations
                        .find(invocation => invocation.index.id === rootId);
                    expect(legacyInvocation).toBeDefined();
                    expect(legacyInvocation).not.toHaveProperty("filmEnvelope");
                    const legacyPayload = await signRetainedPlainToE2eeRequest(owner, { request: {
                        ...unsigned,
                        automations: { ...unsigned.automations, runs: targets.map(target => ({
                            ...target, workflow: { ...target.workflow, invocations: target.workflow.invocations.map(
                                ({ film: _film, ...invocation }) => invocation),
                            },
                        })) },
                        keyProof: { v: 1, publicKey: privacyKit.encodeBase64(owner.signing.publicKey), ...owner.binding },
                    } });
                    const readState = () => Promise.all([
                        db.account.findUniqueOrThrow({ where: { id: accountId } }),
                        db.automationRun.findMany({ where: { accountId }, orderBy: { id: "asc" } }),
                        db.workflowRunInvocation.findUniqueOrThrow({ where: { id: rootId } }),
                        readStoredRows(),
                        db.workflowRunFile.findMany({ where: { runId } }),
                        privateFiles.readPrivateFile(replacedFile!.storageKey),
                    ]);
                    const before = await readState();
                    const refused = await app.inject({ ...request, payload: legacyPayload });
                    expect(refused.statusCode, refused.body).toBe(400);
                    expect(refused.json()).toEqual({ error: "automations_not_empty" });
                    expect(await readState()).toEqual(before);
                }
                const beforeOldest = retainFinished ? await readRun(oldestId) : null;
                const beforeNewest = retainFinished ? await readRun(newestId) : null;
                if (!retainFinished && toMode === "e2ee") {
                    expect(targets.map(target => target.runId)).toEqual(expect.arrayContaining([runId, comparisonRunId]));
                    const readState = () => Promise.all([
                        readSessionMigrationState(accountId), readStoredRows(),
                        db.automationRun.findMany({ where: { accountId }, orderBy: { id: "asc" } }),
                    ]);
                    const expectRefusal = async (result: { error: string; reason?: string }) => {
                        const before = await readState();
                        const refused = await app.inject(request);
                        expect(refused.statusCode, refused.body).toBe(400);
                        expect(refused.json()).toEqual(result);
                        expect(await readState()).toEqual(before);
                    };
                    const { revision } = await readRun(runId);
                    await db.automationRun.update({ where: { id: runId }, data: { revision: revision + 1 } });
                    const afterChange = await readState();
                    await expectLoggedInventoryRefusal(() => app.inject(request), 'automations.run-revision');
                    expect(await readState()).toEqual(afterChange);
                    await db.automationRun.update({ where: { id: runId }, data: { revision } });

                    const added = await createComparisonRun(randomUUID());
                    await expectRefusal({ error: "invalid-params", reason: "migration_inventory_changed" });
                    await db.automationRun.delete({ where: { id: added.id } });

                    await db.automationRun.delete({ where: { id: comparisonRunId } });
                    await expectRefusal({ error: "invalid-params", reason: "migration_inventory_changed" });
                    await createComparisonRun(comparisonRunId);
                }
                if (retainFinished && toMode === "plain") {
                    const { retainedFinishedRuns: _optIn, ...legacyAutomations } = unsigned.automations;
                    const directives: Extract<AccountEncryptionMigrateAutomationsDirectiveInput, { action: "migrate" }>[] = [
                        legacyAutomations,
                        { ...unsigned.automations, runs: [] },
                        { ...unsigned.automations, retainedFinishedRuns: { afterRunId: null, count: 0 } },
                    ];
                    for (const [index, automations] of directives.entries()) {
                        const refused = await app.inject({ ...request, payload: { ...payload, automations } });
                        expect(refused.statusCode, refused.body).toBe(400);
                        expect(refused.json()).toEqual(index < 2
                            ? { error: "invalid-params", reason: "migration_inventory_changed" }
                            : { error: "automations_not_empty" });
                    }
                    expect((await db.account.findUniqueOrThrow({ where: { id: accountId } })).encryptionMode).toBe("e2ee");
                }
                const response = await app.inject(request);
                expect(response.statusCode, response.body).toBe(200);
                if (check) {
                    const keptCheck = await db.automation.findUniqueOrThrow({ where: { id: check.id } });
                    expect(keptCheck.enabled).toBe(false);
                    expect(JSON.parse(keptCheck.templateCiphertext!)).toEqual({
                        kind: "observationOnly", templateVersion: keptCheck.templateVersion,
                        brokerDelivery: brokerRef, brokerDeliveryReview: `review-for-${toMode}`,
                    });
                }
                if (retainFinished) {
                    expect(await readRun(oldestId)).toEqual(beforeOldest);
                    const newest = await readRun(newestId);
                    if (firstSwitch) {
                        expect(parseWorkflowStoredContentEnvelopeV1(newest.workflowAcceptedSnapshotEnvelope)?.t).toBe("encrypted");
                        expect(newest.originDeliveryAckRevision).toBe(newest.revision);
                        if (!teamReader) throw new Error("Missing the Team reader fixture");
                        for (const reader of [{ accountId, encryption: null }, teamReader]) {
                            const scriptHistory = await readCheckHistory(machineTriggerId, reader.accountId);
                            const [convertedReading, retainedReading] = scriptHistory ?? [];
                            expect.soft(retainedReading, reader.accountId).toEqual(scriptReadingHistory[1]);
                            expect(convertedReading?.runId).toBe(newestId);
                            if (!convertedReading || 'reading' in convertedReading) throw new Error("Missing converted script progress");
                            const { keyCensus: census, rootProgress } = convertedReading;
                            const encryption = reader.encryption ?? encryptionFor(census.ownerAccountCurrentness);
                            const key = await resolveWorkflowRunDataKeyV1({ encryption, census });
                            if (key.kind !== "available") throw new Error(key.kind);
                            const index = rootProgress.index;
                            const looked = openWorkflowProgressSnapshotV1({ ...key.encryption.runCrypto,
                                binding: { ...binding, runId: newestId, recordId: index.id },
                                envelope: parseWorkflowStoredContentEnvelopeV1(rootProgress.contentEnvelope),
                            });
                            expect.soft(looked.kind === "available" ? looked.content.checkReading : null, reader.accountId)
                                .toEqual(scriptReadings[1]);
                        }
                        const retained = { at: crossed.at, period, outcome: crossed.outcome };
                        const stored = await db.automationRunEvent.findMany({
                            where: { runId: { in: [oldestCheckId, newestCheckId] }, type: { in: [hostedAlertObservationEvent, hostedAlertReadingEvent] } },
                            orderBy: { ts: "asc" }, select: { runId: true, payload: true },
                        });
                        expect(stored).toEqual([
                            { runId: oldestCheckId, payload: { ...measuredPayload, reading: retained } },
                            { runId: newestCheckId, payload: { reading: { at: failed.at, period, outcome: failed.outcome } } },
                            { runId: newestCheckId, payload: { ...measuredPayload, reading: retained } },
                        ]);
                        expect(await readCheckHistory()).toEqual([{ runId: newestCheckId, reading: retained }, { runId: oldestCheckId, reading: retained }]);
                    } else {
                        expect(newest).toEqual(beforeNewest);
                        const retained = { at: crossed.at, period, outcome: crossed.outcome };
                        expect(await readCheckHistory()).toEqual([
                            { runId: newestCheckId, reading: retained },
                            { runId: oldestCheckId, reading: retained },
                        ]);
                    }
                    expect((await readRun(runId)).originDeliveryAckRevision).toBe(0);
                }
                const stored = await readStoredRows();
                const tag = toMode === "e2ee" ? "encrypted" : "plain";
                expect(stored.map(row => [row.ordinal, parseWorkflowStoredContentEnvelopeV1(row.contentEnvelope)?.t]))
                    .toEqual([[0, tag], [1, tag]]);
                await expectReadableProgress(toMode);
                if (replacedFile) await expect(privateFiles.readPrivateFile(replacedFile.storageKey)).rejects.toThrow();
                const replay = await app.inject(request);
                expect(replay.statusCode, replay.body).toBe(200);
                expect(replay.json()).toEqual(response.json());
                expect(await readStoredRows()).toEqual(stored);
            }
        } finally { await app.close(); }
    });

    it('converts and replays live Artifacts while a retired blob remains available for deletion retry', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1' });
        const owner = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const liveId = randomUUID();
        const retiredId = randomUUID();
        const blobId = randomUUID();
        const source = { accountId: owner.id, header: Uint8Array.of(2, 3, 4), body: Uint8Array.of(2, 5, 6),
            dataEncryptionKey: Uint8Array.of(3, 4, 5), headerVersion: 1, bodyVersion: 1 };
        const kind = tryDeriveArtifactStoredKindV1({ kind: 'design_work.v1' });
        await db.artifact.create({ data: { ...source, id: liveId, kind } });
        await db.artifact.create({ data: { ...source, id: retiredId, currentBlobId: blobId } });
        const bytes = Buffer.from([7, 8, 9]);
        const prepared = (await prepareArtifactBlobWrite({ accountId: owner.id, artifactId: retiredId,
            blob: { blobId, content: { t: 'encrypted', c: bytes.toString('base64') } } }))!;
        await inTx(async tx => {
            await tx.artifactBlob.create({ data: prepared.row });
            await completeArtifactBlobCandidateCustodyInTx(tx, prepared);
        });

        const app = createTestApp();
        artifactsRoutes(app);
        const headers = { 'x-test-user-id': owner.id, ...currentCompatibilityHeaders() };
        const remove = (accountId = owner.id) => app.inject({ method: 'DELETE', url: '/v1/artifacts/' + retiredId,
            headers: { ...headers, 'x-test-user-id': accountId } });
        const realDelete = privateFiles.deletePrivateFile;
        const deletion = vi.spyOn(privateFiles, 'deletePrivateFile').mockImplementation(async key => {
            if (key === prepared.row.storageKey) throw new Error('Storage unavailable');
            await realDelete(key);
        });
        try {
            expect((await remove()).statusCode).toBe(500);
            const retired = await db.artifact.findUniqueOrThrow({ where: { id: retiredId } });
            expect(retired.deletedAt).toBeInstanceOf(Date);
            const retainedBlob = await db.artifactBlob.findUniqueOrThrow({ where: { id: blobId } });
            const cover = await uploadDesignCoverFixture(app, { artifactId: liveId, headers, key: new Uint8Array(32).fill(42) });
            expect(cover.response.statusCode, cover.response.body).toBe(200);
            expect(cover.response.json()).toEqual({ status: 'saved' });
            const storedCover = await db.artifactBlob.findUniqueOrThrow({ where: { id: cover.blobId } });
            const readCover = () => app.inject({ url: `/v1/artifacts/${liveId}/cover/1`, headers });
            expect((await readCover()).statusCode).toBe(200);
            const inventoryResponse = await app.inject({ url: '/v1/account/encryption/artifacts', headers });
            expect(inventoryResponse.statusCode, inventoryResponse.body).toBe(200);
            const inventory = ArtifactAccountEncryptionMigrationInventoryV1Schema.parse(inventoryResponse.json());
            expect.soft(inventory.items.map(item => item.id)).toEqual([liveId]);
            expect(await db.artifact.findUnique({ where: { id: retiredId } })).toEqual(retired);

            const live = inventory.items.find(item => item.id === liveId)!;
            expect(inventoryResponse.body).not.toContain(cover.blobId);
            const account = await db.account.findUniqueOrThrow({ where: { id: owner.id } });
            const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
            const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers, payload: {
                toMode: 'plain', expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
                expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: account.settingsVersion,
                settingsContent: null, connectedServices: { action: 'assert_empty' }, automations: { action: 'assert_empty' },
                machines: { action: 'assert_empty' }, todos: { action: 'assert_empty' }, sessions: { action: 'assert_empty' },
                ...EMPTY_AMENDMENT9_DIRECTIVES,
                artifacts: { action: 'migrate', items: [{ artifactId: liveId, expectedHeaderVersion: live.headerVersion,
                    expectedBodyVersion: live.bodyVersion, expectedDataEncryptionKey: live.dataEncryptionKey,
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent({ kind: 'design_work.v1', title: 'Current' }),
                    body: encodePlainArtifactStoredContent({ body: 'Content' }), blobs: [], revisions: [], recipientKeyEnvelopes: [] }] },
            } };
            const response = await app.inject(options);
            expect(response.statusCode, response.body).toBe(200);
            const replay = await app.inject(options);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(AccountEncryptionMigrateSuccessResponseSchema.parse(replay.json())).toEqual(
                AccountEncryptionMigrateSuccessResponseSchema.parse(response.json()));
            expect(await db.account.findUnique({ where: { id: owner.id }, select: { encryptionMode: true } })).toEqual({ encryptionMode: 'plain' });

            expect((await readCover()).statusCode).toBe(404);
            expect(await db.artifactBlob.findUnique({ where: { id: cover.blobId } })).toBeNull();
            await expect(privateFiles.readPrivateFile(storedCover.storageKey)).rejects.toMatchObject({ code: 'ENOENT' });

            expect((await remove(other.id)).statusCode).toBe(404);
            expect((await remove()).statusCode).toBe(500);
            expect(await db.artifact.findUnique({ where: { id: retiredId } })).toEqual(retired);
            expect(await db.artifactBlob.findUnique({ where: { id: blobId } })).toEqual(retainedBlob);
            deletion.mockRestore();
            expect((await remove()).statusCode).toBe(200);
            expect(await db.artifact.findUnique({ where: { id: retiredId } })).toBeNull();
            expect(await db.artifactBlob.findUnique({ where: { id: blobId } })).toBeNull();
            await expect(privateFiles.readPrivateFile(retainedBlob.storageKey)).rejects.toMatchObject({ code: 'ENOENT' });
        } finally {
            deletion.mockRestore();
            await app.close();
        }
    });

    it.each(["head", "added_artifact", "removed_artifact", "body", "added_revision", "removed_revision", "document_quota", "account_quota"] as const)("rejects retained Artifact %s without replacing the head or Account mode", async (drift) => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1", HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none" });
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const artifactId = randomUUID();
        const sourceBody = Buffer.from([2, 1, 2]);
        const sourceKey = Buffer.from([3, 4, 5]);
        const createArtifact = (id: string) => db.artifact.create({ data: { id, accountId: account.id,
            header: Buffer.from([2, 3, 4]), body: Buffer.from([2, 5, 6]), headerVersion: 1, bodyVersion: 3,
            dataEncryptionKey: sourceKey, revisions: { create: [{ bodyVersion: 1, body: sourceBody }] } } });
        await createArtifact(artifactId);
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const payload = { toMode: "plain" as const, expectedAccountVersion: account.seq,
            expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
            expectedSettingsVersion: 0, settingsContent: null, connectedServices: { action: "assert_empty" as const },
            automations: { action: "assert_empty" as const }, machines: { action: "assert_empty" as const }, todos: { action: "assert_empty" as const },
            sessions: { action: "assert_empty" as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
            artifacts: { action: "migrate" as const, items: [{ artifactId, expectedHeaderVersion: 1, expectedBodyVersion: 3,
                expectedDataEncryptionKey: privacyKit.encodeBase64(sourceKey), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                recipientKeyEnvelopes: [], blobs: [], header: encodePlainArtifactStoredContent({ title: "Target" }),
                body: encodePlainArtifactStoredContent({ body: "Current" }), revisions: [{ bodyVersion: 1,
                    expectedBody: privacyKit.encodeBase64(sourceBody), body: encodePlainArtifactStoredContent({ body: "Retained" }) }] }] } };
        if (drift === "head") await db.artifact.update({ where: { id: artifactId }, data: { header: Buffer.from([2, 6, 8]), headerVersion: 2 } });
        else if (drift === "added_artifact") await createArtifact(randomUUID());
        else if (drift === "removed_artifact") await db.artifact.delete({ where: { id: artifactId } });
        else if (drift === "body") await db.artifactRevision.update({ where: { artifactId_bodyVersion: { artifactId, bodyVersion: 1 } }, data: { body: Buffer.from([2, 7, 8]) } });
        else if (drift === "added_revision") await db.artifactRevision.create({ data: { artifactId, bodyVersion: 2, body: Buffer.from([2, 9, 10]) } });
        else if (drift === "removed_revision") await db.artifactRevision.delete({ where: { artifactId_bodyVersion: { artifactId, bodyVersion: 1 } } });
        const item = payload.artifacts.items[0]!;
        const headBytes = Buffer.from(item.header, "base64").byteLength + Buffer.from(item.body, "base64").byteLength;
        const convertedDocumentBytes = headBytes + Buffer.from(item.revisions[0]!.body, "base64").byteLength;
        if (drift === "account_quota") {
            const otherArtifactId = randomUUID();
            await createArtifact(otherArtifactId);
            payload.artifacts.items.push({ ...item, artifactId: otherArtifactId });
        }
        // Both byte budgets include the retained physical content.
        // Each Account replacement fits alone; their combined growth does not.
        const limitBytes = drift === "document_quota" ? convertedDocumentBytes - 1 : convertedDocumentBytes * 2 - 1;
        if (drift === "document_quota") process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = String(limitBytes);
        if (drift === "account_quota") process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES = String(limitBytes);
        const before = await db.artifact.findMany({ where: { accountId: account.id }, orderBy: { id: "asc" }, include: { revisions: true } });
        const app = createTestApp();
        try {
            const inject = () => app.inject({ method: "POST", url: "/v1/account/encryption/migrate",
                headers: { "x-test-user-id": account.id, ...currentCompatibilityHeaders() }, payload });
            if (drift === "added_artifact") await expectLoggedInventoryRefusal(inject, 'artifacts.census');
            const response = drift === "added_artifact" ? null : await inject();
            if (response && drift.endsWith("_quota")) {
                expect(response.statusCode, response.body).toBe(413);
                expect(response.json()).toEqual({ error: "quota_exceeded", budget: drift === "account_quota" ? "account" : "document",
                    limitBytes, usedBytes: drift === "account_quota" ? convertedDocumentBytes * 2 : convertedDocumentBytes });
            } else if (response) {
                expect(response.statusCode, response.body).toBe(400);
                expect(response.json()).toEqual({ error: "invalid-params", reason: "migration_inventory_changed" });
            }
            expect(await db.artifact.findMany({ where: { accountId: account.id }, orderBy: { id: "asc" }, include: { revisions: true } })).toEqual(before);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
        } finally { await app.close(); }
    });

    it("allows an over-limit Account to switch to a smaller artifact footprint", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1", HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none" });
        process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES = "1";
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
        const artifactId = randomUUID();
        const sourceBody = Buffer.alloc(1024, 2);
        const sourceKey = Buffer.from([3, 4, 5]);
        await db.artifact.create({ data: { id: artifactId, accountId: account.id,
            header: Buffer.alloc(512, 6), body: sourceBody, headerVersion: 1, bodyVersion: 3,
            dataEncryptionKey: sourceKey, revisions: { create: [{ bodyVersion: 1, body: Buffer.alloc(512, 7) }] } } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const payload = { toMode: "plain" as const, expectedAccountVersion: account.seq,
            expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
            expectedSettingsVersion: 0, settingsContent: null, connectedServices: { action: "assert_empty" as const },
            automations: { action: "assert_empty" as const }, machines: { action: "assert_empty" as const }, todos: { action: "assert_empty" as const },
            sessions: { action: "assert_empty" as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
            artifacts: { action: "migrate" as const, items: [{ artifactId, expectedHeaderVersion: 1, expectedBodyVersion: 3,
                expectedDataEncryptionKey: privacyKit.encodeBase64(sourceKey), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                recipientKeyEnvelopes: [], blobs: [], header: encodePlainArtifactStoredContent({ title: "T" }),
                body: encodePlainArtifactStoredContent({ body: "B" }), revisions: [{ bodyVersion: 1,
                    expectedBody: privacyKit.encodeBase64(Buffer.alloc(512, 7)), body: encodePlainArtifactStoredContent({ body: "R" }) }] }] } };
        const app = createTestApp();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate",
                headers: { "x-test-user-id": account.id, ...currentCompatibilityHeaders() }, payload });
            expect(response.statusCode, response.body).toBe(200);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { encryptionMode: true } })).toEqual({ encryptionMode: "plain" });
        } finally { await app.close(); }
    });

     it("does not charge approval growth to the Account quota, but charges an ordinary document", async () => {
        const run = async (kind: string | null, expectStatus: number) => {
            harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
                HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1", HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "none" });
            process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES = "3";
            const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" } });
            const artifactId = randomUUID();
            const sourceKey = Buffer.from([3, 4, 5]);
            await db.artifact.create({ data: { id: artifactId, accountId: account.id, kind,
                header: Buffer.from([2]), body: Buffer.from([3, 4]), headerVersion: 1, bodyVersion: 3,
                dataEncryptionKey: sourceKey } });
            const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
            const targetHeader = kind === null ? { title: "Document" } : { kind: "approval_request.v1", approvalStatus: "pending" };
            const targetBody = { body: "x".repeat(200) };
            const payload = { toMode: "plain" as const, expectedAccountVersion: account.seq,
                expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                expectedSettingsVersion: 0, settingsContent: null, connectedServices: { action: "assert_empty" as const },
                automations: { action: "assert_empty" as const }, machines: { action: "assert_empty" as const }, todos: { action: "assert_empty" as const },
                sessions: { action: "assert_empty" as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
                artifacts: { action: "migrate" as const, items: [{ artifactId, expectedHeaderVersion: 1, expectedBodyVersion: 3,
                    expectedDataEncryptionKey: privacyKit.encodeBase64(sourceKey), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    recipientKeyEnvelopes: [], blobs: [], header: encodePlainArtifactStoredContent(targetHeader),
                    body: encodePlainArtifactStoredContent(targetBody), revisions: [] }] } };
            const app = createTestApp();
            try {
                const response = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate",
                    headers: { "x-test-user-id": account.id, ...currentCompatibilityHeaders() }, payload });
                expect(response.statusCode, response.body).toBe(expectStatus);
                if (expectStatus === 200) expect(await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { encryptionMode: true } })).toEqual({ encryptionMode: "plain" });
                else expect(response.json()).toMatchObject({ error: "quota_exceeded", budget: "account", limitBytes: 3 });
            } finally { await app.close(); }
        };
        await run(encodeArtifactKindV1({ kind: "other", kindHint: "approval_request.v1" }), 200);
        await run(null, 413);
    });
    it.each(["plain", "e2ee"] as const)("converts current Project Trust atomically without history and replays exact row acknowledgements (%s source)", async (fromMode) => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional", HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1", HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none" });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: {
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)), contentPublicKey: Buffer.from(binding.contentPublicKey, "base64"),
            contentPublicKeySig: Buffer.from(binding.contentPublicKeySig, "base64"), encryptionMode: fromMode, settings: null,
        } }), retained);
        const project = { serverId: "home", projectId: randomUUID() };
        const key = `@happier/account/project-trust/v1/home/${project.projectId}`;
        const value = { project, reviewedEffectDigest: "reviewed-effect", approvedAtMs: 1 };
        const encrypted = { t: "encrypted" as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: "project_setup_trust",
            material: { type: "dataKey", machineKey: new Uint8Array(32).fill(7) }, payload: value, randomBytes: length => new Uint8Array(length).fill(11),
        }) };
        const plain = { t: "plain" as const, v: value };
        const source = fromMode === "plain" ? plain : encrypted;
        const content = fromMode === "plain" ? encrypted : plain;
        const workflowKey = `${key}:workflows`;
        const workflowValue = { project, digestsByPath: { '.happier/workflows/private-build.yaml': 'a'.repeat(64) } };
        const workflowPlain = { t: "plain" as const, v: workflowValue };
        const workflowEncrypted = { t: "encrypted" as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: "project_setup_trust",
            material: { type: "dataKey", machineKey: new Uint8Array(32).fill(7) }, payload: workflowValue, randomBytes: length => new Uint8Array(length).fill(12),
        }) };
        const workflowSource = fromMode === "plain" ? workflowPlain : workflowEncrypted;
        const workflowContent = fromMode === "plain" ? workflowEncrypted : workflowPlain;
        const workflowItem = { purpose: 'workflows' as const, project, expectedRevision: 7, content: workflowContent };
        const tombstoneKey = `${key}-revoked`;
        await db.userKVStore.create({ data: { accountId: account.id, key, version: 3, value: new TextEncoder().encode(JSON.stringify(source)) } });
        await db.userKVStore.create({ data: { accountId: account.id, key: workflowKey, version: 7, value: new TextEncoder().encode(JSON.stringify(workflowSource)) } });
        const tombstone = await db.userKVStore.create({ data: { accountId: account.id, key: tombstoneKey, version: 5, value: null } });
        const toMode = fromMode === "plain" ? "e2ee" as const : "plain" as const;
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const base = { toMode, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: "assert_empty" as const }, automations: { action: "assert_empty" as const }, machines: { action: "assert_empty" as const },
            todos: { action: "assert_empty" as const }, artifacts: { action: "assert_empty" as const }, sessions: { action: "assert_empty" as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
            projectTrust: { items: [{ project, expectedRevision: 3, content }, workflowItem] },
        };
        const buildRequest = async (candidate: typeof base | Omit<typeof base, "projectTrust">) => toMode === "e2ee" ? signRetainedPlainToE2eeRequest(retained, {
            request: { ...candidate, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } },
        }) : candidate;
        const app = createTestApp();
        try {
            const options = { method: "POST" as const, url: "/v1/account/encryption/migrate", headers: { "x-test-user-id": account.id, ...currentCompatibilityHeaders() }, payload: await buildRequest(base) };
            const { projectTrust: _trust, ...missing } = base;
            for (const candidate of [missing, { ...base, projectTrust: { items: [{ project, expectedRevision: 3, content }] } },
                { ...base, projectTrust: { items: [{ project, expectedRevision: 2, content }, workflowItem] } },
                { ...base, projectTrust: { items: [{ project, expectedRevision: 3, content: source }, workflowItem] } }]) {
                expect((await app.inject({ ...options, payload: await buildRequest(candidate) })).statusCode).toBe(400);
                expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).encryptionMode).toBe(fromMode);
                expect((await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key } } })).version).toBe(3);
                expect((await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: workflowKey } } })).version).toBe(7);
            }
            const response = await app.inject(options);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ mode: toMode, projectTrust: { rows: [
                { project, revision: 4, content }, { project, purpose: 'workflows', revision: 8, content: workflowContent },
            ] } });
            const committed = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key } } });
            expect(JSON.parse(new TextDecoder().decode(committed.value!))).toEqual(content);
            const committedWorkflow = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: workflowKey } } });
            expect(JSON.parse(new TextDecoder().decode(committedWorkflow.value!))).toEqual(workflowContent);
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: tombstoneKey } } })).toEqual(tombstone);
            socketEmit.mockClear();
            const replay = await app.inject(options);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(response.json());
            expect(socketEmit).not.toHaveBeenCalled();
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key } } })).toEqual(committed);
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: workflowKey } } })).toEqual(committedWorkflow);
        } finally { await app.close(); }
    });

    it('refuses an omitted guard-only Profile inventory at both Account mode entry points', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1' });
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee', settings: null } });
        const guard = await db.userKVStore.create({ data: { accountId: account.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 12, value: null } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const request = { toMode: 'plain' as const, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const }, machines: { action: 'assert_empty' as const },
            todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES };
        const app = createTestApp();
        try {
            const response = await app.inject({ method: 'POST', url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() }, payload: request });
            expect(response.statusCode, response.body).toBe(400);
            expect(response.json()).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: guard.key } } })).toEqual(guard);
            const admitted = await app.inject({ method: 'POST', url: '/v1/account/encryption/migrate',
                headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() }, payload: { ...request,
                    profileRows: { items: [], expectedReferenceGuardRevision: 12, transferControl: { expectedRevision: 'absent', content: null } } } });
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.json()).toMatchObject({ profileRows: { rows: [], referenceGuardRevision: 12, transferControl: { status: 'absent' } } });
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: guard.key } } })).toEqual(guard);
        } finally { await app.close(); }
    });

    it('requires an explicit retained tombstone-only Profile inventory without a reference guard', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1' });
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee', settings: null } });
        const tombstone = await db.userKVStore.create({ data: { accountId: account.id, key: buildProfilePhysicalKey('retained-tombstone'), version: 12, value: null } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const request = { toMode: 'plain' as const, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const }, machines: { action: 'assert_empty' as const },
            todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES };
        const app = createTestApp();
        try {
            const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() } };
            const omitted = await app.inject({ ...options, payload: request });
            expect(omitted.statusCode, omitted.body).toBe(400);
            expect(omitted.json()).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
            const admitted = await app.inject({ ...options, payload: { ...request, profileRows: { items: [], expectedReferenceGuardRevision: 'absent',
                transferControl: { expectedRevision: 'absent', content: null } } } });
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.json()).toMatchObject({ profileRows: { rows: [{ id: 'retained-tombstone', revision: 12, content: null }],
                referenceGuardRevision: 'absent', transferControl: { status: 'absent' } } });
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: tombstone.key } } })).toEqual(tombstone);
        } finally { await app.close(); }
    });

    it('captures and preserves Provider catalog tombstone revision during mode conversion', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none' });
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee', settings: null } });
        const tombstone = await db.userKVStore.create({ data: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, version: 11, value: null } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const base = { toMode: 'plain' as const, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const }, machines: { action: 'assert_empty' as const },
            todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
        };
        const app = createTestApp();
        const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() } };
        try {
            for (const candidate of [base, { ...base, providerConnections: { expectedRevision: 10, content: null } }]) {
                expect((await app.inject({ ...options, payload: candidate })).statusCode).toBe(400);
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
            }
            const payload = { ...base, providerConnections: { expectedRevision: 11, content: null } };
            const response = await app.inject({ ...options, payload });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().providerConnections).toEqual({ row: { revision: 11, content: null } });
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: tombstone.key } } })).toEqual(tombstone);
            const replay = await app.inject({ ...options, payload });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(response.json());
        } finally { await app.close(); }
    });

    it.each(['plain', 'e2ee'] as const)('converts populated Provider catalog atomically and refuses omitted, stale or mixed coverage (%s source)', async fromMode => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none' });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: { publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: privacyKit.decodeBase64(binding.contentPublicKey), contentPublicKeySig: privacyKit.decodeBase64(binding.contentPublicKeySig),
            encryptionMode: fromMode, settings: null } }), retained);
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
            connections: [{ v: 1, id: 'pc_a', source: { kind: 'contribution', contributionKey: 'plugin/provider' },
                role: 'default', displayName: 'Provider', displayNameMode: 'automatic', revision: 2, createdAt: 1, updatedAt: 2 }],
            connectionTombstones: [{ v: 1, id: 'pc_deleted', contributionKey: null, lastDisplayName: 'Deleted', deletedAt: 3 }],
            accountGrants: [{ v: 1, connectionId: 'pc_a', connectionSecurityFingerprint: 'security', confirmedAt: 1 }],
            machineGrants: [{ v: 1, connectionId: 'pc_a', machineId: 'machine-a', endpointSetFingerprint: 'endpoints', connectionSecurityFingerprint: 'security', confirmedAt: 2 }],
            secretBindingsByConnectionId: { pc_a: { account: { apiKey: formatSharedSavedSecretRefV1('secret-a') },
                byMachineId: { 'machine-a': { apiKey: formatSharedSavedSecretRefV1('secret-b') } } } },
            manualModelsByConnectionId: { pc_a: [{ id: 'model-a', addedAt: 1 }] },
            migration: { v: 1, completedSources: [], pendingCustomProfileIds: ['legacy-profile'], pendingConflicts: [] },
        });
        const toMode = fromMode === 'plain' ? 'e2ee' as const : 'plain' as const;
        const seal = (mode: 'plain' | 'e2ee') => sealProviderConnectionsContentV1({ writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }), catalog, mode,
            material: mode === 'plain' ? null : SESSION_OWNER_MATERIAL, randomBytes: length => new Uint8Array(length).fill(27) });
        await db.userKVStore.create({ data: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, version: 7,
            value: new TextEncoder().encode(JSON.stringify(seal(fromMode))) } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const base = { toMode, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const }, machines: { action: 'assert_empty' as const },
            todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
            providerConnections: { expectedRevision: 7, content: seal(toMode) },
        };
        const buildRequest = async (candidate: typeof base | Omit<typeof base, 'providerConnections'>) => toMode === 'e2ee'
            ? signRetainedPlainToE2eeRequest(retained, {
                request: { ...candidate, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } } }) : candidate;
        const app = createTestApp();
        const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() } };
        const before = await db.userKVStore.findMany({ where: { accountId: account.id } });
        try {
            const { providerConnections: _provider, ...missing } = base;
            for (const candidate of [missing, { ...base, providerConnections: { ...base.providerConnections, expectedRevision: 6 } }]) {
                const response = await app.inject({ ...options, payload: await buildRequest(candidate) });
                expect(response.statusCode, response.body).toBe(400);
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(before);
            }
            // Wrong target mode is strict ingress; it never reaches the transaction.
            const mixed = { ...await buildRequest(base), providerConnections: { ...base.providerConnections, content: seal(fromMode) } };
            expect((await app.inject({ ...options, payload: mixed })).statusCode).toBe(400);
            const payload = await buildRequest(base);
            if (fromMode === 'plain') {
                for (const rawCatalog of [{ ...catalog, futureCredential: { secretRef: 'unclassified-secret' } }]) {
                    const rawContent = { t: 'plain', v: rawCatalog };
                    await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } },
                        data: { value: new TextEncoder().encode(JSON.stringify(rawContent)) } });
                    const incomplete = await db.userKVStore.findMany({ where: { accountId: account.id } });
                    expect((await app.inject({ ...options, payload })).statusCode).toBe(400);
                    expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                    expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(incomplete);
                }
                await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } },
                    data: { value: new TextEncoder().encode(JSON.stringify(seal(fromMode))) } });
            }
            const response = await app.inject({ ...options, payload });
            expect(response.statusCode, response.body).toBe(200);
            const row = response.json().providerConnections.row;
            expect(row.revision).toBe(8);
            expect(openProviderConnectionsContentV1({ mode: toMode, material: toMode === 'plain' ? null : SESSION_OWNER_MATERIAL,
                content: row.content })).toEqual({ status: 'opened', catalog });
            const committed = await db.userKVStore.findMany({ where: { accountId: account.id } });
            const replay = await app.inject({ ...options, payload });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(response.json());
            expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(committed);
            await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } }, data: { version: 9 } });
            expect((await app.inject({ ...options, payload })).statusCode).toBe(400);
        } finally { await app.close(); }
    });

    it.each(['plain', 'e2ee'] as const)('retains harmless Provider stored metadata through signed mode conversion (%s source)', async fromMode => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none' });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: { publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: privacyKit.decodeBase64(binding.contentPublicKey), contentPublicKeySig: privacyKit.decodeBase64(binding.contentPublicKeySig),
            encryptionMode: fromMode, settings: null } }), retained);
        const rawCatalog = { ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, retainedDisplayNote: 'complete retained metadata',
            connections: [{ v: 1, id: 'pc_retained', source: { kind: 'contribution', contributionKey: 'plugin/provider' },
                role: 'default', displayName: 'Provider', displayNameMode: 'automatic', revision: 2, createdAt: 1, updatedAt: 2,
                retainedDisplayNote: 'nested retained metadata' }] };
        const toMode = fromMode === 'plain' ? 'e2ee' as const : 'plain' as const;
        const seal = (mode: 'plain' | 'e2ee'): ProviderConnectionsMigrationContentV1 => mode === 'plain' ? { t: 'plain' as const, v: rawCatalog, retainedEnvelopeLabel: 'older-reader metadata' }
            : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_provider_connections',
                material: SESSION_OWNER_MATERIAL, payload: rawCatalog, randomBytes: length => new Uint8Array(length).fill(27) }), retainedEnvelopeLabel: 'older-reader metadata' };
        await db.userKVStore.create({ data: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, version: 7,
            value: new TextEncoder().encode(JSON.stringify(seal(fromMode))) } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const candidate = { toMode, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const }, machines: { action: 'assert_empty' as const },
            todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
            providerConnections: { expectedRevision: 7, content: seal(toMode) } };
        const payload = toMode === 'e2ee' ? await signRetainedPlainToE2eeRequest(retained, {
            request: { ...candidate, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } } }) : candidate;
        const app = createTestApp();
        const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() }, payload };
        try {
            // Keep the valid payload/ciphertext and CAS basis; only the ORIGINAL envelope has an unknown reference.
            const incompleteSource = { ...seal(fromMode), retainedCredential: { secretRef: formatSharedSavedSecretRefV1('unclassified') } };
            await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } },
                data: { value: new TextEncoder().encode(JSON.stringify(incompleteSource)) } });
            const incompleteRow = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } } });
            const changesBeforeRefusal = await db.accountChange.count({ where: { accountId: account.id } });
            const refused = await app.inject(options);
            expect(refused.statusCode, refused.body).toBe(400);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: incompleteRow.key } } })).toEqual(incompleteRow);
            expect(await db.accountChange.count({ where: { accountId: account.id } })).toBe(changesBeforeRefusal);
            await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } },
                data: { value: new TextEncoder().encode(JSON.stringify(seal(fromMode))) } });
            const response = await app.inject(options);
            expect(response.statusCode, response.body).toBe(200);
            const row = response.json().providerConnections.row;
            expect(row.revision).toBe(8);
            expect(row.content).toMatchObject({ retainedEnvelopeLabel: 'older-reader metadata' });
            const opened = openProviderConnectionsContentV1({ mode: toMode, material: toMode === 'plain' ? null : SESSION_OWNER_MATERIAL,
                content: row.content, admission: 'migration' });
            expect(opened.status).toBe('opened');
            if (opened.status !== 'opened') throw new Error('Missing complete Provider conversion receipt');
            expect(opened.migrationSource.payload).toEqual(rawCatalog);
            const stored = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1 } } });
            expect(JSON.parse(new TextDecoder().decode(stored.value!))).toEqual(row.content);
            const replay = await app.inject(options);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(response.json());
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: stored.key } } })).toEqual(stored);
        } finally { await app.close(); }
    });

    it.each([
        { fromMode: 'plain', receiverKind: 'account' },
        { fromMode: 'e2ee', receiverKind: 'account' },
        { fromMode: 'plain', receiverKind: 'session' },
        { fromMode: 'e2ee', receiverKind: 'session' },
    ] as const)('converts private Follow rules atomically with complete census and exact replay ($fromMode source, $receiverKind receiver)', async ({ fromMode, receiverKind }) => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none' });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: { publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: privacyKit.decodeBase64(binding.contentPublicKey), contentPublicKeySig: privacyKit.decodeBase64(binding.contentPublicKeySig),
            encryptionMode: fromMode, settings: null } }), retained);
        const toMode = fromMode === 'plain' ? 'e2ee' as const : 'plain' as const;
        const definition = SessionFollowRuleDefinitionV1Schema.parse({ v: 1, enabled: true, policy: { preset: 'important' },
            filter: { show: ['sessions', 'runs'], startedBy: ['you'], scope: 'all_accessible', attention: 'any', homeServerIds: ['home'], audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, source: 'all' } });
        // Private definitions remain retained after their receiver is deleted;
        // the Account conversion must still preserve this exact bound identity.
        const receiver = receiverKind === 'account' ? { kind: 'account' as const }
            : { kind: 'session' as const, sessionId: randomUUID() };
        const content = (mode: 'plain' | 'e2ee') => sealSessionFollowRuleContentV1({ writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }), ruleId: 'rule-a', receiver, definition, mode,
            material: mode === 'plain' ? null : SESSION_OWNER_MATERIAL, randomBytes: length => new Uint8Array(length).fill(27) });
        const key = buildSessionFollowRulePhysicalKeyV1('rule-a');
        const originalSources = [{ sourceSessionId: 'source', delivered: { ...SESSION_FOLLOW_ZERO_FRONTIER_V1, transcriptSeq: 3 } }];
        const inception = { createdAt: 50, accountChangeCursor: 0 };
        await db.userKVStore.create({ data: { accountId: account.id, key, version: 9,
            value: new TextEncoder().encode(JSON.stringify({ version: 4, receiver, content: content(fromMode), inception, sources: originalSources })) } });
        const deletedKey = buildSessionFollowRulePhysicalKeyV1('deleted');
        await db.userKVStore.create({ data: { accountId: account.id, key: deletedKey, version: 7, value: null } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const base = { toMode, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const }, machines: { action: 'assert_empty' as const },
            todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES };
        const buildRequest = async (sessionFollowRules?: { items: { ruleId: string; receiver: typeof receiver; expectedVersion: number; content: ReturnType<typeof content> }[] }) => {
            const request = { ...base, ...(sessionFollowRules ? { sessionFollowRules } : {}) };
            return toMode === 'e2ee' ? signRetainedPlainToE2eeRequest(retained, {
                request: { ...request, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } } }) : request;
        };
        const app = createTestApp();
        const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() } };
        const before = await db.userKVStore.findMany({ where: { accountId: account.id } });
        try {
            for (const directive of [undefined, { items: [] }, { items: [{ ruleId: 'rule-a', receiver, expectedVersion: 3, content: content(toMode) }] }]) {
                const refused = await app.inject({ ...options, payload: await buildRequest(directive) });
                expect(refused.statusCode, refused.body).toBe(400);
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(before);
            }
            const payload = await buildRequest({ items: [{ ruleId: 'rule-a', receiver, expectedVersion: 4, content: content(toMode) }] });
            const trigger = `follow_before_mode_${randomUUID().replaceAll('-', '')}`;
            await db.$executeRawUnsafe(`CREATE TRIGGER "${trigger}" BEFORE UPDATE OF "encryptionMode" ON "Account"
                FOR EACH ROW WHEN OLD."id" = ${sqliteString(account.id)} AND NEW."encryptionMode" = ${sqliteString(toMode)}
                AND (SELECT COUNT(*) FROM "UserKVStore" WHERE "accountId" = ${sqliteString(account.id)}
                    AND "key" = ${sqliteString(key)} AND "version" = 10) = 1
                BEGIN SELECT RAISE(ABORT, 'intentional Follow final mode failure'); END`);
            try {
                const refused = await app.inject({ ...options, payload });
                expect(refused.statusCode, refused.body).toBe(500);
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(before);
            } finally { await db.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${trigger}"`); }
            const response = await app.inject({ ...options, payload });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json().sessionFollowRules).toEqual({ rules: [{ ruleId: 'rule-a', receiver, version: 5,
                content: content(toMode), inception, sources: originalSources }] });
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: deletedKey } } })).toMatchObject({ value: null, version: 7 });
            const committed = await db.userKVStore.findMany({ where: { accountId: account.id } });
            const changes = await db.accountChange.findMany({ where: { accountId: account.id } });
            const replay = await app.inject({ ...options, payload });
            expect([replay.statusCode, replay.json()]).toEqual([200, response.json()]);
            expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(committed);
            expect(await db.accountChange.findMany({ where: { accountId: account.id } })).toEqual(changes);
            const committedRule = committed.find(row => row.key === key);
            if (!committedRule?.value) throw new Error('Expected committed private rule');
            const stored = SessionFollowRuleStoredRowV1Schema.parse(JSON.parse(new TextDecoder().decode(committedRule.value)));
            expect(stored.sources).toEqual(originalSources);
            expect(stored.inception).toEqual(inception);
            const progressed = { ...stored, sources: [{ sourceSessionId: 'source', delivered: { ...SESSION_FOLLOW_ZERO_FRONTIER_V1, transcriptSeq: 5 } }] };
            // Actual database CAS models the progress owner's independent, content-free write.
            expect(await db.userKVStore.updateMany({ where: { accountId: account.id, key, version: committedRule.version },
                data: { version: { increment: 1 }, value: new TextEncoder().encode(JSON.stringify(progressed)) } })).toEqual({ count: 1 });
            const afterProgress = await db.userKVStore.findMany({ where: { accountId: account.id } });
            const replayAfterProgress = await app.inject({ ...options, payload });
            expect([replayAfterProgress.statusCode, replayAfterProgress.json()]).toEqual([200, {
                ...response.json(), sessionFollowRules: { rules: [{ ...response.json().sessionFollowRules.rules[0], sources: progressed.sources }] },
            }]);
            expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(afterProgress);
            expect(await db.accountChange.findMany({ where: { accountId: account.id } })).toEqual(changes);
            // A deleted Session receiver cannot be edited; migration/replay above
            // intentionally do not require its current delivery authority.
            if (receiverKind === 'session') return;
            const edited = await setAccountFollowRule({ accountId: account.id, ruleId: 'rule-a',
                authentication: { env: process.env, authority: 'present_user', authenticationEvidence: undefined },
                mutation: { receiver, expectedVersion: 5, content: sealSessionFollowRuleContentV1({ writePolicy: admitAccountWritePolicy({ mode: toMode, accountScopedWriteV2At: null }), ruleId: 'rule-a', receiver,
                    definition: { ...definition, enabled: false }, mode: toMode, material: toMode === 'plain' ? null : SESSION_OWNER_MATERIAL }) } });
            expect(edited.ok).toBe(true);
            const afterEdit = await db.userKVStore.findMany({ where: { accountId: account.id } });
            const refusedReplay = await app.inject({ ...options, payload });
            expect(refusedReplay.statusCode, refusedReplay.body).toBe(400);
            expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(afterEdit);
        } finally { await app.close(); }
    });

    it.each(['plain', 'e2ee'] as const)('converts all five D9 catalogs in one transaction with exact replay and retained tombstones (%s source)', async fromMode => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none' });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: { publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: privacyKit.decodeBase64(binding.contentPublicKey), contentPublicKeySig: privacyKit.decodeBase64(binding.contentPublicKeySig),
            encryptionMode: fromMode, settings: null } }), retained);
        const service = { pluginId: 'happier.connected-account.example', localId: 'cloud' };
        const consumer = { pluginId: 'happier.agent.example', localId: 'coding' };
        const catalogs = [
            { field: 'providerConnections', key: PROVIDER_CONNECTIONS_ACCOUNT_KV_KEY_V1, kind: 'account_provider_connections',
                value: ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
                    connections: [{ v: 1, id: 'pc-retained', source: { kind: 'contribution', contributionKey: 'plugin/provider' },
                        role: 'default', displayName: 'Retained Provider', displayNameMode: 'automatic', revision: 2, createdAt: 1, updatedAt: 2 }],
                    manualModelsByConnectionId: { 'pc-retained': [{ id: 'retained-model', addedAt: 1 }] } }) },
            { field: 'connectedConfigurations', key: '@happier/account/connected-configurations/v1/catalog', kind: 'account_connected_configuration',
                value: { key: 'configurations', value: { v: 1, entries: [{ service, modeId: 'native-api', revision: 'config-1',
                    values: { region: 'eu', adapter: { preserve: true } }, secretRefs: {} }] } } },
            { field: 'connectedPurposes', key: '@happier/account/connected-purposes/v1/catalog', kind: 'account_connected_purposes',
                value: { key: 'purposes', value: { v: 1, bindings: [{ purpose: { consumer, purpose: 'native-api' },
                    target: { kind: 'group', service, groupId: 'pool' } }], teamResourceSelections: [{ purpose: { consumer, purpose: 'model-api' },
                    teamId: 'team', selection: { source: 'team_resource', resourceId: 'resource', deliveryMode: 'brokered' } }] } } },
            { field: 'mcpServerCatalog', key: '@happier/account/mcp/v1/catalog', kind: 'account_mcp_catalog', value: { v: 1,
                servers: [{ id: 'stdio', name: 'stdio', transport: 'stdio', stdio: { command: 'mcp-tool', args: [] }, env: {}, createdAt: 1, updatedAt: 1 }],
                bindings: [{ id: 'binding', serverId: 'stdio', enabled: true, target: { t: 'allMachines' }, createdAt: 1, updatedAt: 1 }] } },
            { field: 'acpCatalog', key: '@happier/account/acp/v1/catalog', kind: 'account_acp_catalog', value: { v: 1,
                definitions: [{ id: 'retained-acp', name: 'retained-acp', title: 'Retained ACP', launch: { kind: 'command', command: 'acp-tool', args: [] }, env: {},
                    capabilities: { supportsLoadSession: true, supportsModes: 'unknown', supportsModels: 'unknown', supportsConfigOptions: 'unknown', promptImageSupport: 'unknown' },
                    createdAt: 1, updatedAt: 2 }] } },
        ] as const;
        const toMode = fromMode === 'plain' ? 'e2ee' as const : 'plain' as const;
        const seal = (catalog: typeof catalogs[number], mode: 'plain' | 'e2ee') => mode === 'plain'
            ? { t: 'plain' as const, v: catalog.value }
            : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: catalog.kind, material: SESSION_OWNER_MATERIAL,
                payload: catalog.value, randomBytes: length => new Uint8Array(length).fill(35) }) };
        for (const catalog of catalogs) await db.userKVStore.create({ data: { accountId: account.id, key: catalog.key,
            version: 7, value: new TextEncoder().encode(JSON.stringify(seal(catalog, fromMode))) } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const base = { toMode, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const }, machines: { action: 'assert_empty' as const },
            todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES };
        const directives = Object.fromEntries(catalogs.map(catalog => [catalog.field, { expectedRevision: 7, content: seal(catalog, toMode) }]));
        const buildRequest = async (candidate: typeof base) => toMode === 'e2ee'
            ? signRetainedPlainToE2eeRequest(retained, {
                request: { ...candidate, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } } }) : candidate;
        const app = createTestApp();
        const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() } };
        const before = await db.userKVStore.findMany({ where: { accountId: account.id } });
        try {
            for (const catalog of catalogs) {
                const omitted = { ...directives }; delete omitted[catalog.field];
                for (const changed of [omitted, { ...directives, [catalog.field]: { expectedRevision: 6, content: seal(catalog, toMode) } },
                    { ...directives, [catalog.field]: { expectedRevision: 7, content: null } }]) {
                    const response = await app.inject({ ...options, payload: await buildRequest({ ...base, ...changed }) });
                    expect(response.statusCode, `${catalog.field}: ${response.body}`).toBe(400);
                    expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                    expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(before);
                }
                // The canonical signer rejects mode-invalid inputs itself. Alter a
                // valid signed request to exercise HTTP admission, not signer setup.
                const wrongModeResponse = await app.inject({ ...options, payload: {
                    ...await buildRequest({ ...base, ...directives }),
                    [catalog.field]: { expectedRevision: 7, content: seal(catalog, fromMode) },
                } });
                expect(wrongModeResponse.statusCode, `${catalog.field}: ${wrongModeResponse.body}`).toBe(400);
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(before);
            }
            const payload = await buildRequest({ ...base, ...directives });
            const response = await app.inject({ ...options, payload });
            expect(response.statusCode, response.body).toBe(200);
            for (const catalog of catalogs) {
                const expected = { revision: 8, content: seal(catalog, toMode) };
                expect(response.json()[catalog.field]).toEqual(catalog.field === 'mcpServerCatalog' ? expected : { row: expected });
            }
            const committed = await db.userKVStore.findMany({ where: { accountId: account.id } });
            const replay = await app.inject({ ...options, payload });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(response.json());
            expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(committed);

            // All five admitted deletions survive the reverse transition without a recreated empty catalog.
            for (const catalog of catalogs) await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: catalog.key } },
                data: { version: 11, value: null } });
            const current = await db.account.findUniqueOrThrow({ where: { id: account.id } });
            const deletedBase = { ...base, toMode: fromMode, expectedAccountVersion: current.seq,
                expectedSettingsVersion: current.settingsVersion,
                ...Object.fromEntries(catalogs.map(catalog => [catalog.field, { expectedRevision: 11, content: null }])) };
            const deletedPayload = fromMode === 'e2ee' ? await signRetainedPlainToE2eeRequest(retained, {
                request: { ...deletedBase, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } } }) : deletedBase;
            const deletedBefore = await db.userKVStore.findMany({ where: { accountId: account.id } });
            const deletedResponse = await app.inject({ ...options, payload: deletedPayload });
            expect(deletedResponse.statusCode, deletedResponse.body).toBe(200);
            for (const catalog of catalogs) {
                const expected = { revision: 11, content: null };
                expect(deletedResponse.json()[catalog.field]).toEqual(catalog.field === 'mcpServerCatalog' ? expected : { row: expected });
            }
            expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(deletedBefore);
        } finally { await app.close(); }
    });

    it.each(['plain', 'e2ee'] as const)('converts all D10 singleton catalogs atomically with exact replay and retained tombstones (%s source)', async fromMode => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1' });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: { publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: privacyKit.decodeBase64(binding.contentPublicKey), contentPublicKeySig: privacyKit.decodeBase64(binding.contentPublicKeySig),
            encryptionMode: fromMode, settings: null } }), retained);
        const catalogs = [
            { field: 'remoteHosts', key: '@happier/account/remote-hosts/v1/catalog', kind: 'account_remote_host_catalog', value: { v: 1,
                hosts: [{ id: 'retained-host', name: 'Build box', ssh: { target: 'builder@localhost', authMode: 'agent' },
                    createdAt: 1, updatedAt: 2, lastUsedAt: null, linkedMachineId: 'exact-machine', linkedRelayProfileId: null }] } },
            { field: 'notificationChannels', key: '@happier/account/notification-channels/v1/catalog', kind: 'account_notification_channels', value: NotificationChannelCatalogRecordV1Schema.parse({ v: 1,
                channels: [{ v: 1, id: 'retained-webhook', kind: 'webhook', enabled: true, url: 'http://localhost:9081/notify', signingSecretRef: null,
                    topics: { ready: true, permissionRequest: false, userActionRequest: true, connectedServiceAccountSwitch: false,
                        connectedServiceQuotaBlocked: false, connectedServiceQuotaRecovered: true, connectedServiceUsage: false }, readyIncludeMessageText: false, requestIncludeMessageText: false }] }) },
            { field: 'connectedPresentation', key: '@happier/account/connected-presentation/v1/catalog', kind: 'account_connected_presentation_catalog', value: { v: 1,
                entries: [{ v: 1, subject: { kind: 'account', account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'default' } }, label: 'Work' }] } },
            { field: 'connectedAcknowledgements', key: '@happier/account/connected-acknowledgements/v1/catalog', kind: 'account_connected_acknowledgement_catalog', value: { v: 1,
                entries: [{ v: 1, subject: { kind: 'warning', warningId: 'installation', scope: { kind: 'machine', machineId: 'exact-machine' } }, acknowledged: false }] } },
        ] as const;
        const toMode = fromMode === 'plain' ? 'e2ee' as const : 'plain' as const;
        const seal = (catalog: typeof catalogs[number], mode: 'plain' | 'e2ee') => mode === 'plain'
            ? { t: 'plain' as const, v: catalog.value }
            : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: catalog.kind, material: SESSION_OWNER_MATERIAL,
                payload: catalog.value, randomBytes: length => new Uint8Array(length).fill(34) }) };
        for (const catalog of catalogs) await db.userKVStore.create({ data: { accountId: account.id, key: catalog.key, version: 7,
            value: new TextEncoder().encode(JSON.stringify(fromMode === 'plain'
                ? { t: 'plain', v: { ...catalog.value, futureCatalogHint: true } } : seal(catalog, fromMode))) } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const base = { toMode, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const }, machines: { action: 'assert_empty' as const },
            todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES };
        const directives = Object.fromEntries(catalogs.map(catalog => [catalog.field, { expectedRevision: 7, content: seal(catalog, toMode) }]));
        const buildRequest = async (candidate: typeof base) => toMode === 'e2ee'
            ? signRetainedPlainToE2eeRequest(retained, {
                request: { ...candidate, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } } }) : candidate;
        const app = createTestApp();
        const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() } };
        const before = await db.userKVStore.findMany({ where: { accountId: account.id } });
        try {
            for (const catalog of catalogs) {
                const omitted = { ...directives }; delete omitted[catalog.field];
                for (const changed of [omitted, { ...directives, [catalog.field]: { expectedRevision: 6, content: seal(catalog, toMode) } },
                    { ...directives, [catalog.field]: { expectedRevision: 7, content: null } }]) {
                    const response = await app.inject({ ...options, payload: await buildRequest({ ...base, ...changed }) });
                    expect(response.statusCode, response.body).toBe(400);
                    expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                    expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(before);
                }
                // Sign a valid target first, then tamper with its envelope to reach HTTP admission.
                const wrongModeResponse = await app.inject({ ...options, payload: {
                    ...await buildRequest({ ...base, ...directives }),
                    [catalog.field]: { expectedRevision: 7, content: seal(catalog, fromMode) },
                } });
                expect(wrongModeResponse.statusCode, wrongModeResponse.body).toBe(400);
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(before);
            }
            const payload = await buildRequest({ ...base, ...directives });
            if (fromMode === 'plain') {
                for (const catalog of catalogs) {
                    const collection = 'hosts' in catalog.value ? 'hosts' : 'channels' in catalog.value ? 'channels' : 'entries';
                    const entries = 'hosts' in catalog.value ? catalog.value.hosts : 'channels' in catalog.value ? catalog.value.channels : catalog.value.entries;
                    await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: catalog.key } }, data: {
                        value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { ...catalog.value, [collection]: [...entries, { malformed: true }] } })) } });
                    const invalidBefore = await db.userKVStore.findMany({ where: { accountId: account.id } });
                    const invalidResponse = await app.inject({ ...options, payload });
                    expect(invalidResponse.statusCode, invalidResponse.body).toBe(400);
                    expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                    expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(invalidBefore);
                    await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: catalog.key } }, data: {
                        value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { ...catalog.value, futureCatalogHint: true } })) } });
                }
            }
            const response = await app.inject({ ...options, payload });
            expect(response.statusCode, response.body).toBe(200);
            for (const catalog of catalogs) expect(response.json()[catalog.field]).toEqual({ revision: 8, content: seal(catalog, toMode) });
            const committed = await db.userKVStore.findMany({ where: { accountId: account.id } });
            const committedAccount = await db.account.findUniqueOrThrow({ where: { id: account.id } });
            const committedChanges = await db.accountChange.findMany({ where: { accountId: account.id }, orderBy: { cursor: 'asc' } });
            const replay = await app.inject({ ...options, payload });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(response.json());
            expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(committed);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(committedAccount);
            expect(await db.accountChange.findMany({ where: { accountId: account.id }, orderBy: { cursor: 'asc' } })).toEqual(committedChanges);
            const changedContent = toMode === 'plain'
                ? { t: 'plain', v: { ...catalogs[0].value, hosts: catalogs[0].value.hosts.map(host => ({ ...host, name: 'Changed after commit' })) } }
                : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: catalogs[0].kind, material: SESSION_OWNER_MATERIAL,
                    payload: catalogs[0].value, randomBytes: length => new Uint8Array(length).fill(35) }) };
            await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: catalogs[0].key } }, data: {
                value: new TextEncoder().encode(JSON.stringify(changedContent)) } });
            const changedPostState = await db.userKVStore.findMany({ where: { accountId: account.id } });
            const divergentReplay = await app.inject({ ...options, payload });
            expect(divergentReplay.statusCode, divergentReplay.body).toBe(400);
            expect(await db.userKVStore.findMany({ where: { accountId: account.id } })).toEqual(changedPostState);
            expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(committedAccount);
            expect(await db.accountChange.findMany({ where: { accountId: account.id }, orderBy: { cursor: 'asc' } })).toEqual(committedChanges);
            // A retained deletion has no content to reseal and keeps its exact revision.
            const deletedRetained = createRetainedAccountKeys();
            const { signing: deletedSigning } = deletedRetained;
            const deletedBinding = createSignedContentKeyBinding(deletedSigning.secretKey);
            const tombstoneAccount = await enrollRetainedAccount(await db.account.create({ data: { publicKey: privacyKit.encodeHex(new Uint8Array(deletedSigning.publicKey)),
                contentPublicKey: privacyKit.decodeBase64(deletedBinding.contentPublicKey), contentPublicKeySig: privacyKit.decodeBase64(deletedBinding.contentPublicKeySig),
                encryptionMode: fromMode, settings: null } }), deletedRetained);
            const tombstoneFingerprints = deriveAccountEncryptionMigrationKeyFingerprints(tombstoneAccount);
            for (const catalog of catalogs) await db.userKVStore.create({ data: { accountId: tombstoneAccount.id, key: catalog.key, version: 11, value: null } });
            const deletedCandidate = { ...base, expectedAccountVersion: tombstoneAccount.seq,
                expectedSigningKeyFingerprint: tombstoneFingerprints.signingKeyFingerprint, expectedContentKeyFingerprint: tombstoneFingerprints.contentKeyFingerprint,
                ...Object.fromEntries(catalogs.map(catalog => [catalog.field, { expectedRevision: 11, content: null }])) };
            const buildDeletedPayload = async (candidate: typeof base) => toMode === 'e2ee'
                ? signRetainedPlainToE2eeRequest(deletedRetained, {
                    request: { ...candidate, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(deletedSigning.publicKey)), ...deletedBinding } } }) : candidate;
            const deletedPayload = await buildDeletedPayload(deletedCandidate);
            const deletedBefore = await db.userKVStore.findMany({ where: { accountId: tombstoneAccount.id } });
            const deletedOptions = { ...options, headers: { ...options.headers, 'x-test-user-id': tombstoneAccount.id } };
            for (const catalog of catalogs) {
                const omitted: typeof deletedCandidate & Partial<Record<typeof catalog.field, unknown>> = { ...deletedCandidate };
                delete omitted[catalog.field];
                for (const candidate of [omitted,
                    { ...deletedCandidate, [catalog.field]: { expectedRevision: 10, content: null } },
                    { ...deletedCandidate, [catalog.field]: { expectedRevision: 11, content: seal(catalog, toMode) } }]) {
                    const rejected = await app.inject({ ...deletedOptions, payload: await buildDeletedPayload(candidate) });
                    expect(rejected.statusCode, rejected.body).toBe(400);
                    expect(await db.account.findUniqueOrThrow({ where: { id: tombstoneAccount.id } })).toEqual(tombstoneAccount);
                    expect(await db.userKVStore.findMany({ where: { accountId: tombstoneAccount.id } })).toEqual(deletedBefore);
                }
            }
            const deletedResponse = await app.inject({ ...options, headers: { ...options.headers, 'x-test-user-id': tombstoneAccount.id }, payload: deletedPayload });
            expect(deletedResponse.statusCode, deletedResponse.body).toBe(200);
            for (const catalog of catalogs) expect(deletedResponse.json()[catalog.field]).toEqual({ revision: 11, content: null });
            expect(await db.userKVStore.findMany({ where: { accountId: tombstoneAccount.id } })).toEqual(deletedBefore);
            expect(await db.accountChange.findMany({ where: { accountId: tombstoneAccount.id,
                entityId: { in: catalogs.map(catalog => catalog.key) } } })).toEqual([]);
            const deletedCommittedAccount = await db.account.findUniqueOrThrow({ where: { id: tombstoneAccount.id } });
            const deletedCommittedChanges = await db.accountChange.findMany({ where: { accountId: tombstoneAccount.id }, orderBy: { cursor: 'asc' } });
            const deletedReplay = await app.inject({ ...deletedOptions, payload: deletedPayload });
            expect(deletedReplay.statusCode, deletedReplay.body).toBe(200);
            expect(deletedReplay.json()).toEqual(deletedResponse.json());
            expect(await db.userKVStore.findMany({ where: { accountId: tombstoneAccount.id } })).toEqual(deletedBefore);
            expect(await db.account.findUniqueOrThrow({ where: { id: tombstoneAccount.id } })).toEqual(deletedCommittedAccount);
            expect(await db.accountChange.findMany({ where: { accountId: tombstoneAccount.id }, orderBy: { cursor: 'asc' } })).toEqual(deletedCommittedChanges);
        } finally { await app.close(); }
    });

    it.each(["e2ee", "plain"] as const)("converts all 257 Profile rows atomically and preserves the reference guard (%s source)", async (fromMode) => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional", HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1", HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none" });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: {
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: privacyKit.decodeBase64(binding.contentPublicKey),
            contentPublicKeySig: privacyKit.decodeBase64(binding.contentPublicKeySig), encryptionMode: fromMode, settings: null,
        } }), retained);
        const toMode = fromMode === 'plain' ? 'e2ee' as const : 'plain' as const;
        const records: ProfileRecordV1[] = Array.from({ length: 257 }, (_, index) => ({
            v: 1, id: `profile-${index}`, definition: { kind: 'artifact', artifactId: `artifact-${index}` },
            enabled: index % 2 === 0, promptStack: [], skillSeeds: [], secretBindings: {},
        }));
        const seal = (record: ProfileRecordV1, mode: 'plain' | 'e2ee') => sealProfileRecordContentV1({
            writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }), record, mode, material: mode === 'plain' ? null : SESSION_OWNER_MATERIAL,
            randomBytes: length => new Uint8Array(length).fill(27),
        });
        await db.userKVStore.createMany({ data: records.map(record => ({
            accountId: account.id, key: buildProfilePhysicalKey(record.id), version: 3,
            value: new TextEncoder().encode(JSON.stringify(seal(record, fromMode))),
        })) });
        const guard = await db.userKVStore.create({ data: { accountId: account.id, key: PROFILE_REFERENCE_GUARD_ACCOUNT_KV_KEY, version: 7, value: null } });
        const tombstone = await db.userKVStore.create({ data: { accountId: account.id, key: buildProfilePhysicalKey('deleted-profile'), version: 9, value: null } });
        const control: ProfileTransferControlV1 = { v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0,
            inventory: records.map(record => ({ kind: 'account_row', id: record.id, revision: 3 })) };
        const sealControl = (mode: 'plain' | 'e2ee') => sealProfileTransferContentV1({ writePolicy: admitAccountWritePolicy({ mode: mode, accountScopedWriteV2At: null }), record: control, mode,
            material: mode === 'plain' ? null : SESSION_OWNER_MATERIAL, randomBytes: length => new Uint8Array(length).fill(31) });
        await db.userKVStore.create({ data: { accountId: account.id, key: PROFILE_TRANSFER_ACCOUNT_KV_KEY, version: 5,
            value: new TextEncoder().encode(JSON.stringify(sealControl(fromMode))) } });
        const ordinaryTombstone = await db.userKVStore.create({ data: { accountId: account.id,
            key: `${PROFILE_TRANSFER_ACCOUNT_KV_KEY}-ordinary-tombstone`, version: 11, value: null } });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const base = { toMode, expectedAccountVersion: account.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const }, machines: { action: 'assert_empty' as const },
            todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES,
            profileRows: { items: records.map(record => ({ id: record.id, expectedRevision: 3, content: seal(record, toMode) })), expectedReferenceGuardRevision: 7,
                transferControl: { expectedRevision: 5, content: sealControl(toMode) } },
        };
        const buildRequest = async (candidate: typeof base | Omit<typeof base, 'profileRows'>) => toMode === 'e2ee' ? signRetainedPlainToE2eeRequest(retained, {
            request: { ...candidate, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } },
        }) : candidate;
        const app = createTestApp();
        const before = await db.userKVStore.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } });
        const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() } };
        try {
            const { profileRows: _profiles, ...missing } = base;
            const invalidCandidates = [missing,
                { ...base, profileRows: { ...base.profileRows, items: base.profileRows.items.slice(1) } },
                { ...base, profileRows: { ...base.profileRows, items: base.profileRows.items.map((item, index) => index === 256 ? { ...item, expectedRevision: 2 } : item) } },
                { ...base, profileRows: { ...base.profileRows, expectedReferenceGuardRevision: 6 } },
                { ...base, profileRows: { ...base.profileRows, transferControl: { ...base.profileRows.transferControl, expectedRevision: 4 } } },
                { ...base, profileRows: { ...base.profileRows, items: base.profileRows.items.map((item, index) => index === 256 ? { ...item, content: seal(records[index]!, fromMode) } : item) } },
                { ...base, profileRows: { ...base.profileRows, transferControl: { expectedRevision: 5, content: sealControl(fromMode) } } },
            ];
            for (const [index, candidate] of invalidCandidates.entries()) {
                const rejected = await app.inject({ ...options, payload: await buildRequest(candidate) });
                expect(rejected.statusCode, rejected.body).toBe(400);
                expect(rejected.json()).toEqual(index < 5 ? { error: 'invalid-params', reason: 'migration_inventory_changed' } : { error: 'invalid-params' });
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(account);
                expect(await db.userKVStore.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } })).toEqual(before);
            }
            const request = { ...options, payload: await buildRequest(base) };
            const response = await app.inject(request);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ mode: toMode, profileRows: { referenceGuardRevision: 7 } });
            expect(response.json().profileRows.transferControl).toMatchObject({ status: 'present', revision: 6 });
            expect(openProfileTransferContentV1({ mode: toMode, material: toMode === 'plain' ? null : SESSION_OWNER_MATERIAL,
                content: response.json().profileRows.transferControl.content })).toEqual({ status: 'opened', record: control });
            const rows = response.json().profileRows.rows;
            expect(rows.filter((row: { content: unknown }) => row.content !== null)).toHaveLength(257);
            for (const record of records) {
                const row = rows.find((candidate: { id: string }) => candidate.id === record.id);
                expect(row.revision).toBe(4);
                expect(openProfileRecordContentV1({ mode: toMode, material: toMode === 'plain' ? null : SESSION_OWNER_MATERIAL, expectedId: record.id, content: row.content })).toEqual({ status: 'opened', record });
            }
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: guard.key } } })).toEqual(guard);
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: tombstone.key } } })).toEqual(tombstone);
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: ordinaryTombstone.key } } })).toEqual(ordinaryTombstone);
            const committed = await db.userKVStore.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } });
            socketEmit.mockClear();
            const replay = await app.inject(request);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(response.json());
            expect(socketEmit).not.toHaveBeenCalled();
            expect(await db.userKVStore.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } })).toEqual(committed);
            await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: guard.key } }, data: { version: 8 } });
            const staleReplay = await app.inject(request);
            expect(staleReplay.statusCode, staleReplay.body).toBe(400);
            expect(staleReplay.json()).toEqual({ error: 'invalid-params', reason: 'migration_inventory_changed' });
        } finally { await app.close(); }
    });

    it.each(["plain", "e2ee"] as const)("reseals Account authoring memory atomically and replays the exact result (%s source)", async (fromMode) => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none",
        });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: {
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: Buffer.from(binding.contentPublicKey, "base64"),
            contentPublicKeySig: Buffer.from(binding.contentPublicKeySig, "base64"),
            encryptionMode: fromMode,
            settings: null,
        } }), retained);
        const key = "lastUsedProfile";
        const physicalKey = `@happier/account/authoring-memory/v1/${key}`;
        const source = fromMode === "plain"
            ? { t: "plain" as const, v: "profile-a" }
            : encryptedAuthoringMemoryContent();
        await db.userKVStore.create({ data: {
            accountId: account.id, key: physicalKey, version: 3,
            value: new TextEncoder().encode(JSON.stringify(source)),
        } });
        const toMode: "plain" | "e2ee" = fromMode === "plain" ? "e2ee" : "plain";
        const content = toMode === "plain"
            ? { t: "plain" as const, v: "profile-a" }
            : encryptedAuthoringMemoryContent();
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const base = {
            toMode,
            expectedAccountVersion: account.seq,
            expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
            expectedSettingsVersion: 0,
            settingsContent: null,
            connectedServices: { action: "assert_empty" as const },
            automations: { action: "assert_empty" as const },
            machines: { action: "assert_empty" as const },
            todos: { action: "assert_empty" as const },
            artifacts: { action: "assert_empty" as const },
            sessions: { action: "assert_empty" as const },
            ...EMPTY_AMENDMENT9_DIRECTIVES,
            authoringMemory: { items: [{ key, expectedRevision: 3, content }] },
        };
        const buildRequest = async (candidate: typeof base | Omit<typeof base, "authoringMemory">) => toMode === "e2ee" ? signRetainedPlainToE2eeRequest(retained, {
            request: { ...candidate, keyProof: {
                v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding,
            } },
        }) : candidate;
        const request = await buildRequest(base);
        const app = createTestApp();
        try {
            const options = {
                method: "POST" as const, url: "/v1/account/encryption/migrate",
                headers: { "x-test-user-id": account.id, ...currentCompatibilityHeaders() },
                payload: request,
            };
            const { authoringMemory: _memory, ...missingInventory } = base;
            for (const invalid of [missingInventory, { ...base, authoringMemory: { items: [] } }, {
                ...base, authoringMemory: { items: [{ key, expectedRevision: 2, content }] },
            }]) {
                const rejected = await app.inject({ ...options, payload: await buildRequest(invalid) });
                expect(rejected.statusCode).toBe(400);
                expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).encryptionMode).toBe(fromMode);
                expect((await db.userKVStore.findUniqueOrThrow({ where: {
                    accountId_key: { accountId: account.id, key: physicalKey },
                } })).version).toBe(3);
            }
            const wrongMode = await app.inject({ ...options, payload: await buildRequest({
                ...base, authoringMemory: { items: [{ key, expectedRevision: 3, content: source }] },
            }) });
            expect(wrongMode.statusCode).toBe(400);
            // A stored source envelope inconsistent with the persisted mode
            // must not be silently overwritten as part of a mode transition.
            await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: physicalKey } },
                data: { value: new TextEncoder().encode(JSON.stringify(content)) },
            });
            const corruptSource = await app.inject(options);
            expect(corruptSource.statusCode).toBe(400);
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).encryptionMode).toBe(fromMode);
            await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: physicalKey } },
                data: { value: new TextEncoder().encode(JSON.stringify(source)) },
            });
            const response = await app.inject(options);
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ mode: toMode, authoringMemory: {
                rows: [{ key, revision: 4, content }],
            } });
            const committed = await db.userKVStore.findUniqueOrThrow({ where: {
                accountId_key: { accountId: account.id, key: physicalKey },
            } });
            expect(JSON.parse(new TextDecoder().decode(committed.value!))).toEqual(content);
            expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).encryptionMode).toBe(toMode);
            socketEmit.mockClear();
            const replay = await app.inject(options);
            expect(replay.statusCode).toBe(200);
            expect(replay.json()).toEqual(response.json());
            expect(socketEmit).not.toHaveBeenCalled();
            expect(await db.userKVStore.findUniqueOrThrow({ where: {
                accountId_key: { accountId: account.id, key: physicalKey },
            } })).toEqual(committed);
        } finally {
            await app.close();
        }
    });

    it.each(['plain', 'e2ee'] as const)('converts populated workspace execution config, requires complete inventory and replays exact acknowledgement (%s source)', async (fromMode) => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1',
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none',
        });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: {
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: privacyKit.decodeBase64(binding.contentPublicKey),
            contentPublicKeySig: privacyKit.decodeBase64(binding.contentPublicKeySig),
            encryptionMode: fromMode, settings: null,
        } }), retained);
        const rowId = buildWorkspaceExecutionConfigRowIdV1({ serverId: 'home-a', refId: 'checkout-a' });
        const key = buildWorkspaceExecutionConfigPhysicalKeyV1(rowId);
        const deletedKey = buildWorkspaceExecutionConfigPhysicalKeyV1(buildWorkspaceExecutionConfigRowIdV1({ serverId: 'home-a', refId: 'checkout-deleted' }));
        const value = {
            enabled: true as const, destination: { kind: 'machine' as const, machineId: 'worker-a' },
            unavailable: 'fail' as const, allowAdHoc: true, scriptOverrides: { build: 'workers' as const },
            services: {
                web: { runsOn: { kind: 'primary' as const }, unavailable: 'fail' as const },
                api: { runsOn: { kind: 'workers' as const, destination: { kind: 'pool' as const, poolId: '12345678-1234-4234-8234-123456789abc', selection: 'automatic' as const } }, unavailable: 'primary' as const },
            },
        };
        const plainContent: WorkspaceExecutionConfigContentV1 = { t: 'plain', v: value };
        const encryptedContent: WorkspaceExecutionConfigContentV1 = { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'workspace_execution_config', material: SESSION_OWNER_MATERIAL, payload: { rowId, value },
            randomBytes: length => new Uint8Array(length).fill(31),
        }) };
        const source = fromMode === 'plain' ? plainContent : encryptedContent;
        const content = fromMode === 'plain' ? encryptedContent : plainContent;
        const toMode = fromMode === 'plain' ? 'e2ee' as const : 'plain' as const;
        await db.userKVStore.createMany({ data: [
            { accountId: account.id, key, version: 7, value: new TextEncoder().encode(JSON.stringify(source)) },
            { accountId: account.id, key: deletedKey, version: 8, value: null },
        ] });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(account);
        const base = {
            toMode, expectedAccountVersion: account.seq,
            expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
            expectedSettingsVersion: 0, settingsContent: null,
            connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const },
            machines: { action: 'assert_empty' as const }, todos: { action: 'assert_empty' as const },
            artifacts: { action: 'assert_empty' as const }, sessions: { action: 'assert_empty' as const },
            ...EMPTY_AMENDMENT9_DIRECTIVES,
            workspaceExecutionConfig: { items: [{ rowId, expectedRevision: 7, content }] },
        };
        const buildRequest = async (candidate: typeof base | Omit<typeof base, 'workspaceExecutionConfig'>) => toMode === 'e2ee' ? signRetainedPlainToE2eeRequest(retained, {
            request: { ...candidate, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } },
        }) : candidate;
        const app = createTestApp();
        try {
            const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() }, payload: await buildRequest(base) };
            const { workspaceExecutionConfig: _config, ...missingInventory } = base;
            for (const invalid of [missingInventory, { ...base, workspaceExecutionConfig: { items: [] } }, {
                ...base, workspaceExecutionConfig: { items: [{ rowId, expectedRevision: 6, content }] },
            }, { ...base, workspaceExecutionConfig: { items: [{ rowId, expectedRevision: 7, content: source }] } }]) {
                expect((await app.inject({ ...options, payload: await buildRequest(invalid) })).statusCode).toBe(400);
                expect((await db.account.findUniqueOrThrow({ where: { id: account.id } })).encryptionMode).toBe(fromMode);
                expect((await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key } } })).version).toBe(7);
            }
            const response = await app.inject(options);
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ mode: toMode, workspaceExecutionConfig: { rows: [{ rowId, revision: 8, content }] } });
            const committed = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key } } });
            expect(JSON.parse(new TextDecoder().decode(committed.value!))).toEqual(content);
            expect((await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: deletedKey } } }))).toMatchObject({ version: 8, value: null });
            socketEmit.mockClear();
            expect((await app.inject(options)).json()).toEqual(response.json());
            expect(socketEmit).not.toHaveBeenCalled();
            expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key } } })).toEqual(committed);
        } finally { await app.close(); }
    });

    it('converts every private Project row family and preserves tombstones across Plain to E2EE to Plain', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: '1', HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: 'none' });
        const retained = createRetainedAccountKeys();
        const { signing } = retained;
        const binding = createSignedContentKeyBinding(signing.secretKey);
        const account = await enrollRetainedAccount(await db.account.create({ data: { encryptionMode: 'plain', settings: null,
            publicKey: privacyKit.encodeHex(new Uint8Array(signing.publicKey)),
            contentPublicKey: Buffer.from(binding.contentPublicKey, 'base64'), contentPublicKeySig: Buffer.from(binding.contentPublicKeySig, 'base64') } }), retained);
        const payloads: ProjectAccountRowPayloadV1[] = [
            { key: { kind: 'workspace-ref', serverId: 'home', id: 'ref' }, value: { id: 'ref', serverId: 'home', machineId: 'machine', rootPath: '/repo', createdAtMs: 1 } },
            { key: { kind: 'workspace-ref', serverId: 'home', id: 'ref-target' }, value: { id: 'ref-target', serverId: 'home', machineId: 'machine-target', rootPath: '/repo-target', createdAtMs: 2 } },
            { key: { kind: 'relationship-graph' }, value: { relationships: [{ v: 1, relationshipId: 'relationship', controllerMachineId: 'machine',
                alphaWorkspaceRefId: 'ref', betaWorkspaceRefId: 'ref-target', mode: 'keep_synced', enabled: true, createdAtMs: 3, updatedAtMs: 4,
                contentPolicy: { v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [],
                    policyDigest: computeWorkspaceSyncPolicyDigest({ v: 1, selection: 'all_files', extraIgnorePatterns: [], extraIncludePatterns: [] }) } }] } },
            { key: { kind: 'project-organization', serverId: 'home', projectKey: 'project' }, value: { hidden: true, pinned: true } },
        ];
        const authoringSession = { serverId: 'authoring-home', sessionId: 'authoring-session' };
        for (const payload of payloads) await db.userKVStore.create({ data: { accountId: account.id,
            key: buildProjectAccountRowPhysicalKeyV1(payload.key), version: 3, value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: payload,
                ...(payload.key.kind === 'workspace-ref' ? { authoringSession } : {}) })) } });
        const tombstoneKey = buildProjectAccountRowPhysicalKeyV1({ kind: 'workspace-ref', serverId: 'home', id: 'deleted' });
        await db.userKVStore.create({ data: { accountId: account.id, key: tombstoneKey, version: 9, value: null } });
        const recencyKey = buildProjectLastOpenedMemoryKeyV1({ serverId: 'home', projectKey: 'project' });
        const recencyPhysicalKey = `@happier/account/authoring-memory/v1/${recencyKey}`;
        const recencyTombstoneKey = `@happier/account/authoring-memory/v1/${buildProjectLastOpenedMemoryKeyV1({ serverId: 'home', projectKey: 'deleted-project' })}`;
        await db.userKVStore.create({ data: { accountId: account.id, key: recencyPhysicalKey, version: 6, value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: 123 })) } });
        await db.userKVStore.create({ data: { accountId: account.id, key: recencyTombstoneKey, version: 12, value: null } });
        const app = createTestApp();
        try {
            for (const toMode of ['e2ee', 'plain'] as const) {
                const current = await db.account.findUniqueOrThrow({ where: { id: account.id } });
                const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(current);
                const items = payloads.map(payload => ({ key: payload.key, expectedRevision: toMode === 'e2ee' ? 3 : 4,
                    content: toMode === 'plain' ? { t: 'plain' as const, v: payload } : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        kind: 'project_account_row', material: SESSION_OWNER_MATERIAL, payload, randomBytes: length => new Uint8Array(length).fill(31),
                    }) } }));
                const recencyItem = { key: recencyKey, expectedRevision: toMode === 'e2ee' ? 6 : 7,
                    content: toMode === 'plain' ? { t: 'plain' as const, v: 123 } : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
                        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                        kind: 'authoring_memory', material: SESSION_OWNER_MATERIAL, payload: { key: recencyKey, value: 123 }, randomBytes: length => new Uint8Array(length).fill(32),
                    }) } };
                const base = { toMode, expectedAccountVersion: current.seq, expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
                    expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint, expectedSettingsVersion: current.settingsVersion, settingsContent: null,
                    connectedServices: { action: 'assert_empty' as const }, automations: { action: 'assert_empty' as const },
                    machines: { action: 'assert_empty' as const }, todos: { action: 'assert_empty' as const }, artifacts: { action: 'assert_empty' as const },
                    sessions: { action: 'assert_empty' as const }, ...EMPTY_AMENDMENT9_DIRECTIVES, authoringMemory: { items: [recencyItem] } };
                const build = async (projectRows?: { items: typeof items }) => {
                    const candidate = { ...base, ...(projectRows ? { projectRows } : {}) };
                    return toMode === 'e2ee' ? signRetainedPlainToE2eeRequest(retained, {
                        request: { ...candidate, keyProof: { v: 1, publicKey: privacyKit.encodeBase64(new Uint8Array(signing.publicKey)), ...binding } } }) : candidate;
                };
                const options = { method: 'POST' as const, url: '/v1/account/encryption/migrate', headers: { 'x-test-user-id': account.id, ...currentCompatibilityHeaders() } };
                const before = await db.userKVStore.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } });
                for (const incomplete of [undefined, { items: items.slice(1) }, { items: items.map(item => ({ ...item, expectedRevision: 1 })) }]) {
                    expect((await app.inject({ ...options, payload: await build(incomplete) })).statusCode).toBe(400);
                    expect(await db.userKVStore.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } })).toEqual(before);
                    expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(current);
                }
                const firstPhysicalKey = buildProjectAccountRowPhysicalKeyV1(payloads[0]!.key);
                const firstBefore = before.find(row => row.key === firstPhysicalKey)!;
                if (toMode === 'e2ee') {
                    const captured = await build({ items });
                    const where = { accountId_key: { accountId: account.id, key: firstPhysicalKey } };
                    await db.userKVStore.update({ where, data: { version: { increment: 1 } } });
                    await expectLoggedInventoryRefusal(() => app.inject({ ...options, payload: captured }), 'project_rows.revision');
                    await db.userKVStore.update({ where, data: { version: firstBefore.version } });
                }
                await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: firstPhysicalKey } },
                    data: { value: new TextEncoder().encode(JSON.stringify(items[0]!.content)) } });
                const mixed = await app.inject({ ...options, payload: await build({ items }) });
                expect(mixed.statusCode).toBe(400);
                expect(await db.account.findUniqueOrThrow({ where: { id: account.id } })).toEqual(current);
                expect((await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: firstPhysicalKey } } })).version).toBe(firstBefore.version);
                await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: firstPhysicalKey } }, data: { value: firstBefore.value } });
                const response = await app.inject({ ...options, payload: await build({ items }) });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ mode: toMode });
                expect(response.json().projectRows.rows).toHaveLength(items.length);
                expect(response.json().projectRows.rows).toEqual(expect.arrayContaining(items.map(item => ({ key: item.key, revision: item.expectedRevision + 1, content: item.content }))));
                expect(response.json()).toMatchObject({ authoringMemory: { rows: [{ key: recencyKey, revision: recencyItem.expectedRevision + 1, content: recencyItem.content }] } });
                const replay = await app.inject({ ...options, payload: await build({ items }) });
                expect(replay.json()).toEqual(response.json());
                expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: tombstoneKey } } })).toMatchObject({ version: 9, value: null });
                expect(await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: recencyTombstoneKey } } })).toMatchObject({ version: 12, value: null });
            }
            for (const payload of payloads) {
                const row = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: buildProjectAccountRowPhysicalKeyV1(payload.key) } } });
                expect(row.version).toBe(5);
                expect(JSON.parse(new TextDecoder().decode(row.value!))).toEqual({ t: 'plain', v: payload,
                    ...(payload.key.kind === 'workspace-ref' ? { authoringSession } : {}) });
            }
            const recency = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: recencyPhysicalKey } } });
            expect(recency.version).toBe(8);
            expect(JSON.parse(new TextDecoder().decode(recency.value!))).toEqual({ t: 'plain', v: 123 });
        } finally { await app.close(); }
    });

    it("enrolls a keyed Plain Account that was created without a PQ enrollment as part of its first E2EE conversion", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        const keys = createRetainedAccountKeys();
        const binding = createSignedContentKeyBinding(keys.signing.secretKey);
        const identity = { publicKey: privacyKit.encodeHex(new Uint8Array(keys.signing.publicKey)),
            contentPublicKey: privacyKit.decodeBase64(binding.contentPublicKey),
            contentPublicKeySig: privacyKit.decodeBase64(binding.contentPublicKeySig) };
        const account = await db.account.create({ data: { encryptionMode: "plain", settingsVersion: 0, ...identity },
            select: { id: true, seq: true } });
        const homeId = await getOrCreateServerIdentityId();
        const enrollmentFor = async (recoverySecret: Uint8Array) => createFirstAccountPqEnrollmentFromRecoverySecretV1({
            accountId: account.id, homeId, recoverySecret, randomBytes: keys.randomBytes });
        const fingerprints = deriveAccountEncryptionMigrationKeyFingerprints(identity);
        const requestFor = (targetAccountRecipient: AccountPqEnrollmentV1) => signPlainToE2eeRequest({
            accountId: account.id, signingSecretKey: keys.signing.secretKey,
            request: { toMode: "e2ee", expectedAccountVersion: account.seq,
                expectedSigningKeyFingerprint: fingerprints.signingKeyFingerprint,
                expectedContentKeyFingerprint: fingerprints.contentKeyFingerprint,
                expectedSettingsVersion: 0, settingsContent: null,
                connectedServices: { action: "assert_empty" }, automations: { action: "assert_empty" },
                machines: { action: "assert_empty" }, todos: { action: "assert_empty" },
                artifacts: { action: "assert_empty" }, sessions: { action: "assert_empty" },
                ...EMPTY_AMENDMENT9_DIRECTIVES, targetAccountRecipient,
                keyProof: { v: 1, publicKey: privacyKit.encodeBase64(keys.signing.publicKey), ...binding } },
        });
        const readState = () => db.account.findUniqueOrThrow({ where: { id: account.id },
            select: { encryptionMode: true, pqSigningPublicKey: true, xWingContentPublicKey: true } });
        const app = createTestApp();
        await app.ready();
        try {
            const post = (payload: AccountEncryptionMigrateRequest) => app.inject({ method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: { "content-type": "application/json", "x-test-user-id": account.id, ...currentCompatibilityHeaders() }, payload });
            // A candidate proven by another key never enrolls the Account.
            const foreign = await post(requestFor(await enrollmentFor(createRetainedAccountKeys().recoverySecret)));
            expect(foreign.statusCode, foreign.body).toBe(400);
            expect(await readState()).toEqual({ encryptionMode: "plain", pqSigningPublicKey: null, xWingContentPublicKey: null });
            // A predecessor reader cannot be enrolled by a first-time proof that omits it.
            const predecessor = await db.machine.create({ data: { id: `predecessor-${account.id}`, accountId: account.id,
                metadata: "opaque", active: false, installationKeyIsPredecessor: true } });
            const withReader = await post(requestFor(await enrollmentFor(keys.recoverySecret)));
            expect(withReader.statusCode, withReader.body).toBe(400);
            expect(await readState()).toEqual({ encryptionMode: "plain", pqSigningPublicKey: null, xWingContentPublicKey: null });
            await db.machine.delete({ where: { id: predecessor.id } });
            const enrollment = await enrollmentFor(keys.recoverySecret);
            const response = await post(requestFor(enrollment));
            expect(response.statusCode, response.body).toBe(200);
            expect(AccountEncryptionMigrateSuccessResponseSchema.parse(response.json()).mode).toBe("e2ee");
            expect(await readState()).toEqual({ encryptionMode: "e2ee",
                pqSigningPublicKey: privacyKit.decodeBase64(enrollment.binding.mlDsa65Pk, "base64url"),
                xWingContentPublicKey: privacyKit.decodeBase64(enrollment.binding.xWingDraft11Pk, "base64url") });
        } finally {
            await app.close();
        }
    });

    it("migrates the complete active and archived layout-1 Session inventory before the Account mode", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST:
                "none",
        });
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
                settings: "ciphertext",
                settingsVersion: 4,
            },
            select: {
                id: true,
                seq: true,
                publicKey: true,
                contentPublicKey: true,
            },
        });
        const sourceOwnerMetadata =
            sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                material: SESSION_OWNER_MATERIAL,
                ownerMetadata: { v: 1 },
                randomBytes: (length) =>
                    new Uint8Array(length).fill(17),
            });
        const targetOwnerMetadata =
            createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 });
        const archivedAt = new Date(1_700_000_000_000);
        const sessions = await Promise.all([
            db.session.create({
                data: {
                    accountId: account.id,
                    tag: "active-layout-1",
                    metadata: "active-shared-bytes",
                    metadataVersion: 5,
                    metadataLayoutVersion: 1,
                    ownerMetadata:
                        encodeSessionOwnerMetadataEnvelopeV1(
                            sourceOwnerMetadata,
                        ),
                    agentState: "active-agent-bytes",
                    agentStateVersion: 6,
                    archivedAt: null,
                },
            }),
            db.session.create({
                data: {
                    accountId: account.id,
                    tag: "archived-layout-1",
                    metadata: "archived-shared-bytes",
                    metadataVersion: 7,
                    metadataLayoutVersion: 1,
                    ownerMetadata:
                        encodeSessionOwnerMetadataEnvelopeV1(
                            sourceOwnerMetadata,
                        ),
                    agentState: "archived-agent-bytes",
                    agentStateVersion: 8,
                    archivedAt,
                },
            }),
        ]);
        const sharedRecipient = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        await Promise.all(sessions.map((session) =>
            db.sessionGrant.create({
                data: { principalKind: 'account',
                    sessionId: session.id,
                    createdByAccountId: account.id,
                    accountId:
                        sharedRecipient.id,
                    accessLevel: "view",
                },
            })
        ));
        const ownerSocketId = "migration-owner-socket";
        eventRouter.setIo({
            to: ioTo,
            in: vi.fn().mockReturnValue({
                fetchSockets: async () => [{
                    id: ownerSocketId,
                    data: {
                        userId: account.id,
                        clientType: "user-scoped",
                        authAuthority: "present_user",
                        authTokenAuthenticationEvidence: undefined,
                    },
                }],
            }),
        } as unknown as Parameters<typeof eventRouter.setIo>[0]);
        const app = createTestApp();
        await app.ready();

        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    ...buildAccountStoredContentCompatibilityHttpHeadersV1(
                        CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
                    ),
                },
                payload: {
                    toMode: "plain",
                    expectedAccountVersion: account.seq,
                    expectedSigningKeyFingerprint:
                        deriveAccountEncryptionMigrationKeyFingerprints(
                            account,
                        ).signingKeyFingerprint,
                    expectedContentKeyFingerprint:
                        deriveAccountEncryptionMigrationKeyFingerprints(
                            account,
                        ).contentKeyFingerprint,
                    expectedSettingsVersion: 4,
                    settingsContent: {
                        t: "plain",
                        v: { schemaVersion: 2 },
                    },
                    connectedServices: { action: "assert_empty" },
                    automations: { action: "assert_empty" },
                    machines: { action: "assert_empty" },
                    todos: { action: "assert_empty" },
                    artifacts: { action: "assert_empty" },
                    sessions: {
                        action: "migrate",
                        items: sessions.map((session) => ({
                            sessionId: session.id,
                            expectedMetadataLayoutVersion: 1,
                            expectedOwnerMetadata:
                                sourceOwnerMetadata,
                            ownerMetadata: targetOwnerMetadata,
                        })),
                    },
                    ...EMPTY_AMENDMENT9_DIRECTIVES,
                },
            });

            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({
                success: true,
                mode: "plain",
                settingsVersion: 5,
            });
            await expect(db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: {
                    encryptionMode: true,
                    settingsVersion: true,
                },
            })).resolves.toEqual({
                encryptionMode: "plain",
                settingsVersion: 5,
            });
            await expect(db.session.findMany({
                where: { accountId: account.id },
                orderBy: { tag: "asc" },
                select: {
                    tag: true,
                    metadata: true,
                    metadataVersion: true,
                    metadataLayoutVersion: true,
                    ownerMetadata: true,
                    agentState: true,
                    agentStateVersion: true,
                    archivedAt: true,
                },
            })).resolves.toEqual([
                {
                    tag: "active-layout-1",
                    metadata: "active-shared-bytes",
                    metadataVersion: 5,
                    metadataLayoutVersion: 1,
                    ownerMetadata:
                        encodeSessionOwnerMetadataEnvelopeV1(
                            targetOwnerMetadata,
                        ),
                    agentState: "active-agent-bytes",
                    agentStateVersion: 6,
                    archivedAt: null,
                },
                {
                    tag: "archived-layout-1",
                    metadata: "archived-shared-bytes",
                    metadataVersion: 7,
                    metadataLayoutVersion: 1,
                    ownerMetadata:
                        encodeSessionOwnerMetadataEnvelopeV1(
                            targetOwnerMetadata,
                        ),
                    agentState: "archived-agent-bytes",
                    agentStateVersion: 8,
                    archivedAt,
                },
            ]);
            await expect(db.accountChange.findMany({
                where: {
                    accountId: account.id,
                    kind: "session",
                },
                orderBy: { entityId: "asc" },
                select: { entityId: true },
            })).resolves.toEqual(
                sessions
                    .map((session) => ({
                        entityId: session.id,
                    }))
                    .sort((left, right) =>
                        left.entityId.localeCompare(
                            right.entityId,
                        )),
            );
            await expect(db.accountChange.count({
                where: {
                    accountId: sharedRecipient.id,
                },
            })).resolves.toBe(0);
            await vi.waitFor(() => {
                const deliveredSessionUpdates = socketEmit.mock.calls.filter(
                    ([, payload]) => payload?.body?.t === "update-session",
                );
                expect(deliveredSessionUpdates).toHaveLength(sessions.length);
            });
            const emissions = socketEmit.mock.calls.map(
                ([eventName, payload], index) => {
                    const body =
                        payload
                        && typeof payload === "object"
                        && "body" in payload
                        && payload.body
                        && typeof payload.body === "object"
                            ? payload.body
                            : null;
                    return {
                        eventName,
                        body,
                        roomTarget: ioTo.mock.calls[index]?.[0],
                    };
                },
            );
            const sessionEmissions = emissions.filter(
                (emission) => emission.body?.t === "update-session",
            );
            expect(sessionEmissions).toHaveLength(sessions.length);
            expect(
                emissions.filter(
                    (emission) =>
                        emission.body?.t === "account-settings-changed",
                ),
            ).toHaveLength(1);
            const accountChangeWakes = emissions.filter(
                (emission) => emission.body?.t === "account-change",
            );
            expect(accountChangeWakes).toEqual([{
                eventName: "update",
                body: expect.objectContaining({
                    t: "account-change",
                    changeKinds: expect.arrayContaining(["session", "account"]),
                    entityIds: expect.arrayContaining([...sessions.map(({ id }) => id), "self"]),
                }),
                roomTarget: `account-stored-content-v3:${account.id}`,
            }]);
            const connectionTargets = sessionEmissions.flatMap(
                ({ roomTarget }) => roomTarget,
            );
            expect(connectionTargets).toEqual(
                sessions.map(() => ownerSocketId),
            );
            expect(connectionTargets).not.toContain(
                `user-scoped:${sharedRecipient.id}`,
            );
        } finally {
            await app.close();
        }
    });

    it("completes the real Account migration entry point beyond the former 500-Session ceiling", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST:
                "none",
        });
        const fixture = await createE2eeSessionInventoryFixture();
        const encodedSource = encodeSessionOwnerMetadataEnvelopeV1(
            fixture.sourceOwnerMetadata,
        );
        await db.session.createMany({
            data: Array.from({ length: 499 }, (_, index) => ({
                accountId: fixture.account.id,
                tag: `overflow-layout-1-${index}`,
                metadata: "overflow-source-metadata",
                metadataVersion: 1,
                metadataLayoutVersion: 1,
                ownerMetadata: encodedSource,
                agentState: null,
                agentStateVersion: 1,
                archivedAt: null,
            })),
        });
        const overflowSessions = await db.session.findMany({
            where: {
                accountId: fixture.account.id,
                tag: { startsWith: "overflow-layout-1-" },
            },
            select: {
                id: true,
                metadataVersion: true,
                agentStateVersion: true,
            },
        });
        fixture.request.sessions.items.push(
            ...overflowSessions.map((session) => ({
                sessionId: session.id,
                expectedMetadataLayoutVersion: 1 as const,
                expectedOwnerMetadata: fixture.sourceOwnerMetadata,
                ownerMetadata: fixture.targetOwnerMetadata,
            })),
        );
        const app = createTestApp();
        await app.ready();

        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": fixture.account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: fixture.request,
            });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({
                success: true,
                mode: "plain",
            });
            await expect(db.session.count({
                where: {
                    accountId: fixture.account.id,
                    ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(
                        fixture.targetOwnerMetadata,
                    ),
                },
            })).resolves.toBe(501);
        } finally {
            await app.close();
        }
    });

    it("migrates the complete active and archived layout-1 Session inventory from plain to e2ee", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST:
                "none",
            HAPPIER_PUBLIC_SERVER_URL: 'https://migration.example.test',
        });
        const account = await createRecipient('plain', 14, 2);
        const sourceOwnerMetadata =
            createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 });
        const targetOwnerMetadata =
            createEncryptedOwnerEnvelope(29);
        const archivedAt = new Date(1_700_000_100_000);
        const sessions = await Promise.all([
            db.session.create({
                data: {
                    accountId: account.id,
                    tag: "active-layout-1",
                    metadata: "active-plain-shared",
                    metadataVersion: 9,
                    metadataLayoutVersion: 1,
                    ownerMetadata:
                        encodeSessionOwnerMetadataEnvelopeV1(
                            sourceOwnerMetadata,
                        ),
                    agentState: "active-plain-agent",
                    agentStateVersion: 10,
                    archivedAt: null,
                },
            }),
            db.session.create({
                data: {
                    accountId: account.id,
                    tag: "archived-layout-1",
                    metadata: "archived-plain-shared",
                    metadataVersion: 11,
                    metadataLayoutVersion: 1,
                    ownerMetadata:
                        encodeSessionOwnerMetadataEnvelopeV1(
                            sourceOwnerMetadata,
                        ),
                    agentState: "archived-plain-agent",
                    agentStateVersion: 12,
                    archivedAt,
                },
            }),
        ]);
        const fingerprints =
            deriveAccountEncryptionMigrationKeyFingerprints(account.identity);
        const unsignedRequest = {
            toMode: "e2ee",
            expectedAccountVersion: account.seq,
            expectedSigningKeyFingerprint:
                fingerprints.signingKeyFingerprint,
            expectedContentKeyFingerprint:
                fingerprints.contentKeyFingerprint,
            expectedSettingsVersion: 2,
            settingsContent: null,
            connectedServices: { action: "assert_empty" },
            automations: { action: "assert_empty" },
            machines: { action: "assert_empty" },
            todos: { action: "assert_empty" },
            artifacts: { action: "assert_empty" },
            sessions: {
                action: "migrate",
                items: sessions.map((session) => ({
                    sessionId: session.id,
                    expectedMetadataLayoutVersion: 1 as const,
                    expectedOwnerMetadata:
                        sourceOwnerMetadata,
                    ownerMetadata: targetOwnerMetadata,
                })),
            },
            ...EMPTY_AMENDMENT9_DIRECTIVES,
            targetAccountRecipient: account.enrollment,
            keyProof: {
                v: 1,
                publicKey: privacyKit.encodeBase64(
                    account.signing.publicKey,
                ),
                ...account.binding,
            },
        } satisfies AccountEncryptionMigrateUnsignedRequest;
        const request = await signRecipientConversion(unsignedRequest, account);
        const app = createTestApp();
        await app.ready();

        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: request,
            });

            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({
                success: true,
                mode: "e2ee",
                settingsVersion: 3,
            });
            await expect(db.account.findUniqueOrThrow({
                where: { id: account.id },
                select: {
                    encryptionMode: true,
                    settingsVersion: true,
                },
            })).resolves.toEqual({
                encryptionMode: "e2ee",
                settingsVersion: 3,
            });
            await expect(db.session.findMany({
                where: { accountId: account.id },
                orderBy: { tag: "asc" },
                select: {
                    tag: true,
                    metadata: true,
                    metadataVersion: true,
                    metadataLayoutVersion: true,
                    ownerMetadata: true,
                    agentState: true,
                    agentStateVersion: true,
                    archivedAt: true,
                },
            })).resolves.toEqual([
                {
                    tag: "active-layout-1",
                    metadata: "active-plain-shared",
                    metadataVersion: 9,
                    metadataLayoutVersion: 1,
                    ownerMetadata:
                        encodeSessionOwnerMetadataEnvelopeV1(
                            targetOwnerMetadata,
                        ),
                    agentState: "active-plain-agent",
                    agentStateVersion: 10,
                    archivedAt: null,
                },
                {
                    tag: "archived-layout-1",
                    metadata: "archived-plain-shared",
                    metadataVersion: 11,
                    metadataLayoutVersion: 1,
                    ownerMetadata:
                        encodeSessionOwnerMetadataEnvelopeV1(
                            targetOwnerMetadata,
                        ),
                    agentState: "archived-plain-agent",
                    agentStateVersion: 12,
                    archivedAt,
                },
            ]);
        } finally {
            await app.close();
        }
    });

    it("rolls back Session rewrites and publishes no changes when Settings rejects nullness after the Session directive", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST:
                "none",
        });
        const fixture =
            await createE2eeSessionInventoryFixture();
        const memory = await db.userKVStore.create({ data: {
            accountId: fixture.account.id,
            key: "@happier/account/authoring-memory/v1/lastUsedProfile",
            version: 3,
            value: new TextEncoder().encode(JSON.stringify(encryptedAuthoringMemoryContent())),
        } });
        const request = {
            ...fixture.request,
            settingsContent: null,
            authoringMemory: { items: [{ key: "lastUsedProfile", expectedRevision: 3, content: { t: "plain", v: "profile-a" } }] },
        };
        const before =
            await readSessionMigrationState(fixture.account.id);
        const app = createTestApp();
        await app.ready();

        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": fixture.account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: request,
            });
            expect(response.statusCode, response.body).toBe(400);
            expect(response.json()).toEqual({
                error: "invalid-params",
                reason: "migration_inventory_changed",
            });
            await expect(
                readSessionMigrationState(fixture.account.id),
            ).resolves.toEqual(before);
            await expect(db.userKVStore.findUniqueOrThrow({ where: { accountId_key: {
                accountId: fixture.account.id, key: memory.key,
            } } })).resolves.toEqual(memory);
            expect(ioTo).not.toHaveBeenCalled();
            expect(socketEmit).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it("converts readable Sessions and retains the exact encrypted tuple of a locked Workflow step", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        const fixture = await createE2eeSessionInventoryFixture();
        const [readable, step] = fixture.sessions;
        const stepDisplay = sealSessionOwnerDisplayEnvelopeV1({
            accountMode: 'e2ee', display: { v: 1, name: 'Workflow step' },
            material: SESSION_OWNER_MATERIAL, randomBytes: tweetnacl.randomBytes,
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        });
        if (!stepDisplay.ok) throw new Error(stepDisplay.reason);
        const storedStep = await db.session.update({
            where: { id: step!.id },
            data: { encryptionMode: 'e2ee', originKind: 'run_step', originRunId: 'legacy-hosted-run',
                displayProjectionV1: JSON.stringify({ v: 1, metadataLayoutVersion: 1,
                    sourceMetadataVersion: step!.metadataVersion, shared: { t: 'encrypted', c: 'shared-display' },
                    owner: stepDisplay.envelope }) },
        });
        const stepKeyEnvelope = sealEncryptedDataKeyEnvelopeV1({
            purpose: 'session', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
            recipientPublicKey: new Uint8Array(fixture.account.contentPublicKey!),
            randomBytes: length => tweetnacl.randomBytes(length),
        });
        await db.sessionDataKeyEnvelope.create({ data: {
            sessionId: storedStep.id, recipientAccountId: fixture.account.id, encryptedDataKey: stepKeyEnvelope,
        } });
        const retain = (item: typeof fixture.request.sessions.items[number]) => ({
            ...item, ownerMetadata: item.expectedOwnerMetadata,
        });
        const [readableItem, stepItem] = fixture.request.sessions.items;
        const app = createTestApp();
        registerSessionReadBatchRoute(app);
        registerSessionListingRoutes(app);
        registerSessionCreateOrLoadRoute(app);
        await app.ready();
        try {
            type Item = NonNullable<typeof readableItem> | ReturnType<typeof retain>;
            const migrate = (first: Item, second: Item) => app.inject({
                method: 'POST', url: '/v1/account/encryption/migrate',
                headers: { 'content-type': 'application/json', 'x-test-user-id': fixture.account.id, ...currentCompatibilityHeaders() },
                payload: { ...fixture.request, sessions: { action: 'migrate', items: [first, second] } },
            });
            const wrongOwner = await migrate(retain(readableItem!), retain(stepItem!));
            expect(wrongOwner.statusCode, wrongOwner.body).toBe(400);
            const retainedStep = { ...retain(stepItem!), expectedOwnerDisplay: stepDisplay.envelope };
            const first = await migrate(readableItem!, retainedStep);
            expect(first.statusCode, first.body).toBe(200);
            const replay = await migrate(readableItem!, retainedStep);
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(first.json());
            const inventory = await app.inject({
                method: 'POST', url: '/v2/sessions/read-batch',
                headers: { 'x-test-user-id': fixture.account.id, ...currentCompatibilityHeaders() },
                payload: { sessionIds: [step!.id], includeSnapshot: true, includeTurns: false, includeMessages: false },
            });
            expect(inventory.statusCode, inventory.body).toBe(200);
            expect(inventory.json()).toMatchObject({ results: [{ sessionId: step!.id, detail: {
                status: 200, body: { session: { ownerMetadata: stepItem!.expectedOwnerMetadata,
                    encryptionMode: 'e2ee', origin: { kind: 'run_step', runId: 'legacy-hosted-run' } } },
            } }] });
            await expect(db.session.findUniqueOrThrow({ where: { id: step!.id } })).resolves.toEqual(storedStep);
            await expect(db.session.findUniqueOrThrow({ where: { id: readable!.id } })).resolves.toMatchObject({
                ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(fixture.targetOwnerMetadata),
            });

            const headers = { 'x-test-user-id': fixture.account.id, ...currentCompatibilityHeaders() };
            const detail = await app.inject({ method: 'GET', url: `/v2/sessions/${storedStep.id}`, headers });
            expect(detail.statusCode, detail.body).toBe(200);
            const { session } = detail.json();
            expect(session.dataEncryptionKey).toBe(encodeBase64(stepKeyEnvelope));
            const rejoinBody = {
                metadataLayoutVersion: 1, encryptionMode: 'e2ee',
                sharedMetadata: { ciphertext: storedStep.metadata },
                ownerMetadata: fixture.targetOwnerMetadata,
            } as const;
            const rejoin = (tag: string) => app.inject({
                method: 'POST', url: '/v1/sessions', headers, payload: { ...rejoinBody, tag },
            });
            const rejoined = await rejoin(storedStep.tag);
            expect(rejoined.statusCode, rejoined.body).toBe(200);
            expect(rejoined.json()).toMatchObject({
                created: false, session: {
                    id: session.id, encryptionMode: 'e2ee', ownerMetadata: session.ownerMetadata,
                    dataEncryptionKey: session.dataEncryptionKey,
                },
            });

            const ordinary = await db.session.create({ data: {
                accountId: fixture.account.id, tag: 'ordinary-session', encryptionMode: 'e2ee',
                metadataLayoutVersion: 1, metadata: storedStep.metadata, ownerMetadata: storedStep.ownerMetadata,
            } });
            const ordinaryRejoin = await rejoin(ordinary.tag);
            expect(ordinaryRejoin.statusCode, ordinaryRejoin.body).toBe(409);
            expect(ordinaryRejoin.json()).toMatchObject({ code: 'metadata_privacy_upgrade_required' });

            const other = await db.account.create({ data: { encryptionMode: 'plain' } });
            const otherCreate = await app.inject({
                method: 'POST', url: '/v1/sessions', headers: { ...headers, 'x-test-user-id': other.id },
                payload: {
                    ...rejoinBody, tag: storedStep.tag, encryptionMode: 'plain',
                    sharedMetadata: { ciphertext: JSON.stringify({ v: 1 }) },
                },
            });
            expect(otherCreate.statusCode, otherCreate.body).toBe(200);
            expect(otherCreate.json()).toMatchObject({ created: true, session: { dataEncryptionKey: null } });
            expect(otherCreate.json().session.id).not.toBe(session.id);
        } finally {
            await app.close();
        }
    });

    it("returns the exact lost-response replay result for a committed nonempty Session migration with zero writes or events", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST:
                "none",
        });
        const fixture =
            await createE2eeSessionInventoryFixture();
        const protocolRequestDigest =
            createAccountEncryptionMigrateRequestBindingDigestV1({
                accountId: fixture.account.id,
                sourceMode: "e2ee",
                request: fixture.request,
            });
        const app = createTestApp();
        await app.ready();

        try {
            const first = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": fixture.account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: fixture.request,
            });
            expect(first.statusCode, first.body).toBe(200);
            const firstBody = first.json();
            const committed =
                await readSessionMigrationState(
                    fixture.account.id,
                );
            const finalChange = committed.changes.find(
                (change) =>
                    change.kind === "account"
                    && change.entityId === "self",
            );
            expect(finalChange?.cursor).toBe(
                committed.account.seq,
            );
            expect(finalChange?.hint).toMatchObject({
                settingsVersion:
                    committed.account.settingsVersion,
                sourceAccountVersion:
                    fixture.account.seq,
                accountEncryptionMigrationReplayBinding:
                    expect.stringMatching(
                        /^aemrsb1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/u,
                    ),
            });
            const persistedChangeBytes =
                JSON.stringify(committed.changes);
            expect(persistedChangeBytes).not.toContain(
                protocolRequestDigest,
            );
            expect(persistedChangeBytes).not.toContain(
                "ownerMetadata",
            );
            expect(socketEmit).toHaveBeenCalled();
            ioTo.mockClear();
            socketEmit.mockClear();

            const replay = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": fixture.account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: fixture.request,
            });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(firstBody);
            await expect(
                readSessionMigrationState(fixture.account.id),
            ).resolves.toEqual(committed);
            expect(ioTo).not.toHaveBeenCalled();
            expect(socketEmit).not.toHaveBeenCalled();

            const changedRequest = {
                ...fixture.request,
                sessions: {
                    ...fixture.request.sessions,
                    items:
                        fixture.request.sessions.items.map(
                            (item, index) =>
                                index === 0
                                    ? {
                                        ...item,
                                        sessionId: `${item.sessionId}-changed`,
                                    }
                                    : item,
                        ),
                },
            };
            const changed = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": fixture.account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: changedRequest,
            });
            expect(changed.statusCode, changed.body).toBe(400);
            expect(changed.json()).toEqual({
                error: "invalid-params",
                reason: "migration_inventory_changed",
            });
            await expect(
                readSessionMigrationState(fixture.account.id),
            ).resolves.toEqual(committed);
            expect(ioTo).not.toHaveBeenCalled();
            expect(socketEmit).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it.each([
        { scenario: "admits the signed first recipient and recognizes the exact read-only replay", expected: undefined },
        { scenario: "refuses a migration outside the exact fresh-auth binding", expected: "key_proof_required" },
        { scenario: "rolls back first-key conversion and keeps the fresh proof when recipient admission fails", expected: "recipient_key_unavailable" },
    ] as const)("$scenario", async ({ expected }) => {
        harness.resetEnv({
            GITHUB_CLIENT_ID: "client",
            GITHUB_CLIENT_SECRET: "secret",
            GITHUB_REDIRECT_URL: "https://api.example.test/v1/oauth/github/callback",
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });
        const account = await db.account.create({
            data: {
                publicKey: null,
                encryptionMode: "plain",
                settings: null,
                settingsVersion: 0,
            },
            select: { id: true, seq: true },
        });
        const providerUserId = "v7-first-key-provider-user";
        await db.accountIdentity.create({
            data: {
                accountId: account.id,
                provider: "github",
                providerUserId,
                profile: {},
            },
        });
        const recoverySecret = new Uint8Array(32).fill(54);
        const signing = deriveEd25519KeyPair(recoverySecret);
        const homeId = await getOrCreateServerIdentityId();
        const enrollmentHomeId = expected === "recipient_key_unavailable" ? `srv_${randomUUID()}` : homeId;
        const facts = {
            homeId: enrollmentHomeId,
            accountId: account.id,
            ed25519Pk: encodeBase64(signing.publicKey, "base64url"),
            predecessorInstallations: [],
        };
        const proposed: AccountPqEnrollmentV1[] = [];
        await enrollAccountFromRecoverySecretV1({
            homeId: enrollmentHomeId,
            accountId: account.id,
            recoverySecret,
            randomBytes: (length) => new Uint8Array(length).fill(28),
            credentialIsCurrent: async () => true,
            mutate: async (body) => {
                if (body.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
                const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = body;
                const enrollment = {
                    binding: { v: 1 as const, ...facts, mlDsa65Pk, xWingDraft11Pk },
                    incumbentSignature,
                    possessionSignature,
                };
                proposed.push(enrollment);
                return { status: 'enrolled', enrollment };
            },
        });
        expect(proposed).toHaveLength(1);
        const [targetAccountRecipient] = proposed;
        const contentBinding = createSignedContentKeyBinding(signing.secretKey);
        const unsignedWithoutExternalAuth = {
            toMode: "e2ee",
            expectedAccountVersion: account.seq,
            expectedSigningKeyFingerprint: null,
            expectedContentKeyFingerprint: null,
            expectedSettingsVersion: 0,
            settingsContent: null,
            connectedServices: { action: "assert_empty" },
            automations: { action: "assert_empty" },
            machines: { action: "assert_empty" },
            todos: { action: "assert_empty" },
            artifacts: { action: "assert_empty" },
            sessions: { action: "assert_empty" },
            ...EMPTY_AMENDMENT9_DIRECTIVES,
            targetAccountRecipient,
            keyProof: {
                v: 1,
                publicKey: privacyKit.encodeBase64(
                    new Uint8Array(signing.publicKey),
                ),
                ...contentBinding,
            },
        } satisfies AccountEncryptionMigrateUnsignedRequest;
        const requestDigest =
            createAccountEncryptionMigrateRequestBindingDigestV1({
                accountId: account.id,
                sourceMode: "plain",
                request: unsignedWithoutExternalAuth,
            });
        const proof = "v7-fresh-browser-proof";
        const pending = "oauth_pending_v7firstkeyproof";
        await db.repeatKey.create({
            data: {
                key: pending,
                value: JSON.stringify({
                    v: 3,
                    flow: "auth",
                    purpose:
                        "account_encryption_first_key",
                    provider: "github",
                    securityBinding: {
                        provider: (await resolveOAuthRuntimeById(process.env, "github"))!.reference,
                        connection: null,
                        admission: null,
                        purpose: "account_encryption_first_key",
                    },
                    userId: account.id,
                    providerUserId,
                    proofHash: createHash("sha256")
                        .update(proof, "utf8")
                        .digest("hex"),
                    requestDigest,
                }),
                expiresAt:
                    new Date(Date.now() + 60_000),
            },
        });
        const readRecipient = () => db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { pqSigningPublicKey: true, xWingContentPublicKey: true,
                pqEnrollmentIncumbentSignature: true, pqEnrollmentPossessionSignature: true,
                pqEnrollmentPredecessorInstallations: true, accountScopedWriteV2At: true },
        });
        const before = await readSessionMigrationState(account.id);
        const beforeRecipient = await readRecipient();
        const beforeProof = await db.repeatKey.findUnique({ where: { key: pending } });
        const unsignedRequest = {
            ...unsignedWithoutExternalAuth,
            settingsContent: expected === "key_proof_required"
                ? { t: "encrypted", c: "different-bound-settings" }
                : unsignedWithoutExternalAuth.settingsContent,
            externalAuthProof: {
                provider: "github",
                pending,
                proof,
            },
        } satisfies AccountEncryptionMigrateUnsignedRequest;
        const request = signPlainToE2eeRequest({
            accountId: account.id,
            request: unsignedRequest,
            signingSecretKey: signing.secretKey,
        });
        const app = createTestApp();
        await app.ready();

        try {
            const first = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: request,
            });
            if (expected) {
                expect(first.statusCode, first.body).toBe(400);
                expect(first.json()).toEqual({ error: "invalid-params", reason: expected });
                await expect(db.repeatKey.findUnique({ where: { key: pending } })).resolves.toEqual(beforeProof);
                await expect(readSessionMigrationState(account.id)).resolves.toEqual(before);
                await expect(readRecipient()).resolves.toEqual(beforeRecipient);
                expect(socketEmit).not.toHaveBeenCalled();
                return;
            }
            expect(first.statusCode, first.body).toBe(200);
            const firstBody = first.json();
            await expect(db.repeatKey.findUnique({
                where: { key: pending },
            })).resolves.toBeNull();
            const committed = await readSessionMigrationState(account.id);
            const committedRecipient = await readRecipient();
            expect(committedRecipient).toMatchObject({
                pqSigningPublicKey: privacyKit.decodeBase64(targetAccountRecipient.binding.mlDsa65Pk, "base64url"),
                xWingContentPublicKey: privacyKit.decodeBase64(targetAccountRecipient.binding.xWingDraft11Pk, "base64url"),
                pqEnrollmentIncumbentSignature: privacyKit.decodeBase64(targetAccountRecipient.incumbentSignature, "base64url"),
                pqEnrollmentPossessionSignature: privacyKit.decodeBase64(targetAccountRecipient.possessionSignature, "base64url"),
                pqEnrollmentPredecessorInstallations: [],
            });
            expect(committedRecipient.accountScopedWriteV2At).toBeInstanceOf(Date);
            expect(committed.account).toMatchObject({
                encryptionMode: "e2ee",
                settingsVersion: 1,
            });
            expect(
                JSON.stringify(committed.changes),
            ).not.toContain(requestDigest);
            expect(socketEmit).toHaveBeenCalled();
            ioTo.mockClear();
            socketEmit.mockClear();

            const replay = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: request,
            });
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual(firstBody);
            await expect(db.repeatKey.findUnique({
                where: { key: pending },
            })).resolves.toBeNull();
            await expect(
                readSessionMigrationState(account.id),
            ).resolves.toEqual(committed);
            await expect(readRecipient()).resolves.toEqual(committedRecipient);
            expect(ioTo).not.toHaveBeenCalled();
            expect(socketEmit).not.toHaveBeenCalled();

            const changedUnsignedRequest = {
                ...unsignedRequest,
                settingsContent: {
                    t: "encrypted",
                    c: "different-bound-settings",
                },
            } satisfies AccountEncryptionMigrateUnsignedRequest;
            const changedRequest =
                signPlainToE2eeRequest({
                    accountId: account.id,
                    request: changedUnsignedRequest,
                    signingSecretKey:
                        signing.secretKey,
                });
            const changed = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: changedRequest,
            });
            expect(changed.statusCode, changed.body).toBe(400);
            expect(changed.json()).toEqual({
                error: "invalid-params",
                reason: "migration_inventory_changed",
            });
            await expect(db.repeatKey.findUnique({
                where: { key: pending },
            })).resolves.toBeNull();
            await expect(
                readSessionMigrationState(account.id),
            ).resolves.toEqual(committed);
            await expect(readRecipient()).resolves.toEqual(committedRecipient);
            expect(ioTo).not.toHaveBeenCalled();
            expect(socketEmit).not.toHaveBeenCalled();
        } finally {
            await app.close();
        }
    });

    it("applies every Session rewrite before the final Account mode mutation and rolls all bytes back when that database boundary fails", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST:
                "none",
        });
        const fixture =
            await createE2eeSessionInventoryFixture();
        const before =
            await readSessionMigrationState(fixture.account.id);
        const removeTrigger =
            await installSessionBeforeAccountModeTrigger({
                accountId: fixture.account.id,
                targetOwnerMetadata:
                    fixture.targetOwnerMetadata,
            });
        const app = createTestApp();
        await app.ready();

        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": fixture.account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: fixture.request,
            });
            expect(response.statusCode, response.body).toBe(500);
            expect(response.json()).toEqual({
                error: "internal",
            });
        } finally {
            await removeTrigger();
            await app.close();
        }
        await expect(
            readSessionMigrationState(fixture.account.id),
        ).resolves.toEqual(before);
    });

    it.each([
        "owner",
        "shared_editor",
    ] as const)("serializes the Account switch after a concurrent %s writer", async (
        writerMode,
    ) => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST:
                "none",
        });
        const fixture =
            await createE2eeSessionInventoryFixture();
        const active = fixture.sessions.find(
            (session) => session.tag === "active-layout-1",
        )!;
        const editor = writerMode === "shared_editor"
            ? await db.account.create({
                data: {
                    ...createSignedAccountContentBinding(),
                    encryptionMode: "e2ee",
                },
                select: { id: true },
            })
            : null;
        if (editor) {
            await db.sessionGrant.create({
                data: { principalKind: 'account',
                    sessionId: active.id,
                    createdByAccountId: fixture.account.id,
                    accountId: editor.id,
                    accessLevel: "edit",
                },
            });
        }
        const before = await readSessionMigrationState(fixture.account.id);
        const writerAcquired = deferred();
        const releaseWriter = deferred();
        const writerTargetOwner =
            createEncryptedOwnerEnvelope(37);
        const writer = inTx(async (tx) => {
            const result =
                await updateSessionMetadataEnvelopeTupleInTx(
                    tx,
                    writerMode === "owner"
                        ? {
                            mode: "owner",
                            actorUserId: fixture.account.id,
                            sessionId: active.id,
                            metadataLayoutVersion: 1,
                            expectedOwnerMetadata:
                                fixture.sourceOwnerMetadata,
                            sharedMetadata: {
                                ciphertext:
                                    "owner-writer-shared",
                                expectedVersion:
                                    active.metadataVersion,
                            },
                            ownerMetadata:
                                writerTargetOwner,
                            agentState: {
                                ciphertext:
                                    "owner-writer-agent",
                                expectedVersion:
                                    active.agentStateVersion,
                            },
                        }
                        : {
                            mode: "shared_editor",
                            actorUserId: editor!.id,
                            sessionId: active.id,
                            authentication: {
                                env: process.env,
                                authority: "present_user",
                                authenticationEvidence: undefined,
                            },
                            metadataLayoutVersion: 1,
                            sharedMetadata: {
                                ciphertext:
                                    "shared-editor-writer",
                                expectedVersion:
                                    active.metadataVersion,
                            },
                        },
                );
            expect(result).toMatchObject({ ok: true });
            writerAcquired.resolve();
            await releaseWriter.promise;
        });
        await writerAcquired.promise;

        const app = createTestApp();
        await app.ready();
        let migrationSettled = false;
        const migration = app.inject({
            method: "POST",
            url: "/v1/account/encryption/migrate",
            headers: {
                "content-type": "application/json",
                "x-test-user-id": fixture.account.id,
                ...currentCompatibilityHeaders(),
            },
            payload: fixture.request,
        }).then((response: Readonly<{
            statusCode: number;
            body: string;
            json: () => unknown;
        }>) => {
            migrationSettled = true;
            return response;
        });

        try {
            await new Promise((resolve) =>
                setTimeout(resolve, 100));
            expect(migrationSettled).toBe(false);
            releaseWriter.resolve();
            await writer;
            const response = await migration;
            const afterSwitch = await readSessionMigrationState(fixture.account.id);
            if (writerMode === "owner") {
                expect(response.statusCode, response.body).toBe(400);
                expect(response.json()).toEqual({ error: "invalid-params", reason: "migration_inventory_changed" });
                expect(afterSwitch.account.encryptionMode).toBe("e2ee");
            } else {
                expect(response.statusCode, response.body).toBe(200);
                expect(afterSwitch.account.encryptionMode).toBe("plain");
            }
            const targetOwner = encodeSessionOwnerMetadataEnvelopeV1(fixture.targetOwnerMetadata);
            const archived = before.sessions.find(session => session.id !== active.id)!;
            expect(afterSwitch.sessions.find(session => session.id === archived.id)).toEqual({
                ...archived,
                ownerMetadata: writerMode === "owner" ? archived.ownerMetadata : targetOwner,
            });
            expect(afterSwitch.sessions.find(session => session.id === active.id)).toMatchObject({
                agentStateVersion: active.agentStateVersion + (writerMode === "owner" ? 1 : 0),
                metadata:
                    writerMode === "owner"
                        ? "owner-writer-shared"
                        : "shared-editor-writer",
                metadataVersion: active.metadataVersion + 1,
                ownerMetadata:
                    writerMode === "owner"
                        ? encodeSessionOwnerMetadataEnvelopeV1(
                            writerTargetOwner,
                        )
                        : targetOwner,
                agentState:
                    writerMode === "owner"
                        ? "owner-writer-agent"
                        : active.agentState,
            });
        } finally {
            releaseWriter.resolve();
            await writer;
            await app.close();
        }
    }, 30_000);

    it("carries a question published during an Account switch and stores its answer after reopening", async () => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none" });
        const fixture = await createE2eeSessionInventoryFixture();
        const active = fixture.sessions.find(session => session.tag === "active-layout-1")!;
        const { encryptSessionPayload, decryptSessionPayload } = await vi.importActual<{
            encryptSessionPayload(params: { ctx: { encryptionKey: Uint8Array; encryptionVariant: 'dataKey' }; payload: unknown }): string;
            decryptSessionPayload(params: { ctx: { encryptionKey: Uint8Array; encryptionVariant: 'dataKey' }; ciphertextBase64: string }): unknown;
        }>('../../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec');
        const ctx = { encryptionKey: tweetnacl.randomBytes(32), encryptionVariant: 'dataKey' as const };
        const empty: AgentState = { requests: {} };
        const question = { kind: "user_action" as const, tool: "AskUserQuestion", turnId: "turn-1", createdAt: 100,
            arguments: { questions: [{ question: "Which layout?", options: [{ label: "Compact" }, { label: "Wide" }] }] } };
        const asked: AgentState = { requests: { question } };
        const app = createTestApp();
        registerSessionListingRoutes(app);
        registerSessionPatchRoute(app);
        const headers = { "x-test-user-id": fixture.account.id, ...currentCompatibilityHeaders() };
        const sessionUrl = `/v2/sessions/${active.id}`;
        const switchMode = () => app.inject({ method: "POST", url: "/v1/account/encryption/migrate", headers, payload: fixture.request });
        const writeAgentState = async (current: SessionMetadataOwnerTupleMutationSnapshotV1<unknown, AgentState>,
            update: (state: AgentState | null) => AgentState) => {
            const patch = await prepareSessionMetadataTuplePatchV1<unknown, AgentState>({
                current, mutation: { kind: "agentState", update },
                crypto: { encryptPayload: async payload => encryptSessionPayload({ ctx, payload }),
                    encodeOwnerMetadata: () => { throw new Error("Agent-state writes keep the exact owner envelope"); } },
            });
            if (patch?.mode !== "owner") throw new Error("Expected an Agent-state write");
            const response = await app.inject({ method: "PATCH", url: sessionUrl, headers, payload: patch });
            expect(response.statusCode, response.body).toBe(200);
        };
        const readSession = async () => {
            const response = await app.inject({ method: "GET", url: sessionUrl, headers });
            expect(response.statusCode, response.body).toBe(200);
            return V2SessionByIdResponseSchema.parse(response.json()).session;
        };
        const openAgentState = (ciphertextBase64: string | null | undefined) => {
            if (!ciphertextBase64) throw new Error("Expected retained Agent-state ciphertext");
            return AgentStateSchema.parse(decryptSessionPayload({ ctx, ciphertextBase64 }));
        };
        try {
            // The migration request has already captured its inventory.
            await writeAgentState({ mode: "owner", metadataLayoutVersion: 1, metadataVersion: active.metadataVersion,
                agentStateVersion: active.agentStateVersion, sharedMetadataCiphertext: active.metadata,
                ownerMetadataEnvelope: fixture.sourceOwnerMetadata, agentStateCiphertext: active.agentState,
                value: { metadata: { v: 1 }, sharedMetadata: { v: 1 }, ownerMetadata: null, agentState: empty },
            }, () => asked);
            const pending = await readSession();
            expect(pending).toMatchObject({ metadataVersion: active.metadataVersion + 1, agentStateVersion: active.agentStateVersion + 1,
                metadata: active.metadata, ownerMetadata: fixture.sourceOwnerMetadata });

            const switched = await switchMode();
            expect(switched.statusCode, switched.body).toBe(200);
            const reopened = await readSession();
            expect(reopened).toMatchObject({ metadata: pending.metadata, metadataVersion: pending.metadataVersion,
                agentState: pending.agentState, agentStateVersion: pending.agentStateVersion, ownerMetadata: fixture.targetOwnerMetadata });
            const { agentState: agentStateCiphertext, agentStateVersion } = reopened;
            if (agentStateVersion === undefined || !agentStateCiphertext) throw new Error("Expected an owner Session snapshot");
            const agentState = openAgentState(agentStateCiphertext);
            const pendingChoices = listPendingRequests({ sessionId: active.id, active: true, agentState,
                actionConfirmations: null, presentationCompletedRequests: null, projected: null }, []);
            expect(pendingChoices).toMatchObject([{ id: "question", ...question }]);
            const answers = { "Which layout?": "Wide" };
            await writeAgentState({ mode: "owner", metadataLayoutVersion: 1, metadataVersion: reopened.metadataVersion,
                agentStateVersion, sharedMetadataCiphertext: reopened.metadata,
                ownerMetadataEnvelope: fixture.targetOwnerMetadata, agentStateCiphertext,
                value: { metadata: { v: 1 }, sharedMetadata: { v: 1 }, ownerMetadata: null, agentState },
            }, state => {
                const current = state?.requests?.question;
                if (!current) throw new Error("Expected the reopened question to be pending");
                return { ...state, requests: {}, completedRequests: { question: {
                    ...current, completedAt: 200, status: "approved", answers,
                } } };
            });
            const answered = await readSession();
            expect(openAgentState(answered.agentState)).toMatchObject({ requests: {}, completedRequests: {
                question: { ...question, status: "approved", answers },
            } });
            const beforeReplay = await readSessionMigrationState(fixture.account.id);
            expect(beforeReplay.account.seq).toBeGreaterThan(switched.json().accountVersion);
            const replay = await switchMode();
            expect(replay.statusCode, replay.body).toBe(200);
            expect(replay.json()).toEqual({ ...switched.json(), accountVersion: beforeReplay.account.seq });
            expect(await readSessionMigrationState(fixture.account.id)).toEqual(beforeReplay);
            expect(await readSession()).toEqual(answered);
        } finally { await app.close(); }
    });

    it.each(['owner display', 'added Session', 'removed Session'] as const)("rejects an inventory taken before a %s change", async (drift) => {
        harness.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST: "none" });
        const fixture = await createE2eeSessionInventoryFixture();
        const accountId = fixture.account.id;
        const active = fixture.sessions.find(session => session.tag === "active-layout-1")!;
        const readDisplay = () => db.session.findUnique({
            where: { id: active.id }, select: { displayProjectionV1: true },
        });
        if (drift === 'added Session') {
            await db.session.create({ data: {
                accountId, tag: "new-layout-1", metadata: active.metadata, metadataLayoutVersion: 1,
                ownerMetadata: active.ownerMetadata, agentState: active.agentState,
            } });
        } else if (drift === 'removed Session') {
            await db.session.delete({ where: { id: active.id } });
        } else {
            const ownerDisplay = sealSessionOwnerDisplayEnvelopeV1({
                accountMode: 'e2ee', display: { v: 1, branch: 'current' },
                material: SESSION_OWNER_MATERIAL, randomBytes: tweetnacl.randomBytes,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            });
            if (!ownerDisplay.ok) throw new Error(ownerDisplay.reason);
            const displayProjectionV1 = { v: 1 as const, metadataLayoutVersion: 1 as const,
                shared: { t: 'encrypted' as const, c: 'shared-display' }, owner: ownerDisplay.envelope,
                sourceMetadataVersion: active.metadataVersion + 1 };
            const result = await inTx(tx => updateSessionMetadataEnvelopeTupleInTx(tx, {
                mode: "owner", actorUserId: accountId, sessionId: active.id, metadataLayoutVersion: 1,
                expectedOwnerMetadata: fixture.sourceOwnerMetadata, ownerMetadata: fixture.sourceOwnerMetadata,
                sharedMetadata: { ciphertext: active.metadata, expectedVersion: active.metadataVersion },
                agentState: { ciphertext: active.agentState!, expectedVersion: active.agentStateVersion },
                displayProjectionV1,
            }));
            expect(result).toMatchObject({ ok: true });
            const written = await db.session.findUniqueOrThrow({ where: { id: active.id } });
            expect(JSON.parse(written.displayProjectionV1!)).toEqual(displayProjectionV1);
            expect(written).toMatchObject({ metadataVersion: active.metadataVersion + 1, metadata: active.metadata,
                ownerMetadata: active.ownerMetadata, agentState: active.agentState, agentStateVersion: active.agentStateVersion });
        }
        const before = await readSessionMigrationState(accountId);
        const displayBefore = await readDisplay();
        const app = createTestApp();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/account/encryption/migrate",
                headers: { "x-test-user-id": accountId, ...currentCompatibilityHeaders() }, payload: fixture.request });
            expect(response.statusCode, response.body).toBe(400);
            expect(response.json()).toEqual({ error: "invalid-params", reason: "migration_inventory_changed" });
            expect(await readSessionMigrationState(accountId)).toEqual(before);
            expect(await readDisplay()).toEqual(displayBefore);
        } finally { await app.close(); }
    });

    it.each([
        {
            name: "stale source owner bytes",
            mutate: (
                fixture: Awaited<
                    ReturnType<typeof createE2eeSessionInventoryFixture>
                >,
            ) => {
                fixture.request.sessions.items[0]!
                    .expectedOwnerMetadata =
                        createEncryptedOwnerEnvelope(31);
            },
        },
        {
            name: "missing inventory item",
            mutate: (
                fixture: Awaited<
                    ReturnType<typeof createE2eeSessionInventoryFixture>
                >,
            ) => {
                fixture.request.sessions.items.pop();
            },
        },
        {
            name: "extra nonexistent inventory item",
            mutate: (
                fixture: Awaited<
                    ReturnType<typeof createE2eeSessionInventoryFixture>
                >,
            ) => {
                fixture.request.sessions.items.push({
                    ...fixture.request.sessions.items[0]!,
                    sessionId:
                        "00000000-0000-4000-8000-000000000001",
                });
            },
        },
        {
            name: "duplicate inventory item",
            mutate: (
                fixture: Awaited<
                    ReturnType<typeof createE2eeSessionInventoryFixture>
                >,
            ) => {
                fixture.request.sessions.items.push({
                    ...fixture.request.sessions.items[0]!,
                });
            },
        },
    ])("rejects $name without changing any Account or Session bytes", async ({
        mutate,
    }) => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
            HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_SETTINGS_AT_REST:
                "none",
        });
        const fixture =
            await createE2eeSessionInventoryFixture();
        const before =
            await readSessionMigrationState(fixture.account.id);
        mutate(fixture);
        const app = createTestApp();
        await app.ready();

        try {
            const response = await app.inject({
                method: "POST",
                url: "/v1/account/encryption/migrate",
                headers: {
                    "content-type": "application/json",
                    "x-test-user-id": fixture.account.id,
                    ...currentCompatibilityHeaders(),
                },
                payload: fixture.request,
            });
            expect(response.statusCode, response.body).toBe(400);
            expect(response.json()).toEqual({
                error: "invalid-params",
                reason: "migration_inventory_changed",
            });
            await expect(
                readSessionMigrationState(fixture.account.id),
            ).resolves.toEqual(before);
        } finally {
            await app.close();
        }
    });
});
