// These definitions carry closed wire contracts. Each must still refuse an added field.
type ExactAnswer = { file: string; reason: string; parts?: readonly string[]; letter?: 'A' | 'B' | 'C' | 'D' | 'E'; additiveParts?: readonly string[]; omittableRows?: readonly string[] };

const exactPluginDeclarationAuthorityParts = [
    '$.declarationBodies[].manifest.runtime.agentFactories[]', // The installed host uses these factories to select executable code.
    '$.declarationBodies[].manifest.runtime.agentFactories[].locator', // The host resolves this complete locator before loading code.
    '$.declarationBodies[].manifest.hostAccess', // The host enforces the declared capability scopes.
    '$.declarationBodies[].manifest.secrets[]', // The host enforces the declared secret scope and custody.
] as const;

export const exactAnswers: Readonly<Record<string, ExactAnswer>> = {
    HomeConnectionDescriptorV1Schema: {
        file: 'packages/protocol/src/auth/homeConnectionDescriptorV1.ts',
        letter: 'C',
        reason: 'Broker provisioning uses the exact published descriptor as a signed operand. Routing uses the separate feature answer projection.',
    },
    MemorySettingsV1Schema: {
        file: 'packages/protocol/src/memory/memorySettings.ts',
        letter: 'D',
        reason: 'Clients edit this settings readback and resubmit a full replacement. Dropping an added search setting would erase it on the next save.',
        parts: ['$.conversationSearch', '$.conversationSearch.standardSearch', '$.conversationSearch.indexExternal'],
    },
    SavedSecretResourceMaterialsResponseV1Schema: {
        file: 'packages/protocol/src/account/settings/savedSecretCatalogV1.ts',
        letter: 'C',
        reason: 'Account encryption conversion must account for every returned part of a Saved Secret material.',
    },
    AccountApiTokenEncryptionAccessResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        letter: 'B',
        reason: 'The computer enforces the returned token identity and encryption access.',
    },
    AccountApiTokenIntrospectionSubjectFailureV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        letter: 'B',
        reason: 'The computer classifies this exact refusal before deciding token subject admission.',
    },
    AccountApiTokenIntrospectionSuccessV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        letter: 'B',
        reason: 'The computer enforces the returned principal and grant for this token.',
    },
    AccountDirectoryRouteErrorResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        letter: 'E',
        reason: 'An exact Directory refusal differentiates an authoritative rejection from a gateway reply.',
    },
    AutomationKeptConversationRecipientContextV1Schema: {
        file: 'packages/protocol/src/automations/automationEventTriggerEvidence.ts',
        letter: 'C',
        reason: 'The producer binds this context to the Account, Home, Automation and machine recipient before sealing evidence.',
    },
    AutomationTriggerRecipientContextV1Schema: {
        file: 'packages/protocol/src/automations/automationEventTriggerEvidence.ts',
        letter: 'C',
        reason: 'The recipient context governs which installation can open signed Account trigger evidence.',
    },
    RunnerEndpointFactsRecipientV1Schema: {
        file: 'packages/protocol/src/ephemeralRunner/activation.ts',
        letter: 'C',
        reason: 'The whole recipient is carried in the signed activation binding and is checked against the Account pins.',
    },
    CommunityIndexPublisherCredentialV1Schema: {
        file: 'packages/protocol/src/registries/communityIndexV1.ts',
        letter: 'D',
        reason: 'The App uses this exact response to obtain the credential for publishing under the Account authority.',
    },
    BinaryBlobAccountEncryptionStageV1Schema: {
        file: 'packages/protocol/src/storage/binaryBlobV1.ts',
        letter: 'C',
        reason: 'The staged upload identifier and byte digest are included in the signed encryption conversion.',
    },
    AccountEncryptionCurrentnessErrorResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        letter: 'C',
        reason: 'Credential readers use exact readiness to decide how stored Account data can be read.',
    },
    AccountEncryptionMigrateAutomationsInventoryResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        letter: 'C',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionMigrateBlockersResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        letter: 'C',
        reason: "The App reads this exact report before beginning encryption migration; an unknown blocker cannot be ignored.",
    },
    AccountEncryptionMigrateExternalAuthProofSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        letter: 'A',
        reason: 'Used in the exact Account encryption migration request.',
    },
    AccountEncryptionMigratePrivateLabelInventoryV1Schema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        letter: 'C',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionMigrateSettingsHistoryInventoryPageSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        letter: 'C',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionMigrateSuccessResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        letter: 'C',
        reason: "Returns the resulting Account encryption mode and migrated rows.",
        additiveParts: ['$.profileRows.transferControl'],
    },
    AccountEncryptionMigrateTodosInventoryResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        letter: 'C',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountPqEnrollmentMutationResponseV1Schema: {
        file: 'packages/protocol/src/crypto/accountPqEnrollmentSchemasV1.ts',
        letter: 'D',
        reason: 'The enrolled variant carries an exact Account binding proof.',
        parts: ['$.enrollment'],
    },
    AccountSecurityGetResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        letter: 'D',
        reason: 'The current-password proof derives its key from the versioned KDF parameters.',
        parts: ['$.password.kdf'],
    },
    AccountRecoveryHistoryReadResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountRecoveryRotation.ts',
        letter: 'C',
        reason: "Returns the retained Account recovery key binding.",
    },
    AccountRecoveryRotationResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountRecoveryRotation.ts',
        letter: 'C',
        reason: 'Key material returned during account recovery rotation.',
    },
    AccountRefreshCredentialErrorV1Schema: {
        file: 'packages/protocol/src/auth/refreshCredential.ts',
        letter: 'E',
        reason: 'An exact Home refusal can clear a saved sign-in during refresh.',
    },
    AccountSignInNotFoundSchema: {
        file: 'packages/protocol/src/auth/accountSignIns.ts',
        letter: 'E',
        reason: 'The sign-in screen treats the recognized refusal as no remaining sign-in.',
    },
    AdmittedSessionBrowserPolicyV1Schema: {
        file: 'packages/protocol/src/sessions/access/sessionBrowserAccessV1.ts',
        letter: 'B',
        reason: 'The Computer uses these restrictions to enforce admitted browser access.',
    },
    AgentSignInPrepareResponseSchema: {
        file: 'packages/protocol/src/daemon/agentSignIn.ts',
        letter: 'A',
        reason: 'The native launch and connected command are forwarded into computer requests.',
        parts: ['$.launch', '$.command'],
    },
    ArtifactOwedRecipientCensusPageV1Schema: { file: 'packages/protocol/src/artifacts/artifactAccessV1.ts', parts: ['$.items[].recipients[]'], letter: 'C', reason: 'Artifact and provenance keys are sealed for the validated recipient bindings.' },
    ArtifactAccessRecipientCensusResponseV1Schema: { file: 'packages/protocol/src/artifacts/artifactAccessV1.ts', parts: ['$.recipients[]'], letter: 'C', reason: 'Each recipient binding determines which key material the caller may seal for that Account.' },
    BrokerSealedSecretV1Schema: {
        file: 'packages/protocol/src/broker/brokerEntryV1.ts',
        letter: 'A',
        reason: 'The recipient opens this ciphertext using its bound key reference.',
    },
    SignedBrokerEntryV1Schema: { file: 'packages/protocol/src/broker/brokerEntryV1.ts', letter: 'D', reason: 'The recipient verifies a signature over the complete broker entry.' },
    // Team Credential private labels carry the exact ciphertext and wrapped key for the reader.
    TeamCredentialResourcePageV1Schema: { file: 'packages/protocol/src/teams/credentials/resourceV1.ts', parts: ['$.teamComputePermissionSources[].entry.broker.signedEntry'], reason: 'The signed broker entry is verified as a whole before broker use.' },
    ArtifactAccountEncryptionMigrationInventoryV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactAccountEncryptionMigrationV1.ts',
        letter: 'C',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    ArtifactBlobAccountEncryptionStageV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactBinaryV1.ts',
        letter: 'D',
        reason: 'The stage receipt is sent inside an exact Account encryption migration directive.',
    },
    BackupVaultPreviewConsentSchema: {
        file: 'packages/protocol/src/auth/hostedTermsAcceptance.ts',
        letter: 'D',
        reason: 'The consent proof is sent as part of the exact backup preview request.',
    },
    DiscussionAccountEncryptionInventoryV1Schema: {
        file: 'packages/protocol/src/discussions/accountEncryptionMigration.ts',
        letter: 'C',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    ExternalActionExecutionAuthorizationAnswerV1Schema: {
        file: 'packages/protocol/src/actions/externalActionApi.ts',
        letter: 'D',
        reason: 'The computer compares the binding with the token and enforces it (also B). Recipient proofs are signed or sealed, including the scalar self-binding envelope. The remaining exact fields carry signed or sealed facts preserved for their consumers.',
        parts: [
            '$.binding',
            '$.installationRecipient.installationBinding',
            '$.installationRecipient.custodianRecipient',
            '$.scmRefineSession',
            '$.requesterAccountContext',
            '$.sessionProjectFilesSource',
            '$.invocationTransportKey',
            '$.managedFiniteWake',
        ],
    },
    ExternalActionExecutionAuthorizationVerifyResponseV1Schema: {
        file: 'packages/protocol/src/actions/externalActionApi.ts',
        letter: 'B',
        reason: 'The Daemon enforces the Home’s current authorization decision before executing the Action.',
    },
    ExternalOAuthFinalizeAuthSuccessResponseSchema: {
        file: 'packages/protocol/src/auth/externalOAuth.ts',
        letter: 'D',
        reason: 'The invitation continuation is reused in the exact invitation accept input.',
        parts: ['$.teamInvitationContinuation'],
    },
    HomeLoginAssertionResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        letter: 'D',
        reason: 'The signed assertion is sent back inside the exact Home login redemption request.',
    },
    KeyChallengeV2IssueResponseSchema: {
        file: 'packages/protocol/src/auth/keyChallenge.ts',
        letter: 'D',
        reason: 'The client signs the exact challenge and audience in its proof.',
    },
    LocalServiceTemporaryPreviewAdmissionV1Schema: {
        file: 'packages/protocol/src/local/services/public/v1.ts',
        letter: 'A',
        reason: 'The computer sends the binding on as the exact registration request.',
        parts: ['$.binding'],
    },
    MachineAdmissionVerifyResponseV1Schema: {
        file: 'packages/protocol/src/machines/machineAccessV1.ts',
        letter: 'B',
        reason: 'The receiving installation verifies current Machine access against this Home decision.',
    },
    MachineContentKeyTransitionResultV1Schema: {
        file: 'packages/protocol/src/machines/machineContentKeyTransitionV1.ts',
        letter: 'C',
        reason: "Returns key basis and Machine key material for the transition.",
    },
    MachineContentKeyTransitionSnapshotV1Schema: {
        file: 'packages/protocol/src/machines/machineContentKeyTransitionV1.ts',
        letter: 'C',
        reason: "Returns the Account recipient and Machine keys for the transition.",
    },
    MachineLiveStreamRelayEnvelopeV1Schema: {
        file: 'packages/protocol/src/machines/peer/mediation/stream/v1.ts',
        letter: 'A',
        reason: 'The relay reads and forwards this submitted Machine stream envelope.',
    },
    ManagedMachinePresetAccountEncryptionMigrationInventoryV1Schema: {
        file: 'packages/protocol/src/machines/managed/managedMachinePresetV1.ts',
        letter: 'C',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    ManagedMachinePresetOwedRecipientCensusesV1Schema: {
        file: 'packages/protocol/src/machines/managed/managedMachinePresetV1.ts',
        letter: 'C',
        reason: 'Encryption inventory and recipient bindings for managed presets.',
    },
    ManagedMachinePresetRecipientCensusResultV1Schema: {
        file: 'packages/protocol/src/machines/managed/managedMachinePresetV1.ts',
        letter: 'C',
        reason: 'Recipient bindings for a managed Machine preset.',
    },
    MembershipSessionDataKeyEnvelopePageV1Schema: {
        file: 'packages/protocol/src/sessions/encryption/membershipSessionDataKeyEnvelopes.ts',
        letter: 'C',
        reason: 'Names each Session and its key envelope for membership history preparation.',
        parts: ['$.items[]'],
    },
    NativeEmailPasswordPreloginResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        letter: 'D',
        reason: 'The versioned KDF parameters determine the derived key. A new parameter requires a new version.',
        parts: ['$.kdf'],
    },
    NativeEmailPasswordUnlockResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        letter: 'D',
        reason: 'Password recovery opens the sealed envelope and uses the returned challenges to prove unlock.',
        parts: ['$.envelope', '$.challenge', '$.directoryChallenge'],
    },
    PasswordMutationPreparationResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        letter: 'D',
        reason: 'The challenge and transition facts are used together in the password mutation proof.',
    },
    PeerTcpTunnelRelayEnvelopeSchema: {
        file: 'packages/protocol/src/machines/peer/mediation/tunnel/relay.ts',
        letter: 'A',
        reason: 'The relay reads and forwards this submitted tunnel envelope.',
    },
    // Native exact marks cover release coordinates, Collection refs, publication slots, archive
    // descriptors and provider bindings. The guard lists manifest checks explicitly because
    // the manifest ingester applies those marks inside its custom read.
    PluginAccountAvailabilityIntentReadResponseV1Schema: {
        file: 'packages/protocol/src/plugins/availability/v1.ts',
        letter: 'B',
        reason: 'The host enforces executable factories, locators, access scopes and declared secrets.',
        parts: exactPluginDeclarationAuthorityParts,
    },
    PluginAvailabilityIntentReadActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/availability/actions.ts',
        letter: 'B',
        reason: 'The Action reads the same manifest authority as the Account intent response.',
        parts: exactPluginDeclarationAuthorityParts,
    },
    PluginPermissionGrantListActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/permissions/grants.ts',
        letter: 'B',
        reason: 'The computer enforces each grant for plugin credential admission.',
        parts: ['$.grants[]'],
    },
    PrivateLabelRecipientCensusResponseV1Schema: {
        file: 'packages/protocol/src/crypto/privateLabelRecipientCensusV1.ts',
        letter: 'C',
        reason: 'Recipients of a private label key.',
    },
    PrivateProvisionBrokerArmWithdrawalReceiptV1Schema: {
        file: 'packages/protocol/src/machines/managed/privateProvisionBrokerV1.ts',
        letter: 'D',
        reason: "Carries the signed withdrawal receipt for provisioning authority.",
    },
    PrivateProvisionBrokerPublicKeyV1Schema: {
        file: 'packages/protocol/src/machines/managed/privateProvisionBrokerV1.ts',
        letter: 'D',
        reason: 'The App hashes the complete parsed broker key object to verify its pin.',
    },
    QualifiedConnectedAccountCredentialSnapshotV4Schema: {
        file: 'packages/protocol/src/connect/qualifiedConnectedAccountProjectionsV4.ts',
        letter: 'C',
        reason: 'Account encryption conversion replaces the credential with the complete snapshot metadata.',
    },
    ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema: {
        file: 'packages/protocol/src/reviews/comments/content.ts',
        letter: 'C',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    SavedSecretResourceEnvelopeCensusResponseV1Schema: {
        file: 'packages/protocol/src/account/settings/savedSecretCatalogV1.ts',
        letter: 'C',
        reason: 'Recipients of a wrapped secret key.',
    },
    SessionDataKeyEnvelopeDuePageV1Schema: {
        file: 'packages/protocol/src/sessions/encryption/sessionDataKeyEnvelopes.ts',
        letter: 'C',
        reason: 'Names Team recipients for Session history preparation.',
        parts: ['$.teamMembers[]'],
    },
    // Session Draft list and detail keep encrypted content exact because the client opens the complete envelope.
    SessionDataKeyEnvelopePageV1Schema: {
        file: 'packages/protocol/src/sessions/encryption/sessionDataKeyEnvelopes.ts',
        letter: 'C',
        reason: 'Session data key envelopes and recipient bindings.',
    },
    SessionHandoffStartResponseSchema: {
        file: 'packages/protocol/src/sessions/control/handoff/handoffSchemas.ts',
        letter: 'D',
        reason: 'The handoff consumer compares the two complete publication aliases when both are present.',
        parts: ['$.handoffMetadataV2.agentBundleTransferPublication', '$.handoffMetadataV2.providerBundleTransferPublication'],
    },
    SessionOrganizationAccountEncryptionMigrationInventorySchema: {
        file: 'packages/protocol/src/sessions/organization/accountEncryptionMigrationInventory.ts',
        letter: 'C',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    SessionRunnerRuntimeStateV1Schema: {
        file: 'packages/protocol/src/sessions/control/sessionRunnerRuntimeV1.ts',
        letter: 'A',
        reason: 'The runner state is also sent in the exact state-field mutation.',
    },
    SessionAccessGrantsListResponseV1Schema: {
        file: 'packages/protocol/src/sessions/access/sessionAccessOperationsV1.ts',
        letter: 'B',
        parts: ['$.effectiveAccess', '$.recipientAccess.effectiveAccess'],
        reason: "Computers admit another person's request by this level and its capabilities; a restricting change raises `v`.",
    },
    PrepareSessionGrantRecipientResponseV1Schema: {
        file: 'packages/protocol/src/sessions/access/sessionAccessOperationsV1.ts',
        letter: 'C',
        reason: 'The sharing client seals the Session key to the returned Account and its proven key binding.',
    },
    ManagedIdentityProviderTestStartResultV1Schema: {
        file: 'packages/protocol/src/identity/providers.ts',
        letter: 'A',
        reason: 'The client opens this limited sign-in and uses its bound attempt to consume the result.',
    },
    TeamIdentityConnectionTestStartResultV1Schema: {
        file: 'packages/protocol/src/teams/identity/connection.ts',
        letter: 'A',
        reason: 'The client opens this limited sign-in and uses its bound attempt to consume the result.',
    },
    SessionSecretGrantResultV1Schema: {
        file: 'packages/protocol/src/deployments/machineSessionSecretGrantV1.ts',
        letter: 'D',
        reason: 'The computer checks the subject and opens each returned sealed grant.',
        parts: ['$.grants[]'],
    },
    TeamArtifactCreateRecipientsResponseV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactAccessV1.ts',
        letter: 'C',
        reason: 'Recipient bindings for Team Artifact encryption.',
    },
    TeamCredentialDirectMaterialCensusOutputV1Schema: {
        file: 'packages/protocol/src/teams/credentials/directMaterialCensusV1.ts',
        letter: 'C',
        reason: 'Recipients of direct Team credential material.',
    },
    TeamCredentialExternalApiKeyCreateOutputV1Schema: {
        file: 'packages/protocol/src/teams/credentials/externalApiKeyV1.ts',
        letter: 'A',
        parts: ['$.key'],
        reason: 'The result names the resource, membership and expiry of the resource-scoped bearer it issues.',
    },
    TeamCredentialDirectMaterialPreparationResponseV1Schema: {
        file: 'packages/protocol/src/teams/credentials/directMaterialV1.ts',
        letter: 'C',
        parts: ['$.source', '$.sourceMember', '$.recipients[]'],
        reason: 'These bindings and recipient proofs select the source material and where to seal it.',
    },
    TeamInvitationPostAuthContinuationV1Schema: {
        file: 'packages/protocol/src/teams/invitation.ts',
        letter: 'D',
        reason: 'The continuation is reused in the exact invitation accept input after authentication.',
    },
    TeamLabelEnvelopeWorkV1Schema: {
        file: 'packages/protocol/src/teams/groupLabel.ts',
        letter: 'C',
        parts: ['$.teams[].labels[].binding', '$.teams[].labels[].label', '$.teams[].labels[].recipients[]'],
        reason: 'The client reuses the storage binding and seals the label key for these recipients.',
    },
    V2SessionByIdNotFoundExactSchema: {
        file: 'packages/protocol/src/sessions/control/contract.ts',
        letter: 'E',
        reason: 'The App settles pending work as gone only on the recognized Home 404.',
    },
    WorkspaceExecutionConfigListResponseV1Schema: {
        file: 'packages/protocol/src/workspaces/workspaceExecutionConfigRowV1.ts',
        letter: 'C',
        reason: "The Account encryption migration reader must distinguish a complete empty census from an incomplete result.",
    },
    WorkspaceSyncTargetBootstrapPrepareResultV1Schema: {
        file: 'packages/protocol/src/sessions/control/handoff/workspaceSyncSchemas.ts',
        letter: 'D',
        reason: "The target preparation receipt carries owner bindings and policy and baseline digests.",
    },
};
