// These definitions carry closed wire contracts. Each must still refuse an added field.
type ExactAnswer = { file: string; reason: string; parts?: readonly string[]; letter?: 'A' | 'B' | 'C' | 'D' | 'E'; additiveParts?: readonly string[]; omittableRows?: readonly string[] };

const exactPluginDeclarationAuthorityParts = [
    '$.declarationBodies[].manifest.runtime.agentFactories[]', // The installed host uses these factories to select executable code.
    '$.declarationBodies[].manifest.runtime.agentFactories[].locator', // The host resolves this complete locator before loading code.
    '$.declarationBodies[].manifest.hostAccess', // The host enforces the declared capability scopes.
    '$.declarationBodies[].manifest.secrets[]', // The host enforces the declared secret scope and custody.
] as const;

export const exactAnswers: Readonly<Record<string, ExactAnswer>> = {
    SavedSecretResourceMaterialsResponseV1Schema: {
        file: 'packages/protocol/src/account/settings/savedSecretCatalogV1.ts',
        reason: 'Account encryption conversion must account for every returned part of a Saved Secret material.',
    },
    AccountApiTokenEncryptionAccessResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        reason: "Returns the token's encryption access.",
    },
    AccountApiTokenIntrospectionSubjectFailureV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        reason: 'Token introspection denial.',
    },
    AccountApiTokenIntrospectionSuccessV1Schema: {
        file: 'packages/protocol/src/auth/accountApiTokens.ts',
        reason: 'Token introspection result with subject and access scope.',
    },
    AccountDirectoryLinkPutResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: "Returns the Directory issuer signing key and subject binding.",
    },
    AccountDirectoryRouteErrorResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: "A refusal clears or renews a saved sign-in; a gateway's own answer with the same code must not count as one.",
    },
    AccountEmailChangeRequestResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "Sign-in email verification uses the exact receipt to move to its next step.",
    },
    AccountEncryptionCurrentnessErrorResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "The credential client treats validated error readiness as a trusted Account encryption fact and rejects messages mixing in a mode field.",
    },
    AccountEncryptionMigrateAutomationsInventoryResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionMigrateBlockersResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: "The App reads this exact report before beginning encryption migration; an unknown blocker cannot be ignored.",
    },
    AccountEncryptionMigrateExternalAuthProofSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Authorization proof shared with the encryption migration request.',
    },
    AccountEncryptionMigratePrivateLabelInventoryV1Schema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionMigrateSettingsHistoryInventoryPageSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionMigrateSuccessResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: "Returns the resulting Account encryption mode and migrated rows.",
        additiveParts: ['$.profileRows.transferControl'],
    },
    AccountEncryptionMigrateTodosInventoryResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMigrate.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    AccountEncryptionModeResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "Account mode is the read/write encryption authority.",
    },
    AccountHistoricalEncryptionKeyForgetResultV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "The recovery UI uses this result to settle removal of a retained key.",
    },
    AccountMtlsIdentityConnectChallengeV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: 'Mutual TLS sign-in challenge.',
    },
    AccountPasswordMutationResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "The Account password routes settle sign-in credential changes through the exact response.",
    },
    AccountPqEnrollmentMutationResponseV1Schema: {
        file: 'packages/protocol/src/crypto/accountPqEnrollmentSchemasV1.ts',
        reason: "Returns Account binding proof and enrollment facts.",
    },
    AccountRecipientKeyUnavailableResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "Terminal and Account sign-in use this refusal to identify a missing recipient key before continuing.",
    },
    AccountRecoveryHistoryReadResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountRecoveryRotation.ts',
        reason: "Returns the retained Account recovery key binding.",
    },
    AccountRecoveryRotationErrorResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountRecoveryRotation.ts',
        reason: "Recovery key rotation keeps the existing exact refusal contract.",
    },
    AccountRecoveryRotationResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountRecoveryRotation.ts',
        reason: 'Key material returned during account recovery rotation.',
    },
    AccountRefreshCredentialErrorV1Schema: {
        file: 'packages/protocol/src/auth/refreshCredential.ts',
        reason: "Machine sign-in refresh keeps the exact authentication error contract across bootstrap, refresh and external issuance.",
    },
    AccountRefreshCredentialResponseV1Schema: {
        file: 'packages/protocol/src/auth/refreshCredential.ts',
        reason: 'Credential refresh exchange.',
    },
    AccountScopedResealCompletionResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "Settings completes encryption recovery only after validating the reseal completion response.",
    },
    AccountScopedWritePolicyChangedResponseSchema: {
        file: 'packages/protocol/src/account/encryptionMode.ts',
        reason: "Settings and credential writers use this response to choose the next Account encryption write policy.",
    },
    AccountSecurityGetResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "Account security and reauthentication use its exact encryption mode, credential revision and password parameters.",
    },
    AccountSecurityRouteErrorV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "Account recovery and reauthentication refusals are decisions, including their declared reasons.",
    },
    AccountSignInForOtherComputerOutputSchema: {
        file: 'packages/protocol/src/auth/accountSignIns.ts',
        reason: 'Sign-in handoff to a different computer.',
    },
    AccountSignInNotFoundSchema: {
        file: 'packages/protocol/src/auth/accountSignIns.ts',
        reason: 'Sign-in lookup denial.',
    },
    AccountSignInsRevokeOutputSchema: {
        file: 'packages/protocol/src/auth/accountSignIns.ts',
        reason: 'Result of revoking account sign-in access.',
    },
    AdmittedSessionBrowserPolicyV1Schema: {
        file: 'packages/protocol/src/sessions/access/sessionBrowserAccessV1.ts',
        reason: 'Browser access restrictions enforced by the computer.',
    },
    AgentSignInPrepareResponseSchema: {
        file: 'packages/protocol/src/daemon/agentSignIn.ts',
        reason: 'Agent sign-in challenge or denial.',
    },
    AgentSignInStatusResponseSchema: {
        file: 'packages/protocol/src/daemon/agentSignIn.ts',
        reason: 'Agent sign-in state and credential handoff.',
    },
    ArtifactOwedRecipientCensusPageV1Schema: { file: 'packages/protocol/src/artifacts/artifactAccessV1.ts', parts: ['$.items[].recipients[]'], reason: 'Artifact and provenance keys are sealed for the validated recipient bindings.' },
    ArtifactAccessRecipientCensusResponseV1Schema: { file: 'packages/protocol/src/artifacts/artifactAccessV1.ts', parts: ['$.recipients[]'], reason: 'Each recipient binding determines which key material the caller may seal for that Account.' },
    SignedBrokerEntryV1Schema: { file: 'packages/protocol/src/broker/brokerEntryV1.ts', reason: 'The recipient verifies a signature over the complete broker entry.' },
    // Team Credential private labels carry the exact ciphertext and wrapped key for the reader.
    TeamCredentialResourcePageV1Schema: { file: 'packages/protocol/src/teams/credentials/resourceV1.ts', parts: ['$.teamComputePermissionSources[].entry.broker.signedEntry'], reason: 'The signed broker entry is verified as a whole before broker use.' },
    ArtifactAccountEncryptionMigrationInventoryV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactAccountEncryptionMigrationV1.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    ArtifactBlobAccountEncryptionStageV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactBinaryV1.ts',
        reason: "Returns the staged blob receipt used in Account encryption migration.",
    },
    BackupVaultPreviewConsentSchema: {
        file: 'packages/protocol/src/auth/hostedTermsAcceptance.ts',
        reason: "Carries the proof of consent for opening a backup vault.",
    },
    ConnectedAccountAttemptResponseSchema: {
        file: 'packages/protocol/src/connect/connectedAccountDaemonRpcV1.ts',
        reason: "The daemon OAuth reader rejects malformed sign-in states with extra callback or secret data.",
    },
    DiscussionAccountEncryptionInventoryV1Schema: {
        file: 'packages/protocol/src/discussions/accountEncryptionMigration.ts',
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
        reason: 'Sign-in credentials issued by OAuth finalization.',
    },
    ExternalOAuthFinalizeConnectSuccessResponseSchema: {
        file: 'packages/protocol/src/auth/externalOAuth.ts',
        reason: "The App reads a replacement Account token from the external identity connection completion.",
    },
    ExternalOAuthParamsResponseSchema: {
        file: 'packages/protocol/src/auth/externalOAuth.ts',
        reason: "Account-service and Team sign-in read purpose-bound endpoint and admission data; the old catch-all URL must not accept a broken qualified response.",
    },
    GuestCliIdentityV1Schema: {
        file: 'packages/protocol/src/features/payload/capabilities/guestCliIdentityV1.ts',
        reason: "Selects the trusted guest CLI identity and installation payload.",
    },
    HomeDeviceApprovalListV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: "Returns pending sign-in and device approval requests.",
        parts: ['$[]'],
    },
    HomeLoginAssertionResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: "Returns a Home sign-in assertion.",
    },
    HomeLoginRedemptionResultV1Schema: {
        file: 'packages/protocol/src/auth/accountDirectory.ts',
        reason: "Returns redeemed sign-in credentials or the required device approval.",
    },
    KeyChallengeV2IssueResponseSchema: {
        file: 'packages/protocol/src/auth/keyChallenge.ts',
        reason: "Sign-in and Account recovery consume the challenge and its audience.",
    },
    LocalServiceTemporaryPreviewAdmissionV1Schema: {
        file: 'packages/protocol/src/local/services/public/v1.ts',
        reason: "Binds temporary access to the admitted preview owner and destination.",
    },
    MachineAdmissionVerifyResponseV1Schema: {
        file: 'packages/protocol/src/machines/machineAccessV1.ts',
        letter: 'B',
        reason: 'The receiving installation verifies current Machine access against this Home decision.',
    },
    MachineContentKeyTransitionResultV1Schema: {
        file: 'packages/protocol/src/machines/machineContentKeyTransitionV1.ts',
        reason: "Returns key basis and Machine key material for the transition.",
    },
    MachineContentKeyTransitionSnapshotV1Schema: {
        file: 'packages/protocol/src/machines/machineContentKeyTransitionV1.ts',
        reason: "Returns the Account recipient and Machine keys for the transition.",
    },
    MachineLiveStreamRelayEnvelopeV1Schema: {
        file: 'packages/protocol/src/machines/peer/mediation/stream/v1.ts',
        reason: "The relay validates the submitted Machine stream envelope before forwarding it.",
    },
    ManagedMachinePresetAccountEncryptionMigrationInventoryV1Schema: {
        file: 'packages/protocol/src/machines/managed/managedMachinePresetV1.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    ManagedMachinePresetOwedRecipientCensusesV1Schema: {
        file: 'packages/protocol/src/machines/managed/managedMachinePresetV1.ts',
        reason: 'Encryption inventory and recipient bindings for managed presets.',
    },
    ManagedMachinePresetRecipientCensusResultV1Schema: {
        file: 'packages/protocol/src/machines/managed/managedMachinePresetV1.ts',
        reason: 'Recipient bindings for a managed Machine preset.',
    },
    ManagedMachineSignInOccurrencesV1Schema: {
        file: 'packages/protocol/src/machines/managed/actionsV1.ts',
        reason: 'Sign-in grant bindings for a managed Machine.',
    },
    MembershipSessionDataKeyEnvelopePageV1Schema: {
        file: 'packages/protocol/src/sessions/encryption/membershipSessionDataKeyEnvelopes.ts',
        reason: 'Names each Session and its key envelope for membership history preparation.',
        parts: ['$.items[]'],
    },
    MessageActionDurableResolutionV1Schema: {
        file: 'packages/protocol/src/sessions/messages/messageActionReferenceV1.ts',
        reason: 'The durable lookup determines whether the referenced message is available to the requester and excludes decrypted text and SDK policy.',
    },
    NativeAuthEmailAcceptedResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "Email verification and password reset use a shared exact response to avoid exposing Account existence.",
    },
    NativeEmailPasswordErrorResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "Native login chooses the sign-in provider through this typed refusal.",
    },
    NativeEmailPasswordLoginResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: 'Credentials issued by email and password sign-in.',
    },
    NativeEmailPasswordPreloginResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "Selects the password sign-in KDF and purpose.",
    },
    NativeEmailPasswordProvisionResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: 'Credentials issued when provisioning an account.',
    },
    NativeEmailPasswordUnlockResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "Carries the wrapped recovery secret and unlock challenges.",
    },
    NativeEmailVerifyPreviewResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "The sign-in App chooses a continuation from the inspected one-time email verification bearer.",
    },
    NativePasswordResetPreviewResponseV1Schema: {
        file: 'packages/protocol/src/auth/nativeAuthEmailRoutes.ts',
        reason: "The password recovery App uses this exact response to establish that the submitted bearer is valid.",
    },
    PasswordMutationPreparationResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "Carries the target credential or password mutation challenge.",
    },
    PeerTcpTunnelRelayEnvelopeSchema: {
        file: 'packages/protocol/src/machines/peer/mediation/tunnel/relay.ts',
        reason: "The relay validates the submitted tunnel envelope before forwarding it.",
    },
    PlainPasswordResetSubmitResponseV1Schema: {
        file: 'packages/protocol/src/auth/accountSecurity.ts',
        reason: "The sign-in recovery endpoint reports password reset completion under its exact contract.",
    },
    // Native exact marks cover release coordinates, Collection refs, publication slots, archive
    // descriptors and provider bindings. The guard lists manifest checks explicitly because
    // the manifest ingester applies those marks inside its custom read.
    PluginAccountAvailabilityIntentReadResponseV1Schema: {
        file: 'packages/protocol/src/plugins/availability/v1.ts',
        reason: 'The host enforces executable factories, locators, access scopes and declared secrets.',
        parts: exactPluginDeclarationAuthorityParts,
    },
    PluginAvailabilityIntentReadActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/availability/actions.ts',
        reason: 'The Action reads the same manifest authority as the Account intent response.',
        parts: exactPluginDeclarationAuthorityParts,
    },
    PluginPermissionGrantListActionOutputV1Schema: {
        file: 'packages/protocol/src/plugins/permissions/grants.ts',
        reason: "Returns permission grants and the pending requests that identify their authority and scope.",
    },
    PrivateLabelRecipientCensusResponseV1Schema: {
        file: 'packages/protocol/src/crypto/privateLabelRecipientCensusV1.ts',
        reason: 'Recipients of a private label key.',
    },
    PrivateProvisionBrokerArmWithdrawalReceiptV1Schema: {
        file: 'packages/protocol/src/machines/managed/privateProvisionBrokerV1.ts',
        reason: "Carries the signed withdrawal receipt for provisioning authority.",
    },
    PrivateProvisionBrokerPublicKeyV1Schema: {
        file: 'packages/protocol/src/machines/managed/privateProvisionBrokerV1.ts',
        reason: "Carries the broker public key for sealing provisioning material.",
    },
    ProviderResetConfirmationRequiredSchema: {
        file: 'packages/protocol/src/auth/externalOAuth.ts',
        reason: "The external identity flow uses the typed custody-loss count to choose the confirmation step.",
    },
    QualifiedConnectedAccountCredentialSnapshotV4Schema: {
        file: 'packages/protocol/src/connect/qualifiedConnectedAccountProjectionsV4.ts',
        reason: 'Account encryption conversion replaces the credential with the complete snapshot metadata.',
    },
    QualifiedConnectedAccountRefreshLeaseResponseV4Schema: {
        file: 'packages/protocol/src/connect/qualifiedConnectedAccountsV4.ts',
        reason: "The requester uses the lease owner, expiry and credential revision to determine refresh authority.",
    },
    RequesterSignInRenewalsResponseV1Schema: {
        file: 'packages/protocol/src/deployments/machineSessionSecretGrantV1.ts',
        reason: 'Renewal results for requester sign-in grants.',
    },
    ReviewCommentAccountEncryptionMigrationInventoryResponseV1Schema: {
        file: 'packages/protocol/src/reviews/comments/content.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    SavedSecretResourceEnvelopeCensusResponseV1Schema: {
        file: 'packages/protocol/src/account/settings/savedSecretCatalogV1.ts',
        reason: 'Recipients of a wrapped secret key.',
    },
    SavedSecretResourceEnvelopeRepairOutputV1Schema: {
        file: 'packages/protocol/src/account/settings/savedSecretResourceActionsV1.ts',
        reason: "Returns saved-secret envelope state from an encryption repair.",
    },
    ScheduledMediaWorkerRecipientSchema: {
        file: 'packages/protocol/src/artifacts/scheduledMediaKeyHandoff.ts',
        reason: 'Public key used to wrap the scheduled media key.',
    },
    SessionDataKeyEnvelopeDuePageV1Schema: {
        file: 'packages/protocol/src/sessions/encryption/sessionDataKeyEnvelopes.ts',
        reason: 'Names Team recipients for Session history preparation.',
        parts: ['$.teamMembers[]'],
    },
    // Session Draft list and detail keep encrypted content exact because the client opens the complete envelope.
    SessionDataKeyEnvelopePageV1Schema: {
        file: 'packages/protocol/src/sessions/encryption/sessionDataKeyEnvelopes.ts',
        reason: 'Session data key envelopes and recipient bindings.',
    },
    SessionHandoffStartResponseSchema: {
        file: 'packages/protocol/src/sessions/control/handoff/handoffSchemas.ts',
        reason: 'When both Agent bundle publication aliases are sent, the receiver compares their full values.',
        parts: ['$.handoffMetadataV2.agentBundleTransferPublication', '$.handoffMetadataV2.providerBundleTransferPublication'],
    },
    SessionInputRefusalDispositionV1Schema: {
        file: 'packages/protocol/src/sessions/messages/sessionInputResultV1.ts',
        reason: 'The disposition settles a proven pre-effect refusal for the exact Pending input.',
    },
    SessionOrganizationAccountEncryptionMigrationInventorySchema: {
        file: 'packages/protocol/src/sessions/organization/accountEncryptionMigrationInventory.ts',
        reason: 'Encryption migration inventory includes encrypted records and their binding data.',
    },
    SessionPublicLinkCreateActionResultV1Schema: {
        file: 'packages/protocol/src/sessions/access/sessionAccessActionsV1.ts',
        reason: "Can carry the bearer URL with the Session's public access settings.",
    },
    SessionRunnerRuntimeStateV1Schema: {
        file: 'packages/protocol/src/sessions/control/sessionRunnerRuntimeV1.ts',
        reason: "Runner lifecycle settles process ownership and a planned restart through this state.",
    },
    SessionSecretGrantResultV1Schema: {
        file: 'packages/protocol/src/deployments/machineSessionSecretGrantV1.ts',
        reason: 'Admission and grant material for Session secrets.',
    },
    SharedSavedSecretPromoteOutputV1Schema: {
        file: 'packages/protocol/src/account/settings/savedSecretResourceActionsV1.ts',
        reason: "The approval executor requires an exact promotion receipt before settling it as executed, including when malformed bytes carry plaintext.",
    },
    TeamArtifactCreateRecipientsResponseV1Schema: {
        file: 'packages/protocol/src/artifacts/artifactAccessV1.ts',
        reason: 'Recipient bindings for Team Artifact encryption.',
    },
    TeamCredentialDirectMaterialCensusOutputV1Schema: {
        file: 'packages/protocol/src/teams/credentials/directMaterialCensusV1.ts',
        reason: 'Recipients of direct Team credential material.',
    },
    TeamCredentialDirectMaterialMineResponseV1Schema: {
        file: 'packages/protocol/src/teams/credentials/directMaterialV1.ts',
        reason: 'Credential material and its recipient bindings.',
    },
    TeamCredentialDirectMaterialPreparationResponseV1Schema: {
        file: 'packages/protocol/src/teams/credentials/directMaterialV1.ts',
        reason: "Returns the recipients and source binding used to seal a Team credential.",
    },
    TeamInvitationPostAuthContinuationV1Schema: {
        file: 'packages/protocol/src/teams/invitation.ts',
        reason: "The invitation continuation is shared with the exact accept input and is used during sign-in.",
    },
    TeamLabelEnvelopeWorkV1Schema: {
        file: 'packages/protocol/src/teams/groupLabel.ts',
        reason: 'Recipient bindings for private Team labels.',
    },
    UserRecipientEnvelopeResponseSchema: {
        file: 'packages/protocol/src/social/friends.ts',
        reason: 'Readiness controls whether the reader can obtain recipient envelope material.',
        parts: ['$.user.recipientEnvelopeReadiness'],
    },
    V2SessionByIdNotFoundExactSchema: {
        file: 'packages/protocol/src/sessions/control/contract.ts',
        reason: "The App must confirm a transcript write against an exact absence before reconciling local transcript state.",
    },
    WorkspaceExecutionConfigListResponseV1Schema: {
        file: 'packages/protocol/src/workspaces/workspaceExecutionConfigRowV1.ts',
        reason: "The Account encryption migration reader must distinguish a complete empty census from an incomplete result.",
    },
    WorkspaceSyncTargetBootstrapPrepareResultV1Schema: {
        file: 'packages/protocol/src/sessions/control/handoff/workspaceSyncSchemas.ts',
        reason: "The target preparation receipt carries owner bindings and policy and baseline digests.",
    },
};
