import { Buffer } from 'node:buffer';

import { DEFAULT_PUBLIC_PROFILE_POLICY_V1 } from '../../src/account/publicProfile.js';
import { projectPublicProfile } from '../../src/account/projectPublicProfile.js';
import { SESSION_STATUS_GET_ACTION_ID_V1 } from '../../src/actions/actionIds.js';
import { computeExternalActionRequestEnvelopeDigestV1 } from '../../src/actions/externalActionExecutionAuthorization.js';
import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from '../../src/auth/accountPasswordCredential.js';
import { RECOVERY_HISTORY_KEY_BYTES, RECOVERY_HISTORY_ROOTS_OFFSET } from '../../src/auth/recoveryHistoryFormatV1.js';
import { ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES, ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES } from '../../src/crypto/accountScopedCipherEnvelope.js';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES } from '../../src/crypto/accountMlDsa65WireSizes.js';
import { ENCRYPTED_DATA_KEY_ENVELOPE_SUITES, ENCRYPTED_DATA_KEY_OTHER_TAG, ENCRYPTED_DATA_KEY_SELF_TAG, XWING_BOX_V1_OVERHEAD_BYTES, XWING_DRAFT11_PUBLIC_KEY_BYTES } from '../../src/crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { RUNNER_MACHINE_CONTENT_KEY_FINGERPRINT_PREFIX } from '../../src/ephemeralRunner/machineContentKeyBindingSchema.js';
import { createDeploymentEnvironmentHeaderV1 } from '../../src/testing/deploymentHeaderFixturesV1.js';
import { DIRECT_ROUTE_GRANT_AUDIENCE_V1, PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2 } from '../../src/machines/peer/mediation/directRouteGrantV2.js';
import { PROVIDER_BROKER_ROUTE_AUDIENCE_V2 } from '../../src/providers/brokerRouteGrantV1.js';
import { createProviderErrorV1 } from '../../src/providers/errors.js';
import { EXTERNAL_SESSION_OPERATION_TIMELINES_V1 } from '../../src/sessions/external/operationV1.js';

const workflowDocument = {
    kind: 'happier.workflow',
    version: 1,
    definition: {
        version: 1,
        inputs: [],
        blocks: [{
            kind: 'step',
            id: 'check',
            document: { text: 'Check the result', references: [], attachments: [] },
            input: [],
            result: { kind: 'text' },
        }],
    },
};

const directoryHome = {
    v: 1,
    homeServerIdentityId: 'srv_home_https',
    canonicalServerUrl: 'https://home.example.test',
    label: { content: { t: 'plain', v: 'Personal Home' }, recipientEnvelope: null },
    connectionDescriptor: {
        v: 1,
        homeServerIdentityId: 'srv_home_https',
        canonicalServerUrl: 'https://home.example.test',
        revision: 1,
        endpoints: [{ kind: 'https', url: 'https://home.example.test' }],
    },
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_001,
    preferred: true,
};

const directory = { v: 1, homes: [directoryHome], preferredHomeServerIdentityId: directoryHome.homeServerIdentityId };

const providerError = createProviderErrorV1('provider_endpoint_unreachable');
const lspError = { status: 'error', errorCode: 'provider_error', error: providerError };

function bytes(length: number): string {
    return Buffer.alloc(length).toString('base64url');
}

const installation = {
    homeId: 'srv_fixture',
    accountId: 'account-1',
    machineId: 'machine-1',
    installationId: 'installation-1',
    installationMlDsa65Pk: bytes(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
    installationXWingPk: bytes(XWING_DRAFT11_PUBLIC_KEY_BYTES),
};
const accountSignedInstallation = { ...installation, v: 1, accountSignature: bytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES) };

const accountPqProof = {
    binding: {
        v: 1, homeId: installation.homeId, accountId: installation.accountId, ed25519Pk: bytes(32),
        predecessorInstallations: [], mlDsa65Pk: installation.installationMlDsa65Pk,
        xWingDraft11Pk: installation.installationXWingPk,
    },
    incumbentSignature: bytes(64),
    possessionSignature: bytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES),
};

const apiTokenId = '12345678-2222-4333-8444-555555555555';

const publicProfile = projectPublicProfile({
    context: {
        handle: 'owner', identity: {},
        service: { displayName: 'Home', publicBaseUrl: 'https://home.test' },
        urls: { page: 'https://home.test/@owner', json: 'https://home.test/v1/public/profiles/owner',
            badgeBase: 'https://home.test/@owner/badge', card: 'https://home.test/@owner/card.svg',
            og: 'https://home.test/@owner/og.png', report: 'mailto:operator@home.test' },
    },
    policy: DEFAULT_PUBLIC_PROFILE_POLICY_V1,
    metadata: {}, layout: { v: 1, items: [] }, appearance: { theme: 'auto', atmosphere: { source: 'none' } },
    snapshot: { v: 1, computedAtMs: 900, period: { startMs: 100, endMs: 900, timeZoneOffsetMinutes: 0 },
        coverage: { status: 'partial', method: 'runtime' }, fieldCoverage: {},
        facts: { highlights: [{ kind: 'active_days', count: 3 }] } },
});

const pluginId = 'com.acme.fixture';
const version = '1.2.3';
const releaseFacts = {
    ref: { pluginId, version },
    archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
    normalizedManifest: {
        schemaVersion: 2, id: pluginId, version, displayName: 'Fixture',
        engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 }, contributes: {},
    },
    collectionContracts: [], uiSlots: [],
    packageAssetArchive: { archiveDigestSha256: `sha256:${'d'.repeat(64)}`, resources: [] },
};
const runnerRecipient = {
    mode: 'e2ee', creatorAccountId: installation.accountId,
    accountSigningPublicKey: Buffer.from('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', 'hex').toString('base64url'),
};
const runnerArtifact = { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256: 'a'.repeat(64) };

const materializationHost = { serverIdentityId: 'srv_availability_fixture', machineId: 'machine-1' };
const externalOperation = {
    ok: true,
    progress: {
        v: 1, operationId: 'operation-1', revision: 1,
        request: { plan: 'materialize', targetStorageMode: 'external-linked', targetRuntimeMode: null },
        status: 'running', phase: 'validating', timeline: EXTERNAL_SESSION_OPERATION_TIMELINES_V1.materialize, updatedAtMs: 1,
        priorStableStorage: { state: 'machine_only' }, currentStorageState: 'machine_only',
        checkpoint: {
            sourcePagesRead: 0, stagedItemCount: 0, importedItemCount: 0,
            requiredItemFailures: { total: 0, record: 0, media: 0, conversion: 0, diagnosticsTruncated: false },
        },
        fence: { kind: 'none' },
    },
};

const preview = {
    previewId: 'preview-1', machineId: 'machine-1',
    owner: { kind: 'user', id: 'account-1' }, target: { scheme: 'http', host: '127.0.0.1', port: 4321 },
};
const endpointId = 'a'.repeat(64);
const otherEndpointId = 'b'.repeat(64);
// Wire framing only. These fixtures never pass through signature verification.
const signature = { keyId: 'fixture-key', alg: 'ml-dsa-65', valueBase64Url: bytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES) };
const previewAccess = {
    v: 1, kind: 'iroh_preview', previewId: preview.previewId, machineId: preview.machineId,
    initialPath: { pathname: '/' }, destination: { host: preview.target.host, port: preview.target.port },
    target: { endpointId, revision: 1 },
    grant: {
        payload: {
            v: 2, grantId: 'preview-grant-1', accountId: preview.owner.id, machineId: preview.machineId,
            flowKind: 'tcp_tunnel', routeKind: 'iroh_peer', iat: 1, exp: null, aud: DIRECT_ROUTE_GRANT_AUDIENCE_V1,
            scope: { kind: 'tcp_tunnel', tunnelId: 'tunnel-1', allowedPorts: [preview.target.port], preview },
            endpointFingerprint: endpointId,
            iroh: { operationKind: 'tcp_tunnel', initiator: { kind: 'account_client', endpointId: otherEndpointId },
                target: { machineId: preview.machineId, endpointId } },
            proofKind: PEER_ROUTE_EPHEMERAL_ML_DSA_65_KIND_V2,
            ephemeralPublicKeyBase64Url: bytes(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES),
        },
        signature,
    },
};

const sessionStatusRequest = {
    v: 1,
    requestId: 'session-status-1',
    target: { kind: 'session', sessionId: 'session-1' },
    input: { sessionId: 'session-1' },
} as const;

export const executionAuthorization = {
    v: 1,
    token: 'fixture-token',
    binding: {
        serverIdentityId: installation.homeId,
        accountId: installation.accountId,
        custodianAccountId: installation.accountId,
        authentication: { kind: 'account', tokenEpoch: 0 },
        machineId: installation.machineId,
        installationId: installation.installationId,
        actionId: SESSION_STATUS_GET_ACTION_ID_V1,
        requestId: sessionStatusRequest.requestId,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(sessionStatusRequest),
        target: sessionStatusRequest.target,
    },
};

const executionInstallationRecipient = {
    installationId: installation.installationId,
    installationMlDsa65PublicKey: installation.installationMlDsa65Pk,
    installationXWingPublicKey: installation.installationXWingPk,
};
const selfBindingEnvelope = Buffer.alloc(ENCRYPTED_DATA_KEY_ENVELOPE_SUITES[ENCRYPTED_DATA_KEY_SELF_TAG].bytes);
selfBindingEnvelope[0] = ENCRYPTED_DATA_KEY_SELF_TAG;
const sealedAuthorizationPart = {
    kind: 'installation_sealed_v1', installationId: installation.installationId, ciphertext: 'opaque-sealed-part',
};

// The overlapping members below have precisely the same wire result as an earlier member.
export const overlappingMembers: Readonly<Record<string, Readonly<Record<number, string>>>> = {
    DeploymentEnvironmentCreateResultV1Schema: {
        15: 'plan_config_unavailable already matches the earlier DeploymentActionFailureV1Schema branch',
    },
    DeploymentEnvironmentCreateActionResultV1Schema: {
        15: 'plan_config_unavailable already matches the earlier DeploymentActionFailureV1Schema branch',
    },
    DeploymentTargetLinkResultV1Schema: {
        17: 'plan_config_unavailable already matches the earlier DeploymentActionFailureV1Schema branch',
    },
    DiscussionAgentPublisherResponseV1Schema: {
        4: 'the create refusal has the same ok, v, and error fields and values as the earlier post refusal',
    },
};

// Add input examples here only for refinements or codecs the generator cannot satisfy.
const featureDescriptor = {
    v: 1,
    homeServerIdentityId: 'srv_features_home',
    canonicalServerUrl: 'https://home.example.test',
    revision: 3,
    machineRelayUrls: ['https://machine-relay.example.test'],
    endpoints: [
        { kind: 'https', url: 'https://home.example.test' },
        { kind: 'iroh', endpointId: 'a'.repeat(64), relayUrls: ['https://relay.example.test'], directAddresses: ['127.0.0.1:4000'] },
    ],
};

const simulator = {
    v: 1, platform: 'ios', simulatorId: 'studio', deviceId: 'iphone', displayName: 'iPhone',
    pool: { displayName: 'Studio' },
};

export const featureAnswers = [{
    features: { teams: { enabled: true } },
    homeConnectionDescriptor: featureDescriptor,
    signInService: { v: 1, mode: 'external', endpoint: 'https://account.example.test' },
    accountServicePresentation: { v: 1, displayName: 'Personal Account service' },
    homePresentation: { v: 1, displayName: 'Personal Home' },
    homeHostFact: { kind: 'known', machineName: 'Studio', platform: 'linux', mobility: 'portable' },
    capabilities: {
        accountStoredContentCompatibility: {
            v: 1, minimumProtocolVersion: 1, currentProtocolVersion: 1,
            declarationTransport: 'http-header-and-socket-auth-v1',
        },
        accountDirectory: {
            version: 1, homeDirectory: true, homeEnrollment: true,
            homeLoginAssertion: { keyId: 'a'.repeat(64), publicKeyBase64Url: 'A'.repeat(2603) },
        },
        devices: {
            simulatorPreview: {
                enabled: true,
                availableDevices: [
                    { ...simulator, capture: { status: 'available', sourceId: 'display', supportedCodecs: ['h264.avcc'],
                        inputMode: 'exclusive', streamControls: { snapshot: true } } },
                    { ...simulator, deviceId: 'iphone-se', capture: { status: 'unavailable', reasonCode: 'not_ready' } },
                ],
            },
        },
    },
}, {
    features: {}, signInService: { v: 1, mode: 'disabled' }, homeHostFact: { kind: 'unknown' },
}, {
    features: {}, signInService: { v: 1, mode: 'self' },
}];

const keyId = '14595dcd-5ff5-401a-8c76-69311d0defbf';

export const examples: Readonly<Record<string, readonly unknown[]>> = {
    TeamCredentialExternalApiKeyCreateOutputV1Schema: [{
        token: `hapek_v1_${keyId}_${'a'.repeat(43)}`,
        key: {
            keyId, resourceId: 'resource', teamMembershipId: 'member', displayPrefix: 'hapek_v1_14595dcd',
            label: { content: { t: 'plain', v: 'Example key' }, recipientEnvelope: null },
            createdAt: '2026-01-01T00:00:00.000Z', lastUsedAt: null, expiresAt: null,
            authenticationStatus: 'satisfied', canAuthorize: false,
        },
    }],
    FeaturesResponseSchema: featureAnswers,
    ExternalActionExecutionAuthorizationV1Schema: [executionAuthorization],
    ExternalActionExecutionAuthorizationAnswerV1Schema: [
        {
            ...executionAuthorization,
            installationRecipient: {
                ...executionInstallationRecipient,
                installationBinding: accountSignedInstallation,
                installationKeySelfBindingV1: selfBindingEnvelope.toString('base64'),
                custodianRecipient: {
                    signedXWingRecipient: accountPqProof,
                    recipientEd25519Pk: accountPqProof.binding.ed25519Pk,
                    installation: accountSignedInstallation,
                },
            },
            requesterAccountContext: sealedAuthorizationPart,
            invocationTransportKey: sealedAuthorizationPart,
            scmRefineSession: { sessionId: 'session-1', signature: signature.valueBase64Url },
        },
        {
            ...executionAuthorization,
            binding: {
                ...executionAuthorization.binding, custodianAccountId: 'different-account', actionId: 'session.spawn_new',
                target: { kind: 'machine', machineId: installation.machineId },
                workspaceSyncAdmission: {
                    relationshipId: 'relationship-1', sourceWorkspaceRefId: 'workspace-1',
                    source: { actorAccountId: installation.accountId, custodianAccountId: installation.accountId, machineId: 'source',
                        installationId: 'source-installation', role: 'manage', encryptionMode: 'plain' },
                },
            },
            sessionProjectFilesSource: { ...sealedAuthorizationPart, installationId: 'source-installation' },
        },
        {
            ...executionAuthorization,
            binding: {
                ...executionAuthorization.binding, custodianAccountId: 'different-account', actionId: 'projects.script.run',
                target: { kind: 'machine', machineId: installation.machineId },
            },
            managedFiniteWake: {
                installationMlDsa65PublicKey: executionInstallationRecipient.installationMlDsa65PublicKey,
                installationXWingPublicKey: executionInstallationRecipient.installationXWingPublicKey,
                target: { homeId: installation.homeId, managedId: 'managed', enrolledMachineId: installation.machineId,
                    expectedIntentRevision: 0, controller: { machineId: 'controller', installationId: 'controller-installation' },
                    origin: { kind: 'finite-command', actionRequestId: sessionStatusRequest.requestId }, reason: 'admitted-work' },
                requesterAccountContext: { ...sealedAuthorizationPart, installationId: 'controller-installation' },
            },
        },
    ],
    AccountRecoveryHistoryReadResponseV1Schema: [{
        historyCapsule: bytes(RECOVERY_HISTORY_ROOTS_OFFSET + RECOVERY_HISTORY_KEY_BYTES
            + ACCOUNT_SCOPED_SECRETBOX_NONCE_BYTES + ACCOUNT_SCOPED_SECRETBOX_OVERHEAD_BYTES),
    }],
    SessionOwnerMetadataEnvelopeV1Schema: [{
        // Canonical synthetic ciphertext used by sessionMetadataEnvelopesV1.test.ts.
        t: 'encrypted',
        c: 'oRoBAgMEBQYHCAkKCwwNDg8QERITFBUWFxh8aC0+8+YDECLScN6uQTItPyWVR7XbQA==',
    }],
    DeploymentObservationGetResultV1Schema: [{
        ok: true,
        environment: createDeploymentEnvironmentHeaderV1(),
        targetLink: {
            v: 1, id: 'target-link', environmentId: 'environment-staging', revision: 1,
            role: 'runtime', source: { kind: 'plugin', contribution: { pluginId: 'com.example.target', localId: 'runtime' } },
            targetKind: 'example', state: 'configured', machines: [], members: [], createdByAccountId: 'account-owner',
            createdAtMs: 1000, updatedAtMs: 1000, contentArtifactId: 'artifact-target', contentHeaderVersion: 1, contentBodyVersion: 1,
        },
        credentialPrincipal: {
            kind: 'account', accountId: 'account-owner',
            purpose: { consumer: { pluginId: 'com.example.target', localId: 'runtime' }, purpose: 'manage' },
            target: { kind: 'account', account: { service: { pluginId: 'com.example.target', localId: 'account' }, accountId: 'connection' } },
        },
    }],
    RunnerMachineContentKeyBindingV1Schema: [{
        v: 1, purpose: 'happier.ephemeral-runner.machine-content-key', homeServerIdentityId: 'srv_fixture',
        activationId: 'f0b505eb-a194-4d02-9488-b22969bedbb7', creatorAccountId: 'account-1',
        machineId: 'machine-1', installationId: 'installation-1',
        machineContentKeyFingerprint: RUNNER_MACHINE_CONTENT_KEY_FINGERPRINT_PREFIX + 'a'.repeat(64),
        accountSignatureBase64Url: bytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES),
    }],
    MachineInstallationStoredBindingSchema: [
        accountSignedInstallation,
        { ...installation, v: 3, approver: accountSignedInstallation, approverSignature: bytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES) },
    ],
    RunnerMachineContentKeyBindingV1Schema: [{
        v: 1,
        purpose: 'happier.ephemeral-runner.machine-content-key',
        homeServerIdentityId: installation.homeId,
        activationId: '11111111-2222-4333-8444-555555555555',
        creatorAccountId: installation.accountId,
        machineId: installation.machineId,
        installationId: installation.installationId,
        machineContentKeyFingerprint: RUNNER_MACHINE_CONTENT_KEY_FINGERPRINT_PREFIX + 'a'.repeat(64),
        accountSignatureBase64Url: bytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES),
    }],
    AccountApiTokensCreateActionOutputV1AnswerSchema: [{
        token: `hap_v1_${apiTokenId}_${bytes(32)}`,
        apiToken: {
            tokenId: apiTokenId, label: { content: { t: 'plain', v: 'API token' }, recipientEnvelope: null },
            displayPrefix: 'hap_v1_12345678', createdAt: '2025-01-01T00:00:00.000Z',
            lastUsedAt: null, expiresAt: null, hasEncryptionAccess: false, hasUnattendedTeamAccess: false,
            grant: { v: 1, actions: null, targets: null, approve: false, origins: [], models: null, permissionModes: null, create: null },
            parentTokenId: null, activeChildCount: 0, embedConfig: null,
        },
    }],
    AutomationTriggerRecipientContextV1Schema: [{
        grant: {
            v: 1, homeId: installation.homeId, accountId: installation.accountId, automationId: 'automation-1',
            templateVersion: 1, armingGrantId: apiTokenId, resources: [], tokenEpoch: 0,
            recipientBindingDigest: bytes(32), sealedContent: 'sealed',
        },
        presetId: 'preset-1', requesterBinding: accountPqProof, installationBinding: accountSignedInstallation,
        controllerAccountMlDsa65Pk: installation.installationMlDsa65Pk,
        triggerDefinition: {
            binding: { v: 1, triggerKind: 'action', automationId: 'automation-1', triggerId: 'trigger-1', triggerRevision: 1 },
            envelope: { t: 'encrypted', c: 'sealed' },
        },
    }],
    AccountDirectoryHomePutResponseV1AnswerSchema: [directoryHome],
    AccountDirectoryHomesResponseV1Schema: [directory],
    AccountDirectoryPreferredHomePatchResponseV1Schema: [directory],
    RunnerActivationProjectionV1AnswerSchema: [{
        activationId: '11111111-2222-4333-8444-555555555555', draftId: 'draft-1',
        homeServerIdentityId: installation.homeId, creatorAccountId: installation.accountId, creatorTokenEpoch: 0,
        activationExpiresAt: null, workspace: { kind: 'choose_on_endpoint' }, sessionId: 'session-1',
        machineId: installation.machineId, activationSigningPublicKey: installation.installationMlDsa65Pk,
        authoringCommitment: bytes(32), artifact: runnerArtifact,
        endpointFactsRecipient: { mode: 'plain', creatorAccountId: installation.accountId },
        state: 'pending', closeReason: null, claim: null, endpointFacts: null,
    }],
    RunnerEndpointFactsRecipientV1Schema: [{
        ...runnerRecipient,
        accountRecipient: {
            signedXWingRecipient: {
                binding: {
                    v: 1, homeId: installation.homeId, accountId: installation.accountId, ed25519Pk: runnerRecipient.accountSigningPublicKey,
                    predecessorInstallations: [], mlDsa65Pk: installation.installationMlDsa65Pk, xWingDraft11Pk: installation.installationXWingPk,
                },
                incumbentSignature: bytes(64), possessionSignature: bytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES),
            },
            recipientEd25519Pk: runnerRecipient.accountSigningPublicKey,
        },
    }],
    WorkflowDefinitionExportResultV1Schema: [
        { definitionId: 'workflow-1', revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Checks' }, document: workflowDocument, json: '{}' },
        { document: workflowDocument, json: '{}' },
    ],
    DaemonLspApplyResponseSchema: [lspError],
    DaemonLspSyncResponseSchema: [lspError],
    DaemonLspWatchResponseSchema: [lspError],

    DaemonLspQueryResponseSchema: [lspError],
    DaemonLspRestartResponseSchema: [lspError],
    DaemonProviderModelProjectionResponseV1Schema: [{ status: 'error', error: providerError }],
    DocEditDecisionResultV1Schema: [{
        proposalRef: { kind: 'discussion', discussion: { serverId: 'home', discussionId: 'thread' }, messageId: 'proposal' },
        docEditProposalDispositionV1: { state: 'declined', decidedBy: { accountId: 'account', atMs: 1 } },
    }],
    HomeLoginRedemptionResultV1Schema: [{
        v: 1, homeServerIdentityId: 'srv_home_https', homeAccountId: 'account-1',
        issuedAtMs: 1, expiresAtMs: 2,
        // Same synthetic envelope as the neighboring wire-schema test.
        sealedHomeTokenBase64Url: Buffer.alloc(XWING_BOX_V1_OVERHEAD_BYTES + 10, ENCRYPTED_DATA_KEY_OTHER_TAG).toString('base64url'),
    }],
    AccountDirectoryLinkPutResponseV1Schema: [{
        v: 1, issuerServerIdentityId: 'srv_account_service', issuerSubjectId: 'account-subject-1',
        issuerSigningKeyId: 'a'.repeat(64), issuerSigningPublicKeyBase64Url: 'A'.repeat(2603),
    }],
    HomeLoginAssertionResponseV1Schema: [{
        v: 1, purpose: 'happier.home-login', issuerServerIdentityId: 'srv_account_service',
        issuerSubjectId: 'account-subject-1', audienceHomeServerIdentityId: 'srv_home_https',
        credentialDestinationDigestBase64Url: 'A'.repeat(43), clientBoxPublicKeyBase64: bytes(XWING_DRAFT11_PUBLIC_KEY_BYTES),
        issuedAtMs: 1_700_000_000_000, expiresAtMs: 1_700_000_180_000,
        keyId: 'a'.repeat(64), signatureBase64Url: 'A'.repeat(4412),
    }],
    PasswordMutationPreparationResponseV1Schema: [{
        targetCredential: {
            v: 1, kind: 'password_verifier',
            kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: bytes(16) },
            authVerifier: { v: 1, hash: { v: 1, algorithm: 'scrypt',
                parameters: { n: 2 ** 14, r: 8, p: 5, keyLength: 32 }, salt: bytes(16), digest: bytes(32) } },
        },
    }],
    PublicProfileReadResultV1Schema: [{ kind: 'published', view: publicProfile }],
    LocalServicePreviewNativeDirectAccessV1AnswerSchema: [previewAccess],
    LocalServiceTemporaryPreviewAdmissionV1Schema: [{ binding: preview, ttlMs: 1000 }],
    PrivateProvisionBrokerArmWithdrawalReceiptV1Schema: [{ receiptSignature: bytes(ACCOUNT_ML_DSA_65_SIGNATURE_BYTES) }],
    PrivateProvisionBrokerPublicKeyV1Schema: [{ publicKey: bytes(XWING_DRAFT11_PUBLIC_KEY_BYTES) }],
    PluginAvailabilityReleasePublishActionOutputV1Schema: [{ facts: releaseFacts, outcome: 'created' }],
    PluginAccountAvailabilityReleaseReadResponseV1Schema: [{ facts: releaseFacts, availabilityCursor: 17 }],
    PluginAvailabilityReleaseReadActionOutputV1Schema: [{ facts: releaseFacts, availabilityCursor: 17 }],
    PluginAvailabilityMaterializationsReadActionOutputV1Schema: [{
        availabilityCursor: 12, snapshots: [{ ...materializationHost, materializations: [{
            ...materializationHost, materializationId: 'installation-1', pluginId, version,
            sourceClass: 'localPath', portableRelease: false, uiArtifacts: [], enabled: true, trustState: 'trusted', observedAt: 1,
        }] }],
    }],
    DaemonProviderModelsResponseV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderProbeResponseV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderUsageRefreshResponseV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderModelLoadResponseV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderConnectionsDescribeResponseV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderConnectionMutationResponseV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderModelSettingsMutationResponseV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderProfileMigrationPreviewResponseV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderProfileMigrationConfirmResponseV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderProfileMigrationConflictConfirmResponseV1Schema: [{ status: 'error', error: providerError }],
    ProviderBatchResultV1Schema: [{ status: 'error', error: providerError }],
    DaemonProviderBindingStatusResponseV1Schema: ['connection_missing', 'contribution_unavailable',
        'disabled', 'grant_stale', 'incompatible'].map(status => ({ status, error: providerError })),
    DaemonProviderModelRefreshResponseV1Schema: [{ status: 'error', error: providerError },
        { status: 'success', connectionId: 'pc_work', connectionRevision: 1, manualModelPolicy: 'allowed',
            modelLoadAction: 'available', models: [] }],
    ProviderGatewayChoiceResultV1Schema: [{ status: 'selected',
        contribution: { contributionKey: 'happier.provider.openai/openai', purposes: [] } }],
    ProviderBrokerAccountOpenResponseV2Schema: [{
        ok: true,
        authority: {
            payload: {
                v: 2, grantId: 'broker-grant-1', aud: PROVIDER_BROKER_ROUTE_AUDIENCE_V2, issuedAt: 1, expiresAt: 2,
                homeId: 'home', accountId: 'account-1', initiatorTokenEpoch: 1,
                source: { kind: 'account_connection', connectionId: 'pc_fixture',
                    expectedConnectionSecurityFingerprint: 'connection-security:v1:fixture',
                    expectedManagedRuntimeBindingFingerprint: 'managed-runtime-binding:v1:fixture' },
                initiator: { accountId: 'account-1', machineId: 'machine-1', endpointId: otherEndpointId },
                target: { custodianAccountId: 'account-1', machineId: 'broker', endpointId },
                consumer: { kind: 'session', sessionId: 'session-1' },
                application: { implementationIdentity: { pluginId, localId: 'fixture' },
                    endpointTemplateId: 'default', protocol: 'openai-chat', agentTargetKey: 'fixture' },
            },
            signature,
        },
        target: { custodianAccountId: 'account-1', brokerMachineId: 'broker', endpointId,
            endpointRevision: 1, endpoint: { endpointId } },
    }],
    SessionServerStartIngressResponseV1Schema: [{
        v: 1, kind: 'local',
        dispatch: {
            v: 1, kind: 'session.serverStart.dispatch',
            target: { accountId: 'account-1', machineId: 'machine-1', machineInstallationId: 'installation-1' },
            start: {
                automationId: 'automation-1', runId: 'run-1', attempt: 3, claimedByMachineId: 'machine-source',
                cause: { kind: 'manual', invokedAt: 1 }, accountCurrentness: { mode: 'plain', version: 7, contentKeyFingerprint: null },
                requestEnvelope: { t: 'plain', v: { opaqueToServer: true } },
            },
        },
    }],
    WorkflowRunReportOutcomeV1Schema: [{
        status: 'kept',
        fileId: 'report-00000000-0000-4000-8000-000000000001',
        reason: 'report_origin_unavailable',
    }],
    ExternalSessionMaterializeStartResponseV1Schema: [externalOperation],
    ExternalSessionOperationActionResponseV1Schema: [externalOperation],
    SessionSystemRecordStoredUpsertResponseSchema: [{
        record: {
            id: 'sysrec_1',
            address: { owner: 'host', namespace: 'memory', kind: 'summary_shard.v1', localId: 'memory:summary_shard:v1:10-25' },
            content: { t: 'encrypted', c: 'ciphertext' },
            revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
            createdAt: '2026-05-19T12:00:00.000Z',
            updatedAt: '2026-05-19T12:01:00.000Z',
        },
    }],
    SessionPermissionMediationRecordWriteResponseSchema: [{
        record: {
            sessionId: 'session-1', turnId: 'turn-1', requestId: 'request-1',
            kind: 'remote_settlement.v1', content: { t: 'encrypted', c: 'ciphertext' },
            revision: 'ssr1.AAAACHN5c3JlY18xAAAAAQ',
        },
    }],
    PluginAccountSettingsReadResponseV1Schema: [
        { status: 'present', revision: 1, content: { t: 'encrypted', c: 'ciphertext' } },
    ],
};
